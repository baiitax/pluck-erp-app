# Phase 6 — partial implementation source

Full contents of files changed in this increment. Phases 4–6 are incomplete; this is not a go-live sign-off.

## `src/actions/treasury.ts`

```tsx
'use server';

import { revalidatePath } from 'next/cache';
import { randomUUID } from 'node:crypto';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import { requireActionSession } from '@/lib/session';
import { money, toDecimal, toMoneyString, toRateString, usdToNgn } from '@/lib/money';
import {
  fxRateSchema, bankClosingSchema, bankInstructionSchema, imprestSchema,
  investmentSchema, fixedAssetSchema, payableSchema, payableSettlementSchema,
} from '@/schemas';

export interface ActionState { error?: string; ok?: boolean; message?: string }

async function refOf(prefix: string, count: number): Promise<string> {
  return `${prefix}-${new Date().getUTCFullYear()}-${String(count + 1).padStart(4, '0')}`;
}

export async function createFxRateAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('fx.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = fxRateSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const effectiveDate = new Date(d.effectiveDate);
  try {
    await db.$transaction(async tx => {
      // Serialise writers through a transaction-scoped advisory lock.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(64006001)::text AS acquired`;
      if (await tx.fxRate.findFirst({ where: { effectiveDate } })) throw new Error(`A rate already exists for ${d.effectiveDate}.`);
      const row = await tx.fxRate.create({ data: { rateNgnPerUsd: toRateString(d.rateNgnPerUsd), effectiveDate, source: d.source || null, createdById: session.userId, approvedById: session.userId, approvedAt: new Date() } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'FX_RATE', entityId: row.id, action: 'CREATE', after: { rateNgnPerUsd: row.rateNgnPerUsd.toString(), effectiveDate: d.effectiveDate, source: row.source } });
    });
  } catch (err) { return { error: `FX rate rejected: ${(err as Error).message.slice(0, 200)}` }; }
  revalidatePath('/treasury/fx-rates'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  return { ok: true, message: `FX rate ${toRateString(d.rateNgnPerUsd)} effective ${d.effectiveDate}.` };
}

export async function createBankClosingAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('banks.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = bankClosingSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const weekEnding = new Date(d.weekEnding);
  try {
    const updated = await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM bank_accounts WHERE id = ${d.bankAccountId}::uuid FOR UPDATE`;
      const bank = await tx.bankAccount.findUnique({ where: { id: d.bankAccountId } });
      if (!bank || !bank.isActive) throw new Error('An active bank account is required.');
      const existing = await tx.bankClosingBalance.findUnique({ where: { bankAccountId_weekEnding: { bankAccountId: d.bankAccountId, weekEnding } } });
      const rec = await tx.bankClosingBalance.upsert({
        where: { bankAccountId_weekEnding: { bankAccountId: d.bankAccountId, weekEnding } },
        update: { closingBalance: toMoneyString(d.closingBalance), recordedById: session.userId },
        create: { bankAccountId: d.bankAccountId, closingBalance: toMoneyString(d.closingBalance), weekEnding, recordedById: session.userId },
      });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'BANK_CLOSING_BALANCE', entityId: rec.id, action: existing ? 'UPDATE' : 'CREATE', before: existing ? { closingBalance: existing.closingBalance.toString() } : null, after: { bankAccountId: bank.id, weekEnding: d.weekEnding, closingBalance: rec.closingBalance.toString() } });
      return Boolean(existing);
    });
    revalidatePath('/treasury/banks'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
    return { ok: true, message: updated ? 'Closing balance updated.' : 'Closing balance recorded.' };
  } catch (err) { return { error: `Closing balance rejected: ${(err as Error).message.slice(0, 200)}` }; }
}

export async function createBankInstructionAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('instructions.create'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = bankInstructionSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  if (d.currency === 'USD' && d.fxRate && toDecimal(d.fxRate).lte(1)) return { error: 'FX rate must be greater than 1 for USD instructions.' };
  const instructionRef = await refOf('INST', await db.bankInstruction.count());
  await db.$transaction(async (tx) => {
    const i = await tx.bankInstruction.create({
      data: {
        instructionRef, sourceBankId: d.sourceBankId, instructionType: d.instructionType,
        beneficiaryName: d.beneficiaryName, beneficiaryAccount: d.beneficiaryAccount || null, beneficiaryBank: d.beneficiaryBank || null,
        amount: toMoneyString(d.amount), currency: d.currency, fxRate: d.fxRate ? toRateString(d.fxRate) : null,
        purpose: d.purpose || null, status: 'PENDING', createdById: session.userId,
      },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'BANK_INSTRUCTION', entityId: i.id, action: 'CREATE', after: { instructionRef } });
  });
  revalidatePath('/treasury/bank-instructions');
  return { ok: true, message: `Instruction ${instructionRef} created (PENDING).` };
}

export async function decideBankInstructionAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('instructions.approve');
  const id = String(formData.get('id') ?? '');
  const action = String(formData.get('action') ?? 'APPROVE');
  if (!id) return;
  await db.$transaction(async (tx) => {
    const before = await tx.bankInstruction.findUniqueOrThrow({ where: { id } });
    if (before.status !== 'PENDING') return;
    const next = action === 'APPROVE' ? 'APPROVED' : action === 'SEND' ? 'SENT' : action === 'COMPLETE' ? 'COMPLETED' : 'REJECTED';
    await tx.bankInstruction.update({
      where: { id },
      data: { status: next as never, ...(action === 'APPROVE' ? { approvedById: session.userId } : {}), ...(action === 'COMPLETE' || action === 'SEND' ? { processedAt: new Date() } : {}) },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'BANK_INSTRUCTION', entityId: id, action: action, before: { status: before.status }, after: { status: next } });
  });
  revalidatePath('/treasury/bank-instructions');
}

export async function advanceBankInstructionAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('instructions.approve');
  const id = String(formData.get('id') ?? '');
  const next = String(formData.get('next') ?? '');
  if (!id || !['APPROVED', 'SENT', 'COMPLETED', 'REJECTED', 'CANCELLED'].includes(next)) return;
  await db.$transaction(async (tx) => {
    const before = await tx.bankInstruction.findUniqueOrThrow({ where: { id } });
    await tx.bankInstruction.update({ where: { id }, data: { status: next as never, ...(next === 'COMPLETED' || next === 'SENT' ? { processedAt: new Date() } : {}), ...(next === 'APPROVED' ? { approvedById: session.userId } : {}) } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'BANK_INSTRUCTION', entityId: id, action: 'STATUS', before: { status: before.status }, after: { status: next } });
  });
  revalidatePath('/treasury/bank-instructions');
}

export async function createImprestAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('imprest.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = imprestSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const ref = await refOf('IMPR', await db.imprestTransaction.count());
  await db.$transaction(async (tx) => {
    const t = await tx.imprestTransaction.create({
      data: { transactionRef: ref, entryType: d.entryType, amountNgn: toMoneyString(d.amountNgn), transactionDate: new Date(d.transactionDate), bankAccountId: d.bankAccountId || null, imprestAccountId: d.imprestAccountId, description: d.description || null, recordedById: session.userId },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'IMPREST_TRANSACTION', entityId: t.id, action: 'CREATE', after: { transactionRef: ref, amountNgn: toMoneyString(d.amountNgn) } });
  });
  revalidatePath('/treasury/imprest');
  return { ok: true, message: `Imprest entry ${ref} recorded.` };
}

export async function createInvestmentAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('investments.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = investmentSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const shares = d.assetType === 'SHARES';
  if (shares && (!d.quantity || !d.purchaseUnitPrice || toDecimal(d.quantity).lte(0) || toDecimal(d.purchaseUnitPrice).lte(0))) return { error: 'Shares require positive quantity and purchase unit price.' };
  const cost = shares ? money(toDecimal(d.quantity!).times(d.purchaseUnitPrice!)) : money(d.purchaseCost);
  try {
    await db.$transaction(async tx => {
      const inv = await tx.investment.create({ data: {
        assetName: d.assetName, assetType: d.assetType, currency: d.currency, purchaseDate: new Date(d.purchaseDate),
        quantity: shares ? toRateString(d.quantity!) : null,
        purchaseUnitPrice: shares ? toRateString(d.purchaseUnitPrice!) : null,
        currentUnitPrice: shares ? toRateString(d.purchaseUnitPrice!) : null,
        purchaseCost: toMoneyString(cost), currentValue: toMoneyString(cost), description: d.description || null,
        status: 'ACTIVE', managedById: session.userId,
      } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'INVESTMENT', entityId: inv.id, action: 'CREATE', after: { assetName: inv.assetName, assetType: inv.assetType, currency: inv.currency, quantity: inv.quantity?.toString() ?? null, purchaseUnitPrice: inv.purchaseUnitPrice?.toString() ?? null, purchaseCost: inv.purchaseCost.toString(), currentValue: inv.currentValue.toString(), status: inv.status } });
    });
  } catch (err) { return { error: `Investment rejected: ${(err as Error).message.slice(0, 200)}` }; }
  revalidatePath('/treasury/investments'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  return { ok: true, message: `Investment "${d.assetName}" recorded.` };
}

export async function updateInvestmentPriceAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('investments.write'); } catch (e) { return { error: (e as Error).message }; }
  const id = String(formData.get('id') ?? '');
  const value = String(formData.get('currentUnitPrice') ?? '').trim();
  if (!id || !/^\d{1,14}(?:\.\d{1,4})?$/.test(value)) return { error: 'Enter a valid non-negative price/value with at most four decimals.' };
  try {
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM investments WHERE id = ${id}::uuid FOR UPDATE`;
      const inv = await tx.investment.findUniqueOrThrow({ where: { id } });
      if (inv.status !== 'ACTIVE') throw new Error('Only active investments may be repriced.');
      const isShares = inv.assetType === 'SHARES';
      if (isShares && !inv.quantity) throw new Error('Share quantity is missing.');
      if (!isShares && !/^\d{1,18}(?:\.\d{1,2})?$/.test(value)) throw new Error('Lump-sum value must have at most two decimals.');
      const newValue = isShares ? money(toDecimal(inv.quantity!.toString()).times(value)) : money(value);
      const updated = await tx.investment.update({ where: { id }, data: { currentUnitPrice: isShares ? toRateString(value) : null, currentValue: toMoneyString(newValue) } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'INVESTMENT', entityId: id, action: 'REPRICE', before: { currentUnitPrice: inv.currentUnitPrice?.toString() ?? null, currentValue: inv.currentValue.toString() }, after: { currentUnitPrice: updated.currentUnitPrice?.toString() ?? null, currentValue: updated.currentValue.toString() } });
    });
  } catch (err) { return { error: `Reprice rejected: ${(err as Error).message.slice(0, 200)}` }; }
  revalidatePath('/treasury/investments'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  return { ok: true, message: 'Market valuation updated.' };
}

export async function liquidateInvestmentAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('investments.write');
  const id = String(formData.get('id') ?? '');
  if (!id) throw new Error('Investment id required.');
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM investments WHERE id = ${id}::uuid FOR UPDATE`;
    const inv = await tx.investment.findUniqueOrThrow({ where: { id } });
    if (inv.status !== 'ACTIVE') throw new Error('Investment is not active.');
    const updated = await tx.investment.update({ where: { id }, data: { status: 'LIQUIDATED', disposedAt: new Date() } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'INVESTMENT', entityId: id, action: 'LIQUIDATE', before: { status: inv.status, currentValue: inv.currentValue.toString() }, after: { status: updated.status, disposedAt: updated.disposedAt?.toISOString() } });
  });
  revalidatePath('/treasury/investments'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
}

export async function createFixedAssetAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('assets.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = fixedAssetSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const cost = toDecimal(d.acquisitionCostNgn);
  const dep = toDecimal(d.accumulatedDepreciationNgn || '0');
  const imp = toDecimal(d.impairmentNgn || '0');
  const nbv = cost.minus(dep).minus(imp);
  if (nbv.lt(0)) return { error: 'Depreciation + impairment cannot exceed acquisition cost (NBV would be negative).' };
  await db.$transaction(async tx => {
    const fa = await tx.fixedAsset.create({ data: { assetCode: d.assetCode, assetName: d.assetName, category: d.category || null, purchaseDate: new Date(d.purchaseDate), acquisitionCostNgn: toMoneyString(cost), accumulatedDepreciationNgn: toMoneyString(dep), impairmentNgn: toMoneyString(imp), netBookValueNgn: toMoneyString(nbv), usefulLifeMonths: d.usefulLifeMonths ?? null, status: 'ACTIVE', registeredById: session.userId } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'FIXED_ASSET', entityId: fa.id, action: 'CREATE', after: { assetCode: d.assetCode, acquisitionCostNgn: toMoneyString(cost), accumulatedDepreciationNgn: toMoneyString(dep), impairmentNgn: toMoneyString(imp), netBookValueNgn: toMoneyString(nbv) } });
  });
  revalidatePath('/treasury/fixed-assets'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  return { ok: true, message: `Fixed asset ${d.assetCode} registered (NBV ${toMoneyString(nbv)}).` };
}

export async function createPayableAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('payables.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = payableSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const payableRef = await refOf('PAY', await db.corporatePayable.count());
  await db.$transaction(async (tx) => {
    const p = await tx.corporatePayable.create({
      data: { payableRef, creditorName: d.creditorName, description: d.description || null, principalNgn: toMoneyString(d.principalNgn), markupNgn: toMoneyString(d.markupNgn || '0'), dueDate: d.dueDate ? new Date(d.dueDate) : null, status: 'OUTSTANDING', createdById: session.userId, approvedById: session.userId, approvedAt: new Date() },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'CORPORATE_PAYABLE', entityId: p.id, action: 'CREATE', after: { payableRef, principalNgn: toMoneyString(d.principalNgn) } });
  });
  revalidatePath('/finance/payables');
  return { ok: true, message: `Payable ${payableRef} created.` };
}

export async function settlePayableAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('settlements.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = payableSettlementSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const settlementRef = `SET-${randomUUID()}`;
  try {
    await db.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM corporate_payables WHERE id = ${d.corporatePayableId}::uuid FOR UPDATE`;
      const payable = await tx.corporatePayable.findUnique({ where: { id: d.corporatePayableId }, include: { settlements: true } });
      if (!payable) throw new Error('Payable not found.');
      if (['SETTLED', 'WRITTEN_OFF', 'CANCELLED'].includes(payable.status)) throw new Error('This payable is closed.');
      const bank = await tx.bankAccount.findUnique({ where: { id: d.bankAccountId } });
      if (!bank || !bank.isActive || bank.currency !== 'NGN') throw new Error('Select an active NGN bank account.');
      const obligation = toDecimal(payable.principalNgn.toString()).plus(payable.markupNgn.toString());
      const already = payable.settlements.reduce((a, item) => a.plus(item.amountNgn.toString()), toDecimal('0'));
      const outstanding = obligation.minus(already);
      const amount = toDecimal(d.amountNgn);
      if (amount.gt(outstanding)) throw new Error(`Settlement exceeds outstanding obligation (${outstanding.toFixed(2)} NGN).`);
      const entry = await tx.payableSettlement.create({ data: { settlementRef, corporatePayableId: payable.id, bankAccountId: bank.id, amountNgn: toMoneyString(amount), settlementDate: new Date(d.settlementDate), notes: d.notes || null, recordedById: session.userId } });
      const newSettled = already.plus(amount);
      const status = newSettled.gte(obligation) ? 'SETTLED' : newSettled.gt(0) ? 'PARTIALLY_SETTLED' : 'OUTSTANDING';
      await tx.corporatePayable.update({ where: { id: payable.id }, data: { status, settledAt: status === 'SETTLED' ? new Date() : null } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'PAYABLE_SETTLEMENT', entityId: entry.id, action: 'CREATE', before: { payableStatus: payable.status, settledNgn: already.toFixed(2), outstandingNgn: outstanding.toFixed(2) }, after: { settlementRef, corporatePayableId: payable.id, amountNgn: toMoneyString(amount), payableStatus: status, settledNgn: newSettled.toFixed(2), outstandingNgn: obligation.minus(newSettled).toFixed(2) } });
    });
  } catch (err) { return { error: `Settlement rejected: ${(err as Error).message.slice(0, 200)}` }; }
  revalidatePath('/finance/payables'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  return { ok: true, message: `Settlement ${settlementRef} posted.` };
}

export async function createExpenseAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('expenses.capture'); } catch (e) { return { error: (e as Error).message }; }
  const expenseSchemaMod = await import('@/schemas');
  const parsed = expenseSchemaMod.expenseSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const category = await db.expenseCategory.findUnique({ where: { id: d.categoryId } });
  if (!category) return { error: 'Expense category not found.' };
  const expenseRef = await refOf('EXP', await db.expense.count());
  await db.$transaction(async (tx) => {
    const e = await tx.expense.create({
      data: { expenseRef, categoryId: d.categoryId, costBucket: category.costBucket, description: d.description, amountNgn: toMoneyString(d.amountNgn), expenseDate: new Date(d.expenseDate), vendorName: d.vendorName || null, truckNo: d.truckNo || null, status: 'PENDING', expenseById: session.userId },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'EXPENSE', entityId: e.id, action: 'CREATE', after: { expenseRef, amountNgn: toMoneyString(d.amountNgn), costBucket: category.costBucket } });
  });
  revalidatePath('/finance/expenses');
  return { ok: true, message: `Expense ${expenseRef} submitted for approval.` };
}
```

## `src/actions/admin.ts`

```tsx
'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import { requireActionSession } from '@/lib/session';
import { hashPassword } from '@/lib/password';
import { strongPasswordSchema, userSchema } from '@/schemas';

export interface ActionState { error?: string; ok?: boolean; message?: string }

export async function createUserAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession(); } catch (e) { return { error: (e as Error).message }; }
  if (!['DIRECTOR', 'CFO'].includes(session.role) || session.mustChangePassword) return { error: 'FORBIDDEN' };
  const parsed = userSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const passwordCheck = strongPasswordSchema.safeParse(d.password);
  if (!passwordCheck.success) return { error: passwordCheck.error.issues[0]?.message ?? 'Invalid password' };

  const dupe = await db.user.findFirst({ where: { OR: [{ email: d.email.toLowerCase() }, { staffCode: d.staffCode }] } });
  if (dupe) return { error: 'A user with that email or staff code already exists.' };

  const passwordHash = await hashPassword(d.password);
  await db.$transaction(async tx => {
    const u = await tx.user.create({ data: { staffCode: d.staffCode, fullName: d.fullName, email: d.email.toLowerCase(), phone: d.phone || null, passwordHash, role: d.role, mustChangePassword: true } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'USER', entityId: u.id, action: 'CREATE', after: { email: u.email, role: u.role, isActive: u.isActive, mustChangePassword: u.mustChangePassword } });
  });
  revalidatePath('/settings/users'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  return { ok: true, message: `User ${d.fullName} created (${d.role}).` };
}

export async function toggleUserActiveAction(formData: FormData): Promise<void> {
  const session = await requireActionSession();
  if (!['DIRECTOR', 'CFO'].includes(session.role) || session.mustChangePassword) throw new Error('FORBIDDEN');
  const id = String(formData.get('id') ?? '');
  if (!id) throw new Error('User id required.');
  if (id === session.userId) throw new Error('Cannot change your own activation status.');
  await db.$transaction(async tx => {
    // Lock the full director set in a consistent order to avoid concurrent lockout.
    await tx.$queryRaw`SELECT id FROM users WHERE role = 'DIRECTOR' ORDER BY id FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid FOR UPDATE`;
    const u = await tx.user.findUniqueOrThrow({ where: { id } });
    if (u.role === 'DIRECTOR' && u.isActive) {
      const remaining = await tx.user.count({ where: { role: 'DIRECTOR', isActive: true, id: { not: id } } });
      if (remaining === 0) throw new Error('Cannot deactivate the last active Director.');
    }
    await tx.user.update({ where: { id }, data: { isActive: !u.isActive } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'USER', entityId: id, action: u.isActive ? 'DEACTIVATE' : 'ACTIVATE', before: { isActive: u.isActive, role: u.role }, after: { isActive: !u.isActive, role: u.role } });
  }, { isolationLevel: 'Serializable' });
  revalidatePath('/settings/users'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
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
  quantity: decString({ min: 0 }).refine(v => /^\d{1,14}(?:\.\d{1,4})?$/.test(v), 'Maximum four decimal places').optional().or(z.literal('')),
  purchaseDate: dateStr,
  purchaseUnitPrice: decString({ min: 0 }).refine(v => /^\d{1,14}(?:\.\d{1,4})?$/.test(v), 'Maximum four decimal places').optional().or(z.literal('')),
  purchaseCost: decString({ min: 0 }).refine(v => /^\d{1,18}(?:\.\d{1,2})?$/.test(v), 'Maximum two decimal places'),
  currentUnitPrice: decString({ min: 0 }).refine(v => /^\d{1,14}(?:\.\d{1,4})?$/.test(v), 'Maximum four decimal places').optional().or(z.literal('')),
  currentValue: decString({ min: 0 }).refine(v => /^\d{1,18}(?:\.\d{1,2})?$/.test(v), 'Maximum two decimal places'),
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
  amountNgn: decString({ min: 0.01 }).refine(v => /^\d{1,18}(?:\.\d{1,2})?$/.test(v), 'Amount must have at most two decimal places'),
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

## `src/components/forms/RepriceForm.tsx`

```tsx
'use client';

import { useState } from 'react';

import type { ActionState } from '@/actions/treasury';

/** Inline share reprice control — posts id + currentUnitPrice to the action. */
export default function RepriceForm({
  id, action, isShares = true,
}: {
  id: string;
  isShares?: boolean;
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
}) {
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    if (!value) return;
    setPending(true);
    const fd = new FormData();
    fd.set('id', id);
    fd.set('currentUnitPrice', value);
    const res = await action({}, fd);
    setPending(false);
    if (res.error) setErr(res.error); else { setErr(null); setValue(''); }
  }

  return (
    <div className="flex items-center gap-1.5">
      <input
        name="currentUnitPrice"
        type="number"
        step="0.0001"
        min="0"
        placeholder={isShares ? 'Unit price' : 'Total value'}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="h-8 w-24 rounded-lg border border-cfo-line px-2 text-[11px]"
      />
      <button
        type="button"
        disabled={pending || !value}
        onClick={submit}
        className="rounded-lg bg-cfo-blue px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
      >
        {pending ? '…' : 'Reprice'}
      </button>
      {err && <span className="text-[10.5px] text-cfo-red">{err}</span>}
    </div>
  );
}
```

## `src/app/(dashboard)/treasury/investments/page.tsx`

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
import RepriceForm from '@/components/forms/RepriceForm';
import { createInvestmentAction, updateInvestmentPriceAction, liquidateInvestmentAction } from '@/actions/treasury';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { Decimal, moneyCompact } from '@/lib/money';
import { getClosingFxRate } from '@/services/fx-engine';
import DecisionForm from '@/components/forms/DecisionForm';

export const metadata: Metadata = { title: 'Investments' };

const TYPES = ['SHARES', 'REAL_ESTATE', 'BONDS', 'COMMODITIES', 'CRYPTO', 'OTHER'] as const;

export default async function InvestmentsPage() {
  const session = await requireFinanceOrRedirect();
  const canWrite = sessionCan(session, 'investments.write');

  const res = await runQuery(async () => {
    const [investments, fx] = await Promise.all([
      db.investment.findMany({
        orderBy: [{ status: 'asc' }, { purchaseDate: 'desc' }],
        select: {
          id: true, assetName: true, assetType: true, currency: true, quantity: true, purchaseDate: true,
          purchaseCost: true, currentUnitPrice: true, currentValue: true, status: true, description: true,
          managedBy: { select: { fullName: true } },
        },
      }),
      getClosingFxRate(new Date()),
    ]);
    return { investments, fx };
  }, 'Investments');
  const today = new Date().toISOString().slice(0, 10);
  const fx = res.ok ? new Decimal(res.data.fx.rateNgnPerUsd) : null;
  const active = res.ok ? res.data.investments.filter(i => i.status === 'ACTIVE') : [];
  const totalCost = active.reduce((a, i) => a.plus(new Decimal(i.purchaseCost.toString()).times(i.currency === 'USD' ? fx! : 1)), new Decimal(0));
  const totalValue = active.reduce((a, i) => a.plus(new Decimal(i.currentValue.toString()).times(i.currency === 'USD' ? fx! : 1)), new Decimal(0));

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Treasury & Capital"
        title="Investments Portfolio"
        description="Shares, bonds, real estate and other holdings. Investments are an EV component; USD holdings revalue at closing FX, and share prices are re-based qty × unit price on each reprice."
      />
      {!res.ok ? (
        <DataUnavailable message="Investments could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[['Principal invested', totalCost], ['Current valuation', totalValue], ['Unrealized P&L', totalValue.minus(totalCost)]].map(([label, value]) => <div className="cfo-card cfo-card-pad" key={String(label)}><p className="cfo-kpi-label">{String(label)}</p><p className="font-bold">{moneyCompact(value as Decimal, 'NGN')}</p></div>)}</div>
          <DataTable
            columns={[
              { key: 'name', header: 'Asset', render: (i) => <>{i.assetName}{i.description && <span className="block text-[10.5px] text-cfo-muted">{i.description}</span>}</> },
              { key: 'type', header: 'Type', render: (i) => <span className="cfo-pill cfo-pill-slate">{i.assetType.replaceAll('_', ' ')}</span> },
              { key: 'ccy', header: 'Ccy', render: (i) => i.currency },
              { key: 'qty', header: 'Units', num: true, render: (i) => i.quantity ? i.quantity.toFixed(4) : '—' },
              { key: 'cost', header: 'Cost', num: true, render: (i) => <Money value={i.purchaseCost} currency={i.currency as 'NGN' | 'USD'} /> },
              { key: 'price', header: 'Current unit price', num: true, render: (i) => i.currentUnitPrice ? <Money value={i.currentUnitPrice} currency={i.currency as 'NGN' | 'USD'} /> : '—' },
              { key: 'value', header: 'Current value', num: true, render: (i) => <Money value={i.currentValue} currency={i.currency as 'NGN' | 'USD'} className="font-bold" /> },
              { key: 'status', header: 'Status', render: (i) => <Pill status={i.status} /> },
              { key: 'reprice', header: '', render: (i) => i.status === 'ACTIVE' && canWrite ? <><RepriceForm id={i.id} action={updateInvestmentPriceAction} isShares={i.assetType === 'SHARES'} /><DecisionForm action={liquidateInvestmentAction} id={i.id} approveLabel="Mark liquidated" /></> : null },
            ]}
            rows={res.data.investments}
            rowKey={(i) => i.id}
            empty="No investments recorded."
          />

          {canWrite && (
            <Section title="Add Investment" description="Shares use quantity × unit price; other assets use purchase cost. Initial market value equals purchase cost.">
              <FormShell action={createInvestmentAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Asset name"><TextInput name="assetName" required /></Field>
                <Field label="Asset type"><Select name="assetType" defaultValue="SHARES">{TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</Select></Field>
                <Field label="Currency"><Select name="currency" defaultValue="NGN"><option value="NGN">NGN</option><option value="USD">USD</option></Select></Field>
                <Field label="Purchase date"><TextInput name="purchaseDate" type="date" defaultValue={today} required /></Field>
                <Field label="Quantity (units)"><TextInput name="quantity" type="number" step="0.0001" min="0" /></Field>
                <Field label="Purchase unit price"><TextInput name="purchaseUnitPrice" type="number" step="0.0001" min="0" /></Field>
                <Field label="Purchase cost (total)"><TextInput name="purchaseCost" type="number" step="0.01" min="0" required /></Field>
                <input type="hidden" name="currentUnitPrice" value="" />
                <input type="hidden" name="currentValue" value="0" />
                <Field label="Description"><TextArea name="description" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Add Investment</SubmitButton></div>
              </FormShell>
              <p className="mt-2 text-[11px] text-cfo-muted">{fx ? `Closing FX: ₦${fx.toFixed(4)}/USD` : 'No FX rate on file.'}</p>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
```

## `src/app/(dashboard)/settings/users/page.tsx`

```tsx
import type { Metadata } from 'next';
import { BsPersonPlus } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import FormShell from '@/components/forms/FormShell';
import DecisionForm from '@/components/forms/DecisionForm';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createUserAction, toggleUserActiveAction } from '@/actions/admin';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { ROLE_LABEL } from '@/lib/rbac';

export const metadata: Metadata = { title: 'Users & Audit Log' };

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ auditPage?: string }> }) {
  const session = await requireFinanceOrRedirect();
  const canViewAudit = sessionCan(session, 'reports.audit_view');
  const sp = await searchParams;
  const auditPage = Math.max(0, Number(sp.auditPage ?? '0') || 0);
  const PAGE = 25;

  const res = await runQuery(async () => {
    const [users, audit, auditCount] = await Promise.all([
      db.user.findMany({
        orderBy: [{ role: 'asc' }, { fullName: 'asc' }],
        select: { id: true, staffCode: true, fullName: true, email: true, phone: true, role: true, isActive: true, createdAt: true },
      }),
      canViewAudit
        ? db.auditLog.findMany({
            orderBy: { createdAt: 'desc' },
            skip: auditPage * PAGE,
            take: PAGE,
            select: { id: true, entityType: true, entityId: true, action: true, actorRole: true, createdAt: true, actor: { select: { fullName: true } }, afterJson: true },
          })
        : Promise.resolve([]),
      canViewAudit ? db.auditLog.count() : Promise.resolve(0),
    ]);
    return { users, audit, auditCount };
  }, 'Users');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Settings & Administration"
        title="Users, Roles & Audit Log"
        description="Role-based access control across DIRECTOR, CFO, HOD and OPERATIONS_STAFF. Financial audit events are shown below; transaction coverage is still being verified."
      />
      {!res.ok ? (
        <DataUnavailable message="User administration could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Users</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Staff code</th><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Created</th><th></th></tr></thead>
              <tbody>
                {res.data.users.map((u) => (
                  <tr key={u.id}>
                    <td className="font-mono text-[11px]">{u.staffCode}</td>
                    <td className="font-semibold">{u.fullName}{u.id === session.userId && <span className="ml-1.5 cfo-pill cfo-pill-blue">You</span>}</td>
                    <td className="text-[11.5px]">{u.email}</td>
                    <td><span className={`cfo-pill ${u.role === 'DIRECTOR' ? 'cfo-pill-blue' : u.role === 'CFO' ? 'cfo-pill-green' : 'cfo-pill-slate'}`}>{ROLE_LABEL[u.role]}</span></td>
                    <td><span className={`cfo-pill ${u.isActive ? 'cfo-pill-green' : 'cfo-pill-red'}`}>{u.isActive ? 'Active' : 'Inactive'}</span></td>
                    <td>{u.createdAt.toLocaleDateString('en-GB')}</td>
                    <td>{u.id !== session.userId && <DecisionForm action={toggleUserActiveAction} id={u.id} name="action" approveValue="TOGGLE" approveLabel={u.isActive ? 'Deactivate' : 'Activate'} />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <Section title="Create User" description="New users must change their initial password at first sign-in.">
            <FormShell action={createUserAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Staff code"><TextInput name="staffCode" required placeholder="PLK-EMP-0005" /></Field>
              <Field label="Full name"><TextInput name="fullName" required /></Field>
              <Field label="Email"><TextInput name="email" type="email" required /></Field>
              <Field label="Phone"><TextInput name="phone" /></Field>
              <Field label="Role">
                <Select name="role" defaultValue="OPERATIONS_STAFF">
                  <option value="DIRECTOR">{ROLE_LABEL.DIRECTOR}</option>
                  <option value="CFO">{ROLE_LABEL.CFO}</option>
                  <option value="HOD">{ROLE_LABEL.HOD}</option>
                  <option value="OPERATIONS_STAFF">{ROLE_LABEL.OPERATIONS_STAFF}</option>
                </Select>
              </Field>
              <Field label="Initial password" hint="Minimum 8 characters"><TextInput name="password" type="password" minLength={8} required /></Field>
              <div className="flex items-end"><SubmitButton><BsPersonPlus size={13} aria-hidden /> Create User</SubmitButton></div>
            </FormShell>
          </Section>

          {canViewAudit && (
            <section className="cfo-card overflow-x-auto">
              <header className="flex items-center justify-between border-b border-cfo-line px-4 py-3">
                <div>
                  <h3 className="text-[13px] font-bold text-cfo-ink">Immutable Audit Log</h3>
                  <p className="text-[11px] text-cfo-muted">{res.data.auditCount.toLocaleString()} events · append-only, enforced by PostgreSQL triggers</p>
                </div>
                <div className="flex gap-1.5">
                  {auditPage > 0 && <a href={`/settings/users?auditPage=${auditPage - 1}`} className="rounded-lg border border-cfo-line bg-white px-3 py-1.5 text-[11px] font-semibold text-cfo-ink">← Newer</a>}
                  {(auditPage + 1) * PAGE < res.data.auditCount && <a href={`/settings/users?auditPage=${auditPage + 1}`} className="rounded-lg border border-cfo-line bg-white px-3 py-1.5 text-[11px] font-semibold text-cfo-ink">Older →</a>}
                </div>
              </header>
              <table className="cfo-table">
                <thead><tr><th>When</th><th>Actor</th><th>Role</th><th>Entity</th><th>Action</th><th>Detail</th></tr></thead>
                <tbody>
                  {res.data.audit.map((a) => (
                    <tr key={a.id}>
                      <td className="whitespace-nowrap text-[11px]">{a.createdAt.toLocaleString('en-GB')}</td>
                      <td>{a.actor?.fullName ?? "System"}</td>
                      <td className="text-[11px]">{a.actorRole}</td>
                      <td><span className="cfo-pill cfo-pill-slate">{a.entityType}</span></td>
                      <td className="font-semibold text-[11.5px]">{a.action}</td>
                      <td className="max-w-[360px] truncate font-mono text-[10.5px] text-cfo-muted">{a.afterJson ? JSON.stringify(a.afterJson) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </div>
  );
}
```

## `scripts/verify-financial-reconciliation.ts`

```tsx
/**
 * Read-only reconciliation diagnostics. This does not authorize go-live.
 * Usage: npx tsx scripts/verify-financial-reconciliation.ts [YYYY-MM-DD]
 *
 * The inventory identities verify consistency of the engine's derived
 * balances, not an independent warehouse or bank confirmation. A non-zero
 * exit code means at least one check failed or could not be executed.
 */
import 'dotenv/config';
import { db } from '@/lib/db';
import { Decimal } from '@/lib/money';
import { getInventoryPosition } from '@/services/inventory-engine';
import { getValuationPayload } from '@/services/valuation-engine';
import { paymentState, receiptsInPoCurrency } from '@/services/commercial-controls';

type Result = { check: string; state: 'PASS' | 'FAIL' | 'ERROR'; detail: string };
const results: Result[] = [];
const record = (check: string, state: Result['state'], detail: string) => results.push({ check, state, detail });

async function main(): Promise<void> {
  const text = process.argv[2] ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error('Expected a reporting date YYYY-MM-DD.');
  const asOf = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(asOf.getTime()) || asOf.toISOString().slice(0, 10) !== text) throw new Error('Invalid reporting date.');
  const start = new Date(Date.UTC(asOf.getUTCFullYear(), 0, 1));
  const end = new Date(asOf.getTime() + 86_400_000);
  console.log(`Read-only reconciliation diagnostic · ${text} · period ${start.toISOString().slice(0, 10)} through ${text}`);
  try {
    const position = await getInventoryPosition(start, end);
    let failures = 0;
    for (const p of position.products) {
      const raw = p.rawOpeningKg.plus(p.rawPurchasedKg).minus(p.rawUsedKg).plus(p.rawAdjustmentKg).minus(p.rawClosingKg);
      const clean = p.cleanOpeningKg.plus(p.cleanGeneratedKg).plus(p.cleanTransferNetKg).minus(p.cleanDispatchedKg).plus(p.cleanAdjustmentKg).minus(p.cleanClosingKg);
      const waste = p.wasteOpeningKg.plus(p.wasteGeneratedKg).minus(p.wasteSoldKg).plus(p.wasteAdjustmentKg).minus(p.wasteClosingKg);
      for (const [stage, variance] of [['RAW', raw], ['CLEAN', clean], ['WASTE', waste]] as const) {
        if (!variance.isZero()) { failures++; console.error(`  ${p.legacyCode} ${stage} residual ${variance.toFixed(3)} KG`); }
      }
    }
    record('Inventory roll-forward identities', failures ? 'FAIL' : 'PASS', `${position.products.length} products × 3 stages; ${failures} discrepancies (engine consistency only)`);
    const critical = position.exceptions.filter(e => e.code === 'NEGATIVE_STOCK');
    record('Negative stock exceptions', critical.length ? 'FAIL' : 'PASS', `${critical.length} exceptions`);
    for (const e of critical) console.error(`  ${e.code}: ${e.message}`);
  } catch (e) { record('Inventory roll-forward identities', 'ERROR', String(e)); }

  try {
    const valuation = await getValuationPayload(start, end, asOf);
    const residual = valuation.balanceSheet.totalAssetsNgn.minus(valuation.balanceSheet.totalPayablesNgn).minus(valuation.valuation.enterpriseValueNgn);
    record('Assets − payables − EV', residual.isZero() ? 'PASS' : 'FAIL', `NGN ${residual.toFixed(2)} residual`);
  } catch (e) { record('Assets − payables − EV', 'ERROR', String(e)); }

  try {
    const orders = await db.purchaseOrder.findMany({ select: { poNumber: true, status: true, currency: true, totalAmount: true, paymentStatus: true, customerPayments: { select: { amount: true, currency: true, fxRateAtReceipt: true } } } });
    let errors = 0;
    for (const po of orders) {
      const paid = receiptsInPoCurrency(po.customerPayments.map(p => ({ amount: p.amount.toString(), currency: p.currency, fxRateAtReceipt: p.fxRateAtReceipt.toString() })), po.currency);
      const total = new Decimal(po.totalAmount.toString());
      const expected = paymentState(paid, total);
      if (!paid.isZero() && (po.status === 'PENDING' || po.status === 'CANCELLED') || expected !== po.paymentStatus || paid.gt(total)) {
        errors++; console.error(`  PO ${po.poNumber}: status=${po.status}, payment=${po.paymentStatus}, expected=${expected}, paid=${paid.toFixed(2)}, total=${total.toFixed(2)} ${po.currency}`);
      }
    }
    record('PO payment states', errors ? 'FAIL' : 'PASS', `${orders.length} orders checked; ${errors} mismatches or overpayments`);
  } catch (e) { record('PO payment states', 'ERROR', String(e)); }

  try {
    const payables = await db.corporatePayable.findMany({ select: { payableRef: true, status: true, dueDate: true, principalNgn: true, markupNgn: true, settlements: { select: { amountNgn: true } } } });
    let errors = 0; let excluded = 0; let overdue = 0;
    for (const p of payables) {
      if (p.status === 'CANCELLED' || p.status === 'WRITTEN_OFF') { excluded++; continue; }
      const total = new Decimal(p.principalNgn.toString()).plus(p.markupNgn.toString());
      const settled = p.settlements.reduce((sum, item) => sum.plus(item.amountNgn.toString()), new Decimal(0));
      const expected = settled.gte(total) ? 'SETTLED' : settled.gt(0) ? 'PARTIALLY_SETTLED' : 'OUTSTANDING';
      if (p.dueDate && p.dueDate < asOf && settled.lt(total)) overdue++;
      if (expected !== p.status || settled.gt(total)) {
        errors++; console.error(`  Payable ${p.payableRef}: status=${p.status}, expected=${expected}, settled=${settled.toFixed(2)}, due=${total.toFixed(2)} NGN`);
      }
    }
    record('Corporate payable states', errors ? 'FAIL' : 'PASS', `${payables.length} facilities; ${errors} mismatches, ${overdue} overdue (derived), ${excluded} cancelled/written-off excluded`);
  } catch (e) { record('Corporate payable states', 'ERROR', String(e)); }

  console.table(results);
  console.log('GO-LIVE SIGN-OFF: NOT GRANTED. Diagnostics do not replace independent reconciliation, security review, or completion of Phases 4–6.');
  if (results.some(r => r.state !== 'PASS')) process.exitCode = 1;
}

main().catch(error => { console.error('Verification failed:', error); process.exitCode = 1; }).finally(async () => { await db.$disconnect(); });
```
