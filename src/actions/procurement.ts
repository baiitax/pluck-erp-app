'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { requireActionSession } from '@/lib/session';
import { assertDualControl, dualControlAuditFields, readJustification, selfApprovalReasonSuffix } from '@/lib/dual-control';
import { money, toDecimal, toKgString, toMoneyString, toRateString } from '@/lib/money';
import { stockPurchaseSchema, supplierAdvanceSchema, supplierSchema } from '@/schemas';

export interface ActionState { error?: string; ok?: boolean; message?: string }

async function nextRef(prefix: string, model: 'stockPurchase' | 'supplierAdvance'): Promise<string> {
  const year = new Date().getUTCFullYear();
  const count = model === 'stockPurchase'
    ? await db.stockPurchase.count()
    : await db.supplierAdvance.count();
  return `${prefix}-${year}-${String(count + 1).padStart(4, '0')}`;
}

export async function createStockPurchaseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('stock.capture'); } catch (e) { return { error: (e as Error).message }; }

  const parsed = stockPurchaseSchema.safeParse({
    supplierId: formData.get('supplierId'),
    productId: formData.get('productId'),
    qtyKg: formData.get('qtyKg'),
    bagsCount: formData.get('bagsCount') || undefined,
    unitCostNgn: formData.get('unitCostNgn'),
    purchaseDate: formData.get('purchaseDate'),
    notes: formData.get('notes') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;

  const qty = toDecimal(d.qtyKg);
  const unitCost = toDecimal(d.unitCostNgn);
  const total = money(qty.times(unitCost));
  const stockRef = await nextRef('STK', 'stockPurchase');

  await db.$transaction(async (tx) => {
    const sp = await tx.stockPurchase.create({
      data: {
        stockRef,
        supplierId: d.supplierId,
        productId: d.productId,
        qtyKg: toKgString(qty),
        bagsCount: d.bagsCount ?? null,
        unitCostNgn: toRateString(unitCost),
        totalNgn: toMoneyString(total),
        purchaseDate: new Date(d.purchaseDate),
        status: 'PENDING',
        notes: d.notes || null,
        createdById: session.userId,
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_PURCHASE', entityId: sp.id, action: 'CREATE', after: { stockRef, qtyKg: toKgString(qty), totalNgn: toMoneyString(total) } });
  });

  revalidatePath('/procurement/stock-purchases');
  revalidatePath('/procurement/stock-purchases/approve');
  revalidatePath('/');
  revalidatePath('/dashboard/executive');
  revalidatePath('/dashboard/stock');
  return { ok: true, message: `Stock purchase ${stockRef} recorded (PENDING approval).` };
}

export async function approveStockPurchaseAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('stock.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'APPROVED');
  const justification = readJustification(formData);
  if (!id) return;

  if (!['APPROVED', 'CANCELLED'].includes(decision)) throw new Error('Invalid stock purchase decision.');
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.stock_purchases WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.stockPurchase.findUniqueOrThrow({ where: { id } });
    if (before.status !== 'PENDING') return;
    // DUAL CONTROL — the officer who recorded the delivery may not also approve it.
    const dual = decision === 'APPROVED'
      ? assertDualControl({ role: session.role, actorId: session.userId, capturedById: before.createdById, justification })
      : { selfApproval: false, reason: null };
    await tx.$queryRaw`SELECT id FROM public.products WHERE id = ${before.productId}::uuid FOR UPDATE`;
    const computed = money(toDecimal(before.qtyKg.toString()).times(before.unitCostNgn.toString()));
    if (decision === 'APPROVED' && !computed.eq(before.totalNgn.toString())) throw new Error('STOCK_PURCHASE_ARITHMETIC_MISMATCH');
    const suffix = selfApprovalReasonSuffix(dual);
    await tx.stockPurchase.update({
      where: { id },
      data: {
        status: decision === 'APPROVED' ? 'APPROVED' : 'CANCELLED',
        ...(decision === 'APPROVED' ? { approvedById: session.userId, approvedAt: new Date() } : {}),
        ...(suffix ? { notes: [before.notes, suffix].filter(Boolean).join(' | ') } : {}),
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_PURCHASE', entityId: id, action: decision === 'APPROVED' ? 'APPROVE' : 'CANCEL', before: { status: before.status }, after: { status: decision, ...dualControlAuditFields(dual) } });
  });

  revalidatePath('/procurement/stock-purchases');
  revalidatePath('/procurement/stock-purchases/approve');
  revalidatePath('/');
  revalidatePath('/dashboard/executive');
  revalidatePath('/dashboard/stock');
}

export async function createSupplierAdvanceAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('advances.capture'); } catch (e) { return { error: (e as Error).message }; }

  const parsed = supplierAdvanceSchema.safeParse({
    supplierId: formData.get('supplierId'),
    productId: formData.get('productId') || '',
    bankAccountId: formData.get('bankAccountId') || '',
    entryType: formData.get('entryType'),
    amountNgn: formData.get('amountNgn'),
    description: formData.get('description') ?? '',
    transactionDate: formData.get('transactionDate'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;

  let amount = toDecimal(d.amountNgn);
  // Sign guard: DISBURSEMENT must be positive; REFUND/ADJUSTMENT may be negative.
  if (d.entryType === 'DISBURSEMENT' && amount.lte(0)) return { error: 'A disbursement must be a positive amount.' };
  if (d.entryType === 'REFUND' && amount.gt(0)) amount = amount.neg(); // refunds are outflows from agent
  if (amount.isZero()) return { error: 'Amount cannot be zero.' };

  const ref = await nextRef('ADV', 'supplierAdvance');
  await db.$transaction(async (tx) => {
    const adv = await tx.supplierAdvance.create({
      data: {
        transactionRef: ref,
        supplierId: d.supplierId,
        productId: d.productId || null,
        bankAccountId: d.bankAccountId || null,
        entryType: d.entryType,
        amountNgn: toMoneyString(amount),
        description: d.description || null,
        transactionDate: new Date(d.transactionDate),
        recordedById: session.userId,
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'SUPPLIER_ADVANCE', entityId: adv.id, action: 'CREATE', after: { transactionRef: ref, entryType: d.entryType, amountNgn: toMoneyString(amount) } });
  });

  revalidatePath('/procurement/supplier-advances');
  revalidatePath('/suppliers');
  revalidatePath('/');
  revalidatePath('/dashboard/executive');
  revalidatePath('/dashboard/stock');
  return { ok: true, message: `${d.entryType} ${ref} recorded.` };
}

export async function createSupplierAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('suppliers.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = supplierSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  await db.$transaction(async (tx) => {
    const supplier = await tx.supplier.create({
      data: {
        name: d.name, contactName: d.contactName || null, phone: d.phone || null, email: d.email || null,
        city: d.city || null, state: d.state || null, bankName: d.bankName || null,
        bankAccountName: d.bankAccountName || null, bankAccountNumber: d.bankAccountNumber || null,
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'SUPPLIER', entityId: supplier.id, action: 'CREATE', after: { name: d.name } });
  });
  revalidatePath('/suppliers');
  revalidatePath('/');
  revalidatePath('/dashboard/executive');
  revalidatePath('/dashboard/stock');
  return { ok: true, message: `Supplier ${d.name} added.` };
}
