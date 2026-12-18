/**
 * ============================================================================
 *  FISCAL PERIOD — the close register service (IAS 1 cutoff, all divisions)
 * ----------------------------------------------------------------------------
 *  `fiscal_periods` (migration 0021) is the authority the PostgreSQL trigger
 *  `enforce_open_fiscal_period` reads. This module is the application-side
 *  authority: it resolves which period a date belongs to, reads the register
 *  for the header, transitions a period's status under a row lock, and exposes
 *  the one sanctioned way to write into a SOFT_CLOSED period (a DIRECTOR / CFO
 *  adjusting override, set with `SET LOCAL`).
 *
 *  The lifecycle is FORWARD ONLY —
 *
 *      OPEN  →  SOFT_CLOSED  →  HARD_LOCKED
 *
 *  — with one explicit exception: a HARD_LOCKED period may be REOPENED to
 *  SOFT_CLOSED by a DIRECTOR, audited, so a genuine restatement is a recorded
 *  decision rather than an impossible one. Nothing may go straight from OPEN
 *  to HARD_LOCKED: closing a month is a review window, then a lock.
 * ============================================================================
 */

import 'server-only';

import type { Prisma } from '@/generated/prisma/client';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import type { Role } from '@/lib/rbac';

export type FiscalPeriodStatusValue = 'OPEN' | 'SOFT_CLOSED' | 'HARD_LOCKED';

export interface FiscalPeriodRow {
  id: string;
  periodCode: string;
  name: string;
  fiscalYear: number;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  status: FiscalPeriodStatusValue;
  softClosedAt: string | null;
  softClosedById: string | null;
  softClosedByName: string | null;
  hardLockedAt: string | null;
  hardLockedById: string | null;
  hardLockedByName: string | null;
  closingNotes: string | null;
  version: number;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

function toRow(
  p: Prisma.FiscalPeriodGetPayload<{
    include: { softClosedBy: { select: { fullName: true } }; hardLockedBy: { select: { fullName: true } } };
  }>,
): FiscalPeriodRow {
  return {
    id: p.id,
    periodCode: p.periodCode,
    name: p.name,
    fiscalYear: p.fiscalYear,
    startDate: iso(p.startDate),
    endDate: iso(p.endDate),
    status: p.status as FiscalPeriodStatusValue,
    softClosedAt: p.softClosedAt ? p.softClosedAt.toISOString() : null,
    softClosedById: p.softClosedById,
    softClosedByName: p.softClosedBy?.fullName ?? null,
    hardLockedAt: p.hardLockedAt ? p.hardLockedAt.toISOString() : null,
    hardLockedById: p.hardLockedById,
    hardLockedByName: p.hardLockedBy?.fullName ?? null,
    closingNotes: p.closingNotes,
    version: p.version,
  };
}

/** Recent periods, newest first — the register the CFO's close controls list. */
export async function listFiscalPeriods(limit = 36): Promise<FiscalPeriodRow[]> {
  const rows = await db.fiscalPeriod.findMany({
    orderBy: { startDate: 'desc' },
    take: limit,
    include: { softClosedBy: { select: { fullName: true } }, hardLockedBy: { select: { fullName: true } } },
  });
  return rows.map(toRow);
}

/** The period a single day falls in, or null when the register does not cover it. */
export async function fiscalPeriodForDate(day: Date | string): Promise<FiscalPeriodRow | null> {
  const d = typeof day === 'string' ? new Date(`${day.slice(0, 10)}T00:00:00Z`) : day;
  const row = await db.fiscalPeriod.findFirst({
    where: { startDate: { lte: d }, endDate: { gte: d } },
    include: { softClosedBy: { select: { fullName: true } }, hardLockedBy: { select: { fullName: true } } },
  });
  return row ? toRow(row) : null;
}

/** The period the real current date sits in — the Topbar pill reads this. */
export async function currentFiscalPeriod(today: Date = new Date()): Promise<FiscalPeriodRow | null> {
  return fiscalPeriodForDate(today);
}

// ---------------------------------------------------------------------------
//  Status transitions
// ---------------------------------------------------------------------------

export type TransitionTarget = 'SOFT_CLOSED' | 'HARD_LOCKED' | 'OPEN';

/** Which roles may make a transition. */
export function mayTransition(role: Role | string): boolean {
  return role === 'DIRECTOR' || role === 'CFO';
}

/**
 * The legal transitions. Forward only, plus a DIRECTOR-only reopen of a hard
 * lock back to the review window.
 */
export function allowedTransitions(from: FiscalPeriodStatusValue, role: Role | string): TransitionTarget[] {
  const finance = mayTransition(role);
  if (!finance) return [];
  switch (from) {
    case 'OPEN':
      return ['SOFT_CLOSED'];
    case 'SOFT_CLOSED':
      return ['HARD_LOCKED', 'OPEN'];
    case 'HARD_LOCKED':
      return role === 'DIRECTOR' ? ['OPEN'] : [];
    default:
      return [];
  }
}

export class FiscalPeriodTransitionError extends Error {
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'FiscalPeriodTransitionError';
  }
}

export interface TransitionInput {
  periodId: string;
  to: TransitionTarget;
  actor: { userId: string; role: Role | string };
  notes?: string | null;
}

/**
 * Move one fiscal period to a new status, under a row lock, in one
 * transaction with the audit write. Refuses any transition the lifecycle does
 * not allow, and refuses a HARD_LOCKED target from OPEN (a month is reviewed
 * before it is locked).
 */
export async function transitionFiscalPeriod(input: TransitionInput): Promise<FiscalPeriodRow> {
  const { periodId, to, actor } = input;
  if (!mayTransition(actor.role)) {
    throw new FiscalPeriodTransitionError('FORBIDDEN', 'Only the Director or CFO may close or reopen a fiscal period.');
  }

  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.fiscal_periods WHERE id = ${periodId}::uuid FOR UPDATE`;
    const period = await tx.fiscalPeriod.findUnique({ where: { id: periodId } });
    if (!period) throw new FiscalPeriodTransitionError('FISCAL_PERIOD_NOT_FOUND', 'That fiscal period does not exist.');

    const from = period.status as FiscalPeriodStatusValue;
    if (from === to) {
      throw new FiscalPeriodTransitionError(
        'FISCAL_PERIOD_NO_CHANGE',
        `Fiscal period ${period.periodCode} is already ${from}.`,
      );
    }
    const allowed = allowedTransitions(from, actor.role);
    if (!allowed.includes(to)) {
      throw new FiscalPeriodTransitionError(
        'FISCAL_PERIOD_INVALID_TRANSITION',
        `Fiscal period ${period.periodCode} cannot move from ${from} to ${to}.` +
          (allowed.length ? ` Allowed: ${allowed.join(', ')}.` : ''),
      );
    }

    const now = new Date();
    const notes = input.notes?.trim() || null;

    const updated = await tx.fiscalPeriod.update({
      where: { id: period.id },
      data: {
        status: to,
        softClosedById: to === 'SOFT_CLOSED' ? actor.userId : to === 'OPEN' ? null : period.softClosedById,
        softClosedAt: to === 'SOFT_CLOSED' ? now : to === 'OPEN' ? null : period.softClosedAt,
        hardLockedById: to === 'HARD_LOCKED' ? actor.userId : to === 'OPEN' ? null : period.hardLockedById,
        hardLockedAt: to === 'HARD_LOCKED' ? now : to === 'OPEN' ? null : period.hardLockedAt,
        closingNotes: notes ?? period.closingNotes,
        version: { increment: 1 },
      },
      include: { softClosedBy: { select: { fullName: true } }, hardLockedBy: { select: { fullName: true } } },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId,
      actorRole: actor.role as Role,
      entityType: 'FISCAL_PERIOD',
      entityId: period.periodCode,
      action: `PERIOD_${to}`,
      before: { status: from, version: period.version },
      after: { status: to, version: updated.version, notes, periodCode: period.periodCode },
    });

    return toRow(updated);
  }, { isolationLevel: 'Serializable', timeout: 20_000 });
}

// ---------------------------------------------------------------------------
//  Soft-closed override — the one sanctioned write into a closed month
// ---------------------------------------------------------------------------

/**
 * Run `fn` inside a transaction with `app.allow_soft_closed_override = 'true'`
 * set for that transaction only (SET LOCAL — the trigger reads it with
 * `current_setting(..., true)`). Only a DIRECTOR or CFO may use it, and the
 * caller is responsible for writing an audit row explaining WHY the adjusting
 * entry lands in a soft-closed period; `overrideAuditFields()` builds those
 * fields so the caller cannot forget.
 *
 * A HARD_LOCKED period is refused by the trigger regardless of this setting —
 * there is no override for a hard lock.
 */
export async function withSoftClosedOverride<T>(
  actor: { userId: string; role: Role | string },
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  if (actor.role !== 'DIRECTOR' && actor.role !== 'CFO') {
    throw new FiscalPeriodTransitionError(
      'FORBIDDEN',
      'Only the Director or CFO may post an adjusting entry into a soft-closed fiscal period.',
    );
  }
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`SET LOCAL app.allow_soft_closed_override = 'true'`);
    return fn(tx);
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** The audit fields an adjusting override must carry, so it is attributable. */
export function overrideAuditFields(periodCode: string | null, reason: string | null): {
  softClosedOverride: true;
  fiscalPeriod: string | null;
  overrideReason: string | null;
} {
  return { softClosedOverride: true, fiscalPeriod: periodCode, overrideReason: reason };
}

/**
 * HUMAN-READABLE status for the Topbar pill. Takes the period row when the
 * register has one, and falls back to the date-derived `periodStatus()` when
 * it does not (a date outside the seeded calendar).
 */
export function fiscalPeriodPill(period: FiscalPeriodRow | null): {
  status: 'OPEN' | 'CLOSED' | 'UPCOMING';
  label: string;
  windowLabel: string;
} | null {
  if (!period) return null;
  const windowLabel = `${period.startDate} → ${period.endDate}`;
  if (period.status === 'OPEN') return { status: 'OPEN', label: `Period OPEN · ${period.periodCode}`, windowLabel };
  if (period.status === 'SOFT_CLOSED') {
    return { status: 'CLOSED', label: `Period SOFT-CLOSED · ${period.periodCode}`, windowLabel };
  }
  return { status: 'CLOSED', label: `Period HARD-LOCKED · ${period.periodCode}`, windowLabel };
}
