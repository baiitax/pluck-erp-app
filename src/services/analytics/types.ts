/**
 * ============================================================================
 *  CFO / EXECUTIVE ANALYTICS — SHARED TYPES
 *  ---------------------------------------------------------------------------
 *  The DTOs the CFO Financial Control Center and the Executive Command
 *  Dashboard render. Every money, ratio and percentage is a STRING already
 *  rounded at its reporting scale (money 2dp, ratio 2dp, percent 2dp, KG 3dp),
 *  so the server does the arithmetic in Decimal and the client never
 *  re-computes a figure.
 *
 *  A metric with a zero or negative denominator is `null`, never 0 and never
 *  NaN — the UI renders an em dash.
 * ============================================================================
 */

import type { BusinessDivision } from '@/generated/prisma/enums';

import type { BoardTargetEvaluation, KpiStatus } from './board-targets-engine';

// ---------------------------------------------------------------------------
//  Metric wire shape — mirrors BoardTargetEvaluation with strings
// ---------------------------------------------------------------------------

export interface TargetEvaluationDto {
  metricKey: string;
  status: KpiStatus;
  actual: string | null;
  targetValue: string | null;
  warningThreshold: string | null;
  criticalThreshold: string | null;
  direction: 'HIGHER_IS_BETTER' | 'LOWER_IS_BETTER' | 'TARGET_BAND' | null;
  unit: 'PERCENT' | 'DAYS' | 'RATIO' | 'MONTHS' | 'USD' | 'NGN' | 'MT' | null;
  boardResolutionRef: string | null;
  favorableDelta: string | null;
  formattedDeltaLabel: string | null;
  attainmentPct: string | null;
}

/** A single sparkline point (6 trailing periods). */
export interface SparkPoint {
  label: string;
  value: string;
}

/** One KPI tile's worth of data. */
export interface AnalyticalKpi {
  metricKey: string;
  label: string;
  /** The tag the card shows — e.g. the GL range or IFRS reference. */
  provenanceTag: string;
  value: string;
  exactValue: string;
  /** Secondary value on the same tile (e.g. prior period). */
  priorValue: string | null;
  priorLabel: string | null;
  unitLabel: string;
  target: TargetEvaluationDto;
  spark: SparkPoint[];
  /** Where the drill-down points. */
  drillHref: string;
  /** Metric family for the drill drawer provenance list. */
  family: KpiFamily;
}

export type KpiFamily =
  | 'MILLING_YIELD'
  | 'FOB_MARGIN'
  | 'HEN_DAY'
  | 'CRATE_MARGIN'
  | 'DRESSING_YIELD'
  | 'FEED_RUNWAY'
  | 'CURRENT_RATIO'
  | 'QUICK_RATIO'
  | 'CASH_RUNWAY'
  | 'DSO'
  | 'DIO'
  | 'DPO'
  | 'CCC'
  | 'ROCE'
  | 'CONSOLIDATED_GROSS_MARGIN'
  | 'STATEMENT_TRACE'
  | 'UNSEEN_LOSS'
  | 'RAW_PRICE_SPIKE'
  | 'BROILER_FCR'
  | 'MORTALITY'
  | 'CONTAINER_NET_PROFIT';

/** Provenance payload for the metric drill-down drawer. */
export interface MetricProvenance {
  metricKey: string;
  label: string;
  family: KpiFamily;
  formula: string;
  unitLabel: string;
  /** Live numerator / denominator when the metric is a ratio of two figures. */
  numerator: { label: string; value: string } | null;
  denominator: { label: string; value: string } | null;
  /** Plain-English note the CFO reads under the formula. */
  note: string;
  /** Divisional attribution (three rows, always present). */
  divisions: Array<{ division: BusinessDivision | 'GROUP'; label: string; value: string; sharePct: string | null }>;
  /** Per-site attribution (poultry metrics only). */
  sites: Array<{ siteCode: string; siteName: string; value: string; targetValue: string | null }>;
  /** % of the underlying bank movements traced to an imported statement (STM-…). */
  statementTracePct: string | null;
  /** Top journal lines behind the number. */
  journalLines: Array<{
    entryRef: string;
    entryDate: string;
    memo: string;
    glCode: string;
    glName: string;
    debitNgn: string;
    creditNgn: string;
  }>;
  /** Deep link to the GL drill-down for the ledger behind this metric. */
  drillHref: string;
  /** The Board target scorecard for this metric. */
  target: TargetEvaluationDto;
}

// ---------------------------------------------------------------------------
//  Dataset A — comparative common-size / divisional income statement
// ---------------------------------------------------------------------------

export interface IncomeStatementColumn {
  key: string;
  label: string;
  division: BusinessDivision | 'GROUP';
  isCurrent: boolean;
}

export interface IncomeStatementRow {
  key: string;
  label: string;
  kind: 'REVENUE' | 'COGS' | 'SUBTOTAL' | 'OPEX' | 'OPERATING' | 'BELOW' | 'NET';
  /** Current-period figures per column (same order as `columns`). */
  amounts: string[];
  /** Common-size (% of the column's own revenue) per column, or null. */
  commonSizePct: Array<string | null>;
  /** Prior-period column, matched by division key. */
  priorAmounts: string[];
  priorYearAmounts: string[];
  budgetAmounts: string[];
  /** Current − prior per column. */
  variancePrior: string[];
  /** Current − prior year per column. */
  variancePriorYear: string[];
  /** Current − budget per column. */
  varianceBudget: string[];
  /** TRUE when this row is a bold/total line. */
  emphasise: boolean;
}

export interface ComparativeIncomeStatement {
  columns: IncomeStatementColumn[];
  rows: IncomeStatementRow[];
  totals: {
    revenueNgn: string;
    cogsNgn: string;
    grossProfitNgn: string;
    grossMarginPct: string | null;
    operatingProfitNgn: string;
    operatingMarginPct: string | null;
    netProfitNgn: string;
    netMarginPct: string | null;
  };
  prior: { label: string; revenueNgn: string; grossProfitNgn: string; netProfitNgn: string; available: boolean };
  priorYear: { label: string; revenueNgn: string; grossProfitNgn: string; netProfitNgn: string; available: boolean };
  budget: { label: string; revenueNgn: string | null; grossProfitNgn: string | null; available: boolean; note: string };
  /** 12-month group revenue / GP series for the trend chart. */
  twelveMonth: Array<{ month: string; label: string; revenueNgn: string; cogsNgn: string; grossProfitNgn: string; grossMarginPct: string | null }>;
}

// ---------------------------------------------------------------------------
//  Dataset B — gross-profit variance waterfall
// ---------------------------------------------------------------------------

export interface GpVarianceStep {
  key: string;
  label: string;
  /** The amount the step contributes (signed). */
  amountNgn: string;
  /** Running total after the step. */
  runningNgn: string;
  kind: 'START' | 'BRIDGE' | 'END';
  /** TRUE when the step moved GP up. */
  favorable: boolean;
  /** One-line explanation of the driver. */
  note: string;
}

export interface GpVarianceBridge {
  priorLabel: string;
  priorGrossProfitNgn: string;
  currentGrossProfitNgn: string;
  /** Sum of every BRIDGE step — must equal current − prior. */
  bridgeSumNgn: string;
  residualNgn: string;
  ties: boolean;
  steps: GpVarianceStep[];
  /** Volumes behind the price/volume split. */
  inputs: {
    priorDispatchedKg: string;
    currentDispatchedKg: string;
    priorAvgSellingPerKg: string | null;
    currentAvgSellingPerKg: string | null;
    priorRawCostPerKg: string | null;
    currentRawCostPerKg: string | null;
    priorCleanYieldPct: string | null;
    currentCleanYieldPct: string | null;
    fxShiftNgnPerUsd: string | null;
  };
}

// ---------------------------------------------------------------------------
//  Dataset C — liquidity, efficiency, returns, workforce, traceability
// ---------------------------------------------------------------------------

export interface RatioRow {
  metricKey: string;
  label: string;
  value: string | null;
  unitLabel: string;
  priorValue: string | null;
  target: TargetEvaluationDto;
  formula: string;
  numerator: { label: string; value: string } | null;
  denominator: { label: string; value: string } | null;
  note: string;
}

export interface RatioPack {
  currentRatio: RatioRow;
  quickRatio: RatioRow;
  cashRunway: RatioRow;
  liabilitiesToAssets: RatioRow;
  dio: RatioRow;
  dso: RatioRow;
  dpo: RatioRow;
  ccc: RatioRow;
  roceGroup: RatioRow;
  roceByDivision: Array<{
    division: BusinessDivision;
    label: string;
    operatingMarginPct: string | null;
    assetTurnover: string | null;
    rocePct: string | null;
    operatingProfitNgn: string;
    capitalEmployedNgn: string;
    revenueNgn: string;
    target: TargetEvaluationDto;
  }>;
  workforce: {
    labourCostNgn: string;
    revenueNgn: string;
    costPctOfRevenue: string | null;
    headcount: number;
    note: string;
  };
  statementTrace: {
    tracePct: string | null;
    tracedCount: number;
    totalCount: number;
    tracedNgn: string;
    totalNgn: string;
    importReferences: string[];
    note: string;
  };
  /** Supporting balances the ratios are computed from. */
  supporting: {
    cashNgn: string;
    receivablesNgn: string;
    inventoryNgn: string;
    supplierAdvancesNgn: string;
    currentAssetsNgn: string;
    quickAssetsNgn: string;
    corporatePayablesNgn: string;
    tradeCreditorsNgn: string;
    currentLiabilitiesNgn: string;
    totalAssetsNgn: string;
    totalLiabilitiesNgn: string;
    avgMonthlyOpexNgn: string;
    monthsObserved: number;
    windowMonths: number;
    dpoBaseNgn: string;
    dpoNote: string;
  };
  /** Trailing 6-month cash balance series for the runway sparkline. */
  cashSeries: SparkPoint[];
}

// ---------------------------------------------------------------------------
//  Dataset D — asset-backed EV attribution & control-account tie-out
// ---------------------------------------------------------------------------

export interface EvMovementStep {
  key: string;
  label: string;
  amountNgn: string;
  runningNgn: string;
  kind: 'START' | 'BRIDGE' | 'END';
  favorable: boolean;
  note: string;
}

export interface EvAttribution {
  openingLabel: string;
  openingEvNgn: string;
  closingEvNgn: string;
  /** Opening + every bridge step, to the kobo. */
  computedClosingNgn: string;
  residualNgn: string;
  ties: boolean;
  steps: EvMovementStep[];
  /** The balance-sheet stack the closing EV is built from. */
  stack: Array<{
    label: string;
    source: string;
    sourceRef: string;
    kind: 'ADD' | 'SUBTRACT';
    amountNgn: string;
    runningNgn: string;
  }>;
  valuation: {
    enterpriseValueNgn: string;
    totalAssetsNgn: string;
    totalLiabilitiesNgn: string;
    residualNgn: string;
    ties: boolean;
  };
}

export interface TieOutPoint {
  key: string;
  label: string;
  glCodes: string[];
  /** The control-account balance read from journal_lines (debit − credit for assets, credit − debit for liabilities). */
  glBalanceNgn: string;
  /** The sub-ledger figure the account is meant to control. */
  subLedgerNgn: string;
  /** glBalance − subLedger (absolute gap). */
  varianceNgn: string;
  toleranceNgn: string;
  ties: boolean;
  note: string;
  href: string;
}

export interface ControlTieOut {
  points: TieOutPoint[];
  tiedCount: number;
  totalCount: number;
  totalVarianceNgn: string;
  /** Board-threshold breaches lifted into the exceptions grid. */
  breaches: Array<{
    code: string;
    severity: 'DANGER' | 'WARNING' | 'INFO';
    message: string;
    href: string;
    metricKey: string;
  }>;
}

// ---------------------------------------------------------------------------
//  Dataset E — container unit economics & poultry site matrix
// ---------------------------------------------------------------------------

export interface ContainerCostStack {
  /** Twenty-two MT FCL container defaults, from the cost calculator. */
  mtPerContainer: string;
  cleanKg: string;
  bags: string;
  rawKg: string;
  wasteKg: string;
  rawCostNgn: string;
  wasteNrvCreditNgn: string;
  netMaterialNgn: string;
  millingCostNgn: string;
  pieceRateCostNgn: string;
  logisticsCostNgn: string;
  financeCostNgn: string;
  totalCostNgn: string;
  costPerCleanKgNgn: string;
  targetFobUsdPerMt: string;
  realizedFobUsdPerMt: string | null;
  fxNgnPerUsd: string;
  revenueNgn: string;
  netProfitNgn: string;
  netProfitUsd: string;
  grossMarginPct: string | null;
  breakevenFobUsdPerMt: string;
  marginTargetPct: string;
  targetEvaluation: TargetEvaluationDto;
  /** One line per stack component, in waterfall order. */
  lines: Array<{ key: string; label: string; amountNgn: string; kind: 'ADD' | 'SUBTRACT' | 'TOTAL'; note: string }>;
  /** Actual shipped containers in the period (may be 0 in a slow season). */
  period: { containersShipped: number; shippedKg: string; shippedRevenueNgn: string; avgShippedFobUsdMt: string | null };
}

export interface PoultrySiteRow {
  siteId: string;
  siteCode: string;
  siteName: string;
  liveBirds: number;
  openingHens: number;
  eggsCollected: number;
  henDayPct: string | null;
  henDayTarget: TargetEvaluationDto;
  cratesSold: number;
  crateRevenueNgn: string;
  crateCostNgn: string;
  crateCostPerCrateNgn: string | null;
  crateMarginPct: string | null;
  crateMarginTarget: TargetEvaluationDto;
  feedConsumedKg: string;
  feedCostNgn: string;
  fcr: string | null;
  fcrTarget: TargetEvaluationDto;
  mortalityPct: string | null;
  mortalityTarget: TargetEvaluationDto;
  dressingYieldPct: string | null;
  dressingTarget: TargetEvaluationDto;
  feedRunwayDays: number | null;
  feedRunwayTarget: TargetEvaluationDto;
  /** Laying curve: weekly hen-day points for the site. */
  layingCurve: Array<{ label: string; value: string }>;
}

export interface PoultryMatrix {
  sites: PoultrySiteRow[];
  group: {
    liveBirds: number;
    eggsCollected: number;
    henDayPct: string | null;
    revenueNgn: string;
    feedCostNgn: string;
    grossMarginNgn: string;
  };
  /** Crate cost breakdown (group). */
  crateCostBreakdown: Array<{ label: string; amountNgn: string; perCrateNgn: string | null; sharePct: string | null }>;
  coldRoom: { eggRoomStockNgn: string; cratesOnHand: number | null; note: string };
  biosecurity: Array<{ houseCode: string; siteCode: string; status: string; lastSanitized: string | null; birdCount: number; capacity: number }>;
  /** TRUE when the poultry tables could not be read. */
  unavailable: boolean;
}

// ---------------------------------------------------------------------------
//  Zone 6 / Exec zone 1 — audit ledger, exceptions, sign-off bottlenecks
// ---------------------------------------------------------------------------

export interface InventoryAuditRow {
  productCode: string;
  productName: string;
  stage: 'RAW' | 'CLEAN' | 'WASTE';
  openingKg: string;
  inKg: string;
  outKg: string;
  adjustmentKg: string;
  closingKg: string;
  residualKg: string;
  ties: boolean;
}

export interface CashFlowStatement {
  /** IAS 7 indirect method, built from the posted GL movement in the period. */
  openingCashNgn: string;
  closingCashNgn: string;
  operating: Array<{ label: string; amountNgn: string; note: string }>;
  investing: Array<{ label: string; amountNgn: string; note: string }>;
  financing: Array<{ label: string; amountNgn: string; note: string }>;
  netOperatingNgn: string;
  netInvestingNgn: string;
  netFinancingNgn: string;
  netMovementNgn: string;
  computedClosingNgn: string;
  residualNgn: string;
  ties: boolean;
  /** The movements the statement is built from, so a reader can trace them. */
  trace: Array<{ label: string; glCodes: string[]; amountNgn: string }>;
}

export interface AgingBucketRow {
  bucket: string;
  label: string;
  receivablesNgn: string;
  payablesNgn: string;
  receivableCount: number;
  payableCount: number;
  netNgn: string;
}

// ---------------------------------------------------------------------------
//  The two page payloads
// ---------------------------------------------------------------------------

export interface AnalyticsScopeInfo {
  division: BusinessDivision | null;
  divisionLabel: string;
  farmSiteId: string | null;
  farmSiteLabel: string | null;
  fiscalYear: number | null;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
  reportingDate: string;
  season: string;
  preset: string;
}

export interface CfoControlCenterAnalytics {
  scope: AnalyticsScopeInfo;
  /** Z1 */
  kpis: AnalyticalKpi[];
  ratioStrip: RatioRow[];
  boardCounts: { onTarget: number; watch: number; breach: number; noData: number; total: number };
  /** Z2 */
  ev: EvAttribution;
  farmValuationUnavailable: boolean;
  farmValuation: { biologicalAssetsNgn: string; eggRoomStockNgn: string; feedVetStoreNgn: string; farmValuationNgn: string; unavailable: boolean; unavailableReason: string | null };
  /** Z3 */
  statement: ComparativeIncomeStatement;
  /** Z4 */
  cashFlow: CashFlowStatement;
  statementTrace: RatioPack['statementTrace'];
  aging: AgingBucketRow[];
  /** Z5 */
  massBalance: {
    milling: {
      rawOpeningKg: string;
      rawPurchasedKg: string;
      rawUsedKg: string;
      rawClosingKg: string;
      cleanGeneratedKg: string;
      wasteGeneratedKg: string;
      cleanDispatchedKg: string;
      wasteSoldKg: string;
      unaccountedKg: string;
      yieldPct: string | null;
      wastePct: string | null;
      ties: boolean;
    };
    poultry: {
      liveBirds: number;
      biologicalAssetsNgn: string;
      eggRoomStockNgn: string;
      feedStoreNgn: string;
      totalNgn: string;
      revenueNgn: string;
      feedVetCostNgn: string;
      grossMarginNgn: string;
      unavailable: boolean;
    };
  };
  inventoryAudit: InventoryAuditRow[];
  /** Z6 */
  tieOut: ControlTieOut;
  provenance: Record<string, MetricProvenance>;
  /** Tables the page shows trimmed (top lines only). */
  topJournalLines: Array<{ entryRef: string; entryDate: string; memo: string; division: string; debitNgn: string; creditNgn: string }>;
  exceptions: Array<{ code: string; severity: 'DANGER' | 'WARNING' | 'INFO'; message: string; href: string }>;
}

export interface StocksReviewStage {
  stage: 'RAW' | 'CLEAN' | 'WASTE';
  label: string;
  openingKg: string;
  inflowKg: string;
  outflowKg: string;
  closingKg: string;
  openingValueNgn: string;
  closingValueNgn: string;
}

/**
 * Stocks ledger review for the Executive Dashboard: the store-stock build
 * the EV inventories line is made of — opening value (reconciled store
 * balances at period start) + approved purchase stock in the period — with
 * the closing stock alongside so the build can be audited:
 * opening + purchases − issued/consumed = closing.
 */
/** One by-product grade inside a product's waste base. */
export interface StocksReviewWasteGrade {
  wasteGrade: string;
  label: string;
  openingKg: string;
  generatedKg: string;
  soldKg: string;
  adjustmentKg: string;
  closingKg: string;
  /** Closing kg at the product's waste NRV rate. */
  closingValueNgn: string;
}

/**
 * Waste base breakdown by product type: every grade with movement in the
 * period for one product, so the consolidated waste stage can be audited
 * product by product, grade by grade. Products with no waste rows omitted.
 */
export interface StocksReviewWasteProduct {
  productId: string;
  productName: string;
  grades: StocksReviewWasteGrade[];
  closingKg: string;
  closingValueNgn: string;
}

/** One stage line of the warehouse valuation ledger for a product. */
export interface StocksReviewLedgerStage {
  stage: 'RAW' | 'CLEAN' | 'WASTE';
  label: string;
  closingKg: string;
  unitCostNgn: string;
  closingValueNgn: string;
}

/**
 * Warehouse inventory valuation ledger: physical closing balance, IAS 2
 * unit cost and balance-sheet value per product × stage — the asset view
 * of the same closing stock the stage summary aggregates.
 */
export interface StocksReviewLedgerProduct {
  productId: string;
  productName: string;
  yieldPct: string | null;
  stages: StocksReviewLedgerStage[];
}

export interface StocksReview {
  periodStart: string;
  periodEnd: string;
  opening: { rawValueNgn: string; cleanValueNgn: string; wasteValueNgn: string; totalNgn: string };
  purchases: { kg: string; valueNgn: string };
  /** Opening + purchases — the inventories figure carried into enterprise value. */
  evInventoriesNgn: string;
  closing: { rawValueNgn: string; cleanValueNgn: string; wasteValueNgn: string; totalNgn: string };
  /** Opening + purchases − closing: value consumed, milled out, dispatched or sold in the period (implied by the build). */
  issuedValueNgn: string;
  stages: StocksReviewStage[];
  /** Waste base by product type × grade (the detail behind the WASTE stage). */
  wasteByProduct: StocksReviewWasteProduct[];
  /** Valuation ledger: closing kg × IAS 2 unit cost per product × stage. */
  valuationLedger: StocksReviewLedgerProduct[];
  /** Poultry-division store stocks for the POULTRY_FARM view. */
  farm: { eggRoomStockNgn: string; feedVetStoreNgn: string; unavailable: boolean };
  exceptions: Array<{ code: string; severity: string; message: string }>;
}

/**
 * Tier-1 whole-system command panel for the Executive Dashboard. Every
 * figure is derived from the SAME analytics context the rest of the page
 * reads (valuation payload, costing, inventory position, budget, aging,
 * headcount) — no separate query path, so the panel can never disagree
 * with the zones around it. Amounts are stringified Decimals (NGN, 2dp);
 * kilograms are 3dp strings; `deltaPct` is null when there is no prior
 * period or the prior base is zero.
 */
export interface SystemCommandAnalytics {
  /** Enterprise pulse strip under the masthead. */
  pulse: {
    enterpriseValueNgn: string;
    totalAssetsNgn: string;
    bankNgn: string;
    netWorkingCapitalNgn: string;
    fxClosing: string;
    fxAverage: string;
    fxDate: string;
  };
  /** Income statement lines, current vs prior period. */
  incomeStatement: Array<{
    label: string;
    currentNgn: string;
    priorNgn: string | null;
    deltaPct: string | null;
    emphasis: 'total' | 'profit' | null;
  }>;
  /** Budget execution against the loaded FP&A budget for the period. */
  budget: {
    available: boolean;
    label: string;
    lines: Array<{ label: string; budgetNgn: string; actualNgn: string; pctUsed: string | null }>;
  };
  /** Balance-sheet composition at the reporting date. */
  balanceSheet: {
    assets: Array<{ label: string; amountNgn: string }>;
    payables: Array<{ label: string; amountNgn: string }>;
    totalAssetsNgn: string;
    totalPayablesNgn: string;
    overdueNgn: string;
    maturing30Ngn: string;
  };
  /** Cash by bank account. */
  bankAccounts: Array<{ bankName: string; currency: string; balance: string; balanceNgn: string }>;
  /** Month-end bank balance trend (NGN) for the cash sparkline. */
  cashTrend: Array<{ key: string; balanceNgn: string }>;
  receivables: {
    totalNgn: string;
    usd: string;
    aging: Array<{ label: string; amountNgn: string; count: number }>;
  };
  payables: {
    corporateNgn: string;
    overdueNgn: string;
    maturing30Ngn: string;
    tradeCreditorsNgn: string;
    statutoryNgn: string;
    aging: Array<{ label: string; amountNgn: string }>;
  };
  /** Production & stock flows for the period (sums across products). */
  operations: {
    rawPurchasedKg: string;
    rawUsedKg: string;
    cleanGeneratedKg: string;
    cleanDispatchedKg: string;
    wasteGeneratedKg: string;
    wasteSoldKg: string;
    yieldPct: string | null;
    wastePct: string | null;
    closingRawKg: string;
    closingCleanKg: string;
    closingWasteKg: string;
  };
  people: { headcount: number; labourCostNgn: string };
  /** Control integrity: EV bridge tie-out, revenue support, live exceptions. */
  integrity: {
    bridgeTies: boolean;
    bridgeGapNgn: string;
    revenueSupported: boolean;
    unsupportedRevenueAmount: string;
    exceptions: Array<{ code: string; severity: string; message: string }>;
    provenanceSources: number;
  };
}

export interface ExecutiveCommandAnalytics {
  scope: AnalyticsScopeInfo;
  /** Z1 */
  signOff: {
    under24h: number;
    over24h: number;
    over48h: number;
    total: number;
    oldest: Array<{ ref: string; label: string; ageHours: number; href: string }>;
  };
  boardBreaches: Array<{ metricKey: string; label: string; status: KpiStatus; actual: string; target: string; deltaLabel: string | null; resolutionRef: string | null }>;
  strategicKpis: AnalyticalKpi[];
  /** Z2 */
  gpBridge: GpVarianceBridge;
  roceByDivision: RatioPack['roceByDivision'];
  /** Z3 */
  container: ContainerCostStack;
  dealDesk: {
    poFunnel: Array<{ stage: string; count: number; valueNgn: string }>;
    topBuyers: Array<{ customerName: string; outstandingNgn: string; outstandingUsd: string; ageDays: number; dsoBadge: 'CURRENT' | 'WATCH' | 'BREACH' }>;
    supplierAdvancesNgn: string;
    supplierAdvanceCount: number;
  };
  poultry: PoultryMatrix;
  /** Stocks ledger review — opening + purchases build behind EV inventories. */
  stocksReview: StocksReview;
  /** Tier-1 whole-system command: financials, working capital, operations, people, integrity. */
  systemCommand: SystemCommandAnalytics;
  /** Z4 */
  simulatorInputs: SimulatorBaseline;
  provenance: Record<string, MetricProvenance>;
}

export interface SimulatorBaseline {
  fxNgnPerUsd: string;
  fobUsdPerMt: string;
  rawGumNgnPerKg: string;
  cleanYieldPct: string;
  feedCostDeltaPct: string;
  layerHenDayPct: string;
  /** The values the baseline scorecard is computed from. */
  baseline: {
    consolidatedRevenueNgn: string;
    consolidatedGrossProfitNgn: string;
    consolidatedNetMarginPct: string | null;
    containerNetProfitNgn: string;
    containerNetProfitUsd: string;
    containerMarginPct: string | null;
    containerBreakevenFobUsdMt: string;
    eggCrateMarginPct: string | null;
    cashNgn: string;
    avgMonthlyOpexNgn: string;
    cashRunwayMonths: string | null;
    enterpriseValueNgn: string;
    poultryRevenueNgn: string;
    poultryFeedCostNgn: string;
    poultryGrossProfitNgn: string;
    /** The physical constants the simulator holds fixed. */
    constants: {
      containersPerFobUnit: string;
      mtPerContainer: string;
      rawKgPerContainer: string;
      cleanKgPerContainer: string;
      cratesSoldPerPeriod: string;
      eggRevenueNgn: string;
      crateCostNgn: string;
      feedCostNgn: string;
      revenueShare: string;
      cogsShare: string;
      grossProfitShare: string;
      exportRevenueNgn: string;
      totalAssetsNgn: string;
      totalLiabilitiesNgn: string;
      otherAssetsNgn: string;
    };
  };
}

// ---------------------------------------------------------------------------
//  Simulation results (pure, client-callable)
// ---------------------------------------------------------------------------

export interface SimulatorSlider {
  key: 'fxNgnPerUsd' | 'fobUsdPerMt' | 'rawGumNgnPerKg' | 'cleanYieldPct' | 'feedCostDeltaPct' | 'layerHenDayPct';
  label: string;
  unitLabel: string;
  min: string;
  max: string;
  step: string;
  baselineValue: string;
}

export interface SimulatorPreset {
  key: string;
  label: string;
  description: string;
  values: Partial<Record<SimulatorSlider['key'], string>>;
}

export interface SimulatorResult {
  inputs: Record<SimulatorSlider['key'], string>;
  consolidatedRevenueNgn: string;
  consolidatedGrossProfitNgn: string;
  consolidatedNetMarginPct: string | null;
  containerNetProfitNgn: string;
  containerNetProfitUsd: string;
  containerMarginPct: string | null;
  containerBreakevenFobUsdMt: string;
  eggCrateMarginPct: string | null;
  cashRunwayMonths: string | null;
  enterpriseValueNgn: string;
  deltas: {
    consolidatedNetMarginPts: string | null;
    containerNetProfitNgn: string | null;
    containerNetProfitUsd: string | null;
    containerBreakevenFobUsdMt: string | null;
    eggCrateMarginPts: string | null;
    cashRunwayMonths: string | null;
    enterpriseValueNgn: string | null;
  };
  /** Badges shown next to each scorecard value. */
  badges: Array<{ key: string; label: string; tone: 'up' | 'down' | 'flat' }>;
}

export type { BusinessDivision, BoardTargetEvaluation };
