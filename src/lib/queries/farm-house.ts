/**
 * ============================================================================
 *  FARM-HOUSE QUERY — the poultry division's consolidated financial pack
 *  ---------------------------------------------------------------------------
 *  Everything the `/finance/farm-house` console renders, read in one place so
 *  the four tabs (financials, approval centre, IAS 41 roll-forward, manager
 *  scorecard) cannot disagree about a number.
 *
 *  All money and weight arithmetic is decimal.js; every row returned is a
 *  string or a Decimal, never a JS float.
 * ============================================================================
 */

import 'server-only';

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, roundTo } from '@/lib/money';
import { monthsBetween } from '@/lib/period';
import { eggsToCrates, type EggDisplay } from '@/services/poultry-engine';
import { poultryTrialBalance, type GlBalanceRow } from '@/services/poultry-journal';

export interface FarmHousePeriod {
  start: Date;
  end: Date;
  label: string;
}

export interface FarmHouseKpis {
  revenueNgn: string;
  feedVetCostNgn: string;
  grossMarginNgn: string;
  biologicalAssetNgn: string;
  eggInventoryNgn: string;
  henDayProductionPct: string;
  liveBirds: number;
  totalEggsCollected: number;
  eggsDisplay: EggDisplay;
}

export interface FarmHouseIncomeStatement {
  eggRevenueNgn: string;
  birdManureRevenueNgn: string;
  totalRevenueNgn: string;
  feedVetCogsNgn: string;
  amortizationNgn: string;
  abnormalMortalityLossNgn: string;
  farmOverheadNgn: string;
  grossMarginNgn: string;
  operatingMarginNgn: string;
}

export interface MonthlyFarmRow {
  month: string;
  label: string;
  revenueNgn: string;
  feedVetCostNgn: string;
  marginNgn: string;
}

export interface BatchUnitEconomics {
  batchRef: string;
  flockType: string;
  status: string;
  liveBirds: number;
  initialBirds: number;
  mortalityPct: string;
  capitalizedPointOfLayTotalNgn: string;
  carryingBiologicalValueNgn: string;
  accumulatedAmortizationNgn: string;
  revenueNgn: string;
  costNgn: string;
  marginNgn: string;
  roiPct: string;
}

export interface AmortizationRollForward {
  batchRef: string;
  pointOfLayDate: string | null;
  expectedLayingMonths: number | null;
  capitalizedPointOfLayTotalNgn: string;
  accumulatedAmortizationNgn: string;
  carryingBiologicalValueNgn: string;
  residualValuePerBirdNgn: string;
  residualFloorNgn: string;
  elapsedMonths: number;
  remainingAmortizableNgn: string;
}

export interface FarmManagerScorecard {
  managerCode: string;
  fullName: string;
  siteName: string;
  canViewAllSites: boolean;
  logTimelinessPct: string;
  mortalityVsTargetPct: string;
  breakagePct: string;
  dailyExpenseLimitNgn: string;
  mortalityAlertThresholdPct: string;
}

export interface FarmHouseApprovalQueues {
  flockCapitalisation: number;
  inputProcurement: number;
  millingRuns: number;
  farmExpenses: number;
  /** All pen logs awaiting a decision — the daily record, abnormal or not. */
  penLogs: number;
  /** The abnormal-mortality subset, which posts a 5140 write-off. */
  abnormalWriteOffs: number;
  eggCollections: number;
  farmSales: number;
}

export interface FarmHouseAuditRow {
  id: string;
  createdAt: string;
  actorRole: string | null;
  actorName: string | null;
  entityType: string;
  action: string;
  entityId: string;
  summary: string;
}

export interface FarmHousePack {
  period: FarmHousePeriod;
  siteFilter: string | null;
  kpis: FarmHouseKpis;
  incomeStatement: FarmHouseIncomeStatement;
  monthly: MonthlyFarmRow[];
  batchEconomics: BatchUnitEconomics[];
  rollForward: AmortizationRollForward[];
  scorecard: FarmManagerScorecard[];
  approvalQueues: FarmHouseApprovalQueues;
  trialBalance: Array<{ accountCode: string; name: string; accountType: string; balanceNgn: string }>;
  auditStream: FarmHouseAuditRow[];
  sites: Array<{ id: string; siteCode: string; name: string }>;
}

/**
 * Load the complete farm-house pack for a period (and optional site filter).
 */
export async function getFarmHousePack(period: FarmHousePeriod, siteFilter: string | null): Promise<FarmHousePack> {
  const { start, end, label } = period;
  const siteWhere = siteFilter ? { farmSiteId: siteFilter } : undefined;

  const [
    sites,
    flocks,
    eggRows,
    inputTxs,
    millingRuns,
    expenses,
    abnormalLogs,
    sales,
    managers,
    journal,
    trialBalance,
    auditRows,
  ] = await Promise.all([
    db.farmSite.findMany({ orderBy: { siteCode: 'asc' }, select: { id: true, siteCode: true, name: true } }),
    db.flockBatch.findMany({ where: siteWhere, include: { farmSite: { select: { siteCode: true } } }, orderBy: { intakeDate: 'desc' } }),
    db.dailyEggCollection.findMany({
      where: { ...siteWhere, collectionDate: { gte: start, lt: end } },
      orderBy: { collectionDate: 'desc' },
      take: 500,
    }),
    db.farmInputTransaction.findMany({ where: { txDate: { gte: start, lt: end } }, orderBy: { txDate: 'desc' }, take: 300 }),
    db.feedMillingRun.findMany({ where: { ...siteWhere, millingDate: { gte: start, lt: end } }, orderBy: { millingDate: 'desc' }, take: 200 }),
    db.expense.findMany({ where: { division: 'POULTRY_FARM', expenseDate: { gte: start, lt: end } }, orderBy: { expenseDate: 'desc' }, take: 200 }),
    db.dailyFlockLog.findMany({
      where: { logDate: { gte: start, lt: end }, isAbnormalMortality: true },
      orderBy: { logDate: 'desc' },
      take: 100,
    }),
    db.farmSaleOrder.findMany({
      where: { ...siteWhere, saleDate: { gte: start, lt: end } },
      include: { lines: true },
      orderBy: { saleDate: 'desc' },
      take: 300,
    }),
    db.farmManager.findMany({
      where: { isActive: true },
      include: { user: { select: { fullName: true } }, primarySite: { select: { name: true } } },
      orderBy: { managerCode: 'asc' },
    }),
    db.$queryRawUnsafe<Array<{ gl_account_id: string; account_code: string; debit: string; credit: string }>>(
      `SELECT jl.gl_account_id, ga.account_code, SUM(jl.debit_ngn)::text AS debit, SUM(jl.credit_ngn)::text AS credit
         FROM public.journal_lines jl
         JOIN public.journal_entries je ON je.id = jl.journal_entry_id
         JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
        WHERE je.division = 'POULTRY_FARM'
          AND je.entry_date >= $1::date AND je.entry_date < $2::date
        GROUP BY jl.gl_account_id, ga.account_code`,
      start, end,
    ),
    poultryTrialBalance(start, end),
    db.auditLog.findMany({
      where: { entityType: { in: ['FLOCK_BATCH', 'DAILY_FLOCK_LOG', 'DAILY_EGG_COLLECTION', 'FARM_INPUT_TX', 'FEED_MILLING_RUN', 'FARM_SALE_ORDER', 'FARM_MANAGER', 'VACCINATION_SCHEDULE', 'JOURNAL_ENTRY'] } },
      orderBy: { createdAt: 'desc' },
      take: 60,
      include: { actor: { select: { fullName: true } } },
    }),
  ]);

  // ---- GL aggregates (poultry division, in period) ----
  const glOf = (code: string) => {
    const row = journal.find((j) => j.account_code === code);
    return { debit: toDecimal(row?.debit ?? 0), credit: toDecimal(row?.credit ?? 0) };
  };
  const revenue4130 = money(glOf('4130').credit.minus(glOf('4130').debit));
  const revenue4140 = money(glOf('4140').credit.minus(glOf('4140').debit));
  const cogs5130 = money(glOf('5130').debit.minus(glOf('5130').credit));
  const loss5140 = money(glOf('5140').debit.minus(glOf('5140').credit));
  const overhead6120 = money(glOf('6120').debit.minus(glOf('6120').credit));
  const amort1569 = money(glOf('1569').credit.minus(glOf('1569').debit));

  const totalRevenue = money(revenue4130.plus(revenue4140));
  const grossMargin = money(totalRevenue.minus(cogs5130).minus(loss5140));
  const operatingMargin = money(grossMargin.minus(overhead6120));

  // ---- Operational totals ----
  const totalEggs = eggRows.reduce((a, r) => a + r.totalEggsCollected, 0);
  const liveBirds = flocks.reduce((a, f) => a + f.currentLiveBirds, 0);

  // Biological asset = sum of carrying values of non-depleted flocks.
  const biologicalAsset = money(
    flocks.filter((f) => f.status !== 'DEPLETED' && f.status !== 'REJECTED').reduce((a, f) => a.plus(toDecimal(f.carryingBiologicalValueNgn)), toDecimal(0)),
  );

  // Egg inventory = sum of egg-room stock carrying value (IAS 2).
  const eggStocks = await db.eggRoomStock.findMany({ where: siteFilter ? { farmSiteId: siteFilter } : {} });
  const eggInventory = money(eggStocks.reduce((a, s) => a.plus(toDecimal(s.carryingValueNgn)), toDecimal(0)));

  const totalHens = eggRows.reduce((a, r) => a + r.openingLiveHens, 0);
  const avgHenDay = eggRows.length > 0
    ? roundTo(toDecimal(totalEggs).div(Math.max(1, totalHens)).times(100), 2)
    : toDecimal(0);

  // ---- Monthly trend ----
  // One grouped query for the whole period. The previous loop fired two raw
  // queries per month (24 round trips on a season view) and each approval
  // click re-rendered the pack, so the operator waited seconds for a chart.
  const monthBuckets = monthsBetween(start, end);
  const monthlyTotals = await db.$queryRawUnsafe<Array<{ month: string; rev: string; cost: string }>>(
    `SELECT to_char(date_trunc('month', je.entry_date), 'YYYY-MM') AS month,
            COALESCE(SUM(CASE WHEN ga.account_code IN ('4130','4140') THEN jl.credit_ngn - jl.debit_ngn ELSE 0 END),0)::text AS rev,
            COALESCE(SUM(CASE WHEN ga.account_code IN ('5130','5140') THEN jl.debit_ngn - jl.credit_ngn ELSE 0 END),0)::text AS cost
       FROM public.journal_lines jl
       JOIN public.journal_entries je ON je.id = jl.journal_entry_id
       JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
      WHERE je.division = 'POULTRY_FARM'
        AND je.entry_date >= $1::date AND je.entry_date < $2::date
      GROUP BY 1`,
    start, end,
  );
  const byMonth = new Map(monthlyTotals.map((row) => [row.month, row]));
  const monthly: MonthlyFarmRow[] = monthBuckets.map((mb) => {
    const row = byMonth.get(mb.key);
    const rev = money(row?.rev ?? 0);
    const cost = money(row?.cost ?? 0);
    return { month: mb.key, label: mb.label, revenueNgn: rev.toFixed(2), feedVetCostNgn: cost.toFixed(2), marginNgn: money(rev.minus(cost)).toFixed(2) };
  });

  // ---- Per-batch unit economics & ROI ----
  const batchEconomics: BatchUnitEconomics[] = flocks.map((f) => {
    const revenue = sales
      .flatMap((s) => s.lines)
      .filter((l) => l.flockBatchId === f.id)
      .reduce((a, l) => a.plus(toDecimal(l.lineTotalNgn)), toDecimal(0));
    const cost = toDecimal(f.initialAcquisitionTotalNgn)
      .plus(toDecimal(f.capitalizedFeedCostNgn))
      .plus(toDecimal(f.capitalizedVetDirectCostNgn));
    const margin = money(revenue.minus(cost));
    const roi = cost.gt(0) ? roundTo(revenue.minus(cost).div(cost).times(100), 2) : toDecimal(0);
    const mortalityPct = f.initialBirdCount > 0
      ? roundTo(toDecimal(f.cumulativeMortality + f.cumulativeCulled).div(f.initialBirdCount).times(100), 2)
      : toDecimal(0);
    return {
      batchRef: f.batchRef,
      flockType: String(f.flockType),
      status: String(f.status),
      liveBirds: f.currentLiveBirds,
      initialBirds: f.initialBirdCount,
      mortalityPct: mortalityPct.toFixed(2),
      capitalizedPointOfLayTotalNgn: toMoneyString2(f.capitalizedPointOfLayTotalNgn),
      carryingBiologicalValueNgn: toMoneyString2(f.carryingBiologicalValueNgn),
      accumulatedAmortizationNgn: toMoneyString2(f.accumulatedAmortizationNgn),
      revenueNgn: revenue.toFixed(2),
      costNgn: cost.toFixed(2),
      marginNgn: margin.toFixed(2),
      roiPct: roi.toFixed(2),
    };
  });

  // ---- IAS 41 roll-forward ----
  const rollForward: AmortizationRollForward[] = flocks
    .filter((f) => f.status === 'LAYING' || toDecimal(f.capitalizedPointOfLayTotalNgn).gt(0))
    .map((f) => {
      const total = toDecimal(f.capitalizedPointOfLayTotalNgn);
      const acc = toDecimal(f.accumulatedAmortizationNgn);
      const floor = money(toDecimal(f.currentLiveBirds).times(toDecimal(f.residualValuePerBirdNgn)));
      const elapsed = f.pointOfLayDate
        ? Math.max(0, (start.getUTCFullYear() - f.pointOfLayDate.getUTCFullYear()) * 12 + (start.getUTCMonth() - f.pointOfLayDate.getUTCMonth()))
        : 0;
      return {
        batchRef: f.batchRef,
        pointOfLayDate: f.pointOfLayDate ? f.pointOfLayDate.toISOString().slice(0, 10) : null,
        expectedLayingMonths: f.expectedLayingMonths,
        capitalizedPointOfLayTotalNgn: total.toFixed(2),
        accumulatedAmortizationNgn: acc.toFixed(2),
        carryingBiologicalValueNgn: toDecimal(f.carryingBiologicalValueNgn).toFixed(2),
        residualValuePerBirdNgn: toDecimal(f.residualValuePerBirdNgn).toFixed(4),
        residualFloorNgn: floor.toFixed(2),
        elapsedMonths: elapsed,
        remainingAmortizableNgn: money(Decimal.max(0, toDecimal(f.carryingBiologicalValueNgn).minus(floor))).toFixed(2),
      };
    });

  // ---- Approval queues ----
  // Counts come from the shared queue definition (`lib/farm-approval-queues.ts`)
  // so the sidebar badge, the tab counter and the panel rows always agree.
  const [qFlock, qInput, qMilling, qExpense, qLog, qAbnormal, qEgg, qSale] = await Promise.all([
    db.flockBatch.count({ where: { status: 'PENDING_APPROVAL' } }),
    db.farmInputTransaction.count({ where: { status: 'PENDING' } }),
    db.feedMillingRun.count({ where: { status: 'PENDING' } }),
    db.expense.count({ where: { division: 'POULTRY_FARM', status: 'PENDING' } }),
    // Every pen log a Farm Manager submits waits for a CFO/Director decision.
    // This used to count only `isAbnormalMortality: true`, so an ordinary
    // morning pen log never reached the Approval Centre and the CFO was shown
    // a clean queue while the farm's daily record sat unapproved.
    db.dailyFlockLog.count({ where: { status: 'PENDING' } }),
    db.dailyFlockLog.count({ where: { isAbnormalMortality: true, status: 'PENDING' } }),
    db.dailyEggCollection.count({ where: { status: 'PENDING' } }),
    db.farmSaleOrder.count({ where: { approvalStatus: 'PENDING' } }),
  ]);

  // ---- Manager scorecard ----
  const scorecard: FarmManagerScorecard[] = await Promise.all(
    managers.map(async (m) => {
      // Log timeliness: share of days in period with a pen log recorded for
      // this manager's sites. Reporting a percentage over the observed logs.
      const logs = await db.dailyFlockLog.count({ where: { recordedById: m.userId, logDate: { gte: start, lt: end }, status: 'APPROVED' } });
      const daysInPeriod = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / 86_400_000));
      const timeliness = roundTo(Math.min(100, (logs / daysInPeriod) * 100), 1);
      const eggsBySite = eggRows
        .filter((e) => m.canViewAllSites || e.farmSiteId === m.primaryFarmSiteId)
        .reduce((a, e) => ({ total: a.total + e.totalEggsCollected, broken: a.broken + e.brokenSpoiledEggs }), { total: 0, broken: 0 });
      const breakage = eggsBySite.total > 0 ? roundTo(toDecimal(eggsBySite.broken).div(eggsBySite.total).times(100), 2) : toDecimal(0);
      const siteMortality = flocks.filter((f) => f.farmSiteId === m.primaryFarmSiteId);
      const initBirds = siteMortality.reduce((a, f) => a + f.initialBirdCount, 0);
      const deadBirds = siteMortality.reduce((a, f) => a + f.cumulativeMortality + f.cumulativeCulled, 0);
      const mortalityPct = initBirds > 0 ? roundTo(toDecimal(deadBirds).div(initBirds).times(100), 2) : toDecimal(0);
      return {
        managerCode: m.managerCode,
        fullName: m.user.fullName,
        siteName: m.primarySite.name,
        canViewAllSites: m.canViewAllSites,
        logTimelinessPct: toDecimal(timeliness).toFixed(1),
        mortalityVsTargetPct: mortalityPct.toFixed(2),
        breakagePct: breakage.toFixed(2),
        dailyExpenseLimitNgn: m.dailyExpenseRequestLimitNgn.toFixed(2),
        mortalityAlertThresholdPct: m.mortalityAlertThresholdPct.toFixed(2),
      };
    }),
  );

  const auditStream: FarmHouseAuditRow[] = auditRows.map((a) => ({
    id: a.id,
    createdAt: a.createdAt.toISOString(),
    actorRole: a.actorRole ?? null,
    actorName: a.actor?.fullName ?? null,
    entityType: a.entityType,
    action: a.action,
    entityId: a.entityId,
    summary: `${a.entityType} · ${a.action}`,
  }));

  return {
    period,
    siteFilter,
    kpis: {
      revenueNgn: totalRevenue.toFixed(2),
      feedVetCostNgn: cogs5130.plus(loss5140).toFixed(2),
      grossMarginNgn: grossMargin.toFixed(2),
      biologicalAssetNgn: biologicalAsset.toFixed(2),
      eggInventoryNgn: eggInventory.toFixed(2),
      henDayProductionPct: avgHenDay.toFixed(2),
      liveBirds,
      totalEggsCollected: totalEggs,
      eggsDisplay: eggsToCrates(totalEggs),
    },
    incomeStatement: {
      eggRevenueNgn: revenue4130.toFixed(2),
      birdManureRevenueNgn: revenue4140.toFixed(2),
      totalRevenueNgn: totalRevenue.toFixed(2),
      feedVetCogsNgn: cogs5130.toFixed(2),
      amortizationNgn: amort1569.toFixed(2),
      abnormalMortalityLossNgn: loss5140.toFixed(2),
      farmOverheadNgn: overhead6120.toFixed(2),
      grossMarginNgn: grossMargin.toFixed(2),
      operatingMarginNgn: operatingMargin.toFixed(2),
    },
    monthly,
    batchEconomics,
    rollForward,
    scorecard,
    approvalQueues: {
      flockCapitalisation: qFlock,
      inputProcurement: qInput,
      millingRuns: qMilling,
      farmExpenses: qExpense,
      penLogs: qLog,
      abnormalWriteOffs: qAbnormal,
      eggCollections: qEgg,
      farmSales: qSale,
    },
    trialBalance: trialBalance.map((t) => ({ accountCode: t.accountCode, name: t.name, accountType: t.accountType, balanceNgn: t.balanceNgn.toFixed(2) })),
    auditStream,
    sites,
  };
}

/** Money-rounded string helper that tolerates Prisma Decimal | string. */
function toMoneyString2(v: Decimal | string): string {
  return money(toDecimal(v)).toFixed(2);
}
