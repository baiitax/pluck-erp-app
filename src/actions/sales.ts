'use server';

import { revalidatePath } from 'next/cache';
import { randomUUID } from 'node:crypto';
import { INVENTORY_POSITION_SQL, seasonStartFor } from '@/services/inventory-engine';
import { paymentState, receiptsInPoCurrency, contractTotal } from '@/services/commercial-controls';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import { requireActionSession } from '@/lib/session';
import { money, toDecimal, toKgString, toMoneyString, toRateString } from '@/lib/money';
import { assertDualControl, dualControlAuditFields, readJustification, selfApprovalReasonSuffix } from '@/lib/dual-control';
import {
  purchaseOrderSchema, customerPaymentSchema, dispatchSchema, wasteSaleSchema, customerSchema,
} from '@/schemas';

export interface ActionState { error?: string; ok?: boolean; message?: string }

async function refOf(prefix: string, count: number): Promise<string> {
  return `${prefix}-${new Date().getUTCFullYear()}-${String(count + 1).padStart(4, '0')}`;
}

/** Recompute from the receipt ledger; callers must lock the PO before calling. */
async function recomputePoPayment(tx: Parameters<Parameters<typeof db.$transaction>[0]>[0], poId: string) {
  const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: poId }, include: { customerPayments: true } });
  const total = toDecimal(po.totalAmount.toString());
  const paid = receiptsInPoCurrency(po.customerPayments.map(p => ({ amount: p.amount.toString(), currency: p.currency, fxRateAtReceipt: p.fxRateAtReceipt.toString() })), po.currency);
  const paymentStatus = paymentState(paid, total);
  await tx.purchaseOrder.update({ where: { id: poId }, data: { paymentStatus } });
  return { total, paid, paymentStatus };
}

export async function createPurchaseOrderAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('po.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = purchaseOrderSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;

  const existing = await db.purchaseOrder.findUnique({ where: { poNumber: d.poNumber } });
  if (existing) return { error: `PO number ${d.poNumber} already exists.` };

  const qty = toDecimal(d.qtyKg);
  const unitPrice = toDecimal(d.unitPrice);
  const freight = toDecimal(d.freightAmount || '0');
  const total = contractTotal(d.qtyKg, d.unitPrice, d.freightAmount || '0');

  await db.$transaction(async (tx) => {
    if (d.receivingBankId) {
      const bank = await tx.bankAccount.findUnique({ where: { id: d.receivingBankId } });
      if (!bank || !bank.isActive || bank.currency !== d.currency) throw new Error('Receiving bank must be active and match PO currency.');
    }
    const po = await tx.purchaseOrder.create({
      data: {
        poNumber: d.poNumber, poDate: new Date(d.poDate), customerId: d.customerId, productId: d.productId,
        receivingBankId: d.receivingBankId || null, qtyKg: toKgString(qty), bagsCount: d.bagsCount ?? null,
        bagSizeKg: d.bagSizeKg ? toKgString(d.bagSizeKg) : null, unitPrice: toRateString(unitPrice),
        currency: d.currency, freightAmount: toMoneyString(freight), totalAmount: toMoneyString(total),
        incoterms: d.incoterms, notes: d.notes || null, createdById: session.userId, status: 'PENDING',
      },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'PURCHASE_ORDER', entityId: po.id, action: 'CREATE', after: { poNumber: d.poNumber, totalAmount: toMoneyString(total), currency: d.currency } });
  });
  revalidatePath('/sales/purchase-orders');
  revalidatePath('/sales/approve-po');
  revalidatePath('/'); revalidatePath('/dashboard/stock');
  revalidatePath('/dashboard/executive');
  return { ok: true, message: `Purchase order ${d.poNumber} created (PENDING approval).` };
}

export async function decidePurchaseOrderAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('po.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? '');
  const justification = readJustification(formData);
  if (!id || !['APPROVED', 'CANCELLED'].includes(decision)) throw new Error('Invalid approval decision.');

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id } });
    if (po.status !== 'PENDING') return;
    // DUAL CONTROL — the officer who raised the contract may not also approve it.
    const dual = decision === 'APPROVED'
      ? assertDualControl({ role: session.role, actorId: session.userId, capturedById: po.createdById, justification })
      : { selfApproval: false, reason: null };
    if (decision === 'APPROVED' && !contractTotal(po.qtyKg.toString(), po.unitPrice.toString(), po.freightAmount.toString()).eq(po.totalAmount.toString())) throw new Error('CONTRACT_ARITHMETIC_MISMATCH');
    const suffix = selfApprovalReasonSuffix(dual);
    await tx.purchaseOrder.update({
      where: { id },
      data: {
        status: decision === 'APPROVED' ? 'APPROVED' : 'CANCELLED',
        ...(decision === 'APPROVED' ? { approvedById: session.userId, approvedAt: new Date() } : {}),
        ...(suffix ? { notes: [po.notes, suffix].filter(Boolean).join(' | ') } : {}),
      },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'PURCHASE_ORDER', entityId: id, action: decision === 'APPROVED' ? 'APPROVE' : 'REJECT', before: { status: 'PENDING' }, after: { status: decision, ...dualControlAuditFields(dual) } });
  });
  revalidatePath('/sales/approve-po');
  revalidatePath('/sales/purchase-orders');
  revalidatePath('/'); revalidatePath('/dashboard/stock');
  revalidatePath('/dashboard/executive');
}

export async function createCustomerPaymentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('payments.capture'); } catch (e) { return { error: (e as Error).message }; }
  if (session.role !== 'DIRECTOR' && session.role !== 'CFO') return { error: 'FORBIDDEN: Only the Director or CFO may record customer receipts.' };
  const parsed = customerPaymentSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  if (d.currency === 'USD' && toDecimal(d.fxRateAtReceipt).lte(0)) return { error: 'A positive USD exchange rate is required.' };
  const paymentRef = `RCPT-${randomUUID()}`;
  try {
    await db.$transaction(async tx => {
      // The parent row serializes concurrent receipts and status changes for this PO.
      await tx.$queryRaw`SELECT id FROM public.purchase_orders WHERE id = ${d.purchaseOrderId}::uuid FOR UPDATE`;
      const po = await tx.purchaseOrder.findUnique({ where: { id: d.purchaseOrderId }, include: { customerPayments: true } });
      if (!po || (po.status !== 'APPROVED' && po.status !== 'COMPLETED')) throw new Error('An approved or completed PO is required.');
      if (!contractTotal(po.qtyKg.toString(), po.unitPrice.toString(), po.freightAmount.toString()).eq(po.totalAmount.toString())) throw new Error('CONTRACT_ARITHMETIC_MISMATCH: contract requires review before accepting receipts.');
      if (po.currency !== d.currency) throw new Error('Receipt currency must match the PO currency.');
      const bank = await tx.bankAccount.findUnique({ where: { id: d.bankAccountId } });
      if (!bank || !bank.isActive || bank.currency !== d.currency) throw new Error('Select an active bank account in the receipt currency.');
      const previous = receiptsInPoCurrency(po.customerPayments.map(p => ({ amount: p.amount.toString(), currency: p.currency, fxRateAtReceipt: p.fxRateAtReceipt.toString() })), po.currency);
      const after = previous.plus(d.amount);
      if (after.gt(po.totalAmount.toString())) throw new Error('OVERPAYMENT: receipt exceeds the outstanding invoice balance; customer credits are not yet supported.');
      const payment = await tx.customerPayment.create({ data: {
        paymentRef, purchaseOrderId: po.id, bankAccountId: bank.id,
        amount: toMoneyString(d.amount), currency: d.currency, fxRateAtReceipt: toRateString(d.fxRateAtReceipt),
        receiptDate: new Date(d.receiptDate), bankReference: d.bankReference || null, notes: d.notes || null, recordedById: session.userId,
      } });
      const rec = await recomputePoPayment(tx, po.id);
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'CUSTOMER_PAYMENT', entityId: payment.id, action: 'CREATE', before: { poPaymentStatus: po.paymentStatus, totalPaid: previous.toFixed(2) }, after: { paymentRef, poId: po.id, amount: toMoneyString(d.amount), currency: d.currency, fxRateAtReceipt: toRateString(d.fxRateAtReceipt), totalPaid: rec.paid.toFixed(2), poPaymentStatus: rec.paymentStatus } });
    });
  } catch (err) { return { error: `Payment rejected: ${(err as Error).message.slice(0, 200)}` }; }
  revalidatePath('/sales/customer-payments'); revalidatePath('/sales/purchase-orders');
  revalidatePath('/customers'); revalidatePath('/'); revalidatePath('/dashboard/stock');
  revalidatePath('/dashboard/executive');
  return { ok: true, message: `Payment ${paymentRef} recorded and PO status updated.` };
}

/** Snapshot from the same canonical movement extract used by InventoryEngine. */
async function cleanBalanceAt(tx: Parameters<Parameters<typeof db.$transaction>[0]>[0], productId: string, date: string): Promise<string> {
  // Season cut-off: the balance the user is asked to respect is the season's
  // own ledger (opens at 0.00 on 1 November), the same figure the dashboards
  // show. Movements from earlier books are history, not available stock.
  const seasonStart = seasonStartFor(date).toISOString().slice(0, 10);
  const rows = await tx.$queryRawUnsafe<Array<{ qty: string }>>(
    `SELECT COALESCE(SUM(qty_kg::numeric), 0)::text AS qty FROM (${INVENTORY_POSITION_SQL}) mv
     WHERE product_id = $1::uuid AND stage = 'CLEAN'
       AND movement_date >= $3::date AND movement_date <= $2::date
       AND (NOT is_reconciliation OR reconciliation_status = 'POSTED')`, productId, date, seasonStart,
  );
  return rows[0]?.qty ?? '0';
}

export async function createDispatchAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('dispatches.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = dispatchSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const overrideReason = String(formData.get('overrideReason') ?? '').trim();
  const trackingRef = `DSP-${randomUUID()}`;
  try {
    await db.$transaction(async tx => {
      // Each Phase 5 dispatch locks the PO, then product, before checking stock.
      await tx.$queryRaw`SELECT id FROM public.purchase_orders WHERE id = ${d.purchaseOrderId}::uuid FOR UPDATE`;
      const po = await tx.purchaseOrder.findUnique({ where: { id: d.purchaseOrderId } });
      if (!po || po.status !== 'APPROVED') throw new Error('An APPROVED purchase order is required.');
      if (po.productId !== d.productId || po.customerId !== d.customerId) throw new Error('Customer and product must match the purchase order.');
      await tx.$queryRaw`SELECT id FROM public.products WHERE id = ${d.productId}::uuid FOR UPDATE`;
      const dispatched = await tx.dispatch.aggregate({ where: { purchaseOrderId: po.id, status: { not: 'CANCELLED' } }, _sum: { qtyKg: true } });
      const totalDispatched = toDecimal(dispatched._sum.qtyKg?.toString() ?? '0').plus(d.qtyKg);
      if (totalDispatched.gt(toDecimal(po.qtyKg.toString()).times('1.02'))) throw new Error('PO_OVER_SHIPMENT: dispatch exceeds contracted quantity plus 2% tolerance.');
      const today = new Date().toISOString().slice(0, 10);
      if (d.dispatchDate > today) throw new Error('A future dispatch cannot be posted as an outbound stock movement.');
      const onDate = toDecimal(await cleanBalanceAt(tx, d.productId, d.dispatchDate));
      const current = toDecimal(await cleanBalanceAt(tx, d.productId, today));
      const available = onDate.lt(current) ? onDate : current;
      const deficit = toDecimal(d.qtyKg).gt(available);
      if (deficit && (!['DIRECTOR', 'CFO'].includes(session.role) || overrideReason.length < 10)) throw new Error('INSUFFICIENT_CLEAN_STOCK: Director/CFO override reason of at least 10 characters required.');
      const disp = await tx.dispatch.create({ data: {
        trackingRef, productId: po.productId, customerId: po.customerId, purchaseOrderId: po.id,
        containerNo: d.containerNo || null, batchNo: d.batchNo, waybillNo: d.waybillNo, bagsCount: d.bagsCount,
        qtyKg: toKgString(d.qtyKg), truckNo: d.truckNo, agentName: d.agentName, agentPhone: d.agentPhone,
        driverName: d.driverName, driverPhone: d.driverPhone, escortName: d.escortName || null, escortPhone: d.escortPhone || null,
        dispatchDate: new Date(d.dispatchDate), expectedArrivalDate: d.expectedArrivalDate ? new Date(d.expectedArrivalDate) : null,
        status: 'IN_TRANSIT', createdById: session.userId, notes: deficit ? `STOCK OVERRIDE: ${overrideReason}` : null,
      } });
      const fulfillmentStatus = totalDispatched.gte(po.qtyKg.toString()) ? 'FULFILLED' : 'PARTIALLY_DISPATCHED';
      await tx.purchaseOrder.update({ where: { id: po.id }, data: { fulfillmentStatus } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'DISPATCH', entityId: disp.id, action: 'CREATE', before: { poFulfillmentStatus: po.fulfillmentStatus, availableCleanKg: available.toFixed(3) }, after: { trackingRef, purchaseOrderId: po.id, qtyKg: toKgString(d.qtyKg), status: 'IN_TRANSIT', overrideReason: deficit ? overrideReason : null, poFulfillmentStatus: fulfillmentStatus } });
    }, { isolationLevel: 'Serializable' });
  } catch (err) { return { error: `Dispatch rejected: ${(err as Error).message.slice(0, 240)}` }; }
  revalidatePath('/logistics/dispatches'); revalidatePath('/sales/purchase-orders');
  revalidatePath('/'); revalidatePath('/dashboard/stock');
  revalidatePath('/dashboard/executive');
  return { ok: true, message: `Dispatch ${trackingRef} created (IN_TRANSIT).` };
}

/**
 * Re-point an existing dispatch at the purchase order it shipped against.
 *
 * A legacy dispatch was captured without `purchase_order_id` — the goods moved
 * and the PO exists, but the link was never recorded, so the revenue side of
 * the Control Center could not prove the shipment supported the order and the
 * PO sat UNFULFILLED. This is a DATA REPAIR, not a new dispatch: quantities,
 * dates and stock movements are untouched.
 *
 * Deliberately narrower than `createDispatchAction`:
 *   • the PO must be APPROVED or COMPLETED;
 *   • the customer must match (the goods went to that buyer — this is the
 *     evidence that the link is right);
 *   • the PRODUCT is NOT required to match. Season 2026 has 15 of 16 POs on
 *     the default product master (`Plck-Prd-0002`) regardless of what was
 *     actually shipped, so a product test would reject correct links. The
 *     mismatch is recorded in the audit row instead.
 *   • the dispatch must currently be unlinked, and the sum dispatched against
 *     the PO may not exceed its quantity plus the 2 % tolerance.
 *
 * Director/CFO only: this changes what an approved PO is worth in the control
 * totals, so it carries the same authority as an approval.
 */
export async function linkDispatchToPoAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('dispatches.capture'); } catch (e) { return { error: (e as Error).message }; }
  if (!['DIRECTOR', 'CFO'].includes(session.role)) return { error: 'Only a Director or CFO may re-link a dispatch to a purchase order.' };
  const dispatchId = String(formData.get('dispatchId') ?? '');
  const purchaseOrderId = String(formData.get('purchaseOrderId') ?? '');
  const justification = readJustification(formData);
  if (!dispatchId || !purchaseOrderId) return { error: 'Select both a dispatch and a purchase order.' };
  if (justification.length < 10) return { error: 'A reason of at least 10 characters is required to re-link a dispatch.' };
  try {
    await db.$transaction(async (tx) => {
      const d = await tx.dispatch.findUniqueOrThrow({ where: { id: dispatchId } });
      if (d.purchaseOrderId) throw new Error('This dispatch is already linked to a purchase order.');
      if (d.status === 'CANCELLED') throw new Error('A cancelled dispatch cannot be linked.');
      await tx.$queryRaw`SELECT id FROM public.purchase_orders WHERE id = ${purchaseOrderId}::uuid FOR UPDATE`;
      const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: purchaseOrderId } });
      if (!['APPROVED', 'COMPLETED'].includes(po.status)) throw new Error('Only an APPROVED or COMPLETED purchase order can be linked.');
      if (po.customerId !== d.customerId) throw new Error('Customer does not match the purchase order — the link would not be evidence.');
      const existing = await tx.dispatch.aggregate({ where: { purchaseOrderId: po.id, status: { not: 'CANCELLED' } }, _sum: { qtyKg: true } });
      const already = toDecimal(existing._sum.qtyKg?.toString() ?? '0');
      if (already.plus(toDecimal(d.qtyKg.toString())).gt(toDecimal(po.qtyKg.toString()).times('1.02'))) {
        throw new Error('PO_OVER_SHIPMENT: linking this dispatch would exceed the contracted quantity plus 2% tolerance.');
      }
      const productMismatch = po.productId !== d.productId;
      await tx.dispatch.update({ where: { id: d.id }, data: { purchaseOrderId: po.id } });
      const totalDispatched = already.plus(toDecimal(d.qtyKg.toString()));
      const fulfillmentStatus = totalDispatched.gte(toDecimal(po.qtyKg.toString())) ? 'FULFILLED' : 'PARTIALLY_DISPATCHED';
      await tx.purchaseOrder.update({ where: { id: po.id }, data: { fulfillmentStatus } });
      await recordAuditLog(tx, {
        actorId: session.userId, actorRole: session.role, entityType: 'DISPATCH', entityId: d.id,
        action: 'LINK_TO_PO',
        before: { purchaseOrderId: null, poFulfillmentStatus: po.fulfillmentStatus },
        after: {
          purchaseOrderId: po.id, poNumber: po.poNumber, trackingRef: d.trackingRef,
          qtyKg: toKgString(d.qtyKg.toString()), poFulfillmentStatus: fulfillmentStatus,
          productMismatch, justification,
        },
      });
    }, { isolationLevel: 'Serializable' });
  } catch (err) { return { error: `Link rejected: ${(err as Error).message.slice(0, 240)}` }; }
  revalidatePath('/logistics/dispatches'); revalidatePath('/sales/purchase-orders');
  revalidatePath('/'); revalidatePath('/dashboard/stock');
  revalidatePath('/dashboard/executive');
  return { ok: true, message: 'Dispatch linked to its purchase order and fulfilment recomputed.' };
}

export async function updateDispatchStatusAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('dispatches.capture');
  const id = String(formData.get('id') ?? '');
  const status = String(formData.get('status') ?? '');
  if (!id || !['OFFLOADED', 'DELIVERED', 'CANCELLED'].includes(status)) throw new Error('Invalid dispatch status.');
  await db.$transaction(async tx => {
    const original = await tx.dispatch.findUniqueOrThrow({ where: { id } });
    if (!original.purchaseOrderId) throw new Error('Legacy dispatch requires PO reconciliation before status changes.');
    await tx.$queryRaw`SELECT id FROM public.purchase_orders WHERE id = ${original.purchaseOrderId}::uuid FOR UPDATE`;
    const before = await tx.dispatch.findUniqueOrThrow({ where: { id } });
    const allowed = before.status === 'IN_TRANSIT' ? ['OFFLOADED', 'CANCELLED'] : before.status === 'OFFLOADED' ? ['DELIVERED', 'CANCELLED'] : [];
    if (!allowed.includes(status)) throw new Error('Invalid dispatch status transition.');
    await tx.dispatch.update({ where: { id }, data: { status: status as 'OFFLOADED' | 'DELIVERED' | 'CANCELLED' } });
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: original.purchaseOrderId } });
    const sums = await tx.dispatch.aggregate({ where: { purchaseOrderId: po.id, status: { not: 'CANCELLED' } }, _sum: { qtyKg: true } });
    const arrived = await tx.dispatch.aggregate({ where: { purchaseOrderId: po.id, status: { in: ['OFFLOADED', 'DELIVERED'] } }, _sum: { qtyKg: true } });
    const all = toDecimal(sums._sum.qtyKg?.toString() ?? '0');
    const delivered = toDecimal(arrived._sum.qtyKg?.toString() ?? '0');
    const fulfillmentStatus = all.isZero() ? 'UNFULFILLED' : all.gte(po.qtyKg.toString()) ? 'FULFILLED' : 'PARTIALLY_DISPATCHED';
    const poStatus = delivered.gte(po.qtyKg.toString()) ? 'COMPLETED' : po.status === 'COMPLETED' ? 'APPROVED' : po.status;
    await tx.purchaseOrder.update({ where: { id: po.id }, data: { fulfillmentStatus, status: poStatus } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'DISPATCH', entityId: id, action: 'STATUS_CHANGE', before: { status: before.status, poStatus: po.status, poFulfillmentStatus: po.fulfillmentStatus }, after: { status, poStatus, poFulfillmentStatus: fulfillmentStatus } });
  }, { isolationLevel: 'Serializable' });
  revalidatePath('/logistics/dispatches'); revalidatePath('/sales/purchase-orders');
  revalidatePath('/'); revalidatePath('/dashboard/stock');
  revalidatePath('/dashboard/executive');
}

export async function createWasteSaleAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('waste.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = wasteSaleSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  // Do not book revenue without a traceable proceeds destination. The existing
  // schema does not provide bank settlement on waste sales; leave posting closed
  // until bank/imprest integration and its migration are implemented.
  void d; void session;
  return { error: 'Waste sale posting is unavailable until a bank or imprest proceeds destination can be recorded atomically.' };
}

export async function createCustomerAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('customers.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = customerSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  await db.$transaction(async tx => {
    const c = await tx.customer.create({ data: { buyerName: d.buyerName, companyName: d.companyName || null, email: d.email || null, phone: d.phone || null, addressLine1: d.addressLine1 || null, city: d.city || null, country: d.country || 'Nigeria' } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'CUSTOMER', entityId: c.id, action: 'CREATE', after: { buyerName: d.buyerName } });
  });
  revalidatePath('/customers'); revalidatePath('/'); revalidatePath('/dashboard/stock');
  revalidatePath('/dashboard/executive');
  return { ok: true, message: `Customer ${d.companyName || d.buyerName} added.` };
}
