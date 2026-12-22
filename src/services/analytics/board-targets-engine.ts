/**
 * ============================================================================
 *  BOARD KPI TARGETS — THE GOVERNANCE ENGINE
 *  ---------------------------------------------------------------------------
 *  Everything the CFO Financial Control Center and the Executive Command
 *  Dashboard compare against a "Board target" comes from here. One catalogue
 *  of 20 metrics, one resolver, one evaluator — so a target is never
 *  re-implemented in a component and two cards can never disagree about
 *  whether the business is on target.
 *
 *  Three rules govern this module:
 *
 *   1. POLARITY IS PART OF THE METRIC, NOT OF THE COMPARISON.
 *      A HIGHER_IS_BETTER metric (clean yield, container margin, hen-day)
 *      breaches by falling BELOW its critical floor; a LOWER_IS_BETTER metric
 *      (DSO, FCR, mortality) breaches by rising ABOVE its critical cap. The
 *      direction lives on the target row and is validated against the three
 *      thresholds in PostgreSQL (0027 CHECKs) as well as in the action's Zod
 *      schema, so an inverted set is rejected in the browser, the server and
 *      the database.
 *
 *   2. SPECIFICITY WINS. A Kano site override beats the POULTRY_FARM default,
 *      which beats the group evergreen row; a fiscal-year-specific row beats
 *      an evergreen one at the same scope. Resolution is a pure function over
 *      rows so the drawer and the dashboards resolve identically.
 *
 *   3. NO DATA IS NOT ZERO. A metric whose denominator is zero evaluates to
 *      `{status: 'NO_DATA', actual: null}` — never NaN, never Infinity, and
 *      never a fabricated ON_TARGET. The UI renders an em dash.
 *
 *  Arithmetic is Decimal.js with ROUND_HALF_UP throughout.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, roundTo, toDecimal } from '@/lib/money';
import type { BusinessDivision } from '@/generated/prisma/enums';

// ---------------------------------------------------------------------------
//  Vocabulary
// ---------------------------------------------------------------------------

export type KpiDirection = 'HIGHER_IS_BETTER' | 'LOWER_IS_BETTER' | 'TARGET_BAND';
export type KpiUnit = 'PERCENT' | 'DAYS' | 'RATIO' | 'MONTHS' | 'USD' | 'NGN' | 'MT';
export type KpiStatus = 'ON_TARGET' | 'WATCH' | 'BREACH' | 'NO_DATA';

export type KpiCategory = 'AGRO_EXPORT' | 'POULTRY_FARM' | 'WORKING_CAPITAL' | 'GROUP_FINANCIAL';

export const KPI_CATEGORIES: readonly KpiCategory[] = [
  'AGRO_EXPORT',
  'POULTRY_FARM',
  'WORKING_CAPITAL',
  'GROUP_FINANCIAL',
] as const;

export const KPI_CATEGORY_LABEL: Record<KpiCategory, string> = {
  AGRO_EXPORT: 'Gum Arabic & Export',
  POULTRY_FARM: 'Poultry Farm',
  WORKING_CAPITAL: 'Working Capital & Group Ratios',
  GROUP_FINANCIAL: 'Group financial',
};

// ---------------------------------------------------------------------------
//  The 20 Board metrics
// ---------------------------------------------------------------------------
//  `target`, `warning` and `critical` are the Board-approved thresholds
//  seeded on first run. A row the Director/CFO has edited is NEVER overwritten
//  by the seed (`seedBoardKpiTargets` only inserts keys that have no row at
//  all for their scope) — the Board resolution governs, not the code.
// ---------------------------------------------------------------------------

export interface BoardMetricDefinition {
  metricKey: string;
  category: KpiCategory;
  label: string;
  description: string;
  /** How the number is produced — shown under the metric in the drawer. */
  formulaHint: string;
  /** Which division the group default applies to (undefined = group-wide). */
  division?: BusinessDivision;
  direction: KpiDirection;
  unit: KpiUnit;
  target: string;
  warning: string;
  critical: string;
  /** Only for TARGET_BAND metrics (none of the 20 seeds are banded today). */
  bandUpper?: string;
  /** The default resolution ref the seed writes when the Board has not named one. */
  seedResolutionRef: string;
}

export const BOARD_METRICS: readonly BoardMetricDefinition[] = [
  // ---- AGRO EXPORT (Gum Arabic milling & FOB container economics) ----------
  {
    metricKey: 'CLEAN_MILLING_YIELD_PCT',
    category: 'AGRO_EXPORT',
    label: 'Clean Milling Yield',
    description: 'Clean gum generated as a share of raw gum consumed in the mill.',
    formulaHint: 'Clean KG generated ÷ Raw KG consumed × 100',
    division: 'AGRO_EXPORT',
    direction: 'HIGHER_IS_BETTER',
    unit: 'PERCENT',
    target: '88',
    warning: '84',
    critical: '80',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'FOB_CONTAINER_GROSS_MARGIN_PCT',
    category: 'AGRO_EXPORT',
    label: 'FOB Container Gross Margin',
    description: 'Gross margin realised on a 22 MT FCL container at the Board target FOB price.',
    formulaHint: '(FOB revenue − container cost stack) ÷ FOB revenue × 100',
    division: 'AGRO_EXPORT',
    direction: 'HIGHER_IS_BETTER',
    unit: 'PERCENT',
    target: '24',
    warning: '18',
    critical: '12',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'FOB_CONTAINER_NET_PROFIT_USD',
    category: 'AGRO_EXPORT',
    label: 'FOB Container Net Profit',
    description: 'Net USD profit on one shipped 22 MT container after the full cost stack.',
    formulaHint: 'FOB revenue USD − Breakeven revenue USD',
    division: 'AGRO_EXPORT',
    direction: 'HIGHER_IS_BETTER',
    unit: 'USD',
    target: '18000',
    warning: '12000',
    critical: '6000',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'UNSEEN_MILLING_LOSS_MAX_PCT',
    category: 'AGRO_EXPORT',
    label: 'Unseen Milling Loss (max)',
    description: 'Mass unaccounted between raw in and clean + waste out, as a share of raw consumed.',
    formulaHint: 'Unaccounted KG ÷ Raw KG processed × 100',
    division: 'AGRO_EXPORT',
    direction: 'LOWER_IS_BETTER',
    unit: 'PERCENT',
    target: '2',
    warning: '3.5',
    critical: '5',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'RAW_PURCHASE_PRICE_SPIKE_ALERT_PCT',
    category: 'AGRO_EXPORT',
    label: 'Raw Purchase Price Spike',
    description: 'Period-over-period move in the average raw gum purchase price; a fast rise erodes the FOB margin.',
    formulaHint: '(Period AVCO ₦/KG − Prior ₦/KG) ÷ Prior ₦/KG × 100',
    division: 'AGRO_EXPORT',
    direction: 'LOWER_IS_BETTER',
    unit: 'PERCENT',
    target: '5',
    warning: '10',
    critical: '15',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },

  // ---- POULTRY FARM (layers, broilers, feed mill) ---------------------------
  {
    metricKey: 'LAYER_HEN_DAY_PRODUCTION_PCT',
    category: 'POULTRY_FARM',
    label: 'Layer Hen-Day Production',
    description: 'Eggs collected as a share of opening live hens — the laying curve the Board funds.',
    formulaHint: 'Eggs collected ÷ Opening live hens × 100',
    division: 'POULTRY_FARM',
    direction: 'HIGHER_IS_BETTER',
    unit: 'PERCENT',
    target: '82',
    warning: '75',
    critical: '68',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'EGG_CRATE_GROSS_MARGIN_PCT',
    category: 'POULTRY_FARM',
    label: 'Egg Crate Gross Margin',
    description: 'Margin on a 30-egg crate after the transferred egg cost.',
    formulaHint: '(Crate revenue − Crate cost) ÷ Crate revenue × 100',
    division: 'POULTRY_FARM',
    direction: 'HIGHER_IS_BETTER',
    unit: 'PERCENT',
    target: '25',
    warning: '18',
    critical: '10',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'ABATTOIR_DRESSING_YIELD_PCT',
    category: 'POULTRY_FARM',
    label: 'Abattoir Dressing Yield',
    description: 'Dressed weight as a share of live weight for birds sold through the abattoir.',
    formulaHint: 'Dressed KG ÷ Live KG × 100',
    division: 'POULTRY_FARM',
    direction: 'HIGHER_IS_BETTER',
    unit: 'PERCENT',
    target: '74',
    warning: '70',
    critical: '66',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'FEED_RUNWAY_MIN_DAYS',
    category: 'POULTRY_FARM',
    label: 'Feed Runway (min days)',
    description: 'Days of feed on hand at the current daily consumption rate.',
    formulaHint: 'Feed on hand KG ÷ Average daily consumption KG',
    division: 'POULTRY_FARM',
    direction: 'HIGHER_IS_BETTER',
    unit: 'DAYS',
    target: '14',
    warning: '7',
    critical: '4',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'BROILER_FCR_MAX',
    category: 'POULTRY_FARM',
    label: 'Broiler Feed Conversion (max)',
    description: 'Feed consumed per KG of live weight gained — lower is better.',
    formulaHint: 'Feed consumed KG ÷ Live weight gained KG',
    division: 'POULTRY_FARM',
    direction: 'LOWER_IS_BETTER',
    unit: 'RATIO',
    target: '1.65',
    warning: '1.85',
    critical: '2.05',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'DAILY_NORMAL_MORTALITY_MAX_PCT',
    category: 'POULTRY_FARM',
    label: 'Daily Normal Mortality (max)',
    description: 'Mortality as a share of birds at risk in a day; above the cap is an abnormal loss.',
    formulaHint: 'Mortality count ÷ Opening birds × 100',
    division: 'POULTRY_FARM',
    direction: 'LOWER_IS_BETTER',
    unit: 'PERCENT',
    target: '0.15',
    warning: '0.35',
    critical: '0.50',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },

  // ---- WORKING CAPITAL -------------------------------------------------------
  {
    metricKey: 'CURRENT_RATIO_MIN',
    category: 'WORKING_CAPITAL',
    label: 'Current Ratio',
    description: 'Current assets over current liabilities — the liquidity floor the Board sets.',
    formulaHint: 'Current assets ÷ Current liabilities',
    direction: 'HIGHER_IS_BETTER',
    unit: 'RATIO',
    target: '2.0',
    warning: '1.4',
    critical: '1.05',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'QUICK_RATIO_MIN',
    category: 'WORKING_CAPITAL',
    label: 'Quick Ratio',
    description: 'Cash, receivables and supplier advances over current liabilities.',
    formulaHint: '(Cash + Receivables + Advances) ÷ Current liabilities',
    direction: 'HIGHER_IS_BETTER',
    unit: 'RATIO',
    target: '1.25',
    warning: '1.0',
    critical: '0.8',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'CASH_RUNWAY_MIN_MONTHS',
    category: 'WORKING_CAPITAL',
    label: 'Cash Runway (min months)',
    description: 'Months of cover at the trailing six-month average monthly operating burn.',
    formulaHint: 'Cash ÷ Trailing six-month average monthly OpEx',
    direction: 'HIGHER_IS_BETTER',
    unit: 'MONTHS',
    target: '6.0',
    warning: '3.5',
    critical: '2.0',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'DSO_MAX_DAYS',
    category: 'WORKING_CAPITAL',
    label: 'Days Sales Outstanding (max)',
    description: 'Average days a receivable stays open — lower is better.',
    formulaHint: 'Trade receivables ÷ Revenue × 365',
    direction: 'LOWER_IS_BETTER',
    unit: 'DAYS',
    target: '30',
    warning: '45',
    critical: '60',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'DIO_MAX_DAYS',
    category: 'WORKING_CAPITAL',
    label: 'Days Inventory Outstanding (max)',
    description: 'Average days stock sits before dispatch — lower is better.',
    formulaHint: 'Inventory ÷ COGS × 365',
    direction: 'LOWER_IS_BETTER',
    unit: 'DAYS',
    target: '45',
    warning: '65',
    critical: '90',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'CCC_MAX_DAYS',
    category: 'WORKING_CAPITAL',
    label: 'Cash Conversion Cycle (max)',
    description: 'DIO + DSO − DPO — the days cash is tied up in the operating cycle.',
    formulaHint: 'DIO + DSO − DPO',
    direction: 'LOWER_IS_BETTER',
    unit: 'DAYS',
    target: '50',
    warning: '75',
    critical: '100',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },

  // ---- GROUP FINANCIAL -------------------------------------------------------
  {
    metricKey: 'CONSOLIDATED_GROSS_MARGIN_PCT',
    category: 'GROUP_FINANCIAL',
    label: 'Consolidated Gross Margin',
    description: 'Group gross profit as a share of group revenue across all three divisions.',
    formulaHint: 'Consolidated gross profit ÷ Consolidated revenue × 100',
    direction: 'HIGHER_IS_BETTER',
    unit: 'PERCENT',
    target: '26',
    warning: '20',
    critical: '14',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'ANNUALIZED_ROCE_PCT',
    category: 'GROUP_FINANCIAL',
    label: 'Annualized Return on Capital Employed',
    description: 'Operating margin × asset turnover, annualized — the return on the capital the Board has committed.',
    formulaHint: 'Operating margin × Asset turnover (annualized) = Operating profit ÷ Capital employed',
    direction: 'HIGHER_IS_BETTER',
    unit: 'PERCENT',
    target: '22',
    warning: '15',
    critical: '10',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
  {
    metricKey: 'BANK_STATEMENT_TRACE_MIN_PCT',
    category: 'GROUP_FINANCIAL',
    label: 'Bank Statement Trace (min)',
    description: 'Share of bank-level cash movements traced to an imported Excel bank statement line (STM-…).',
    formulaHint: 'Traced bank movements ÷ Total bank movements × 100',
    direction: 'HIGHER_IS_BETTER',
    unit: 'PERCENT',
    target: '98',
    warning: '90',
    critical: '80',
    seedResolutionRef: 'BRD-2026-Q4-01',
  },
] as const;

export const BOARD_METRIC_BY_KEY: ReadonlyMap<string, BoardMetricDefinition> = new Map(
  BOARD_METRICS.map((m) => [m.metricKey, m]),
);

export function boardMetricDefinition(metricKey: string): BoardMetricDefinition | undefined {
  return BOARD_METRIC_BY_KEY.get(metricKey);
}

// ---------------------------------------------------------------------------
//  Row shape (a subset of the Prisma model, widened to accept test fixtures)
// ---------------------------------------------------------------------------

export interface BoardTargetRow {
  id?: string;
  metricKey: string;
  category: string;
  label: string;
  description: string;
  division: BusinessDivision | null;
  farmSiteId: string | null;
  fiscalYear: number | null;
  direction: KpiDirection;
  unit: KpiUnit;
  targetValue: Decimal | string | number;
  warningThreshold: Decimal | string | number;
  criticalThreshold: Decimal | string | number;
  bandUpperTarget: Decimal | string | number | null;
  boardResolutionRef: string;
  notes?: string | null;
  isActive: boolean;
  version: number;
  updatedById?: string | null;
}

// ---------------------------------------------------------------------------
//  Threshold ORDER validation — one rule, used by the action's Zod schema,
//  the upsert guard and the tests.
// ---------------------------------------------------------------------------

export interface ThresholdOrderViolation {
  field: 'targetValue' | 'warningThreshold' | 'criticalThreshold' | 'bandUpperTarget';
  message: string;
}

/**
 * Check that the three thresholds sit in the direction the metric declares.
 *
 * Returns the empty array when the set is coherent. The PostgreSQL CHECKs in
 * 0027 enforce the identical rule, so this function exists to produce a
 * readable message BEFORE the round-trip (and to keep the client-side inline
 * validation and the database in agreement).
 */
export function validateThresholdOrder(input: {
  direction: KpiDirection;
  targetValue: Decimal | string | number;
  warningThreshold: Decimal | string | number;
  criticalThreshold: Decimal | string | number;
  bandUpperTarget?: Decimal | string | number | null;
}): ThresholdOrderViolation[] {
  const violations: ThresholdOrderViolation[] = [];
  const target = toDecimal(input.targetValue);
  const warning = toDecimal(input.warningThreshold);
  const critical = toDecimal(input.criticalThreshold);
  const band = input.bandUpperTarget === null || input.bandUpperTarget === undefined
    ? null
    : toDecimal(input.bandUpperTarget);

  if (input.direction === 'HIGHER_IS_BETTER') {
    if (target.lt(warning)) {
      violations.push({
        field: 'warningThreshold',
        message: 'On a higher-is-better metric the warning threshold cannot sit above the target.',
      });
    }
    if (warning.lt(critical)) {
      violations.push({
        field: 'criticalThreshold',
        message: 'The critical threshold must sit at or below the warning threshold.',
      });
    }
    if (band !== null) {
      violations.push({
        field: 'bandUpperTarget',
        message: 'A band upper target is only valid on a TARGET_BAND metric.',
      });
    }
  } else if (input.direction === 'LOWER_IS_BETTER') {
    if (target.gt(warning)) {
      violations.push({
        field: 'warningThreshold',
        message: 'On a lower-is-better metric the warning threshold cannot sit below the target.',
      });
    }
    if (warning.gt(critical)) {
      violations.push({
        field: 'criticalThreshold',
        message: 'The critical threshold must sit at or above the warning threshold.',
      });
    }
    if (band !== null) {
      violations.push({
        field: 'bandUpperTarget',
        message: 'A band upper target is only valid on a TARGET_BAND metric.',
      });
    }
  } else {
    // TARGET_BAND
    if (band === null) {
      violations.push({
        field: 'bandUpperTarget',
        message: 'A target-band metric needs an upper target.',
      });
    }
    if (critical.gt(warning)) {
      violations.push({
        field: 'criticalThreshold',
        message: 'The critical threshold must sit at or below the warning threshold.',
      });
    }
    if (warning.gt(target)) {
      violations.push({
        field: 'warningThreshold',
        message: 'The warning threshold must sit at or below the target.',
      });
    }
    if (band !== null && target.gt(band)) {
      violations.push({
        field: 'bandUpperTarget',
        message: 'The upper target must sit at or above the target.',
      });
    }
  }
  return violations;
}

// ---------------------------------------------------------------------------
//  Idempotent seed
// ---------------------------------------------------------------------------

export interface SeedResult {
  inserted: number;
  skipped: number;
  metrics: number;
}

const SEED_ACTOR_EMAIL = 'system@pluckagro.com';

/**
 * Insert the 20 Board metrics ONLY where the scope has no row at all.
 *
 * The seed is keyed on (metricKey, division, farmSiteId = NULL, fiscalYear =
 * NULL) — the group/division evergreen default. A row that already exists for
 * that scope is left completely untouched, so a Director/CFO editing a
 * threshold is never overwritten by a redeploy. That is what "idempotent
 * seed, never overwrite user edits" means in practice: the resolver reads
 * whatever is in the table, and the seed only fills gaps.
 */
export async function seedBoardKpiTargets(options: { resolutionRef?: string } = {}): Promise<SeedResult> {
  const existing = await db.boardKpiTarget.findMany({
    where: { farmSiteId: null, fiscalYear: null },
    select: { metricKey: true, division: true },
  });
  const present = new Set(existing.map((r) => `${r.metricKey}|${r.division ?? 'GROUP'}`));

  let inserted = 0;
  let skipped = 0;
  const resolutionRef = options.resolutionRef?.trim() || null;

  for (const metric of BOARD_METRICS) {
    const key = `${metric.metricKey}|${metric.division ?? 'GROUP'}`;
    if (present.has(key)) {
      skipped += 1;
      continue;
    }
    await db.boardKpiTarget.create({
      data: {
        metricKey: metric.metricKey,
        category: metric.category,
        label: metric.label,
        description: metric.description,
        division: metric.division ?? null,
        farmSiteId: null,
        fiscalYear: null,
        direction: metric.direction,
        unit: metric.unit,
        targetValue: metric.target,
        warningThreshold: metric.warning,
        criticalThreshold: metric.critical,
        bandUpperTarget: metric.bandUpper ?? null,
        boardResolutionRef: resolutionRef ?? metric.seedResolutionRef,
        notes: null,
        isActive: true,
        version: 1,
      },
    });
    inserted += 1;
  }

  return { inserted, skipped, metrics: BOARD_METRICS.length };
}

// ---------------------------------------------------------------------------
//  Specificity resolution
// ---------------------------------------------------------------------------

export interface TargetScopeRequest {
  /** The division the caller is looking at. Undefined = consolidated group. */
  division?: BusinessDivision | null;
  /** A specific farm site (poultry only). */
  farmSiteId?: string | null;
  /** The fiscal year the caller is reporting on (for year-specific targets). */
  fiscalYear?: number | null;
}

/**
 * Pick the most specific active target for one metric.
 *
 * Precedence (highest first):
 *   1. farmSiteId matches AND division matches AND fiscalYear matches
 *   2. farmSiteId matches AND division matches (evergreen)
 *   3. farmSiteId matches AND division is NULL AND fiscalYear matches
 *   4. farmSiteId matches AND division is NULL (evergreen)
 *   5. division matches AND fiscalYear matches
 *   6. division matches (evergreen)
 *   7. division is NULL AND fiscalYear matches
 *   8. division is NULL (evergreen group default)
 *
 * A CONSOLIDATED request (`scope.division === null`) is the group roll-up, so
 * it must still be scored against each division's own Board target: the Board
 * resolved a cleaner milling yield for the AGRO_EXPORT division, not for the
 * group, and the consolidated control center shows that metric. A division row
 * therefore serves a group request as a last resort (score 20 — below any
 * group-wide row, above nothing), while a POULTRY_FARM default can still never
 * serve an AGRO_EXPORT request. The preferred order inside the group request
 * is: group-wide evergreen (100+) → group-wide fiscal year → division evergreen
 * → division fiscal year.
 *
 * The order is implemented as a score so adding a future scope (e.g. a buyer
 * override) is one line rather than an if-ladder.
 */
export function resolveEffectiveTargetForMetric(
  metricKey: string,
  rows: readonly BoardTargetRow[],
  scope: TargetScopeRequest,
): BoardTargetRow | null {
  const candidates = rows.filter((r) => r.isActive && r.metricKey === metricKey);
  if (candidates.length === 0) return null;

  const division = scope.division ?? null;
  const site = scope.farmSiteId ?? null;
  const year = scope.fiscalYear ?? null;

  const score = (r: BoardTargetRow): number => {
    // Division match: exact division = 2, group-wide (null) = 1; a division
    // row still serves a CONSOLIDATED request (the group roll-up reads each
    // division's resolved target) but at a lower tier than a group-wide row.
    // The tier multiplier is 100 for the division, 20 for the group fallback.
    const divisionMatch = r.division === null ? (division === null ? 2 : 1) : r.division === division ? 2 : 0;
    const divisionIsFallbackForGroup = r.division !== null && division === null;
    if (divisionMatch === 0 && !divisionIsFallbackForGroup) return 0; // a POULTRY_FARM default cannot serve an AGRO_EXPORT request.
    const divisionWeight = divisionIsFallbackForGroup ? 20 : divisionMatch * 100;
    // Site match: exact site = 2, all-sites (null) = 1.
    const siteMatch = r.farmSiteId === null ? 1 : site !== null && r.farmSiteId === site ? 2 : 0;
    if (siteMatch === 0) return 0; // a Kano override cannot serve a group request.
    // Year match: exact year = 2, evergreen = 1.
    const yearMatch = r.fiscalYear === null ? 1 : year !== null && r.fiscalYear === year ? 2 : 0;
    if (yearMatch === 0) return 0; // a FY2026-only target cannot serve FY2027.
    return divisionWeight + siteMatch * 10 + yearMatch;
  };

  let best: BoardTargetRow | null = null;
  let bestScore = 0;
  for (const row of candidates) {
    const s = score(row);
    if (s > bestScore) {
      best = row;
      bestScore = s;
    }
  }
  return best;
}

/**
 * Resolve the effective target for every seeded metric, for one scope.
 *
 * Returns a map keyed by metricKey. A metric with no active row anywhere is
 * present in the map with `null` so callers can distinguish "no target
 * configured" from "forgot to look".
 */
export function resolveEffectiveTargets(
  rows: readonly BoardTargetRow[],
  scope: TargetScopeRequest,
): Map<string, BoardTargetRow | null> {
  const out = new Map<string, BoardTargetRow | null>();
  for (const metric of BOARD_METRICS) {
    out.set(metric.metricKey, resolveEffectiveTargetForMetric(metric.metricKey, rows, scope));
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Evaluation
// ---------------------------------------------------------------------------

export interface BoardTargetEvaluation {
  metricKey: string;
  status: KpiStatus;
  /** The actual observed value, or null when NO_DATA. */
  actual: Decimal | null;
  targetValue: Decimal | null;
  warningThreshold: Decimal | null;
  criticalThreshold: Decimal | null;
  bandUpperTarget: Decimal | null;
  direction: KpiDirection | null;
  unit: KpiUnit | null;
  boardResolutionRef: string | null;
  /**
   * Signed gap vs target, normalised so POSITIVE IS ALWAYS FAVOURABLE:
   *   HIGHER_IS_BETTER: actual − target
   *   LOWER_IS_BETTER : target − actual   (beating a DSO cap of 30 with 24 → +6)
   *   TARGET_BAND     : 0 while inside the band, the signed distance to the
   *                     nearest bound otherwise.
   */
  favorableDelta: Decimal | null;
  /** Human delta, e.g. '+240 bps vs Target' or '+8d Over Target'. */
  formattedDeltaLabel: string | null;
  /**
   * How far the actual has travelled from the critical threshold toward the
   * target, as a 0–100 percentage (100% = at or beyond target, 0% = at the
   * critical line). Null when NO_DATA.
   */
  attainmentPct: Decimal | null;
}

function bpsFromPctPoints(deltaPoints: Decimal): Decimal {
  return deltaPoints.times(100);
}

/**
 * Format the signed gap in the metric's own unit, phrased from the reader's
 * point of view ("+240 bps vs Target", "+8d Over Target").
 *
 * `favorableDelta` is already normalised to positive-is-good, so the sign of
 * the DISPLAYED label is the sign of the delta in the metric's reading:
 *   · a HIGHER_IS_BETTER metric beating its target reads "+240 bps vs Target";
 *   · a LOWER_IS_BETTER metric beating its cap reads "6d Under Target";
 *   · a LOWER_IS_BETTER metric missing its cap reads "+8d Over Target".
 */
export function formatFavorableDelta(
  direction: KpiDirection,
  unit: KpiUnit,
  favorableDelta: Decimal | null,
  actual: Decimal | null,
  target: Decimal | null,
): string | null {
  if (favorableDelta === null || actual === null || target === null) return null;
  const magnitude = (value: Decimal, forBps: boolean): string => {
    if (forBps) return `${value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0)} bps`;
    switch (unit) {
      case 'PERCENT':
        return `${value.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)}%`;
      case 'DAYS':
        return `${value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0)}d`;
      case 'RATIO':
        return `${value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}×`;
      case 'MONTHS':
        return `${value.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)} mo`;
      case 'MT':
        return `${value.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)} MT`;
      case 'USD':
        return `$${value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0)}`;
      default:
        return `₦${value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0)}`;
    }
  };

  const abs = favorableDelta.abs();

  if (direction === 'TARGET_BAND') {
    if (favorableDelta.isZero()) return 'Within band';
    const outside = unit === 'PERCENT' ? bpsFromPctPoints(abs) : abs;
    return `${favorableDelta.gt(0) ? '+' : '−'}${magnitude(outside, unit === 'PERCENT')} Outside Band`;
  }

  if (favorableDelta.isZero()) return 'At target';

  const isPctUnit = unit === 'PERCENT';
  const text = magnitude(isPctUnit ? bpsFromPctPoints(abs) : abs, isPctUnit);

  if (direction === 'HIGHER_IS_BETTER') {
    return favorableDelta.gt(0) ? `+${text} vs Target` : `−${text} Below Target`;
  }
  // LOWER_IS_BETTER: beating the cap is "Under"; missing it is "Over".
  return favorableDelta.gt(0) ? `${text} Under Target` : `+${text} Over Target`;
}

/**
 * Classify a single observation against a resolved target row.
 *
 * Zone model (three thresholds, three states):
 *   HIGHER_IS_BETTER  actual >= target → ON_TARGET
 *                     warning <= actual < target → WATCH
 *                     actual < warning → BREACH
 *   LOWER_IS_BETTER   actual <= target → ON_TARGET
 *                     target < actual <= warning → WATCH
 *                     actual > warning → BREACH
 *   TARGET_BAND       target <= actual <= bandUpper → ON_TARGET
 *                     warning <= actual < target → WATCH
 *                     actual < critical or actual > bandUpper → BREACH
 *
 * `criticalThreshold` is the "deep breach" line inside the BREACH zone: the
 * metric has crossed from a breach worth a conversation into the level the
 * Board resolution names as critical. `breachSeverity` reads it directly.
 */
export function classifyObservation(
  row: Pick<BoardTargetRow, 'direction' | 'targetValue' | 'warningThreshold' | 'criticalThreshold' | 'bandUpperTarget'>,
  actual: Decimal,
): KpiStatus {
  const target = toDecimal(row.targetValue);
  const warning = toDecimal(row.warningThreshold);
  const critical = toDecimal(row.criticalThreshold);
  const bandUpper = row.bandUpperTarget === null || row.bandUpperTarget === undefined ? null : toDecimal(row.bandUpperTarget);

  if (row.direction === 'HIGHER_IS_BETTER') {
    if (actual.gte(target)) return 'ON_TARGET';
    if (actual.gte(warning)) return 'WATCH';
    return 'BREACH';
  }
  if (row.direction === 'LOWER_IS_BETTER') {
    if (actual.lte(target)) return 'ON_TARGET';
    if (actual.lte(warning)) return 'WATCH';
    return 'BREACH';
  }
  // TARGET_BAND: outside the top of the band is a breach whatever the floor is.
  if (bandUpper !== null && actual.gt(bandUpper)) return 'BREACH';
  if (actual.gte(target)) return 'ON_TARGET';
  if (actual.lt(critical)) return 'BREACH';
  if (actual.gte(warning)) return 'WATCH';
  return 'BREACH';
}

export type BreachSeverity = 'NONE' | 'BREACH' | 'CRITICAL';

/** TRUE when the observation has crossed the Board's critical threshold. */
export function breachSeverity(
  row: Pick<BoardTargetRow, 'direction' | 'criticalThreshold' | 'bandUpperTarget'>,
  actual: Decimal | null,
): BreachSeverity {
  if (actual === null) return 'NONE';
  const critical = toDecimal(row.criticalThreshold);
  if (row.direction === 'HIGHER_IS_BETTER') return actual.lt(critical) ? 'CRITICAL' : 'BREACH';
  if (row.direction === 'LOWER_IS_BETTER') return actual.gt(critical) ? 'CRITICAL' : 'BREACH';
  const bandUpper = row.bandUpperTarget === null || row.bandUpperTarget === undefined ? null : toDecimal(row.bandUpperTarget);
  if (actual.lt(critical)) return 'CRITICAL';
  if (bandUpper !== null && actual.gt(bandUpper)) return 'CRITICAL';
  return 'BREACH';
}

/** Attainment: 0% at the critical line, 100% at target, clamped to [0, 100]. */
function attainmentFor(row: BoardTargetRow, actual: Decimal): Decimal {
  const target = toDecimal(row.targetValue);
  const critical = toDecimal(row.criticalThreshold);
  const span = target.minus(critical).abs();
  if (span.isZero()) return actual.eq(target) ? new Decimal(100) : new Decimal(0);
  const travelled = row.direction === 'LOWER_IS_BETTER'
    ? critical.minus(actual)
    : actual.minus(critical);
  const pct = travelled.div(span).times(100);
  if (pct.lt(0)) return new Decimal(0);
  if (pct.gt(100)) return new Decimal(100);
  return roundTo(pct, 1);
}

export interface EvaluateInput {
  metricKey: string;
  /** The observed value. `null` / `undefined` / a non-finite number → NO_DATA. */
  actual: Decimal | string | number | null | undefined;
  /** The resolved target row for the metric, or null when none is configured. */
  target: BoardTargetRow | null;
}

/**
 * Evaluate one observed metric against its resolved Board target.
 *
 * Any missing input (no observed value, no target row, a NaN / Infinity that
 * somehow reached here) yields `{status: 'NO_DATA', actual: null}` with null
 * for every threshold and the delta. This function can never throw and can
 * never return NaN.
 */
export function evaluateMetricAgainstTarget(input: EvaluateInput): BoardTargetEvaluation {
  const row = input.target;

  const rawActual = input.actual;
  let actual: Decimal | null = null;
  if (rawActual !== null && rawActual !== undefined) {
    const parsed = rawActual instanceof Decimal ? rawActual : new Decimal(rawActual);
    if (parsed.isFinite()) actual = parsed;
  }

  if (!row || actual === null) {
    return {
      metricKey: input.metricKey,
      status: 'NO_DATA',
      actual: null,
      targetValue: row ? toDecimal(row.targetValue) : null,
      warningThreshold: row ? toDecimal(row.warningThreshold) : null,
      criticalThreshold: row ? toDecimal(row.criticalThreshold) : null,
      bandUpperTarget: row && row.bandUpperTarget !== null && row.bandUpperTarget !== undefined ? toDecimal(row.bandUpperTarget) : null,
      direction: row?.direction ?? null,
      unit: row?.unit ?? null,
      boardResolutionRef: row?.boardResolutionRef ?? null,
      favorableDelta: null,
      formattedDeltaLabel: null,
      attainmentPct: null,
    };
  }

  const target = toDecimal(row.targetValue);
  const warning = toDecimal(row.warningThreshold);
  const critical = toDecimal(row.criticalThreshold);
  const bandUpper = row.bandUpperTarget !== null && row.bandUpperTarget !== undefined ? toDecimal(row.bandUpperTarget) : null;
  const status = classifyObservation(row, actual);

  let favorableDelta: Decimal;
  if (row.direction === 'HIGHER_IS_BETTER') {
    favorableDelta = actual.minus(target);
  } else if (row.direction === 'LOWER_IS_BETTER') {
    favorableDelta = target.minus(actual);
  } else {
    // TARGET_BAND — zero while inside, negative distance outside.
    if (actual.gte(target) && (bandUpper === null || actual.lte(bandUpper))) {
      favorableDelta = new Decimal(0);
    } else if (actual.lt(target)) {
      favorableDelta = actual.minus(target);
    } else {
      favorableDelta = (bandUpper ?? target).minus(actual);
    }
  }

  // Round the delta to the precision its unit is displayed at, so the label
  // and the chip agree.
  const scale = row.unit === 'PERCENT' || row.unit === 'RATIO' || row.unit === 'MONTHS' ? 4 : 2;
  const roundedDelta = roundTo(favorableDelta, scale);

  return {
    metricKey: input.metricKey,
    status,
    actual,
    targetValue: target,
    warningThreshold: warning,
    criticalThreshold: critical,
    bandUpperTarget: bandUpper,
    direction: row.direction,
    unit: row.unit,
    boardResolutionRef: row.boardResolutionRef,
    favorableDelta: roundedDelta,
    formattedDeltaLabel: formatFavorableDelta(row.direction, row.unit, roundedDelta, actual, target),
    attainmentPct: attainmentFor(row, actual),
  };
}

/** Evaluate every seeded metric for one scope; unobserved metrics read NO_DATA. */
export function evaluateMetricsAgainstTargets(
  observations: ReadonlyMap<string, Decimal | string | number | null | undefined>,
  rows: readonly BoardTargetRow[],
  scope: TargetScopeRequest,
): Map<string, BoardTargetEvaluation> {
  const resolved = resolveEffectiveTargets(rows, scope);
  const out = new Map<string, BoardTargetEvaluation>();
  for (const metric of BOARD_METRICS) {
    out.set(
      metric.metricKey,
      evaluateMetricAgainstTarget({
        metricKey: metric.metricKey,
        actual: observations.get(metric.metricKey) ?? null,
        target: resolved.get(metric.metricKey) ?? null,
      }),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
//  Read helpers
// ---------------------------------------------------------------------------

/**
 * Load the GOVERNING target set for a reporting scope.
 *
 * This is the loader the dashboards call. It routes through the executive
 * target engine so an ACTIVE_APPROVED target plan governs the KPI cards,
 * ratio ribbons, chart reference lines and breach badges; when no plan is
 * active it returns the evergreen `board_kpi_targets` rows (never a hardcoded
 * constant). Kept here as a thin wrapper so existing imports of
 * `loadBoardKpiTargets` keep their meaning, while new code can call this.
 */
export async function loadGoverningTargets(scope: {
  division?: BusinessDivision | null;
  farmSiteId?: string | null;
  fiscalYear?: number | null;
} = {}): Promise<{ targets: BoardTargetRow[]; governedByPlan: boolean }> {
  const { getActiveExecutiveTargets } = await import('@/services/fpa/executive-target-engine');
  const bundle = await getActiveExecutiveTargets(scope);
  return { targets: bundle.targets, governedByPlan: bundle.governedByPlan };
}

/** Load every active target row (one query — the drawer and the resolver share it). */
export async function loadBoardKpiTargets(options: { includeInactive?: boolean } = {}): Promise<BoardTargetRow[]> {
  const rows = await db.boardKpiTarget.findMany({
    where: options.includeInactive ? undefined : { isActive: true },
    orderBy: [{ category: 'asc' }, { metricKey: 'asc' }, { division: 'asc' }, { farmSiteId: 'asc' }, { fiscalYear: 'asc' }],
  });
  return rows as unknown as BoardTargetRow[];
}

export interface TargetCounts {
  onTarget: number;
  watch: number;
  breach: number;
  noData: number;
  total: number;
}

export function countTargetStatuses(evaluations: Iterable<BoardTargetEvaluation>): TargetCounts {
  const counts: TargetCounts = { onTarget: 0, watch: 0, breach: 0, noData: 0, total: 0 };
  for (const e of evaluations) {
    counts.total += 1;
    if (e.status === 'ON_TARGET') counts.onTarget += 1;
    else if (e.status === 'WATCH') counts.watch += 1;
    else if (e.status === 'BREACH') counts.breach += 1;
    else counts.noData += 1;
  }
  return counts;
}

/** Format an evaluated actual for display in the metric's own unit. */
export function formatMetricValue(value: Decimal | null, unit: KpiUnit | null): string {
  if (value === null) return '—';
  if (unit === null) return value.toFixed(2);
  switch (unit) {
    case 'PERCENT':
      return `${value.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)}%`;
    case 'DAYS':
      return `${value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0)}d`;
    case 'RATIO':
      return `${value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}×`;
    case 'MONTHS':
      return `${value.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)} mo`;
    case 'MT':
      return `${value.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)} MT`;
    case 'USD':
      return money(value).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0).replace(/^(-?)(\d)/, (_m, sign: string, digit: string) => `${sign}$${digit}`).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    default:
      return `₦${money(value).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
  }
}
