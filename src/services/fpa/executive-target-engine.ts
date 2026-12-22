/**
 * ============================================================================
 *  EXECUTIVE TARGET-SETTING ENGINE
 *  ---------------------------------------------------------------------------
 *  The single source of truth for "what number are we being measured against?"
 *
 *  Before this module the executive dashboards compared against a hardcoded
 *  fallback living inside `cfo-executive-analytics.ts`. That meant a Director
 *  editing a target on the governance page changed a row that the dashboard
 *  never read. This engine closes that loop:
 *
 *    · `getActiveExecutiveTargets` resolves the governing plan for a scope and
 *      returns its KPI rows in the exact shape the dashboards already consume
 *      (`BoardTargetRow`), so wiring is a swap of the loader — nothing else.
 *    · `computeWeightedAttainment` scores the resolved targets against observed
 *      actuals on a 0–100%+ scale, weighted by `scorecardWeight`.
 *    · `computeBudgetImpliedTargets` DERIVES the financially-implied target for
 *      each financial metric straight from the approved budget — so the target
 *      set and the budget cannot silently drift.
 *    · `detectTargetBudgetMismatches` names the drift when it exists: a margin
 *      gap above 1.5pp or a yield gap above 2.0pp is a mismatch a human must
 *      see, not a rounding difference.
 *    · `syncTargetsFromBudgetAction`'s pure half (`buildBudgetSyncRevisions`)
 *      produces the revision rows the action writes.
 *
 *  Arithmetic is Decimal.js ROUND_HALF_UP. A zero denominator is NEVER
 *  Infinity: every ratio helper returns `{ pct: null, status: 'NO_BASELINE' }`
 *  and the UI renders an em dash.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, roundTo, toDecimal } from '@/lib/money';
import {
  BOARD_METRICS,
  boardMetricDefinition,
  type BoardTargetRow,
  type KpiDirection,
  type KpiUnit,
} from '@/services/analytics/board-targets-engine';
import type { BusinessDivision, ExecutiveTargetPlanStatus } from '@/generated/prisma/enums';

// ---------------------------------------------------------------------------
//  Vocabulary
// ---------------------------------------------------------------------------

export type NoBaselineStatus = 'NO_BASELINE';

/**
 * Result of a ratio computation whose denominator can be zero.
 *
 * `pct: null` + `status: 'NO_BASELINE'` — NEVER `Infinity`, NEVER `NaN`, NEVER
 * a fabricated `0`. A zero revenue base means the margin is undefined, not 0%.
 */
export interface RatioResult {
  pct: Decimal | null;
  status: 'OK' | NoBaselineStatus;
}

/** A ratio with `ROUND_HALF_UP` to one decimal place; NO_BASELINE on zero. */
export function safeRatioPct(numerator: Decimal, denominator: Decimal): RatioResult {
  if (denominator.isZero()) return { pct: null, status: 'NO_BASELINE' };
  const pct = numerator.div(denominator).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
  return { pct, status: 'OK' };
}

/**
 * A ratio already in percentage points (no ×100) — e.g. a utilisation rate
 * where both sides are already percentages. Same zero-denominator contract.
 */
export function safeDivide(numerator: Decimal, denominator: Decimal, decimals = 4): Decimal | null {
  if (denominator.isZero()) return null;
  return numerator.div(denominator).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP);
}

// ---------------------------------------------------------------------------
//  Plan shape
// ---------------------------------------------------------------------------

export interface ExecutiveTargetPlanRow {
  id: string;
  planRef: string;
  name: string;
  fiscalYear: number;
  divisionScope: BusinessDivision | null;
  status: ExecutiveTargetPlanStatus;
  boardResolutionRef: string;
  mandateNarrative: string | null;
  linkedBudgetHeaderId: string | null;
  autoSyncFinancialTargets: boolean;
  parentBaselinePlanId: string | null;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  notes: string | null;
  version: number;
  createdById: string;
  submittedById: string | null;
  submittedAt: Date | null;
  approvedById: string | null;
  approvedAt: Date | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ExecutiveTargetScopeRequest {
  division?: BusinessDivision | null;
  farmSiteId?: string | null;
  fiscalYear?: number | null;
}

// ---------------------------------------------------------------------------
//  Plan resolution
// ---------------------------------------------------------------------------

/**
 * The governing plan for a scope, or null when none is ACTIVE_APPROVED.
 *
 * Precedence: a division-scoped active plan beats a group-wide active plan for
 * a division request. A fiscal-year-specific plan beats an evergreen one.
 * There can be at most ONE ACTIVE_APPROVED plan per (fiscal_year,
 * division_scope) — the partial unique index `uq_exec_target_plans_active_scope`
 * makes that a database invariant, not a query convention.
 */
export async function getActivePlan(scope: ExecutiveTargetScopeRequest = {}): Promise<ExecutiveTargetPlanRow | null> {
  const division = scope.division ?? null;
  const fiscalYear = scope.fiscalYear ?? new Date().getUTCFullYear();

  const plans = await db.executiveTargetPlan.findMany({
    where: {
      status: 'ACTIVE_APPROVED',
      fiscalYear,
      OR: division === null ? [{ divisionScope: null }, { divisionScope: { not: null } }] : [{ divisionScope: division }, { divisionScope: null }],
    },
  });

  if (plans.length === 0) return null;

  // Division-specific beats group-wide when the caller asked for a division.
  // For a consolidated request (division null), a group-wide plan beats a
  // division plan (the division plan is the more specific row, but the group
  // request wants the group envelope first — its KPI rows still carry the
  // division scope on each metric).
  const score = (p: (typeof plans)[number]): number => {
    const divisionMatch = p.divisionScope === null ? (division === null ? 2 : 1) : p.divisionScope === division ? 3 : 0;
    if (divisionMatch === 0) return 0;
    return divisionMatch;
  };
  let best: (typeof plans)[number] | null = null;
  let bestScore = 0;
  for (const p of plans) {
    const s = score(p);
    if (s > bestScore) {
      best = p;
      bestScore = s;
    }
  }
  return (best as unknown as ExecutiveTargetPlanRow) ?? null;
}

export interface ActiveTargetsBundle {
  plan: ExecutiveTargetPlanRow | null;
  /** The KPI rows the dashboards consume — same shape as `BoardTargetRow`. */
  targets: BoardTargetRow[];
  /** TRUE when a governing plan was found; FALSE means the caller should fall back to evergreen rows. */
  governedByPlan: boolean;
}

/**
 * Load the effective executive targets for a scope.
 *
 *   · When an ACTIVE_APPROVED plan exists for the scope, the returned targets
 *     are that plan's KPI rows ONLY — the plan governs, and a metric the plan
 *     did not set is simply absent (the evaluator renders NO_DATA, never a
 *     hardcoded fallback).
 *   · When NO plan exists at all (a fresh database, before the first plan is
 *     activated), the evergreen `board_kpi_targets` rows are returned so the
 *     dashboards are not blank on day one. `governedByPlan: false` tells the
 *     caller this is the seed, not an executive decision.
 *
 * This is the function that replaces the hardcoded target fallback: a Director
 * editing a target on /dashboard/executive/targets takes effect HERE, on the
 * next render, on every card, ribbon, reference line and breach badge.
 */
export async function getActiveExecutiveTargets(
  scope: ExecutiveTargetScopeRequest = {},
): Promise<ActiveTargetsBundle> {
  const plan = await getActivePlan(scope);

  if (plan) {
    const rows = await db.boardKpiTarget.findMany({
      where: { planId: plan.id, isActive: true },
      orderBy: [{ category: 'asc' }, { metricKey: 'asc' }, { division: 'asc' }, { farmSiteId: 'asc' }, { fiscalYear: 'asc' }],
    });
    return { plan, targets: rows as unknown as BoardTargetRow[], governedByPlan: true };
  }

  const evergreen = await db.boardKpiTarget.findMany({
    where: { isActive: true, planId: null },
    orderBy: [{ category: 'asc' }, { metricKey: 'asc' }, { division: 'asc' }, { farmSiteId: 'asc' }, { fiscalYear: 'asc' }],
  });
  return { plan: null, targets: evergreen as unknown as BoardTargetRow[], governedByPlan: false };
}

// ---------------------------------------------------------------------------
//  Weighted attainment (0–100%+, weighted by scorecardWeight)
// ---------------------------------------------------------------------------

export interface AttainmentInput {
  metricKey: string;
  /** The observed actual, or null when there is no data for the period. */
  actual: Decimal | string | number | null;
  /** The governing target row, or null when the metric has no target set. */
  target: BoardTargetRow | null;
  /** Optional override weight; falls back to the row's `scorecardWeight`. */
  weight?: number | string | Decimal | null;
}

export interface AttainmentLine {
  metricKey: string;
  label: string;
  weight: Decimal;
  /** 0–100%+ attainment for this metric; null when there is no data or no target. */
  attainmentPct: Decimal | null;
  status: 'ON_TARGET' | 'WATCH' | 'BREACH' | 'NO_DATA' | 'NO_TARGET';
  actual: Decimal | null;
  targetValue: Decimal | null;
  direction: KpiDirection | null;
  unit: KpiUnit | null;
}

export interface WeightedAttainment {
  /** Weighted average attainment, 0–100%+; null when no line is scorable. */
  pct: Decimal | null;
  status: 'OK' | NoBaselineStatus;
  lines: AttainmentLine[];
  /** Sum of weights actually used in the average. */
  totalWeight: Decimal;
  onTarget: number;
  watch: number;
  breach: number;
  noData: number;
}

/**
 * Score one metric's actual against its target.
 *
 * Attainment is capped from BELOW at 0 and allowed ABOVE 100 (over-delivery is
 * real and should show). For a LOWER_IS_BETTER metric the ratio inverts:
 * attainment = target / actual (a DSO of 30 against a target of 45 is 150%).
 * For HIGHER_IS_BETTER, attainment = actual / target.
 *
 * A zero target or zero actual on the denominator yields NO_DATA — never
 * Infinity.
 */
export function attainmentFor(
  actual: Decimal,
  targetValue: Decimal,
  direction: KpiDirection,
): Decimal | null {
  if (direction === 'TARGET_BAND') return null; // banded metrics are scored by the evaluator, not by a ratio.
  if (direction === 'HIGHER_IS_BETTER') {
    if (targetValue.isZero()) return null;
    return actual.div(targetValue).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
  }
  // LOWER_IS_BETTER
  if (actual.isZero()) return null;
  return targetValue.div(actual).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
}

/**
 * Compute the weighted attainment of a target set against observed actuals.
 *
 * Weights come from `scorecardWeight` (falling back to the per-line override).
 * A line with no data or no target is EXCLUDED from the average and counted in
 * `noData` — never scored as 0%, which would punish the business for a data
 * gap rather than a miss.
 */
export function computeWeightedAttainment(lines: readonly AttainmentInput[]): WeightedAttainment {
  const out: AttainmentLine[] = [];
  let weightedSum = Decimal(0);
  let totalWeight = Decimal(0);
  let onTarget = 0;
  let watch = 0;
  let breach = 0;
  let noData = 0;

  for (const line of lines) {
    const def = boardMetricDefinition(line.metricKey);
    const row = line.target;
    const weight = toDecimal(
      line.weight ?? (row as unknown as { scorecardWeight?: Decimal | string | number } | null)?.scorecardWeight ?? 0,
    );
    const actual = line.actual === null || line.actual === undefined ? null : toDecimal(line.actual);
    const targetValue = row ? toDecimal(row.targetValue) : null;
    const direction = (row?.direction ?? def?.direction ?? null) as KpiDirection | null;
    const unit = (row?.unit ?? def?.unit ?? null) as KpiUnit | null;

    if (actual === null || targetValue === null || direction === null) {
      noData += 1;
      out.push({
        metricKey: line.metricKey,
        label: row?.label ?? def?.label ?? line.metricKey,
        weight,
        attainmentPct: null,
        status: row === null ? 'NO_TARGET' : 'NO_DATA',
        actual,
        targetValue,
        direction,
        unit,
      });
      continue;
    }

    const attainmentPct = attainmentFor(actual, targetValue, direction);

    // Status mirrors the target evaluator: on-target when the actual is at or
    // beyond the target on the good side, watch when it is past the warning
    // threshold, breach when past critical.
    let status: AttainmentLine['status'];
    if (direction === 'HIGHER_IS_BETTER') {
      const warning = toDecimal(row!.warningThreshold);
      const critical = toDecimal(row!.criticalThreshold);
      if (actual.gte(targetValue)) status = 'ON_TARGET';
      else if (actual.gte(warning)) status = 'WATCH';
      else if (actual.gte(critical)) status = 'WATCH';
      else status = 'BREACH';
    } else if (direction === 'LOWER_IS_BETTER') {
      const warning = toDecimal(row!.warningThreshold);
      const critical = toDecimal(row!.criticalThreshold);
      if (actual.lte(targetValue)) status = 'ON_TARGET';
      else if (actual.lte(warning)) status = 'WATCH';
      else if (actual.lte(critical)) status = 'WATCH';
      else status = 'BREACH';
    } else {
      const upper = row!.bandUpperTarget === null || row!.bandUpperTarget === undefined ? null : toDecimal(row!.bandUpperTarget);
      status = upper !== null && actual.gte(targetValue) && actual.lte(upper) ? 'ON_TARGET' : 'WATCH';
    }

    if (status === 'ON_TARGET') onTarget += 1;
    else if (status === 'WATCH') watch += 1;
    else if (status === 'BREACH') breach += 1;

    if (attainmentPct === null) {
      noData += 1;
    } else if (weight.gt(0)) {
      weightedSum = weightedSum.plus(attainmentPct.times(weight));
      totalWeight = totalWeight.plus(weight);
    }

    out.push({
      metricKey: line.metricKey,
      label: row?.label ?? def?.label ?? line.metricKey,
      weight,
      attainmentPct,
      status,
      actual,
      targetValue,
      direction,
      unit,
    });
  }

  if (totalWeight.isZero()) {
    return { pct: null, status: 'NO_BASELINE', lines: out, totalWeight, onTarget, watch, breach, noData };
  }
  return {
    pct: weightedSum.div(totalWeight).toDecimalPlaces(1, Decimal.ROUND_HALF_UP),
    status: 'OK',
    lines: out,
    totalWeight,
    onTarget,
    watch,
    breach,
    noData,
  };
}

// ---------------------------------------------------------------------------
//  Budget-implied target derivation
// ---------------------------------------------------------------------------

/**
 * The financial metrics that can be DERIVED from an approved budget.
 *
 * Each key names a formula in `computeBudgetImpliedTargets`. A metric with no
 * derivable budget input is simply not in the returned map — it stays a
 * manually-set Board target.
 */
export const BUDGET_DERIVABLE_METRICS = [
  'GROSS_MARGIN_PCT',
  'FOB_CONTAINER',
  'CLEAN_MILLING_YIELD_PCT',
  'HEN_DAY',
  'EGG_CRATE_GM',
  'BROILER_FCR',
  'ANNUALIZED_ROCE_PCT',
  'WORKFORCE_COST_MAX_PCT',
  'MONTHLY_OPEX_BURN_CEILING_NGN',
] as const;

export type BudgetDerivableMetric = (typeof BUDGET_DERIVABLE_METRICS)[number];

/** The budget inputs the derivations read — one row per GL account code. */
export interface BudgetAccountTotals {
  /** NGN annual amount per GL account code (from `revised_amount_ngn`). */
  byCode: Map<string, Decimal>;
}

/** The operational-driver inputs the derivations read. */
export interface BudgetDriverTotals {
  /** Driver quantity per `driver_key` (e.g. FOB_CONTAINER, HEN_DAY, EGG_CRATE). */
  byKey: Map<string, Decimal>;
}

export interface BudgetImpliedInputs {
  accounts: BudgetAccountTotals;
  drivers?: BudgetDriverTotals;
  /** Optional: the equity base for ROCE. When absent ROCE is not derived. */
  equityBaseNgn?: Decimal | null;
  /** Optional: 12-month opex burn (when absent, annualised from the opex accounts). */
  monthlyOpexCount?: number;
}

export interface BudgetImpliedTarget {
  metricKey: string;
  value: Decimal | null;
  status: 'OK' | NoBaselineStatus;
  /** A one-line explanation of how the number was derived, shown in the UI. */
  derivation: string;
  unit: KpiUnit;
  direction: KpiDirection;
}

const REVENUE_CODES = ['4110', '4120', '4130', '4140', '4150', '4160'] as const;
const COGS_CODES = ['5110', '5120', '5130', '5140'] as const;
const OPEX_CODES = ['5210', '5220', '5230', '5240', '5250', '5310', '6110', '6120', '6210', '6230', '7110'] as const;
const WORKFORCE_CODES = ['5210', '6110', '6230'] as const;
const AGRO_REVENUE_CODES = ['4110', '4120', '4160'] as const;
const POULTRY_REVENUE_CODES = ['4130', '4140'] as const;
const POULTRY_COGS_CODES = ['5130', '5140'] as const;

function sumCodes(totals: Map<string, Decimal>, codes: readonly string[]): Decimal {
  let total = Decimal(0);
  for (const code of codes) total = total.plus(totals.get(code) ?? 0);
  return total;
}

/**
 * Derive the financially-implied target for each derivable metric from the
 * budget's account totals and (optionally) its operational drivers.
 *
 *   GROSS_MARGIN_PCT                  = (revenue − COGS) ÷ revenue × 100
 *   FOB_CONTAINER                     = FOB revenue per container (NV driver)
 *   CLEAN_MILLING_YIELD_PCT           = the budget's yield driver (default 88)
 *   HEN_DAY                           = the budget's hen-day driver
 *   EGG_CRATE_GM                      = the budget's egg-crate margin driver
 *   BROILER_FCR                       = the budget's FCR driver
 *   ANNUALIZED_ROCE_PCT               = (revenue − opex − COGS) ÷ equity × 100
 *   WORKFORCE_COST_MAX_PCT            = workforce cost ÷ revenue × 100 (a CEILING)
 *   MONTHLY_OPEX_BURN_CEILING_NGN     = total opex ÷ 12
 *
 * Any metric whose denominator is zero or whose driver is absent returns
 * `{ value: null, status: 'NO_BASELINE' }` — the caller renders an em dash.
 */
export function computeBudgetImpliedTargets(inputs: BudgetImpliedInputs): Map<string, BudgetImpliedTarget> {
  const out = new Map<string, BudgetImpliedTarget>();
  const accounts = inputs.accounts.byCode;
  const drivers = inputs.drivers?.byKey ?? new Map<string, Decimal>();

  const revenue = sumCodes(accounts, REVENUE_CODES);
  const cogs = sumCodes(accounts, COGS_CODES);
  const opex = sumCodes(accounts, OPEX_CODES);
  const workforce = sumCodes(accounts, WORKFORCE_CODES);

  // 1. Gross margin
  {
    const ratio = safeRatioPct(revenue.minus(cogs), revenue);
    out.set('GROSS_MARGIN_PCT', {
      metricKey: 'GROSS_MARGIN_PCT',
      value: ratio.pct,
      status: ratio.status,
      derivation: 'Budget revenue and COGS → (revenue − COGS) ÷ revenue × 100',
      unit: 'PERCENT',
      direction: 'HIGHER_IS_BETTER',
    });
  }

  // 2. FOB container value (USD per 22 MT container) — from a driver, if present.
  {
    const containers = drivers.get('FOB_CONTAINER') ?? null;
    const fobRevenueUsd = drivers.get('FOB_REVENUE_USD') ?? null;
    if (containers !== null && !containers.isZero() && fobRevenueUsd !== null) {
      const per = fobRevenueUsd.div(containers).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
      out.set('FOB_CONTAINER', {
        metricKey: 'FOB_CONTAINER',
        value: per,
        status: 'OK',
        derivation: 'Budget FOB revenue ÷ FOB containers',
        unit: 'USD',
        direction: 'HIGHER_IS_BETTER',
      });
    } else {
      out.set('FOB_CONTAINER', {
        metricKey: 'FOB_CONTAINER',
        value: null,
        status: 'NO_BASELINE',
        derivation: 'No FOB container driver on the budget',
        unit: 'USD',
        direction: 'HIGHER_IS_BETTER',
      });
    }
  }

  // 3–6. Yield / hen-day / egg-crate / FCR — straight from the driver layer.
  const driverDriven: Array<{ key: BudgetDerivableMetric; driver: string; unit: KpiUnit; direction: KpiDirection; label: string }> = [
    { key: 'CLEAN_MILLING_YIELD_PCT', driver: 'CLEAN_MILLING_YIELD', unit: 'PERCENT', direction: 'HIGHER_IS_BETTER', label: 'Clean milling yield' },
    { key: 'HEN_DAY', driver: 'HEN_DAY', unit: 'PERCENT', direction: 'HIGHER_IS_BETTER', label: 'Hen-day production' },
    { key: 'EGG_CRATE_GM', driver: 'EGG_CRATE_GM', unit: 'PERCENT', direction: 'HIGHER_IS_BETTER', label: 'Egg crate gross margin' },
    { key: 'BROILER_FCR', driver: 'BROILER_FCR', unit: 'RATIO', direction: 'LOWER_IS_BETTER', label: 'Broiler feed conversion' },
  ];
  for (const d of driverDriven) {
    const qty = drivers.get(d.driver) ?? null;
    const isPct = d.unit === 'PERCENT';
    out.set(d.key, {
      metricKey: d.key,
      value: qty,
      status: qty === null ? 'NO_BASELINE' : 'OK',
      derivation: qty === null ? `No ${d.label} driver on the budget` : `${d.label} driver on the budget`,
      unit: isPct ? 'PERCENT' : d.unit,
      direction: d.direction,
    });
  }

  // 7. Annualised ROCE — needs an equity base.
  {
    const operatingProfit = revenue.minus(cogs).minus(opex);
    const equity = inputs.equityBaseNgn ?? null;
    if (equity === null || equity.isZero()) {
      out.set('ANNUALIZED_ROCE_PCT', {
        metricKey: 'ANNUALIZED_ROCE_PCT',
        value: null,
        status: 'NO_BASELINE',
        derivation: 'No equity base available to derive ROCE',
        unit: 'PERCENT',
        direction: 'HIGHER_IS_BETTER',
      });
    } else {
      const ratio = safeRatioPct(operatingProfit, equity);
      out.set('ANNUALIZED_ROCE_PCT', {
        metricKey: 'ANNUALIZED_ROCE_PCT',
        value: ratio.pct,
        status: ratio.status,
        derivation: 'Budget operating profit ÷ equity × 100',
        unit: 'PERCENT',
        direction: 'HIGHER_IS_BETTER',
      });
    }
  }

  // 8. Workforce cost as a CEILING percentage of revenue.
  {
    const ratio = safeRatioPct(workforce, revenue);
    out.set('WORKFORCE_COST_MAX_PCT', {
      metricKey: 'WORKFORCE_COST_MAX_PCT',
      value: ratio.pct,
      status: ratio.status,
      derivation: 'Budget workforce cost ÷ revenue × 100 (ceiling)',
      unit: 'PERCENT',
      direction: 'LOWER_IS_BETTER',
    });
  }

  // 9. Monthly opex burn ceiling.
  {
    const months = inputs.monthlyOpexCount && inputs.monthlyOpexCount > 0 ? inputs.monthlyOpexCount : 12;
    const perMonth = opex.div(months).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    out.set('MONTHLY_OPEX_BURN_CEILING_NGN', {
      metricKey: 'MONTHLY_OPEX_BURN_CEILING_NGN',
      value: opex.isZero() ? null : perMonth,
      status: opex.isZero() ? 'NO_BASELINE' : 'OK',
      derivation: `Budget opex ÷ ${months} months (ceiling)`,
      unit: 'NGN',
      direction: 'LOWER_IS_BETTER',
    });
  }

  return out;
}

/**
 * Map a budget-implied metric key onto the Board metric it governs.
 *
 * Most derivations name a Board metric directly. `GROSS_MARGIN_PCT` maps to
 * the consolidated gross margin metric; `FOB_CONTAINER` maps to the FOB
 * container gross-margin metric; the rest match one-to-one by key prefix.
 */
export const IMPLIED_TO_BOARD_METRIC: Readonly<Record<BudgetDerivableMetric, string>> = {
  GROSS_MARGIN_PCT: 'CONSOLIDATED_GROSS_MARGIN_PCT',
  FOB_CONTAINER: 'FOB_CONTAINER_GROSS_MARGIN_PCT',
  CLEAN_MILLING_YIELD_PCT: 'CLEAN_MILLING_YIELD_PCT',
  HEN_DAY: 'LAYER_HEN_DAY_PRODUCTION_PCT',
  EGG_CRATE_GM: 'EGG_CRATE_GROSS_MARGIN_PCT',
  BROILER_FCR: 'BROILER_FCR_MAX',
  ANNUALIZED_ROCE_PCT: 'ANNUALIZED_ROCE_PCT',
  WORKFORCE_COST_MAX_PCT: 'WORKFORCE_COST_MAX_PCT',
  MONTHLY_OPEX_BURN_CEILING_NGN: 'MONTHLY_OPEX_BURN_CEILING_NGN',
};

// ---------------------------------------------------------------------------
//  Target ↔ budget mismatch detection
// ---------------------------------------------------------------------------

/** A margin gap above this (percentage points) is a mismatch. */
export const MARGIN_MISMATCH_PP = new Decimal('1.5');
/** A yield gap above this (percentage points) is a mismatch. */
export const YIELD_MISMATCH_PP = new Decimal('2.0');

export interface TargetBudgetMismatch {
  metricKey: string;
  boardMetricKey: string;
  label: string;
  /** The target currently governing the dashboard. */
  targetValue: Decimal;
  /** The value the approved budget implies. */
  budgetImpliedValue: Decimal;
  /** target − implied (signed, in the metric's unit). */
  gap: Decimal;
  /** The threshold (pp) this metric is judged against. */
  tolerancePp: Decimal;
  kind: 'MARGIN' | 'YIELD' | 'OTHER';
  message: string;
}

/** Classify a metric's gap tolerance: yields get 2.0pp, margins 1.5pp. */
export function mismatchToleranceFor(boardMetricKey: string): { tolerancePp: Decimal; kind: 'MARGIN' | 'YIELD' | 'OTHER' } {
  if (/YIELD/.test(boardMetricKey)) return { tolerancePp: YIELD_MISMATCH_PP, kind: 'YIELD' };
  if (/MARGIN|GM/.test(boardMetricKey)) { return { tolerancePp: MARGIN_MISMATCH_PP, kind: 'MARGIN' }; }
  return { tolerancePp: MARGIN_MISMATCH_PP, kind: 'OTHER' };
}

/**
 * Compare the governing target set against the budget-implied targets.
 *
 * A metric whose target differs from the budget-implied value by more than its
 * tolerance — 1.5pp for a margin, 2.0pp for a yield — is returned as a
 * mismatch. Only metrics present in BOTH (a target row AND a derivable budget
 * value) are compared; a metric with no budget baseline is not a mismatch, it
 * is simply un-derived.
 */
export function detectTargetBudgetMismatches(
  targets: ReadonlyMap<string, BoardTargetRow | null>,
  implied: ReadonlyMap<string, BudgetImpliedTarget>,
): TargetBudgetMismatch[] {
  const out: TargetBudgetMismatch[] = [];
  for (const [impliedKey, impliedValue] of implied) {
    if (impliedValue.status !== 'OK' || impliedValue.value === null) continue;
    const boardMetricKey = IMPLIED_TO_BOARD_METRIC[impliedKey as BudgetDerivableMetric] ?? impliedKey;
    const row = targets.get(boardMetricKey) ?? null;
    if (!row) continue;
    const targetValue = toDecimal(row.targetValue);
    const gap = targetValue.minus(impliedValue.value);
    const { tolerancePp, kind } = mismatchToleranceFor(boardMetricKey);
    if (gap.abs().lte(tolerancePp)) continue;
    const dir = gap.gt(0) ? 'above' : 'below';
    out.push({
      metricKey: impliedKey,
      boardMetricKey,
      label: row.label,
      targetValue,
      budgetImpliedValue: impliedValue.value,
      gap,
      tolerancePp,
      kind,
      message: `${row.label}: the target (${targetValue.toFixed(2)}) sits ${gap.abs().toFixed(2)} ${dir} — ${dir === 'above' ? 'more demanding than' : 'looser than'} — the budget-implied ${impliedValue.value.toFixed(2)}; tolerance is ${tolerancePp.toFixed(1)}pp.`,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Budget sync — pure planning half
// ---------------------------------------------------------------------------

export interface BudgetSyncRevisionPlan {
  metricKey: string;
  boardMetricKey: string;
  boardKpiTargetId: string | null;
  previousTargetValue: Decimal;
  newTargetValue: Decimal;
  previousWarning: Decimal;
  newWarning: Decimal;
  previousCritical: Decimal;
  newCritical: Decimal;
  changeReason: string;
  source: 'BUDGET_DERIVED';
}

/**
 * Build the revision rows a budget sync would write.
 *
 * Pure — the action calls this then persists inside a transaction. A metric
 * whose current target already equals the budget-implied value produces NO
 * revision (a no-op sync must not spam the audit trail). Warning and critical
 * thresholds keep their existing RELATIVE spacing around the target: the same
 * distance that separated them before is preserved when the target moves.
 */
export function buildBudgetSyncRevisions(
  targets: ReadonlyMap<string, BoardTargetRow | null>,
  implied: ReadonlyMap<string, BudgetImpliedTarget>,
  reasonPrefix = 'Budget sync',
): BudgetSyncRevisionPlan[] {
  const out: BudgetSyncRevisionPlan[] = [];
  for (const [impliedKey, impliedValue] of implied) {
    if (impliedValue.status !== 'OK' || impliedValue.value === null) continue;
    const boardMetricKey = IMPLIED_TO_BOARD_METRIC[impliedKey as BudgetDerivableMetric] ?? impliedKey;
    const row = targets.get(boardMetricKey) ?? null;
    if (!row) continue;
    const previousTargetValue = toDecimal(row.targetValue);
    const newTargetValue = impliedValue.value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    if (newTargetValue.eq(previousTargetValue)) continue;

    const previousWarning = toDecimal(row.warningThreshold);
    const previousCritical = toDecimal(row.criticalThreshold);
    const warningGap = previousWarning.minus(previousTargetValue);
    const criticalGap = previousCritical.minus(previousTargetValue);
    const newWarning = newTargetValue.plus(warningGap).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    const newCritical = newTargetValue.plus(criticalGap).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);

    out.push({
      metricKey: impliedKey,
      boardMetricKey,
      boardKpiTargetId: row.id ?? null,
      previousTargetValue,
      newTargetValue,
      previousWarning,
      newWarning,
      previousCritical,
      newCritical,
      changeReason: `${reasonPrefix}: budget-implied value ${newTargetValue.toFixed(2)} (${impliedValue.derivation})`,
      source: 'BUDGET_DERIVED',
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Plan seeding — only when ZERO target plans exist
// ---------------------------------------------------------------------------

export interface SeedPlanResult {
  created: boolean;
  planId?: string;
  planRef?: string;
  targetCount: number;
  reason: string;
}

/**
 * Idempotently seed ONE baseline target plan — and ONLY when the database has
 * zero target plans.
 *
 * The guard is deliberate: once an executive has created or activated a plan,
 * the seed must never run again. This is what protects an edited career of
 * targets from being silently reset by a deploy.
 *
 * When the seed runs it copies every `BOARD_METRICS` definition into
 * `board_kpi_targets` rows tagged with the new plan, so the dashboards have a
 * coherent governing set from the first boot.
 */
export async function seedBaselineTargetPlan(options: { fiscalYear?: number; createdById: string; resolutionRef?: string } ): Promise<SeedPlanResult> {
  const fiscalYear = options.fiscalYear ?? new Date().getUTCFullYear();
  const existingPlans = await db.executiveTargetPlan.count();
  if (existingPlans > 0) {
    return { created: false, targetCount: 0, reason: `seed skipped — ${existingPlans} target plan(s) already exist` };
  }

  return db.$transaction(async (tx) => {
    // Serialise the seed under an advisory lock so two concurrent boots cannot
    // both pass the `count() === 0` check and double-insert.
    await tx.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(hashtext($1))`, 'fpa:seed-baseline-target-plan');
    const again = await tx.executiveTargetPlan.count();
    if (again > 0) {
      return { created: false, targetCount: 0, reason: `seed skipped — ${again} target plan(s) appeared concurrently` };
    }

    // Allocate the plan ref (TGT-YYYY-XX) under the same transaction.
    const year = fiscalYear;
    const refs = await tx.$queryRawUnsafe<Array<{ max_suffix: number | string | null }>>(
      `SELECT COALESCE(MAX(CAST(RIGHT(plan_ref, 2) AS INTEGER)), 0) AS max_suffix
         FROM public.executive_target_plans WHERE plan_ref LIKE $1`,
      `TGT-${year}-%`,
    );
    const nextRef = `TGT-${year}-${String(Number(refs[0]?.max_suffix ?? 0) + 1).padStart(2, '0')}`;
    const resolutionRef = options.resolutionRef ?? 'BRD-2026-BASELINE';

    const plan = await tx.executiveTargetPlan.create({
      data: {
        planRef: nextRef,
        name: `FY${fiscalYear} Baseline Executive Target Plan`,
        fiscalYear,
        divisionScope: null,
        status: 'ACTIVE_APPROVED',
        boardResolutionRef: resolutionRef,
        mandateNarrative: 'Baseline plan seeded from the Board metric catalogue on first boot. Edited and superseded by the Director/CFO through /dashboard/executive/targets.',
        createdById: options.createdById,
        approvedById: options.createdById,
        approvedAt: new Date(),
      },
    });

    let targetCount = 0;
    for (const metric of BOARD_METRICS) {
      await tx.boardKpiTarget.create({
        data: {
          metricKey: metric.metricKey,
          category: metric.category,
          label: metric.label,
          description: metric.description,
          division: metric.division ?? null,
          farmSiteId: null,
          fiscalYear,
          direction: metric.direction,
          unit: metric.unit,
          targetValue: toDecimal(metric.target),
          warningThreshold: toDecimal(metric.warning),
          criticalThreshold: toDecimal(metric.critical),
          bandUpperTarget: metric.bandUpper ? toDecimal(metric.bandUpper) : null,
          boardResolutionRef: resolutionRef,
          notes: metric.formulaHint,
          isActive: true,
          version: 1,
          planId: plan.id,
          isDerivedFromBudget: false,
          scorecardWeight: toDecimal(0),
          ownerRole: null,
        },
      });
      targetCount += 1;
    }

    return { created: true, planId: plan.id, planRef: nextRef, targetCount, reason: `seeded ${nextRef} with ${targetCount} targets` };
  });
}

// ---------------------------------------------------------------------------
//  Display helpers
// ---------------------------------------------------------------------------

/** Format a budget-implied target value in its own unit (em dash on null). */
export function formatImpliedValue(value: Decimal | null, unit: KpiUnit | null): string {
  if (value === null) return '—';
  switch (unit) {
    case 'PERCENT':
      return `${value.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)}%`;
    case 'USD':
      return `$${money(value).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
    case 'NGN':
      return `₦${money(value).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
    case 'MT':
      return `${value.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)} MT`;
    case 'RATIO':
      return `${value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}×`;
    default:
      return value.toFixed(2);
  }
}

/** Format an attainment percentage (em dash on null). */
export function formatAttainment(value: Decimal | null): string {
  if (value === null) return '—';
  return `${roundTo(value, 1).toFixed(1)}%`;
}
