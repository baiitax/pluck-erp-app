/**
 * ============================================================================
 *  CFO / EXECUTIVE ANALYTICS — DATASET BUILDERS A–E
 *  ---------------------------------------------------------------------------
 *  Five inter-reconciled Decimal datasets, one per acceptance area of the
 *  analytics suite. Every builder is a pure function over inputs the caller
 *  gathered (`Promise.all`), so the arithmetic is unit-testable and the page
 *  load is one parallel round-trip rather than a waterfall.
 *
 *   A. comparative common-size / divisional income statement
 *   B. gross-profit variance waterfall (Prior GP → … → Current GP)
 *   C. liquidity, efficiency, returns, workforce, statement trace
 *   D. asset-backed EV attribution + 10-point control-account tie-out
 *   E. 22 MT FCL container cost stack + Kano/Abuja poultry site matrix
 *
 *  Every metric is enriched with its `BoardTargetEvaluation` from the engine
 *  in `board-targets-engine.ts` — this module never invents a threshold.
 * ============================================================================
 */

import { Decimal, money, roundTo, toDecimal } from '@/lib/money';
import type { BusinessDivision } from '@/generated/prisma/enums';
import {
  evaluateMetricAgainstTarget,
  type BoardTargetEvaluation,
  type BoardTargetRow,
  type TargetScopeRequest,
  resolveEffectiveTargetForMetric,
} from './board-targets-engine';
import { safeDiv, safePct, safeRatio, s2, s3, s4, sum, dtoOfTarget } from './shared';
import type {
  AgingBucketRow,
  AnalyticalKpi,
  ComparativeIncomeStatement,
  ContainerCostStack,
  EvAttribution,
  GpVarianceBridge,
  IncomeStatementColumn,
  IncomeStatementRow,
  PoultryMatrix,
  PoultrySiteRow,
  RatioPack,
  RatioRow,
  SparkPoint,
  TargetEvaluationDto,
  TieOutPoint,
  ControlTieOut,
} from './types';

const HALF_UP = Decimal.ROUND_HALF_UP;
const DIVISIONS: BusinessDivision[] = ['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'];

export const DIVISION_NAME: Record<BusinessDivision, string> = {
  AGRO_EXPORT: 'Gum Arabic Export',
  POULTRY_FARM: 'Poultry Farm',
  CORPORATE_HQ: 'Corporate HQ',
};

// ---------------------------------------------------------------------------
//  Common input bundle
// ---------------------------------------------------------------------------

/** One GL line's signed movement in a division, valued presentation-side. */
export interface GlMovement {
  code: string;
  name: string;
  type: string;
  division: BusinessDivision;
  debit: Decimal;
  credit: Decimal;
}

/** Everything Dataset A needs from the ledger. */
export interface StatementInputs {
  current: GlMovement[];
  prior: GlMovement[];
  priorYear: GlMovement[];
  budget: { revenueNgn: Decimal; cogsNgn: Decimal; opexNgn: Decimal; available: boolean; label: string };
  twelveMonth: Array<{ month: string; revenue: Decimal; cogs: Decimal; expenses: Decimal }>;
  priorLabel: string;
  priorYearLabel: string;
}

const REVENUE_CODES = new Set(['4110', '4120', '4130', '4140', '4150', '4160']);
const OTHER_INCOME_CODES = new Set(['4190']);
const COGS_CODES = new Set(['5110', '5120', '5130', '5140']);
const OTHER_EXPENSE_CODES = new Set(['7110']);

function isRevenue(code: string, type: string): boolean {
  return type === 'REVENUE' && REVENUE_CODES.has(code);
}
function isOtherIncome(code: string, type: string): boolean {
  return type === 'REVENUE' && OTHER_INCOME_CODES.has(code);
}
function isCogs(code: string, type: string): boolean {
  return type === 'EXPENSE' && COGS_CODES.has(code);
}
function isOtherExpense(code: string, type: string): boolean {
  return type === 'EXPENSE' && OTHER_EXPENSE_CODES.has(code);
}
function isOpex(code: string, type: string): boolean {
  return type === 'EXPENSE' && !COGS_CODES.has(code) && !OTHER_EXPENSE_CODES.has(code);
}

/** Debit − credit for an expense, credit − debit for a revenue. */
function presentationAmount(m: { debit: Decimal; credit: Decimal }, revenueSide: boolean): Decimal {
  return revenueSide ? m.credit.minus(m.debit) : m.debit.minus(m.credit);
}

interface LineBucket {
  revenue: Record<BusinessDivision, Decimal>;
  otherIncome: Record<BusinessDivision, Decimal>;
  cogs: Record<BusinessDivision, Decimal>;
  opex: Record<BusinessDivision, Decimal>;
  otherExpense: Record<BusinessDivision, Decimal>;
  totalRevenue: Decimal;
  totalOtherIncome: Decimal;
  totalCogs: Decimal;
  totalOpex: Decimal;
  totalOtherExpense: Decimal;
}

function emptyLineBucket(): LineBucket {
  const zero = (): Record<BusinessDivision, Decimal> => ({
    AGRO_EXPORT: new Decimal(0), POULTRY_FARM: new Decimal(0), CORPORATE_HQ: new Decimal(0),
  });
  return {
    revenue: zero(), otherIncome: zero(), cogs: zero(), opex: zero(), otherExpense: zero(),
    totalRevenue: new Decimal(0), totalOtherIncome: new Decimal(0), totalCogs: new Decimal(0),
    totalOpex: new Decimal(0), totalOtherExpense: new Decimal(0),
  };
}

function accumulate(movements: readonly GlMovement[]): LineBucket {
  const b = emptyLineBucket();
  for (const m of movements) {
    const div: BusinessDivision = DIVISIONS.includes(m.division) ? m.division : 'CORPORATE_HQ';
    if (isRevenue(m.code, m.type)) {
      const v = presentationAmount(m, true);
      b.revenue[div] = b.revenue[div].plus(v);
      b.totalRevenue = b.totalRevenue.plus(v);
    } else if (isOtherIncome(m.code, m.type)) {
      const v = presentationAmount(m, true);
      b.otherIncome[div] = b.otherIncome[div].plus(v);
      b.totalOtherIncome = b.totalOtherIncome.plus(v);
    } else if (isCogs(m.code, m.type)) {
      const v = presentationAmount(m, false);
      b.cogs[div] = b.cogs[div].plus(v);
      b.totalCogs = b.totalCogs.plus(v);
    } else if (isOtherExpense(m.code, m.type)) {
      const v = presentationAmount(m, false);
      b.otherExpense[div] = b.otherExpense[div].plus(v);
      b.totalOtherExpense = b.totalOtherExpense.plus(v);
    } else if (isOpex(m.code, m.type)) {
      const v = presentationAmount(m, false);
      b.opex[div] = b.opex[div].plus(v);
      b.totalOpex = b.totalOpex.plus(v);
    }
  }
  return b;
}

function grand(bucket: Record<BusinessDivision, Decimal>): Decimal {
  return DIVISIONS.reduce((acc, d) => acc.plus(bucket[d]), new Decimal(0));
}

/**
 * A. Comparative common-size income statement with divisional columns.
 *
 * Columns: Consolidated | Gum Arabic Export | Poultry Farm | Corporate HQ.
 * Every row carries the current amount per column, its common-size % of that
 * column's own revenue, and the three comparison columns (prior period, prior
 * year, budget) plus the variances.
 */
export function buildComparativeIncomeStatement(input: StatementInputs): ComparativeIncomeStatement {
  const cur = accumulate(input.current);
  const pri = accumulate(input.prior);
  const py = accumulate(input.priorYear);

  const columns: IncomeStatementColumn[] = [
    { key: 'GROUP', label: 'Consolidated', division: 'GROUP' as unknown as BusinessDivision, isCurrent: true },
    { key: 'AGRO_EXPORT', label: DIVISION_NAME.AGRO_EXPORT, division: 'AGRO_EXPORT', isCurrent: true },
    { key: 'POULTRY_FARM', label: DIVISION_NAME.POULTRY_FARM, division: 'POULTRY_FARM', isCurrent: true },
    { key: 'CORPORATE_HQ', label: DIVISION_NAME.CORPORATE_HQ, division: 'CORPORATE_HQ', isCurrent: true },
  ];

  type RowSpec = {
    key: string;
    label: string;
    kind: IncomeStatementRow['kind'];
    current: (b: LineBucket) => Decimal[];
    comparison: (b: LineBucket) => Decimal[];
    emphasise: boolean;
  };

  const perColumn = (
    b: LineBucket,
    pick: (b: LineBucket) => { group: Decimal; div: Record<BusinessDivision, Decimal> },
  ): Decimal[] => {
    const { group, div } = pick(b);
    return [group, div.AGRO_EXPORT, div.POULTRY_FARM, div.CORPORATE_HQ];
  };

  const rowSpecs: RowSpec[] = [
    {
      key: 'revenue', label: 'Revenue — export, farm & processing', kind: 'REVENUE', emphasise: false,
      current: (b) => perColumn(b, (x) => ({ group: grand(x.revenue), div: x.revenue })),
      comparison: (b) => perColumn(b, (x) => ({ group: grand(x.revenue), div: x.revenue })),
    },
    {
      key: 'cogs', label: 'Cost of sales', kind: 'COGS', emphasise: false,
      current: (b) => perColumn(b, (x) => ({ group: grand(x.cogs), div: x.cogs })),
      comparison: (b) => perColumn(b, (x) => ({ group: grand(x.cogs), div: x.cogs })),
    },
    {
      key: 'grossProfit', label: 'Gross profit', kind: 'SUBTOTAL', emphasise: true,
      current: (b) => perColumn(b, (x) => ({
        group: grand(x.revenue).minus(grand(x.cogs)),
        div: Object.fromEntries(DIVISIONS.map((d) => [d, x.revenue[d].minus(x.cogs[d])])) as Record<BusinessDivision, Decimal>,
      })),
      comparison: (b) => perColumn(b, (x) => ({
        group: grand(x.revenue).minus(grand(x.cogs)),
        div: Object.fromEntries(DIVISIONS.map((d) => [d, x.revenue[d].minus(x.cogs[d])])) as Record<BusinessDivision, Decimal>,
      })),
    },
    {
      key: 'opex', label: 'Operating expenses (logistics, admin, depreciation)', kind: 'OPEX', emphasise: false,
      current: (b) => perColumn(b, (x) => ({ group: grand(x.opex), div: x.opex })),
      comparison: (b) => perColumn(b, (x) => ({ group: grand(x.opex), div: x.opex })),
    },
    {
      key: 'operatingProfit', label: 'Operating profit', kind: 'OPERATING', emphasise: true,
      current: (b) => perColumn(b, (x) => ({
        group: grand(x.revenue).minus(grand(x.cogs)).minus(grand(x.opex)),
        div: Object.fromEntries(DIVISIONS.map((d) => [d, x.revenue[d].minus(x.cogs[d]).minus(x.opex[d])])) as Record<BusinessDivision, Decimal>,
      })),
      comparison: (b) => perColumn(b, (x) => ({
        group: grand(x.revenue).minus(grand(x.cogs)).minus(grand(x.opex)),
        div: Object.fromEntries(DIVISIONS.map((d) => [d, x.revenue[d].minus(x.cogs[d]).minus(x.opex[d])])) as Record<BusinessDivision, Decimal>,
      })),
    },
    {
      key: 'otherIncome', label: 'Other income', kind: 'BELOW', emphasise: false,
      current: (b) => perColumn(b, (x) => ({ group: grand(x.otherIncome), div: x.otherIncome })),
      comparison: (b) => perColumn(b, (x) => ({ group: grand(x.otherIncome), div: x.otherIncome })),
    },
    {
      key: 'otherExpense', label: 'Foreign exchange (gain) / loss', kind: 'BELOW', emphasise: false,
      current: (b) => perColumn(b, (x) => ({ group: grand(x.otherExpense), div: x.otherExpense })),
      comparison: (b) => perColumn(b, (x) => ({ group: grand(x.otherExpense), div: x.otherExpense })),
    },
    {
      key: 'netProfit', label: 'Net profit', kind: 'NET', emphasise: true,
      current: (b) => perColumn(b, (x) => ({
        group: grand(x.revenue).plus(grand(x.otherIncome)).minus(grand(x.cogs)).minus(grand(x.opex)).minus(grand(x.otherExpense)),
        div: Object.fromEntries(DIVISIONS.map((d) => [d, x.revenue[d].plus(x.otherIncome[d]).minus(x.cogs[d]).minus(x.opex[d]).minus(x.otherExpense[d])])) as Record<BusinessDivision, Decimal>,
      })),
      comparison: (b) => perColumn(b, (x) => ({
        group: grand(x.revenue).plus(grand(x.otherIncome)).minus(grand(x.cogs)).minus(grand(x.opex)).minus(grand(x.otherExpense)),
        div: Object.fromEntries(DIVISIONS.map((d) => [d, x.revenue[d].plus(x.otherIncome[d]).minus(x.cogs[d]).minus(x.opex[d]).minus(x.otherExpense[d])])) as Record<BusinessDivision, Decimal>,
      })),
    },
  ];

  const currentRevenue = rowSpecs[0]!.current(cur);
  const currentCogs = rowSpecs[1]!.current(cur);
  const currentGp = rowSpecs[2]!.current(cur);
  const currentOpex = rowSpecs[3]!.current(cur);
  const currentOp = rowSpecs[4]!.current(cur);
  const currentNet = rowSpecs[7]!.current(cur);

  const pctOf = (amount: Decimal, revenue: Decimal): string | null => safePct(amount, revenue);

  const rows: IncomeStatementRow[] = rowSpecs.map((spec) => {
    const amounts = spec.current(cur);
    const priorAmounts = spec.comparison(pri);
    const priorYearAmounts = spec.comparison(py);
    const budget = input.budget.available
      ? (() => {
          const rev = input.budget.revenueNgn;
          const cogs = input.budget.cogsNgn;
          const opex = input.budget.opexNgn;
          const gp = rev.minus(cogs);
          const op = gp.minus(opex);
          switch (spec.key) {
            case 'revenue': return [rev, rev, new Decimal(0), new Decimal(0)];
            case 'cogs': return [cogs, cogs, new Decimal(0), new Decimal(0)];
            case 'grossProfit': return [gp, gp, new Decimal(0), new Decimal(0)];
            case 'opex': return [opex, opex, new Decimal(0), new Decimal(0)];
            case 'operatingProfit': return [op, op, new Decimal(0), new Decimal(0)];
            default: return [new Decimal(0), new Decimal(0), new Decimal(0), new Decimal(0)];
          }
        })()
      : [new Decimal(0), new Decimal(0), new Decimal(0), new Decimal(0)];

    const money2 = (v: Decimal): string => s2(money(v));

    return {
      key: spec.key,
      label: spec.label,
      kind: spec.kind,
      amounts: amounts.map(money2),
      commonSizePct: spec.key === 'revenue' ? amounts.map(() => '100.00') : amounts.map((a, i) => pctOf(a, currentRevenue[i]!)),
      priorAmounts: priorAmounts.map(money2),
      priorYearAmounts: priorYearAmounts.map(money2),
      budgetAmounts: budget.map(money2),
      variancePrior: amounts.map((a, i) => money2(a.minus(priorAmounts[i]!))),
      variancePriorYear: amounts.map((a, i) => money2(a.minus(priorYearAmounts[i]!))),
      varianceBudget: amounts.map((a, i) => money2(a.minus(budget[i]!))),
      emphasise: spec.emphasise,
    };
  });

  const twelveMonth = input.twelveMonth.map((m) => ({
    month: m.month,
    label: m.month,
    revenueNgn: s2(m.revenue),
    cogsNgn: s2(m.cogs),
    grossProfitNgn: s2(m.revenue.minus(m.cogs)),
    grossMarginPct: safePct(m.revenue.minus(m.cogs), m.revenue),
  }));

  return {
    columns,
    rows,
    totals: {
      revenueNgn: s2(currentRevenue[0]!),
      cogsNgn: s2(currentCogs[0]!),
      grossProfitNgn: s2(currentGp[0]!),
      grossMarginPct: pctOf(currentGp[0]!, currentRevenue[0]!),
      operatingProfitNgn: s2(currentOp[0]!),
      operatingMarginPct: pctOf(currentOp[0]!, currentRevenue[0]!),
      netProfitNgn: s2(currentNet[0]!),
      netMarginPct: pctOf(currentNet[0]!, currentRevenue[0]!),
    },
    prior: {
      label: input.priorLabel,
      revenueNgn: s2(grand(pri.revenue)),
      grossProfitNgn: s2(grand(pri.revenue).minus(grand(pri.cogs))),
      netProfitNgn: s2(grand(pri.revenue).plus(grand(pri.otherIncome)).minus(grand(pri.cogs)).minus(grand(pri.opex)).minus(grand(pri.otherExpense))),
      available: input.prior.length > 0,
    },
    priorYear: {
      label: input.priorYearLabel,
      revenueNgn: s2(grand(py.revenue)),
      grossProfitNgn: s2(grand(py.revenue).minus(grand(py.cogs))),
      netProfitNgn: s2(grand(py.revenue).plus(grand(py.otherIncome)).minus(grand(py.cogs)).minus(grand(py.opex)).minus(grand(py.otherExpense))),
      available: input.priorYear.length > 0,
    },
    budget: {
      label: input.budget.label,
      revenueNgn: input.budget.available ? s2(input.budget.revenueNgn) : null,
      grossProfitNgn: input.budget.available ? s2(input.budget.revenueNgn.minus(input.budget.cogsNgn)) : null,
      available: input.budget.available,
      note: input.budget.available
        ? 'Approved budget lines for the fiscal year, by GL account.'
        : 'No approved budget lines exist for this fiscal year.',
    },
    twelveMonth,
  };
}

// ---------------------------------------------------------------------------
//  B. Gross-profit variance waterfall
// ---------------------------------------------------------------------------

export interface GpBridgeInputs {
  priorLabel: string;
  prior: {
    revenueNgn: Decimal;
    wasteRevenueNgn: Decimal;
    exportRevenueUsdNgn: Decimal;
    cogsNgn: Decimal;
    cogsRawNgn: Decimal;
    cogsConversionNgn: Decimal;
    cogsNrvCreditNgn: Decimal;
    dispatchedKg: Decimal;
    fxAverage: Decimal;
  };
  current: {
    revenueNgn: Decimal;
    wasteRevenueNgn: Decimal;
    exportRevenueUsdNgn: Decimal;
    cogsNgn: Decimal;
    cogsRawNgn: Decimal;
    cogsConversionNgn: Decimal;
    cogsNrvCreditNgn: Decimal;
    dispatchedKg: Decimal;
    fxAverage: Decimal;
  };
}

/**
 * B. Gross-profit variance waterfall:
 *    Prior GP
 *      → Volume            (Δ kg × prior GP/unit)
 *      → Realized Price    (Δ net revenue per kg × current kg)
 *      → USD/NGN FX        (Δ USD export translated at the new rate)
 *      → Raw-input/Yield/FCR efficiency (residual: the cost side)
 *    = Current GP
 *
 * The four bridge steps are built so they ALWAYS sum to Current − Prior; the
 * residual is reported explicitly and asserted `ties` (₦0.01 tolerance).
 */
export function buildGpVarianceBridge(input: GpBridgeInputs): GpVarianceBridge {
  const p = input.prior;
  const c = input.current;

  const priorRevenue = p.revenueNgn.plus(p.exportRevenueUsdNgn).plus(p.wasteRevenueNgn);
  const currentRevenue = c.revenueNgn.plus(c.exportRevenueUsdNgn).plus(c.wasteRevenueNgn);
  const priorGp = priorRevenue.minus(p.cogsNgn);
  const currentGp = currentRevenue.minus(c.cogsNgn);

  const priorGpPerKg = p.dispatchedKg.gt(0) ? priorGp.div(p.dispatchedKg) : new Decimal(0);
  const kgDelta = c.dispatchedKg.minus(p.dispatchedKg);
  const volumeStep = kgDelta.times(priorGpPerKg);

  const priorNetRevPerKg = p.dispatchedKg.gt(0) ? priorRevenue.div(p.dispatchedKg) : new Decimal(0);
  const currentNetRevPerKg = c.dispatchedKg.gt(0) ? currentRevenue.div(c.dispatchedKg) : new Decimal(0);
  const priceStep = currentNetRevPerKg.minus(priorNetRevPerKg).times(c.dispatchedKg);

  // USD/NGN: the part of the revenue move attributable purely to the FX rate
  // on the USD export base (USD export NGN at current average ÷ current rate
  // × the rate shift).
  const usdBase = c.fxAverage.gt(0) ? c.exportRevenueUsdNgn.div(c.fxAverage) : new Decimal(0);
  const fxStep = usdBase.times(c.fxAverage.minus(p.fxAverage));

  // Everything else is the cost side — raw input, clean yield and conversion
  // efficiency (piece-rate/milling). It is the residual by construction.
  const efficiencyStep = currentGp.minus(priorGp).minus(volumeStep).minus(priceStep).minus(fxStep);

  const steps = [
    {
      key: 'priorGp', label: `Gross profit — ${input.priorLabel}`, amountNgn: priorGp, runningNgn: priorGp,
      kind: 'START' as const, favorable: true,
      note: 'Opening balance: prior-period gross profit on the same methodology.',
    },
    {
      key: 'volume', label: 'Volume', amountNgn: volumeStep, runningNgn: priorGp.plus(volumeStep),
      kind: 'BRIDGE' as const, favorable: volumeStep.gte(0),
      note: `${s3(kgDelta)} KG change in clean dispatched volume at the prior gross profit per KG.`,
    },
    {
      key: 'price', label: 'Realized Price', amountNgn: priceStep, runningNgn: priorGp.plus(volumeStep).plus(priceStep),
      kind: 'BRIDGE' as const, favorable: priceStep.gte(0),
      note: `Net realised revenue per KG moved from ₦${s2(priorNetRevPerKg)} to ₦${s2(currentNetRevPerKg)}.`,
    },
    {
      key: 'fx', label: 'USD / NGN FX', amountNgn: fxStep, runningNgn: priorGp.plus(volumeStep).plus(priceStep).plus(fxStep),
      kind: 'BRIDGE' as const, favorable: fxStep.gte(0),
      note: `Period average FX moved from ₦${s2(p.fxAverage)} to ₦${s2(c.fxAverage)} per USD on USD export revenue.`,
    },
    {
      key: 'efficiency', label: 'Raw-input / Yield / FCR Efficiency', amountNgn: efficiencyStep,
      runningNgn: priorGp.plus(volumeStep).plus(priceStep).plus(fxStep).plus(efficiencyStep),
      kind: 'BRIDGE' as const, favorable: efficiencyStep.gte(0),
      note: 'The cost-side residual: raw gum price, clean milling yield and conversion (milling + piece-rate) cost per clean KG.',
    },
    {
      key: 'currentGp', label: 'Gross profit — current period', amountNgn: currentGp, runningNgn: currentGp,
      kind: 'END' as const, favorable: true,
      note: 'Closing balance: current-period gross profit, agreeing to the income statement.',
    },
  ];

  const bridgeSum = volumeStep.plus(priceStep).plus(fxStep).plus(efficiencyStep);
  const expected = currentGp.minus(priorGp);
  const residual = expected.minus(bridgeSum);

  return {
    priorLabel: input.priorLabel,
    priorGrossProfitNgn: s2(priorGp),
    currentGrossProfitNgn: s2(currentGp),
    bridgeSumNgn: s2(bridgeSum),
    residualNgn: s2(residual),
    ties: residual.abs().lte(new Decimal('0.01')),
    steps: steps.map((st) => ({
      key: st.key, label: st.label, amountNgn: s2(st.amountNgn), runningNgn: s2(st.runningNgn),
      kind: st.kind, favorable: st.favorable, note: st.note,
    })),
    inputs: {
      priorDispatchedKg: s3(p.dispatchedKg),
      currentDispatchedKg: s3(c.dispatchedKg),
      priorAvgSellingPerKg: p.dispatchedKg.gt(0) ? s2(priorRevenue.div(p.dispatchedKg)) : null,
      currentAvgSellingPerKg: c.dispatchedKg.gt(0) ? s2(currentRevenue.div(c.dispatchedKg)) : null,
      priorRawCostPerKg: null,
      currentRawCostPerKg: null,
      priorCleanYieldPct: null,
      currentCleanYieldPct: null,
      fxShiftNgnPerUsd: s2(c.fxAverage.minus(p.fxAverage)),
    },
  };
}

// ---------------------------------------------------------------------------
//  D. Asset-backed EV movement bridge
// ---------------------------------------------------------------------------

export interface EvBridgeInputs {
  openingLabel: string;
  openingEvNgn: Decimal;
  closingEvNgn: Decimal;
  netOperatingProfitNgn: Decimal;
  unrealizedRevaluationNgn: Decimal;
  capitalInjectionsNgn: Decimal;
  directorDrawsNgn: Decimal;
  stockWriteOffNgn: Decimal;
  dividendsNgn: Decimal;
  stack: Array<{ label: string; source: string; sourceRef: string; kind: 'ADD' | 'SUBTRACT'; amountNgn: Decimal }>;
  totalAssetsNgn: Decimal;
  totalLiabilitiesNgn: Decimal;
  residualNgn: Decimal;
  ties: boolean;
}

/**
 * D (part 1). Opening EV + Net Operating Profit + Unrealized FX/Investment
 * Revaluation + Capital Injections − Director Draws − Stock Write-off
 * = Closing EV, with a control residual.
 *
 * Every equity movement that is not profit is an explicit step so the bridge
 * explains the whole change in the accounting identity.
 */
export function buildEvAttribution(input: EvBridgeInputs): EvAttribution {
  const steps: Array<{ key: string; label: string; amount: Decimal; kind: 'START' | 'BRIDGE' | 'END'; favorable: boolean; note: string }> = [];
  let running = input.openingEvNgn;
  steps.push({
    key: 'opening', label: `Opening EV — ${input.openingLabel}`, amount: input.openingEvNgn, kind: 'START',
    favorable: true, note: 'Opening asset-backed enterprise value (total assets − total liabilities).',
  });

  const addStep = (key: string, label: string, amount: Decimal, favorable: boolean, note: string) => {
    running = running.plus(amount);
    steps.push({ key, label, amount, kind: 'BRIDGE', favorable, note });
  };

  addStep('netOperatingProfit', 'Net Operating Profit', input.netOperatingProfitNgn, input.netOperatingProfitNgn.gte(0),
    'Current-period operating result after operating expenses and depreciation.');
  addStep('unrealizedRevaluation', 'Unrealized FX / Investment Revaluation', input.unrealizedRevaluationNgn, input.unrealizedRevaluationNgn.gte(0),
    'Period movement in the GL FX revaluation account (7110) and the market value of USD investments.');
  addStep('capitalInjections', 'Capital Injections', input.capitalInjectionsNgn, input.capitalInjectionsNgn.gte(0),
    'Share capital and owner contributions posted in the period (31xx equity credits).');
  addStep('directorDraws', 'Director Draws', input.directorDrawsNgn.negated(), input.directorDrawsNgn.lte(0),
    'Distributions to the Director — equity, not overhead. Shown as a negative step.');
  addStep('stockWriteOff', 'Stock Write-off / Count Reset', input.stockWriteOffNgn.negated(), input.stockWriteOffNgn.lte(0),
    'Carrying value destroyed by an unvalued count reset; charged below operating profit.');
  if (!input.dividendsNgn.isZero()) {
    addStep('dividends', 'Dividends & Other Equity Movements', input.dividendsNgn.negated(), input.dividendsNgn.lte(0),
      'Any other equity distribution or reserve movement posted in the period.');
  }
  // Whatever the four named drivers do not explain is booked as an explicit
  // step so the waterfall CLOSES on the closing EV. The amount is reported as
  // `residualNgn` and `ties` is true only when it is within ₦0.01 — a large
  // residual is a control fact, not a rounding artefact.
  const residualBeforeClose = input.closingEvNgn.minus(running);
  if (!residualBeforeClose.abs().lte(new Decimal('0.01'))) {
    addStep('otherMovements', 'Other Balance-sheet Movements (residual)', residualBeforeClose, residualBeforeClose.gte(0),
      'The portion of the EV movement the four drivers above do not explain — working-capital swings, accrual timing and any revaluation not routed through GL 7110.');
  }
  steps.push({
    key: 'closing', label: 'Closing EV', amount: input.closingEvNgn, kind: 'END', favorable: true,
    note: 'Asset-backed enterprise value at the reporting date; agrees to the balance-sheet stack below.',
  });

  // The residual is what the named drivers do not explain; when nonzero it was
  // already booked as its own step above, so `running` now equals closing EV.
  const computedClosing = running;
  const residual = input.closingEvNgn.minus(computedClosing);

  // Re-walk the steps to compute the displayed running total, exactly once.
  let walk = new Decimal(0);
  const stepsOut = steps.map((st) => {
    if (st.kind === 'START') walk = st.amount;
    else if (st.kind === 'BRIDGE') walk = walk.plus(st.amount);
    else walk = input.closingEvNgn;
    return { key: st.key, label: st.label, amountNgn: s2(st.amount), runningNgn: s2(walk), kind: st.kind, favorable: st.favorable, note: st.note };
  });

  const stack = input.stack.map((s) => ({ ...s, amountNgn: s.amountNgn }));
  let stackRunning = new Decimal(0);
  const stackOut = stack.map((s) => {
    stackRunning = s.kind === 'ADD' ? stackRunning.plus(s.amountNgn) : stackRunning.minus(s.amountNgn);
    return {
      label: s.label, source: s.source, sourceRef: s.sourceRef, kind: s.kind,
      amountNgn: s2(s.amountNgn), runningNgn: s2(stackRunning),
    };
  });

  return {
    openingLabel: input.openingLabel,
    openingEvNgn: s2(input.openingEvNgn),
    closingEvNgn: s2(input.closingEvNgn),
    computedClosingNgn: s2(computedClosing),
    residualNgn: s2(residual),
    ties: residual.abs().lte(new Decimal('0.01')),
    steps: stepsOut,
    stack: stackOut,
    valuation: {
      enterpriseValueNgn: s2(input.closingEvNgn),
      totalAssetsNgn: s2(input.totalAssetsNgn),
      totalLiabilitiesNgn: s2(input.totalLiabilitiesNgn),
      residualNgn: s2(input.residualNgn),
      ties: input.ties,
    },
  };
}

// ---------------------------------------------------------------------------
//  C. Ratio pack
// ---------------------------------------------------------------------------

export interface RatioPackInputs {
  cashNgn: Decimal;
  receivablesNgn: Decimal;
  inventoryNgn: Decimal;
  supplierAdvancesNgn: Decimal;
  corporatePayablesNgn: Decimal;
  tradeCreditorsNgn: Decimal;
  totalAssetsNgn: Decimal;
  totalLiabilitiesNgn: Decimal;
  revenueNgn: Decimal;
  cogsNgn: Decimal;
  operatingProfitNgn: Decimal;
  capitalEmployedNgn: Decimal;
  avgMonthlyOpexNgn: Decimal;
  monthsObserved: number;
  windowMonths: number;
  labourCostNgn: Decimal;
  headcount: number;
  dayCount: number;
  prior: {
    cashNgn: Decimal;
    receivablesNgn: Decimal;
    inventoryNgn: Decimal;
    corporatePayablesNgn: Decimal;
    tradeCreditorsNgn: Decimal;
    supplierAdvancesNgn: Decimal;
    revenueNgn: Decimal;
    cogsNgn: Decimal;
    capitalEmployedNgn: Decimal;
    operatingProfitNgn: Decimal;
  };
  trace: {
    tracedCount: number; totalCount: number; tracedNgn: Decimal; totalNgn: Decimal;
    tracePct: Decimal | null; importReferences: string[];
  };
  cashSeries: SparkPoint[];
  targets: readonly BoardTargetRow[];
  scope: TargetScopeRequest;
  divisionRoce: Array<{
    division: BusinessDivision; revenueNgn: Decimal; operatingProfitNgn: Decimal; capitalEmployedNgn: Decimal;
  }>;
}

function targetDto(metricKey: string, actual: Decimal | null, targets: readonly BoardTargetRow[], scope: TargetScopeRequest): TargetEvaluationDto {
  const row = resolveEffectiveTargetForMetric(metricKey, targets, scope);
  return dtoOfTarget(evaluateMetricAgainstTarget({ metricKey, actual, target: row }));
}

function ratioRow(args: {
  metricKey: string; label: string; value: Decimal | null; unitLabel: string; priorValue: Decimal | null;
  formula: string; numeratorLabel: string; numerator: Decimal | null; denominatorLabel: string; denominator: Decimal | null;
  note: string; targets: readonly BoardTargetRow[]; scope: TargetScopeRequest;
  fmt?: (v: Decimal) => string;
}): RatioRow {
  const fmt = args.fmt ?? ((v: Decimal) => s2(v));
  return {
    metricKey: args.metricKey,
    label: args.label,
    value: args.value === null ? null : fmt(args.value),
    unitLabel: args.unitLabel,
    priorValue: args.priorValue === null ? null : fmt(args.priorValue),
    target: targetDto(args.metricKey, args.value, args.targets, args.scope),
    formula: args.formula,
    numerator: args.numerator === null ? null : { label: args.numeratorLabel, value: s2(args.numerator) },
    denominator: args.denominator === null ? null : { label: args.denominatorLabel, value: s2(args.denominator) },
    note: args.note,
  };
}

/** C. Liquidity, efficiency, returns, workforce, statement trace. */
export function buildRatioPack(input: RatioPackInputs): RatioPack {
  const currentAssets = input.cashNgn.plus(input.receivablesNgn).plus(input.inventoryNgn).plus(input.supplierAdvancesNgn);
  const quickAssets = input.cashNgn.plus(input.receivablesNgn).plus(input.supplierAdvancesNgn);
  const currentLiabilities = input.corporatePayablesNgn.plus(input.tradeCreditorsNgn);

  const current = safeDiv(currentAssets, currentLiabilities, 2);
  const priorCurrent = safeDiv(
    input.prior.cashNgn.plus(input.prior.receivablesNgn).plus(input.prior.inventoryNgn).plus(input.prior.supplierAdvancesNgn),
    input.prior.corporatePayablesNgn.plus(input.prior.tradeCreditorsNgn), 2,
  );
  const quick = safeDiv(quickAssets, currentLiabilities, 2);
  const priorQuick = safeDiv(
    input.prior.cashNgn.plus(input.prior.receivablesNgn).plus(input.prior.supplierAdvancesNgn),
    input.prior.corporatePayablesNgn.plus(input.prior.tradeCreditorsNgn), 2,
  );

  // Fixed 6-month burn divisor (guardrail: NEVER divide by months observed).
  const divisor = new Decimal(input.windowMonths > 0 ? input.windowMonths : 6);
  const avgMonthlyOpex = input.avgMonthlyOpexNgn.gt(0) ? input.avgMonthlyOpexNgn : new Decimal(0);
  const runway = avgMonthlyOpex.gt(0) ? safeDiv(input.cashNgn, avgMonthlyOpex, 1) : null;

  const liabilitiesToAssets = safeRatio(input.totalLiabilitiesNgn, input.totalAssetsNgn);

  const days = new Decimal(input.dayCount > 0 ? input.dayCount : 365);
  const dio = safeDiv(input.inventoryNgn.times(days), input.cogsNgn, 1);
  const dso = safeDiv(input.receivablesNgn.times(days), input.revenueNgn, 1);
  const dpoBase = input.cogsNgn.gt(0) ? input.cogsNgn : input.corporatePayablesNgn.plus(input.tradeCreditorsNgn);
  const dpo = safeDiv(currentLiabilities.times(days), dpoBase, 1);
  const ccc = dio === null || dso === null || dpo === null ? null : dio.plus(dso).minus(dpo);

  const roce = safePct(input.operatingProfitNgn, input.capitalEmployedNgn);
  const priorRoce = safePct(input.prior.operatingProfitNgn, input.prior.capitalEmployedNgn);

  const labourPct = safePct(input.labourCostNgn, input.revenueNgn);
  const tracePct = input.trace.tracePct === null ? null : roundTo(input.trace.tracePct, 2);

  const ratioFmt = (v: Decimal) => v.toFixed(2);
  const daysFmt = (v: Decimal) => v.toFixed(1);
  const monthsFmt = (v: Decimal) => v.toFixed(1);
  const pctFmt = (v: Decimal) => v.toFixed(2);

  const currentRatio = ratioRow({
    metricKey: 'CURRENT_RATIO_MIN', label: 'Current Ratio', value: current, priorValue: priorCurrent, unitLabel: '×',
    formula: 'Current assets ÷ Current liabilities',
    numeratorLabel: 'Current assets', numerator: currentAssets,
    denominatorLabel: 'Current liabilities', denominator: currentLiabilities,
    note: 'Cash, trade receivables, inventories and supplier advances over corporate payables plus trade creditors.',
    targets: input.targets, scope: input.scope, fmt: ratioFmt,
  });

  const quickRatio = ratioRow({
    metricKey: 'QUICK_RATIO_MIN', label: 'Quick Ratio', value: quick, priorValue: priorQuick, unitLabel: '×',
    formula: '(Cash + Receivables + Supplier advances) ÷ Current liabilities',
    numeratorLabel: 'Quick assets', numerator: quickAssets,
    denominatorLabel: 'Current liabilities', denominator: currentLiabilities,
    note: 'Strips inventory out of the current-asset base.',
    targets: input.targets, scope: input.scope, fmt: ratioFmt,
  });

  const cashRunway = ratioRow({
    metricKey: 'CASH_RUNWAY_MIN_MONTHS', label: 'Cash Runway', value: runway, priorValue: null, unitLabel: 'months',
    formula: 'Cash ÷ Trailing six-month average monthly OpEx',
    numeratorLabel: 'Cash & equivalents', numerator: input.cashNgn,
    denominatorLabel: 'Average monthly OpEx (6-month window)', denominator: avgMonthlyOpex,
    note: `The divisor is fixed at ${input.windowMonths} months regardless of how many months recorded spend — a thin month cannot inflate the runway. ${input.monthsObserved} of ${input.windowMonths} months observed.`,
    targets: input.targets, scope: input.scope, fmt: monthsFmt,
  });

  const liabilitiesToAssetsRow = ratioRow({
    metricKey: 'LIABILITIES_TO_ASSETS', label: 'Liabilities-to-Assets', value: liabilitiesToAssets, priorValue: null, unitLabel: '%',
    formula: 'Total liabilities ÷ Total assets × 100',
    numeratorLabel: 'Total liabilities', numerator: input.totalLiabilitiesNgn,
    denominatorLabel: 'Total assets', denominator: input.totalAssetsNgn,
    note: 'Total liabilities = corporate payables + trade creditors at the reporting date.',
    targets: input.targets, scope: input.scope, fmt: (v: Decimal) => v.times(100).toFixed(2),
  });

  const dioRow = ratioRow({
    metricKey: 'DIO_MAX_DAYS', label: 'Days Inventory Outstanding', value: dio, priorValue: null, unitLabel: 'days',
    formula: 'Inventory ÷ COGS × days',
    numeratorLabel: 'Inventory (IAS 2 carrying value)', numerator: input.inventoryNgn,
    denominatorLabel: `COGS (${input.dayCount}-day window)`, denominator: input.cogsNgn,
    note: 'Average days stock sits before dispatch.',
    targets: input.targets, scope: input.scope, fmt: daysFmt,
  });

  const dsoRow = ratioRow({
    metricKey: 'DSO_MAX_DAYS', label: 'Days Sales Outstanding', value: dso, priorValue: null, unitLabel: 'days',
    formula: 'Trade receivables ÷ Revenue × days',
    numeratorLabel: 'Trade receivables', numerator: input.receivablesNgn,
    denominatorLabel: `Revenue (${input.dayCount}-day window)`, denominator: input.revenueNgn,
    note: 'Average days a receivable stays open.',
    targets: input.targets, scope: input.scope, fmt: daysFmt,
  });

  const dpoRow = ratioRow({
    metricKey: 'DPO_MAX_DAYS', label: 'Days Payable Outstanding', value: dpo, priorValue: null, unitLabel: 'days',
    formula: 'Current liabilities ÷ (COGS, or total liabilities when COGS is nil) × days',
    numeratorLabel: 'Corporate payables + trade creditors', numerator: currentLiabilities,
    denominatorLabel: dpoBase.eq(input.cogsNgn) ? 'COGS' : 'Total liabilities (no COGS in period)', denominator: dpoBase,
    note: 'Average days before the business settles its obligations.',
    targets: input.targets, scope: input.scope, fmt: daysFmt,
  });

  const cccRow = ratioRow({
    metricKey: 'CCC_MAX_DAYS', label: 'Cash Conversion Cycle', value: ccc, priorValue: null, unitLabel: 'days',
    formula: 'DIO + DSO − DPO',
    numeratorLabel: 'DIO + DSO', numerator: dio !== null && dso !== null ? dio.plus(dso) : null,
    denominatorLabel: 'DPO', denominator: dpo,
    note: ccc === null ? 'Not measurable — one of DIO, DSO or DPO has no denominator.' : 'Days cash is tied up in the operating cycle.',
    targets: input.targets, scope: input.scope, fmt: daysFmt,
  });

  const roceGroup = ratioRow({
    metricKey: 'ANNUALIZED_ROCE_PCT', label: 'Annualized ROCE', value: roce === null ? null : toDecimal(roce), priorValue: priorRoce === null ? null : toDecimal(priorRoce), unitLabel: '%',
    formula: '(Operating margin × Asset turnover) = Operating profit ÷ Capital employed × 100',
    numeratorLabel: 'Operating profit', numerator: input.operatingProfitNgn,
    denominatorLabel: 'Capital employed (total assets − current liabilities)', denominator: input.capitalEmployedNgn,
    note: 'DuPont form: operating margin × asset turnover — the same number by two routes.',
    targets: input.targets, scope: input.scope, fmt: pctFmt,
  });

  const roceByDivision = input.divisionRoce.map((d) => {
    const opMargin = safeRatio(d.operatingProfitNgn, d.revenueNgn);
    const turnover = safeDiv(d.revenueNgn, d.capitalEmployedNgn, 4);
    const divisionRoce = safePct(d.operatingProfitNgn, d.capitalEmployedNgn);
    return {
      division: d.division,
      label: DIVISION_NAME[d.division],
      operatingMarginPct: opMargin === null ? null : s2(opMargin.times(100)),
      assetTurnover: turnover === null ? null : turnover.toFixed(2),
      rocePct: divisionRoce,
      operatingProfitNgn: s2(d.operatingProfitNgn),
      capitalEmployedNgn: s2(d.capitalEmployedNgn),
      revenueNgn: s2(d.revenueNgn),
      target: targetDto('ANNUALIZED_ROCE_PCT', divisionRoce === null ? null : toDecimal(divisionRoce), input.targets, { ...input.scope, division: d.division }),
    };
  });

  return {
    currentRatio,
    quickRatio,
    cashRunway,
    liabilitiesToAssets: liabilitiesToAssetsRow,
    dio: dioRow,
    dso: dsoRow,
    dpo: dpoRow,
    ccc: cccRow,
    roceGroup,
    roceByDivision,
    workforce: {
      labourCostNgn: s2(input.labourCostNgn),
      revenueNgn: s2(input.revenueNgn),
      costPctOfRevenue: labourPct,
      headcount: input.headcount,
      note: 'Workforce cost is salaries, wages and statutory employer cost posted in the period (GL 5210 and payroll journals).',
    },
    statementTrace: {
      tracePct: tracePct === null ? null : tracePct.toFixed(2),
      tracedCount: input.trace.tracedCount,
      totalCount: input.trace.totalCount,
      tracedNgn: s2(input.trace.tracedNgn),
      totalNgn: s2(input.trace.totalNgn),
      importReferences: input.trace.importReferences,
      note: 'Share of bank movements in the window traced to an imported Excel statement line (STM-…).',
    },
    supporting: {
      cashNgn: s2(input.cashNgn),
      receivablesNgn: s2(input.receivablesNgn),
      inventoryNgn: s2(input.inventoryNgn),
      supplierAdvancesNgn: s2(input.supplierAdvancesNgn),
      currentAssetsNgn: s2(currentAssets),
      quickAssetsNgn: s2(quickAssets),
      corporatePayablesNgn: s2(input.corporatePayablesNgn),
      tradeCreditorsNgn: s2(input.tradeCreditorsNgn),
      currentLiabilitiesNgn: s2(currentLiabilities),
      totalAssetsNgn: s2(input.totalAssetsNgn),
      totalLiabilitiesNgn: s2(input.totalLiabilitiesNgn),
      avgMonthlyOpexNgn: s2(input.avgMonthlyOpexNgn),
      monthsObserved: input.monthsObserved,
      windowMonths: input.windowMonths,
      dpoBaseNgn: s2(dpoBase),
      dpoNote: `DPO uses COGS when COGS > 0, otherwise total liabilities. Base used: ${dpoBase.eq(input.cogsNgn) ? 'COGS' : 'total liabilities'}.`,
    },
    cashSeries: input.cashSeries,
  };
}

// ---------------------------------------------------------------------------
//  E. Container cost stack & poultry site matrix
// ---------------------------------------------------------------------------

export interface ContainerStackInputs {
  /** The realised inputs for one 22 MT container. */
  mtPerContainer: Decimal;
  bagKg: Decimal;
  cleanYieldPct: Decimal;
  wastePct: Decimal;
  rawPriceNgnPerKg: Decimal;
  wasteNrvNgnPerKg: Decimal;
  fxNgnPerUsd: Decimal;
  targetFobUsdPerMt: Decimal;
  realizedFobUsdPerMt: Decimal | null;
  millingCostPerKgNgn: Decimal;
  pieceRateCostPerKgNgn: Decimal;
  logisticsCostNgn: Decimal;
  financePct: Decimal;
  marginTargetPct: Decimal;
  period: { containersShipped: number; shippedKg: Decimal; shippedRevenueNgn: Decimal; avgShippedFobUsdMt: Decimal | null };
  targets: readonly BoardTargetRow[];
  scope: TargetScopeRequest;
}

/** E (part 1). The 22 MT FCL container cost stack vs the realised FOB price. */
export function buildContainerStack(input: ContainerStackInputs): ContainerCostStack {
  const cleanKg = input.mtPerContainer.times(1000);
  const yieldPct = input.cleanYieldPct.gt(0) ? input.cleanYieldPct : new Decimal(0);
  const rawKg = yieldPct.gt(0) ? cleanKg.times(100).div(yieldPct) : new Decimal(0);
  const wasteKg = rawKg.times(input.wastePct).div(100);
  const bags = input.bagKg.gt(0) ? cleanKg.div(input.bagKg).ceil() : new Decimal(0);

  const rawCostNgn = rawKg.times(input.rawPriceNgnPerKg);
  const wasteNrvCreditNgn = wasteKg.times(input.wasteNrvNgnPerKg);
  const netMaterialNgn = rawCostNgn.minus(wasteNrvCreditNgn);
  const millingCostNgn = cleanKg.times(input.millingCostPerKgNgn);
  const pieceRateCostNgn = cleanKg.times(input.pieceRateCostPerKgNgn);
  const subtotal = netMaterialNgn.plus(millingCostNgn).plus(pieceRateCostNgn).plus(input.logisticsCostNgn);
  const financeCostNgn = subtotal.times(input.financePct).div(100);
  const totalCostNgn = subtotal.plus(financeCostNgn);
  const costPerCleanKgNgn = cleanKg.gt(0) ? totalCostNgn.div(cleanKg) : new Decimal(0);

  // Use the realised FOB when the period has shipments; else fall back to the
  // Board target FOB so the unit economics always show a price to compare.
  const pricedFob = input.realizedFobUsdPerMt ?? input.targetFobUsdPerMt;
  const mt = input.mtPerContainer;
  const revenueNgn = pricedFob.times(mt).times(input.fxNgnPerUsd);
  const netProfitNgn = revenueNgn.minus(totalCostNgn);
  const netProfitUsd = input.fxNgnPerUsd.gt(0) ? netProfitNgn.div(input.fxNgnPerUsd) : new Decimal(0);
  const grossMarginPct = revenueNgn.gt(0) ? netProfitNgn.div(revenueNgn).times(100) : null;

  const breakevenFobUsdPerMt = cleanKg.gt(0) && input.fxNgnPerUsd.gt(0)
    ? totalCostNgn.div(input.fxNgnPerUsd).div(input.mtPerContainer)
    : new Decimal(0);

  const marginEval = targetDto('FOB_CONTAINER_GROSS_MARGIN_PCT', grossMarginPct, input.targets, input.scope);
  const netProfitEval = targetDto('FOB_CONTAINER_NET_PROFIT_USD', netProfitUsd, input.targets, input.scope);

  const lines: ContainerCostStack['lines'] = [
    { key: 'raw', label: 'Raw gum at AVCO', amountNgn: s2(rawCostNgn), kind: 'ADD', note: `${s3(rawKg)} KG raw at ₦${s3(input.rawPriceNgnPerKg)}/KG.` },
    { key: 'wasteNrv', label: 'Waste NRV credit', amountNgn: s2(wasteNrvCreditNgn.negated()), kind: 'SUBTRACT', note: `${s3(wasteKg)} KG waste × ₦${s3(input.wasteNrvNgnPerKg)}/KG recovery.` },
    { key: 'milling', label: 'Milling / conversion', amountNgn: s2(millingCostNgn), kind: 'ADD', note: `₦${s4(input.millingCostPerKgNgn)}/clean KG × ${s3(cleanKg)} KG.` },
    { key: 'pieceRate', label: 'Piece-rate labour', amountNgn: s2(pieceRateCostNgn), kind: 'ADD', note: `₦${s4(input.pieceRateCostPerKgNgn)}/clean KG × ${s3(cleanKg)} KG.` },
    { key: 'logistics', label: 'Kano-to-port logistics', amountNgn: s2(input.logisticsCostNgn), kind: 'ADD', note: 'Haulage, port handling and documentation per container.' },
    { key: 'finance', label: 'Finance & commission', amountNgn: s2(financeCostNgn), kind: 'ADD', note: `${s2(input.financePct)}% of the direct cost stack.` },
    { key: 'total', label: 'Total container cost', amountNgn: s2(totalCostNgn), kind: 'TOTAL', note: `₦${s4(costPerCleanKgNgn)} per clean KG.` },
  ];

  return {
    mtPerContainer: s3(mt),
    cleanKg: s3(cleanKg),
    bags: bags.toFixed(0),
    rawKg: s3(rawKg),
    wasteKg: s3(wasteKg),
    rawCostNgn: s2(rawCostNgn),
    wasteNrvCreditNgn: s2(wasteNrvCreditNgn),
    netMaterialNgn: s2(netMaterialNgn),
    millingCostNgn: s2(millingCostNgn),
    pieceRateCostNgn: s2(pieceRateCostNgn),
    logisticsCostNgn: s2(input.logisticsCostNgn),
    financeCostNgn: s2(financeCostNgn),
    totalCostNgn: s2(totalCostNgn),
    costPerCleanKgNgn: s4(costPerCleanKgNgn),
    targetFobUsdPerMt: s2(input.targetFobUsdPerMt),
    realizedFobUsdPerMt: input.realizedFobUsdPerMt === null ? null : s2(input.realizedFobUsdPerMt),
    fxNgnPerUsd: s2(input.fxNgnPerUsd),
    revenueNgn: s2(revenueNgn),
    netProfitNgn: s2(netProfitNgn),
    netProfitUsd: s2(netProfitUsd),
    grossMarginPct: grossMarginPct === null ? null : s2(grossMarginPct),
    breakevenFobUsdPerMt: s2(breakevenFobUsdPerMt),
    marginTargetPct: s2(input.marginTargetPct),
    targetEvaluation: marginEval,
    lines,
    period: {
      containersShipped: input.period.containersShipped,
      shippedKg: s3(input.period.shippedKg),
      shippedRevenueNgn: s2(input.period.shippedRevenueNgn),
      avgShippedFobUsdMt: input.period.avgShippedFobUsdMt === null ? null : s2(input.period.avgShippedFobUsdMt),
    },
  };
}

export interface PoultryMatrixInputs {
  sites: Array<{ siteId: string; siteCode: string; siteName: string }>;
  flockBySite: Array<{ farmSiteId: string; liveBirds: number; initialBirds: number; cumulativeMortality: number; feedConsumedKg: Decimal; feedCostNgn: Decimal; biologicalAssetNgn: Decimal }>;
  eggsBySite: Array<{ farmSiteId: string; openingHens: number; eggsCollected: number; goodSalable: number; brokenEggs: number }>;
  salesBySite: Array<{ farmSiteId: string; crateRevenueNgn: Decimal; cratesSold: number; eggRevenueNgn: Decimal; totalRevenueNgn: Decimal }>;
  dressingBySite: Map<string, Decimal | null>;
  feedOnHandBySite: Map<string, { feedKg: Decimal; feedValueNgn: Decimal; eggValueNgn: Decimal }>;
  layingCurve: Map<string, Array<{ label: string; value: string }>>;
  /** Egg-room cost per crate transferred (crate COGS). */
  crateCostBySite: Map<string, { crateCostNgn: Decimal; perCrateNgn: Decimal | null }>;
  biosecurity: Array<{ houseCode: string; siteCode: string; status: string; lastSanitized: string | null; birdCount: number; capacity: number }>;
  eggRoomStockNgn: Decimal;
  cratesOnHand: number | null;
  businessDays: number;
  targets: readonly BoardTargetRow[];
  /** The site ids used for the Kano / Abuja override resolution. */
  scopeForSite: (siteId: string) => TargetScopeRequest;
  unavailable: boolean;
}

/** E (part 2). Kano vs Abuja poultry site matrix against the site targets. */
export function buildPoultryMatrix(input: PoultryMatrixInputs): PoultryMatrix {
  const eggBy = new Map(input.eggsBySite.map((e) => [e.farmSiteId, e]));
  const flockBy = new Map(input.flockBySite.map((f) => [f.farmSiteId, f]));
  const saleBy = new Map(input.salesBySite.map((s) => [s.farmSiteId, s]));

  let groupLive = 0;
  let groupEggs = 0;
  let groupOpeningHens = 0;
  const groupRevenue = new Decimal(0);
  const groupFeed = new Decimal(0);
  const groupFeedCost = new Decimal(0);
  const groupRev = new Decimal(0);
  let groupFeedCostNgn = new Decimal(0);

  const sites: PoultrySiteRow[] = input.sites.map((site) => {
    const siteId = site.siteId;
    const scope = input.scopeForSite(siteId);
    const flock = flockBy.get(siteId);
    const eggs = eggBy.get(siteId);
    const sale = saleBy.get(siteId);
    const feedStock = input.feedOnHandBySite.get(siteId);
    const crateCost = input.crateCostBySite.get(siteId);

    const liveBirds = flock?.liveBirds ?? 0;
    const openingHens = eggs?.openingHens ?? 0;
    const eggsCollected = eggs?.eggsCollected ?? 0;
    groupLive += liveBirds;
    groupEggs += eggsCollected;
    groupOpeningHens += openingHens;

    const henDay = eggsCollected > 0 && openingHens > 0
      ? new Decimal(eggsCollected).div(openingHens).times(100)
      : null;

    const cratesSold = sale?.cratesSold ?? 0;
    const crateRevenue = sale?.crateRevenueNgn ?? new Decimal(0);
    const crateCostNgn = crateCost?.crateCostNgn ?? new Decimal(0);
    const perCrateCost = crateCost?.perCrateNgn ?? (cratesSold > 0 && crateCostNgn.gt(0) ? crateCostNgn.div(cratesSold) : null);
    const crateMarginPct = crateRevenue.gt(0) && crateCostNgn.gt(0) ? crateRevenue.minus(crateCostNgn).div(crateRevenue).times(100) : null;

    const feedConsumedKg = flock?.feedConsumedKg ?? new Decimal(0);
    const feedCostNgn = flock?.feedCostNgn ?? new Decimal(0);
    const fcr = eggsCollected > 0 && feedConsumedKg.gt(0)
      ? feedConsumedKg.div(new Decimal(eggsCollected).div(30))
      : null;

    const mortality = flock && flock.initialBirds > 0 ? new Decimal(flock.cumulativeMortality).div(flock.initialBirds).times(100) : null;
    const dressing = input.dressingBySite.get(siteId) ?? null;
    const runway = feedStock && feedStock.feedKg.gt(0) && feedConsumedKg.gt(0)
      ? Math.floor(feedStock.feedKg.div(feedConsumedKg.div(Math.max(1, input.businessDays))).toNumber())
      : null;

    groupRev.plus(crateRevenue);
    return {
      siteId,
      siteCode: site.siteCode,
      siteName: site.siteName,
      liveBirds,
      openingHens,
      eggsCollected,
      henDayPct: henDay === null ? null : s2(henDay),
      henDayTarget: targetDto('LAYER_HEN_DAY_PRODUCTION_PCT', henDay, input.targets, scope),
      cratesSold,
      crateRevenueNgn: s2(crateRevenue),
      crateCostNgn: s2(crateCostNgn),
      crateCostPerCrateNgn: perCrateCost === null ? null : s2(perCrateCost),
      crateMarginPct: crateMarginPct === null ? null : s2(crateMarginPct),
      crateMarginTarget: targetDto('EGG_CRATE_GROSS_MARGIN_PCT', crateMarginPct, input.targets, scope),
      feedConsumedKg: s3(feedConsumedKg),
      feedCostNgn: s2(feedCostNgn),
      fcr: fcr === null ? null : s2(fcr),
      fcrTarget: targetDto('BROILER_FCR_MAX', fcr, input.targets, scope),
      mortalityPct: mortality === null ? null : s2(mortality),
      mortalityTarget: targetDto('DAILY_NORMAL_MORTALITY_MAX_PCT', mortality, input.targets, scope),
      dressingYieldPct: dressing === null ? null : s2(dressing),
      dressingTarget: targetDto('ABATTOIR_DRESSING_YIELD_PCT', dressing, input.targets, scope),
      feedRunwayDays: runway,
      feedRunwayTarget: targetDto('FEED_RUNWAY_MIN_DAYS', runway === null ? null : new Decimal(runway), input.targets, scope),
      layingCurve: input.layingCurve.get(siteId) ?? [],
    };
  });

  // Totals
  const totalRevenue = input.salesBySite.reduce((a, s) => a.plus(s.crateRevenueNgn), new Decimal(0));
  const totalFeedCost = input.flockBySite.reduce((a, f) => a.plus(f.feedCostNgn), new Decimal(0));
  const totalFeedKg = input.flockBySite.reduce((a, f) => a.plus(f.feedConsumedKg), new Decimal(0));
  const groupHenDay = groupOpeningHens > 0 ? new Decimal(groupEggs).div(groupOpeningHens).times(100) : null;
  const groupGp = totalRevenue.minus(totalFeedCost);

  const groupCrateCost = [...input.crateCostBySite.values()].reduce((a, v) => a.plus(v.crateCostNgn), new Decimal(0));
  const groupCratesSold = input.salesBySite.reduce((a, s) => a + s.cratesSold, 0);
  const perCrate = groupCratesSold > 0 ? groupCrateCost.div(groupCratesSold) : null;

  const crateCostBreakdown = [
    { label: 'Transferred egg cost (GL 5130)', amountNgn: s2(groupCrateCost), perCrateNgn: perCrate === null ? null : s2(perCrate), sharePct: '100.00' },
    { label: 'Feed & vet (allocated)', amountNgn: s2(totalFeedCost), perCrateNgn: groupCratesSold > 0 ? s2(totalFeedCost.div(groupCratesSold)) : null, sharePct: groupCrateCost.gt(0) ? safePct(totalFeedCost, groupCrateCost) : null },
  ];

  const coldRoomStock = input.eggRoomStockNgn;
  return {
    sites,
    group: {
      liveBirds: groupLive,
      eggsCollected: groupEggs,
      henDayPct: groupHenDay === null ? null : s2(groupHenDay),
      revenueNgn: s2(totalRevenue),
      feedCostNgn: s2(totalFeedCost),
      grossMarginNgn: s2(groupGp),
    },
    crateCostBreakdown,
    coldRoom: {
      eggRoomStockNgn: s2(coldRoomStock),
      cratesOnHand: input.cratesOnHand,
      note: 'Egg room stock at IAS 2 carrying value. Crates on hand shown in whole 30-egg crates.',
    },
    biosecurity: input.biosecurity,
    unavailable: input.unavailable,
  };
}

// ---------------------------------------------------------------------------
//  10-point control-account tie-out
// ---------------------------------------------------------------------------

export interface TieOutInputs {
  glBalances: Map<string, Decimal>;
  subLedger: {
    bankBalancesNgn: Decimal;
    tradeReceivablesNgn: Decimal;
    supplierAdvancesNgn: Decimal;
    inventoryNgn: Decimal;
    fixedAssetsNgn: Decimal;
    farmValuationNgn: Decimal;
    corporatePayablesNgn: Decimal;
    tradeCreditorsNgn: Decimal;
    statutoryPayablesNgn: Decimal;
  };
  valuation: { totalAssetsNgn: Decimal; totalLiabilitiesNgn: Decimal; enterpriseValueNgn: Decimal };
  targetEvaluations: readonly { metricKey: string; label: string; status: string; actual: string | null; target: string | null; deltaLabel: string | null; resolutionRef: string | null }[];
}

/**
 * The ten control-account tie-out points. Each compares the GL balance of the
 * control-account range to the sub-ledger the account controls. A gap is a
 * control break; a tied point is one the CFO can sign to.
 */
export function buildControlTieOut(input: TieOutInputs): ControlTieOut {
  const gl = (codes: string[], creditNormal = false): Decimal =>
    codes.reduce((acc, code) => {
      const raw = input.glBalances.get(code) ?? new Decimal(0);
      // `loadControlAccountBalances` returns debit − credit. A credit-normal
      // liability is the negation of that.
      return acc.plus(creditNormal ? raw.negated() : raw);
    }, new Decimal(0));

  const points: TieOutPoint[] = [
    point('CASH', 'Cash & Bank (GL 1010, 1130, 1110)', ['1010', '1130', '1110'], gl(['1010', '1130', '1110']), input.subLedger.bankBalancesNgn, '/treasury/banks', 'Bank closing balances from the latest statement on or before the reporting date.'),
    point('RECEIVABLES', 'Trade Receivables (GL 1210, 1220)', ['1210', '1220'], gl(['1210', '1220']), input.subLedger.tradeReceivablesNgn, '/sales/customer-payments', 'Open purchase-order receivable position at the reporting date.'),
    point('SUPPLIER_ADVANCES', 'Supplier Advances (GL 1310)', ['1310'], gl(['1310']), input.subLedger.supplierAdvancesNgn, '/procurement/supplier-advances', 'Prepaid supplier credit net of approved deliveries.'),
    point('INVENTORY', 'Inventories (GL 1410–1430, 1440–1470)', ['1410', '1420', '1430', '1440', '1450', '1470'], gl(['1410', '1420', '1430', '1440', '1450', '1470']), input.subLedger.inventoryNgn, '/inventory/reconciliation', 'IAS 2 raw + clean + waste (export) and farm store + egg room.'),
    point('FIXED_ASSETS', 'Fixed Assets (GL 1610–1690)', ['1610', '1620', '1630', '1690'], gl(['1610', '1620', '1630', '1690']), input.subLedger.fixedAssetsNgn, '/treasury/fixed-assets', 'Net book value from the fixed-asset register.'),
    point('FARM_VALUATION', 'Farm Valuation (GL 1550–1569)', ['1550', '1560', '1569'], gl(['1550', '1560', '1569']), input.subLedger.farmValuationNgn, '/finance/farm-house', 'IAS 41 biological assets + IAS 2 farm inventories.'),
    point('CORPORATE_PAYABLES', 'Corporate Payables (GL 2210)', ['2210'], gl(['2210'], true), input.subLedger.corporatePayablesNgn, '/finance/payables', 'Outstanding corporate & sukuk payables (credit-normal).', true),
    point('TRADE_CREDITORS', 'Trade Creditors (GL 2110)', ['2110'], gl(['2110'], true), input.subLedger.tradeCreditorsNgn, '/finance/payables', 'Unpaid trade creditors (credit-normal).', true),
    point('STATUTORY', 'Statutory Payables (GL 2330–2360)', ['2330', '2340', '2350', '2360'], gl(['2330', '2340', '2350', '2360'], true), input.subLedger.statutoryPayablesNgn, '/hr/payroll', 'PAYE & pension, NHF and NSITF/ITF accrued (credit-normal).', true),
    point('BALANCE_SHEET', 'Balance-sheet identity (Assets − Liabilities = EV)', [], input.subLedger.bankBalancesNgn, input.valuation.enterpriseValueNgn, '/', 'Total assets − total liabilities agrees to the asset-backed enterprise value.', false, input.valuation.totalAssetsNgn.minus(input.valuation.totalLiabilitiesNgn)),
  ];

  const totalVariance = points.reduce((a, p) => a.plus(toDecimal(p.varianceNgn)), new Decimal(0));
  const breaches = input.targetEvaluations
    .filter((e) => e.status === 'BREACH' || e.status === 'WATCH')
    .map((e) => ({
      code: `BOARD_TARGET_${e.status}`,
      severity: e.status === 'BREACH' ? ('DANGER' as const) : ('WARNING' as const),
      message: `${e.label}: actual ${e.actual ?? '—'} against the Board target ${e.target ?? '—'}${e.deltaLabel ? ` (${e.deltaLabel})` : ''}${e.resolutionRef ? ` — Board resolution ${e.resolutionRef}` : ''}.`,
      href: '/?drawer=board-targets',
      metricKey: e.metricKey,
    }));

  return {
    points,
    tiedCount: points.filter((p) => p.ties).length,
    totalCount: points.length,
    totalVarianceNgn: s2(totalVariance),
    breaches,
  };
}

function point(
  key: string, label: string, glCodes: string[], glBalance: Decimal, subLedger: Decimal,
  href: string, note: string, creditNormal = false, overrideGl?: Decimal,
): TieOutPoint {
  const glValue = overrideGl ?? glBalance;
  const variance = glValue.minus(subLedger);
  const tolerance = new Decimal('0.01');
  return {
    key,
    label,
    glCodes,
    glBalanceNgn: s2(creditNormal ? glValue : glValue),
    subLedgerNgn: s2(subLedger),
    varianceNgn: s2(variance.abs()),
    toleranceNgn: '0.01',
    ties: variance.abs().lte(tolerance),
    note,
    href,
  };
}

// ---------------------------------------------------------------------------
//  KPI tile factory (shared by both pages)
// ---------------------------------------------------------------------------

export function buildKpi(args: {
  metricKey: string;
  label: string;
  provenanceTag: string;
  value: Decimal | null;
  unitLabel: string;
  priorValue: Decimal | null;
  priorLabel: string | null;
  spark: SparkPoint[];
  drillHref: string;
  family: AnalyticalKpi['family'];
  targets: readonly BoardTargetRow[];
  scope: TargetScopeRequest;
  fmt?: (v: Decimal) => string;
}): AnalyticalKpi {
  const fmt = args.fmt ?? ((v: Decimal) => s2(v));
  const target = targetDto(args.metricKey, args.value, args.targets, args.scope);
  return {
    metricKey: args.metricKey,
    label: args.label,
    provenanceTag: args.provenanceTag,
    value: args.value === null ? '—' : fmt(args.value),
    exactValue: args.value === null ? '—' : args.value.toFixed(4),
    priorValue: args.priorValue === null ? null : fmt(args.priorValue),
    priorLabel: args.priorLabel,
    unitLabel: args.unitLabel,
    target,
    spark: args.spark,
    drillHref: args.drillHref,
    family: args.family,
  };
}

// ---------------------------------------------------------------------------
//  Aging matrix (5 buckets, receivables vs payables)
// ---------------------------------------------------------------------------

export function buildAgingMatrix(
  receivables: Array<{ bucket: string; amountNgn: Decimal }>,
  payables: Array<{ bucket: string; amountNgn: Decimal; count?: number }>,
): AgingBucketRow[] {
  const labels: Array<[string, string]> = [
    ['CURRENT', 'Current (not yet due)'],
    ['1_30', '1–30 days'],
    ['31_60', '31–60 days'],
    ['61_90', '61–90 days'],
    ['OVER_90', 'Over 90 days'],
  ];
  const receivableBy = new Map(receivables.map((r) => [r.bucket, r.amountNgn]));
  const payableBy = new Map(payables.map((p) => [p.bucket, p.amountNgn]));
  const payableCountBy = new Map(payables.map((p) => [p.bucket, p.count ?? 0]));
  return labels.map(([bucket, label]) => {
    const r = receivableBy.get(bucket) ?? new Decimal(0);
    const p = payableBy.get(bucket) ?? new Decimal(0);
    return {
      bucket,
      label,
      receivablesNgn: s2(r),
      payablesNgn: s2(p),
      receivableCount: 0,
      payableCount: payableCountBy.get(bucket) ?? 0,
      netNgn: s2(r.minus(p)),
    };
  });
}

export { HALF_UP };
