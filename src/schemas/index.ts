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
  // The system quantity is read off the ledger by the action, not typed by the
  // counter. Kept optional so older callers and tests still parse; whatever is
  // posted here is ignored (see actions/stock-count-system.ts).
  systemQtyKg: decString({ min: 0 }).optional().or(z.literal('')),
  countedQtyKg: decString({ min: 0 }),
  wasteGrade: z.enum(['RED_GUM', 'DANGER', 'STONE_GUM', 'TSAKI', 'DUST', 'GRADE_3', 'POWDER', 'GRADE_2_SPECIAL']).optional().or(z.literal('')),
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
  costBucket: z.enum(['DIRECT_FACTORY', 'EXPORT_LOGISTICS', 'ADMIN_OVERHEAD', 'DIRECTOR_DRAW', 'OTHER_REVENUE_OFFSET', 'STOCK_WRITE_OFF', 'DEPRECIATION']),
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
  role: z.enum(['DIRECTOR', 'CFO', 'ACCOUNTANT', 'HOD', 'OPERATIONS_STAFF', 'FARM_MANAGER', 'HR_MANAGER']),
  password: z.string().min(8).max(128),
  // Farm Manager profile — required (validated in-action) only when role = FARM_MANAGER.
  primaryFarmSiteId: z.string().uuid().optional().or(z.literal('')),
  assignedSiteIds: z.string().optional(),
  specialization: z.string().trim().max(200).optional().or(z.literal('')),
  licenseOrVetRegNo: z.string().trim().max(80).optional().or(z.literal('')),
  dailyExpenseRequestLimitNgn: decString({ min: 0 }).optional().or(z.literal('')),
  mortalityAlertThresholdPct: decString({ min: 0 }).optional().or(z.literal('')),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type StockPurchaseInput = z.infer<typeof stockPurchaseSchema>;
export type CleaningLogInput = z.infer<typeof cleaningLogSchema>;
