'use server';

import { revalidatePath } from 'next/cache';
import { randomUUID } from 'node:crypto';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import { requireActionSession } from '@/lib/session';
import { assertDualControl, dualControlAuditFields, readJustification } from '@/lib/dual-control';
import { checkInstructionTransition, type InstructionStatusValue } from '@/lib/instruction-state';
import { allocateRef } from '@/lib/ref-sequence';
import { money, toDecimal, toMoneyString, toRateString, usdToNgn } from '@/lib/money';
import {
  fxRateSchema, bankClosingSchema, bankInstructionSchema, imprestSchema,
  investmentSchema, fixedAssetSchema, payableSchema, payableSettlementSchema,
} from '@/schemas';

export interface ActionState { error?: string; ok?: boolean; message?: string }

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
      // A rate is recorded as a proposal: approvedBy/approvedAt stay NULL until a
      // second signature confirms it (the FX registry is an input every USD
      // valuation reads, so it cannot be born approved by its own author).
      const row = await tx.fxRate.create({
        data: {
          rateNgnPerUsd: toRateString(d.rateNgnPerUsd),
          effectiveDate,
          source: d.source || null,
          createdById: session.userId,
          approvedById: null,
          approvedAt: null,
        },
      });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'FX_RATE', entityId: row.id, action: 'CREATE', after: { rateNgnPerUsd: row.rateNgnPerUsd.toString(), effectiveDate: d.effectiveDate, source: row.source } });
    });
  } catch (err) { return { error: `FX rate rejected: ${(err as Error).message.slice(0, 200)}` }; }
  revalidatePath('/treasury/fx-rates'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  revalidatePath('/dashboard/executive');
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
      await tx.$queryRaw`SELECT id FROM public.bank_accounts WHERE id = ${d.bankAccountId}::uuid FOR UPDATE`;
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
    revalidatePath('/dashboard/executive');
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
  // Allocated inside the transaction (see lib/ref-sequence.ts) — a reference
  // drawn from `count() + 1` outside it collided under concurrent entry.
  const instructionRef = await db.$transaction(async (tx) => {
    const ref = await allocateRef(tx, { prefix: 'INST', table: 'bank_instructions', column: 'instruction_ref' });
    const i = await tx.bankInstruction.create({
      data: {
        instructionRef: ref, sourceBankId: d.sourceBankId, instructionType: d.instructionType,
        beneficiaryName: d.beneficiaryName, beneficiaryAccount: d.beneficiaryAccount || null, beneficiaryBank: d.beneficiaryBank || null,
        amount: toMoneyString(d.amount), currency: d.currency, fxRate: d.fxRate ? toRateString(d.fxRate) : null,
        purpose: d.purpose || null, status: 'PENDING', createdById: session.userId,
      },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'BANK_INSTRUCTION', entityId: i.id, action: 'CREATE', after: { instructionRef: ref } });
    return ref;
  });
  revalidatePath('/treasury/bank-instructions');
  return { ok: true, message: `Instruction ${instructionRef} created (PENDING).` };
}

export async function decideBankInstructionAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('instructions.approve');
  const id = String(formData.get('id') ?? '');
  const action = String(formData.get('action') ?? 'APPROVE');
  const justification = readJustification(formData);
  if (!id) return;

  // The action verb maps to one target status; the state machine decides whether
  // that target is legal from where the instruction stands.
  const target: InstructionStatusValue | null =
    action === 'APPROVE' ? 'APPROVED'
      : action === 'REJECT' ? 'REJECTED'
        : action === 'SEND' ? 'SENT'
          : action === 'COMPLETE' ? 'COMPLETED'
            : null;
  if (!target) throw new Error(`Unknown instruction action: ${action}`);

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.bank_instructions WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.bankInstruction.findUniqueOrThrow({ where: { id } });
    const step = checkInstructionTransition(before.status, target);
    if (!step.ok) throw new Error(step.message);

    // DUAL CONTROL — approval is a second signature; the creator cannot supply both.
    const dual = target === 'APPROVED'
      ? assertDualControl({ role: session.role, actorId: session.userId, capturedById: before.createdById, justification })
      : { selfApproval: false, reason: null };

    await tx.bankInstruction.update({
      where: { id },
      data: {
        status: target,
        ...(target === 'APPROVED' ? { approvedById: session.userId } : {}),
        ...(target === 'SENT' || target === 'COMPLETED' ? { processedAt: new Date() } : {}),
      },
    });
    await recordAuditLog(tx, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'BANK_INSTRUCTION',
      entityId: id,
      action,
      before: { status: before.status },
      after: { status: target, ...dualControlAuditFields(dual) },
    });
  });
  revalidatePath('/treasury/bank-instructions');
}

export async function advanceBankInstructionAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('instructions.approve');
  const id = String(formData.get('id') ?? '');
  const next = String(formData.get('next') ?? '');
  const justification = readJustification(formData);
  if (!id || !['APPROVED', 'SENT', 'PROCESSED', 'COMPLETED', 'REJECTED', 'CANCELLED'].includes(next)) return;

  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM public.bank_instructions WHERE id = ${id}::uuid FOR UPDATE`;
    const before = await tx.bankInstruction.findUniqueOrThrow({ where: { id } });
    // No jumps: PENDING → APPROVED → SENT → PROCESSED → COMPLETED, with cancel
    // allowed until the money has landed.
    const step = checkInstructionTransition(before.status, next);
    if (!step.ok) throw new Error(step.message);

    const dual = next === 'APPROVED'
      ? assertDualControl({ role: session.role, actorId: session.userId, capturedById: before.createdById, justification })
      : { selfApproval: false, reason: null };

    await tx.bankInstruction.update({
      where: { id },
      data: {
        status: next as InstructionStatusValue,
        ...(next === 'SENT' || next === 'PROCESSED' || next === 'COMPLETED' ? { processedAt: new Date() } : {}),
        ...(next === 'APPROVED' ? { approvedById: session.userId } : {}),
      },
    });
    await recordAuditLog(tx, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'BANK_INSTRUCTION',
      entityId: id,
      action: 'STATUS',
      before: { status: before.status },
      after: { status: next, ...dualControlAuditFields(dual) },
    });
  });
  revalidatePath('/treasury/bank-instructions');
}

export async function createImprestAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('imprest.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = imprestSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const ref = await db.$transaction(async (tx) => {
    const transactionRef = await allocateRef(tx, { prefix: 'IMPR', table: 'imprest_transactions', column: 'transaction_ref' });
    const t = await tx.imprestTransaction.create({
      data: { transactionRef, entryType: d.entryType, amountNgn: toMoneyString(d.amountNgn), transactionDate: new Date(d.transactionDate), bankAccountId: d.bankAccountId || null, imprestAccountId: d.imprestAccountId, description: d.description || null, recordedById: session.userId },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'IMPREST_TRANSACTION', entityId: t.id, action: 'CREATE', after: { transactionRef, amountNgn: toMoneyString(d.amountNgn) } });
    return transactionRef;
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
  revalidatePath('/dashboard/executive');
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
      await tx.$queryRaw`SELECT id FROM public.investments WHERE id = ${id}::uuid FOR UPDATE`;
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
  revalidatePath('/dashboard/executive');
  return { ok: true, message: 'Market valuation updated.' };
}

export async function liquidateInvestmentAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('investments.write');
  const id = String(formData.get('id') ?? '');
  if (!id) throw new Error('Investment id required.');
  await db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM public.investments WHERE id = ${id}::uuid FOR UPDATE`;
    const inv = await tx.investment.findUniqueOrThrow({ where: { id } });
    if (inv.status !== 'ACTIVE') throw new Error('Investment is not active.');
    const updated = await tx.investment.update({ where: { id }, data: { status: 'LIQUIDATED', disposedAt: new Date() } });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'INVESTMENT', entityId: id, action: 'LIQUIDATE', before: { status: inv.status, currentValue: inv.currentValue.toString() }, after: { status: updated.status, disposedAt: updated.disposedAt?.toISOString() } });
  });
  revalidatePath('/treasury/investments'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  revalidatePath('/dashboard/executive');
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
  revalidatePath('/dashboard/executive');
  return { ok: true, message: `Fixed asset ${d.assetCode} registered (NBV ${toMoneyString(nbv)}).` };
}

export async function createPayableAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('payables.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = payableSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const payableRef = await db.$transaction(async (tx) => {
    const ref = await allocateRef(tx, { prefix: 'PAY', table: 'corporate_payables', column: 'payable_ref' });
    const p = await tx.corporatePayable.create({
      data: {
        payableRef: ref,
        creditorName: d.creditorName,
        description: d.description || null,
        principalNgn: toMoneyString(d.principalNgn),
        markupNgn: toMoneyString(d.markupNgn || '0'),
        dueDate: d.dueDate ? new Date(d.dueDate) : null,
        status: 'OUTSTANDING',
        createdById: session.userId,
        // Not stamped as approved by its own author: approval is a separate
        // signature recorded against the payable when a second officer signs.
        approvedById: null,
        approvedAt: null,
      },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'CORPORATE_PAYABLE', entityId: p.id, action: 'CREATE', after: { payableRef: ref, principalNgn: toMoneyString(d.principalNgn) } });
    return ref;
  });
  revalidatePath('/finance/payables'); revalidatePath('/'); revalidatePath('/dashboard/liquidity');
  revalidatePath('/dashboard/executive');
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
      await tx.$queryRaw`SELECT id FROM public.corporate_payables WHERE id = ${d.corporatePayableId}::uuid FOR UPDATE`;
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
  revalidatePath('/dashboard/executive');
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
  const expenseRef = await db.$transaction(async (tx) => {
    const ref = await allocateRef(tx, { prefix: 'EXP', table: 'expenses', column: 'expense_ref' });
    const e = await tx.expense.create({
      data: { expenseRef: ref, categoryId: d.categoryId, costBucket: category.costBucket, description: d.description, amountNgn: toMoneyString(d.amountNgn), expenseDate: new Date(d.expenseDate), vendorName: d.vendorName || null, truckNo: d.truckNo || null, status: 'PENDING', expenseById: session.userId },
    });
    await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'EXPENSE', entityId: e.id, action: 'CREATE', after: { expenseRef: ref, amountNgn: toMoneyString(d.amountNgn), costBucket: category.costBucket } });
    return ref;
  });
  revalidatePath('/finance/expenses');
  return { ok: true, message: `Expense ${expenseRef} submitted for approval.` };
}
