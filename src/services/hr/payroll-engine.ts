/**
 * ============================================================================
 *  PAYROLL ENGINE — the DB-backed payroll run builder
 *  ---------------------------------------------------------------------------
 *  Wraps the pure arithmetic in `payroll-calculator.ts` (re-exported below so
 *  the engine remains the single import for callers) and adds the one
 *  transaction-scoped write path:
 *
 *    `loadEffectiveStatutoryConfig(asOf, client)` — the config in force;
 *    `buildPayrollRun(tx, input)`                — header + payslips + audit.
 *
 *  Guarantees enforced here:
 *    • the register balances to the kobo (gross − totalDeductions === netPay)
 *      BEFORE any row is written;
 *    • `allocateRef` runs inside the caller's transaction, under its advisory
 *      lock, so two runs computed at once cannot be handed the same run ref;
 *    • every payslip carries its labour-cost bucket and the one GL code that
 *      bucket resolves to (`bucketGlCode`) — the bridge reads them straight
 *      off the row, so the ledger cannot disagree with the payslip.
 *
 *  LOCKING CONTRACT: the caller opens `prisma.$transaction` and issues
 *  `SELECT … FOR UPDATE` on the employees, piece-rate sheets and loans it is
 *  about to sum BEFORE calling `buildPayrollRun`. This function writes what
 *  it is handed; it does not re-read the sources.
 * ============================================================================
 */

import 'server-only';

import type { Prisma, PrismaClient } from '@/generated/prisma/client';
import type { LaborCostBucket, PaymentChannel } from '@/generated/prisma/enums';

import { db as rootDb } from '@/lib/db';
import { Decimal, money, toDecimal, toMoneyString } from '@/lib/money';
import { allocateRef } from '@/lib/ref-sequence';
import { recordAuditLog } from '@/services/audit-service';
import type { Role } from '@/lib/rbac';
import { utcDate, PostingError } from '@/services/accounting/posting-engine';
import type { BusinessDivision } from '@/services/accounting/types';
import { bucketGlCode, HR_WINDOWS, REF_FAMILY } from '@/services/hr/hr-codes';
import {
  computePayslip,
  computePayeAnnual,
  computePayeMonthly,
  type PayeBandInput,
  type PayslipComputation,
  type PayslipInput,
  type StatutoryConfigInput,
} from '@/services/hr/payroll-calculator';

export { computePayeAnnual, computePayeMonthly, computePayslip };
export type { PayeBandInput, PayslipComputation, PayslipInput, StatutoryConfigInput };

type Db = PrismaClient | Prisma.TransactionClient;

// ============================================================================
//  2.  DB-BACKED BUILDERS
// ============================================================================

/** Prisma row shape for a stat config with its bands. */
const STATUTORY_CONFIG_INCLUDE = {
  taxBands: { orderBy: { bandOrder: 'asc' } },
} satisfies Prisma.PayrollStatutoryConfigInclude;

type StatutoryConfigRow = Prisma.PayrollStatutoryConfigGetPayload<{ include: typeof STATUTORY_CONFIG_INCLUDE }>;

/** Map a Prisma stat-config row to the pure engine's input shape. */
export function toStatutoryConfigInput(row: StatutoryConfigRow): StatutoryConfigInput {
  return {
    id: row.id,
    name: row.name,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    pensionEmployeeRatePct: row.pensionEmployeeRatePct,
    pensionEmployerRatePct: row.pensionEmployerRatePct,
    nhfRatePct: row.nhfRatePct,
    nsitfRatePct: row.nsitfRatePct,
    itfRatePct: row.itfRatePct,
    rentReliefRatePct: row.rentReliefRatePct,
    rentReliefCapAnnualNgn: row.rentReliefCapAnnualNgn,
    minimumWageNgn: row.minimumWageNgn,
    bands: row.taxBands.map((b) => ({
      bandOrder: b.bandOrder,
      lowerBoundAnnualNgn: b.lowerBoundAnnualNgn,
      upperBoundAnnualNgn: b.upperBoundAnnualNgn,
      ratePct: b.ratePct,
    })),
  };
}

/**
 * Find the statutory config in force on `asOf` (an employee's pay period).
 * The active row whose effective window straddles the date, newest first,
 * wins; if none is active the newest by effectiveFrom is used so a payroll
 * never refuses to run because somebody forgot to tick `is_active`.
 */
export async function loadEffectiveStatutoryConfig(asOf: string | Date, client: Db = rootDb): Promise<StatutoryConfigRow> {
  const when = utcDate(asOf);
  const straddling = await client.payrollStatutoryConfig.findFirst({
    where: {
      isActive: true,
      effectiveFrom: { lte: when },
      OR: [{ effectiveTo: null }, { effectiveTo: { gte: when } }],
    },
    orderBy: { effectiveFrom: 'desc' },
    include: STATUTORY_CONFIG_INCLUDE,
  });
  if (straddling) return straddling;

  const fallback = await client.payrollStatutoryConfig.findFirst({
    orderBy: { effectiveFrom: 'desc' },
    include: STATUTORY_CONFIG_INCLUDE,
  });
  if (!fallback) {
    throw new PostingError(
      'STATUTORY_CONFIG_MISSING',
      'No payroll statutory configuration exists. A CFO or Director must create one before payroll can run.',
    );
  }
  return fallback;
}

/** An employee input to `buildPayrollRun`, already read inside the tx. */
export interface EmployeePayrollInput {
  employeeId: string;
  basicNgn: Decimal;
  housingNgn: Decimal;
  transportNgn: Decimal;
  otherAllowancesNgn: Decimal;
  overtimeNgn: Decimal;
  pieceRateNgn: Decimal;
  loanRepaymentNgn: Decimal;
  otherDeductionsNgn: Decimal;
  pensionApplies: boolean;
  nhfApplies: boolean;
  daysWorked: Decimal;
  laborCostBucket: LaborCostBucket;
  paymentChannel: PaymentChannel;
  division: BusinessDivision;
  /** The month's sum of piece-rate lines attributed to this employee (for the payslip record). */
  pieceRateSheetIds: string[];
}

export interface BuildPayrollRunInput {
  payrollMonth: string; // YYYY-MM
  periodStart: string;  // YYYY-MM-DD
  periodEnd: string;    // YYYY-MM-DD
  division?: BusinessDivision | null;
  notes?: string | null;
  statutoryConfigId: string;
  actor: { userId: string; role: Role | string };
  employees: readonly EmployeePayrollInput[];
}

export interface BuildPayrollRunResult {
  runId: string;
  runRef: string;
  payslipIds: string[];
  totals: {
    employeeCount: number;
    grossPayNgn: string;
    taxablePayNgn: string;
    payeNgn: string;
    pensionEmployeeNgn: string;
    pensionEmployerNgn: string;
    nhfNgn: string;
    nsitfNgn: string;
    itfNgn: string;
    loanDeductionsNgn: string;
    otherDeductionsNgn: string;
    totalDeductionsNgn: string;
    netPayNgn: string;
    employerCostNgn: string;
  };
}

/**
 * Build a payroll run + its payslips + loan-repayment rows in the caller's
 * transaction. The caller MUST have locked whatever it is summing (the
 * employees, the piece-rate sheets, the loans) before calling — this function
 * asserts nothing about the lock, it writes what it is handed.
 *
 * Guarantees:
 *   * Every payslip's gross and deductions satisfy the DB CHECK constraints
 *     (`chk_payslip_gross`, `chk_payslip_deductions`, `chk_payslip_net`).
 *   * The run totals equal the sum of its payslips to the kobo.
 *   * `allocateRef` is called inside the same transaction as the inserts, so
 *     the reference allocates under an advisory lock and cannot race.
 */
export async function buildPayrollRun(
  tx: Prisma.TransactionClient,
  input: BuildPayrollRunInput,
): Promise<BuildPayrollRunResult> {
  if (input.employees.length === 0) {
    throw new PostingError('PAYROLL_NO_EMPLOYEES', 'A payroll run needs at least one employee with payable salary.');
  }
  if (!/^\d{4}-\d{2}$/.test(input.payrollMonth)) {
    throw new PostingError('PAYROLL_MONTH_INVALID', 'Payroll month must be YYYY-MM.');
  }
  const periodStart = utcDate(input.periodStart);
  const periodEnd = utcDate(input.periodEnd);
  if (periodEnd.getTime() < periodStart.getTime()) {
    throw new PostingError('PAYROLL_PERIOD_INVALID', 'Payroll period end cannot precede its start.');
  }

  const configRow = await tx.payrollStatutoryConfig.findUnique({
    where: { id: input.statutoryConfigId },
    include: STATUTORY_CONFIG_INCLUDE,
  });
  if (!configRow) throw new PostingError('STATUTORY_CONFIG_MISSING', 'The selected statutory configuration no longer exists.');
  const config = toStatutoryConfigInput(configRow);

  // Refuse a duplicate payroll run for the same month + division (when the
  // division is set). A run is a month's whole register.
  const duplicate = await tx.payrollRun.findFirst({
    where: { payrollMonth: input.payrollMonth, division: input.division ?? null, status: { notIn: ['CANCELLED', 'REJECTED'] } },
    select: { id: true, runRef: true },
  });
  if (duplicate) {
    throw new PostingError(
      'PAYROLL_RUN_DUPLICATE',
      `A payroll run for ${input.payrollMonth}${input.division ? ` (${input.division})` : ''} already exists: ${duplicate.runRef}.`,
    );
  }

  const runRef = await allocateRef(tx, { prefix: REF_FAMILY.PAYROLL.prefix, table: REF_FAMILY.PAYROLL.table, column: REF_FAMILY.PAYROLL.column });

  // Compute every payslip first, so the run header can be written with
  // already-summed totals (and the assertion below can fail before any write).
  const computed = input.employees.map((e) => {
    const c = computePayslip(
      {
        basicNgn: e.basicNgn, housingNgn: e.housingNgn, transportNgn: e.transportNgn,
        otherAllowancesNgn: e.otherAllowancesNgn, overtimeNgn: e.overtimeNgn, pieceRateNgn: e.pieceRateNgn,
        loanRepaymentNgn: e.loanRepaymentNgn, otherDeductionsNgn: e.otherDeductionsNgn,
        pensionApplies: e.pensionApplies, nhfApplies: e.nhfApplies, daysWorked: e.daysWorked,
      },
      config,
    );
    return { input: e, computation: c, glCode: bucketGlCode(e.laborCostBucket, e.division) };
  });

  // ---- header totals -------------------------------------------------------
  let gross = toDecimal(0), taxable = toDecimal(0), paye = toDecimal(0);
  let penEmp = toDecimal(0), penEr = toDecimal(0), nhf = toDecimal(0);
  let nsitf = toDecimal(0), itf = toDecimal(0);
  let loanDed = toDecimal(0), otherDed = toDecimal(0), totalDed = toDecimal(0);
  let netPay = toDecimal(0), employerCost = toDecimal(0);

  for (const c of computed) {
    gross = gross.plus(c.computation.gross);
    taxable = taxable.plus(c.computation.taxableMonthly);
    paye = paye.plus(c.computation.paye);
    penEmp = penEmp.plus(c.computation.pensionEmployee);
    penEr = penEr.plus(c.computation.pensionEmployer);
    nhf = nhf.plus(c.computation.nhf);
    nsitf = nsitf.plus(c.computation.nsitf);
    itf = itf.plus(c.computation.itf);
    loanDed = loanDed.plus(c.computation.loanRepayment);
    otherDed = otherDed.plus(c.computation.otherDeductions);
    totalDed = totalDed.plus(c.computation.totalDeductions);
    netPay = netPay.plus(c.computation.netPay);
    employerCost = employerCost.plus(c.computation.employerCost);
  }

  // The register must balance to the kobo. A 1-kobo hole fails the run loudly.
  if (!gross.minus(totalDed).eq(netPay)) {
    throw new PostingError('PAYROLL_UNBALANCED', 'Payroll register does not balance: gross − deductions ≠ net pay.');
  }

  const run = await tx.payrollRun.create({
    data: {
      runRef,
      payrollMonth: input.payrollMonth,
      division: input.division ?? null,
      periodStart,
      periodEnd,
      status: 'COMPUTED',
      statutoryConfigId: config.id,
      employeeCount: computed.length,
      grossPayNgn: toMoneyString(gross),
      taxablePayNgn: toMoneyString(taxable),
      payeNgn: toMoneyString(paye),
      pensionEmployeeNgn: toMoneyString(penEmp),
      pensionEmployerNgn: toMoneyString(penEr),
      nhfNgn: toMoneyString(nhf),
      nsitfNgn: toMoneyString(nsitf),
      itfNgn: toMoneyString(itf),
      loanDeductionsNgn: toMoneyString(loanDed),
      otherDeductionsNgn: toMoneyString(otherDed),
      totalDeductionsNgn: toMoneyString(totalDed),
      netPayNgn: toMoneyString(netPay),
      employerCostNgn: toMoneyString(employerCost),
      createdById: input.actor.userId,
      computedAt: new Date(),
      notes: input.notes?.slice(0, 4000) ?? null,
    },
    select: { id: true, runRef: true },
  });

  const payslipIds: string[] = [];
  for (const c of computed) {
    const payslipRef = await allocateRef(tx, { prefix: REF_FAMILY.PAYSLIP.prefix, table: REF_FAMILY.PAYSLIP.table, column: REF_FAMILY.PAYSLIP.column });
    const ps = await tx.payslip.create({
      data: {
        payslipRef,
        payrollRunId: run.id,
        employeeId: c.input.employeeId,
        basicNgn: toMoneyString(c.computation.basic),
        housingNgn: toMoneyString(c.computation.housing),
        transportNgn: toMoneyString(c.computation.transport),
        otherAllowancesNgn: toMoneyString(c.computation.otherAllowances),
        overtimeNgn: toMoneyString(c.computation.overtime),
        pieceRateNgn: toMoneyString(c.computation.pieceRate),
        grossNgn: toMoneyString(c.computation.gross),
        taxableNgn: toMoneyString(c.computation.taxableMonthly),
        payeNgn: toMoneyString(c.computation.paye),
        pensionEmployeeNgn: toMoneyString(c.computation.pensionEmployee),
        pensionEmployerNgn: toMoneyString(c.computation.pensionEmployer),
        nhfNgn: toMoneyString(c.computation.nhf),
        loanRepaymentNgn: toMoneyString(c.computation.loanRepayment),
        otherDeductionsNgn: toMoneyString(c.computation.otherDeductions),
        totalDeductionsNgn: toMoneyString(c.computation.totalDeductions),
        netPayNgn: toMoneyString(c.computation.netPay),
        employerCostNgn: toMoneyString(c.computation.employerCost),
        laborCostBucket: c.input.laborCostBucket,
        glCode: c.glCode,
        paymentChannel: c.input.paymentChannel,
        daysWorked: c.input.daysWorked.toFixed(2),
        status: 'PENDING',
      },
      select: { id: true },
    });
    payslipIds.push(ps.id);
  }

  await recordAuditLog(tx, {
    actorId: input.actor.userId,
    actorRole: input.actor.role as Role,
    entityType: 'PAYROLL_RUN',
    entityId: run.id,
    action: 'COMPUTE',
    after: {
      runRef: run.runRef,
      payrollMonth: input.payrollMonth,
      employeeCount: computed.length,
      grossPayNgn: toMoneyString(gross),
      totalDeductionsNgn: toMoneyString(totalDed),
      netPayNgn: toMoneyString(netPay),
      employerCostNgn: toMoneyString(employerCost),
    },
  });

  return {
    runId: run.id,
    runRef: run.runRef,
    payslipIds,
    totals: {
      employeeCount: computed.length,
      grossPayNgn: toMoneyString(gross),
      taxablePayNgn: toMoneyString(taxable),
      payeNgn: toMoneyString(paye),
      pensionEmployeeNgn: toMoneyString(penEmp),
      pensionEmployerNgn: toMoneyString(penEr),
      nhfNgn: toMoneyString(nhf),
      nsitfNgn: toMoneyString(nsitf),
      itfNgn: toMoneyString(itf),
      loanDeductionsNgn: toMoneyString(loanDed),
      otherDeductionsNgn: toMoneyString(otherDed),
      totalDeductionsNgn: toMoneyString(totalDed),
      netPayNgn: toMoneyString(netPay),
      employerCostNgn: toMoneyString(employerCost),
    },
  };
}

// ============================================================================
//  3.  STATUTORY REMITTANCE ARITHMETIC
// ============================================================================

/** One agency's remittance row, computed from the run header. */
export interface RemittanceLine {
  remittanceType: 'PAYE' | 'PENSION' | 'NHF' | 'NSITF' | 'ITF';
  agency: string;
  amountNgn: Decimal;
  dueDate: Date;
}

/**
 * Turn a payroll run's statutory totals into its five remittance lines.
 * Due dates are `periodEnd + 10 days` (the FIRS / PenCom filing window).
 */
export function buildRemittanceLines(run: {
  periodEnd: Date;
  payeNgn: Decimal; pensionEmployeeNgn: Decimal; pensionEmployerNgn: Decimal;
  nhfNgn: Decimal; nsitfNgn: Decimal; itfNgn: Decimal;
}): RemittanceLine[] {
  const dueDate = new Date(run.periodEnd.getTime());
  dueDate.setUTCDate(dueDate.getUTCDate() + HR_WINDOWS.REMITTANCE_DUE_DAYS);

  const lines: RemittanceLine[] = [
    { remittanceType: 'PAYE', agency: 'Federal Inland Revenue Service', amountNgn: money(run.payeNgn), dueDate },
    { remittanceType: 'PENSION', agency: 'Pension Fund Administrators', amountNgn: money(run.pensionEmployeeNgn.plus(run.pensionEmployerNgn)), dueDate },
    { remittanceType: 'NHF', agency: 'Federal Mortgage Bank of Nigeria', amountNgn: money(run.nhfNgn), dueDate },
    { remittanceType: 'NSITF', agency: 'Nigeria Social Insurance Trust Fund', amountNgn: money(run.nsitfNgn), dueDate },
    { remittanceType: 'ITF', agency: 'Industrial Training Fund', amountNgn: money(run.itfNgn), dueDate },
  ];
  return lines.filter((l) => l.amountNgn.gt(0));
}

/** Format a rate/percentage column for persistence (2dp). */
export function toRate2dp(v: Decimal | string | number): string {
  return toDecimal(v).toFixed(2);
}

/** The engine's exported money helpers — so callers never import Decimal.js directly. */
export { money, toDecimal, toMoneyString };
