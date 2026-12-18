'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import type { Decimal } from 'decimal.js';
import { writeAudit } from '@/lib/audit';
import { requireActionSession } from '@/lib/session';
import { money, toDecimal, toKgString, toMoneyString } from '@/lib/money';
import { assertDualControl, dualControlAuditFields, readJustification, selfApprovalReasonSuffix } from '@/lib/dual-control';
import { cleaningLogSchema, powderMillingSchema, reconciliationSchema, stockCountSchema, transferSchema, expenseCategorySchema } from '@/schemas';
import { readSystemQuantity, countVariance, withGradeNote } from '@/actions/stock-count-system';
import { allocateRef } from '@/lib/ref-sequence';

export interface ActionState { error?: string; ok?: boolean; message?: string }

export async function createCleaningLogAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('cleaning.capture'); } catch (e) { return { error: (e as Error).message }; }

  const payload = Object.fromEntries(formData.entries());
  for (const field of ['redGumKg', 'dangerKg', 'stoneGumKg', 'tsakiKg', 'dustKg', 'grade3Kg', 'powderKg', 'grade2SpecialKg']) {
    if (payload[field] === '' || payload[field] === undefined) payload[field] = '0';
  }
  const parsed = cleaningLogSchema.safeParse(payload);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;

  const waste = [d.redGumKg, d.dangerKg, d.stoneGumKg, d.tsakiKg, d.dustKg, d.grade3Kg, d.powderKg, d.grade2SpecialKg].reduce((sum, value) => sum.plus(value), toDecimal('0'));
  const unseenLoss = toDecimal(d.rawUsedKg).minus(d.cleanOutputKg).minus(waste);
  // Allocated inside the transaction that inserts it (see lib/ref-sequence.ts):
  // two cleaners saving in the same minute used to be handed the same number
  // and the second insert died on the unique index.
  const logRef = await db.$transaction(async (tx) => {
    const ref = await allocateRef(tx, { prefix: 'CLN', table: 'daily_cleaning_logs', column: 'log_ref' });
    const log = await tx.dailyCleaningLog.create({
      data: {
        logRef: ref, productId: d.productId, productionDate: new Date(d.productionDate),
        rawUsedKg: toKgString(d.rawUsedKg), cleanOutputKg: toKgString(d.cleanOutputKg),
        redGumKg: toKgString(d.redGumKg), dangerKg: toKgString(d.dangerKg), stoneGumKg: toKgString(d.stoneGumKg),
        tsakiKg: toKgString(d.tsakiKg), dustKg: toKgString(d.dustKg), grade3Kg: toKgString(d.grade3Kg),
        powderKg: toKgString(d.powderKg), grade2SpecialKg: toKgString(d.grade2SpecialKg), unseenLossKg: toKgString(unseenLoss),
        status: 'SUBMITTED', notes: d.notes || null, recordedById: session.userId,
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'DAILY_CLEANING_LOG', entityId: log.id, action: 'CREATE', after: { logRef: ref, rawUsedKg: toKgString(d.rawUsedKg), cleanOutputKg: toKgString(d.cleanOutputKg) } });
    return ref;
  });
  revalidatePath('/inventory/daily-cleaning');
  revalidatePath('/inventory/daily-cleaning/approve');
  revalidatePath('/');
  revalidatePath('/dashboard/executive');
  revalidatePath('/dashboard/stock');
  return { ok: true, message: `Cleaning log ${logRef} submitted for approval.` };
}

export async function approveCleaningLogAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('cleaning.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'APPROVED');
  const justification = readJustification(formData);
  if (!id) return;

  if (!['APPROVED', 'CANCELLED'].includes(decision)) throw new Error('Invalid cleaning log decision.');
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.daily_cleaning_logs WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.dailyCleaningLog.findUniqueOrThrow({ where: { id } });
    if (before.status !== 'SUBMITTED') return;
    // DUAL CONTROL — the officer who recorded the shift may not also approve it.
    const dual = decision === 'APPROVED'
      ? assertDualControl({ role: session.role, actorId: session.userId, capturedById: before.recordedById, justification })
      : { selfApproval: false, reason: null };
    await tx.$queryRaw`SELECT id FROM public.products WHERE id = ${before.productId}::uuid FOR UPDATE`;
    const output = [before.cleanOutputKg, before.redGumKg, before.dangerKg, before.stoneGumKg, before.tsakiKg, before.dustKg, before.grade3Kg, before.powderKg, before.grade2SpecialKg].reduce((sum, value) => sum.plus(value.toString()), toDecimal('0'));
    if (decision === 'APPROVED' && (output.gt(before.rawUsedKg.toString()) || !toDecimal(before.rawUsedKg.toString()).minus(output).eq(before.unseenLossKg.toString()))) throw new Error('MASS_BALANCE_EXCEEDED_OR_UNSEEN_LOSS_MISMATCH');

    // RAW STOCK AVAILABILITY.
    // Stock inventory is `bought − debited for cleaning`. A log that debits more
    // RAW than the product actually holds would drive the balance negative, and
    // a single bad row (the legacy dump contains one claiming 18,229,165 kg) is
    // enough to wipe out the whole stock valuation. Refuse it at the door: the
    // same invariant the inventory engine reports as NEGATIVE_STOCK, enforced
    // before the row can ever move stock.
    if (decision === 'APPROVED') {
      const [raw] = await tx.$queryRawUnsafe<Array<{ available_kg: string }>>(
        `SELECT (
           COALESCE((SELECT SUM(sp.qty_kg) FROM public.stock_purchases sp
                      WHERE sp.product_id = $1::uuid AND sp.status = 'APPROVED'
                        AND sp.purchase_date <= $2::date), 0)
         - COALESCE((SELECT SUM(l.raw_used_kg) FROM public.daily_cleaning_logs l
                      WHERE l.product_id = $1::uuid AND l.status = 'APPROVED'
                        AND l.is_reconciliation_adjustment = FALSE AND l.id <> $3::uuid), 0)
         + COALESCE((SELECT SUM(r.adjustment_qty_kg) FROM public.stock_reconciliations r
                      WHERE r.product_id = $1::uuid AND r.stage = 'RAW' AND r.status = 'POSTED'), 0)
         )::text AS available_kg`,
        before.productId,
        before.productionDate,
        id,
      );
      const available = toDecimal(raw?.available_kg ?? '0');
      if (toDecimal(before.rawUsedKg.toString()).gt(available)) {
        throw new Error(
          `RAW_STOCK_INSUFFICIENT: this log debits ${before.rawUsedKg.toString()} kg of raw stock but only ${available.toFixed(3)} kg is on hand for this product. Record the stock intake (stock purchase) for this grade, or post a stock reconciliation, before approving the cleaning log.`,
        );
      }
    }
    await tx.dailyCleaningLog.update({
      where: { id },
      data: {
        status: decision === 'APPROVED' ? 'APPROVED' : 'CANCELLED',
        ...(decision === 'APPROVED' ? { approvedById: session.userId, approvedAt: new Date() } : {}),
        ...(selfApprovalReasonSuffix(dual) ? { notes: [before.notes, selfApprovalReasonSuffix(dual)].filter(Boolean).join(' | ') } : {}),
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'DAILY_CLEANING_LOG', entityId: id, action: decision === 'APPROVED' ? 'APPROVE' : 'CANCEL', before: { status: before.status }, after: { status: decision, ...dualControlAuditFields(dual) } });
  });
  revalidatePath('/inventory/daily-cleaning');
  revalidatePath('/inventory/daily-cleaning/approve');
  revalidatePath('/');
  revalidatePath('/dashboard/executive');
  revalidatePath('/dashboard/stock');
}

export async function createTransferAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('transfers.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = transferSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const transferRef = await db.$transaction(async (tx) => {
    // The two products are locked too: a transfer is read-then-write on both
    // balances, and two transfers touching the same pair could interleave and
    // leave one of them applied to a stale quantity.
    await tx.$queryRawUnsafe(`SELECT id FROM public.products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [d.fromProductId, d.toProductId]);
    const ref = await allocateRef(tx, { prefix: 'TRF', table: 'clean_product_transfers', column: 'transfer_ref' });
    const t = await tx.cleanProductTransfer.create({
      data: { transferRef: ref, fromProductId: d.fromProductId, toProductId: d.toProductId, qtyKg: toKgString(d.qtyKg), transferDate: new Date(d.transferDate), reason: d.reason || null, createdById: session.userId },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'CLEAN_PRODUCT_TRANSFER', entityId: t.id, action: 'CREATE', after: { transferRef: ref, qtyKg: toKgString(d.qtyKg) } });
    return ref;
  });
  revalidatePath('/inventory/transfers');
  return { ok: true, message: `Transfer ${transferRef} posted.` };
}

export async function createPowderMillingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('transfers.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = powderMillingSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const input = toDecimal(d.inputKg); const output = toDecimal(d.outputKg);
  if (output.gt(input)) return { error: 'Output cannot exceed input.' };
  const millingRef = await db.$transaction(async (tx) => {
    // Both products locked, same reason as the transfer: the mill converts one
    // product's kilos into another's.
    await tx.$queryRawUnsafe(`SELECT id FROM public.products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [d.fromProductId, d.toProductId]);
    const ref = await allocateRef(tx, { prefix: 'PWD', table: 'powder_milling_logs', column: 'milling_ref' });
    const m = await tx.powderMillingLog.create({
      data: { millingRef: ref, fromProductId: d.fromProductId, toProductId: d.toProductId, millingDate: new Date(d.millingDate), inputKg: toKgString(input), outputKg: toKgString(output), lossKg: toKgString(input.minus(output)), notes: d.notes || null, recordedById: session.userId },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'POWDER_MILLING_LOG', entityId: m.id, action: 'CREATE', after: { millingRef: ref } });
    return ref;
  });
  revalidatePath('/inventory/transfers');
  return { ok: true, message: `Powder milling ${millingRef} posted.` };
}

export async function createStockCountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('stock.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = stockCountSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const counted = toDecimal(d.countedQtyKg);
  const wasteGrade = d.stage === 'WASTE' ? (String(formData.get('wasteGrade') ?? '').trim() || null) : null;
  if (d.stage === 'WASTE' && !wasteGrade) {
    return { error: 'Choose the by-product grade being counted — the system balance is held per grade.' };
  }
  // The system quantity is read off the LEDGER at the count date, never off the
  // form: a variance the counter types the base of is not a control. See
  // `actions/stock-count-system.ts`.
  let system: Decimal;
  let cellLabel: string;
  try {
    const read = await readSystemQuantity({ productId: d.productId, stage: d.stage, wasteGrade, countDate: new Date(d.countDate) });
    system = read.systemKg;
    cellLabel = read.cellLabel;
  } catch (e) {
    return { error: (e as Error).message };
  }
  const variance = countVariance(counted, system);
  const notes = withGradeNote(d.notes, d.stage, wasteGrade);
  const countRef = await db.$transaction(async (tx) => {
    const ref = await allocateRef(tx, { prefix: 'SC', table: 'stock_counts', column: 'count_ref' });
    const c = await tx.stockCount.create({
      data: {
        countRef: ref, productId: d.productId, stage: d.stage, countDate: new Date(d.countDate),
        warehouseSection: d.warehouseSection, counterName: d.counterName, fiscalYear: new Date(d.countDate).getUTCFullYear(),
        systemQtyKg: toKgString(system), countedQtyKg: toKgString(counted), varianceKg: toKgString(variance),
        status: 'SUBMITTED', notes, countedById: session.userId,
      },
    });
    await writeAudit(tx, {
      actorId: session.userId, actorRole: session.role, entityType: 'STOCK_COUNT', entityId: c.id, action: 'CREATE',
      after: { countRef: ref, cellLabel, systemQtyKg: toKgString(system), countedQtyKg: toKgString(counted), varianceKg: toKgString(variance), submittedSystemQtyIgnored: d.systemQtyKg !== toKgString(system) },
    });
    return ref;
  });
  revalidatePath('/inventory/stock-counts');
  return { ok: true, message: `Stock count ${countRef} submitted — variance ${variance.toFixed(3)} kg against the ledger.` };
}

export async function verifyStockCountAction(formData: FormData): Promise<void> {
  // VERIFY is the first-level approval of a physical count, so it is gated on
  // `stock.approve` (the blueprint's stock family: DIRECTOR/CFO/HOD hold it,
  // OPERATIONS_STAFF does not). It is NOT the reconciliation family: the count
  // itself belongs to `stock.*`, which keeps `reconciliation.capture` free to
  // mean what the blueprint says it means — finance-only.
  const session = await requireActionSession('stock.approve');
  if (!['DIRECTOR', 'CFO', 'HOD'].includes(session.role)) throw new Error('FORBIDDEN: stock count verification');
  const id = String(formData.get('id') ?? '');
  if (!id) return;
  const justification = readJustification(formData);
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.stock_counts WHERE id = ${id}::uuid FOR UPDATE`;
    const c = await tx.stockCount.findUniqueOrThrow({ where: { id } });
    if (c.status === 'SUBMITTED' || c.status === 'COUNTED') {
      // DUAL CONTROL — the officer who recorded the count may not also verify
      // it: the whole point of the step is that someone other than the counter
      // agrees the variance is real.
      const dual = assertDualControl({ role: session.role, actorId: session.userId, capturedById: c.countedById, justification });
      await tx.stockCount.update({
        where: { id },
        data: {
          status: 'VERIFIED', verifiedById: session.userId, verifiedAt: new Date(),
          ...(selfApprovalReasonSuffix(dual) ? { notes: [c.notes, selfApprovalReasonSuffix(dual)].filter(Boolean).join(' | ') } : {}),
        },
      });
      await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_COUNT', entityId: id, action: 'VERIFY', before: { status: c.status }, after: { status: 'VERIFIED', ...dualControlAuditFields(dual) } });
    }
  });
  revalidatePath('/inventory/stock-counts');
  revalidatePath('/inventory/reconciliation');
}

export async function createReconciliationAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('reconciliation.approve'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = reconciliationSchema.safeParse({ stockCountId: formData.get('stockCountId'), adjustmentValueNgn: formData.get('adjustmentValueNgn') || '', reason: formData.get('reason') });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };

  const count = await db.stockCount.findUnique({ where: { id: parsed.data.stockCountId } });
  if (!count) return { error: 'Stock count not found.' };
  if (count.status !== 'VERIFIED') return { error: 'Stock count must be VERIFIED before posting a reconciliation.' };
  if (toDecimal(count.varianceKg.toString()).isZero()) return { error: 'A zero variance needs no reconciliation.' };

  const reconciliationRef = await db.$transaction(async (tx) => {
    const ref = await allocateRef(tx, { prefix: 'REC', table: 'stock_reconciliations', column: 'reconciliation_ref' });
    const r = await tx.stockReconciliation.create({
      data: {
        reconciliationRef: ref, stockCountId: count.id, productId: count.productId, stage: count.stage,
        adjustmentQtyKg: toKgString(count.varianceKg.toString()),
        adjustmentValueNgn: parsed.data.adjustmentValueNgn ? toMoneyString(parsed.data.adjustmentValueNgn) : null,
        reason: parsed.data.reason, status: 'PENDING', createdById: session.userId,
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_RECONCILIATION', entityId: r.id, action: 'CREATE', after: { reconciliationRef: ref, adjustmentQtyKg: toKgString(count.varianceKg.toString()) } });
    return ref;
  });
  revalidatePath('/inventory/reconciliation');
  return { ok: true, message: `Reconciliation ${reconciliationRef} created (PENDING).` };
}

export async function postReconciliationAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('reconciliation.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'POSTED');
  const justification = readJustification(formData);
  if (!id || !['POSTED', 'REJECTED'].includes(decision)) throw new Error('Invalid reconciliation decision.');
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.stock_reconciliations WHERE id = ${id}::uuid FOR UPDATE`;
    const r = await tx.stockReconciliation.findUniqueOrThrow({ where: { id } });
    if (r.status !== 'PENDING') return;
    // DUAL CONTROL — same rule as the store-check path: the officer who raised
    // the variance may not also post it without a director's written reason.
    const dual = decision === 'POSTED'
      ? assertDualControl({ role: session.role, actorId: session.userId, capturedById: r.createdById, justification })
      : { selfApproval: false, reason: null };
    const suffix = selfApprovalReasonSuffix(dual);
    await tx.stockReconciliation.update({
      where: { id },
      data: {
        status: decision === 'POSTED' ? 'POSTED' : 'REJECTED',
        approvedById: session.userId,
        approvedAt: new Date(),
        ...(decision === 'POSTED' ? { postedAt: new Date() } : {}),
        ...(suffix ? { reason: `${r.reason} | ${suffix}` } : {}),
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_RECONCILIATION', entityId: id, action: decision === 'POSTED' ? 'POST' : 'REJECT', before: { status: 'PENDING' }, after: { status: decision, ...dualControlAuditFields(dual) } });
  });
  revalidatePath('/inventory/reconciliation');
}

export async function createExpenseCategoryAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('master.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = expenseCategorySchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  let category: { name: string; costBucket: string };
  try {
    category = await db.$transaction(async (tx) => {
      const created = await tx.expenseCategory.create({ data: { name: parsed.data.name, costBucket: parsed.data.costBucket, description: parsed.data.description || null } });
      await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'EXPENSE_CATEGORY', entityId: created.id, action: 'CREATE', after: { name: created.name, costBucket: created.costBucket, description: created.description } });
      return created;
    });
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2002') return { error: 'A category with that name already exists.' };
    return { error: 'Category could not be created. No changes were committed.' };
  }
  revalidatePath('/finance/expenses');
  return { ok: true, message: `Category "${category.name}" mapped to ${category.costBucket}.` };
}
