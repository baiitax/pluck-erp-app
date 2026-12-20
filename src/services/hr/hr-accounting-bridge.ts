/**
 * ============================================================================
 *  HR ACCOUNTING BRIDGE — payroll, piece-rate, loans and statutory journals
 *  ---------------------------------------------------------------------------
 *  The ONE place labour cost and its statutory liabilities reach the general
 *  ledger. Every journal is written through `postAccountingJournal` inside the
 *  caller's transaction, keyed on `(sourceType, sourceId)` so an approval can
 *  never post twice.
 *
 *  The four postings:
 *
 *  ── 1. PAYROLL ACCRUAL (on FINANCE_APPROVED) ──────────────────────────────
 *      Dr  <bucket GL per payslip>     gross pay (one leg per labour bucket)
 *      Dr  Pension (employer) 2340     employer pension
 *      Dr  NSITF & ITF 2360            employer levies
 *      Cr  2330 PAYE & Pension Payable total PAYE + employee pension
 *      Cr  2350 NHF Payable            employee NHF
 *      Cr  2360 NSITF & ITF Payable    employer levies (contra the expense leg)
 *      Cr  2410 Accrued Expenses       net pay owed to staff
 *
 *  ── 2. PAYROLL PAYMENT (on PAID) ──────────────────────────────────────────
 *      Dr  2410 Accrued Expenses       net pay
 *      Cr  1130  Cash & Bank — Corporate Operations   net pay
 *
 *  ── 3. PIECE-RATE PAYOUT (on APPROVED) ───────────────────────────────────
 *      Dr  5210  Salaries & Wages (or the sheet's bucket)
 *      Cr  2410  Accrued Expenses
 *  (Cash movement, when the paymaster hands the gang cash, settles 2410 → 1130
 *   through the same payment journal.)
 *
 *  ── 4. STATUTORY REMITTANCE (on APPROVED) ───────────────────────────────
 *      Dr  2330 PAYE & Pension Payable
 *      Dr  2340 Pension Payable — PFA
 *      Dr  2350 NHF Payable
 *      Dr  2360 NSITF & ITF Payable
 *      Cr  1130 Cash & Bank — Corporate Operations
 *
 *  ── 5. LOAN DISBURSEMENT (on finance approval) ───────────────────────────
 *      Dr  1340 Staff Loans & Advances Receivable
 *      Cr  1130 Cash & Bank — Corporate Operations
 *
 *  ── 6. LOAN REPAYMENT (from payroll or cash) ────────────────────────────
 *      Dr  2410 Accrued Expenses      the withholding from net pay
 *      Cr  1340 Staff Loans & Advances Receivable
 *
 *  ── 7. TERMINAL SETTLEMENT (on offboarding completion) ─────────────────
 *      Dr  5210  Salaries & Wages     terminal settlement
 *      Cr  2410  Accrued Expenses (or 1130 if paid in cash on the day)
 *
 *  The bridge NEVER writes to `expenses`. Labour cost is a payroll posting, not
 *  a general expense — so the P&L sees one charge, not two.
 * ============================================================================
 */

import 'server-only';

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { Decimal, money, toDecimal, toMoneyString } from '@/lib/money';
import { PostingError, postAccountingJournal, utcDate } from '@/services/accounting/posting-engine';
import type { AccountingLeg, BusinessDivision, PostedJournalResult } from '@/services/accounting/types';
import { HR_GL } from '@/services/hr/hr-codes';

type Db = PrismaClient | Prisma.TransactionClient;

export interface BridgeActor { userId: string; role: string }

/** The bank account a payout is made from. */
export interface BridgeBank { bankAccountId: string; glCode: string; division: BusinessDivision }

/** Group payslips by their bucket GL account and sum gross pay per bucket. */
export function groupPayslipsByBucket(
  payslips: ReadonlyArray<{ glCode: string; grossNgn: Decimal | string | number }>,
): Array<{ glCode: string; grossNgn: Decimal }> {
  const map = new Map<string, Decimal>();
  for (const p of payslips) {
    const prev = map.get(p.glCode) ?? toDecimal(0);
    map.set(p.glCode, prev.plus(money(p.grossNgn)));
  }
  return [...map.entries()]
    .map(([glCode, grossNgn]) => ({ glCode, grossNgn: money(grossNgn) }))
    .filter((x) => x.grossNgn.gt(0))
    .sort((a, b) => a.glCode.localeCompare(b.glCode));
}

/** Group the bucket legs by division for one journal — falls back to CORP_HQ. */
export interface PayrollRunSummary {
  payrollMonth: string;
  periodEnd: string;
  division: BusinessDivision | null;
  grossNgn: Decimal;
  payeNgn: Decimal;
  pensionEmployeeNgn: Decimal;
  pensionEmployerNgn: Decimal;
  nhfNgn: Decimal;
  nsitfNgn: Decimal;
  itfNgn: Decimal;
  netPayNgn: Decimal;
}

/**
 * Journal 1 — PAYROLL ACCRUAL for a FINANCE_APPROVED run.
 *
 * Reads the run's payslips to charge each bucket, so the P&L sees one line
 * per labour-cost bucket rather than a single opaque "salaries" total — that
 * is the whole point of the bucket ledger.
 */
export async function postPayrollAccrualJournal(
  tx: Db,
  input: {
    payrollRunId: string;
    runRef: string;
    summary: PayrollRunSummary;
    division: BusinessDivision;
    actorId: string;
  },
): Promise<PostedJournalResult | null> {
  const payslips = await tx.payslip.findMany({
    where: { payrollRunId: input.payrollRunId },
    select: { glCode: true, grossNgn: true, basicNgn: true, housingNgn: true, transportNgn: true },
  });
  if (payslips.length === 0) {
    throw new PostingError('PAYROLL_EMPTY', 'A payroll run with no payslips cannot be accrued.');
  }

  const buckets = groupPayslipsByBucket(payslips);
  const legs: AccountingLeg[] = [];

  for (const b of buckets) {
    legs.push({
      glCode: b.glCode,
      side: 'DEBIT',
      amountNgn: toMoneyString(b.grossNgn),
      memo: `Payroll accrual ${input.runRef} — ${b.glCode}`,
      division: input.division,
    });
  }

  const pensionEmployer = money(input.summary.pensionEmployerNgn);
  if (pensionEmployer.gt(0)) {
    legs.push({
      glCode: HR_GL.PENSION_PAYABLE,
      side: 'DEBIT',
      amountNgn: toMoneyString(pensionEmployer),
      memo: `Employer pension ${input.runRef}`,
      division: 'CORPORATE_HQ',
    });
  }
  const employerLevies = money(input.summary.nsitfNgn).plus(money(input.summary.itfNgn));
  if (employerLevies.gt(0)) {
    legs.push({
      glCode: HR_GL.NSITF_ITF_PAYABLE,
      side: 'DEBIT',
      amountNgn: toMoneyString(employerLevies),
      memo: `Employer NSITF / ITF ${input.runRef}`,
      division: 'CORPORATE_HQ',
    });
  }

  const payeAndPensionEmp = money(input.summary.payeNgn).plus(money(input.summary.pensionEmployeeNgn));
  if (payeAndPensionEmp.gt(0)) {
    legs.push({
      glCode: HR_GL.PAYE_PAYABLE,
      side: 'CREDIT',
      amountNgn: toMoneyString(payeAndPensionEmp),
      memo: `PAYE + employee pension ${input.runRef}`,
      division: 'CORPORATE_HQ',
    });
  }
  const nhf = money(input.summary.nhfNgn);
  if (nhf.gt(0)) {
    legs.push({
      glCode: HR_GL.NHF_PAYABLE,
      side: 'CREDIT',
      amountNgn: toMoneyString(nhf),
      memo: `NHF deduction ${input.runRef}`,
      division: 'CORPORATE_HQ',
    });
  }
  if (employerLevies.gt(0)) {
    legs.push({
      glCode: HR_GL.NSITF_ITF_PAYABLE,
      side: 'CREDIT',
      amountNgn: toMoneyString(employerLevies),
      memo: `NSITF / ITF payable ${input.runRef}`,
      division: 'CORPORATE_HQ',
    });
  }
  const netPay = money(input.summary.netPayNgn);
  if (netPay.gt(0)) {
    legs.push({
      glCode: HR_GL.WAGES_CLEARING,
      side: 'CREDIT',
      amountNgn: toMoneyString(netPay),
      memo: `Net pay owed to staff ${input.runRef}`,
      division: input.division,
    });
  }

  return postAccountingJournal(tx, {
    entryDate: input.summary.periodEnd.slice(0, 10),
    memo: `Payroll accrual ${input.runRef} — ${input.summary.payrollMonth}`,
    sourceType: 'PAYROLL_RUN',
    sourceId: input.payrollRunId,
    division: input.division,
    referenceNo: input.runRef,
    createdById: input.actorId,
    legs,
  });
}

/**
 * Journal 2 — PAYROLL PAYMENT. Settles the wages clearing account to bank
 * when the run is marked PAID. Same idempotency key family as the accrual but
 * a distinct sourceType so both postings live on the run.
 */
export async function postPayrollPaymentJournal(
  tx: Db,
  input: {
    payrollRunId: string;
    runRef: string;
    netPayNgn: Decimal;
    paymentDate: string;
    bankGlCode?: string;
    division: BusinessDivision;
    actorId: string;
    paymentReference?: string | null;
  },
): Promise<PostedJournalResult | null> {
  const netPay = money(input.netPayNgn);
  if (netPay.lte(0)) return null;
  return postAccountingJournal(tx, {
    entryDate: input.paymentDate.slice(0, 10),
    memo: `Payroll payment ${input.runRef}${input.paymentReference ? ` — ${input.paymentReference}` : ''}`,
    sourceType: 'PAYROLL_RUN_PAYMENT',
    sourceId: input.payrollRunId,
    division: input.division,
    referenceNo: input.paymentReference ?? input.runRef,
    createdById: input.actorId,
    legs: [
      { glCode: HR_GL.WAGES_CLEARING, side: 'DEBIT', amountNgn: toMoneyString(netPay), memo: `Clear net pay ${input.runRef}`, division: input.division },
      { glCode: input.bankGlCode ?? '1130', side: 'CREDIT', amountNgn: toMoneyString(netPay), memo: `Bank payout ${input.runRef}`, division: 'CORPORATE_HQ' },
    ],
  });
}

/**
 * Journal 3 — PIECE-RATE PAYOUT. Posts the approved gang sheet to its labour
 * bucket and credits wages clearing (paid with the next payroll or in cash).
 */
export async function postPieceRateJournal(
  tx: Db,
  input: {
    workSheetId: string;
    sheetRef: string;
    workDate: string;
    totalAmountNgn: Decimal;
    glCode: string;
    division: BusinessDivision;
    actorId: string;
  },
): Promise<PostedJournalResult | null> {
  const amount = money(input.totalAmountNgn);
  if (amount.lte(0)) return null;
  return postAccountingJournal(tx, {
    entryDate: input.workDate.slice(0, 10),
    memo: `Piece-rate gang sheet ${input.sheetRef}`,
    sourceType: 'PIECE_RATE_SHEET',
    sourceId: input.workSheetId,
    division: input.division,
    referenceNo: input.sheetRef,
    createdById: input.actorId,
    legs: [
      { glCode: input.glCode, side: 'DEBIT', amountNgn: toMoneyString(amount), memo: `Piece-rate labour ${input.sheetRef}`, division: input.division },
      { glCode: HR_GL.WAGES_CLEARING, side: 'CREDIT', amountNgn: toMoneyString(amount), memo: `Piece-rate payable ${input.sheetRef}`, division: input.division },
    ],
  });
}

/**
 * Journal 4 — STATUTORY REMITTANCE. Clears the liability accounts to bank.
 */
export async function postStatutoryRemittanceJournal(
  tx: Db,
  input: {
    remittanceId: string;
    remittanceRef: string;
    remittanceType: 'PAYE' | 'PENSION' | 'NHF' | 'NSITF' | 'ITF';
    periodMonth: string;
    remittanceDate: string;
    amountNgn: Decimal;
    bankGlCode?: string;
    actorId: string;
  },
): Promise<PostedJournalResult | null> {
  const amount = money(input.amountNgn);
  if (amount.lte(0)) return null;

  // The accrual credited 2330 with (PAYE + employee pension) and 2340 with the
  // employer pension share. So the two remittance families clear different
  // sides of that split:
  //   • PAYE   → clears 2330 (the PAYE portion of it; the employee pension
  //              portion clears when PENSION is remitted).
  //   • PENSION→ clears 2340 for the employer share, and 2330 for the
  //              employee share. When the run's PAYE has already cleared the
  //              2330 PAYE part, the residual in 2330 IS the employee pension,
  //              so a PENSION remittance clears what remains there plus 2340.
  // To keep each journal a simple, auditable two-to-three-line entry, PAYE
  // clears 2330 and PENSION clears 2340 + 2330 up to the amount remitted.
  // For the common case (full month remitted), the pension remittance is
  // exactly (employee + employer), so one debit to 2340 for employer and one
  // debit to 2330 for employee covers both.
  const isPension = input.remittanceType === 'PENSION';
  const liabilityCode =
    input.remittanceType === 'PAYE' ? HR_GL.PAYE_PAYABLE
    : isPension ? HR_GL.PENSION_PAYABLE
    : input.remittanceType === 'NHF' ? HR_GL.NHF_PAYABLE
    : HR_GL.NSITF_ITF_PAYABLE;

  if (isPension) {
    // Split a PENSION remittance across the employee (2330) and employer (2340)
    // liabilities in proportion to the run — read from the run header so the
    // journal discloses both sides. When the line came from a run we know the
    // split; otherwise (a standalone remittance) clear 2340 in full.
    const run = await tx.payrollRun.findFirst({
      where: { remittances: { some: { id: input.remittanceId } } },
      select: { pensionEmployeeNgn: true, pensionEmployerNgn: true, periodEnd: true },
    });
    const employeeShare = run ? money(run.pensionEmployeeNgn) : toDecimal(0);
    const employerShare = run ? money(run.pensionEmployerNgn) : amount;
    const legs: AccountingLeg[] = [];
    if (employeeShare.gt(0)) {
      legs.push({ glCode: HR_GL.PAYE_PAYABLE, side: 'DEBIT', amountNgn: toMoneyString(employeeShare), memo: `Employee pension ${input.remittanceRef}`, division: 'CORPORATE_HQ' });
    }
    const remaining = amount.minus(employeeShare);
    if (remaining.gt(0)) {
      legs.push({ glCode: HR_GL.PENSION_PAYABLE, side: 'DEBIT', amountNgn: toMoneyString(remaining), memo: `Employer pension ${input.remittanceRef}`, division: 'CORPORATE_HQ' });
    }
    legs.push({ glCode: input.bankGlCode ?? '1130', side: 'CREDIT', amountNgn: toMoneyString(amount), memo: `Pension paid to PFAs`, division: 'CORPORATE_HQ' });
    return postAccountingJournal(tx, {
      entryDate: input.remittanceDate.slice(0, 10),
      memo: `PENSION remittance ${input.periodMonth} (${input.remittanceRef})`,
      sourceType: 'STATUTORY_REMITTANCE',
      sourceId: input.remittanceId,
      division: 'CORPORATE_HQ',
      referenceNo: input.remittanceRef,
      createdById: input.actorId,
      legs,
    });
  }

  return postAccountingJournal(tx, {
    entryDate: input.remittanceDate.slice(0, 10),
    memo: `${input.remittanceType} remittance ${input.periodMonth} (${input.remittanceRef})`,
    sourceType: 'STATUTORY_REMITTANCE',
    sourceId: input.remittanceId,
    division: 'CORPORATE_HQ',
    referenceNo: input.remittanceRef,
    createdById: input.actorId,
    legs: [
      { glCode: liabilityCode, side: 'DEBIT', amountNgn: toMoneyString(amount), memo: `Clear ${input.remittanceType} liability`, division: 'CORPORATE_HQ' },
      { glCode: input.bankGlCode ?? '1130', side: 'CREDIT', amountNgn: toMoneyString(amount), memo: `${input.remittanceType} paid to agency`, division: 'CORPORATE_HQ' },
    ],
  });
}

/**
 * Journal 5 — LOAN DISBURSEMENT. Dr 1340 / Cr bank.
 */
export async function postLoanDisbursementJournal(
  tx: Db,
  input: {
    loanId: string;
    loanRef: string;
    disbursementDate: string;
    principalNgn: Decimal;
    bankGlCode?: string;
    actorId: string;
    disbursementRef?: string | null;
  },
): Promise<PostedJournalResult | null> {
  const amount = money(input.principalNgn);
  if (amount.lte(0)) return null;
  return postAccountingJournal(tx, {
    entryDate: input.disbursementDate.slice(0, 10),
    memo: `Staff loan disbursement ${input.loanRef}`,
    sourceType: 'STAFF_LOAN',
    sourceId: input.loanId,
    division: 'CORPORATE_HQ',
    referenceNo: input.disbursementRef ?? input.loanRef,
    createdById: input.actorId,
    legs: [
      { glCode: HR_GL.STAFF_LOANS_RECEIVABLE, side: 'DEBIT', amountNgn: toMoneyString(amount), memo: `Loan to staff ${input.loanRef}`, division: 'CORPORATE_HQ' },
      { glCode: input.bankGlCode ?? '1130', side: 'CREDIT', amountNgn: toMoneyString(amount), memo: `Loan disbursed ${input.loanRef}`, division: 'CORPORATE_HQ' },
    ],
  });
}

/**
 * Journal 6 — LOAN REPAYMENT. The monthly withholding from net pay clears 1340.
 */
export async function postLoanRepaymentJournal(
  tx: Db,
  input: {
    repaymentId: string;
    repaymentRef: string;
    repaymentDate: string;
    amountNgn: Decimal;
    actorId: string;
    source?: 'PAYROLL' | 'CASH';
  },
): Promise<PostedJournalResult | null> {
  const amount = money(input.amountNgn);
  if (amount.lte(0)) return null;
  const debitCode = input.source === 'CASH' ? '1130' : HR_GL.WAGES_CLEARING;
  return postAccountingJournal(tx, {
    entryDate: input.repaymentDate.slice(0, 10),
    memo: `Staff loan repayment ${input.repaymentRef}`,
    sourceType: 'STAFF_LOAN_REPAYMENT',
    sourceId: input.repaymentId,
    division: 'CORPORATE_HQ',
    referenceNo: input.repaymentRef,
    createdById: input.actorId,
    legs: [
      { glCode: debitCode, side: 'DEBIT', amountNgn: toMoneyString(amount), memo: `Repayment received ${input.repaymentRef}`, division: 'CORPORATE_HQ' },
      { glCode: HR_GL.STAFF_LOANS_RECEIVABLE, side: 'CREDIT', amountNgn: toMoneyString(amount), memo: `Loan receivable ${input.repaymentRef}`, division: 'CORPORATE_HQ' },
    ],
  });
}

/**
 * Journal 7 — TERMINAL SETTLEMENT on offboarding completion.
 */
export async function postTerminalSettlementJournal(
  tx: Db,
  input: {
    offboardingId: string;
    offboardingRef: string;
    settlementDate: string;
    amountNgn: Decimal;
    glCode: string;
    division: BusinessDivision;
    actorId: string;
    payoutGlCode?: string;
  },
): Promise<PostedJournalResult | null> {
  const amount = money(input.amountNgn);
  if (amount.lte(0)) return null;
  return postAccountingJournal(tx, {
    entryDate: input.settlementDate.slice(0, 10),
    memo: `Terminal settlement ${input.offboardingRef}`,
    sourceType: 'OFFBOARDING_SETTLEMENT',
    sourceId: input.offboardingId,
    division: input.division,
    referenceNo: input.offboardingRef,
    createdById: input.actorId,
    legs: [
      { glCode: input.glCode, side: 'DEBIT', amountNgn: toMoneyString(amount), memo: `Terminal settlement ${input.offboardingRef}`, division: input.division },
      { glCode: input.payoutGlCode ?? HR_GL.WAGES_CLEARING, side: 'CREDIT', amountNgn: toMoneyString(amount), memo: `Settlement payable ${input.offboardingRef}`, division: input.division },
    ],
  });
}

/**
 * Recompute a payroll run's payment journal on PAID. The run header carries a
 * `journalEntryId` holding the accrual; the payment journal is keyed on the
 * run id under a distinct sourceType, which `postAccountingJournal` treats as
 * its own idempotency key. Returns both refs for the PDF register.
 */
export async function settlePayrollRunJournals(
  tx: Db,
  input: {
    payrollRunId: string;
    runRef: string;
    netPayNgn: Decimal;
    paymentDate: string;
    actorId: string;
    division: BusinessDivision;
    paymentReference?: string | null;
  },
): Promise<PostedJournalResult | null> {
  return postPayrollPaymentJournal(tx, {
    payrollRunId: input.payrollRunId,
    runRef: input.runRef,
    netPayNgn: input.netPayNgn,
    paymentDate: input.paymentDate,
    actorId: input.actorId,
    division: input.division,
    paymentReference: input.paymentReference ?? null,
  });
}

/** Helper exposed for preview screens: sum payslips' gross by bucket without writing. */
export function previewBucketTotals(payslips: ReadonlyArray<{ glCode: string; grossNgn: Decimal | string | number }>): Array<{ glCode: string; grossNgn: string }> {
  return groupPayslipsByBucket(payslips).map((b) => ({ glCode: b.glCode, grossNgn: toMoneyString(b.grossNgn) }));
}

/** Round a date to midnight UTC — the DB columns are DATE. */
export function dateOnly(v: string | Date): Date {
  return utcDate(v);
}

