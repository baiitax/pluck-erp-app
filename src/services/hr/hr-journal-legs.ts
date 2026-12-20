/**
 * ============================================================================
 *  HR JOURNAL LEGS — pure, testable journal shapes for piece-rate, leave,
 *  loan and offboarding movements
 * ---------------------------------------------------------------------------
 *  The payroll accrual / payment / remittance journals are already in
 *  `hr-accounting-bridge.ts` (they need the DB-backed engine). Everything
 *  here is a pure function of numbers and GL codes so the double-entry
 *  identities can be asserted without a database, and the bridge re-exports
 *  the same shapes.
 * ============================================================================
 */

import { Decimal, roundTo, toMoneyString, type DecimalInput } from '@/lib/money';
import { HR_GL, bucketGlCode } from '@/services/hr/hr-codes';
import type { LaborCostBucket } from '@/generated/prisma/enums';

/** One side of a journal line, already signed (debit positive). */
export interface HrLeg {
  glCode: string;
  debit: Decimal;
  credit: Decimal;
  memo: string;
}

export interface HrJournalDraft {
  sourceType: string;
  sourceId: string;
  entryDate: string;
  memo: string;
  lines: HrLeg[];
}

function toRate2dp(value: DecimalInput): Decimal {
  return roundTo(value, 2);
}

function leg(glCode: string, amount: DecimalInput, side: 'DR' | 'CR', memo: string): HrLeg {
  const amt = toRate2dp(amount);
  return {
    glCode,
    debit: side === 'DR' ? amt : new Decimal(0),
    credit: side === 'CR' ? amt : new Decimal(0),
    memo,
  };
}

export function legsBalance(lines: HrLeg[]): boolean {
  const dr = lines.reduce((acc, l) => acc.plus(l.debit), new Decimal(0));
  const cr = lines.reduce((acc, l) => acc.plus(l.credit), new Decimal(0));
  return dr.minus(cr).abs().lte(new Decimal('0.01'));
}

export function legsTotals(lines: HrLeg[]): { debit: string; credit: string } {
  return {
    debit: toMoneyString(lines.reduce((acc, l) => acc.plus(l.debit), new Decimal(0))),
    credit: toMoneyString(lines.reduce((acc, l) => acc.plus(l.credit), new Decimal(0))),
  };
}

/**
 * Piece-rate work sheet: the value of the work done is charged to the labour
 * cost bucket the sheet was tagged with, and credited to wages clearing so the
 * payroll run picks it up as an accrual rather than a second expense.
 */
export function pieceRateJournalLegs(input: {
  sourceId: string;
  workDate: string;
  totalAmount: DecimalInput;
  bucket: LaborCostBucket;
  reference: string;
}): HrJournalDraft {
  const amt = toRate2dp(input.totalAmount);
  const gl = bucketGlCode(input.bucket);
  return {
    sourceType: 'PIECE_RATE_SHEET',
    sourceId: input.sourceId,
    entryDate: input.workDate,
    memo: `Piece-rate sheet ${input.reference}`,
    lines: [
      leg(gl, amt, 'DR', `Piece-rate labour — ${input.reference}`),
      leg(HR_GL.WAGES_CLEARING, amt, 'CR', `Piece-rate clearing — ${input.reference}`),
    ],
  };
}

/**
 * Staff loan disbursement: receivable up, bank down.
 */
export function loanDisbursementLegs(input: {
  sourceId: string;
  date: string;
  amount: DecimalInput;
  reference: string;
  bankGlCode?: string;
}): HrJournalDraft {
  const amt = toRate2dp(input.amount);
  const bank = input.bankGlCode ?? '1130';
  return {
    sourceType: 'STAFF_LOAN',
    sourceId: input.sourceId,
    entryDate: input.date,
    memo: `Staff loan disbursed — ${input.reference}`,
    lines: [
      leg(HR_GL.STAFF_LOANS_RECEIVABLE, amt, 'DR', `Loan receivable — ${input.reference}`),
      leg(bank, amt, 'CR', `Loan disbursement — ${input.reference}`),
    ],
  };
}

/**
 * Staff loan repayment recovered from payroll: the deduction reduces what the
 * staff member owes and offsets the wages clearing balance.
 */
export function loanRepaymentLegs(input: {
  sourceId: string;
  date: string;
  amount: DecimalInput;
  reference: string;
}): HrJournalDraft {
  const amt = toRate2dp(input.amount);
  return {
    sourceType: 'STAFF_LOAN_REPAYMENT',
    sourceId: input.sourceId,
    entryDate: input.date,
    memo: `Staff loan repayment — ${input.reference}`,
    lines: [
      leg(HR_GL.WAGES_CLEARING, amt, 'DR', `Repayment recovered — ${input.reference}`),
      leg(HR_GL.STAFF_LOANS_RECEIVABLE, amt, 'CR', `Loan receivable settled — ${input.reference}`),
    ],
  };
}

/**
 * Terminal settlement (offboarding): the final pay + accrued leave is charged
 * to the staff cost GL and the net payable is credited to wages clearing.
 */
export function terminalSettlementLegs(input: {
  sourceId: string;
  date: string;
  gross: DecimalInput;
  deductions: DecimalInput;
  reference: string;
  bucket?: LaborCostBucket;
}): HrJournalDraft {
  const gross = toRate2dp(input.gross);
  const deductions = toRate2dp(input.deductions);
  const net = gross.minus(deductions);
  const gl = bucketGlCode(input.bucket ?? 'ADMINISTRATIVE');
  return {
    sourceType: 'OFFBOARDING_SETTLEMENT',
    sourceId: input.sourceId,
    entryDate: input.date,
    memo: `Terminal settlement — ${input.reference}`,
    lines: [
      leg(gl, gross, 'DR', `Terminal settlement gross — ${input.reference}`),
      leg(HR_GL.WAGES_CLEARING, net, 'CR', `Net terminal settlement — ${input.reference}`),
      leg(HR_GL.PAYE_PAYABLE, deductions, 'CR', `Deductions withheld — ${input.reference}`),
    ],
  };
}

/**
 * Statutory remittance settlement: the payable GL is debited and the bank
 * credited for each remittance type in the batch.
 */
export function statutoryRemittanceLegs(input: {
  sourceId: string;
  date: string;
  reference: string;
  amounts: Array<{ type: 'PAYE' | 'PENSION' | 'NHF' | 'NSITF' | 'ITF'; amount: DecimalInput }>;
  bankGlCode?: string;
}): HrJournalDraft {
  const bank = input.bankGlCode ?? '1130';
  const lines: HrLeg[] = [];
  let total = new Decimal(0);
  const byGl: Record<string, Decimal> = {};
  for (const a of input.amounts) {
    const amt = toRate2dp(a.amount);
    if (amt.lte(0)) continue;
    const gl =
      a.type === 'PAYE' ? HR_GL.PAYE_PAYABLE
      : a.type === 'PENSION' ? HR_GL.PENSION_PAYABLE
      : a.type === 'NHF' ? HR_GL.NHF_PAYABLE
      : HR_GL.NSITF_ITF_PAYABLE;
    byGl[gl] = (byGl[gl] ?? new Decimal(0)).plus(amt);
    total = total.plus(amt);
  }
  for (const [gl, amt] of Object.entries(byGl)) {
    lines.push(leg(gl, amt, 'DR', `Statutory remittance — ${input.reference}`));
  }
  if (total.gt(0)) lines.push(leg(bank, total, 'CR', `Remittance paid — ${input.reference}`));
  return {
    sourceType: 'STATUTORY_REMITTANCE',
    sourceId: input.sourceId,
    entryDate: input.date,
    memo: `Statutory remittance — ${input.reference}`,
    lines,
  };
}

/** Sum of bucket amounts — the preview table on the payroll run screen. */
export function bucketBreakdown(
  rows: Array<{ bucket: LaborCostBucket; amount: DecimalInput }>,
): Array<{ bucket: LaborCostBucket; glCode: string; amount: string }> {
  const acc = new Map<LaborCostBucket, Decimal>();
  for (const r of rows) {
    acc.set(r.bucket, (acc.get(r.bucket) ?? new Decimal(0)).plus(toRate2dp(r.amount)));
  }
  return [...acc.entries()]
    .sort((a, b) => b[1].minus(a[1]).toNumber())
    .map(([bucket, amount]) => ({ bucket, glCode: bucketGlCode(bucket), amount: toMoneyString(amount) }));
}

/** Labour cost bucket labels for UI. */
export const BUCKET_LABEL: Record<LaborCostBucket, string> = {
  DIRECT_FACTORY: 'Direct factory',
  EXPORT_LOGISTICS: 'Export logistics',
  POULTRY_OPERATIONS: 'Poultry operations',
  BIOLOGICAL_ASSET: 'Biological asset',
  ADMINISTRATIVE: 'Administrative',
  SELLING_DISTRIBUTION: 'Selling & distribution',
};
