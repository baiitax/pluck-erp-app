/**
 * ============================================================================
 *  PAYROLL CALCULATOR — the pure statutory arithmetic (no I/O, no Prisma)
 *  ---------------------------------------------------------------------------
 *  Extracted from `payroll-engine.ts` so the golden tests, the payroll preview
 *  and the engine all run the SAME functions without loading `server-only` or
 *  a database client. Decimal.js only: every money value is rounded to 2dp
 *  with `money()`, every rate is read as a Decimal.
 *
 *  Nigerian statutory arithmetic (current law; parameters and bands are rows
 *  in `payroll_statutory_configs` / `paye_tax_bands`, never constants here):
 *
 *      pension employee  = 8%  × (basic + housing + transport)
 *      pension employer  = 10% × (basic + housing + transport)
 *      NHF employee      = 2.5% × basic
 *      NSITF employer    = 1%  × gross
 *      ITF employer      = 1%  × gross
 *      taxable monthly   = gross − pension employee − NHF employee
 *      rent relief       = min(20% × basic, ₦500,000 p.a.)   (annual)
 *      PAYE              = bands over annualised(taxable monthly) − rent relief
 * ============================================================================
 */

import { Decimal, money, toDecimal } from '@/lib/money';
import { HR_WINDOWS } from '@/services/hr/hr-codes';

// ============================================================================
//  1.  PURE STATUTORY ARITHMETIC
// ============================================================================

/** One PAYE band, as stored in `paye_tax_bands` (annual NGN bounds). */
export interface PayeBandInput {
  bandOrder: number;
  lowerBoundAnnualNgn: Decimal | string | number;
  upperBoundAnnualNgn: Decimal | string | number | null;
  ratePct: Decimal | string | number;
}

/** The statutory parameter set, as stored in `payroll_statutory_configs`. */
export interface StatutoryConfigInput {
  id: string;
  name: string;
  effectiveFrom: string | Date;
  effectiveTo: string | Date | null;
  pensionEmployeeRatePct: Decimal | string | number;
  pensionEmployerRatePct: Decimal | string | number;
  nhfRatePct: Decimal | string | number;
  nsitfRatePct: Decimal | string | number;
  itfRatePct: Decimal | string | number;
  rentReliefRatePct: Decimal | string | number;
  rentReliefCapAnnualNgn: Decimal | string | number;
  minimumWageNgn: Decimal | string | number;
  bands: readonly PayeBandInput[];
}

/** The payslip inputs the engine is handed per employee. */
export interface PayslipInput {
  basicNgn: Decimal | string | number;
  housingNgn: Decimal | string | number;
  transportNgn: Decimal | string | number;
  otherAllowancesNgn: Decimal | string | number;
  overtimeNgn: Decimal | string | number;
  pieceRateNgn: Decimal | string | number;
  /** Loan repayment withheld from net pay this month. */
  loanRepaymentNgn: Decimal | string | number;
  /** Any other authorised deduction (union, co-op, insurance). */
  otherDeductionsNgn: Decimal | string | number;
  /** Whether pension applies (employee not exempt and active). */
  pensionApplies: boolean;
  /** Whether NHF applies (employee not exempt and active). */
  nhfApplies: boolean;
  /** Days worked / days payable; defaults to 1 (full month). */
  daysWorked?: Decimal | string | number;
}

/** The full statutory + net computation for one employee, as Decimals. */
export interface PayslipComputation {
  basic: Decimal;
  housing: Decimal;
  transport: Decimal;
  otherAllowances: Decimal;
  overtime: Decimal;
  pieceRate: Decimal;
  gross: Decimal;

  /** (basic + housing + transport) — the pension base. */
  qualifyingEmolument: Decimal;

  pensionEmployee: Decimal;
  pensionEmployer: Decimal;
  nhf: Decimal;
  nsitf: Decimal;
  itf: Decimal;

  /** Annual rent relief, then the monthly slice that enters the monthly taxable. */
  rentReliefAnnual: Decimal;
  /** Gross − pension employee − NHF employee. */
  taxableMonthly: Decimal;

  payeAnnual: Decimal;
  paye: Decimal;

  loanRepayment: Decimal;
  otherDeductions: Decimal;
  totalDeductions: Decimal;
  netPay: Decimal;
  employerCost: Decimal;
}

/** Round a rate/percentage value to 4dp without turning it into a float. */
function rateDec(v: Decimal | string | number): Decimal {
  return toDecimal(v).toDecimalPlaces(4);
}

/** Percentage `pct%` of `base`, rounded to money. */
function percentOf(base: Decimal, pct: Decimal): Decimal {
  return money(base.times(pct).div(100));
}

/**
 * Compute PAYE on an ANNUAL taxable income against the config's band table.
 *
 * The bands are stored half-open: [lower, upper). The last band has a NULL
 * upper bound. Income below the first band's lower bound (0) pays nothing —
 * the first band's 0% rate covers the ₦800,000 exemption.
 *
 * Returns the annual PAYE and the per-band contribution (for the payslip's
 * tax-basis explanation on the PDF).
 */
export function computePayeAnnual(
  annualTaxable: Decimal | string | number,
  bands: readonly PayeBandInput[],
): { payeAnnual: Decimal; breakdown: Array<{ bandOrder: number; taxableInBand: Decimal; ratePct: Decimal; tax: Decimal }> } {
  const income = money(annualTaxable).lt(0) ? money(0) : money(annualTaxable);
  const sorted = [...bands].sort((a, b) => a.bandOrder - b.bandOrder);

  let remaining = income;
  let payeAnnual = toDecimal(0);
  const breakdown: Array<{ bandOrder: number; taxableInBand: Decimal; ratePct: Decimal; tax: Decimal }> = [];

  for (const band of sorted) {
    const lower = money(band.lowerBoundAnnualNgn);
    const upper = band.upperBoundAnnualNgn === null || band.upperBoundAnnualNgn === undefined
      ? null
      : money(band.upperBoundAnnualNgn);
    const ratePct = rateDec(band.ratePct);

    if (income.lte(lower)) break;
    const width = upper ? upper.minus(lower) : remaining;
    const slice = remaining.lt(width) ? remaining : width;
    if (slice.lte(0)) continue;

    const tax = money(slice.times(ratePct).div(100));
    payeAnnual = payeAnnual.plus(tax);
    remaining = remaining.minus(slice);
    breakdown.push({ bandOrder: band.bandOrder, taxableInBand: money(slice), ratePct, tax });
    if (remaining.lte(0)) break;
  }

  return { payeAnnual: money(payeAnnual), breakdown };
}

/**
 * Compute the monthly PAYE from an ANNUAL taxable income.
 *
 * The Act is annual; payroll is monthly. The engine annualises the monthly
 * taxable (×12), applies the bands, and divides by 12 — then rounds to the
 * kobo. Doing it this way (rather than scaling the bands monthly first) is
 * what the FIRS PAYE tables do, so the result matches an employer's own
 * schedule to the kobo.
 */
export function computePayeMonthly(
  monthlyTaxable: Decimal | string | number,
  bands: readonly PayeBandInput[],
): { payeMonthly: Decimal; payeAnnual: Decimal; monthlyTaxable: Decimal; breakdown: Array<{ bandOrder: number; taxableInBand: Decimal; ratePct: Decimal; tax: Decimal }> } {
  const monthlyTaxableDec = money(monthlyTaxable).lt(0) ? money(0) : money(monthlyTaxable);
  const annualTaxable = money(monthlyTaxableDec.times(12));
  const { payeAnnual, breakdown } = computePayeAnnual(annualTaxable, bands);
  const payeMonthly = money(payeAnnual.div(12));
  return { payeMonthly, payeAnnual, monthlyTaxable: monthlyTaxableDec, breakdown };
}

/**
 * Compute the whole payslip for one employee under one statutory config.
 * Pure: no I/O, no Prisma, deterministic to the kobo.
 */
export function computePayslip(input: PayslipInput, config: StatutoryConfigInput): PayslipComputation {
  const basic = money(input.basicNgn);
  const housing = money(input.housingNgn);
  const transport = money(input.transportNgn);
  const otherAllowances = money(input.otherAllowancesNgn);
  const overtime = money(input.overtimeNgn);
  const pieceRate = money(input.pieceRateNgn);

  const gross = money(basic.plus(housing).plus(transport).plus(otherAllowances).plus(overtime).plus(pieceRate));
  const qualifyingEmolument = money(basic.plus(housing).plus(transport));

  const pensionEmpRate = rateDec(config.pensionEmployeeRatePct);
  const pensionErRate = rateDec(config.pensionEmployerRatePct);

  const pensionEmployee = input.pensionApplies ? percentOf(qualifyingEmolument, pensionEmpRate) : toDecimal(0);
  const pensionEmployer = input.pensionApplies ? percentOf(qualifyingEmolument, pensionErRate) : toDecimal(0);
  const nhf = input.nhfApplies ? percentOf(basic, rateDec(config.nhfRatePct)) : toDecimal(0);

  const nsitf = percentOf(gross, rateDec(config.nsitfRatePct));
  const itf = percentOf(gross, rateDec(config.itfRatePct));

  // Rent relief: a share of basic, capped per annum, expressed monthly.
  const rentReliefAnnual = money(
    basic.times(12).times(rateDec(config.rentReliefRatePct)).div(100).gt(money(config.rentReliefCapAnnualNgn))
      ? money(config.rentReliefCapAnnualNgn)
      : basic.times(12).times(rateDec(config.rentReliefRatePct)).div(100),
  );

  // Monthly taxable (the payslip column) = gross − pension employee − NHF employee.
  const taxableMonthly = money(gross.minus(pensionEmployee).minus(nhf));

  // PAYE is computed on the ANNUAL taxable after rent relief, then divided by 12.
  // `computePayeMonthly` takes the monthly equivalent of that annual figure and
  // annualises it back (×12), so we pass `(annualTaxable − rentRelief) / 12`.
  const annualTaxable = taxableMonthly.times(12).minus(rentReliefAnnual);
  const { payeMonthly: paye } = computePayeMonthly(annualTaxable.div(12), config.bands);

  const loanRepayment = money(input.loanRepaymentNgn);
  const otherDeductions = money(input.otherDeductionsNgn);
  const totalDeductions = money(paye.plus(pensionEmployee).plus(nhf).plus(loanRepayment).plus(otherDeductions));
  const netPay = money(gross.minus(totalDeductions));
  const employerCost = money(gross.plus(pensionEmployer).plus(nsitf).plus(itf));

  return {
    basic, housing, transport, otherAllowances, overtime, pieceRate, gross,
    qualifyingEmolument,
    pensionEmployee, pensionEmployer, nhf, nsitf, itf,
    rentReliefAnnual,
    taxableMonthly,
    payeAnnual: paye.times(12),
    paye,
    loanRepayment, otherDeductions, totalDeductions, netPay, employerCost,
  };
}

