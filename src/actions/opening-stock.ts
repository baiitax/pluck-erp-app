'use server';

/**
 * ============================================================================
 *  SEASON OPENING STOCK — server actions (add / revise / void / restore)
 *  ---------------------------------------------------------------------------
 *  The opening balance is the one figure the store states rather than derives.
 *  It is therefore posted as a reconciliation of its own kind
 *  (`is_opening_stock = true`) instead of being written into a table the
 *  engines never read:
 *
 *      adjustment = opening − system-on-hand at the entry date
 *
 *  so the season's baseline lands in the same signed movement stream every
 *  screen already reads — stock position, valuation, costing, dashboards, the
 *  season reports — and the ERP's own purchases, cleaning logs and dispatches
 *  stay untouched beside it.
 *
 *  Auditable by construction: every action writes an `audit_logs` row in the
 *  same transaction as the change, carrying the actor, the role, the request
 *  IP, and the figure before and after. A posted opening can be revised (the
 *  audit row keeps both values), voided (the row survives as REJECTED) or
 *  restored. Nothing disappears.
 * ============================================================================
 */

import { getRequestAttribution } from '@/lib/request-ip';
import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { z } from 'zod';

import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { requireActionSession } from '@/lib/session';
import { toDecimal, toKgString } from '@/lib/money';
import { seasonBoundsOf, seasonYearOf } from '@/lib/period';
import {
  computeReconciliationDelta,
  findStockCell,
  getStockOnHand,
  validateCountedKg,
  validateGrade,
  wasteGradeLabel,
  MIN_OPENING_REASON,
  type ReconStage,
} from '@/services/stock-reconciliation-engine';

export interface OpeningStockState {
  error?: string;
  ok?: boolean;
  message?: string;
}

const openingSchema = z.object({
  productId: z.string().uuid('Choose a product.'),
  stage: z.enum(['RAW', 'CLEAN', 'WASTE']),
  wasteGrade: z.string().trim().optional().or(z.literal('')),
  openingKg: z
    .string()
    .trim()
    .min(1, 'Enter the opening quantity.')
    .refine((v) => /^\d+(\.\d{1,3})?$/.test(v), 'Opening quantity must be a positive number with up to 3 decimals (no commas).'),
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD for the date.'),
  reason: z
    .string()
    .trim()
    .min(MIN_OPENING_REASON, `Say where the opening figure comes from — at least ${MIN_OPENING_REASON} characters.`)
    .max(1000),
});

function revalidateStockSurfaces(): void {
  for (const path of [
    '/inventory/opening-stock',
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

async function requestIp(): Promise<string | null> {
  try {
    const attribution = getRequestAttribution(await headers());
    return attribution.ipAddress === 'unknown' ? null : attribution.ipAddress;
  } catch {
    return null;
  }
}

/** `OS-YYMMDD-NNN`, retried on collision. */
async function nextOpeningRef(day: Date): Promise<string> {
  const stamp = `${String(day.getUTCFullYear()).slice(-2)}${String(day.getUTCMonth() + 1).padStart(2, '0')}${String(day.getUTCDate()).padStart(2, '0')}`;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const ref = `OS-${stamp}-${String(attempt + 1).padStart(3, '0')}`;
    const clash = await db.stockReconciliation.findUnique({ where: { reconciliationRef: ref }, select: { id: true } });
    if (!clash) return ref;
  }
  return `OS-${stamp}-${Date.now().toString().slice(-6)}`;
}

/** One live opening balance per product + stage + grade per season. */
async function liveOpeningFor(
  productId: string,
  stage: ReconStage,
  wasteGrade: string | null,
  entryDate: Date,
  excludeId?: string,
): Promise<{ reconciliationRef: string; countedQtyKg: unknown; countDate: Date | null } | null> {
  const { start, end } = seasonBoundsOf(seasonYearOf(entryDate));
  const row = await db.stockReconciliation.findFirst({
    where: {
      productId,
      stage,
      wasteGrade: stage === 'WASTE' ? (wasteGrade as never) : null,
      isOpeningStock: true,
      status: { in: ['PENDING', 'POSTED'] },
      countDate: { gte: start, lte: end },
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { reconciliationRef: true, countedQtyKg: true, countDate: true },
  });
  return row;
}

// ---------------------------------------------------------------------------
//  CREATE — the season opens at the figure the store states
// ---------------------------------------------------------------------------

export async function createOpeningStockAction(
  _prev: OpeningStockState,
  formData: FormData,
): Promise<OpeningStockState> {
  let session;
  try {
    // Setting the season's baseline is an approval-level act, not a capture.
    session = await requireActionSession('reconciliation.approve');
  } catch (e) {
    return { error: (e as Error).message };
  }

  const parsed = openingSchema.safeParse({
    productId: formData.get('productId'),
    stage: formData.get('stage'),
    wasteGrade: formData.get('wasteGrade') ?? '',
    openingKg: formData.get('openingKg'),
    entryDate: formData.get('entryDate'),
    reason: formData.get('reason'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const d = parsed.data;

  const gradeError = validateGrade(d.stage, d.wasteGrade || null);
  if (gradeError) return { error: gradeError };

  const opening = toDecimal(d.openingKg);
  const kgError = validateCountedKg(opening);
  if (kgError) return { error: kgError };

  const entryDate = dayOf(d.entryDate);
  const seasonYear = seasonYearOf(entryDate);

  const existing = await liveOpeningFor(d.productId, d.stage, d.wasteGrade || null, entryDate);
  if (existing) {
    return {
      error: `${existing.reconciliationRef} already sets this opening at ${toDecimal(String(existing.countedQtyKg ?? '0')).toFixed(3)} kg for the season. Revise that record instead of adding a second one.`,
    };
  }

  const cells = await getStockOnHand(entryDate);
  const cell = findStockCell(cells, d.productId, d.stage, d.stage === 'WASTE' ? d.wasteGrade || null : null);
  if (!cell) {
    return {
      error:
        d.stage === 'WASTE'
          ? `No ${(d.wasteGrade || '').replace(/_/g, ' ').toLowerCase()} balance is tracked for this product.`
          : 'That product and stage could not be resolved on the stock register.',
    };
  }

  const delta = computeReconciliationDelta(opening, cell.onHandKg);
  if (delta.adjustmentKg.isZero()) {
    return {
      error: `${cell.label} already reads ${cell.onHandKg.toFixed(3)} kg, so an opening of the same figure would post nothing. No record was created.`,
    };
  }

  const reconciliationRef = await nextOpeningRef(entryDate);
  const ip = await requestIp();

  try {
    await db.$transaction(async (tx) => {
      const created = await tx.stockReconciliation.create({
        data: {
          reconciliationRef,
          productId: cell.productId,
          stage: d.stage,
          wasteGrade: d.stage === 'WASTE' ? (d.wasteGrade as never) : null,
          isOpeningStock: true,
          countDate: entryDate,
          systemQtyKg: toKgString(cell.onHandKg),
          countedQtyKg: toKgString(opening),
          adjustmentQtyKg: toKgString(delta.adjustmentKg),
          reason: d.reason,
          status: 'POSTED',
          createdById: session.userId,
          approvedById: session.userId,
          approvedAt: new Date(),
          postedAt: new Date(),
        },
      });

      await writeAudit(tx, {
        actorId: session.userId,
        actorRole: session.role,
        entityType: 'STOCK_RECONCILIATION',
        entityId: created.id,
        action: 'POST_OPENING',
        ipAddress: ip,
        before: { systemQtyKg: cell.onHandKg.toFixed(3) },
        after: {
          reconciliationRef,
          openingStock: true,
          season: seasonYear,
          product: cell.label,
          entryDate: d.entryDate,
          openingKg: opening.toFixed(3),
          adjustmentKg: delta.adjustmentKg.toFixed(3),
          reason: d.reason,
        },
      });
    });
  } catch (e) {
    const message = (e as Error).message;
    if (message.includes('chk_reconciliations_nonzero')) {
      return { error: 'That opening matches the books already, so there is nothing to post. No record was created.' };
    }
    if (message.includes('uq_reconciliation_count_raw_clean') || message.includes('uq_reconciliation_count_waste')) {
      return {
        error:
          'Another live record already covers this product, stage and date (a reset or an earlier adjustment). Use the date of the physical count, or revise the existing record.',
      };
    }
    return { error: message };
  }

  revalidateStockSurfaces();
  const label = d.stage === 'WASTE' && d.wasteGrade ? ` · ${wasteGradeLabel(d.wasteGrade)}` : '';
  return {
    ok: true,
    message: `${reconciliationRef} posted — ${cell.productName}${label} opens Season ${seasonYear} at ${opening.toFixed(3)} kg (system was ${cell.onHandKg.toFixed(3)} kg, adjustment ${delta.adjustmentKg.toFixed(3)} kg).`,
  };
}

// ---------------------------------------------------------------------------
//  REVISE — correct a posted opening; both figures stay in the audit trail
// ---------------------------------------------------------------------------

export async function reviseOpeningStockAction(
  _prev: OpeningStockState,
  formData: FormData,
): Promise<OpeningStockState> {
  let session;
  try {
    session = await requireActionSession('reconciliation.approve');
  } catch (e) {
    return { error: (e as Error).message };
  }

  const parsed = openingSchema.safeParse({
    productId: formData.get('productId'),
    stage: formData.get('stage'),
    wasteGrade: formData.get('wasteGrade') ?? '',
    openingKg: formData.get('openingKg'),
    entryDate: formData.get('entryDate'),
    reason: formData.get('reason'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input.' };
  const d = parsed.data;

  const id = String(formData.get('id') ?? '');
  if (!z.string().uuid().safeParse(id).success) return { error: 'Unknown opening stock record.' };

  const opening = toDecimal(d.openingKg);
  const kgError = validateCountedKg(opening);
  if (kgError) return { error: kgError };

  const entryDate = dayOf(d.entryDate);

  try {
    await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM public.stock_reconciliations WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.stockReconciliation.findUniqueOrThrow({ where: { id } });
      if (!row.isOpeningStock) throw new Error('That record is a store check, not an opening balance.');
      if (row.status === 'REJECTED') throw new Error('That opening has been voided — restore it before revising.');

      const beforeCounted = toDecimal(row.countedQtyKg?.toString() ?? '0');
      const beforeAdjustment = toDecimal(row.adjustmentQtyKg.toString());
      // Shift the posted adjustment by the change in the stated figure, so the
      // cell lands on the new opening without re-reading a position that has
      // since moved.
      const shift = opening.minus(beforeCounted);
      const nextAdjustment = beforeAdjustment.plus(shift);
      if (nextAdjustment.isZero()) throw new Error('That revision would leave the balance exactly where it is, so nothing was changed.');

      await tx.stockReconciliation.update({
        where: { id },
        data: {
          stage: d.stage,
          wasteGrade: d.stage === 'WASTE' ? (d.wasteGrade as never) : null,
          countDate: entryDate,
          countedQtyKg: toKgString(opening),
          adjustmentQtyKg: toKgString(nextAdjustment),
          reason: d.reason,
          approvedById: session.userId,
          approvedAt: new Date(),
          postedAt: new Date(),
        },
      });

      await writeAudit(tx, {
        actorId: session.userId,
        actorRole: session.role,
        entityType: 'STOCK_RECONCILIATION',
        entityId: id,
        action: 'REVISE_OPENING',
        ipAddress: await requestIp(),
        before: {
          reconciliationRef: row.reconciliationRef,
          openingKg: beforeCounted.toFixed(3),
          adjustmentKg: beforeAdjustment.toFixed(3),
          entryDate: row.countDate ? row.countDate.toISOString().slice(0, 10) : null,
          reason: row.reason,
        },
        after: {
          reconciliationRef: row.reconciliationRef,
          openingKg: opening.toFixed(3),
          adjustmentKg: nextAdjustment.toFixed(3),
          entryDate: d.entryDate,
          reason: d.reason,
        },
      });
    });
  } catch (e) {
    return { error: (e as Error).message };
  }

  revalidateStockSurfaces();
  return { ok: true, message: `Opening revised to ${opening.toFixed(3)} kg. Both figures are on the audit trail.` };
}

// ---------------------------------------------------------------------------
//  VOID / RESTORE / DELETE
// ---------------------------------------------------------------------------

export async function voidOpeningStockAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('reconciliation.approve');
  const id = String(formData.get('id') ?? '');
  if (!z.string().uuid().safeParse(id).success) throw new Error('Unknown opening stock record.');
  const note = String(formData.get('note') ?? '').trim();
  if (note.length < MIN_OPENING_REASON) {
    throw new Error(`Say why the opening is being withdrawn — at least ${MIN_OPENING_REASON} characters.`);
  }

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.stock_reconciliations WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.stockReconciliation.findUniqueOrThrow({ where: { id } });
    if (!r.isOpeningStock) throw new Error('That record is a store check, not an opening balance.');
    if (r.status === 'REJECTED') return;

    await tx.stockReconciliation.update({
      where: { id },
      data: {
        status: 'REJECTED',
        approvedById: session.userId,
        approvedAt: new Date(),
        reason: `${r.reason} | VOIDED: ${note}`,
      },
    });

    await writeAudit(tx, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'STOCK_RECONCILIATION',
      entityId: id,
      action: 'VOID_OPENING',
      ipAddress: await requestIp(),
      before: { status: r.status, openingKg: r.countedQtyKg?.toString() ?? null, adjustmentKg: r.adjustmentQtyKg.toString() },
      after: { status: 'REJECTED', reconciliationRef: r.reconciliationRef, note },
    });
  });

  revalidateStockSurfaces();
}

export async function restoreOpeningStockAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('reconciliation.approve');
  const id = String(formData.get('id') ?? '');
  if (!z.string().uuid().safeParse(id).success) throw new Error('Unknown opening stock record.');

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.stock_reconciliations WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.stockReconciliation.findUniqueOrThrow({ where: { id } });
    if (!r.isOpeningStock) throw new Error('That record is a store check, not an opening balance.');
    if (r.status !== 'REJECTED') return;

    await tx.stockReconciliation.update({
      where: { id },
      data: {
        status: 'POSTED',
        approvedById: session.userId,
        approvedAt: new Date(),
        postedAt: new Date(),
      },
    });

    await writeAudit(tx, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'STOCK_RECONCILIATION',
      entityId: id,
      action: 'RESTORE_OPENING',
      ipAddress: await requestIp(),
      before: { status: 'REJECTED' },
      after: { status: 'POSTED', reconciliationRef: r.reconciliationRef, openingKg: r.countedQtyKg?.toString() ?? null },
    });
  });

  revalidateStockSurfaces();
}

export async function deleteOpeningStockAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('reconciliation.approve');
  const id = String(formData.get('id') ?? '');
  if (!z.string().uuid().safeParse(id).success) throw new Error('Unknown opening stock record.');

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.stock_reconciliations WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.stockReconciliation.findUniqueOrThrow({ where: { id } });
    if (!r.isOpeningStock) throw new Error('That record is a store check, not an opening balance.');
    if (r.status === 'POSTED') {
      throw new Error('A posted opening cannot be deleted — void it first so the withdrawal stays on the record.');
    }

    await tx.stockReconciliation.delete({ where: { id } });
    await writeAudit(tx, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'STOCK_RECONCILIATION',
      entityId: id,
      action: 'DELETE_OPENING',
      ipAddress: await requestIp(),
      before: {
        reconciliationRef: r.reconciliationRef,
        productId: r.productId,
        stage: r.stage,
        wasteGrade: r.wasteGrade,
        status: r.status,
        openingKg: r.countedQtyKg?.toString() ?? null,
        adjustmentKg: r.adjustmentQtyKg.toString(),
        reason: r.reason,
      },
    });
  });

  revalidateStockSurfaces();
}
