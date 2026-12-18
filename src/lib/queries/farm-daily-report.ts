/**
 * ============================================================================
 *  FARM DAILY REPORT — read the day, freeze it, list the archive
 *  ---------------------------------------------------------------------------
 *  `loadFarmDayInput()` is the one place the daily report reads the ledger. It
 *  returns exactly the rows `buildDailyReportPayload()` needs, already scoped
 *  to a farm site when the caller is a site-scoped Farm Manager.
 *
 *  `getFarmDailyReports()` is the archive list: every generated report for the
 *  visible sites, newest first, with the superseded ones still shown (they
 *  were issued; they are history).
 *
 *  Money is Decimal throughout; every row returned is a string.
 * ============================================================================
 */

import 'server-only';

import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';
import {
  buildDailyReportPayload,
  type DailyIntakeInput,
  type DailyEggInput,
  type DailyLogInput,
  type DailyReportPayload,
  type DailySaleInput,
  type DailyExpenseInput,
} from '@/lib/farm-daily-report';
import type { FarmDailyReportRecord } from '@/lib/farm-daily-report';

/** The UTC day boundaries for a `yyyy-mm-dd` string. */
export function dayWindow(reportDate: string): { start: Date; end: Date } {
  const start = new Date(`${reportDate}T00:00:00.000Z`);
  const end = new Date(start);
  end.setUTCDate(end.getUTCDate() + 1);
  return { start, end };
}

/** Today's date as `yyyy-mm-dd` in UTC. */
export function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface FarmDayInput {
  reportDate: string;
  siteLabel: string;
  siteId: string | null;
  logs: DailyLogInput[];
  eggs: DailyEggInput[];
  intakes: DailyIntakeInput[];
  sales: DailySaleInput[];
  expenses: DailyExpenseInput[];
  /**
   * POULTRY_FARM expenses for the day that carry no farm site. A single-site
   * report cannot attribute them, so it excludes them and names the figure
   * instead of silently folding every site's spend into one site's cash line.
   */
  unattributedExpensesNgn?: string;
  unattributedExpenseCount?: number;
  inputReceiptsNgn: string;
  inputReceipts: number;
  eggRoomValueNgn: string;
  feedVetStoreNgn: string;
  biologicalAssetsNgn: string;
  pendingSalesNgn: string;
  pendingSalesCount: number;
  abnormalThresholdPct: string;
}

/**
 * Read everything one farm day needs. `siteId` null = all sites (the board's
 * view); otherwise the rows are confined to that site.
 */
export async function loadFarmDayInput(reportDate: string, siteId: string | null): Promise<FarmDayInput> {
  const { start, end } = dayWindow(reportDate);
  const siteWhere = siteId ? { farmSiteId: siteId } : undefined;

  const [logs, eggs, intakes, sales, pendingSales, expenses, inputTxs, eggStocks, storeItems, flocks, site, unattributedExpenses] = await Promise.all([
    db.dailyFlockLog.findMany({
      where: { logDate: { gte: start, lt: end }, ...(siteId ? { poultryHouse: { farmSiteId: siteId } } : {}) },
      include: { flockBatch: { select: { batchRef: true, flockType: true, status: true } }, poultryHouse: { select: { name: true } } },
      orderBy: { logRef: 'asc' },
    }),
    db.dailyEggCollection.findMany({
      where: { collectionDate: { gte: start, lt: end }, ...siteWhere },
      include: { flockBatch: { select: { batchRef: true } } },
      orderBy: { collectionRef: 'asc' },
    }),
    db.flockBatch.findMany({
      where: { intakeDate: { gte: start, lt: end }, ...siteWhere },
      include: { poultryHouse: { select: { name: true } } },
      orderBy: { batchRef: 'asc' },
    }),
    db.farmSaleOrder.findMany({
      where: { saleDate: { gte: start, lt: end }, ...siteWhere },
      orderBy: { saleRef: 'asc' },
    }),
    db.farmSaleOrder.findMany({
      where: { saleDate: { gte: start, lt: end }, approvalStatus: 'PENDING', ...siteWhere },
      select: { totalAmountNgn: true },
    }),
    // Farm expenses attributed to this site. A site report must not count
    // another site's costs; rows with no site (raised before the column
    // existed, or by someone with no farm-manager record) are counted
    // separately and named in the alerts rather than folded into this site's
    // cash figure.
    db.expense.findMany({
      where: { division: 'POULTRY_FARM', expenseDate: { gte: start, lt: end }, ...(siteId ? { farmSiteId: siteId } : {}) },
      orderBy: { id: 'asc' },
    }),


    db.farmInputTransaction.findMany({
      where: { txDate: { gte: start, lt: end }, status: 'APPROVED', ...(siteId ? { item: { farmSiteId: siteId } } : {}) },
      select: { totalCostNgn: true },
    }),
    db.eggRoomStock.findMany({ where: siteId ? { farmSiteId: siteId } : {} }),
    db.farmInputItem.findMany({ where: siteId ? { farmSiteId: siteId } : {}, select: { carryingValueNgn: true } }),
    db.flockBatch.findMany({ where: siteWhere ?? {} }),
    siteId ? db.farmSite.findUnique({ where: { id: siteId }, select: { siteCode: true, name: true } }) : Promise.resolve(null),
    siteId
      ? db.expense.findMany({
          where: { division: 'POULTRY_FARM', expenseDate: { gte: start, lt: end }, farmSiteId: null },
          select: { amountNgn: true },
        })
      : Promise.resolve([] as Array<{ amountNgn: unknown }>),
  ]);

  const siteLabel = site
    ? `${site.siteCode} — ${site.name}`
    : 'All farm sites (consolidated)';

  const sum = (values: Array<Decimal | string | number>) =>
    values.reduce<Decimal>((a, v) => a.plus(toDecimal(v as Decimal)), new Decimal(0));

  return {
    reportDate,
    siteLabel,
    siteId,
    logs: logs.map((l) => ({
      batchRef: l.flockBatch.batchRef,
      flockType: String(l.flockBatch.flockType),
      status: String(l.flockBatch.status),
      house: l.poultryHouse.name,
      logDate: l.logDate.toISOString().slice(0, 10),
      ageInWeeks: l.ageInWeeks,
      openingBirds: l.openingBirds,
      mortalityCount: l.mortalityCount,
      culledCount: l.culledCount,
      closingBirds: l.closingBirds,
      isAbnormalMortality: l.isAbnormalMortality,
      feedConsumedKg: l.feedConsumedKg.toString(),
      medicationCostNgn: l.medicationCostNgn.toString(),
      notes: l.notes,
    })),
    eggs: eggs.map((e) => ({
      collectionRef: e.collectionRef,
      batchRef: e.flockBatch.batchRef,
      totalEggsCollected: e.totalEggsCollected,
      goodSalableEggs: e.goodSalableEggs,
      crackedEggs: e.crackedEggs,
      brokenSpoiledEggs: e.brokenSpoiledEggs,
      henDayProductionPct: e.henDayProductionPct.toString(),
      openingLiveHens: e.openingLiveHens,
    })),
    intakes: intakes.map((f) => ({
      batchRef: f.batchRef,
      flockType: String(f.flockType),
      status: String(f.status),
      house: f.poultryHouse.name,
      intakeDate: f.intakeDate.toISOString().slice(0, 10),
      initialBirdCount: f.initialBirdCount,
      currentLiveBirds: f.currentLiveBirds,
      carryingBiologicalValueNgn: f.carryingBiologicalValueNgn.toString(),
    })),
    sales: sales.map((s) => ({
      saleRef: s.saleRef,
      buyer: s.buyerName,
      totalAmountNgn: s.totalAmountNgn.toString(),
      approvalStatus: String(s.approvalStatus),
    })),
    expenses: expenses.map((x) => ({ totalAmountNgn: x.amountNgn.toString() })),
    unattributedExpensesNgn: sum(unattributedExpenses.map((x) => x.amountNgn as Decimal)).toFixed(2),
    unattributedExpenseCount: unattributedExpenses.length,
    inputReceiptsNgn: sum(inputTxs.map((t) => t.totalCostNgn)).toFixed(2),
    inputReceipts: inputTxs.length,
    eggRoomValueNgn: sum(eggStocks.map((s) => s.carryingValueNgn)).toFixed(2),
    feedVetStoreNgn: sum(storeItems.map((s) => s.carryingValueNgn)).toFixed(2),
    biologicalAssetsNgn: sum(
      flocks.filter((f) => f.status !== 'DEPLETED' && f.status !== 'REJECTED').map((f) => f.carryingBiologicalValueNgn),
    ).toFixed(2),
    pendingSalesNgn: sum(pendingSales.map((s) => s.totalAmountNgn)).toFixed(2),
    pendingSalesCount: pendingSales.length,
    abnormalThresholdPct: '0.50',
  };
}

/** Build the payload for a day without persisting it (the preview path). */
export async function previewFarmDayReport(reportDate: string, siteId: string | null): Promise<{ payload: DailyReportPayload; siteLabel: string }> {
  const input = await loadFarmDayInput(reportDate, siteId);
  return { payload: buildDailyReportPayload(input), siteLabel: input.siteLabel };
}

/**
 * Every generated report, newest first. Superseded versions remain visible.
 *
 * `siteIds` SCOPE: pass the caller's permitted site ids to restrict the archive
 * to reports for those sites (a report with `farmSiteId = null` is the
 * consolidated view and is only shown to an all-sites reader). Omitting it
 * returns everything — used by the all-sites CFO/Director views and the tests.
 */
export async function getFarmDailyReports(limit = 60, siteIds?: string[] | null): Promise<FarmDailyReportRecord[]> {
  const where = siteIds && siteIds.length > 0
    ? { OR: [{ farmSiteId: { in: siteIds } }, { farmSiteId: null }] }
    : siteIds && siteIds.length === 0
      ? { id: { in: [] as string[] } }
      : {};
  const rows = await db.farmDailyReport.findMany({
    where,
    orderBy: [{ reportDate: 'desc' }, { version: 'desc' }],
    take: limit,
    include: { generatedBy: { select: { fullName: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    reportRef: r.reportRef,
    reportDate: r.reportDate.toISOString().slice(0, 10),
    version: r.version,
    status: String(r.status),
    siteLabel: r.siteLabel,
    totalIntakeHeads: r.totalIntakeHeads,
    closingBirds: r.closingBirds,
    totalMortality: r.totalMortality,
    totalCulled: r.totalCulled,
    eggsCollected: r.eggsCollected,
    goodSalableEggs: r.goodSalableEggs,
    henDayPct: r.henDayPct.toString(),
    gateSalesNgn: r.gateSalesNgn.toString(),
    farmExpensesNgn: r.farmExpensesNgn.toString(),
    biologicalValueNgn: r.biologicalValueNgn.toString(),
    eggRoomValueNgn: r.eggRoomValueNgn.toString(),
    alertCount: r.alertCount,
    preparedByName: r.preparedByName ?? r.generatedBy.fullName,
    generatedAt: r.createdAt.toISOString(),
    payload: r.payload as unknown as DailyReportPayload,
  }));
}

/**
 * One report by id (the archive detail / PDF path).
 * `siteIds` restricts the read to the caller's permitted sites, so a scoped
 * manager cannot open another site's frozen report by guessing its id.
 */
export async function getFarmDailyReport(id: string, siteIds?: string[] | null): Promise<FarmDailyReportRecord | null> {
  const r = await db.farmDailyReport.findUnique({
    where: { id },
    include: { generatedBy: { select: { fullName: true } } },
  });
  if (!r) return null;
  if (siteIds && r.farmSiteId && !siteIds.includes(r.farmSiteId)) return null;
  if (siteIds && !r.farmSiteId) return null;
  return {
    id: r.id,
    reportRef: r.reportRef,
    reportDate: r.reportDate.toISOString().slice(0, 10),
    version: r.version,
    status: String(r.status),
    siteLabel: r.siteLabel,
    totalIntakeHeads: r.totalIntakeHeads,
    closingBirds: r.closingBirds,
    totalMortality: r.totalMortality,
    totalCulled: r.totalCulled,
    eggsCollected: r.eggsCollected,
    goodSalableEggs: r.goodSalableEggs,
    henDayPct: r.henDayPct.toString(),
    gateSalesNgn: r.gateSalesNgn.toString(),
    farmExpensesNgn: r.farmExpensesNgn.toString(),
    biologicalValueNgn: r.biologicalValueNgn.toString(),
    eggRoomValueNgn: r.eggRoomValueNgn.toString(),
    alertCount: r.alertCount,
    preparedByName: r.preparedByName ?? r.generatedBy.fullName,
    generatedAt: r.createdAt.toISOString(),
    payload: r.payload as unknown as DailyReportPayload,
  };
}

/** The report for a given reference (`FDR-…`), used by the PDF route. */
export async function getFarmDailyReportByRef(ref: string): Promise<FarmDailyReportRecord | null> {
  const r = await db.farmDailyReport.findUnique({
    where: { reportRef: ref },
    include: { generatedBy: { select: { fullName: true } } },
  });
  if (!r) return null;
  return {
    id: r.id, reportRef: r.reportRef, reportDate: r.reportDate.toISOString().slice(0, 10),
    version: r.version, status: String(r.status), siteLabel: r.siteLabel,
    totalIntakeHeads: r.totalIntakeHeads, closingBirds: r.closingBirds,
    totalMortality: r.totalMortality, totalCulled: r.totalCulled,
    eggsCollected: r.eggsCollected, goodSalableEggs: r.goodSalableEggs,
    henDayPct: r.henDayPct.toString(), gateSalesNgn: r.gateSalesNgn.toString(),
    farmExpensesNgn: r.farmExpensesNgn.toString(), biologicalValueNgn: r.biologicalValueNgn.toString(),
    eggRoomValueNgn: r.eggRoomValueNgn.toString(), alertCount: r.alertCount,
    preparedByName: r.preparedByName ?? r.generatedBy.fullName,
    generatedAt: r.createdAt.toISOString(),
    payload: r.payload as unknown as DailyReportPayload,
  };
}
