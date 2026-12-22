/**
 * ============================================================================
 *  ENTERPRISE BUDGET ENGINE
 *  ---------------------------------------------------------------------------
 *  The calculation core behind /accounting/budgets:
 *
 *    · `spreadAnnualAccountBudget` — split an annual account budget across the
 *      12 fiscal periods. EVEN_12 divides evenly; GUM_SEASONAL_CURVE follows
 *      the gum-arabic harvest cycle (heavy Oct–Feb, thin Jun–Aug); every
 *      spread lands a deterministic final-month KOBO PLUG so
 *      `SUM(month1..12) === annual` to the kobo, always.
 *    · `compileOperationalDriversToBudgetLines` — compile the non-financial
 *      driver layer (FOB containers, hen-days, egg crates, milling tonnes)
 *      DOWN into GL budget lines across the canonical account codes.
 *    · `prefillBudgetFromPriorYearActuals` — seed a draft budget from last
 *      year's actuals × (1 + inflation). An empty ledger yields an empty
 *      prefill, never fabricated numbers.
 *    · `computeComprehensiveBudgetVariance` — variance with ENCUMBRANCES
 *      (committed-but-not-spent) and a flex split of each variance into the
 *      volume component and the spending component.
 *    · `evaluatePreSpendBudgetGuard` — the pre-spend guard: given a request
 *      amount, the available budget, the enforcement mode and the watch
 *      utilisation threshold, returns OK | WATCH | WARN | BLOCK | NO_BUDGET
 *      plus the action a caller must take.
 *
 *  Arithmetic is Decimal.js ROUND_HALF_UP. A zero denominator is `null`, never
 *  Infinity. Every helper is pure so it can be unit-tested without a database.
 * ============================================================================
 */

import { Decimal, money, toDecimal } from '@/lib/money';

// ---------------------------------------------------------------------------
//  Vocabulary
// ---------------------------------------------------------------------------

export type SpreadMethod =
  | 'EVEN_12'
  | 'GUM_SEASONAL_CURVE'
  | 'PRIOR_YEAR_ACTUALS'
  | 'MANUAL'
  | 'DRIVER_BASED'
  | 'FRONT_LOADED'
  | 'BACK_LOADED';

export type EnforcementMode = 'ADVISORY_WARNING' | 'SOFT_BLOCK_REQUIRES_CFO_OVERRIDE' | 'STRICT_HARD_CAP';

export type PreSpendGuardStatus = 'OK' | 'WATCH' | 'WARN' | 'BLOCK' | 'NO_BUDGET';

// ---------------------------------------------------------------------------
//  12-month spread
// ---------------------------------------------------------------------------

/**
 * The gum-arabic harvest curve: weights across Jan..Dec.
 *
 * The Nigerian gum harvest peaks November–February (the dry-season tapping
 * window) and thins out through the rains in June–August. The curve is
 * normalised in `spread` so it does not matter that the raw weights do not sum
 * to 1.
 */
export const GUM_SEASONAL_CURVE: readonly number[] = [
  0.14, // Jan — late harvest, tail of the dry season
  0.11, // Feb
  0.09, // Mar
  0.07, // Apr
  0.06, // May
  0.04, // Jun — rains begin
  0.03, // Jul — thinnest month
  0.04, // Aug
  0.07, // Sep — harvest resumes
  0.10, // Oct
  0.13, // Nov — peak tapping
  0.12, // Dec
];

/** Front-loaded: heavy in the first months. Normalised in `spread`. */
export const FRONT_LOADED_CURVE: readonly number[] = [0.16, 0.14, 0.12, 0.10, 0.09, 0.08, 0.07, 0.06, 0.05, 0.05, 0.04, 0.04];
/** Back-loaded: heavy in the last months. Normalised in `spread`. */
export const BACK_LOADED_CURVE: readonly number[] = [...FRONT_LOADED_CURVE].reverse();

export interface MonthlySpreadResult {
  /** Exactly 12 amounts, in NGN, MONEY scale (2 dp). */
  months: Decimal[];
  /** The sum of `months` — proven equal to the rounded annual amount. */
  total: Decimal;
  /** The final-month kobo plug that forced the total to close. */
  plug: Decimal;
  method: SpreadMethod;
}

/**
 * Normalise a raw weight curve so it sums to 1, then split `annual` across the
 * 12 months at MONEY scale with a deterministic `ROUND_HALF_UP` and a plug on
 * December that absorbs any rounding drift.
 *
 * The invariant — enforced below and asserted in the test suite — is
 * `sum(months) === annual.toDecimalPlaces(2)`. It holds for every annual,
 * positive, negative or zero, and for every curve.
 */
export function spreadAnnualAccountBudget(annual: Decimal | string | number, method: SpreadMethod, customWeights?: readonly number[]): MonthlySpreadResult {
  const target = money(annual); // 2 dp, ROUND_HALF_UP
  const weights = weightsFor(method, customWeights);
  const weightTotal = weights.reduce((s, w) => s + w, 0);
  if (weightTotal <= 0) {
    // A degenerate curve cannot spread — fall back to an even split rather than
    // divide by zero and produce NaN in a budget line.
    return spreadAnnualAccountBudget(annual, 'EVEN_12');
  }

  const months: Decimal[] = [];
  let running = Decimal(0);
  for (let i = 0; i < 12; i += 1) {
    // The final month takes the residual, so it is computed after the other 11.
    if (i === 11) break;
    const share = target.times(weights[i]! / weightTotal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    months.push(share);
    running = running.plus(share);
  }
  const finalMonth = target.minus(running).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const plug = finalMonth.minus(target.times(weights[11]! / weightTotal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
  months.push(finalMonth);

  return { months, total: running.plus(finalMonth), plug, method };
}

function weightsFor(method: SpreadMethod, custom?: readonly number[]): readonly number[] {
  switch (method) {
    case 'GUM_SEASONAL_CURVE':
      return GUM_SEASONAL_CURVE;
    case 'FRONT_LOADED':
      return FRONT_LOADED_CURVE;
    case 'BACK_LOADED':
      return BACK_LOADED_CURVE;
    case 'PRIOR_YEAR_ACTUALS':
    case 'MANUAL':
    case 'DRIVER_BASED':
      return custom && custom.length === 12 ? custom : EVEN_WEIGHTS;
    case 'EVEN_12':
    default:
      return EVEN_WEIGHTS;
  }
}

const EVEN_WEIGHTS: readonly number[] = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];

// ---------------------------------------------------------------------------
//  Driver → budget line compilation
// ---------------------------------------------------------------------------

/**
 * The canonical driver → GL mapping.
 *
 * Each driver compiles its quantity × rate into ONE GL account. The codes are
 * the live chart of accounts (verified against `gl_accounts`): 4110 export gum
 * sales, 5110 export COGS, 5120 export freight, 6110 admin staff costs, 4130
 * egg sales, 4140 bird & manure, 5130 poultry COGS.
 */
export interface DriverCompilationRule {
  driverKey: string;
  label: string;
  /** The GL account code this driver's value lands on. */
  glAccountCode: string;
  /** The division the compiled line belongs to. */
  division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  /** The sign the driver contributes: revenue is positive, a cost is positive spend. */
  accountSide: 'REVENUE' | 'COST';
  /** How the driver's money is derived from quantity and rate. */
  kind: 'QTY_X_RATE' | 'RATE_ONLY';
}

export const DRIVER_COMPILATION_RULES: readonly DriverCompilationRule[] = [
  { driverKey: 'FOB_CONTAINER', label: 'FOB Containers (gum arabic)', glAccountCode: '4110', division: 'AGRO_EXPORT', accountSide: 'REVENUE', kind: 'QTY_X_RATE' },
  { driverKey: 'GUM_EXPORT_COGS', label: 'Gum export cost of goods', glAccountCode: '5110', division: 'AGRO_EXPORT', accountSide: 'COST', kind: 'QTY_X_RATE' },
  { driverKey: 'FREIGHT_CONTAINER', label: 'Export freight & logistics', glAccountCode: '5120', division: 'AGRO_EXPORT', accountSide: 'COST', kind: 'QTY_X_RATE' },
  { driverKey: 'HEN_DAY', label: 'Layer hen-days', glAccountCode: '5130', division: 'POULTRY_FARM', accountSide: 'COST', kind: 'QTY_X_RATE' },
  { driverKey: 'EGG_CRATE', label: 'Egg crates sold', glAccountCode: '4130', division: 'POULTRY_FARM', accountSide: 'REVENUE', kind: 'QTY_X_RATE' },
  { driverKey: 'BIRD_SALE', label: 'Spent-hen & manure sales', glAccountCode: '4140', division: 'POULTRY_FARM', accountSide: 'REVENUE', kind: 'QTY_X_RATE' },
  { driverKey: 'WORKFORCE_HEADCOUNT', label: 'Administrative workforce', glAccountCode: '6110', division: 'CORPORATE_HQ', accountSide: 'COST', kind: 'QTY_X_RATE' },
  { driverKey: 'MILLING_TONNE', label: 'Raw gum milled (tonnes)', glAccountCode: '5110', division: 'AGRO_EXPORT', accountSide: 'COST', kind: 'QTY_X_RATE' },
];

export interface OperationalDriverInput {
  driverKey: string;
  driverQuantity: Decimal | string | number;
  rateNgn: Decimal | string | number;
  division?: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  glAccountCode?: string | null;
  glAccountId?: string | null;
}

export interface CompiledBudgetLine {
  glAccountCode: string;
  division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  annualAmountNgn: Decimal;
  accountSide: 'REVENUE' | 'COST';
  /** The drivers that rolled into this line, for the drill-down. */
  driverKeys: string[];
}

/**
 * Compile the operational driver layer into annual GL budget lines.
 *
 * A driver whose key has no rule is skipped (not invented), and a driver with
 * a zero quantity compiles to a zero line which is dropped. Multiple drivers
 * that land on the same (glAccountCode, division) are summed.
 */
export function compileOperationalDriversToBudgetLines(drivers: readonly OperationalDriverInput[]): CompiledBudgetLine[] {
  const accumulator = new Map<string, { rule: DriverCompilationRule; amount: Decimal; keys: string[] }>();

  for (const d of drivers) {
    const rule = DRIVER_COMPILATION_RULES.find((r) => r.driverKey === d.driverKey);
    if (!rule) continue;
    const code = d.glAccountCode || rule.glAccountCode;
    const division = d.division ?? rule.division;
    const quantity = toDecimal(d.driverQuantity);
    const rate = toDecimal(d.rateNgn);
    const amount = rule.kind === 'RATE_ONLY' ? rate : quantity.times(rate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (amount.isZero()) continue;

    const key = `${code}|${division}`;
    const existing = accumulator.get(key);
    if (existing) {
      existing.amount = existing.amount.plus(amount);
      existing.keys.push(d.driverKey);
    } else {
      accumulator.set(key, { rule: { ...rule, glAccountCode: code, division }, amount, keys: [d.driverKey] });
    }
  }

  return [...accumulator.values()]
    .map((a) => ({
      glAccountCode: a.rule.glAccountCode,
      division: a.rule.division,
      annualAmountNgn: a.amount.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      accountSide: a.rule.accountSide,
      driverKeys: a.keys,
    }))
    .sort((a, b) => a.glAccountCode.localeCompare(b.glAccountCode) || a.division.localeCompare(b.division));
}

/**
 * The canonical account-code map the budget compiler writes to. Exported so
 * the UI and the test suite can name the same set without duplicating it.
 */
export const BUDGET_COMPILE_ACCOUNT_CODES = {
  EXPORT_REVENUE: '4110',
  EXPORT_COGS: '5110',
  EXPORT_FREIGHT: '5120',
  ADMIN_STAFF_COSTS: '6110',
  EGG_REVENUE: '4130',
  BIRD_MANURE_REVENUE: '4140',
  POULTRY_COGS: '5130',
} as const;

// ---------------------------------------------------------------------------
//  Prior-year prefill
// ---------------------------------------------------------------------------

export interface PriorYearActualRow {
  glAccountCode: string;
  glAccountId: string;
  division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  /** Prior-year SIGNED actual in NGN: revenue positive, cost positive spend. */
  priorYearActualNgn: Decimal | string | number;
}

export interface PrefillLine {
  glAccountId: string;
  glAccountCode: string;
  division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  priorYearActualNgn: Decimal;
  inflationEscalationPct: Decimal;
  proposedAnnualNgn: Decimal;
}

/**
 * Prefill a draft budget from last year's actuals escalated by the planning
 * inflation rate.
 *
 * An empty result is a legitimate answer: with no prior-year postings the
 * prefill returns `[]` and the UI says "no prior-year actuals to prefill from"
 * rather than inventing a number. A negative (credit) actual is carried
 * through as-is so a refund is not turned into an expense.
 */
export function prefillBudgetFromPriorYearActuals(
  rows: readonly PriorYearActualRow[],
  inflationEscalationPct: Decimal | string | number,
): PrefillLine[] {
  const inflation = toDecimal(inflationEscalationPct);
  const factor = Decimal(1).plus(inflation.div(100));
  const out: PrefillLine[] = [];
  for (const r of rows) {
    const actual = toDecimal(r.priorYearActualNgn);
    if (actual.isZero()) continue;
    out.push({
      glAccountId: r.glAccountId,
      glAccountCode: r.glAccountCode,
      division: r.division,
      priorYearActualNgn: actual.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      inflationEscalationPct: inflation,
      proposedAnnualNgn: actual.times(factor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    });
  }
  return out.sort((a, b) => a.glAccountCode.localeCompare(b.glAccountCode) || a.division.localeCompare(b.division));
}

// ---------------------------------------------------------------------------
//  Comprehensive budget variance (with encumbrances + flex split)
// ---------------------------------------------------------------------------

export interface BudgetVarianceLineInput {
  glAccountCode: string;
  glAccountName: string;
  glAccountType: string;
  division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  /** The live budget amount for the scope (revised, i.e. after virements). */
  budgetNgn: Decimal | string | number;
  /** Actual posted spend/revenue in the scope to date. */
  actualNgn: Decimal | string | number;
  /** Committed-but-unspent: approved POs, unbilled commitments. */
  encumbranceNgn?: Decimal | string | number;
  /** Prior-year actual for a flex/volume comparison, if available. */
  priorYearActualNgn?: Decimal | string | number | null;
  /** Units produced/sold in the scope this year (for the volume split). */
  actualVolume?: Decimal | string | number | null;
  /** Budgeted units for the scope (for the volume split). */
  budgetVolume?: Decimal | string | number | null;
}

export interface BudgetVarianceLine {
  glAccountCode: string;
  glAccountName: string;
  glAccountType: string;
  division: string;
  budgetNgn: Decimal;
  actualNgn: Decimal;
  encumbranceNgn: Decimal;
  /** Budget − (actual + encumbrance). A positive number is UNDER budget. */
  availableNgn: Decimal;
  /** actual + encumbrance as a % of budget; null on a zero budget (NO_BASELINE). */
  utilizationPct: Decimal | null;
  /** actual − budget. Signed: positive = overspend for a cost, over-recovery for revenue. */
  varianceNgn: Decimal;
  variancePct: Decimal | null;
  /** Volume component of the variance: (actualVolume − budgetVolume) × budgetRate. */
  flexVolumeVarianceNgn: Decimal | null;
  /** Spend component of the variance: variance − volume component. */
  flexSpendingVarianceNgn: Decimal | null;
  status: 'UNDER' | 'ON' | 'OVER' | 'NO_BUDGET';
}

export interface ComprehensiveBudgetVariance {
  lines: BudgetVarianceLine[];
  totals: {
    budgetNgn: Decimal;
    actualNgn: Decimal;
    encumbranceNgn: Decimal;
    availableNgn: Decimal;
    varianceNgn: Decimal;
    utilizationPct: Decimal | null;
  };
  /** Any line whose utilisation exceeds 100% of budget. */
  overBudgetLines: number;
}

/**
 * Compute the comprehensive budget-vs-actual variance, including commitments
 * (encumbrances) and, where volume data exists, a flex split of the variance
 * into its volume and spending components:
 *
 *   budget rate per unit   = budget ÷ budget volume
 *   volume variance        = (actual volume − budget volume) × budget rate
 *   spending variance      = total variance − volume variance
 *
 * Every percentage is `null` on a zero denominator (NO_BASELINE), never
 * infinitely large and never NaN.
 */
export function computeComprehensiveBudgetVariance(lines: readonly BudgetVarianceLineInput[]): ComprehensiveBudgetVariance {
  const out: BudgetVarianceLine[] = [];
  let totalBudget = Decimal(0);
  let totalActual = Decimal(0);
  let totalEncumbrance = Decimal(0);
  let overBudgetLines = 0;

  for (const l of lines) {
    const budget = money(l.budgetNgn);
    const actual = money(l.actualNgn);
    const encumbrance = money(l.encumbranceNgn ?? 0);
    const available = budget.minus(actual).minus(encumbrance);
    const committed = actual.plus(encumbrance);
    const utilizationPct = budget.isZero() ? null : committed.div(budget).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
    const variance = actual.minus(budget);
    const variancePct = budget.isZero() ? null : variance.div(budget).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);

    let flexVolumeVarianceNgn: Decimal | null = null;
    let flexSpendingVarianceNgn: Decimal | null = null;
    if (l.actualVolume !== null && l.actualVolume !== undefined && l.budgetVolume !== null && l.budgetVolume !== undefined) {
      const actualVolume = toDecimal(l.actualVolume);
      const budgetVolume = toDecimal(l.budgetVolume);
      if (!budgetVolume.isZero()) {
        const budgetRate = budget.div(budgetVolume);
        flexVolumeVarianceNgn = actualVolume.minus(budgetVolume).times(budgetRate).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        flexSpendingVarianceNgn = variance.minus(flexVolumeVarianceNgn).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      }
    }

    if (budget.isZero()) {
      out.push({
        glAccountCode: l.glAccountCode,
        glAccountName: l.glAccountName,
        glAccountType: l.glAccountType,
        division: l.division,
        budgetNgn: budget,
        actualNgn: actual,
        encumbranceNgn: encumbrance,
        availableNgn: available,
        utilizationPct: null,
        varianceNgn: variance,
        variancePct: null,
        flexVolumeVarianceNgn,
        flexSpendingVarianceNgn,
        status: 'NO_BUDGET',
      });
      totalBudget = totalBudget.plus(budget);
      totalActual = totalActual.plus(actual);
      totalEncumbrance = totalEncumbrance.plus(encumbrance);
      continue;
    }

    const over = committed.gt(budget);
    if (over) overBudgetLines += 1;
    const status: BudgetVarianceLine['status'] = over ? 'OVER' : committed.eq(budget) ? 'ON' : 'UNDER';

    out.push({
      glAccountCode: l.glAccountCode,
      glAccountName: l.glAccountName,
      glAccountType: l.glAccountType,
      division: l.division,
      budgetNgn: budget,
      actualNgn: actual,
      encumbranceNgn: encumbrance,
      availableNgn: available,
      utilizationPct,
      varianceNgn: variance,
      variancePct,
      flexVolumeVarianceNgn,
      flexSpendingVarianceNgn,
      status,
    });
    totalBudget = totalBudget.plus(budget);
    totalActual = totalActual.plus(actual);
    totalEncumbrance = totalEncumbrance.plus(encumbrance);
  }

  const totalCommitted = totalActual.plus(totalEncumbrance);
  return {
    lines: out.sort((a, b) => a.glAccountCode.localeCompare(b.glAccountCode) || a.division.localeCompare(b.division)),
    totals: {
      budgetNgn: totalBudget,
      actualNgn: totalActual,
      encumbranceNgn: totalEncumbrance,
      availableNgn: totalBudget.minus(totalCommitted),
      varianceNgn: totalActual.minus(totalBudget),
      utilizationPct: totalBudget.isZero() ? null : totalCommitted.div(totalBudget).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP),
    },
    overBudgetLines,
  };
}

// ---------------------------------------------------------------------------
//  Pre-spend budget guard
// ---------------------------------------------------------------------------

export interface PreSpendGuardInput {
  /** The requested spend amount (NGN). */
  requestedAmountNgn: Decimal | string | number;
  /** The live budget for the line/account/period. */
  budgetNgn: Decimal | string | number;
  /** Already-spent in the scope. */
  actualToDateNgn?: Decimal | string | number;
  /** Already-committed (encumbrances) in the scope. */
  encumbranceToDateNgn?: Decimal | string | number;
  /** The enforcing budget header's mode. */
  enforcementMode: EnforcementMode;
  /** Utilisation % at which WATCH begins (0–200). */
  watchUtilizationPct?: Decimal | string | number;
  /** TRUE when the caller holds a CFO/DIRECTOR override for this spend. */
  cfoOverrideGranted?: boolean;
}

export interface PreSpendGuardResult {
  status: PreSpendGuardStatus;
  enforcementMode: EnforcementMode;
  requestedAmountNgn: Decimal;
  availableBeforeNgn: Decimal;
  utilizationAfterPct: Decimal | null;
  /** Whether the caller may proceed right now. */
  allow: boolean;
  /** Whether a CFO override is what would unblock it. */
  requiresCfoOverride: boolean;
  /** A human sentence the UI can show verbatim. */
  message: string;
}

/**
 * Evaluate the pre-spend guard for a single request.
 *
 * The guard is the point where a budget stops being a report and starts being
 * a control:
 *
 *   · The budget's `enforcementMode` decides what a breach means:
 *       ADVISORY_WARNING              — over budget is a warning only.
 *       SOFT_BLOCK_REQUIRES_CFO_OVERRIDE — over budget is blocked unless a
 *                                          CFO override was granted.
 *       STRICT_HARD_CAP               — over budget is always blocked.
 *   · Crossing `watchUtilizationPct` (default 85%) raises WATCH before the
 *     budget is exhausted.
 *   · A zero budget with a positive request is NO_BUDGET — a structured
 *     "there is no budget for this" rather than a misleading 100%.
 *
 * Over budget = (actual + encumbrance + request) > budget.
 */
export function evaluatePreSpendBudgetGuard(input: PreSpendGuardInput): PreSpendGuardResult {
  const requested = money(input.requestedAmountNgn);
  const budget = money(input.budgetNgn);
  const actual = money(input.actualToDateNgn ?? 0);
  const encumbrance = money(input.encumbranceToDateNgn ?? 0);
  const watch = toDecimal(input.watchUtilizationPct ?? 85);
  const committedBefore = actual.plus(encumbrance);
  const availableBefore = budget.minus(committedBefore);
  const committedAfter = committedBefore.plus(requested);
  const utilizationAfterPct = budget.isZero() ? null : committedAfter.div(budget).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);

  // No budget at all and a real request — NO_BUDGET.
  if (budget.isZero() && requested.gt(0)) {
    return {
      status: 'NO_BUDGET',
      enforcementMode: input.enforcementMode,
      requestedAmountNgn: requested,
      availableBeforeNgn: availableBefore,
      utilizationAfterPct: null,
      allow: false,
      requiresCfoOverride: input.enforcementMode === 'SOFT_BLOCK_REQUIRES_CFO_OVERRIDE',
      message: 'No budget has been set for this line — the request cannot be charged to a budget.',
    };
  }

  const overBudget = committedAfter.gt(budget);

  if (overBudget) {
    if (input.enforcementMode === 'STRICT_HARD_CAP') {
      return {
        status: 'BLOCK',
        enforcementMode: input.enforcementMode,
        requestedAmountNgn: requested,
        availableBeforeNgn: availableBefore,
        utilizationAfterPct,
        allow: false,
        requiresCfoOverride: false,
        message: `This budget is a hard cap — the request would exceed it with no override available. Available: ${formatNgn(availableBefore)}.`,
      };
    }
    if (input.enforcementMode === 'SOFT_BLOCK_REQUIRES_CFO_OVERRIDE') {
      if (input.cfoOverrideGranted) {
        return {
          status: 'WARN',
          enforcementMode: input.enforcementMode,
          requestedAmountNgn: requested,
          availableBeforeNgn: availableBefore,
          utilizationAfterPct,
          allow: true,
          requiresCfoOverride: false,
          message: `Over budget — allowed under the CFO override on file. Available: ${formatNgn(availableBefore)}.`,
        };
      }
      return {
        status: 'BLOCK',
        enforcementMode: input.enforcementMode,
        requestedAmountNgn: requested,
        availableBeforeNgn: availableBefore,
        utilizationAfterPct,
        allow: false,
        requiresCfoOverride: true,
        message: `This request exceeds the budget. A CFO override is required. Available: ${formatNgn(availableBefore)}.`,
      };
    }
    // ADVISORY_WARNING — allow, but warn loudly.
    return {
      status: 'WARN',
      enforcementMode: input.enforcementMode,
      requestedAmountNgn: requested,
      availableBeforeNgn: availableBefore,
      utilizationAfterPct,
      allow: true,
      requiresCfoOverride: false,
      message: `This request exceeds the budget — recorded as an advisory overrun. Available: ${formatNgn(availableBefore)}.`,
    };
  }

  // Within budget — but are we past the watch threshold?
  if (utilizationAfterPct !== null && utilizationAfterPct.gte(watch)) {
    return {
      status: 'WATCH',
      enforcementMode: input.enforcementMode,
      requestedAmountNgn: requested,
      availableBeforeNgn: availableBefore,
      utilizationAfterPct,
      allow: true,
      requiresCfoOverride: false,
      message: `This request takes the budget to ${utilizationAfterPct.toFixed(1)}% utilisation — past the watch threshold.`,
    };
  }

  return {
    status: 'OK',
    enforcementMode: input.enforcementMode,
    requestedAmountNgn: requested,
    availableBeforeNgn: availableBefore,
    utilizationAfterPct,
    allow: true,
    requiresCfoOverride: false,
    message: `Within budget. ${formatNgn(availableBefore)} available before this request.`,
  };
}

function formatNgn(value: Decimal): string {
  return `₦${money(value).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
}

// ---------------------------------------------------------------------------
//  Budget .xlsx template shape (consumed by the template + importer routes)
// ---------------------------------------------------------------------------

/**
 * The canonical columns of the budget upload template. The importer reads
 * these headers by name — it does not rely on column position — so a
 * re-ordered export still imports.
 */
export const BUDGET_TEMPLATE_COLUMNS = [
  'GL Account Code',
  'GL Account Name',
  'Division',
  'Fiscal Period (YYYY-MM)',
  'Annual Budget (NGN)',
  'Spread Method',
  'Notes',
] as const;

export type BudgetTemplateColumn = (typeof BUDGET_TEMPLATE_COLUMNS)[number];

export interface BudgetUploadRow {
  glAccountCode: string;
  fiscalPeriodCode: string;
  amountNgn: Decimal;
  division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';
  notes: string | null;
}

export interface BudgetUploadParseResult {
  rows: BudgetUploadRow[];
  errors: Array<{ excelRow: number; message: string }>;
}

/**
 * Parse rows from the budget upload template into budget-line candidates.
 *
 * `rawRows` is the sheet's cell values in row order, header row included. The
 * importer is deliberately strict on shape and forgiving on formatting: a
 * missing header is an error (so a reordered file cannot silently zero a
 * budget), an unreadable amount is reported by Excel row number (never
 * dropped), and a currency-formatted string is stripped of ₦/commas before
 * parsing.
 */
export function parseBudgetUploadRows(rawRows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): BudgetUploadParseResult {
  const rows: BudgetUploadRow[] = [];
  const errors: Array<{ excelRow: number; message: string }> = [];
  if (rawRows.length === 0) return { rows, errors: [{ excelRow: 1, message: 'The workbook has no rows.' }] };

  const header = (rawRows[0] ?? []).map((c) => String(c ?? '').trim().toLowerCase());
  const col = (name: string): number => header.indexOf(name.toLowerCase());
  const cCode = col('GL Account Code');
  const cPeriod = col('Fiscal Period (YYYY-MM)');
  const cAmount = col('Annual Budget (NGN)');
  const cDivision = col('Division');
  const cNotes = col('Notes');
  if (cCode < 0 || cPeriod < 0 || cAmount < 0) {
    errors.push({ excelRow: 1, message: 'The header row is missing one of: GL Account Code, Fiscal Period (YYYY-MM), Annual Budget (NGN).' });
    return { rows, errors };
  }

  for (let i = 1; i < rawRows.length; i += 1) {
    const r = rawRows[i] ?? [];
    const excelRow = i + 1;
    const code = String(r[cCode] ?? '').trim();
    const period = String(r[cPeriod] ?? '').trim();
    const rawAmount = r[cAmount];
    const divisionRaw = cDivision >= 0 ? String(r[cDivision] ?? '').trim().toUpperCase() : 'CORPORATE_HQ';
    const notes = cNotes >= 0 ? String(r[cNotes] ?? '').trim() || null : null;
    if (!code && !period && (rawAmount === null || rawAmount === undefined || String(rawAmount).trim() === '')) continue; // blank trailing row
    if (!/^[0-9]{4}$/.test(code)) { errors.push({ excelRow, message: `"${code}" is not a 4-digit GL account code.` }); continue; }
    if (!/^[0-9]{4}-[0-9]{2}$/.test(period)) { errors.push({ excelRow, message: `"${period}" is not a YYYY-MM fiscal period.` }); continue; }
    const cleaned = typeof rawAmount === 'number' ? String(rawAmount) : String(rawAmount ?? '').replace(/[₦,\s]/g, '');
    if (cleaned === '' || !/^-?[0-9]+(\.[0-9]+)?$/.test(cleaned)) { errors.push({ excelRow, message: `"${rawAmount ?? ''}" is not a readable amount.` }); continue; }
    const division = (['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'].includes(divisionRaw) ? divisionRaw : 'CORPORATE_HQ') as BudgetUploadRow['division'];
    rows.push({ glAccountCode: code, fiscalPeriodCode: period, amountNgn: money(cleaned), division, notes });
  }
  return { rows, errors };
}

/** Format a Decimal as a plain money string for export cells. */
export function moneyCell(value: Decimal | null): string {
  if (value === null) return '—';
  return value.toFixed(2);
}
