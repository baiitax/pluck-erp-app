'use server';

/**
 * ============================================================================
 *  STORE CHECK / STOCK RECONCILIATION — server actions (full CRUD)
 *  ---------------------------------------------------------------------------
 *  A store check never edits a purchase, a cleaning log or a dispatch. It
 *  writes a signed adjustment beside them and leaves every original row
 *  untouched, which is what keeps the record intact and the correction
 *  reversible:
 *
 *      POSTED    the adjustment is part of the stock position (it flows
 *                through the inventory engine into every calculation)
 *      PENDING   captured but not applied — free to edit or delete
 *      REJECTED  withdrawn; the stock effect is gone, the row and its reason
 *                survive so the decision remains on the record
 *
 *  Every mutation writes an `audit_logs` row inside the same transaction, so
 *  the audit trail and the change commit or roll back together.
 * ============================================================================
 */

import { getRequestAttribution } from '@/lib/request-ip';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { z } from 'zod';

import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { verifyPassword } from '@/lib/password';
import { requireActionSession } from '@/lib/session';
import { toDecimal, toKgString } from '@/lib/money';
import {
  computeReconciliationDelta,
  decideOverride,
  findStockCell,
  getStockOnHand,
  validateCountedKg,
  validateGrade,
  type ReconStage,
} from '@/services/stock-reconciliation-engine';

export interface ReconciliationActionState {
  error?: string;
  ok?: boolean;
  message?: string;
}

const storeCheckSchema = z.object({
  productId: z.string().uuid('Choose a product.'),
  stage: z.enum(['RAW', 'CLEAN', 'WASTE']),
  wasteGrade: z.string().trim().optional().or(z.literal('')),
  countedKg: z
    .string()
    .trim()
    .min(1, 'Enter the quantity the store counted.')
    .refine((v) => /^\d+(\.\d{1,3})?$/.test(v), 'Counted quantity must be a positive number with up to 3 decimals (no commas).'),
  countDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD for the count date.'),
  reason: z.string().trim().min(4, 'Say why the store differs from the books.').max(1000),
  adjustmentValueNgn: z
    .string()
    .trim()
    .optional()
    .or(z.literal(''))
    .refine((v) => !v || /^\d+(\.\d{1,2})?$/.test(v), 'Value must be a positive amount with up to 2 decimals.'),
});

/** Pages whose numbers move when a reconciliation is posted, voided or deleted. */
function revalidateStockSurfaces(): void {
  for (const path of [
    '/inventory/reconciliation',
    '/',
    '/dashboard/executive',
    '/dashboard/stock',
    '/dashboard/liquidity',
    '/reports/management',
  ]) {
    revalidatePath(path);
  }
}

function dayOf(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/** `REC-YYMMDD-NNN`, retried on collision. */
async function nextReconciliationRef(day: Date): Promise<string> {
  const stamp = `${String(day.getUTCFullYear()).slice(-2)}${String(day.getUTCMonth() + 1).padStart(2, '0')}${String(day.getUTCDate()).padStart(2, '0')}`;
  const taken = await db.stockReconciliation.count();
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const ref = `REC-${stamp}-${String(taken + 1 + attempt).padStart(3, '0')}`;
    const clash = await db.stockReconciliation.findUnique({ where: { reconciliationRef: ref }, select: { id: true } });
    if (!clash) return ref;
  }
  return `REC-${stamp}-${Date.now().toString().slice(-6)}`;
}

/**
 * Resolve the stock cell a check is being made against and compute the
 * adjustment from the live position at the count date.
 */
async function resolveCheck(
  productId: string,
  stage: ReconStage,
  wasteGrade: string,
  countedKg: string,
  countDate: string,
): Promise<{ error: string } | { cell: NonNullable<ReturnType<typeof findStockCell>>; delta: ReturnType<typeof computeReconciliationDelta> }> {
  const gradeError = validateGrade(stage, wasteGrade || null);
  if (gradeError) return { error: gradeError };

  const counted = toDecimal(countedKg);
  const countedError = validateCountedKg(counted);
  if (countedError) return { error: countedError };

  const cells = await getStockOnHand(dayOf(countDate));
  const cell = findStockCell(cells, productId, stage, stage === 'WASTE' ? wasteGrade : null);
  if (!cell) {
    return {
      error:
        stage === 'WASTE'
          ? `No ${wasteGrade.replace(/_/g, ' ').toLowerCase()} balance is tracked for this product.`
          : 'That product and stage could not be resolved on the stock register.',
    };
  }
  const delta = computeReconciliationDelta(counted, cell.onHandKg);
  if (delta.adjustmentKg.isZero()) {
    // `chk_reconciliations_nonzero` forbids a no-op posting, and rightly so: a
    // zero adjustment is a statement that the store and the books agree, which
    // needs no movement. Say it plainly instead of letting a constraint speak.
    return {
      error: `${cell.label} already reads ${cell.onHandKg.toFixed(3)} kg and the store counted the same. There is nothing to adjust, so no record was created.`,
    };
  }
  return { cell, delta };
}

// ---------------------------------------------------------------------------
//  CREATE
// ---------------------------------------------------------------------------

export async function createStoreCheckAction(
  _prev: ReconciliationActionState,
  formData: FormData,
): Promise<ReconciliationActionState> {
  let session;
  try {
    session = await requireActionSession('reconciliation.capture');
  } catch (e) {
    return { error: (e as Error).message };
  }

  const parsed = storeCheckSchema.safeParse({
    productId: formData.get('productId'),
    stage: formData.get('stage'),
    wasteGrade: formData.get('wasteGrade') ?? '',
    countedKg: formData.get('countedKg'),
    countDate: formData.get('countDate'),
    reason: formData.get('reason'),
    adjustmentValueNgn: formData.get('adjustmentValueNgn') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const d = parsed.data;

  const resolved = await resolveCheck(d.productId, d.stage, d.wasteGrade ?? '', d.countedKg, d.countDate);
  if ('error' in resolved) return { error: resolved.error };
  const { cell, delta } = resolved;

  const reconciliationRef = await nextReconciliationRef(dayOf(d.countDate));
  try {
    await db.$transaction(async (tx) => {
      const created = await tx.stockReconciliation.create({
        data: {
          reconciliationRef,
          productId: cell.productId,
          stage: d.stage,
          wasteGrade: d.stage === 'WASTE' ? (d.wasteGrade as never) : null,
          isOpeningStock: false,
          countDate: dayOf(d.countDate),
          systemQtyKg: toKgString(cell.onHandKg),
          countedQtyKg: toKgString(toDecimal(d.countedKg)),
          adjustmentQtyKg: toKgString(delta.adjustmentKg),
          adjustmentValueNgn: d.adjustmentValueNgn ? toDecimal(d.adjustmentValueNgn).toFixed(2) : null,
          reason: d.reason,
          status: 'PENDING',
          createdById: session.userId,
        },
      });

      await writeAudit(tx, {
        actorId: session.userId,
        actorRole: session.role,
        entityType: 'STOCK_RECONCILIATION',
        entityId: created.id,
        action: 'CREATE',
        after: {
          reconciliationRef,
          product: cell.label,
          countDate: d.countDate,
          systemQtyKg: cell.onHandKg.toFixed(3),
          countedQtyKg: toDecimal(d.countedKg).toFixed(3),
          adjustmentKg: delta.adjustmentKg.toFixed(3),
          direction: delta.direction,
          reason: d.reason,
        },
      });
    });
  } catch (e) {
    const message = (e as Error).message;
    if (message.includes('uq_reconciliation_count_raw_clean') || message.includes('uq_reconciliation_count_waste')) {
      return { error: 'That product, stage and date already has a live check. Edit that record instead of adding a second one.' };
    }
    if (message.includes('chk_reconciliations_nonzero')) {
      return { error: 'The count matches the books, so there is nothing to adjust. No record was created.' };
    }
    return { error: message };
  }

  revalidateStockSurfaces();
  const verb = delta.direction === 'INCREASE' ? 'adds' : delta.direction === 'DECREASE' ? 'removes' : 'leaves unchanged';
  return {
    ok: true,
    message: `${reconciliationRef} captured — ${cell.label}: system ${cell.onHandKg.toFixed(3)} kg, counted ${toDecimal(d.countedKg).toFixed(3)} kg, ${verb} ${delta.adjustmentKg.abs().toFixed(3)} kg. Post it to apply.`,
  };
}

// ---------------------------------------------------------------------------
//  UPDATE — only while the adjustment has not been posted
// ---------------------------------------------------------------------------

export async function updateStoreCheckAction(
  _prev: ReconciliationActionState,
  formData: FormData,
): Promise<ReconciliationActionState> {
  let session;
  try {
    session = await requireActionSession('reconciliation.capture');
  } catch (e) {
    return { error: (e as Error).message };
  }

  const id = String(formData.get('id') ?? '');
  if (!z.string().uuid().safeParse(id).success) return { error: 'Unknown reconciliation.' };

  const parsed = storeCheckSchema.safeParse({
    productId: formData.get('productId'),
    stage: formData.get('stage'),
    wasteGrade: formData.get('wasteGrade') ?? '',
    countedKg: formData.get('countedKg'),
    countDate: formData.get('countDate'),
    reason: formData.get('reason'),
    adjustmentValueNgn: formData.get('adjustmentValueNgn') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const d = parsed.data;

  const existing = await db.stockReconciliation.findUnique({ where: { id } });
  if (!existing) return { error: 'Reconciliation not found.' };
  if (existing.status !== 'PENDING') {
    return { error: `${existing.reconciliationRef} is ${existing.status}. Only a pending record can be edited — void it and capture a new check instead.` };
  }

  const resolved = await resolveCheck(d.productId, d.stage, d.wasteGrade ?? '', d.countedKg, d.countDate);
  if ('error' in resolved) return { error: resolved.error };
  const { cell, delta } = resolved;

  try {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM public.stock_reconciliations WHERE id = ${id}::uuid FOR UPDATE`;
      await tx.stockReconciliation.update({
        where: { id },
        data: {
          productId: cell.productId,
          stage: d.stage,
          wasteGrade: d.stage === 'WASTE' ? (d.wasteGrade as never) : null,
          countDate: dayOf(d.countDate),
          systemQtyKg: toKgString(cell.onHandKg),
          countedQtyKg: toKgString(toDecimal(d.countedKg)),
          adjustmentQtyKg: toKgString(delta.adjustmentKg),
          adjustmentValueNgn: d.adjustmentValueNgn ? toDecimal(d.adjustmentValueNgn).toFixed(2) : null,
          reason: d.reason,
        },
      });
      await writeAudit(tx, {
        actorId: session.userId,
        actorRole: session.role,
        entityType: 'STOCK_RECONCILIATION',
        entityId: id,
        action: 'UPDATE',
        before: {
          product: existing.productId,
          stage: existing.stage,
          wasteGrade: existing.wasteGrade,
          systemQtyKg: existing.systemQtyKg?.toString() ?? null,
          countedQtyKg: existing.countedQtyKg?.toString() ?? null,
          adjustmentKg: existing.adjustmentQtyKg.toString(),
          countDate: existing.countDate ? existing.countDate.toISOString().slice(0, 10) : null,
          reason: existing.reason,
        },
        after: {
          product: cell.label,
          stage: d.stage,
          wasteGrade: d.wasteGrade || null,
          systemQtyKg: cell.onHandKg.toFixed(3),
          countedQtyKg: toDecimal(d.countedKg).toFixed(3),
          adjustmentKg: delta.adjustmentKg.toFixed(3),
          countDate: d.countDate,
          reason: d.reason,
        },
      });
    });
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidateStockSurfaces();
  return { ok: true, message: `${existing.reconciliationRef} updated — adjustment now ${delta.adjustmentKg.toFixed(3)} kg.` };
}

// ---------------------------------------------------------------------------
//  POST / VOID
// ---------------------------------------------------------------------------

/**
 * SECURITY PROTOCOL — what must be true before stock is overridden.
 *
 *   1. AUTHORITY   the actor holds `reconciliation.approve`
 *   2. POSSESSION  they re-enter their own password. Holding an open session is
 *                  not enough: an unattended screen must not be able to move
 *                  stock. Checked against the stored hash, never a bypass path.
 *   3. SEPARATION  the person who captured the check may not also approve it —
 *                  one pair of hands cannot both state and confirm a variance.
 *                  A DIRECTOR may break this, but only by writing down why, and
 *                  that justification is stored on the record and in the audit.
 *
 * Every refusal is written to `audit_logs` as `OVERRIDE_REFUSED` with the IP, so
 * failed attempts are evidence rather than silence.
 */
async function requestIp(): Promise<string | null> {
  try {
    const attribution = getRequestAttribution(await headers());
    return attribution.ipAddress === 'unknown' ? null : attribution.ipAddress;
  } catch {
    return null;
  }
}

export interface OverrideActionState {
  error?: string;
  ok?: boolean;
  message?: string;
}

export async function postStoreCheckAction(
  _prev: OverrideActionState,
  formData: FormData,
): Promise<OverrideActionState> {
  let session;
  try {
    session = await requireActionSession('reconciliation.approve');
  } catch (e) {
    return { error: (e as Error).message };
  }

  const id = String(formData.get('id') ?? '');
  if (!z.string().uuid().safeParse(id).success) return { error: 'Unknown reconciliation.' };
  const password = String(formData.get('password') ?? '');
  const justification = String(formData.get('justification') ?? '').trim();
  const ip = await requestIp();

  const record = await db.stockReconciliation.findUnique({
    where: { id },
    select: {
      id: true,
      reconciliationRef: true,
      status: true,
      stage: true,
      wasteGrade: true,
      adjustmentQtyKg: true,
      createdById: true,
      product: { select: { name: true } },
    },
  });
  if (!record) return { error: 'Reconciliation not found.' };
  if (record.status !== 'PENDING') {
    return { error: `${record.reconciliationRef} is ${record.status}. Only a pending check can be posted.` };
  }

  // 2 — POSSESSION
  if (!password) return { error: 'Enter your password to confirm the override.' };
  const actor = await db.user.findUnique({ where: { id: session.userId }, select: { passwordHash: true } });
  const valid = actor ? await verifyPassword(password, actor.passwordHash) : false;
  if (!valid) {
    await db.$transaction(async (tx) => {
      await writeAudit(tx, {
        actorId: session.userId,
        actorRole: session.role,
        entityType: 'STOCK_RECONCILIATION',
        entityId: id,
        action: 'OVERRIDE_REFUSED',
        ipAddress: ip,
        after: { reason: 'PASSWORD_MISMATCH', reconciliationRef: record.reconciliationRef },
      });
    });
    return { error: 'That password is not correct. The override was refused and logged.' };
  }

  // 3 — SEPARATION OF DUTIES
  const decision = decideOverride({
    role: session.role,
    isCapturer: record.createdById === session.userId,
    justification,
  });
  if (!decision.allow) {
    await db.$transaction(async (tx) => {
      await writeAudit(tx, {
        actorId: session.userId,
        actorRole: session.role,
        entityType: 'STOCK_RECONCILIATION',
        entityId: id,
        action: 'OVERRIDE_REFUSED',
        ipAddress: ip,
        after: { reason: decision.code, reconciliationRef: record.reconciliationRef },
      });
    });
    return { error: decision.message };
  }
  const selfApproval = decision.selfApproval;

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.stock_reconciliations WHERE id = ${id}::uuid FOR UPDATE`;
    const fresh = await tx.stockReconciliation.findUniqueOrThrow({ where: { id } });
    if (fresh.status !== 'PENDING') return;

    await tx.stockReconciliation.update({
      where: { id },
      data: {
        status: 'POSTED',
        approvedById: session.userId,
        approvedAt: new Date(),
        postedAt: new Date(),
        ...(selfApproval ? { reason: `${fresh.reason} | SELF-APPROVED: ${justification}` } : {}),
      },
    });

    await writeAudit(tx, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'STOCK_RECONCILIATION',
      entityId: id,
      action: 'POST',
      ipAddress: ip,
      before: { status: 'PENDING' },
      after: {
        status: 'POSTED',
        reconciliationRef: fresh.reconciliationRef,
        product: record.product.name,
        stage: fresh.stage,
        wasteGrade: fresh.wasteGrade,
        adjustmentKg: fresh.adjustmentQtyKg.toString(),
        // The three facts a later reviewer needs to judge this override.
        authority: 'reconciliation.approve',
        reauthenticated: true,
        selfApproved: selfApproval,
        justification: selfApproval ? justification : null,
      },
    });
  });

  revalidateStockSurfaces();
  return {
    ok: true,
    message: `${record.reconciliationRef} posted — ${record.adjustmentQtyKg.gt(0) ? '+' : ''}${record.adjustmentQtyKg.toFixed(3)} kg is now in the stock position.`,
  };
}

export async function voidStoreCheckAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('reconciliation.approve');
  const id = String(formData.get('id') ?? '');
  if (!z.string().uuid().safeParse(id).success) throw new Error('Unknown reconciliation.');
  const note = String(formData.get('note') ?? '').trim();

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.stock_reconciliations WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.stockReconciliation.findUniqueOrThrow({ where: { id } });
    if (r.status !== 'PENDING' && r.status !== 'POSTED') return;
    await tx.stockReconciliation.update({
      where: { id },
      data: {
        status: 'REJECTED',
        approvedById: session.userId,
        approvedAt: new Date(),
        // Keep the withdrawal reason on the record itself, not only in the audit log.
        reason: note ? `${r.reason} | VOIDED: ${note}` : r.reason,
      },
    });
    await writeAudit(tx, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'STOCK_RECONCILIATION',
      entityId: id,
      action: 'VOID',
      before: { status: r.status, adjustmentKg: r.adjustmentQtyKg.toString() },
      after: { status: 'REJECTED', note: note || null, reconciliationRef: r.reconciliationRef },
    });
  });

  revalidateStockSurfaces();
}

// ---------------------------------------------------------------------------
//  DELETE — drafts and withdrawals only; a posted record must be voided first
// ---------------------------------------------------------------------------

export async function deleteStoreCheckAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('reconciliation.approve');
  const id = String(formData.get('id') ?? '');
  if (!z.string().uuid().safeParse(id).success) throw new Error('Unknown reconciliation.');

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.stock_reconciliations WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.stockReconciliation.findUniqueOrThrow({ where: { id } });
    if (r.status === 'POSTED') {
      throw new Error('A posted reconciliation cannot be deleted — void it first so the reversal stays on the record.');
    }
    if (r.stockCountId) {
      throw new Error('This reconciliation was raised from a stock count and cannot be deleted.');
    }
    await tx.stockReconciliation.delete({ where: { id } });
    // The row is gone; the audit entry is the surviving record of what it said.
    await writeAudit(tx, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'STOCK_RECONCILIATION',
      entityId: id,
      action: 'DELETE',
      before: {
        reconciliationRef: r.reconciliationRef,
        productId: r.productId,
        stage: r.stage,
        wasteGrade: r.wasteGrade,
        status: r.status,
        countDate: r.countDate ? r.countDate.toISOString().slice(0, 10) : null,
        systemQtyKg: r.systemQtyKg?.toString() ?? null,
        countedQtyKg: r.countedQtyKg?.toString() ?? null,
        adjustmentKg: r.adjustmentQtyKg.toString(),
        reason: r.reason,
      },
    });
  });

  revalidateStockSurfaces();
}
