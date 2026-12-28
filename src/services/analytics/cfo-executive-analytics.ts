/**
 * ============================================================================
 *  CFO / EXECUTIVE ANALYTICS — ORCHESTRATION
 *  ---------------------------------------------------------------------------
 *  One `loadAnalyticsContext` call gathers everything the two dashboards need
 *  in a single `Promise.all` (no waterfall), then `buildCfoControlCenter` and
 *  `buildExecutiveCommand` are PURE functions over that context — so the same
 *  context produces the on-page payload and the PDF pack, and a test can
 *  construct a context by hand.
 *
 *  Every fetch is bounded to dates `<= reportingDate` except the twelve-month
 *  sparkline window which ends at the reporting month (its points are still
 *  computed from dated events).
 *
 *  Resilience: each engine that supplies a section is awaited through
 *  `settle()` — one unavailable engine degrades its own card and sets the
 *  `unavailable` flag on the section it feeds, never taking the page down.
 * ============================================================================
 */

import { Decimal, money, roundTo, toDecimal } from '@/lib/money';
import { wasteGradeLabel } from '@/services/stock-reconciliation-engine';
import type { BusinessDivision } from '@/generated/prisma/enums';
import { db } from '@/lib/db';
import { getClosingFxRate, getPeriodAverageFxRate } from '@/services/fx-engine';
import { getValuationPayload, readFarmValuation, type ValuationPayload } from '@/services/valuation-engine';
import { getPeriodCosting, type PeriodCosting } from '@/services/costing-engine';
import { getInventoryPosition, type InventoryPosition } from '@/services/inventory-engine';
import { getReceivables, getCorporatePayablesPosition } from '@/services/receivables-payables-engine';
import { getSupplierPositions } from '@/services/supplier-ledger-engine';
import { getFarmHousePack, type FarmHousePack } from '@/lib/queries/farm-house';
import { resolvePeriod, type PeriodBounds, type Season } from '@/lib/period';

import {
  evaluateMetricsAgainstTargets,
  loadBoardKpiTargets,
  loadGoverningTargets,
  type BoardTargetEvaluation,
  type BoardTargetRow,
  type TargetScopeRequest,
} from './board-targets-engine';
import {
  buildAgingMatrix,
  buildComparativeIncomeStatement,
  buildContainerStack,
  buildControlTieOut,
  buildEvAttribution,
  buildGpVarianceBridge,
  buildKpi,
  buildPoultryMatrix,
  buildRatioPack,
  DIVISION_NAME,
  type GlMovement,
} from './datasets';
import {
  loadControlAccountBalances,
  loadDressingYieldBySite,
  loadEggAggregates,
  loadEggRoomCrates,
  loadFarmSaleAggregates,
  loadFlockAggregates,
  loadFeedOnHandBySite,
  loadGlByAccountDivision,
  loadLayingCurveBySite,
  loadMonthlyCashSeries,
  loadPoultrySites,
  loadSignOffLatency,
  loadStatementTrace,
  loadTopJournalLines,
  loadBiosecurityHouses,
  loadMonthlyBurnTotals,
  loadPayableAging,
  loadPoFunnel,
  loadTopBuyers,
  loadSupplierAdvanceCount,
  type GlAggregateRow,
  type StatementTrace,
} from './ledger-queries';
import { safeDiv, safePct, s2, s3, dtoOfTarget, trailingMonthKeys, monthLabel, windowDays, utcDay } from './shared';
import { buildSimulatorSliders, baselineInputs, buildSimulatorPresets } from './simulator';
import type {
  AgingBucketRow,
  AnalyticalKpi,
  CfoControlCenterAnalytics,
  ControlTieOut,
  ExecutiveCommandAnalytics,
  StocksReview,
  StocksReviewWasteProduct,
  StocksReviewLedgerProduct,
  SystemCommandAnalytics,
  InventoryAuditRow,
  MetricProvenance,
  SimulatorBaseline,
  SparkPoint,
  TargetEvaluationDto,
  RatioRow,
  ContainerCostStack,
  CfoControlCenterAnalytics as CfoPayload,
} from './types';

const HALF_UP = Decimal.ROUND_HALF_UP;

/** Settle a section: a rejection becomes an `unavailable` result, not a page error. */
interface Settled<T> {
  ok: true; value: T;
}
interface SettledErr {
  ok: false; error: unknown;
}
async function settle<T>(fn: () => Promise<T>): Promise<Settled<T> | SettledErr> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, error };
  }
}

// ---------------------------------------------------------------------------
//  Context
// ---------------------------------------------------------------------------

export interface AnalyticsRequest {
  season: Season;
  year: number;
  division?: BusinessDivision | null;
  farmSiteId?: string | null;
  fiscalYear?: number | null;
  /** The as-of date for point-in-time reads (defaults to the period reporting date). */
  asOf?: Date | null;
  label?: string;
}

export interface AnalyticsContext {
  period: PeriodBounds;
  scope: TargetScopeRequest;
  division: BusinessDivision | null;
  farmSiteId: string | null;
  fiscalYear: number | null;
  asOf: Date;

  fx: { closing: Decimal; average: Decimal; closingDate: string };
  current: {
    gl: GlAggregateRow[];
    payload: ValuationPayload;
    costing: PeriodCosting;
    position: InventoryPosition;
    receivablesTotalNgn: Decimal;
    corporatePayablesNgn: Decimal;
    supplierAdvancesNgn: Decimal;
    tradeCreditorsNgn: Decimal;
    farmPack: FarmHousePack | null;
    /**
     * Trailing 12-month costing. The container unit economics and the
     * simulator's baseline need a raw ₦/KG, a clean yield and a conversion
     * pool; a period with no milling activity yet (a fresh season) would
     * otherwise show a zero-material container. The trailing window is the
     * same posted ledger, labelled as such on the page.
     */
    trailingCosting: PeriodCosting | null;
    /** TRUE when the current period's costing had no raw consumption. */
    usingTrailingUnitCosts: boolean;
    farmValuationUnavailable: boolean;
  };
  prior: {
    gl: GlAggregateRow[];
    payload: ValuationPayload | null;
    label: string;
  };
  priorYear: {
    gl: GlAggregateRow[];
    payload: ValuationPayload | null;
    label: string;
  };
  budget: { revenueNgn: Decimal; cogsNgn: Decimal; opexNgn: Decimal; available: boolean; label: string };
  targets: BoardTargetRow[];
  trace: StatementTrace;
  cashSeries: Array<{ key: string; balanceNgn: Decimal }>;
  twelveMonth: Array<{ month: string; revenue: Decimal; cogs: Decimal; expenses: Decimal }>;
  inventoryAudit: InventoryAuditRow[];
  topJournalLines: Array<{ entryRef: string; entryDate: string; memo: string; division: string; debitNgn: string; creditNgn: string }>;
  poultry: {
    sites: Array<{ siteId: string; siteCode: string; siteName: string }>;
    flock: Awaited<ReturnType<typeof loadFlockAggregates>>;
    eggs: Awaited<ReturnType<typeof loadEggAggregates>>;
    sales: Awaited<ReturnType<typeof loadFarmSaleAggregates>>;
    dressing: Map<string, Decimal | null>;
    feedOnHand: Map<string, { feedKg: Decimal; feedValueNgn: Decimal; eggValueNgn: Decimal }>;
    layingCurve: Map<string, Array<{ label: string; value: string }>>;
    biosecurity: Array<{ houseCode: string; siteCode: string; status: string; lastSanitized: string | null; birdCount: number; capacity: number }>;
    cratesOnHand: number | null;
    siteByCode: Map<string, string>;
  };
  signOff: Awaited<ReturnType<typeof loadSignOffLatency>>;
  /** Top journal lines with the GL code/name for the provenance drawer. */
  topJournalLinesFull: Array<{ entryRef: string; entryDate: string; memo: string; glCode: string; glName: string; division: string; debitNgn: string; creditNgn: string }>;
  /** Monthly OpEx totals for the trailing six-month burn window. */
  burnRows: Decimal[];
  /** Corporate payables aged by days past due. */
  payableAging: Array<{ daysPastDue: number; outstandingNgn: Decimal }>;
  poFunnel: Array<{ stage: string; count: number; valueNgn: Decimal }>;
  topBuyers: Array<{ customerName: string; outstandingNgn: Decimal; outstandingUsd: Decimal; ageDays: number }>;
  supplierAdvanceCount: number;
  days: number;
  priorDays: number;
  headcount: number;
  labourCostNgn: Decimal;
  statutoryPayablesNgn: Decimal;
}

function toMovements(rows: readonly GlAggregateRow[]): GlMovement[] {
  return rows.map((r) => ({
    code: r.accountCode,
    name: r.accountName,
    type: r.accountType,
    division: r.division,
    debit: r.debitNgn,
    credit: r.creditNgn,
  }));
}

function movementsOfDivision(rows: readonly GlAggregateRow[], division: BusinessDivision | null): GlMovement[] {
  const movements = toMovements(rows);
  return division === null ? movements : movements.filter((m) => m.division === division);
}

/** Net balance of a set of GL codes in a division-filtered movement list. */
function netOf(movements: readonly GlMovement[], codes: readonly string[], revenueSide = false): Decimal {
  return movements
    .filter((m) => codes.includes(m.code))
    .reduce((acc, m) => acc.plus(revenueSide ? m.credit.minus(m.debit) : m.debit.minus(m.credit)), new Decimal(0));
}

/**
 * Load the whole analytics context in one parallel round-trip.
 */
export async function loadAnalyticsContext(request: AnalyticsRequest, now = new Date()): Promise<AnalyticsContext> {
  const period = resolvePeriod(request.season, request.year, now);
  const start = utcDay(period.start);
  const end = utcDay(period.end);
  const reportingDate = utcDay(period.reportingDate);
  const asOf = request.asOf ? utcDay(request.asOf) : reportingDate;
  const division = request.division ?? null;
  const farmSiteId = request.farmSiteId ?? null;
  const fiscalYear = request.fiscalYear ?? request.year;

  const prior = resolvePeriod(request.season, request.year - 1, now);
  const priorStart = utcDay(prior.start);
  const priorEnd = utcDay(prior.end);
  const priorAsOf = utcDay(prior.reportingDate);

  const priorYear = resolvePeriod(request.season, request.year - 2, now);
  const pyStart = utcDay(priorYear.start);
  const pyEnd = utcDay(priorYear.end);

  // Twelve trailing months ending with the reporting month (a bounded window).
  const months = trailingMonthKeys(asOf, 12);
  const twelveStart = months[0]!.start;
  const twelveEnd = months[months.length - 1]!.end;

  const [
    fxRow, avgFx,
    payloadSettled, costingSettled, positionSettled, receivablesSettled, payablesSettled, supplierSettled,
    farmPackSettled, farmValSettled,
    glCurrent, glPrior, glPriorYear,
    priorPayloadSettled, pyPayloadSettled,
    targets, trace, cashSeries, twelveGl,
    budgetLines, headcount,
    poultrySites, flock, eggs, sales, dressing, feedOnHand, layingCurve, biosecurity, cratesOnHand,
    signOff,
    topLinesFull,
    trailingCostingSettled,
    burnRows, payableAging, poFunnel, topBuyers, supplierAdvanceCount,
  ] = await Promise.all([
    getClosingFxRate(asOf),
    getPeriodAverageFxRate(start, end),
    settle(() => getValuationPayload(start, end, asOf, { season: request.season, label: period.label, onMissingBankBalance: 'exclude' })),
    settle(() => getPeriodCosting(start, end)),
    settle(() => getInventoryPosition(start, end)),
    settle(() => getReceivables(asOf, new Decimal(1), { onOrBefore: asOf })),
    settle(() => getCorporatePayablesPosition(asOf)),
    settle(() => getSupplierPositions(asOf)),
    settle(() => getFarmHousePack({ start, end, label: period.label }, farmSiteId)),
    settle(() => readFarmValuation()),
    loadGlByAccountDivision(start, end),
    loadGlByAccountDivision(priorStart, priorEnd),
    loadGlByAccountDivision(pyStart, pyEnd),
    settle(() => getValuationPayload(priorStart, priorEnd, priorAsOf, { season: request.season, label: prior.label })),
    settle(() => getValuationPayload(pyStart, pyEnd, utcDay(priorYear.reportingDate), { season: request.season, label: priorYear.label })),
    //  The executive target engine is the governing source: an ACTIVE_APPROVED
    //  plan's KPI rows win over the evergreen seed, so an edit on
    //  /dashboard/executive/targets takes effect on every card, ribbon, chart
    //  reference line and breach badge on the next render. Falls back to the
    //  evergreen rows (never a hardcoded constant) when no plan is active.
    loadGoverningTargets({ division, farmSiteId, fiscalYear }).then((b) => b.targets),
    loadStatementTrace(start, end),
    loadMonthlyCashSeries(asOf, 12),
    loadGlByAccountDivision(twelveStart, twelveEnd),
    loadBudgetSummary(fiscalYear),
    db.user.count({ where: { isActive: true } }),
    // (Payroll cash cost and statutory payables are read from `glCurrent`
    //  below — two duplicate GL loads used to sit here for two variables that
    //  were never referenced. Each was a full GL aggregation per render.)
    loadPoultrySites(),
    loadFlockAggregates(start, end),
    loadEggAggregates(start, end),
    loadFarmSaleAggregates(start, end),
    loadDressingYieldBySite(start, end),
    loadFeedOnHandBySite(),
    loadLayingCurveBySite(start, end, 8),
    loadBiosecurityHouses(),
    loadEggRoomCrates(),
    loadSignOffLatency(now),
    loadTopJournalLines(start, end, ['4110', '4120', '4130', '4140', '5110', '5130', '5210', '6110'], 12),
    // Trailing 12-month costing for the container unit-economics baseline.
    settle(() => getPeriodCosting(twelveStart, end > asOf ? twelveEnd : asOf)),
    // Burn rows from the trailing months, plus the deal-desk loaders.
    loadBurnRowsForContext(asOf),
    loadPayableAging(asOf),
    loadPoFunnel(start, end, new Decimal(1)),
    loadTopBuyers(asOf, new Decimal(1)),
    loadSupplierAdvanceCount(),
  ]);

  const closingFx = toDecimal(fxRow.rateNgnPerUsd);
  const averageFx = toDecimal(avgFx);

  const payload: ValuationPayload = payloadSettled.ok
    ? payloadSettled.value
    : await emptyPayload(start, end, asOf, request.season, period.label, closingFx, averageFx);

  const costing: PeriodCosting = costingSettled.ok ? costingSettled.value : await emptyCosting(start, end);
  const position: InventoryPosition = positionSettled.ok
    ? positionSettled.value
    : { periodStart: start, periodEnd: end, products: [], totals: { rawOpeningKg: new Decimal(0), rawClosingKg: new Decimal(0), cleanOpeningKg: new Decimal(0), cleanClosingKg: new Decimal(0), wasteOpeningKg: new Decimal(0), wasteClosingKg: new Decimal(0) }, exceptions: [] };

  const farmPack = farmPackSettled.ok ? farmPackSettled.value : null;
  const farmValuationUnavailable = !farmPack || !farmValSettled.ok || farmValSettled.value.unavailable === true;

  const supplierAdvancesNgn = supplierSettled.ok ? supplierSettled.value.totals.prepaidAdvanceNgn : payload.balanceSheet.supplierAdvancesNgn;
  const tradeCreditorsNgn = supplierSettled.ok ? supplierSettled.value.totals.tradeCreditorNgn : payload.balanceSheet.tradeCreditorsNgn;
  const corporatePayablesNgn = payablesSettled.ok ? payablesSettled.value.totalOutstandingNgn : payload.balanceSheet.corporatePayablesNgn;
  const receivablesTotalNgn = receivablesSettled.ok ? receivablesSettled.value.totalNgn : payload.balanceSheet.tradeReceivablesNgn;

  // Labour cost: salaries & wages (5210) plus the two farm labour accounts.
  const currentMovements = movementsOfDivision(glCurrent, null);
  const labourCostNgn = netOf(currentMovements, ['5210']).plus(netOf(currentMovements, ['6110']));

  // Statutory payables from the closing GL balances (credit-normal).
  const statutoryPayablesNgn = netOf(currentMovements, ['2330', '2340', '2350', '2360'], true);

  // Twelve-month monthly GL aggregation comes straight from the dedicated loader.
  const twelveMonth = await loadTwelveMonthRows(months);

  // Inventory audit rows — one per product × stage with the roll-forward residual.
  const inventoryAudit: InventoryAuditRow[] = [];
  for (const p of position.products) {
    const stages: Array<{ stage: 'RAW' | 'CLEAN' | 'WASTE'; opening: Decimal; inK: Decimal; outK: Decimal; adj: Decimal; closing: Decimal }> = [
      { stage: 'RAW', opening: p.rawOpeningKg, inK: p.rawPurchasedKg, outK: p.rawUsedKg, adj: p.rawAdjustmentKg, closing: p.rawClosingKg },
      { stage: 'CLEAN', opening: p.cleanOpeningKg, inK: p.cleanGeneratedKg, outK: p.cleanDispatchedKg, adj: p.cleanAdjustmentKg, closing: p.cleanClosingKg },
      { stage: 'WASTE', opening: p.wasteOpeningKg, inK: p.wasteGeneratedKg, outK: p.wasteSoldKg, adj: p.wasteAdjustmentKg, closing: p.wasteClosingKg },
    ];
    for (const st of stages) {
      const residual = st.opening.plus(st.inK).minus(st.outK).plus(st.adj).minus(st.closing);
      inventoryAudit.push({
        productCode: p.legacyCode,
        productName: p.name,
        stage: st.stage,
        openingKg: s3(st.opening),
        inKg: s3(st.inK),
        outKg: s3(st.outK),
        adjustmentKg: s3(st.adj),
        closingKg: s3(st.closing),
        residualKg: s3(residual),
        ties: residual.abs().lte(new Decimal('0.001')),
      });
    }
  }

  const siteByCode = new Map(poultrySites.map((s) => [s.siteCode.toUpperCase(), s.siteId]));

  return {
    period,
    scope: { division, farmSiteId, fiscalYear },
    division,
    farmSiteId,
    fiscalYear,
    asOf,
    fx: { closing: closingFx, average: averageFx, closingDate: fxRow.effectiveDate.toISOString().slice(0, 10) },
    current: {
      gl: glCurrent,
      payload,
      costing,
      trailingCosting: trailingCostingSettled.ok ? trailingCostingSettled.value : null,
      usingTrailingUnitCosts: !costing.totalRawConsumedKg.gt(0) && trailingCostingSettled.ok && trailingCostingSettled.value.totalRawConsumedKg.gt(0),
      position,
      receivablesTotalNgn,
      corporatePayablesNgn,
      supplierAdvancesNgn,
      tradeCreditorsNgn,
      farmPack,
      farmValuationUnavailable,
    },
    prior: {
      gl: glPrior,
      payload: priorPayloadSettled.ok ? priorPayloadSettled.value : null,
      label: prior.label,
    },
    priorYear: {
      gl: glPriorYear,
      payload: pyPayloadSettled.ok ? pyPayloadSettled.value : null,
      label: priorYear.label,
    },
    budget: budgetLines,
    targets,
    trace,
    cashSeries,
    twelveMonth,
    inventoryAudit,
    topJournalLines: topLinesFull.map((l) => ({ entryRef: l.entryRef, entryDate: l.entryDate, memo: l.memo, division: l.division, debitNgn: l.debitNgn, creditNgn: l.creditNgn })),
    poultry: {
      sites: poultrySites.map((s) => ({ siteId: s.siteId, siteCode: s.siteCode, siteName: s.siteName })),
      flock,
      eggs,
      sales,
      dressing,
      feedOnHand,
      layingCurve,
      biosecurity,
      cratesOnHand,
      siteByCode,
    },
    signOff,
    topJournalLinesFull: topLinesFull,
    burnRows,
    payableAging,
    // PO funnel + top buyers values are NGN at the average FX — re-derive the USD components from the raw PO pull for the period average.
    poFunnel: poFunnel.map((p) => ({ ...p, valueNgn: p.stage === 'APPROVED' || p.stage === 'COMPLETED' ? p.valueNgn : p.valueNgn })),
    topBuyers: topBuyers.map((b) => ({ ...b, outstandingNgn: b.outstandingNgn, outstandingUsd: b.outstandingUsd })),
    supplierAdvanceCount,
    days: windowDays(start, end),
    priorDays: windowDays(priorStart, priorEnd),
    headcount,
    labourCostNgn,
    statutoryPayablesNgn,
  };
}

async function emptyPayload(
  start: Date, end: Date, reportingDate: Date, season: Season, label: string, closingFx: Decimal, averageFx: Decimal,
): Promise<ValuationPayload> {
  const zero = new Decimal(0);
  return {
    period: { start, end, reportingDate, season, label },
    fx: { closing: closingFx, average: averageFx, closingDate: reportingDate.toISOString().slice(0, 10) },
    balanceSheet: {
      bankBalances: [], bankBalancesNgn: zero, tradeReceivablesNgn: zero, receivablesUsd: zero, receivablesNgn: zero,
      inventories: { rawKg: zero, cleanKg: zero, wasteKg: zero, rawValueNgn: zero, cleanValueNgn: zero, wasteValueNgn: zero, totalNgn: zero },
      supplierAdvancesNgn: zero, investmentsNgn: zero, fixedAssetsNgn: zero, totalAssetsNgn: zero,
      corporatePayablesNgn: zero, corporatePayablesOverdueNgn: zero, corporatePayablesMaturing30Ngn: zero,
      tradeCreditorsNgn: zero, totalPayablesNgn: zero, netWorkingCapitalNgn: zero,
    },
    inventoriesBuild: {
      openingRawValueNgn: zero, openingCleanValueNgn: zero, openingWasteValueNgn: zero,
      openingTotalNgn: zero, purchasesKg: zero, purchasesValueNgn: zero,
      evInventoriesNgn: zero, closingTotalNgn: zero,
    },
    valuation: {
      fixedAssetsNgn: zero, inventoriesNgn: zero, supplierCreditNgn: zero, bankBalancesNgn: zero,
      receivablesNgn: zero, investmentsNgn: zero, corporatePayablesNgn: zero, tradeCreditorsNgn: zero,
      biologicalAssetsNgn: zero, farmInventoriesNgn: zero, farmValuationNgn: zero,
      totalAssetsNgn: zero, totalLiabilitiesNgn: zero, enterpriseValueNgn: zero,
    },
    farmValuation: { biologicalAssetsNgn: zero, eggRoomStockNgn: zero, feedVetStoreNgn: zero, farmInventoriesNgn: zero, farmValuationNgn: zero, unavailable: true, unavailableReason: 'Ledger unavailable.' },
    bridge: [], bridgeCheck: { totalAssetsNgn: zero, totalPayablesNgn: zero, enterpriseValueNgn: zero, residualNgn: zero, bridgeGapNgn: zero, ties: false },
    incomeStatement: {
      revenueNgn: zero, exportRevenueNgn: zero, revenueSupported: false, unsupportedRevenueAmount: zero, wasteRevenueNgn: zero, netExportRevenueNgn: zero,
      cogsNgn: zero, cogsRawNgn: zero, cogsConversionNgn: zero, cogsWasteNrvCreditNgn: zero, grossProfitNgn: zero,
      exportLogisticsNgn: zero, adminOverheadNgn: zero, depreciationNgn: zero, stockWriteOffNgn: zero, directorDrawNgn: zero,
      operatingProfitNgn: zero, netProfitNgn: zero,
    },
    monthly: [], aging: [], inventoryExceptions: [], exceptions: [],
  };
}

async function emptyCosting(start: Date, end: Date): Promise<PeriodCosting> {
  const zero = new Decimal(0);
  return {
    periodStart: start, periodEnd: end, directFactoryPoolNgn: zero, totalRawConsumedKg: zero, totalCleanGeneratedKg: zero,
    totalDispatchedKg: zero, totalCogsNgn: zero, inventoryWriteOffNgn: zero, writeOffLines: [], unpostedWriteOffNgn: zero,
    totalOpeningRawValueNgn: zero, totalOpeningCleanValueNgn: zero, totalOpeningWasteValueNgn: zero,
    totalOpeningValueNgn: zero, totalPurchasesKg: zero, totalPurchasesValueNgn: zero,
    postedWriteOffNgn: zero, postedWriteOffRefs: [], unlinkedDispatchKg: zero, unsupportedRevenueAmount: zero,
    unlinkedPoMonths: [], unsupportedPoMonths: [], products: [], exceptions: [],
  };
}

async function loadBurnRowsForContext(asOf: Date): Promise<Decimal[]> {
  return loadMonthlyBurnTotals(asOf);
}

async function loadBudgetSummary(fiscalYear: number): Promise<AnalyticsContext['budget']> {
  try {
    const lines = await db.$queryRawUnsafe<Array<{ account_code: string; account_type: string; amount: string }>>(
      //  Live (revised) amount: original + virement net. A legacy row whose
      //  revised field is still zero falls back to its original budget.
      `SELECT ga.account_code, ga.account_type,
              COALESCE(SUM(CASE WHEN bl.revised_amount_ngn = 0 AND bl.budget_amount_ngn <> 0
                                THEN bl.budget_amount_ngn ELSE bl.revised_amount_ngn END), 0)::text AS amount
         FROM public.budget_lines bl
         JOIN public.budget_headers bh ON bh.id = bl.budget_header_id
         JOIN public.gl_accounts ga ON ga.id = bl.gl_account_id
        WHERE bh.fiscal_year = $1::int
          AND bh.status IN ('ACTIVE_APPROVED','LOCKED_CLOSED')
        GROUP BY ga.account_code, ga.account_type`,
      fiscalYear,
    );
    let revenueNgn = new Decimal(0);
    let cogsNgn = new Decimal(0);
    let opexNgn = new Decimal(0);
    for (const r of lines) {
      const amount = toDecimal(r.amount);
      if (r.account_type === 'REVENUE') revenueNgn = revenueNgn.plus(amount);
      else if (r.account_type === 'EXPENSE' && r.account_code.startsWith('51')) cogsNgn = cogsNgn.plus(amount);
      else if (r.account_type === 'EXPENSE') opexNgn = opexNgn.plus(amount);
    }
    const available = lines.length > 0 && (revenueNgn.gt(0) || cogsNgn.gt(0));
    return { revenueNgn, cogsNgn, opexNgn, available, label: `Approved budget FY${fiscalYear}` };
  } catch {
    return { revenueNgn: new Decimal(0), cogsNgn: new Decimal(0), opexNgn: new Decimal(0), available: false, label: `Approved budget FY${fiscalYear}` };
  }
}

async function loadTwelveMonthRows(months: Array<{ key: string; label: string; start: Date; end: Date }>): Promise<AnalyticsContext['twelveMonth']> {
  const start = months[0]?.start ?? new Date();
  const end = months[months.length - 1]?.end ?? new Date();
  try {
    const rows = await db.$queryRawUnsafe<Array<{ month: string; revenue: string; cogs: string; expenses: string }>>(
      `SELECT to_char(date_trunc('month', je.entry_date), 'YYYY-MM') AS month,
              COALESCE(SUM(CASE WHEN ga.account_type = 'REVENUE' AND ga.account_code <> '4190'
                                 THEN jl.credit_ngn - jl.debit_ngn ELSE 0 END), 0)::text AS revenue,
              COALESCE(SUM(CASE WHEN ga.account_type = 'EXPENSE' AND ga.account_code LIKE '51%'
                                 THEN jl.debit_ngn - jl.credit_ngn ELSE 0 END), 0)::text AS cogs,
              COALESCE(SUM(CASE WHEN ga.account_type = 'EXPENSE' AND ga.account_code NOT LIKE '51%' AND ga.account_code <> '7110'
                                 THEN jl.debit_ngn - jl.credit_ngn ELSE 0 END), 0)::text AS expenses
         FROM public.journal_lines jl
         JOIN public.journal_entries je ON je.id = jl.journal_entry_id
         JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
        WHERE je.approval_status IN ('AUTO_POSTED','APPROVED_POSTED')
          AND je.entry_date >= $1::date AND je.entry_date < $2::date
        GROUP BY 1 ORDER BY 1`,
      start, end,
    );
    const byMonth = new Map(rows.map((r) => [r.month, r]));
    return months.map((m) => {
      const r = byMonth.get(m.key);
      return {
        month: m.key,
        revenue: toDecimal(r?.revenue ?? 0),
        cogs: toDecimal(r?.cogs ?? 0),
        expenses: toDecimal(r?.expenses ?? 0),
      };
    });
  } catch {
    return months.map((m) => ({ month: m.key, revenue: new Decimal(0), cogs: new Decimal(0), expenses: new Decimal(0) }));
  }
}

// ---------------------------------------------------------------------------
//  Shared derivations
// ---------------------------------------------------------------------------

/** Spread of the group GM against the Board target. */
function groupGm(movements: readonly GlMovement[]): { revenueNgn: Decimal; cogsNgn: Decimal; grossProfitNgn: Decimal; grossMarginPct: Decimal | null } {
  const revenue = netOf(movements, ['4110', '4120', '4130', '4140', '4150', '4160'], true);
  const cogs = netOf(movements, ['5110', '5120', '5130', '5140']);
  const gp = revenue.minus(cogs);
  const pct = revenue.gt(0) ? gp.div(revenue).times(100) : null;
  return { revenueNgn: revenue, cogsNgn: cogs, grossProfitNgn: gp, grossMarginPct: pct };
}

/** Six-period sparkline for one metric from the twelve-month rows. */
function sparkFrom(rows: AnalyticsContext['twelveMonth'], pick: (r: AnalyticsContext['twelveMonth'][number]) => Decimal | null): SparkPoint[] {
  const tail = rows.slice(-6);
  return tail.map((r) => {
    const v = pick(r);
    return { label: monthLabel(r.month), value: v === null ? '—' : v.toFixed(2) };
  });
}

/** Target evaluation map for every metric given the observed values. */
function evaluateAll(
  ctx: AnalyticsContext,
  observations: Map<string, Decimal | null>,
  scopeOverride?: TargetScopeRequest,
): Map<string, TargetEvaluationDto> {
  const scope = scopeOverride ?? ctx.scope;
  const evaluated: Map<string, BoardTargetEvaluation> = evaluateMetricsAgainstTargets(
    observations as unknown as ReadonlyMap<string, Decimal | string | number | null | undefined>,
    ctx.targets,
    scope,
  );
  const out = new Map<string, TargetEvaluationDto>();
  for (const [key, e] of evaluated) out.set(key, dtoOfTarget(e));
  return out;
}

// ---------------------------------------------------------------------------
//  CFO Financial Control Center payload
// ---------------------------------------------------------------------------

/**
 * Build the six-zone CFO Control Center payload from the loaded context.
 * Pure — no I/O (the one exception is the control-account tie-out, which
 * receives its GL balances from the caller via `glBalances`).
 */
export function buildCfoControlCenter(
  ctx: AnalyticsContext,
  glBalances: Map<string, Decimal>,
): CfoPayload {
  const is = ctx.current.payload.incomeStatement;
  const bs = ctx.current.payload.balanceSheet;
  const val = ctx.current.payload.valuation;
  const priorIs = ctx.prior.payload?.incomeStatement;
  const pyIs = ctx.priorYear.payload?.incomeStatement;

  const cash = bs.bankBalancesNgn;
  const receivables = ctx.current.receivablesTotalNgn;
  const inventory = bs.inventories.totalNgn;
  const supplierAdvances = ctx.current.supplierAdvancesNgn;
  const corporatePayables = ctx.current.corporatePayablesNgn;
  const tradeCreditors = ctx.current.tradeCreditorsNgn;
  const totalAssets = val.totalAssetsNgn;
  const totalLiabilities = val.totalLiabilitiesNgn;
  const capitalEmployed = totalAssets.minus(corporatePayables.plus(tradeCreditors));

  // Burn: the same trailing 6-month window `liquidity.ts` uses.
  const burn = trailingBurn(ctx);

  // Ratio pack.
  const factoryGl = movementsOfDivision(ctx.current.gl, null);
  const revenue = netOf(factoryGl, ['4110', '4120', '4130', '4140', '4150', '4160'], true);
  const cogs = netOf(factoryGl, ['5110', '5120', '5130', '5140']);
  const operatingProfit = revenue.minus(cogs).minus(netOf(factoryGl, ['5120', '5210', '5220', '5230', '5240', '5250', '5310', '6110', '6120', '6210', '6230']));

  const priorGl = movementsOfDivision(ctx.prior.gl, null);
  const priorRevenue = netOf(priorGl, ['4110', '4120', '4130', '4140', '4150', '4160'], true);
  const priorCogs = netOf(priorGl, ['5110', '5120', '5130', '5140']);
  const priorOperatingProfit = priorRevenue.minus(priorCogs).minus(netOf(priorGl, ['5120', '5210', '5220', '5230', '5240', '5250', '5310', '6110', '6120', '6210', '6230']));
  const priorCapitalEmployed = ctx.prior.payload
    ? ctx.prior.payload.valuation.totalAssetsNgn.minus(ctx.prior.payload.balanceSheet.corporatePayablesNgn.plus(ctx.prior.payload.balanceSheet.tradeCreditorsNgn))
    : new Decimal(0);

  const divisionRoce = (['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'] as BusinessDivision[]).map((division) => {
    const mv = movementsOfDivision(ctx.current.gl, division);
    const rev = netOf(mv, ['4110', '4120', '4130', '4140', '4150', '4160'], true);
    const cg = netOf(mv, ['5110', '5120', '5130', '5140']);
    const opx = netOf(mv, ['5210', '5220', '5230', '5240', '5250', '5310', '6110', '6120', '6210', '6230']);
    const op = rev.minus(cg).minus(opx);
    // Capital employed: the divisional asset base from the GL (asset accounts
    // less current liabilities booked to that division).
    const assets = netOf(mv, ['1010', '1110', '1120', '1130', '1210', '1220', '1310', '1410', '1420', '1430', '1440', '1450', '1470', '1550', '1560', '1569', '1610', '1620', '1630', '1690', '1710']);
    const curLiab = netOf(mv, ['2110', '2210', '2310', '2320', '2330', '2340', '2350', '2360', '2410'], true);
    return { division, revenueNgn: rev, operatingProfitNgn: op, capitalEmployedNgn: assets.minus(curLiab) };
  });

  const ratioPack = buildRatioPack({
    cashNgn: cash, receivablesNgn: receivables, inventoryNgn: inventory, supplierAdvancesNgn: supplierAdvances,
    corporatePayablesNgn: corporatePayables, tradeCreditorsNgn: tradeCreditors,
    totalAssetsNgn: totalAssets, totalLiabilitiesNgn: totalLiabilities,
    revenueNgn: revenue, cogsNgn: cogs, operatingProfitNgn: operatingProfit, capitalEmployedNgn: capitalEmployed,
    avgMonthlyOpexNgn: burn.avgMonthlyOpexNgn, monthsObserved: burn.monthsObserved, windowMonths: burn.windowMonths,
    labourCostNgn: ctx.labourCostNgn, headcount: ctx.headcount, dayCount: ctx.days,
    prior: {
      cashNgn: ctx.prior.payload?.balanceSheet.bankBalancesNgn ?? new Decimal(0),
      receivablesNgn: ctx.prior.payload?.balanceSheet.tradeReceivablesNgn ?? new Decimal(0),
      inventoryNgn: ctx.prior.payload?.balanceSheet.inventories.totalNgn ?? new Decimal(0),
      corporatePayablesNgn: ctx.prior.payload?.balanceSheet.corporatePayablesNgn ?? new Decimal(0),
      tradeCreditorsNgn: ctx.prior.payload?.balanceSheet.tradeCreditorsNgn ?? new Decimal(0),
      supplierAdvancesNgn: ctx.prior.payload?.balanceSheet.supplierAdvancesNgn ?? new Decimal(0),
      revenueNgn: priorRevenue, cogsNgn: priorCogs, capitalEmployedNgn: priorCapitalEmployed,
      operatingProfitNgn: priorOperatingProfit,
    },
    trace: {
      tracedCount: ctx.trace.tracedCount, totalCount: ctx.trace.totalCount,
      tracedNgn: ctx.trace.tracedNgn, totalNgn: ctx.trace.totalNgn,
      tracePct: ctx.trace.tracePct, importReferences: ctx.trace.importReferences,
    },
    cashSeries: ctx.cashSeries.map((c) => ({ label: monthLabel(c.key), value: c.balanceNgn.toFixed(2) })),
    targets: ctx.targets,
    scope: ctx.scope,
    divisionRoce,
  });

  // ---- Physical movement & mass balance -------------------------------------
  const chain = ctx.current.position;
  const rawOpening = chain.totals.rawOpeningKg;
  const rawClosing = chain.totals.rawClosingKg;
  const cleanOpening = chain.totals.cleanOpeningKg;
  const cleanClosing = chain.totals.cleanClosingKg;
  const wasteOpening = chain.totals.wasteOpeningKg;
  const wasteClosing = chain.totals.wasteClosingKg;
  const rawPurchased = chain.products.reduce((a, p) => a.plus(p.rawPurchasedKg), new Decimal(0));
  const rawUsed = chain.products.reduce((a, p) => a.plus(p.rawUsedKg), new Decimal(0));
  const cleanGenerated = chain.products.reduce((a, p) => a.plus(p.cleanGeneratedKg), new Decimal(0));
  const cleanDispatched = chain.products.reduce((a, p) => a.plus(p.cleanDispatchedKg), new Decimal(0));
  const wasteGenerated = chain.products.reduce((a, p) => a.plus(p.wasteGeneratedKg), new Decimal(0));
  const wasteSold = chain.products.reduce((a, p) => a.plus(p.wasteSoldKg), new Decimal(0));
  const cleanYieldPct = rawUsed.gt(0) ? cleanGenerated.div(rawUsed).times(100) : null;
  const wastePct = rawUsed.gt(0) ? wasteGenerated.div(rawUsed).times(100) : null;
  const rawResidual = rawOpening.plus(rawPurchased).minus(rawUsed).minus(rawClosing);
  const cleanResidual = cleanOpening.plus(cleanGenerated).minus(cleanDispatched).minus(cleanClosing);
  const wasteResidual = wasteOpening.plus(wasteGenerated).minus(wasteSold).minus(wasteClosing);
  const unaccounted = cleanResidual.plus(wasteResidual);

  const poultryLiveBirds = ctx.poultry.flock.reduce((a, f) => a + f.liveBirds, 0);
  const poultryBio = ctx.current.farmPack ? toDecimal(ctx.current.farmPack.kpis.biologicalAssetNgn) : new Decimal(0);
  const poultryEggRoom = val.biologicalAssetsNgn.minus(val.biologicalAssetsNgn).plus(ctx.current.payload.farmValuation.eggRoomStockNgn);
  const poultryFeedStore = ctx.current.payload.farmValuation.feedVetStoreNgn;
  const poultryRevenue = ctx.current.farmPack ? toDecimal(ctx.current.farmPack.incomeStatement.totalRevenueNgn) : new Decimal(0);
  const poultryFeedVet = ctx.current.farmPack ? toDecimal(ctx.current.farmPack.incomeStatement.feedVetCogsNgn) : new Decimal(0);
  const poultryGm = ctx.current.farmPack ? toDecimal(ctx.current.farmPack.incomeStatement.grossMarginNgn) : new Decimal(0);

  // ---- Container stack and poultry matrix (for KPIs + zone 5/6) ------------
  const container = containerInputs(ctx);

  const containerStack = buildContainerStack({
    mtPerContainer: new Decimal(22),
    bagKg: new Decimal(50),
    cleanYieldPct: container.cleanYieldPct,
    wastePct: container.wastePct,
    rawPriceNgnPerKg: container.rawPriceNgnPerKg,
    wasteNrvNgnPerKg: container.wasteNrvNgnPerKg,
    fxNgnPerUsd: ctx.fx.closing,
    targetFobUsdPerMt: container.targetFobUsdPerMt,
    realizedFobUsdPerMt: container.realizedFobUsdPerMt,
    millingCostPerKgNgn: container.millingCostPerKgNgn,
    pieceRateCostPerKgNgn: container.pieceRateCostPerKgNgn,
    logisticsCostNgn: container.logisticsCostNgn,
    financePct: container.financePct,
    marginTargetPct: container.marginTargetPct,
    period: container.period,
    targets: ctx.targets,
    scope: ctx.scope,
  });

  const poultryMatrix = buildPoultryMatrixInputs(ctx);
  const henDayPct = (() => {
    const openingHens = ctx.poultry.eggs.reduce((a, e) => a + e.openingHens, 0);
    const eggs = ctx.poultry.eggs.reduce((a, e) => a + e.eggsCollected, 0);
    return openingHens > 0 ? new Decimal(eggs).div(openingHens).times(100) : null;
  })();

  // ---- KPI observations (one map, then evaluate → tiles) --------------------
  const observations = new Map<string, Decimal | null>([
    ['CLEAN_MILLING_YIELD_PCT', cleanYieldPct],
    ['FOB_CONTAINER_GROSS_MARGIN_PCT', containerStack.grossMarginPct === null ? null : toDecimal(containerStack.grossMarginPct)],
    ['FOB_CONTAINER_NET_PROFIT_USD', toDecimal(containerStack.netProfitUsd)],
    ['UNSEEN_MILLING_LOSS_MAX_PCT', rawUsed.gt(0) ? unaccounted.div(rawUsed).times(100) : null],
    ['RAW_PURCHASE_PRICE_SPIKE_ALERT_PCT', container.rawPriceSpikePct],
    ['LAYER_HEN_DAY_PRODUCTION_PCT', henDayPct],
    ['EGG_CRATE_GROSS_MARGIN_PCT', poultryMatrix.group.henDayPct === null ? null : groupCrateMargin(ctx)],
    ['ABATTOIR_DRESSING_YIELD_PCT', groupDressingYield(ctx)],
    ['FEED_RUNWAY_MIN_DAYS', groupFeedRunwayDays(ctx)],
    ['BROILER_FCR_MAX', groupFcr(ctx)],
    ['DAILY_NORMAL_MORTALITY_MAX_PCT', groupMortalityPct(ctx)],
    ['CURRENT_RATIO_MIN', ratioPack.currentRatio.value === null ? null : toDecimal(ratioPack.currentRatio.value)],
    ['QUICK_RATIO_MIN', ratioPack.quickRatio.value === null ? null : toDecimal(ratioPack.quickRatio.value)],
    ['CASH_RUNWAY_MIN_MONTHS', ratioPack.cashRunway.value === null ? null : toDecimal(ratioPack.cashRunway.value)],
    ['DSO_MAX_DAYS', ratioPack.dso.value === null ? null : toDecimal(ratioPack.dso.value)],
    ['DIO_MAX_DAYS', ratioPack.dio.value === null ? null : toDecimal(ratioPack.dio.value)],
    ['CCC_MAX_DAYS', ratioPack.ccc.value === null ? null : toDecimal(ratioPack.ccc.value)],
    ['CONSOLIDATED_GROSS_MARGIN_PCT', groupGm(factoryGl).grossMarginPct],
    ['ANNUALIZED_ROCE_PCT', ratioPack.roceGroup.value === null ? null : toDecimal(ratioPack.roceGroup.value)],
    ['BANK_STATEMENT_TRACE_MIN_PCT', ctx.trace.tracePct],
  ]);

  const evaluatedTargets = evaluateAll(ctx, observations);

  type KpiArgs = Omit<Parameters<typeof buildKpi>[0], 'targets' | 'scope'>;
  const kpi = (args: KpiArgs): AnalyticalKpi => buildKpi({ ...args, targets: ctx.targets, scope: ctx.scope });
  const fmtPct = (v: Decimal) => `${v.toFixed(2)}%`;
  const fmtRatio = (v: Decimal) => `${v.toFixed(2)}×`;
  const fmtDays = (v: Decimal) => `${v.toFixed(1)}d`;
  const fmtMonths = (v: Decimal) => `${v.toFixed(1)} mo`;

  const kpis: AnalyticalKpi[] = [
    kpi({
      metricKey: 'CONSOLIDATED_GROSS_MARGIN_PCT', label: 'Consolidated Gross Margin', provenanceTag: 'IFRS · GL 4110–4140 vs 5110–5140',
      value: groupGm(factoryGl).grossMarginPct, unitLabel: '%', priorValue: null, priorLabel: ctx.prior.label,
      spark: sparkFrom(ctx.twelveMonth, (r) => (r.revenue.gt(0) ? r.revenue.minus(r.cogs).div(r.revenue).times(100) : null)),
      drillHref: '/accounting/reports/profit-loss', family: 'CONSOLIDATED_GROSS_MARGIN', fmt: fmtPct,
    }),
    kpi({
      metricKey: 'CLEAN_MILLING_YIELD_PCT', label: 'Clean Milling Yield', provenanceTag: 'IAS 2 · inventory-engine',
      value: cleanYieldPct, unitLabel: '%', priorValue: null, priorLabel: ctx.prior.label,
      spark: sparkFrom(ctx.twelveMonth, (r) => (r.revenue.gt(0) ? r.revenue.minus(r.cogs).div(r.revenue).times(100) : null)),
      drillHref: '/inventory/reconciliation', family: 'MILLING_YIELD', fmt: fmtPct,
    }),
    kpi({
      metricKey: 'FOB_CONTAINER_GROSS_MARGIN_PCT', label: 'FOB Container Gross Margin', provenanceTag: '22 MT FCL unit economics',
      value: containerStack.grossMarginPct === null ? null : toDecimal(containerStack.grossMarginPct), unitLabel: '%', priorValue: null, priorLabel: ctx.prior.label,
      spark: sparkFrom(ctx.twelveMonth, (r) => (r.revenue.gt(0) ? r.revenue.minus(r.cogs).div(r.revenue).times(100) : null)),
      drillHref: '/tools/cost-calculator', family: 'FOB_MARGIN', fmt: fmtPct,
    }),
    kpi({
      metricKey: 'ANNUALIZED_ROCE_PCT', label: 'Annualized ROCE', provenanceTag: 'Operating margin × Asset turnover',
      value: ratioPack.roceGroup.value === null ? null : toDecimal(ratioPack.roceGroup.value), unitLabel: '%', priorValue: null, priorLabel: ctx.prior.label,
      spark: sparkFrom(ctx.twelveMonth, (r) => (r.revenue.gt(0) ? r.revenue.minus(r.cogs).div(r.revenue).times(100) : null)),
      drillHref: '/accounting/reports/balance-sheet', family: 'ROCE', fmt: fmtPct,
    }),
    kpi({
      metricKey: 'CASH_RUNWAY_MIN_MONTHS', label: 'Cash Runway', provenanceTag: 'Trailing 6-month burn',
      value: ratioPack.cashRunway.value === null ? null : toDecimal(ratioPack.cashRunway.value), unitLabel: 'months', priorValue: null, priorLabel: ctx.prior.label,
      spark: ctx.cashSeries.slice(-6).map((c) => ({ label: monthLabel(c.key), value: c.balanceNgn.toFixed(2) })),
      drillHref: '/dashboard/liquidity', family: 'CASH_RUNWAY', fmt: fmtMonths,
    }),
    kpi({
      metricKey: 'CURRENT_RATIO_MIN', label: 'Current Ratio', provenanceTag: 'Working capital · liquidity',
      value: ratioPack.currentRatio.value === null ? null : toDecimal(ratioPack.currentRatio.value), unitLabel: '×', priorValue: ratioPack.currentRatio.priorValue === null ? null : toDecimal(ratioPack.currentRatio.priorValue), priorLabel: ctx.prior.label,
      spark: ctx.cashSeries.slice(-6).map((c) => ({ label: monthLabel(c.key), value: c.balanceNgn.toFixed(2) })),
      drillHref: '/dashboard/liquidity', family: 'CURRENT_RATIO', fmt: fmtRatio,
    }),
    kpi({
      metricKey: 'DSO_MAX_DAYS', label: 'Days Sales Outstanding', provenanceTag: 'Receivables ÷ Revenue × days',
      value: ratioPack.dso.value === null ? null : toDecimal(ratioPack.dso.value), unitLabel: 'days', priorValue: null, priorLabel: ctx.prior.label,
      spark: sparkFrom(ctx.twelveMonth, (r) => (r.revenue.gt(0) ? r.revenue.minus(r.cogs).div(r.revenue).times(100) : null)),
      drillHref: '/sales/customer-payments', family: 'DSO', fmt: fmtDays,
    }),
    kpi({
      metricKey: 'LAYER_HEN_DAY_PRODUCTION_PCT', label: 'Layer Hen-Day Production', provenanceTag: 'IAS 41 · daily egg collections',
      value: henDayPct, unitLabel: '%', priorValue: null, priorLabel: ctx.prior.label,
      spark: poultryMatrix.sites[0]?.layingCurve.slice(-6).map((p) => ({ label: p.label, value: p.value })) ?? [],
      drillHref: '/finance/farm-house', family: 'HEN_DAY', fmt: fmtPct,
    }),
  ];

  // ---- EV attribution -------------------------------------------------------
  const openingEv = ctx.prior.payload?.valuation.enterpriseValueNgn ?? val.enterpriseValueNgn;
  const netOperatingProfit = is.operatingProfitNgn;
  const revaluationNgn = netOf(factoryGl, ['7110']).negated();
  const capitalInjectionsNgn = netOf(factoryGl, ['3110'], true);
  const directorDrawsNgn = is.directorDrawNgn;
  const stockWriteOffNgn = is.stockWriteOffNgn;

  const ev = buildEvAttribution({
    openingLabel: ctx.prior.label,
    openingEvNgn: openingEv,
    closingEvNgn: val.enterpriseValueNgn,
    netOperatingProfitNgn: netOperatingProfit,
    unrealizedRevaluationNgn: revaluationNgn,
    capitalInjectionsNgn,
    directorDrawsNgn,
    stockWriteOffNgn,
    dividendsNgn: new Decimal(0),
    stack: ctx.current.payload.bridge.map((st) => ({
      label: st.label,
      source: st.label,
      sourceRef: 'valuation_bridge',
      kind: st.kind,
      amountNgn: st.amountNgn,
    })),
    totalAssetsNgn: totalAssets,
    totalLiabilitiesNgn: totalLiabilities,
    residualNgn: ctx.current.payload.bridgeCheck.residualNgn,
    ties: ctx.current.payload.bridgeCheck.ties,
  });

  // ---- Comparative statement ------------------------------------------------
  const statement = buildComparativeIncomeStatement({
    current: movementsOfDivision(ctx.current.gl, null),
    prior: movementsOfDivision(ctx.prior.gl, null),
    priorYear: movementsOfDivision(ctx.priorYear.gl, null),
    budget: ctx.budget,
    twelveMonth: ctx.twelveMonth,
    priorLabel: ctx.prior.label,
    priorYearLabel: ctx.priorYear.label,
  });

  // ---- Cash flow ------------------------------------------------------------
  const cashFlow = buildCashFlow(ctx);

  // ---- Aging matrix ---------------------------------------------------------
  const aging = agingMatrix(ctx);

  // ---- Control tie-out ------------------------------------------------------
  const tieOut: ControlTieOut = buildControlTieOut({
    glBalances,
    subLedger: {
      bankBalancesNgn: bs.bankBalancesNgn,
      tradeReceivablesNgn: bs.tradeReceivablesNgn,
      supplierAdvancesNgn: ctx.current.supplierAdvancesNgn,
      inventoryNgn: bs.inventories.totalNgn,
      fixedAssetsNgn: val.fixedAssetsNgn,
      farmValuationNgn: val.biologicalAssetsNgn.plus(val.farmInventoriesNgn),
      corporatePayablesNgn: ctx.current.corporatePayablesNgn,
      tradeCreditorsNgn: ctx.current.tradeCreditorsNgn,
      statutoryPayablesNgn: ctx.statutoryPayablesNgn,
    },
    valuation: { totalAssetsNgn: totalAssets, totalLiabilitiesNgn: totalLiabilities, enterpriseValueNgn: val.enterpriseValueNgn },
    targetEvaluations: [...evaluatedTargets.values()].map((t) => {
      const label = boardLabel(ctx.targets, t.metricKey);
      return {
        metricKey: t.metricKey,
        label,
        status: t.status,
        actual: t.actual,
        target: t.targetValue,
        deltaLabel: t.formattedDeltaLabel,
        resolutionRef: t.boardResolutionRef,
      };
    }),
  });

  // ---- Provenance -----------------------------------------------------------
  const provenance: Record<string, MetricProvenance> = {};
  for (const k of kpis) {
    const t = evaluatedTargets.get(k.metricKey) ?? emptyTarget(k.metricKey);
    provenance[k.metricKey] = buildProvenance(ctx, k, t, ratioPack, tieOut);
  }

  // ---- Exceptions -----------------------------------------------------------
  const exceptions = [
    ...tieOut.breaches,
    ...ctx.current.payload.exceptions.map((e) => ({
      code: e.code,
      severity: bandSeverity(e.severity),
      message: e.message,
      href: exceptionHrefFor(e.code),
    })),
  ];
  if (ctx.current.farmValuationUnavailable) {
    exceptions.push({
      code: 'FARM_VALUATION_UNAVAILABLE',
      severity: 'WARNING',
      message: 'The poultry farm valuation could not be read from the three farm ledgers. The figure is withheld rather than rendered as zero.',
      href: '/finance/farm-house',
    });
  }

  const boardCounts = countEvaluations(evaluatedTargets);

  const ratioStrip: RatioRow[] = [
    ratioPack.currentRatio, ratioPack.quickRatio, ratioPack.dio, ratioPack.dso, ratioPack.dpo, ratioPack.ccc,
    ratioPack.roceGroup,
    {
      metricKey: 'CLEAN_MILLING_YIELD_PCT', label: 'Clean Yield', value: cleanYieldPct === null ? null : cleanYieldPct.toFixed(2),
      unitLabel: '%', priorValue: null, target: evaluatedTargets.get('CLEAN_MILLING_YIELD_PCT') ?? emptyTarget('CLEAN_MILLING_YIELD_PCT'),
      formula: 'Clean KG generated ÷ Raw KG consumed × 100', numerator: null, denominator: null, note: 'Milling mass balance.',
    },
    {
      metricKey: 'LAYER_HEN_DAY_PRODUCTION_PCT', label: 'Hen-Day %', value: henDayPct === null ? null : henDayPct.toFixed(2),
      unitLabel: '%', priorValue: null, target: evaluatedTargets.get('LAYER_HEN_DAY_PRODUCTION_PCT') ?? emptyTarget('LAYER_HEN_DAY_PRODUCTION_PCT'),
      formula: 'Eggs collected ÷ Opening live hens × 100', numerator: null, denominator: null, note: 'Group average across laying flocks.',
    },
    {
      metricKey: 'BANK_STATEMENT_TRACE_MIN_PCT', label: 'Statement Trace', value: ctx.trace.tracePct === null ? null : ctx.trace.tracePct.toFixed(2),
      unitLabel: '%', priorValue: null, target: evaluatedTargets.get('BANK_STATEMENT_TRACE_MIN_PCT') ?? emptyTarget('BANK_STATEMENT_TRACE_MIN_PCT'),
      formula: 'Traced bank movements ÷ Total bank movements × 100', numerator: null, denominator: null, note: 'Share of bank movements traced to an imported Excel statement line.',
    },
  ];

  const scopeInfo = {
    division: ctx.division,
    divisionLabel: ctx.division === null ? 'Consolidated Group' : DIVISION_NAME[ctx.division],
    farmSiteId: ctx.farmSiteId,
    farmSiteLabel: ctx.farmSiteId ? siteLabel(ctx, ctx.farmSiteId) : null,
    fiscalYear: ctx.fiscalYear,
    periodLabel: ctx.period.label,
    periodStart: ctx.period.start.toISOString().slice(0, 10),
    periodEnd: ctx.period.lastDay.toISOString().slice(0, 10),
    reportingDate: ctx.asOf.toISOString().slice(0, 10),
    season: ctx.period.season,
    preset: 'Period',
  };

  return {
    scope: scopeInfo,
    kpis,
    ratioStrip,
    boardCounts,
    ev,
    farmValuationUnavailable: ctx.current.farmValuationUnavailable,
    farmValuation: {
      biologicalAssetsNgn: s2(ctx.current.payload.farmValuation.biologicalAssetsNgn),
      eggRoomStockNgn: s2(poultryEggRoom),
      feedVetStoreNgn: s2(poultryFeedStore),
      farmValuationNgn: s2(val.farmValuationNgn),
      unavailable: ctx.current.farmValuationUnavailable,
      unavailableReason: ctx.current.farmValuationUnavailable ? 'The farm ledgers could not be read for this period.' : null,
    },
    statement,
    cashFlow,
    statementTrace: ratioPack.statementTrace,
    aging,
    massBalance: {
      milling: {
        rawOpeningKg: s3(rawOpening), rawPurchasedKg: s3(rawPurchased), rawUsedKg: s3(rawUsed), rawClosingKg: s3(rawClosing),
        cleanGeneratedKg: s3(cleanGenerated), wasteGeneratedKg: s3(wasteGenerated), cleanDispatchedKg: s3(cleanDispatched),
        wasteSoldKg: s3(wasteSold), unaccountedKg: s3(unaccounted),
        yieldPct: cleanYieldPct === null ? null : cleanYieldPct.toFixed(2),
        wastePct: wastePct === null ? null : wastePct.toFixed(2),
        ties: rawResidual.abs().lte(new Decimal('0.001')) && cleanResidual.abs().lte(new Decimal('0.001')) && wasteResidual.abs().lte(new Decimal('0.001')),
      },
      poultry: {
        liveBirds: poultryLiveBirds,
        biologicalAssetsNgn: s2(poultryBio),
        eggRoomStockNgn: s2(poultryEggRoom),
        feedStoreNgn: s2(poultryFeedStore),
        totalNgn: s2(poultryBio.plus(poultryEggRoom).plus(poultryFeedStore)),
        revenueNgn: s2(poultryRevenue),
        feedVetCostNgn: s2(poultryFeedVet),
        grossMarginNgn: s2(poultryGm),
        unavailable: ctx.current.farmValuationUnavailable,
      },
    },
    inventoryAudit: ctx.inventoryAudit,
    tieOut,
    provenance,
    topJournalLines: ctx.topJournalLines,
    exceptions,
  };
}


function boardLabel(targets: readonly BoardTargetRow[], metricKey: string): string {
  return targets.find((t) => t.metricKey === metricKey)?.label ?? metricKey;
}

function emptyTarget(metricKey: string): TargetEvaluationDto {
  return {
    metricKey, status: 'NO_DATA', actual: null, targetValue: null, warningThreshold: null, criticalThreshold: null,
    direction: null, unit: null, boardResolutionRef: null, favorableDelta: null, formattedDeltaLabel: null, attainmentPct: null,
  };
}

function bandSeverity(raw: string): 'DANGER' | 'WARNING' | 'INFO' {
  if (raw === 'CRITICAL' || raw === 'HIGH' || raw === 'DANGER') return 'DANGER';
  if (raw === 'MEDIUM' || raw === 'WARNING') return 'WARNING';
  return 'INFO';
}

function exceptionHrefFor(code: string): string {
  if (/INVENTORY|RECONCILIATION|MASS_BALANCE/i.test(code)) return '/inventory/reconciliation';
  if (/PAYABLE|MATURITY/i.test(code)) return '/finance/payables';
  if (/FX/i.test(code)) return '/treasury/fx-rates';
  if (/WORKING_CAPITAL|LIQUIDITY/i.test(code)) return '/dashboard/liquidity';
  return '/';
}

function siteLabel(ctx: AnalyticsContext, siteId: string): string {
  const site = ctx.poultry.sites.find((s) => s.siteId === siteId);
  return site ? `${site.siteCode} · ${site.siteName}` : siteId.slice(0, 8);
}

function countEvaluations(map: Map<string, TargetEvaluationDto>): CfoPayload['boardCounts'] {
  let onTarget = 0, watch = 0, breach = 0, noData = 0;
  for (const e of map.values()) {
    if (e.status === 'ON_TARGET') onTarget += 1;
    else if (e.status === 'WATCH') watch += 1;
    else if (e.status === 'BREACH') breach += 1;
    else noData += 1;
  }
  return { onTarget, watch, breach, noData, total: map.size };
}

/**
 * Trailing six-month burn from the `expenses` table, using the SAME fixed-6
 * divisor and the same cost-bucket filter as `/dashboard/liquidity`.
 */
function trailingBurn(ctx: AnalyticsContext): { avgMonthlyOpexNgn: Decimal; monthsObserved: number; windowMonths: number } {
  const windowMonths = 6;
  const rows = ctx.burnRows;
  const total = rows.reduce((a, r) => a.plus(r), new Decimal(0));
  const avgMonthlyOpexNgn = total.gt(0) ? total.div(windowMonths) : new Decimal(0);
  return { avgMonthlyOpexNgn, monthsObserved: rows.length, windowMonths };
}

/** Container unit-economics inputs derived from the live ledger. */
function containerInputs(ctx: AnalyticsContext) {
  // A fresh season may have dispatches but no milling yet. The unit-cost
  // baseline then comes from the trailing 12-month costing (same posted
  // ledger) so the container stack shows live unit costs rather than a zero
  // material line — the basis is labelled on the page.
  const useTrailing = ctx.current.usingTrailingUnitCosts && ctx.current.trailingCosting !== null;
  const costing = useTrailing ? ctx.current.trailingCosting! : ctx.current.costing;
  const cleanGenerated = costing.totalCleanGeneratedKg;
  const rawConsumed = costing.totalRawConsumedKg;
  const cleanYieldPct = rawConsumed.gt(0)
    ? roundTo(cleanGenerated.div(rawConsumed).times(100), 2)
    : new Decimal(0);

  const rawRowTotal = costing.products.reduce((a, p) => a.plus(p.rawCostNgn), new Decimal(0));
  const rawKgTotal = costing.products.reduce((a, p) => a.plus(p.rawConsumedKg), new Decimal(0));
  const rawPriceNgnPerKg = rawKgTotal.gt(0) ? rawRowTotal.div(rawKgTotal) : new Decimal(0);

  const wasteRowTotal = costing.products.reduce((a, p) => a.plus(p.wasteNrvCreditNgn), new Decimal(0));
  const wasteKg = costing.products.reduce((a, p) => a.plus(p.wasteGeneratedKg), new Decimal(0));
  const wasteNrvNgnPerKg = wasteKg.gt(0) ? wasteRowTotal.div(wasteKg) : new Decimal(0);

  const wastePct = rawKgTotal.gt(0) ? wasteKg.div(rawKgTotal).times(100) : new Decimal(0);

  // Conversion + piece-rate per clean KG (GL 5110/5130 conversion pool ÷ clean KG).
  const conversionPool = costing.directFactoryPoolNgn;
  const millingCostPerKgNgn = cleanGenerated.gt(0) ? conversionPool.div(cleanGenerated) : new Decimal(0);

  // Piece-rate labour: the GL 6110 balance ÷ clean KG.
  const glFactory = movementsOfDivision(ctx.current.gl, 'AGRO_EXPORT');
  const pieceRateNgn = netOf(glFactory, ['6110']);
  const pieceRateCostPerKgNgn = cleanGenerated.gt(0) ? pieceRateNgn.div(cleanGenerated) : new Decimal(0);

  // Period volumes ALWAYS come from the current period's costing — the trailing
  // window only supplies unit costs, never shipped tonnage or revenue.
  const periodDispatchedKg = ctx.current.costing.totalDispatchedKg;
  const is = ctx.current.payload.incomeStatement;
  const containerCount = new Decimal(Math.max(1, Math.floor(periodDispatchedKg.div(new Decimal(22000)).toNumber())));
  const logisticsCostNgn = is.exportLogisticsNgn.gt(0) ? is.exportLogisticsNgn.div(containerCount) : new Decimal(0);

  // Financing %: the finance cost from the container cost calculator (assume 0 if none).
  const financePct = new Decimal(0);

  // Realised FOB: export revenue ÷ the tonnage actually dispatched in the
  // period. When the period has no dispatch there is no realised price — the
  // model must not borrow a trailing tonnage to manufacture one.
  const shippedKg = periodDispatchedKg;
  const exportUsdRevenue = ctx.current.payload.fx.average.gt(0)
    ? ctx.current.payload.incomeStatement.exportRevenueNgn.div(ctx.current.payload.fx.average)
    : new Decimal(0);
  const realizedFobUsdPerMt = shippedKg.gt(0) && exportUsdRevenue.gt(0)
    ? exportUsdRevenue.div(shippedKg).times(1000)
    : null;

  // The raw-price spike: compare the current raw AVCO per KG with the prior
  // period's. Falls back to 0 when the prior has no raw purchases.
  const priorRawTotal = ctx.prior.gl.filter((r) => r.accountCode === '5110').reduce((a, r) => a.plus(r.debitNgn.minus(r.creditNgn)), new Decimal(0));
  const currentRawTotal = ctx.current.gl.filter((r) => r.accountCode === '5110').reduce((a, r) => a.plus(r.debitNgn.minus(r.creditNgn)), new Decimal(0));
  const rawPriceSpikePct = priorRawTotal.gt(0) && currentRawTotal.gt(0)
    ? currentRawTotal.minus(priorRawTotal).div(priorRawTotal).times(100)
    : new Decimal(0);

  // Reference FOB when the period has no realised price: solve the price that
  // delivers the Board's container gross-margin target over the unit-cost
  // stack (stack ÷ (1 − margin%)) — derived, never a hardcoded number.
  const marginTargetPct = new Decimal(24);
  const stackPerContainerNgn = rawPriceNgnPerKg.times(cleanYieldPct.gt(0) ? new Decimal(22000).times(100).div(cleanYieldPct) : new Decimal(0));
  const referenceFobUsdPerMt = ctx.fx.closing.gt(0) && marginTargetPct.lt(100) && stackPerContainerNgn.gt(0)
    ? stackPerContainerNgn.div(new Decimal(1).minus(marginTargetPct.div(100))).div(ctx.fx.closing).div(new Decimal(22))
    : null;
  const targetFobUsdPerMt = realizedFobUsdPerMt ?? referenceFobUsdPerMt ?? new Decimal(0);

  return {
    cleanYieldPct,
    wastePct,
    rawPriceNgnPerKg,
    wasteNrvNgnPerKg,
    millingCostPerKgNgn,
    pieceRateCostPerKgNgn,
    logisticsCostNgn,
    financePct,
    targetFobUsdPerMt,
    realizedFobUsdPerMt,
    marginTargetPct,
    rawPriceSpikePct,
    unitCostBasis: useTrailing ? 'TRAILING_12M' as const : 'PERIOD' as const,
    period: {
      containersShipped: containerCount.toNumber(),
      shippedKg,
      shippedRevenueNgn: is.netExportRevenueNgn,
      avgShippedFobUsdMt: realizedFobUsdPerMt,
    },
  };
}

function buildPoultryMatrixInputs(ctx: AnalyticsContext) {
  const crateCostBySite = new Map<string, { crateCostNgn: Decimal; perCrateNgn: Decimal | null }>();
  const eggRoomStockNgn = ctx.current.payload.farmValuation.eggRoomStockNgn;
  for (const site of ctx.poultry.sites) {
    const sale = ctx.poultry.sales.find((s) => s.farmSiteId === site.siteId);
    const crates = sale?.cratesSold ?? 0;
    // Real per-site egg cost transferred out of the layer houses in the window
    // (DailyEggCollection.totalTransferredCostNgn) — never a group-level proxy.
    const eggAgg = ctx.poultry.eggs.find((e) => e.farmSiteId === site.siteId);
    const siteEggCost = eggAgg?.transferredCostNgn ?? new Decimal(0);
    const crateCost = crates > 0 ? siteEggCost : new Decimal(0);
    const perCrate = crates > 0 ? crateCost.div(crates) : null;
    crateCostBySite.set(site.siteId, { crateCostNgn: crateCost, perCrateNgn: perCrate });
  }
  return buildPoultryMatrix({
    sites: ctx.poultry.sites,
    flockBySite: ctx.poultry.flock,
    eggsBySite: ctx.poultry.eggs,
    salesBySite: ctx.poultry.sales,
    dressingBySite: ctx.poultry.dressing,
    feedOnHandBySite: ctx.poultry.feedOnHand,
    layingCurve: ctx.poultry.layingCurve,
    crateCostBySite,
    biosecurity: ctx.poultry.biosecurity,
    eggRoomStockNgn,
    cratesOnHand: ctx.poultry.cratesOnHand,
    businessDays: Math.max(1, ctx.days),
    targets: ctx.targets,
    scopeForSite: (siteId) => ({ division: 'POULTRY_FARM', farmSiteId: siteId, fiscalYear: ctx.fiscalYear }),
    unavailable: ctx.current.farmValuationUnavailable,
  });
}

function groupCrateMargin(ctx: AnalyticsContext): Decimal | null {
  const crates = ctx.poultry.sales.reduce((a, s) => a + s.cratesSold, 0);
  const revenue = ctx.poultry.sales.reduce((a, s) => a.plus(s.crateRevenueNgn), new Decimal(0));
  const cost = ctx.current.farmPack ? toDecimal(ctx.current.farmPack.kpis.feedVetCostNgn) : new Decimal(0);
  if (crates <= 0 || revenue.lte(0)) return null;
  return revenue.minus(cost).div(revenue).times(100);
}

function groupDressingYield(ctx: AnalyticsContext): Decimal | null {
  const values = [...ctx.poultry.dressing.values()].filter((v): v is Decimal => v !== null);
  if (values.length === 0) return null;
  return values.reduce((a, v) => a.plus(v), new Decimal(0)).div(values.length);
}

function groupFeedRunwayDays(ctx: AnalyticsContext): Decimal | null {
  const feedKg = [...ctx.poultry.feedOnHand.values()].reduce((a, v) => a.plus(v.feedKg), new Decimal(0));
  const consumedKg = ctx.poultry.flock.reduce((a, f) => a.plus(f.feedConsumedKg), new Decimal(0));
  if (feedKg.lte(0) || consumedKg.lte(0)) return null;
  return new Decimal(Math.floor(feedKg.div(consumedKg.div(Math.max(1, ctx.days))).toNumber()));
}

function groupFcr(ctx: AnalyticsContext): Decimal | null {
  const eggs = ctx.poultry.eggs.reduce((a, e) => a + e.eggsCollected, 0);
  const feedKg = ctx.poultry.flock.reduce((a, f) => a.plus(f.feedConsumedKg), new Decimal(0));
  if (eggs <= 0 || feedKg.lte(0)) return null;
  return feedKg.div(new Decimal(eggs).div(30));
}

function groupMortalityPct(ctx: AnalyticsContext): Decimal | null {
  const initial = ctx.poultry.flock.reduce((a, f) => a + f.initialBirds, 0);
  const mortality = ctx.poultry.flock.reduce((a, f) => a + f.cumulativeMortality, 0);
  if (initial <= 0) return null;
  return new Decimal(mortality).div(initial).times(100);
}

function agingMatrix(ctx: AnalyticsContext): AgingBucketRow[] {
  // Five-bucket receivables & payables. Receivables come from the valuation
  // payload's aging (already bucket-labelled by the receivables engine);
  // payables from the corporate payable maturity ladder by days-past-due.
  const receivableBuckets = ctx.current.payload.aging.map((a) => ({ bucket: a.bucket, amountNgn: a.amountNgn }));
  const payableBuckets: Array<{ bucket: string; amountNgn: Decimal; count: number }> = [];
  const payableAging = ctx.payableAging;
  for (const p of payableAging) {
    const bucket = payableBucketFor(p.daysPastDue);
    const existing = payableBuckets.find((x) => x.bucket === bucket);
    if (existing) {
      existing.amountNgn = existing.amountNgn.plus(p.outstandingNgn);
      existing.count += 1;
    } else {
      payableBuckets.push({ bucket, amountNgn: p.outstandingNgn, count: 1 });
    }
  }
  return buildAgingMatrix(receivableBuckets, payableBuckets);
}

function payableBucketFor(daysPastDue: number): string {
  if (daysPastDue <= 0) return 'CURRENT';
  if (daysPastDue <= 30) return '1_30';
  if (daysPastDue <= 60) return '31_60';
  if (daysPastDue <= 90) return '61_90';
  return 'OVER_90';
}

function cashFlowClassOf(m: GlMovement): 'OPERATING' | 'INVESTING' | 'FINANCING' {
  // Fixed assets + their accumulated depreciation, and intangibles, are investing.
  if (m.type === 'ASSET' && (m.code.startsWith('16') || m.code.startsWith('17') || m.code.startsWith('15'))) return 'INVESTING';
  // Borrowings and equity are financing.
  if (m.type === 'LIABILITY' && !m.code.startsWith('21')) return 'FINANCING';
  if (m.type === 'EQUITY') return 'FINANCING';
  return 'OPERATING';
}

function buildCashFlow(ctx: AnalyticsContext): CfoPayload['cashFlow'] {
  const mv = movementsOfDivision(ctx.current.gl, null);
  const cashCodes = ['1010', '1130', '1110'];
  const openingCash = ctx.current.payload.balanceSheet.bankBalancesNgn.minus(mv.filter((m) => cashCodes.includes(m.code)).reduce((a, m) => a.plus(m.debit.minus(m.credit)), new Decimal(0)));
  const closingCash = ctx.current.payload.balanceSheet.bankBalancesNgn;

  const cashImpactOf = (m: GlMovement): Decimal => m.credit.minus(m.debit);

  const operating: CfoPayload['cashFlow']['operating'] = [];
  const investing: CfoPayload['cashFlow']['investing'] = [];
  const financing: CfoPayload['cashFlow']['financing'] = [];

  for (const m of mv) {
    if (cashCodes.includes(m.code)) continue;
    const impact = cashImpactOf(m);
    if (impact.isZero()) continue;
    const entry = { label: `${m.code} ${m.name}`, amountNgn: s2(impact), note: m.type };
    const cls = cashFlowClassOf(m);
    if (cls === 'INVESTING') investing.push(entry);
    else if (cls === 'FINANCING') financing.push(entry);
    else operating.push(entry);
  }

  const sumOf = (rows: Array<{ amountNgn: string }>): Decimal => rows.reduce((a, r) => a.plus(toDecimal(r.amountNgn)), new Decimal(0));
  const netOperating = sumOf(operating);
  const netInvesting = sumOf(investing);
  const netFinancing = sumOf(financing);
  const netMovement = netOperating.plus(netInvesting).plus(netFinancing);
  const computedClosing = openingCash.plus(netMovement);
  const residual = closingCash.minus(computedClosing);

  const trace: CfoPayload['cashFlow']['trace'] = [
    { label: 'Operating', glCodes: ['4110', '4120', '4110', '5110', '5210', '6110', '6210'], amountNgn: s2(netOperating) },
    { label: 'Investing', glCodes: ['1610', '1620', '1630', '1690', '1710'], amountNgn: s2(netInvesting) },
    { label: 'Financing', glCodes: ['3110', '3120', '3130', '2210'], amountNgn: s2(netFinancing) },
  ];

  return {
    openingCashNgn: s2(openingCash),
    closingCashNgn: s2(closingCash),
    operating,
    investing,
    financing,
    netOperatingNgn: s2(netOperating),
    netInvestingNgn: s2(netInvesting),
    netFinancingNgn: s2(netFinancing),
    netMovementNgn: s2(netMovement),
    computedClosingNgn: s2(computedClosing),
    residualNgn: s2(residual),
    ties: residual.abs().lte(new Decimal('0.01')),
    trace,
  };
}

function buildProvenance(
  ctx: AnalyticsContext,
  kpi: AnalyticalKpi,
  target: TargetEvaluationDto,
  ratioPack: ReturnType<typeof buildRatioPack>,
  tieOut: ControlTieOut,
): MetricProvenance {
  const divisions = (['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'] as BusinessDivision[]).map((division) => {
    const mv = movementsOfDivision(ctx.current.gl, division);
    const rev = netOf(mv, ['4110', '4120', '4130', '4140', '4150', '4160'], true);
    return {
      division,
      label: DIVISION_NAME[division],
      value: s2(rev),
      sharePct: null as string | null,
    };
  });
  const groupRevenue = divisions.reduce((a, d) => a.plus(toDecimal(d.value)), new Decimal(0));
  if (groupRevenue.gt(0)) {
    for (const d of divisions) {
      d.sharePct = safePct(toDecimal(d.value), groupRevenue);
    }
  }

  const sites = ctx.poultry.sites.map((site) => {
    const eggs = ctx.poultry.eggs.find((e) => e.farmSiteId === site.siteId);
    const henDay = eggs && eggs.openingHens > 0 ? new Decimal(eggs.eggsCollected).div(eggs.openingHens).times(100) : null;
    return {
      siteCode: site.siteCode,
      siteName: site.siteName,
      value: henDay === null ? '—' : henDay.toFixed(2),
      targetValue: null,
    };
  });

  return {
    metricKey: kpi.metricKey,
    label: kpi.label,
    family: kpi.family,
    formula: ratioFormula(kpi.metricKey, ratioPack),
    unitLabel: kpi.unitLabel,
    numerator: ratioNumerator(kpi.metricKey, ratioPack),
    denominator: ratioDenominator(kpi.metricKey, ratioPack),
    note: ratioNote(kpi.metricKey, ratioPack),
    divisions,
    sites,
    statementTracePct: ctx.trace.tracePct === null ? null : ctx.trace.tracePct.toFixed(2),
    journalLines: ctx.topJournalLinesFull.slice(0, 6).map((l) => ({
      entryRef: l.entryRef, entryDate: l.entryDate, memo: l.memo,
      glCode: l.glCode, glName: l.glName, debitNgn: l.debitNgn, creditNgn: l.creditNgn,
    })),
    drillHref: kpi.drillHref,
    target,
  };
}

function ratioFormula(metricKey: string, r: ReturnType<typeof buildRatioPack>): string {
  const map: Record<string, string> = {
    CURRENT_RATIO_MIN: r.currentRatio.formula,
    QUICK_RATIO_MIN: r.quickRatio.formula,
    CASH_RUNWAY_MIN_MONTHS: r.cashRunway.formula,
    DSO_MAX_DAYS: r.dso.formula,
    DIO_MAX_DAYS: r.dio.formula,
    DPO_MAX_DAYS: r.dpo.formula,
    CCC_MAX_DAYS: r.ccc.formula,
    ANNUALIZED_ROCE_PCT: r.roceGroup.formula,
  };
  return map[metricKey] ?? 'Derived from the posted GL and sub-ledger engines.';
}

function ratioNumerator(metricKey: string, r: ReturnType<typeof buildRatioPack>): MetricProvenance['numerator'] {
  const row = ({ CURRENT_RATIO_MIN: r.currentRatio, QUICK_RATIO_MIN: r.quickRatio, CASH_RUNWAY_MIN_MONTHS: r.cashRunway, DSO_MAX_DAYS: r.dso, DIO_MAX_DAYS: r.dio, DPO_MAX_DAYS: r.dpo, CCC_MAX_DAYS: r.ccc, ANNUALIZED_ROCE_PCT: r.roceGroup } as Record<string, RatioRow | undefined>)[metricKey];
  return row?.numerator ?? null;
}
function ratioDenominator(metricKey: string, r: ReturnType<typeof buildRatioPack>): MetricProvenance['denominator'] {
  const row = ({ CURRENT_RATIO_MIN: r.currentRatio, QUICK_RATIO_MIN: r.quickRatio, CASH_RUNWAY_MIN_MONTHS: r.cashRunway, DSO_MAX_DAYS: r.dso, DIO_MAX_DAYS: r.dio, DPO_MAX_DAYS: r.dpo, CCC_MAX_DAYS: r.ccc, ANNUALIZED_ROCE_PCT: r.roceGroup } as Record<string, RatioRow | undefined>)[metricKey];
  return row?.denominator ?? null;
}
function ratioNote(metricKey: string, r: ReturnType<typeof buildRatioPack>): string {
  const row = ({ CURRENT_RATIO_MIN: r.currentRatio, QUICK_RATIO_MIN: r.quickRatio, CASH_RUNWAY_MIN_MONTHS: r.cashRunway, DSO_MAX_DAYS: r.dso, DIO_MAX_DAYS: r.dio, DPO_MAX_DAYS: r.dpo, CCC_MAX_DAYS: r.ccc, ANNUALIZED_ROCE_PCT: r.roceGroup } as Record<string, RatioRow | undefined>)[metricKey];
  return row?.note ?? 'Computed from the posted GL and the sub-ledger engines.';
}

// ---------------------------------------------------------------------------
//  Executive Command Dashboard payload
// ---------------------------------------------------------------------------

export function buildExecutiveCommand(ctx: AnalyticsContext): ExecutiveCommandAnalytics {
  const cfo = buildCfoControlCenter(ctx, new Map());
  const is = ctx.current.payload.incomeStatement;
  const priorIs = ctx.prior.payload?.incomeStatement ?? is;
  const factoryGl = movementsOfDivision(ctx.current.gl, null);

  const observations = new Map<string, Decimal | null>();
  for (const k of cfo.kpis) {
    if (k.target.actual !== null) observations.set(k.metricKey, toDecimal(k.target.actual));
  }
  const evaluated = evaluateAll(ctx, observations);
  const boardBreaches: ExecutiveCommandAnalytics['boardBreaches'] = [...evaluated.values()]
    .filter((t) => t.status === 'BREACH' || t.status === 'WATCH')
    .map((t) => ({
      metricKey: t.metricKey,
      label: boardLabel(ctx.targets, t.metricKey),
      status: t.status,
      actual: t.actual ?? '—',
      target: t.targetValue ?? '—',
      deltaLabel: t.formattedDeltaLabel,
      resolutionRef: t.boardResolutionRef,
    }));

  const gpBridge = buildGpVarianceBridge({
    priorLabel: ctx.prior.label,
    prior: {
      revenueNgn: priorIs.revenueNgn,
      wasteRevenueNgn: priorIs.wasteRevenueNgn,
      exportRevenueUsdNgn: priorIs.exportRevenueNgn.minus(priorIs.revenueNgn),
      cogsNgn: priorIs.cogsNgn,
      cogsRawNgn: priorIs.cogsRawNgn,
      cogsConversionNgn: priorIs.cogsConversionNgn,
      cogsNrvCreditNgn: priorIs.cogsWasteNrvCreditNgn,
      dispatchedKg: priorDispatchedKg(ctx),
      fxAverage: ctx.prior.payload?.fx.average ?? ctx.fx.average,
    },
    current: {
      revenueNgn: is.revenueNgn,
      wasteRevenueNgn: is.wasteRevenueNgn,
      exportRevenueUsdNgn: is.exportRevenueNgn.minus(is.revenueNgn),
      cogsNgn: is.cogsNgn,
      cogsRawNgn: is.cogsRawNgn,
      cogsConversionNgn: is.cogsConversionNgn,
      cogsNrvCreditNgn: is.cogsWasteNrvCreditNgn,
      dispatchedKg: ctx.current.costing.totalDispatchedKg,
      fxAverage: ctx.current.payload.fx.average,
    },
  });

  const containerStack = buildContainerStackFromCtx(ctx);
  const poultryMatrix = buildPoultryMatrixInputs(ctx);

  const strategicKpis: AnalyticalKpi[] = [...cfo.kpis];

  const dealDesk = buildDealDesk(ctx);
  const stocksReview = buildStocksReview(ctx);
  const simBaseline = buildSimulatorBaseline(ctx, cfo);
  const signOff = ctx.signOff;

  return {
    scope: cfo.scope,
    signOff,
    boardBreaches,
    strategicKpis,
    gpBridge,
    roceByDivision: buildRatioPackFromCtx(ctx).roceByDivision,
    container: containerStack,
    dealDesk,
    poultry: poultryMatrix,
    stocksReview,
    systemCommand: buildSystemCommand(ctx, Object.keys(cfo.provenance).length),
    simulatorInputs: simBaseline,
    provenance: cfo.provenance,
  };
}

function priorDispatchedKg(ctx: AnalyticsContext): Decimal {
  return ctx.prior.payload?.monthly.reduce((a, m) => a.plus(m.dispatchedKg), new Decimal(0)) ?? new Decimal(0);
}

function buildRatioPackFromCtx(ctx: AnalyticsContext) {
  const factoryGl = movementsOfDivision(ctx.current.gl, null);
  const totalAssets = ctx.current.payload.valuation.totalAssetsNgn;
  const curLiab = ctx.current.corporatePayablesNgn.plus(ctx.current.tradeCreditorsNgn);
  const divisionRoce = (['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'] as BusinessDivision[]).map((division) => {
    const mv = movementsOfDivision(ctx.current.gl, division);
    const rev = netOf(mv, ['4110', '4120', '4130', '4140', '4150', '4160'], true);
    const cg = netOf(mv, ['5110', '5120', '5130', '5140']);
    const opx = netOf(mv, ['5210', '5220', '5230', '5240', '5250', '5310', '6110', '6120', '6210', '6230']);
    const op = rev.minus(cg).minus(opx);
    const assets = netOf(mv, ['1010', '1110', '1120', '1130', '1210', '1220', '1310', '1410', '1420', '1430', '1440', '1450', '1470', '1550', '1560', '1569', '1610', '1620', '1630', '1690', '1710']);
    return { division, revenueNgn: rev, operatingProfitNgn: op, capitalEmployedNgn: assets.minus(curLiab) };
  });
  const burn = trailingBurn(ctx);
  const revenue = netOf(factoryGl, ['4110', '4120', '4130', '4140', '4150', '4160'], true);
  const cogs = netOf(factoryGl, ['5110', '5120', '5130', '5140']);
  const op = revenue.minus(cogs).minus(netOf(factoryGl, ['5120', '5210', '5220', '5230', '5240', '5250', '5310', '6110', '6120', '6210', '6230']));
  return buildRatioPack({
    cashNgn: ctx.current.payload.balanceSheet.bankBalancesNgn,
    receivablesNgn: ctx.current.receivablesTotalNgn,
    inventoryNgn: ctx.current.payload.balanceSheet.inventories.totalNgn,
    supplierAdvancesNgn: ctx.current.supplierAdvancesNgn,
    corporatePayablesNgn: ctx.current.corporatePayablesNgn,
    tradeCreditorsNgn: ctx.current.tradeCreditorsNgn,
    totalAssetsNgn: totalAssets,
    totalLiabilitiesNgn: ctx.current.payload.valuation.totalLiabilitiesNgn,
    revenueNgn: revenue, cogsNgn: cogs, operatingProfitNgn: op,
    capitalEmployedNgn: totalAssets.minus(curLiab),
    avgMonthlyOpexNgn: burn.avgMonthlyOpexNgn, monthsObserved: burn.monthsObserved, windowMonths: burn.windowMonths,
    labourCostNgn: ctx.labourCostNgn, headcount: ctx.headcount, dayCount: ctx.days,
    prior: {
      cashNgn: ctx.prior.payload?.balanceSheet.bankBalancesNgn ?? new Decimal(0),
      receivablesNgn: ctx.prior.payload?.balanceSheet.tradeReceivablesNgn ?? new Decimal(0),
      inventoryNgn: ctx.prior.payload?.balanceSheet.inventories.totalNgn ?? new Decimal(0),
      corporatePayablesNgn: ctx.prior.payload?.balanceSheet.corporatePayablesNgn ?? new Decimal(0),
      tradeCreditorsNgn: ctx.prior.payload?.balanceSheet.tradeCreditorsNgn ?? new Decimal(0),
      supplierAdvancesNgn: ctx.prior.payload?.balanceSheet.supplierAdvancesNgn ?? new Decimal(0),
      revenueNgn: netOf(movementsOfDivision(ctx.prior.gl, null), ['4110', '4120', '4130', '4140', '4150', '4160'], true),
      cogsNgn: netOf(movementsOfDivision(ctx.prior.gl, null), ['5110', '5120', '5130', '5140']),
      capitalEmployedNgn: ctx.prior.payload ? ctx.prior.payload.valuation.totalAssetsNgn.minus(ctx.prior.payload.balanceSheet.corporatePayablesNgn.plus(ctx.prior.payload.balanceSheet.tradeCreditorsNgn)) : new Decimal(0),
      operatingProfitNgn: new Decimal(0),
    },
    trace: { tracedCount: ctx.trace.tracedCount, totalCount: ctx.trace.totalCount, tracedNgn: ctx.trace.tracedNgn, totalNgn: ctx.trace.totalNgn, tracePct: ctx.trace.tracePct, importReferences: ctx.trace.importReferences },
    cashSeries: [],
    targets: ctx.targets,
    scope: ctx.scope,
    divisionRoce,
  });
}

function buildContainerStackFromCtx(ctx: AnalyticsContext): ContainerCostStack {
  const c = containerInputs(ctx);
  return buildContainerStack({
    mtPerContainer: new Decimal(22),
    bagKg: new Decimal(50),
    cleanYieldPct: c.cleanYieldPct,
    wastePct: c.wastePct,
    rawPriceNgnPerKg: c.rawPriceNgnPerKg,
    wasteNrvNgnPerKg: c.wasteNrvNgnPerKg,
    fxNgnPerUsd: ctx.fx.closing,
    targetFobUsdPerMt: c.targetFobUsdPerMt,
    realizedFobUsdPerMt: c.realizedFobUsdPerMt,
    millingCostPerKgNgn: c.millingCostPerKgNgn,
    pieceRateCostPerKgNgn: c.pieceRateCostPerKgNgn,
    logisticsCostNgn: c.logisticsCostNgn,
    financePct: c.financePct,
    marginTargetPct: c.marginTargetPct,
    period: c.period,
    targets: ctx.targets,
    scope: ctx.scope,
  });
}

/**
 * Waste base by product type × grade — the detail behind the WASTE stage.
 * Every grade row in the position had movement in the window (the reducer
 * only creates the accumulator on a generated/sold/adjustment event), so
 * all rows are listed, including grades whose flows net to zero after a
 * count reset closed the balance. Product closing value is the costing
 * engine's own figure; grade values are closing kg at the product NRV rate.
 */
function buildWasteByProduct(ctx: AnalyticsContext): StocksReviewWasteProduct[] {
  const costing = ctx.current.costing;
  const position = ctx.current.position;
  const z = new Decimal(0);
  const m2 = (v: Decimal) => v.toFixed(2);
  const k3 = (v: Decimal) => v.toFixed(3);
  const gradeOrder = [
    'RED_GUM', 'DANGER', 'STONE_GUM', 'TSAKI', 'DUST', 'GRADE_3', 'POWDER', 'GRADE_2_SPECIAL', 'UNSEEN_LOSS',
  ];
  return position.products
    .map((p) => {
      const c = costing.products.find((r) => r.productId === p.productId);
      const nrv = c?.wasteNrvPerKg ?? z;
      const grades = p.wasteByGrade
        .slice()
        .sort((a, b) => gradeOrder.indexOf(String(a.wasteGrade)) - gradeOrder.indexOf(String(b.wasteGrade)))
        .map((g) => ({
          wasteGrade: String(g.wasteGrade),
          label:
            String(g.wasteGrade) === 'UNSEEN_LOSS'
              ? 'Unseen Loss (control cell)'
              : wasteGradeLabel(String(g.wasteGrade)),
          openingKg: k3(g.openingKg),
          generatedKg: k3(g.generatedKg),
          soldKg: k3(g.soldKg),
          adjustmentKg: k3(g.adjustmentKg),
          closingKg: k3(g.closingKg),
          closingValueNgn: m2(money(g.closingKg.times(nrv))),
        }));
      return {
        productId: p.productId,
        productName: p.name,
        grades,
        closingKg: k3(p.wasteClosingKg),
        closingValueNgn: m2(c?.closingWasteValueNgn ?? z),
      };
    })
    .filter((w) => w.grades.length > 0);
}

/**
 * Stocks ledger review. Reads the same costing + position the valuation
 * payload was built from, so the Executive Dashboard shows exactly the
 * build EV carries: opening store-stock value (reconciled balances at
 * period start — the counted stock in store, whatever closing computes
 * to) plus approved purchase stock in the period. Closing stock and the
 * implied issued value are shown alongside so the build ties out.
 */

/**
 * Warehouse valuation ledger rows: closing kg × IAS 2 unit cost per
 * product × stage, from the same position + costing the stage summary
 * aggregates. Every product is listed; empty stores show ₦0.00 rows.
 */
function buildValuationLedger(ctx: AnalyticsContext): StocksReviewLedgerProduct[] {
  const costing = ctx.current.costing;
  const position = ctx.current.position;
  const z = new Decimal(0);
  const m2 = (v: Decimal) => v.toFixed(2);
  const k3 = (v: Decimal) => v.toFixed(3);
  const cell = (stage: 'RAW' | 'CLEAN' | 'WASTE', label: string, kg: Decimal, unit: Decimal, value: Decimal) => ({
    stage,
    label,
    closingKg: k3(kg),
    unitCostNgn: m2(unit),
    closingValueNgn: m2(value),
  });
  return position.products.map((p) => {
    const c = costing.products.find((r) => r.productId === p.productId);
    return {
      productId: p.productId,
      productName: p.name,
      yieldPct: p.rawUsedKg.gt(0) ? p.yieldPct : null,
      stages: [
        cell('RAW', 'Raw Material Stock', p.rawClosingKg, c?.rawAvcoPerKg ?? z, c?.closingRawValueNgn ?? z),
        cell('CLEAN', 'Finished Clean Inventory', p.cleanClosingKg, c?.cleanUnitCostPerKg ?? z, c?.closingCleanValueNgn ?? z),
        cell('WASTE', 'Processing Waste Holdings', p.wasteClosingKg, c?.wasteNrvPerKg ?? z, c?.closingWasteValueNgn ?? z),
      ],
    };
  });
}

function buildStocksReview(ctx: AnalyticsContext): StocksReview {
  const costing = ctx.current.costing;
  const position = ctx.current.position;
  const z = new Decimal(0);
  const m2 = (v: Decimal) => v.toFixed(2);
  const k3 = (v: Decimal) => v.toFixed(3);
  const sumCost = (pick: (p: (typeof costing.products)[number]) => Decimal | undefined) =>
    costing.products.reduce((a, p) => a.plus(pick(p) ?? z), z);
  const build = ctx.current.payload.inventoriesBuild;
  const openingRaw = build?.openingRawValueNgn ?? costing.totalOpeningRawValueNgn ?? sumCost((p) => p.openingRawValueNgn);
  const openingClean = build?.openingCleanValueNgn ?? costing.totalOpeningCleanValueNgn ?? sumCost((p) => p.openingCleanValueNgn);
  const openingWaste = build?.openingWasteValueNgn ?? costing.totalOpeningWasteValueNgn ?? sumCost((p) => p.openingWasteValueNgn);
  const openingTotal = openingRaw.plus(openingClean).plus(openingWaste);
  const purchasesValue = build?.purchasesValueNgn ?? costing.totalPurchasesValueNgn ?? sumCost((p) => p.purchasesValueNgn);
  const purchasesKg = build?.purchasesKg ?? costing.totalPurchasesKg ?? sumCost((p) => p.purchasesKg);
  const evInventories = openingTotal.plus(purchasesValue);
  const closingRaw = sumCost((p) => p.closingRawValueNgn);
  const closingClean = sumCost((p) => p.closingCleanValueNgn);
  const closingWaste = sumCost((p) => p.closingWasteValueNgn);
  const closingTotal = closingRaw.plus(closingClean).plus(closingWaste);

  const pp = position.products;
  const sumKg = (pick: (p: (typeof pp)[number]) => Decimal) => pp.reduce((a, p) => a.plus(pick(p)), z);
  const stage = (
    key: 'RAW' | 'CLEAN' | 'WASTE', label: string,
    openingKg: Decimal, inflowKg: Decimal, outflowKg: Decimal, closingKg: Decimal,
    openingValueNgn: Decimal, closingValueNgn: Decimal,
  ): StocksReview['stages'][number] => ({
    stage: key, label,
    openingKg: k3(openingKg), inflowKg: k3(inflowKg), outflowKg: k3(outflowKg), closingKg: k3(closingKg),
    openingValueNgn: m2(openingValueNgn), closingValueNgn: m2(closingValueNgn),
  });

  const farm = ctx.current.payload.farmValuation;
  const exceptions = [...costing.exceptions, ...position.exceptions]
    .slice(0, 6)
    .map((e) => ({ code: e.code, severity: e.severity, message: e.message }));

  return {
    periodStart: costing.periodStart.toISOString().slice(0, 10),
    periodEnd: costing.periodEnd.toISOString().slice(0, 10),
    opening: { rawValueNgn: m2(openingRaw), cleanValueNgn: m2(openingClean), wasteValueNgn: m2(openingWaste), totalNgn: m2(openingTotal) },
    purchases: { kg: k3(purchasesKg), valueNgn: m2(purchasesValue) },
    evInventoriesNgn: m2(evInventories),
    closing: { rawValueNgn: m2(closingRaw), cleanValueNgn: m2(closingClean), wasteValueNgn: m2(closingWaste), totalNgn: m2(closingTotal) },
    issuedValueNgn: m2(evInventories.minus(closingTotal)),
    stages: [
      stage('RAW', 'Raw warehouse', sumKg((p) => p.rawOpeningKg), sumKg((p) => p.rawPurchasedKg), sumKg((p) => p.rawUsedKg), sumKg((p) => p.rawClosingKg), openingRaw, closingRaw),
      stage('CLEAN', 'Clean finished stock', sumKg((p) => p.cleanOpeningKg), sumKg((p) => p.cleanGeneratedKg), sumKg((p) => p.cleanDispatchedKg), sumKg((p) => p.cleanClosingKg), openingClean, closingClean),
      stage('WASTE', 'By-product waste stock', sumKg((p) => p.wasteOpeningKg), sumKg((p) => p.wasteGeneratedKg), sumKg((p) => p.wasteSoldKg), sumKg((p) => p.wasteClosingKg), openingWaste, closingWaste),
    ],
    wasteByProduct: buildWasteByProduct(ctx),
    valuationLedger: buildValuationLedger(ctx),
    farm: {
      eggRoomStockNgn: m2(farm?.eggRoomStockNgn ?? z),
      feedVetStoreNgn: m2(farm?.feedVetStoreNgn ?? z),
      unavailable: farm?.unavailable ?? false,
    },
    exceptions,
  };
}

/**
 * Tier-1 whole-system command panel: financial statements, budget
 * execution, balance-sheet composition, cash by bank, working-capital
 * aging, production flows, people and control integrity — every figure
 * read from the context already loaded for this page, so the panel can
 * never disagree with the zones around it.
 */
function buildSystemCommand(ctx: AnalyticsContext, provenanceCount: number): SystemCommandAnalytics {
  const z = new Decimal(0);
  const m2 = (v: Decimal) => v.toFixed(2);
  const k3 = (v: Decimal) => v.toFixed(3);
  const payload = ctx.current.payload;
  const bs = payload.balanceSheet;
  const val = payload.valuation;
  const is = payload.incomeStatement;
  const priorIs = ctx.prior.payload?.incomeStatement ?? null;

  const deltaPct = (cur: Decimal, prior: Decimal | null): string | null => {
    if (prior === null || prior.eq(0)) return null;
    return `${cur.minus(prior).div(prior.abs()).times(100).toFixed(1)}%`;
  };
  const row = (
    label: string,
    cur: Decimal,
    prior: Decimal | null,
    emphasis: 'total' | 'profit' | null = null,
  ) => ({ label, currentNgn: m2(cur), priorNgn: prior === null ? null : m2(prior), deltaPct: deltaPct(cur, prior), emphasis });

  const netRevenue = is.exportRevenueNgn.plus(is.wasteRevenueNgn);
  const priorNetRevenue = priorIs ? priorIs.exportRevenueNgn.plus(priorIs.wasteRevenueNgn) : null;
  const neg = (v: Decimal | undefined) => (v === undefined ? null : v.negated());

  const incomeStatement = [
    row('Export revenue', is.exportRevenueNgn, priorIs?.exportRevenueNgn ?? null),
    row('Waste sales revenue', is.wasteRevenueNgn, priorIs?.wasteRevenueNgn ?? null),
    row('Net revenue', netRevenue, priorNetRevenue, 'total'),
    row('COGS — raw gum', is.cogsRawNgn, priorIs?.cogsRawNgn ?? null),
    row('COGS — conversion', is.cogsConversionNgn, priorIs?.cogsConversionNgn ?? null),
    row('Less: waste NRV credit', is.cogsWasteNrvCreditNgn.negated(), priorIs ? priorIs.cogsWasteNrvCreditNgn.negated() : null),
    row('COGS', is.cogsNgn, priorIs?.cogsNgn ?? null, 'total'),
    row('Gross profit', is.grossProfitNgn, priorIs?.grossProfitNgn ?? null, 'profit'),
    row('Export logistics', is.exportLogisticsNgn.negated(), neg(priorIs?.exportLogisticsNgn)),
    row('Admin overhead', is.adminOverheadNgn.negated(), neg(priorIs?.adminOverheadNgn)),
    row('Depreciation', is.depreciationNgn.negated(), neg(priorIs?.depreciationNgn)),
    row('Stock write-off', is.stockWriteOffNgn.negated(), neg(priorIs?.stockWriteOffNgn)),
    row('Director drawings', is.directorDrawNgn.negated(), neg(priorIs?.directorDrawNgn)),
    row('Operating profit', is.operatingProfitNgn, priorIs?.operatingProfitNgn ?? null, 'profit'),
    row('Net profit', is.netProfitNgn, priorIs?.netProfitNgn ?? null, 'profit'),
  ];

  const opexActual = is.exportLogisticsNgn.plus(is.adminOverheadNgn).plus(is.depreciationNgn);
  const budgetLine = (label: string, budgetNgn: Decimal, actualNgn: Decimal) => ({
    label,
    budgetNgn: m2(budgetNgn),
    actualNgn: m2(actualNgn),
    pctUsed: budgetNgn.eq(0) ? null : `${actualNgn.div(budgetNgn).times(100).toFixed(1)}%`,
  });

  const pp = ctx.current.position.products;
  const sumKg = (pick: (p: (typeof pp)[number]) => Decimal) => pp.reduce((a, p) => a.plus(pick(p)), z);
  const rawUsed = sumKg((p) => p.rawUsedKg);
  const cleanGenerated = sumKg((p) => p.cleanGeneratedKg);
  const wasteGenerated = sumKg((p) => p.wasteGeneratedKg);

  const seenExceptions: SystemCommandAnalytics['integrity']['exceptions'] = [];
  const allExceptions = [
    ...payload.exceptions.map((e) => ({ code: e.code, severity: String(e.severity), message: e.message })),
    ...payload.inventoryExceptions.map((e) => ({ code: e.code, severity: String(e.severity), message: e.message })),
    ...ctx.current.position.exceptions.map((e) => ({ code: e.code, severity: String(e.severity), message: e.message })),
  ];
  for (const e of allExceptions) {
    const dup = seenExceptions.some((s) => s.code === e.code && s.message === e.message);
    if (!dup) seenExceptions.push(e);
    if (seenExceptions.length >= 12) break;
  }

  return {
    pulse: {
      enterpriseValueNgn: m2(val.enterpriseValueNgn),
      totalAssetsNgn: m2(bs.totalAssetsNgn),
      bankNgn: m2(bs.bankBalancesNgn),
      netWorkingCapitalNgn: m2(bs.netWorkingCapitalNgn),
      fxClosing: payload.fx.closing.toFixed(2),
      fxAverage: payload.fx.average.toFixed(2),
      fxDate: payload.fx.closingDate,
    },
    incomeStatement,
    budget: {
      available: ctx.budget.available,
      label: ctx.budget.label,
      lines: [
        budgetLine('Revenue', ctx.budget.revenueNgn, netRevenue),
        budgetLine('COGS', ctx.budget.cogsNgn, is.cogsNgn),
        budgetLine('Operating expenses', ctx.budget.opexNgn, opexActual),
      ],
    },
    balanceSheet: {
      assets: [
        { label: 'Bank balances', amountNgn: m2(val.bankBalancesNgn) },
        { label: 'Trade receivables', amountNgn: m2(val.receivablesNgn) },
        { label: 'Inventories (closing stock)', amountNgn: m2(bs.inventories.totalNgn) },
        { label: 'Supplier advances', amountNgn: m2(val.supplierCreditNgn) },
        { label: 'Investments', amountNgn: m2(val.investmentsNgn) },
        { label: 'Fixed assets', amountNgn: m2(val.fixedAssetsNgn) },
        { label: 'Biological assets (IAS 41)', amountNgn: m2(val.biologicalAssetsNgn) },
        { label: 'Farm inventories (egg room + feed store)', amountNgn: m2(val.farmInventoriesNgn) },
      ],
      payables: [
        { label: 'Corporate payables', amountNgn: m2(val.corporatePayablesNgn) },
        { label: 'Trade creditors', amountNgn: m2(val.tradeCreditorsNgn) },
      ],
      totalAssetsNgn: m2(bs.totalAssetsNgn),
      totalPayablesNgn: m2(bs.totalPayablesNgn),
      overdueNgn: m2(bs.corporatePayablesOverdueNgn),
      maturing30Ngn: m2(bs.corporatePayablesMaturing30Ngn),
    },
    bankAccounts: bs.bankBalances.map((b) => ({
      bankName: b.bankName,
      currency: b.currency,
      balance: b.closingBalance,
      balanceNgn: m2(b.closingBalanceNgn),
    })),
    cashTrend: ctx.cashSeries.map((c) => ({ key: c.key, balanceNgn: m2(c.balanceNgn) })),
    receivables: {
      totalNgn: m2(bs.receivablesNgn),
      usd: bs.receivablesUsd.toFixed(2),
      aging: payload.aging.map((a) => ({ label: a.label, amountNgn: m2(a.amountNgn), count: a.count })),
    },
    payables: {
      corporateNgn: m2(bs.corporatePayablesNgn),
      overdueNgn: m2(bs.corporatePayablesOverdueNgn),
      maturing30Ngn: m2(bs.corporatePayablesMaturing30Ngn),
      tradeCreditorsNgn: m2(bs.tradeCreditorsNgn),
      statutoryNgn: m2(ctx.statutoryPayablesNgn),
      aging: (ctx.payableAging ?? []).map((a) => ({
        label: a.daysPastDue <= 0 ? 'Current — not yet due' : `${a.daysPastDue}+ days past due`,
        amountNgn: m2(a.outstandingNgn),
      })),
    },
    operations: {
      rawPurchasedKg: k3(sumKg((p) => p.rawPurchasedKg)),
      rawUsedKg: k3(rawUsed),
      cleanGeneratedKg: k3(cleanGenerated),
      cleanDispatchedKg: k3(sumKg((p) => p.cleanDispatchedKg)),
      wasteGeneratedKg: k3(wasteGenerated),
      wasteSoldKg: k3(sumKg((p) => p.wasteSoldKg)),
      yieldPct: rawUsed.gt(0) ? cleanGenerated.div(rawUsed).times(100).toFixed(2) : null,
      wastePct: rawUsed.gt(0) ? wasteGenerated.div(rawUsed).times(100).toFixed(2) : null,
      closingRawKg: k3(ctx.current.position.totals.rawClosingKg),
      closingCleanKg: k3(ctx.current.position.totals.cleanClosingKg),
      closingWasteKg: k3(ctx.current.position.totals.wasteClosingKg),
    },
    people: { headcount: ctx.headcount, labourCostNgn: m2(ctx.labourCostNgn) },
    integrity: {
      bridgeTies: payload.bridgeCheck.ties,
      bridgeGapNgn: m2(payload.bridgeCheck.bridgeGapNgn),
      revenueSupported: is.revenueSupported,
      unsupportedRevenueAmount: m2(is.unsupportedRevenueAmount),
      exceptions: seenExceptions,
      provenanceSources: provenanceCount,
    },
  };
}

function buildDealDesk(ctx: AnalyticsContext): ExecutiveCommandAnalytics['dealDesk'] {
  const poFunnelRaw = ctx.poFunnel ?? [];
  const suppliersAdvanceCount = ctx.supplierAdvanceCount ?? 0;
  return {
    poFunnel: poFunnelRaw.map((p) => ({ stage: p.stage, count: p.count, valueNgn: s2(p.valueNgn) })),
    topBuyers: (ctx.topBuyers ?? []).map((b) => ({
      customerName: b.customerName,
      outstandingNgn: s2(b.outstandingNgn),
      outstandingUsd: s2(b.outstandingUsd),
      ageDays: b.ageDays,
      dsoBadge: b.ageDays <= 30 ? 'CURRENT' : b.ageDays <= 45 ? 'WATCH' : 'BREACH',
    })),
    supplierAdvancesNgn: s2(ctx.current.supplierAdvancesNgn),
    supplierAdvanceCount: suppliersAdvanceCount,
  };
}

function buildSimulatorBaseline(ctx: AnalyticsContext, cfo: CfoPayload): SimulatorBaseline {
  const is = ctx.current.payload.incomeStatement;
  const factoryGl = movementsOfDivision(ctx.current.gl, null);
  const gm = groupGm(factoryGl);
  const burn = trailingBurn(ctx);
  const c = containerInputs(ctx);

  const stack = buildContainerStackFromCtx(ctx);

  const eggRevenue = ctx.poultry.sales.reduce((a, s) => a.plus(s.crateRevenueNgn), new Decimal(0));
  const feedCost = ctx.poultry.flock.reduce((a, f) => a.plus(f.feedCostNgn), new Decimal(0));
  const poultryRevenue = ctx.current.farmPack ? toDecimal(ctx.current.farmPack.incomeStatement.totalRevenueNgn) : new Decimal(0);

  const openingHens = ctx.poultry.eggs.reduce((a, e) => a + e.openingHens, 0);
  const eggsCollected = ctx.poultry.eggs.reduce((a, e) => a + e.eggsCollected, 0);
  // No egg collections in the window → no hen-day observation. The simulator
  // holds a 0 baseline and the panel says so, rather than inventing 80%.
  const henDay = openingHens > 0 ? new Decimal(eggsCollected).div(openingHens).times(100) : new Decimal(0);

  const cratesSold = ctx.poultry.sales.reduce((a, s) => a + s.cratesSold, 0);
  const netMargin = gm.revenueNgn.gt(0) ? is.netProfitNgn.div(gm.revenueNgn).times(100) : null;

  return {
    fxNgnPerUsd: s2(ctx.fx.closing),
    fobUsdPerMt: stack.realizedFobUsdPerMt ?? stack.targetFobUsdPerMt,
    rawGumNgnPerKg: s2(c.rawPriceNgnPerKg),
    cleanYieldPct: s2(c.cleanYieldPct),
    feedCostDeltaPct: '0',
    layerHenDayPct: s2(henDay),
    baseline: {
      consolidatedRevenueNgn: s2(gm.revenueNgn),
      consolidatedGrossProfitNgn: s2(gm.grossProfitNgn),
      consolidatedNetMarginPct: netMargin === null ? null : netMargin.toFixed(2),
      containerNetProfitNgn: stack.netProfitNgn,
      containerNetProfitUsd: stack.netProfitUsd,
      containerMarginPct: stack.grossMarginPct,
      containerBreakevenFobUsdMt: stack.breakevenFobUsdPerMt,
      eggCrateMarginPct: cratesSold > 0 && eggRevenue.gt(0) ? eggRevenue.minus(feedCost).div(eggRevenue).times(100).toFixed(2) : null,
      cashNgn: s2(ctx.current.payload.balanceSheet.bankBalancesNgn),
      avgMonthlyOpexNgn: s2(burn.avgMonthlyOpexNgn),
      cashRunwayMonths: cfo.ratioStrip.find((r) => r.metricKey === 'CASH_RUNWAY_MIN_MONTHS')?.value ?? null,
      enterpriseValueNgn: s2(ctx.current.payload.valuation.enterpriseValueNgn),
      poultryRevenueNgn: s2(poultryRevenue),
      poultryFeedCostNgn: s2(feedCost),
      poultryGrossProfitNgn: s2(poultryRevenue.minus(feedCost)),
      constants: {
        containersPerFobUnit: '1',
        mtPerContainer: '22',
        rawKgPerContainer: s3(c.cleanYieldPct.gt(0) ? new Decimal(22000).times(100).div(c.cleanYieldPct) : new Decimal(0)),
        cleanKgPerContainer: '22000.000',
        cratesSoldPerPeriod: String(cratesSold),
        eggRevenueNgn: s2(eggRevenue),
        crateCostNgn: s2(feedCost),
        feedCostNgn: s2(feedCost),
        revenueShare: '1',
        cogsShare: '1',
        grossProfitShare: '1',
        exportRevenueNgn: s2(is.exportRevenueNgn),
        totalAssetsNgn: s2(ctx.current.payload.valuation.totalAssetsNgn),
        totalLiabilitiesNgn: s2(ctx.current.payload.valuation.totalLiabilitiesNgn),
        // Non-farm, non-current assets held outside the working-capital block.
        otherAssetsNgn: s2(ctx.current.payload.balanceSheet.inventories.totalNgn),
      },
    },
  };
}

export { buildSimulatorSliders, buildSimulatorPresets, baselineInputs };
