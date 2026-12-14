# Phase 5 — partial implementation source

Full contents of files modified in this increment. This is not a complete Phase 5 implementation. New waste-sale posting is deliberately disabled pending atomic proceeds and per-grade inventory controls.

## `src/services/commercial-controls.ts`

```tsx
import { Decimal, toDecimal } from '@/lib/money';

export type CommercialCurrency = 'NGN' | 'USD';
export type Receipt = { amount: string; currency: CommercialCurrency; fxRateAtReceipt: string };

/** Translate historical receipts to the contract currency at each receipt's recorded rate. */
export function receiptsInPoCurrency(receipts: readonly Receipt[], poCurrency: CommercialCurrency): Decimal {
  return receipts.reduce((total, receipt) => {
    const amount = toDecimal(receipt.amount);
    if (receipt.currency === poCurrency) return total.plus(amount);
    const fx = toDecimal(receipt.fxRateAtReceipt);
    if (fx.lte(0)) throw new Error('INVALID_HISTORICAL_FX_RATE');
    return total.plus(poCurrency === 'USD' ? amount.div(fx) : amount.times(fx));
  }, new Decimal(0));
}

export function paymentState(paid: Decimal, total: Decimal): 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' {
  if (paid.lte(0)) return 'UNPAID';
  return paid.gte(total) ? 'PAID' : 'PARTIALLY_PAID';
}

export function contractTotal(qtyKg: string, unitPrice: string, freight: string): Decimal {
  return toDecimal(qtyKg).times(unitPrice).plus(freight).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}
```

## `src/actions/sales.ts`

```tsx
'use server';

import { revalidatePath } from 'next/cache';
import { randomUUID } from 'node:crypto';
import { INVENTORY_POSITION_SQL } from '@/services/inventory-engine';
import { paymentState, receiptsInPoCurrency, contractTotal } from '@/services/commercial-controls';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import { requireActionSession } from '@/lib/session';
import { money, toDecimal, toKgString, toMoneyString, toRateString } from '@/lib/money';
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
  return { ok: true, message: `Purchase order ${d.poNumber} created (PENDING approval).` };
}

export async function decidePurchaseOrderAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('po.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? '');
  if (!id || !['APPROVED', 'CANCELLED'].includes(decision)) throw new Error('Invalid approval decision.');

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
    const po = await tx.purchaseOrder.findUniqueOrThrow({ where: { id } });
    if (po.status !== 'PENDING') return;
    if (decision === 'APPROVED' && !contractTotal(po.qtyKg.toString(), po.unitPrice.toString(), po.freightAmount.toString()).eq(po.totalAmount.toString())) throw new Error('CONTRACT_ARITHMETIC_MISMATCH');
    await tx.purchaseOrder.update({
      where: { id },
      data: {
        status: decision === 'APPROVED' ? 'APPROVED' : 'CANCELLED',
        ...(decision === 'APPROVED' ? { approvedById: session.userId, approvedAt: new Date() } : {}),
      },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'PURCHASE_ORDER', entityId: id, action: decision === 'APPROVED' ? 'APPROVE' : 'REJECT', before: { status: 'PENDING' }, after: { status: decision } });
  });
  revalidatePath('/sales/approve-po');
  revalidatePath('/sales/purchase-orders');
  revalidatePath('/'); revalidatePath('/dashboard/stock');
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
      await tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${d.purchaseOrderId}::uuid FOR UPDATE`;
      const po = await tx.purchaseOrder.findUnique({ where: { id: d.purchaseOrderId }, include: { customerPayments: true } });
      if (!po || (po.status !== 'APPROVED' && po.status !== 'COMPLETED')) throw new Error('An approved or completed PO is required.');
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
  return { ok: true, message: `Payment ${paymentRef} recorded and PO status updated.` };
}

/** Snapshot from the same canonical movement extract used by InventoryEngine. */
async function cleanBalanceAt(tx: Parameters<Parameters<typeof db.$transaction>[0]>[0], productId: string, date: string): Promise<string> {
  const rows = await tx.$queryRawUnsafe<Array<{ qty: string }>>(
    `SELECT COALESCE(SUM(qty_kg::numeric), 0)::text AS qty FROM (${INVENTORY_POSITION_SQL}) mv
     WHERE product_id = $1::uuid AND stage = 'CLEAN' AND movement_date <= $2::date
     AND (NOT is_reconciliation OR reconciliation_status = 'POSTED')`, productId, date,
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
      await tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${d.purchaseOrderId}::uuid FOR UPDATE`;
      const po = await tx.purchaseOrder.findUnique({ where: { id: d.purchaseOrderId } });
      if (!po || po.status !== 'APPROVED') throw new Error('An APPROVED purchase order is required.');
      if (po.productId !== d.productId || po.customerId !== d.customerId) throw new Error('Customer and product must match the purchase order.');
      await tx.$queryRaw`SELECT id FROM products WHERE id = ${d.productId}::uuid FOR UPDATE`;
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
  return { ok: true, message: `Dispatch ${trackingRef} created (IN_TRANSIT).` };
}

export async function updateDispatchStatusAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('dispatches.capture');
  const id = String(formData.get('id') ?? '');
  const status = String(formData.get('status') ?? '');
  if (!id || !['OFFLOADED', 'DELIVERED', 'CANCELLED'].includes(status)) throw new Error('Invalid dispatch status.');
  await db.$transaction(async tx => {
    const original = await tx.dispatch.findUniqueOrThrow({ where: { id } });
    if (!original.purchaseOrderId) throw new Error('Legacy dispatch requires PO reconciliation before status changes.');
    await tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${original.purchaseOrderId}::uuid FOR UPDATE`;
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
  return { ok: true, message: `Customer ${d.companyName || d.buyerName} added.` };
}
```

## `src/schemas/index.ts`

```tsx
/**
 * Zod schemas — one per Server Action payload. Decimal inputs are validated as
 * numeric STRINGS (never JS numbers) so precision survives the boundary to
 * Prisma NUMERIC columns.
 */

import { z } from 'zod';
import Decimal from 'decimal.js';

/** Positive decimal string (money / weight / rate). */
const decString = (opts: { min?: number; allowNegative?: boolean; max?: number } = {}) =>
  z
    .string()
    .trim()
    .min(1, 'Required')
    .refine((v) => /^-?\d+(\.\d+)?$/.test(v), 'Enter a valid number (no commas)')
    .refine((v) => opts.allowNegative || !v.startsWith('-'), 'Must be zero or positive')
    .refine((v) => opts.min === undefined || !/^-?\d+(\.\d+)?$/.test(v) || new Decimal(v).gte(opts.min), opts.min !== undefined ? `Must be at least ${opts.min}` : 'Too small')
    .refine((v) => opts.max === undefined || !/^-?\d+(\.\d+)?$/.test(v) || new Decimal(v).lte(opts.max), opts.max !== undefined ? `Must be at most ${opts.max}` : 'Too large');

const uuid = z.string().uuid();
const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

// ---- Auth ----

/**
 * Strong password policy (Phase 3, Module A):
 *   ≥ 8 characters · ≥ 1 uppercase · ≥ 1 lowercase · ≥ 1 digit or symbol.
 * Enforced identically on reset, profile change and forced rotation.
 */
export const PASSWORD_POLICY_MESSAGE =
  'Password must be at least 8 characters and include an uppercase letter, a lowercase letter, and a number or symbol.';

export const strongPasswordSchema = z
  .string()
  .min(8, PASSWORD_POLICY_MESSAGE)
  .max(128, 'Password must be at most 128 characters')
  .refine((v) => /[A-Z]/.test(v), PASSWORD_POLICY_MESSAGE)
  .refine((v) => /[a-z]/.test(v), PASSWORD_POLICY_MESSAGE)
  .refine((v) => /[0-9]/.test(v) || /[^A-Za-z0-9]/.test(v), PASSWORD_POLICY_MESSAGE);

export const loginSchema = z.object({
  identifier: z.string().trim().min(2, 'Enter your email or staff code'),
  password: z.string().min(1, 'Enter your password'),
});
export const forgotPasswordSchema = z.object({ email: z.string().trim().email('Enter a valid email address') });
export const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(16, 'Paste the full reset token'),
    password: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Confirm the new password'),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });
export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Enter your current password'),
    newPassword: strongPasswordSchema,
    confirmPassword: z.string().min(1, 'Confirm the new password'),
  })
  .refine((v) => v.newPassword === v.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });
export const profileSchema = z.object({
  phone: z
    .string()
    .trim()
    .max(40)
    .regex(/^[0-9+()\- ]*$/, 'Phone may contain digits, spaces and + ( ) - only')
    .optional()
    .or(z.literal('')),
  currentPassword: z.string().optional(),
  newPassword: z.string().max(128).optional(),
});

// ---- Procurement ----
export const stockPurchaseSchema = z.object({
  supplierId: uuid,
  productId: uuid,
  qtyKg: decString({ min: 0.001 }),
  bagsCount: z.coerce.number().int().min(1).optional(),
  unitCostNgn: decString({ min: 0 }),
  purchaseDate: dateStr,
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
});
export const supplierAdvanceSchema = z.object({
  supplierId: uuid,
  productId: uuid.optional().or(z.literal('')),
  bankAccountId: uuid.optional().or(z.literal('')),
  entryType: z.enum(['DISBURSEMENT', 'REFUND', 'ADJUSTMENT']),
  amountNgn: decString({ allowNegative: true }),
  description: z.string().trim().max(500).optional().or(z.literal('')),
  transactionDate: dateStr,
});
export const supplierSchema = z.object({
  name: z.string().trim().min(2).max(160),
  contactName: z.string().trim().max(160).optional().or(z.literal('')),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  email: z.string().trim().email().optional().or(z.literal('')),
  city: z.string().trim().max(80).optional().or(z.literal('')),
  state: z.string().trim().max(80).optional().or(z.literal('')),
  bankName: z.string().trim().max(160).optional().or(z.literal('')),
  bankAccountName: z.string().trim().max(160).optional().or(z.literal('')),
  bankAccountNumber: z.string().trim().max(40).optional().or(z.literal('')),
});

// ---- Factory ----
const physicalKg = z.string().trim().regex(/^\d{1,12}(?:\.\d{1,3})?$/, 'Enter a non-negative weight with at most 3 decimal places');
export const cleaningLogSchema = z.object({
  productId: uuid,
  productionDate: dateStr,
  rawUsedKg: physicalKg.refine(v => !/^\d{1,12}(?:\.\d{1,3})?$/.test(v) || new Decimal(v).gt(0), 'Raw input must be positive'),
  cleanOutputKg: physicalKg,
  redGumKg: physicalKg.default('0'),
  dangerKg: physicalKg.default('0'),
  stoneGumKg: physicalKg.default('0'),
  tsakiKg: physicalKg.default('0'),
  dustKg: physicalKg.default('0'),
  grade3Kg: physicalKg.default('0'),
  powderKg: physicalKg.default('0'),
  grade2SpecialKg: physicalKg.default('0'),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
}).superRefine((d, ctx) => {
  const fields = [d.cleanOutputKg, d.redGumKg, d.dangerKg, d.stoneGumKg, d.tsakiKg, d.dustKg, d.grade3Kg, d.powderKg, d.grade2SpecialKg];
  // Invalid strings already have field-level errors; avoid throwing during validation.
  if (![d.rawUsedKg, ...fields].every(v => /^\d{1,12}(?:\.\d{1,3})?$/.test(v))) return;
  const output = fields.reduce((sum, v) => sum.plus(v), new Decimal(0));
  if (output.gt(d.rawUsedKg)) ctx.addIssue({ code: 'custom', path: ['cleanOutputKg'], message: 'MASS_BALANCE_EXCEEDED: clean output and waste exceed raw input.' });
});
export const transferSchema = z.object({
  fromProductId: uuid,
  toProductId: uuid,
  qtyKg: decString({ min: 0.001 }),
  transferDate: dateStr,
  reason: z.string().trim().max(500).optional().or(z.literal('')),
}).refine((d) => d.fromProductId !== d.toProductId, { message: 'Source and destination grades must differ', path: ['toProductId'] });
export const powderMillingSchema = z.object({
  fromProductId: uuid,
  toProductId: uuid,
  inputKg: decString({ min: 0.001 }),
  outputKg: decString({ min: 0 }),
  millingDate: dateStr,
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});
export const stockCountSchema = z.object({
  productId: uuid,
  stage: z.enum(['RAW', 'CLEAN', 'WASTE']),
  countDate: dateStr,
  warehouseSection: z.enum(['KANO_MAIN', 'KANO_MILLING', 'LAGOS_PORT', 'TRANSIT', 'OTHER']),
  counterName: z.string().trim().min(2).max(160),
  systemQtyKg: decString({ min: 0 }),
  countedQtyKg: decString({ min: 0 }),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
});
export const reconciliationSchema = z.object({
  stockCountId: uuid,
  adjustmentValueNgn: decString({ min: 0 }).optional().or(z.literal('')),
  reason: z.string().trim().min(4, 'Explain the variance').max(1000),
});

// ---- Sales ----
export const purchaseOrderSchema = z.object({
  poNumber: z.string().trim().min(2).max(60),
  poDate: dateStr,
  customerId: uuid,
  productId: uuid,
  receivingBankId: uuid.optional().or(z.literal('')),
  qtyKg: decString({ min: 0.001 }).refine(v => /^\d{1,12}(?:\.\d{1,3})?$/.test(v), 'Quantity must fit 12 whole digits and 3 decimals'),
  bagsCount: z.coerce.number().int().min(1).optional(),
  bagSizeKg: decString({ min: 0.001 }).refine(v => /^\d{1,12}(?:\.\d{1,3})?$/.test(v), 'Invalid bag size precision').optional().or(z.literal('')),
  unitPrice: decString({ min: 0.0001 }).refine(v => /^\d{1,14}(?:\.\d{1,4})?$/.test(v), 'Unit price must have at most 4 decimals'),
  currency: z.enum(['NGN', 'USD']),
  freightAmount: decString({ min: 0 }).refine(v => /^\d{1,18}(?:\.\d{1,2})?$/.test(v), 'Freight must have at most 2 decimals').default('0'),
  incoterms: z.enum(['FOB', 'CIF', 'CFR', 'EXW']),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
});
export const customerPaymentSchema = z.object({
  purchaseOrderId: uuid,
  bankAccountId: uuid,
  amount: decString({ min: 0.01 }).refine(v => /^\d{1,18}(?:\.\d{1,2})?$/.test(v), 'Amount must have at most 2 decimals'),
  currency: z.enum(['NGN', 'USD']),
  fxRateAtReceipt: decString({ min: 0.0001 }).refine(v => /^\d{1,14}(?:\.\d{1,4})?$/.test(v), 'FX rate must have at most 4 decimals'),
  receiptDate: dateStr,
  bankReference: z.string().trim().max(120).optional().or(z.literal('')),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});
export const dispatchSchema = z.object({
  productId: uuid,
  customerId: uuid,
  purchaseOrderId: uuid,
  containerNo: z.string().trim().max(30).optional().or(z.literal('')),
  batchNo: z.string().trim().min(1).max(40),
  waybillNo: z.string().trim().min(1).max(60),
  bagsCount: z.coerce.number().int().min(1),
  qtyKg: decString({ min: 0.001 }).refine(v => /^\d{1,12}(?:\.\d{1,3})?$/.test(v), 'Quantity must have at most 3 decimals'),
  truckNo: z.string().trim().min(1).max(40),
  agentName: z.string().trim().min(1).max(160),
  agentPhone: z.string().trim().min(1).max(40),
  driverName: z.string().trim().min(1).max(160),
  driverPhone: z.string().trim().min(1).max(40),
  escortName: z.string().trim().max(160).optional().or(z.literal('')),
  escortPhone: z.string().trim().max(40).optional().or(z.literal('')),
  dispatchDate: dateStr,
  expectedArrivalDate: dateStr.optional().or(z.literal('')),
});
export const wasteSaleSchema = z.object({
  saleDate: dateStr,
  productId: uuid,
  wasteGrade: z.enum(['RED_GUM', 'DANGER', 'STONE_GUM', 'TSAKI', 'DUST', 'GRADE_3', 'POWDER', 'GRADE_2_SPECIAL']),
  qtyKg: decString({ min: 0.001 }).refine(v => /^\d{1,12}(?:\.\d{1,3})?$/.test(v), 'Quantity must have at most 3 decimals'),
  unitPriceNgn: decString({ min: 0 }),
  customerName: z.string().trim().min(1).max(160),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});
export const customerSchema = z.object({
  buyerName: z.string().trim().min(2).max(160),
  companyName: z.string().trim().max(200).optional().or(z.literal('')),
  email: z.string().trim().email().optional().or(z.literal('')),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  addressLine1: z.string().trim().max(200).optional().or(z.literal('')),
  city: z.string().trim().max(80).optional().or(z.literal('')),
  country: z.string().trim().max(80).optional().or(z.literal('')),
});

// ---- Treasury ----
export const fxRateSchema = z.object({
  rateNgnPerUsd: decString({ min: 1 }),
  effectiveDate: dateStr,
  source: z.string().trim().max(120).optional().or(z.literal('')),
});
export const bankClosingSchema = z.object({
  bankAccountId: uuid,
  closingBalance: decString({ min: 0 }),
  weekEnding: dateStr,
});
export const bankInstructionSchema = z.object({
  sourceBankId: uuid,
  instructionType: z.enum(['INTERNAL_TRANSFER', 'SUPPLIER_PAYMENT', 'CUSTOMER_REFUND', 'PAYABLE_SETTLEMENT', 'IMPREST_FUNDING', 'FX_PURCHASE', 'CASH_WITHDRAWAL', 'OTHER']),
  beneficiaryName: z.string().trim().min(2).max(200),
  beneficiaryAccount: z.string().trim().max(40).optional().or(z.literal('')),
  beneficiaryBank: z.string().trim().max(200).optional().or(z.literal('')),
  amount: decString({ min: 0.01 }),
  currency: z.enum(['NGN', 'USD']),
  fxRate: decString({ min: 0 }).optional().or(z.literal('')),
  purpose: z.string().trim().max(1000).optional().or(z.literal('')),
});
export const imprestSchema = z.object({
  imprestAccountId: uuid,
  entryType: z.enum(['FUNDING', 'WASTE_SALE_REPAYMENT', 'REPAYMENT_TO_OFFICE', 'ADJUSTMENT']),
  amountNgn: decString({ allowNegative: true }),
  transactionDate: dateStr,
  bankAccountId: uuid.optional().or(z.literal('')),
  description: z.string().trim().max(500).optional().or(z.literal('')),
});
export const investmentSchema = z.object({
  assetName: z.string().trim().min(2).max(200),
  assetType: z.enum(['SHARES', 'REAL_ESTATE', 'BONDS', 'COMMODITIES', 'CRYPTO', 'OTHER']),
  currency: z.enum(['NGN', 'USD']),
  quantity: decString({ min: 0 }).optional().or(z.literal('')),
  purchaseDate: dateStr,
  purchaseUnitPrice: decString({ min: 0 }).optional().or(z.literal('')),
  purchaseCost: decString({ min: 0 }),
  currentUnitPrice: decString({ min: 0 }).optional().or(z.literal('')),
  currentValue: decString({ min: 0 }),
  description: z.string().trim().max(500).optional().or(z.literal('')),
});
export const fixedAssetSchema = z.object({
  assetCode: z.string().trim().min(1).max(40),
  assetName: z.string().trim().min(2).max(200),
  category: z.string().trim().max(80).optional().or(z.literal('')),
  purchaseDate: dateStr,
  acquisitionCostNgn: decString({ min: 0.01 }),
  accumulatedDepreciationNgn: decString({ min: 0 }).default('0'),
  impairmentNgn: decString({ min: 0 }).default('0'),
  usefulLifeMonths: z.coerce.number().int().min(1).optional(),
});

// ---- Expenses / Payables / Governance ----
export const expenseSchema = z.object({
  categoryId: uuid,
  description: z.string().trim().min(2).max(1000),
  amountNgn: decString({ min: 0.01 }),
  expenseDate: dateStr,
  vendorName: z.string().trim().max(160).optional().or(z.literal('')),
  truckNo: z.string().trim().max(40).optional().or(z.literal('')),
});
export const batchExpenseSchema = z.object({
  expenseDate: dateStr,
  rows: z.array(z.object({
    categoryId: uuid,
    description: z.string().trim().min(1).max(500),
    amountNgn: decString({ min: 0.01 }),
    vendorName: z.string().trim().max(160).optional().or(z.literal('')),
  })).min(1, 'Add at least one row'),
});
export const expenseCategorySchema = z.object({
  name: z.string().trim().min(2).max(120),
  costBucket: z.enum(['DIRECT_FACTORY', 'EXPORT_LOGISTICS', 'ADMIN_OVERHEAD', 'DIRECTOR_DRAW', 'OTHER_REVENUE_OFFSET']),
  description: z.string().trim().max(500).optional().or(z.literal('')),
});
export const payableSchema = z.object({
  creditorName: z.string().trim().min(2).max(200),
  description: z.string().trim().max(500).optional().or(z.literal('')),
  principalNgn: decString({ min: 0 }),
  markupNgn: decString({ min: 0 }).default('0'),
  dueDate: dateStr.optional().or(z.literal('')),
});
export const payableSettlementSchema = z.object({
  corporatePayableId: uuid,
  bankAccountId: uuid,
  amountNgn: decString({ min: 0.01 }),
  settlementDate: dateStr,
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});
export const ticketSchema = z.object({
  ticketType: z.enum(['ADVANCE_REQUEST', 'PAYMENT_REQUEST', 'EXPENSE_REQUEST', 'BANK_INSTRUCTION', 'OTHER']),
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(2000).optional().or(z.literal('')),
  amountNgn: decString({ min: 0 }).optional().or(z.literal('')),
  amountUsd: decString({ min: 0 }).optional().or(z.literal('')),
});
export const userSchema = z.object({
  staffCode: z.string().trim().min(2).max(32),
  fullName: z.string().trim().min(2).max(160),
  email: z.string().trim().email(),
  phone: z.string().trim().max(40).optional().or(z.literal('')),
  role: z.enum(['DIRECTOR', 'CFO', 'HOD', 'OPERATIONS_STAFF']),
  password: z.string().min(8).max(128),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type StockPurchaseInput = z.infer<typeof stockPurchaseSchema>;
export type CleaningLogInput = z.infer<typeof cleaningLogSchema>;
```

## `src/app/(dashboard)/sales/customer-payments/page.tsx`

```tsx
import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createCustomerPaymentAction } from '@/actions/sales';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Customer Payments' };

async function getPageData() {
  const [payments, openPos, banks, latestFx] = await Promise.all([
    db.customerPayment.findMany({
      orderBy: [{ receiptDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      select: {
        id: true, paymentRef: true, receiptDate: true, amount: true, currency: true, fxRateAtReceipt: true, bankReference: true, notes: true,
        purchaseOrder: { select: { poNumber: true, currency: true, totalAmount: true, customer: { select: { buyerName: true } } } },
        bankAccount: { select: { bankName: true } },
        recordedBy: { select: { fullName: true } },
      },
    }),
    db.purchaseOrder.findMany({
      where: { status: { in: ['APPROVED', 'COMPLETED'] }, paymentStatus: { not: 'PAID' } },
      orderBy: { poDate: 'desc' },
      select: { id: true, poNumber: true, currency: true, totalAmount: true, paymentStatus: true, customer: { select: { buyerName: true } } },
    }),
    db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, currency: true, accountNumber: true } }),
    db.fxRate.findFirst({ orderBy: { effectiveDate: 'desc' }, select: { rateNgnPerUsd: true, effectiveDate: true } }),
  ]);
  return { payments, openPos, banks, latestFx };
}

export default async function CustomerPaymentsPage() {
  const session = await requireFinanceOrRedirect();
  const canCapture = sessionCan(session, 'payments.capture');
  const res = await runQuery(getPageData, 'CustomerPayments');
  const today = new Date().toISOString().slice(0, 10);
  const fx = res.ok ? res.data.latestFx?.rateNgnPerUsd.toString() ?? '' : '';

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Customer Receipts"
        description="Receipts post against an approved PO, update payment status (UNPAID → PARTIALLY_PAID → PAID) and store the receipt FX rate. Realized FX gain or loss is not yet calculated."
      />
      {!res.ok ? (
        <DataUnavailable message="Customer payments could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Receipt', render: (p) => <span className="font-mono text-[11px] font-semibold">{p.paymentRef}</span> },
              { key: 'date', header: 'Date', render: (p) => p.receiptDate.toLocaleDateString('en-GB') },
              { key: 'po', header: 'PO', render: (p) => <span className="font-mono text-[11px]">{p.purchaseOrder.poNumber}</span> },
              { key: 'customer', header: 'Customer', render: (p) => p.purchaseOrder.customer.buyerName },
              { key: 'amount', header: 'Amount', num: true, render: (p) => <Money value={p.amount} currency={p.currency} className="font-bold" /> },
              { key: 'fx', header: 'FX at receipt', num: true, render: (p) => p.currency === 'USD' ? `₦${p.fxRateAtReceipt.toFixed(4)}` : '—' },
              { key: 'bank', header: 'Bank', render: (p) => p.bankAccount.bankName },
              { key: 'ref2', header: 'Bank ref', render: (p) => <span className="text-[11px] text-cfo-muted">{p.bankReference ?? '—'}</span> },
              { key: 'by', header: 'Recorded by', render: (p) => p.recordedBy.fullName },
            ]}
            rows={res.data.payments}
            rowKey={(p) => p.id}
            empty="No customer receipts recorded."
          />

          {canCapture && (
            <Section title="Record Receipt" description="Overpayments are rejected. The receipt, PO and bank currencies must match.">
              <FormShell action={createCustomerPaymentAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Purchase order">
                  <Select name="purchaseOrderId" required defaultValue="">
                    <option value="" disabled>Select open PO…</option>
                    {res.data.openPos.map((p) => (
                      <option key={p.id} value={p.id}>{p.poNumber} · {p.customer.buyerName} · {p.currency} {p.totalAmount.toFixed(2)} ({p.paymentStatus})</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Receiving bank">
                  <Select name="bankAccountId" required defaultValue="">
                    <option value="" disabled>Select bank…</option>
                    {res.data.banks.map((b) => <option key={b.id} value={b.id}>{b.bankName} ({b.currency}) · {b.accountNumber}</option>)}
                  </Select>
                </Field>
                <Field label="Amount"><TextInput name="amount" type="number" step="0.01" min="0.01" required /></Field>
                <Field label="Currency">
                  <Select name="currency" defaultValue="NGN"><option value="NGN">NGN</option><option value="USD">USD</option></Select>
                </Field>
                <Field label="FX rate at receipt (NGN/USD)" hint={fx ? `Latest closing: ₦${Number(fx).toLocaleString()}` : undefined}>
                  <TextInput name="fxRateAtReceipt" type="number" step="0.0001" min="1" defaultValue={fx || undefined} required />
                </Field>
                <Field label="Receipt date"><TextInput name="receiptDate" type="date" defaultValue={today} required /></Field>
                <Field label="Bank reference"><TextInput name="bankReference" /></Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Receipt</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
```

## `src/app/(dashboard)/logistics/dispatches/page.tsx`

```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createDispatchAction, updateDispatchStatusAction } from '@/actions/sales';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Dispatches' };

async function getPageData() {
  const [dispatches, products, customers, pos] = await Promise.all([
    db.dispatch.findMany({
      orderBy: [{ dispatchDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      select: {
        id: true, trackingRef: true, dispatchDate: true, status: true, waybillNo: true, batchNo: true, containerNo: true, qtyKg: true, bagsCount: true, truckNo: true, driverName: true,
        product: { select: { legacyCode: true, name: true } },
        customer: { select: { buyerName: true } },
        purchaseOrder: { select: { poNumber: true } },
      },
    }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true, grade: true } }),
    db.customer.findMany({ where: { isActive: true }, orderBy: { buyerName: 'asc' }, select: { id: true, buyerName: true } }),
    db.purchaseOrder.findMany({ where: { status: 'APPROVED' }, orderBy: { poDate: 'desc' }, select: { id: true, poNumber: true, customerId: true, productId: true } }),
  ]);
  return { dispatches, products, customers, pos };
}

export default async function DispatchesPage() {
  const session = await requirePermissionOrRedirect('dispatches.read');
  const canCapture = sessionCan(session, 'dispatches.capture');
  const res = await runQuery(getPageData, 'Dispatches');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Dispatches & Waybills"
        description="Outbound CLEAN stock movements to customers and ports. Dispatch reduces CLEAN, drives COGS at clean AVCO, and generates the printable A4 waybill."
      />
      {!res.ok ? (
        <DataUnavailable message="Dispatches could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Tracking', render: (d) => <span className="font-mono text-[11px] font-semibold">{d.trackingRef}</span> },
              { key: 'date', header: 'Date', render: (d) => d.dispatchDate.toLocaleDateString('en-GB') },
              { key: 'waybill', header: 'Waybill', render: (d) => <Link href={`/logistics/dispatches/${d.id}/waybill`} target="_blank" className="font-mono text-[11px] font-semibold text-cfo-blue hover:underline">{d.waybillNo} ↗</Link> },
              { key: 'product', header: 'Product', render: (d) => `${d.product.legacyCode} · ${d.product.name}` },
              { key: 'customer', header: 'Customer', render: (d) => d.customer.buyerName },
              { key: 'po', header: 'PO', render: (d) => d.purchaseOrder?.poNumber ?? '—' },
              { key: 'qty', header: 'Qty', num: true, render: (d) => <span className="font-semibold">{kgFormat(d.qtyKg)}</span> },
              { key: 'bags', header: 'Bags', num: true, render: (d) => d.bagsCount },
              { key: 'truck', header: 'Truck / driver', render: (d) => <>{d.truckNo}<span className="block text-[10.5px] text-cfo-muted">{d.driverName}</span></> },
              { key: 'status', header: 'Status', render: (d) => <Pill status={d.status} /> },
              { key: 'adv', header: '', render: (d) => {
                if (d.status === 'IN_TRANSIT') return <DecisionForm action={updateDispatchStatusAction} id={d.id} name="status" approveValue="OFFLOADED" approveLabel="Offloaded" />;
                if (d.status === 'OFFLOADED') return <DecisionForm action={updateDispatchStatusAction} id={d.id} name="status" approveValue="DELIVERED" approveLabel="Delivered" />;
                return null;
              } },
            ]}
            rows={res.data.dispatches}
            rowKey={(d) => d.id}
            empty="No dispatches recorded."
          />

          {canCapture && (
            <Section title="Record Dispatch" description="Dispatch is created IN_TRANSIT. Stock leaves CLEAN immediately at dispatch.">
              <FormShell action={createDispatchAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Product">
                  <Select name="productId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Customer">
                  <Select name="customerId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.customers.map((c) => <option key={c.id} value={c.id}>{c.buyerName}</option>)}</Select>
                </Field>
                <Field label="Approved purchase order">
                  <Select name="purchaseOrderId" required defaultValue=""><option value="" disabled>Select approved PO…</option>{res.data.pos.map((p) => <option key={p.id} value={p.id}>{p.poNumber}</option>)}</Select>
                </Field>
                <Field label="Container no. (optional)"><TextInput name="containerNo" placeholder="e.g. MSCU4829137" /></Field>
                <Field label="Batch no."><TextInput name="batchNo" required placeholder="e.g. B-2026-041" /></Field>
                <Field label="Waybill no."><TextInput name="waybillNo" required placeholder="e.g. WB-2026-118" /></Field>
                <Field label="Quantity (kg)"><TextInput name="qtyKg" type="number" step="0.001" min="0.001" required /></Field>
                <Field label="Number of bags"><TextInput name="bagsCount" type="number" min="1" step="1" required /></Field>
                <Field label="Truck no."><TextInput name="truckNo" required /></Field>
                <Field label="Agent name"><TextInput name="agentName" required /></Field>
                <Field label="Agent phone"><TextInput name="agentPhone" required /></Field>
                <Field label="Driver name"><TextInput name="driverName" required /></Field>
                <Field label="Driver phone"><TextInput name="driverPhone" required /></Field>
                <Field label="Escort name (optional)"><TextInput name="escortName" /></Field>
                <Field label="Escort phone (optional)"><TextInput name="escortPhone" /></Field>
                <Field label="Dispatch date"><TextInput name="dispatchDate" type="date" defaultValue={today} required /></Field>
                <Field label="Expected arrival"><TextInput name="expectedArrivalDate" type="date" /></Field>
                <Field label="Stock override reason (Director / CFO only)"><TextArea name="overrideReason" placeholder="Required when clean stock is insufficient" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Dispatch</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
```

## `src/app/(dashboard)/sales/waste-sales/page.tsx`

```tsx
import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createWasteSaleAction } from '@/actions/sales';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { Decimal, kgFormat, moneyCompact } from '@/lib/money';

export const metadata: Metadata = { title: 'Waste / By-Product Sales' };

const GRADES = ['RED_GUM', 'DANGER', 'STONE_GUM', 'TSAKI', 'DUST', 'GRADE_3', 'POWDER', 'GRADE_2_SPECIAL'] as const;

export default async function WasteSalesPage() {
  const session = await requirePermissionOrRedirect('waste.read');
  const canCapture = sessionCan(session, 'waste.capture');

  const res = await runQuery(async () => {
    const [sales, products] = await Promise.all([
      db.wasteSale.findMany({
        orderBy: [{ saleDate: 'desc' }, { createdAt: 'desc' }],
        take: 150,
        select: {
          id: true, salesRef: true, saleDate: true, wasteGrade: true, qtyKg: true, unitPriceNgn: true, totalAmountNgn: true, customerName: true, notes: true,
          product: { select: { legacyCode: true, name: true } },
          recordedBy: { select: { fullName: true } },
        },
      }),
      db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true, defaultWasteNrvPerKg: true } }),
    ]);
    return { sales, products };
  }, 'WasteSales');

  const totalNgn = res.ok ? res.data.sales.reduce((a, s) => a.plus(s.totalAmountNgn.toString()), new Decimal(0)) : new Decimal(0);
  const totalKg = res.ok ? res.data.sales.reduce((a, s) => a.plus(s.qtyKg.toString()), new Decimal(0)) : new Decimal(0);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="By-Product & Waste Monetisation"
        description="Historical waste sales are shown below. New postings are disabled until proceeds destination and per-grade stock controls are implemented."
      />
      {!res.ok ? (
        <DataUnavailable message="Waste sales could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Recorded Sales (recent)</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-green">{moneyCompact(totalNgn, 'NGN')}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Volume Sold (recent)</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{kgFormat(totalKg)}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Entries Shown</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{res.data.sales.length}</p></div>
          </div>

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (s) => <span className="font-mono text-[11px] font-semibold">{s.salesRef}</span> },
              { key: 'date', header: 'Date', render: (s) => s.saleDate.toLocaleDateString('en-GB') },
              { key: 'product', header: 'Product', render: (s) => `${s.product.legacyCode} · ${s.product.name}` },
              { key: 'grade', header: 'Waste grade', render: (s) => <span className="cfo-pill cfo-pill-slate">{s.wasteGrade.replaceAll('_', ' ')}</span> },
              { key: 'qty', header: 'Qty', num: true, render: (s) => <span className="font-semibold">{kgFormat(s.qtyKg)}</span> },
              { key: 'unit', header: 'Unit price', num: true, render: (s) => <Money value={s.unitPriceNgn} currency="NGN" /> },
              { key: 'total', header: 'Total', num: true, render: (s) => <Money value={s.totalAmountNgn} currency="NGN" className="font-bold" /> },
              { key: 'customer', header: 'Buyer', render: (s) => s.customerName },
              { key: 'by', header: 'By', render: (s) => s.recordedBy.fullName },
            ]}
            rows={res.data.sales}
            rowKey={(s) => s.id}
            empty="No waste sales recorded."
          />

          {canCapture && (
            <Section title="Record Waste Sale" description="Reduces WASTE stock for the selected product and waste grade.">
              <FormShell action={createWasteSaleAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Sale date"><TextInput name="saleDate" type="date" defaultValue={today} required /></Field>
                <Field label="Product">
                  <Select name="productId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Waste grade">
                  <Select name="wasteGrade" defaultValue="RED_GUM">{GRADES.map((g) => <option key={g} value={g}>{g.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Quantity (kg)"><TextInput name="qtyKg" type="number" step="0.001" min="0.001" required /></Field>
                <Field label="Unit price (NGN/kg)"><TextInput name="unitPriceNgn" type="number" step="0.01" min="0" required /></Field>
                <Field label="Buyer name"><TextInput name="customerName" required placeholder="e.g. Lagos Feed Mill" /></Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton disabled><BsPlusCircle size={13} aria-hidden /> Posting unavailable</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
```

## `tests/phase5-commercial-controls.test.ts`

```tsx
import { describe, expect, it } from 'vitest';
import { contractTotal, paymentState, receiptsInPoCurrency } from '../src/services/commercial-controls';
import { customerPaymentSchema, dispatchSchema, purchaseOrderSchema } from '../src/schemas';
import { Decimal } from '../src/lib/money';

const id = 'af6c55a5-cbb2-4c74-9835-2b8a533742c4';
describe('Phase 5 commercial controls', () => {
  it('calculates contract totals and rounds only the final result', () => {
    expect(contractTotal('22000.000', '1.2345', '100.00').toFixed(2)).toBe('27259.00');
    expect(contractTotal('0.001', '5.0000', '0').toFixed(2)).toBe('0.01');
  });
  it('converts legacy cross-currency receipts in the correct direction', () => {
    expect(receiptsInPoCurrency([{ amount: '160000', currency: 'NGN', fxRateAtReceipt: '1600' }], 'USD').toFixed(2)).toBe('100.00');
    expect(receiptsInPoCurrency([{ amount: '100', currency: 'USD', fxRateAtReceipt: '1600' }], 'NGN').toFixed(2)).toBe('160000.00');
    expect(() => receiptsInPoCurrency([{ amount: '1', currency: 'USD', fxRateAtReceipt: '0' }], 'NGN')).toThrow('INVALID_HISTORICAL_FX_RATE');
  });
  it('classifies receipt state', () => {
    const total = new Decimal('10');
    expect(paymentState(new Decimal('0'), total)).toBe('UNPAID');
    expect(paymentState(new Decimal('9.99'), total)).toBe('PARTIALLY_PAID');
    expect(paymentState(new Decimal('10'), total)).toBe('PAID');
  });
  it('requires a real PO id and exact quantity precision for dispatch', () => {
    const data = { productId:id, customerId:id, purchaseOrderId:'', qtyKg:'1.000', bagsCount:'1', batchNo:'b', waybillNo:'w', truckNo:'t', agentName:'a', agentPhone:'a', driverName:'d', driverPhone:'d', dispatchDate:'2026-12-14' };
    expect(dispatchSchema.safeParse(data).success).toBe(false);
    expect(dispatchSchema.safeParse({ ...data, purchaseOrderId:id, qtyKg:'1.0001' }).success).toBe(false);
    expect(dispatchSchema.safeParse({ ...data, purchaseOrderId:id }).success).toBe(true);
  });
  it('rejects prices, weights and receipts beyond DB precision before rounding', () => {
    const po = { poNumber:'TEST-01', poDate:'2026-12-14', customerId:id, productId:id, qtyKg:'1.0001', unitPrice:'1.00', currency:'USD', freightAmount:'0', incoterms:'FOB' };
    expect(purchaseOrderSchema.safeParse(po).success).toBe(false);
    const receipt = { purchaseOrderId:id, bankAccountId:id, amount:'1.001', currency:'USD', fxRateAtReceipt:'1600.0000', receiptDate:'2026-12-14' };
    expect(customerPaymentSchema.safeParse(receipt).success).toBe(false);
  });
});
```
