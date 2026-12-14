# Phase 4 — partial implementation source

These are the full contents of the files modified in this increment. Phase 4 is not complete or production-ready.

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
  qtyKg: decString({ min: 0.001 }),
  bagsCount: z.coerce.number().int().min(1).optional(),
  bagSizeKg: decString({ min: 0.001 }).optional().or(z.literal('')),
  unitPrice: decString({ min: 0.0001 }),
  currency: z.enum(['NGN', 'USD']),
  freightAmount: decString({ min: 0 }).default('0'),
  incoterms: z.enum(['FOB', 'CIF', 'CFR', 'EXW']),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
});
export const customerPaymentSchema = z.object({
  purchaseOrderId: uuid,
  bankAccountId: uuid,
  amount: decString({ min: 0.01 }),
  currency: z.enum(['NGN', 'USD']),
  fxRateAtReceipt: decString({ min: 1 }),
  receiptDate: dateStr,
  bankReference: z.string().trim().max(120).optional().or(z.literal('')),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});
export const dispatchSchema = z.object({
  productId: uuid,
  customerId: uuid,
  purchaseOrderId: uuid.optional().or(z.literal('')),
  containerNo: z.string().trim().max(30).optional().or(z.literal('')),
  batchNo: z.string().trim().min(1).max(40),
  waybillNo: z.string().trim().min(1).max(60),
  bagsCount: z.coerce.number().int().min(1),
  qtyKg: decString({ min: 0.001 }),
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
  wasteGrade: z.enum(['RED_GUM', 'DANGER', 'STONE_GUM', 'TSAKI', 'DUST', 'GRADE_3', 'POWDER', 'GRADE_2_SPECIAL', 'UNSEEN_LOSS']),
  qtyKg: decString({ min: 0.001 }),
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

## `src/actions/factory.ts`

```tsx
'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { requireActionSession } from '@/lib/session';
import { money, toDecimal, toKgString, toMoneyString } from '@/lib/money';
import { cleaningLogSchema, powderMillingSchema, reconciliationSchema, stockCountSchema, transferSchema, expenseCategorySchema } from '@/schemas';

export interface ActionState { error?: string; ok?: boolean; message?: string }

async function refOf(prefix: string, count: number): Promise<string> {
  return `${prefix}-${new Date().getUTCFullYear()}-${String(count + 1).padStart(4, '0')}`;
}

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
  const logRef = await refOf('CLN', await db.dailyCleaningLog.count());
  await db.$transaction(async (tx) => {
    const log = await tx.dailyCleaningLog.create({
      data: {
        logRef, productId: d.productId, productionDate: new Date(d.productionDate),
        rawUsedKg: toKgString(d.rawUsedKg), cleanOutputKg: toKgString(d.cleanOutputKg),
        redGumKg: toKgString(d.redGumKg), dangerKg: toKgString(d.dangerKg), stoneGumKg: toKgString(d.stoneGumKg),
        tsakiKg: toKgString(d.tsakiKg), dustKg: toKgString(d.dustKg), grade3Kg: toKgString(d.grade3Kg),
        powderKg: toKgString(d.powderKg), grade2SpecialKg: toKgString(d.grade2SpecialKg), unseenLossKg: toKgString(unseenLoss),
        status: 'SUBMITTED', notes: d.notes || null, recordedById: session.userId,
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'DAILY_CLEANING_LOG', entityId: log.id, action: 'CREATE', after: { logRef, rawUsedKg: toKgString(d.rawUsedKg), cleanOutputKg: toKgString(d.cleanOutputKg) } });
  });
  revalidatePath('/inventory/daily-cleaning');
  revalidatePath('/inventory/daily-cleaning/approve');
  revalidatePath('/');
  revalidatePath('/dashboard/stock');
  return { ok: true, message: `Cleaning log ${logRef} submitted for approval.` };
}

export async function approveCleaningLogAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('cleaning.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'APPROVED');
  if (!id) return;

  await db.$transaction(async (tx) => {
    const before = await tx.dailyCleaningLog.findUniqueOrThrow({ where: { id } });
    if (before.status === 'APPROVED' || before.status === 'CANCELLED') return;
    await tx.dailyCleaningLog.update({
      where: { id },
      data: { status: decision === 'APPROVED' ? 'APPROVED' : 'CANCELLED', ...(decision === 'APPROVED' ? { approvedById: session.userId, approvedAt: new Date() } : {}) },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'DAILY_CLEANING_LOG', entityId: id, action: decision === 'APPROVED' ? 'APPROVE' : 'CANCEL', before: { status: before.status }, after: { status: decision } });
  });
  revalidatePath('/inventory/daily-cleaning');
  revalidatePath('/inventory/daily-cleaning/approve');
  revalidatePath('/');
  revalidatePath('/dashboard/stock');
}

export async function createTransferAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('transfers.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = transferSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const transferRef = await refOf('TRF', await db.cleanProductTransfer.count());
  await db.$transaction(async (tx) => {
    const t = await tx.cleanProductTransfer.create({
      data: { transferRef, fromProductId: d.fromProductId, toProductId: d.toProductId, qtyKg: toKgString(d.qtyKg), transferDate: new Date(d.transferDate), reason: d.reason || null, createdById: session.userId },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'CLEAN_PRODUCT_TRANSFER', entityId: t.id, action: 'CREATE', after: { transferRef, qtyKg: toKgString(d.qtyKg) } });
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
  const millingRef = await refOf('PWD', await db.powderMillingLog.count());
  await db.$transaction(async (tx) => {
    const m = await tx.powderMillingLog.create({
      data: { millingRef, fromProductId: d.fromProductId, toProductId: d.toProductId, millingDate: new Date(d.millingDate), inputKg: toKgString(input), outputKg: toKgString(output), lossKg: toKgString(input.minus(output)), notes: d.notes || null, recordedById: session.userId },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'POWDER_MILLING_LOG', entityId: m.id, action: 'CREATE', after: { millingRef } });
  });
  revalidatePath('/inventory/transfers');
  return { ok: true, message: `Powder milling ${millingRef} posted.` };
}

export async function createStockCountAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('reconciliation.capture'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = stockCountSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  const system = toDecimal(d.systemQtyKg); const counted = toDecimal(d.countedQtyKg);
  const countRef = await refOf('SC', await db.stockCount.count());
  await db.$transaction(async (tx) => {
    const c = await tx.stockCount.create({
      data: {
        countRef, productId: d.productId, stage: d.stage, countDate: new Date(d.countDate),
        warehouseSection: d.warehouseSection, counterName: d.counterName, fiscalYear: new Date(d.countDate).getUTCFullYear(),
        systemQtyKg: toKgString(system), countedQtyKg: toKgString(counted), varianceKg: toKgString(counted.minus(system)),
        status: 'SUBMITTED', notes: d.notes || null, countedById: session.userId,
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_COUNT', entityId: c.id, action: 'CREATE', after: { countRef } });
  });
  revalidatePath('/inventory/stock-counts');
  return { ok: true, message: `Stock count ${countRef} submitted.` };
}

export async function verifyStockCountAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('reconciliation.read');
  if (!['DIRECTOR', 'CFO', 'HOD'].includes(session.role)) throw new Error('FORBIDDEN: stock count verification');
  const id = String(formData.get('id') ?? '');
  if (!id) return;
  await db.$transaction(async (tx) => {
    const c = await tx.stockCount.findUniqueOrThrow({ where: { id } });
    if (c.status === 'SUBMITTED' || c.status === 'COUNTED') {
      await tx.stockCount.update({ where: { id }, data: { status: 'VERIFIED', verifiedById: session.userId, verifiedAt: new Date() } });
      await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_COUNT', entityId: id, action: 'VERIFY', before: { status: c.status }, after: { status: 'VERIFIED' } });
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

  const reconciliationRef = await refOf('REC', await db.stockReconciliation.count());
  await db.$transaction(async (tx) => {
    const r = await tx.stockReconciliation.create({
      data: {
        reconciliationRef, stockCountId: count.id, productId: count.productId, stage: count.stage,
        adjustmentQtyKg: toKgString(count.varianceKg.toString()),
        adjustmentValueNgn: parsed.data.adjustmentValueNgn ? toMoneyString(parsed.data.adjustmentValueNgn) : null,
        reason: parsed.data.reason, status: 'PENDING', createdById: session.userId,
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_RECONCILIATION', entityId: r.id, action: 'CREATE', after: { reconciliationRef, adjustmentQtyKg: toKgString(count.varianceKg.toString()) } });
  });
  revalidatePath('/inventory/reconciliation');
  return { ok: true, message: `Reconciliation ${reconciliationRef} created (PENDING).` };
}

export async function postReconciliationAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('reconciliation.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'POSTED');
  if (!id) return;
  await db.$transaction(async (tx) => {
    const r = await tx.stockReconciliation.findUniqueOrThrow({ where: { id } });
    if (r.status !== 'PENDING') return;
    await tx.stockReconciliation.update({
      where: { id },
      data: { status: decision === 'POSTED' ? 'POSTED' : 'REJECTED', approvedById: session.userId, approvedAt: new Date(), ...(decision === 'POSTED' ? { postedAt: new Date() } : {}) },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_RECONCILIATION', entityId: id, action: decision === 'POSTED' ? 'POST' : 'REJECT', before: { status: 'PENDING' }, after: { status: decision } });
  });
  revalidatePath('/inventory/reconciliation');
}

export async function createExpenseCategoryAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('master.write'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = expenseCategorySchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const exists = await db.expenseCategory.findUnique({ where: { name: parsed.data.name } });
  if (exists) return { error: 'A category with that name already exists.' };
  const c = await db.expenseCategory.create({ data: { name: parsed.data.name, costBucket: parsed.data.costBucket, description: parsed.data.description || null } });
  await writeAudit(db, { actorId: session.userId, actorRole: session.role, entityType: 'EXPENSE_CATEGORY', entityId: c.id, action: 'CREATE', after: { name: c.name, costBucket: c.costBucket } });
  revalidatePath('/finance/expenses');
  return { ok: true, message: `Category "${c.name}" mapped to ${c.costBucket}.` };
}
```

## `src/actions/procurement.ts`

```tsx
'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { requireActionSession } from '@/lib/session';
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
  revalidatePath('/dashboard/stock');
  return { ok: true, message: `Stock purchase ${stockRef} recorded (PENDING approval).` };
}

export async function approveStockPurchaseAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('stock.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'APPROVED');
  if (!id) return;

  await db.$transaction(async (tx) => {
    const before = await tx.stockPurchase.findUniqueOrThrow({ where: { id } });
    if (before.status !== 'PENDING') return;
    await tx.stockPurchase.update({
      where: { id },
      data: {
        status: decision === 'APPROVED' ? 'APPROVED' : 'CANCELLED',
        ...(decision === 'APPROVED' ? { approvedById: session.userId, approvedAt: new Date() } : {}),
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'STOCK_PURCHASE', entityId: id, action: decision === 'APPROVED' ? 'APPROVE' : 'CANCEL', before: { status: before.status }, after: { status: decision } });
  });

  revalidatePath('/procurement/stock-purchases');
  revalidatePath('/procurement/stock-purchases/approve');
  revalidatePath('/');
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
  revalidatePath('/dashboard/stock');
  return { ok: true, message: `Supplier ${d.name} added.` };
}
```

## `src/components/forms/CleaningLogForm.tsx`

```tsx
'use client';

import { useState } from 'react';
import Decimal from 'decimal.js';
import { BsCheckCircle, BsExclamationTriangle, BsPlusCircle } from 'react-icons/bs';

import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';

const WASTE_FIELDS = [
  { name: 'redGumKg', label: 'Red Gum' },
  { name: 'dangerKg', label: 'Danger' },
  { name: 'stoneGumKg', label: 'Stone Gum' },
  { name: 'tsakiKg', label: 'Tsaki' },
  { name: 'dustKg', label: 'Dust' },
  { name: 'grade3Kg', label: 'Grade 3' },
  { name: 'powderKg', label: 'Powder' },
  { name: 'grade2SpecialKg', label: 'Grade 2 Special' },
] as const;

/**
 * Daily cleaning capture with live client-side mass balance:
 *   clean + Σ by-products  <=  raw used   (hard block)
 *   visible gap = raw − (clean + waste)   (advisory: unseen loss / moisture)
 */
export default function CleaningLogForm({
  action,
  products,
}: {
  action: (prev: { error?: string; ok?: boolean; message?: string }, fd: FormData) => Promise<{ error?: string; ok?: boolean; message?: string }>;
  products: Array<{ id: string; legacyCode: string; name: string }>;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [state, setState] = useState<{ error?: string; ok?: boolean; message?: string }>({});
  const [values, setValues] = useState<Record<string, string>>({ rawUsedKg: '', cleanOutputKg: '' });
  const [pending, setPending] = useState(false);

  const decimal = (v: string | undefined) => /^\d+(?:\.\d+)?$/.test(v ?? '') ? new Decimal(v!) : new Decimal(0);
  const raw = decimal(values.rawUsedKg);
  const clean = decimal(values.cleanOutputKg);
  const waste = WASTE_FIELDS.reduce((sum, field) => sum.plus(decimal(values[field.name])), new Decimal(0));
  const gap = raw.minus(clean).minus(waste);
  const yieldPct = raw.gt(0) ? clean.div(raw).times(100) : new Decimal(0);
  const overAllocated = gap.lt(0);
  const hasGap = gap.gt(0);
  const validInputs = Object.values(values).every(v => v === '' || /^\d{1,12}(?:\.\d{1,3})?$/.test(v));
  const canSubmit = raw.gt(0) && !overAllocated && validInputs;

  const set = (k: string, v: string) => setValues((prev) => ({ ...prev, [k]: v }));

  async function onSubmit(fd: FormData) {
    if (!canSubmit) return;
    setPending(true);
    const res = await action({}, fd);
    setPending(false);
    setState(res);
    if (res.ok) setValues({ rawUsedKg: '', cleanOutputKg: '' });
  }

  return (
    <form action={onSubmit} className="space-y-4">
      {state.error && <p className="rounded-lg bg-cfo-red-soft px-3 py-2 text-[12px] font-semibold text-cfo-red">{state.error}</p>}
      {state.ok && state.message && <p className="flex items-center gap-1.5 rounded-lg bg-cfo-green-soft px-3 py-2 text-[12px] font-semibold text-cfo-green"><BsCheckCircle size={13} aria-hidden /> {state.message}</p>}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label="Product">
          <Select name="productId" required defaultValue="">
            <option value="" disabled>Select product…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}
          </Select>
        </Field>
        <Field label="Production date"><TextInput name="productionDate" type="date" defaultValue={today} required /></Field>
        <Field label="Raw used (kg)" hint="Fed into the cleaning line">
          <TextInput name="rawUsedKg" type="number" step="0.001" min="0.001" required value={values.rawUsedKg ?? ''} onChange={(e) => set('rawUsedKg', e.target.value)} />
        </Field>
        <Field label="Clean output (kg)" hint="Grade-I / II / II-Special finished">
          <TextInput name="cleanOutputKg" type="number" step="0.001" min="0" required value={values.cleanOutputKg ?? ''} onChange={(e) => set('cleanOutputKg', e.target.value)} />
        </Field>
      </div>

      {/* Live mass-balance validator */}
      <div className={`rounded-xl border px-4 py-3 ${raw.lte(0) ? 'border-cfo-line bg-cfo-surface-2' : overAllocated ? 'border-cfo-red/40 bg-cfo-red-soft' : hasGap ? 'border-cfo-orange/40 bg-cfo-orange-soft' : 'border-cfo-green/30 bg-cfo-green-soft'}`}>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-[12px]">
          <span>Raw <b className="tabular">{raw.toFixed(3)} kg</b></span>
          <span>Clean <b className="tabular">{clean.toFixed(3)} kg</b> <span className="text-cfo-muted">({yieldPct.toFixed(2)}% yield)</span></span>
          <span>By-products <b className="tabular">{waste.toFixed(3)} kg</b></span>
          <span>
            {overAllocated
              ? <><BsExclamationTriangle size={12} className="inline text-cfo-red" aria-hidden /> <b className="text-cfo-red">Over-allocated by {gap.abs().toFixed(3)} kg — clean + waste exceeds raw input.</b></>
              : hasGap
                ? <><BsExclamationTriangle size={12} className="inline text-cfo-orange" aria-hidden /> <b className="text-cfo-orange">{gap.toFixed(3)} kg unaccounted</b> <span className="text-cfo-muted">(automatically recorded as unseen loss)</span></>
                : <><BsCheckCircle size={12} className="inline text-cfo-green" aria-hidden /> <b className="text-cfo-green">Mass balance closes.</b></>}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {WASTE_FIELDS.map((f) => (
          <Field key={f.name} label={f.label}>
            <TextInput name={f.name} type="number" step="0.001" min="0" placeholder="0" value={values[f.name] ?? ''} onChange={(e) => set(f.name, e.target.value)} />
          </Field>
        ))}
      </div>

      <Field label="Notes"><TextArea name="notes" placeholder="Moisture, abnormal losses, supervisor remarks" /></Field>

      <SubmitButton disabled={!canSubmit || pending}><BsPlusCircle size={13} aria-hidden /> Submit Cleaning Log</SubmitButton>
      {!canSubmit && raw.gt(0) && <p className="text-[11px] text-cfo-red">Fix the mass balance before submitting: clean output may not exceed raw input.</p>}
    </form>
  );
}
```

## `src/app/(dashboard)/inventory/daily-cleaning/page.tsx`

```tsx
import type { Metadata } from 'next';
import Link from 'next/link';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import CleaningLogForm from '@/components/forms/CleaningLogForm';
import { createCleaningLogAction } from '@/actions/factory';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat, pct, toDecimal } from '@/lib/money';

export const metadata: Metadata = { title: 'Daily Cleaning' };

async function getPageData() {
  const [logs, products] = await Promise.all([
    db.dailyCleaningLog.findMany({
      orderBy: [{ productionDate: 'desc' }, { createdAt: 'desc' }],
      take: 120,
      select: {
        id: true, logRef: true, productionDate: true, rawUsedKg: true, cleanOutputKg: true,
        redGumKg: true, dangerKg: true, stoneGumKg: true, tsakiKg: true, dustKg: true, grade3Kg: true, powderKg: true, grade2SpecialKg: true, unseenLossKg: true,
        status: true, isReconciliationAdjustment: true,
        product: { select: { legacyCode: true, name: true } },
        recordedBy: { select: { fullName: true } },
      },
    }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
  ]);
  return { logs, products };
}

export default async function DailyCleaningPage() {
  const session = await requirePermissionOrRedirect('cleaning.read');
  const canCapture = sessionCan(session, 'cleaning.capture');
  const res = await runQuery(getPageData, 'DailyCleaning');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Daily Cleaning & Milling Log"
        description="Each cleaning run records raw input, clean output and all nine by-product streams. The mass balance closes live in the browser before submission; approval posts the movement to stock."
        actions={<Link href="/inventory/daily-cleaning/approve" className="inline-flex h-9 items-center rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink">Approval Queue →</Link>}
      />
      {!res.ok ? (
        <DataUnavailable message="Cleaning log could not be loaded." detail={res.error} />
      ) : (
        <>
          {canCapture && (
            <Section title="New Cleaning Log" description="Mass balance: clean output + all by-products may never exceed raw input.">
              <CleaningLogForm action={createCleaningLogAction} products={res.data.products} />
            </Section>
          )}

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (l) => <span className="font-mono text-[11px] font-semibold">{l.logRef}</span> },
              { key: 'date', header: 'Date', render: (l) => l.productionDate.toLocaleDateString('en-GB') },
              { key: 'product', header: 'Product', render: (l) => `${l.product.legacyCode} · ${l.product.name}` },
              { key: 'raw', header: 'Raw', num: true, render: (l) => kgFormat(l.rawUsedKg) },
              { key: 'clean', header: 'Clean', num: true, render: (l) => kgFormat(l.cleanOutputKg) },
              { key: 'yield', header: 'Yield', num: true, render: (l) => pct(l.cleanOutputKg, l.rawUsedKg, 2) },
              { key: 'waste', header: 'By-products', num: true, render: (l) => kgFormat(
                toDecimal(l.redGumKg.toString()).plus(l.dangerKg.toString()).plus(l.stoneGumKg.toString()).plus(l.tsakiKg.toString()).plus(l.dustKg.toString()).plus(l.grade3Kg.toString()).plus(l.powderKg.toString()).plus(l.grade2SpecialKg.toString()),
              ) },
              { key: 'unseen', header: 'Unseen', num: true, render: (l) => kgFormat(l.unseenLossKg) },
              { key: 'status', header: 'Status', render: (l) => <><Pill status={l.status} />{l.isReconciliationAdjustment && <span className="ml-1 cfo-pill cfo-pill-blue">Recon</span>}</> },
            ]}
            rows={res.data.logs}
            rowKey={(l) => l.id}
            empty="No cleaning logs yet."
          />
        </>
      )}
    </div>
  );
}
```

## `src/app/(dashboard)/inventory/stock-counts/page.tsx`

```tsx
import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createStockCountAction, verifyStockCountAction } from '@/actions/factory';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Stock Counts' };

const SECTIONS = ['KANO_MAIN', 'KANO_MILLING', 'LAGOS_PORT', 'TRANSIT', 'OTHER'] as const;

export default async function StockCountsPage() {
  const session = await requirePermissionOrRedirect('reconciliation.read');
  const canCapture = sessionCan(session, 'reconciliation.capture');
  const canVerify = ['DIRECTOR', 'CFO', 'HOD'].includes(session.role);
  const isBlind = session.role === 'OPERATIONS_STAFF';

  const res = await runQuery(async () => {
    const [counts, products] = await Promise.all([
      db.stockCount.findMany({
        orderBy: [{ countDate: 'desc' }, { createdAt: 'desc' }],
        take: 150,
        select: {
          id: true, countRef: true, stage: true, countDate: true, warehouseSection: true, counterName: true,
          systemQtyKg: true, countedQtyKg: true, varianceKg: true, status: true,
          product: { select: { legacyCode: true, name: true } },
          countedBy: { select: { fullName: true } },
          reconciliation: { select: { id: true, status: true } },
        },
      }),
      db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
    ]);
    return { counts, products };
  }, 'StockCounts');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Physical Stock Counts"
        description="A count only feeds reconciliation once VERIFIED; variance is physical count minus system balance. The current capture workflow is not yet a blind count."
      />
      {!res.ok ? (
        <DataUnavailable message="Stock counts could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (c) => <span className="font-mono text-[11px] font-semibold">{c.countRef}</span> },
              { key: 'date', header: 'Count date', render: (c) => c.countDate.toLocaleDateString('en-GB') },
              { key: 'product', header: 'Product', render: (c) => `${c.product.legacyCode} · ${c.product.name}` },
              { key: 'stage', header: 'Stage', render: (c) => <span className="cfo-pill cfo-pill-slate">{c.stage}</span> },
              { key: 'section', header: 'Warehouse', render: (c) => c.warehouseSection.replaceAll('_', ' ') },
              { key: 'system', header: 'System kg', num: true, render: (c) => isBlind || !['SUBMITTED', 'VERIFIED', 'APPROVED'].includes(c.status) ? '—' : kgFormat(c.systemQtyKg) },
              { key: 'counted', header: 'Counted kg', num: true, render: (c) => kgFormat(c.countedQtyKg) },
              { key: 'var', header: 'Variance kg', num: true, render: (c) => isBlind || !['SUBMITTED', 'VERIFIED', 'APPROVED'].includes(c.status) ? '—' : <span className={c.varianceKg.lt(0) ? 'cfo-variance-neg font-semibold' : c.varianceKg.gt(0) ? 'cfo-variance-pos font-semibold' : ''}>{kgFormat(c.varianceKg)}</span> },
              { key: 'status', header: 'Status', render: (c) => <Pill status={c.status} /> },
              { key: 'rec', header: 'Reconciliation', render: (c) => c.reconciliation ? <Pill status={c.reconciliation.status} /> : '—' },
              { key: 'action', header: '', render: (c) => c.status === 'SUBMITTED' && canVerify ? <form action={verifyStockCountAction}><input type="hidden" name="id" value={c.id} /><button type="submit" className="cfo-pill cfo-pill-blue">Verify</button></form> : null },
            ]}
            rows={res.data.counts}
            rowKey={(c) => c.id}
            empty="No stock counts recorded."
          />

          {canCapture && (
            <Section title="Record Physical Count" description="Enter the system quantity as shown on the bin card, the physically counted quantity and the counter.">
              <FormShell action={createStockCountAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Product">
                  <Select name="productId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Stage">
                  <Select name="stage" defaultValue="RAW"><option value="RAW">Raw</option><option value="CLEAN">Clean</option><option value="WASTE">Waste</option></Select>
                </Field>
                <Field label="Count date"><TextInput name="countDate" type="date" defaultValue={today} required /></Field>
                <Field label="Warehouse section">
                  <Select name="warehouseSection" defaultValue="KANO_MAIN">{SECTIONS.map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Counter name"><TextInput name="counterName" required placeholder="Staff who physically counted" /></Field>
                <Field label="System qty (kg)"><TextInput name="systemQtyKg" type="number" step="0.001" min="0" required /></Field>
                <Field label="Counted qty (kg)"><TextInput name="countedQtyKg" type="number" step="0.001" min="0" required /></Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Count</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
```

## `src/app/(dashboard)/inventory/reconciliation/page.tsx`

```tsx
import type { Metadata } from 'next';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createReconciliationAction, postReconciliationAction } from '@/actions/factory';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat, moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Stock Reconciliation' };

export default async function ReconciliationPage() {
  const session = await requireFinanceOrRedirect();
  const canCapture = sessionCan(session, 'reconciliation.capture');
  const canApprove = sessionCan(session, 'reconciliation.approve');

  const res = await runQuery(async () => {
    const [recs, verifiedCounts] = await Promise.all([
      db.stockReconciliation.findMany({
        orderBy: [{ createdAt: 'desc' }],
        take: 150,
        select: {
          id: true, reconciliationRef: true, stage: true, adjustmentQtyKg: true, adjustmentValueNgn: true, reason: true, status: true, isOpeningStock: true, createdAt: true,
          product: { select: { legacyCode: true, name: true } },
          stockCount: { select: { countRef: true, countDate: true } },
          createdBy: { select: { fullName: true } },
          approvedBy: { select: { fullName: true } },
        },
      }),
      db.stockCount.findMany({
        where: { status: 'VERIFIED', reconciliation: null },
        orderBy: { countDate: 'desc' },
        select: { id: true, countRef: true, countDate: true, stage: true, varianceKg: true, product: { select: { legacyCode: true, name: true } } },
      }),
    ]);
    return { recs, verifiedCounts: verifiedCounts.filter((c) => c.varianceKg.abs().gt(0)) };
  }, 'Reconciliation');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Stock Reconciliation"
        description="Verified physical counts with a non-zero variance are reconciled here. Posted reconciliation records are the source of signed inventory adjustments."
      />
      {!res.ok ? (
        <DataUnavailable message="Reconciliation ledger could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (r) => <span className="font-mono text-[11px] font-semibold">{r.reconciliationRef}</span> },
              { key: 'count', header: 'Stock count', render: (r) => r.stockCount ? <>{r.stockCount.countRef}<span className="block text-[10.5px] text-cfo-muted">{r.stockCount.countDate.toLocaleDateString('en-GB')}</span></> : <span className="cfo-pill cfo-pill-blue">{r.isOpeningStock ? 'Opening stock' : 'No count'}</span> },
              { key: 'product', header: 'Product', render: (r) => `${r.product.legacyCode} · ${r.product.name}` },
              { key: 'stage', header: 'Stage', render: (r) => <span className="cfo-pill cfo-pill-slate">{r.stage}</span> },
              { key: 'adj', header: 'Adjustment kg', num: true, render: (r) => <span className={r.adjustmentQtyKg.lt(0) ? 'cfo-variance-neg font-semibold' : 'cfo-variance-pos font-semibold'}>{kgFormat(r.adjustmentQtyKg)}</span> },
              { key: 'val', header: 'Value', num: true, render: (r) => r.adjustmentValueNgn ? moneyNGN(r.adjustmentValueNgn) : '—' },
              { key: 'reason', header: 'Reason', render: (r) => <span className="block max-w-[220px] truncate text-[11px] text-cfo-muted">{r.reason}</span> },
              { key: 'status', header: 'Status', render: (r) => <Pill status={r.status} /> },
              { key: 'action', header: '', render: (r) => r.status === 'PENDING' && canApprove ? <DecisionForm action={postReconciliationAction} id={r.id} approveValue="POSTED" approveLabel="Post" rejectValue="REJECTED" rejectLabel="Reject" /> : null },
            ]}
            rows={res.data.recs}
            rowKey={(r) => r.id}
            empty="No reconciliations recorded."
          />

          {canCapture && (
            <Section title="Create Reconciliation from Verified Count" description="Only VERIFIED counts with a non-zero variance appear in the selector.">
              {res.data.verifiedCounts.length === 0 ? (
                <p className="text-[12px] text-cfo-muted">No verified counts with a variance are awaiting reconciliation.</p>
              ) : (
                <FormShell action={createReconciliationAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <Field label="Verified stock count">
                    <Select name="stockCountId" required defaultValue="">
                      <option value="" disabled>Select count…</option>
                      {res.data.verifiedCounts.map((c) => (
                        <option key={c.id} value={c.id}>{c.countRef} · {c.product.legacyCode} · {c.stage} · variance {kgFormat(c.varianceKg)}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Adjustment value (NGN)" hint="Optional carrying value of the adjustment">
                    <TextInput name="adjustmentValueNgn" type="number" step="0.01" min="0" />
                  </Field>
                  <Field label="Reason" hint="Minimum 4 characters — auditable explanation">
                    <TextArea name="reason" required placeholder="e.g. Moisture loss confirmed by re-weighing" />
                  </Field>
                  <div className="flex items-end"><SubmitButton>Create Reconciliation</SubmitButton></div>
                </FormShell>
              )}
            </Section>
          )}
        </>
      )}
    </div>
  );
}
```

## `tests/phase4-mass-balance.test.ts`

```tsx
import { describe, expect, it } from 'vitest';
import { cleaningLogSchema } from '../src/schemas';

const base = {
  productId: 'af6c55a5-cbb2-4c74-9835-2b8a533742c4', productionDate: '2026-12-14',
  rawUsedKg: '100.000', cleanOutputKg: '80.000', redGumKg: '10.000',
  dangerKg: '10.000', stoneGumKg: '0', tsakiKg: '0', dustKg: '0',
  grade3Kg: '0', powderKg: '0', grade2SpecialKg: '0',
};
describe('physical mass balance', () => {
  it('accepts equality and loss', () => {
    expect(cleaningLogSchema.safeParse(base).success).toBe(true);
    expect(cleaningLogSchema.safeParse({ ...base, dangerKg: '9.999' }).success).toBe(true);
  });
  it('rejects a one-gram excess and identifies it', () => {
    const result = cleaningLogSchema.safeParse({ ...base, dangerKg: '10.001' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.some(i => i.message.includes('MASS_BALANCE_EXCEEDED'))).toBe(true);
  });
  it('rejects negative, over-precision and malformed values without throwing', () => {
    for (const v of ['-1', '1.0001', 'abc', '1000000000000'])
      expect(cleaningLogSchema.safeParse({ ...base, dustKg: v }).success).toBe(false);
  });
  it('does not trust a client supplied unseen loss', () => {
    const result = cleaningLogSchema.parse({ ...base, unseenLossKg: '999' });
    expect('unseenLossKg' in result).toBe(false);
  });
});
```
