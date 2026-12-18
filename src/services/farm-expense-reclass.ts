/**
 * ============================================================================
 *  FARM EXPENSE SITE RECLASSIFICATION — the audited cure for the NULL site
 * ----------------------------------------------------------------------------
 *  `expenses.farm_site_id` was added in migration 0020. Rows raised before that
 *  column existed — or by someone with no `FarmManager` record — carry
 *  `farm_site_id = NULL`, and the single-site daily report counts them
 *  separately as the "unattributed, excluded" alert (lib/farm-daily-report.ts
 *  → `unattributedExpenseCount`) rather than folding every site's costs into
 *  one figure. That alert is HONEST: it says "these costs belong to no site we
 *  can prove".
 *
 *  This service is the one sanctioned way to clear it: a DIRECTOR or CFO
 *  assigns a site to a named set of POULTRY_FARM expenses in a single
 *  transaction, and the before/after state of every row is written to the
 *  append-only audit trail. Nothing else changes — no amount, no date, no
 *  category.
 * ============================================================================
 */

import 'server-only';

import type { Prisma } from '@/generated/prisma/client';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import type { Role } from '@/lib/rbac';

export interface ReclassifyInput {
  expenseIds: string[];
  farmSiteId: string;
  actor: { userId: string; role: Role | string };
}

export interface ReclassifyResult {
  reclassified: number;
  skipped: number;
  farmSiteCode: string;
  totalNgn: string;
}

export class ReclassifyError extends Error {
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'ReclassifyError';
  }
}

/**
 * Assign `farmSiteId` to a set of POULTRY_FARM expenses that currently have no
 * site. Refuses any row that is not POULTRY_FARM, or that already has a site
 * (so a mis-click can never silently move an attributed cost to another site).
 */
export async function reclassifyUnassignedFarmExpenses(input: ReclassifyInput): Promise<ReclassifyResult> {
  const { actor, farmSiteId } = input;
  if (actor.role !== 'DIRECTOR' && actor.role !== 'CFO') {
    throw new ReclassifyError('FORBIDDEN', 'Only the Director or CFO may reclassify a farm expense to a site.');
  }
  const ids = [...new Set(input.expenseIds.filter(Boolean))];
  if (ids.length === 0) throw new ReclassifyError('NO_ROWS', 'Select at least one expense to reclassify.');

  return db.$transaction(async (tx) => {
    const site = await tx.farmSite.findUnique({ where: { id: farmSiteId }, select: { id: true, siteCode: true, isActive: true } });
    if (!site) throw new ReclassifyError('SITE_NOT_FOUND', 'That farm site does not exist.');
    if (!site.isActive) throw new ReclassifyError('SITE_INACTIVE', `Farm site ${site.siteCode} is inactive.`);

    // Lock the candidate rows in a stable order before deciding.
    await tx.$queryRawUnsafe(
      `SELECT id FROM public.expenses WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      ids,
    );
    const rows = await tx.expense.findMany({
      where: { id: { in: ids } },
      select: { id: true, expenseRef: true, division: true, farmSiteId: true, amountNgn: true },
    });
    if (rows.length !== ids.length) {
      throw new ReclassifyError('ROW_MISSING', 'One or more expenses no longer exist.');
    }
    const invalid = rows.filter((r) => r.division !== 'POULTRY_FARM' || r.farmSiteId !== null);
    if (invalid.length > 0) {
      throw new ReclassifyError(
        'NOT_ELIGIBLE',
        `${invalid.length} row(s) are not a POULTRY_FARM expense with no site (${invalid.map((r) => r.expenseRef).join(', ')}).`,
      );
    }

    let total = 0;
    for (const row of rows) {
      await tx.expense.update({ where: { id: row.id }, data: { farmSiteId: site.id } });
      total += Number(row.amountNgn);
      await recordAuditLog(tx, {
        actorId: actor.userId,
        actorRole: actor.role as Role,
        entityType: 'EXPENSE',
        entityId: row.id,
        action: 'RECLASSIFY_FARM_SITE',
        before: { farmSiteId: null, expenseRef: row.expenseRef, amountNgn: String(row.amountNgn) },
        after: { farmSiteId: site.id, farmSiteCode: site.siteCode, expenseRef: row.expenseRef, amountNgn: String(row.amountNgn) },
      });
    }

    return {
      reclassified: rows.length,
      skipped: 0,
      farmSiteCode: site.siteCode,
      totalNgn: total.toFixed(2),
    };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** The unassigned POULTRY_FARM expenses the CFO can reclassify. */
export async function listUnassignedFarmExpenses(limit = 100): Promise<
  Array<{ id: string; expenseRef: string; description: string; amountNgn: string; expenseDate: string }>
> {
  const rows = await db.expense.findMany({
    where: { division: 'POULTRY_FARM', farmSiteId: null },
    orderBy: { expenseDate: 'desc' },
    take: limit,
    select: { id: true, expenseRef: true, description: true, amountNgn: true, expenseDate: true },
  });
  return rows.map((r) => ({
    id: r.id,
    expenseRef: r.expenseRef,
    description: r.description,
    amountNgn: String(r.amountNgn),
    expenseDate: r.expenseDate.toISOString().slice(0, 10),
  }));
}

/** `Prisma` import is kept for the transaction client type in future edits. */
export type { Prisma };
