/**
 * ============================================================================
 *  MANAGEMENT PACK — multi-column monthly comparative data (Phase 3)
 *  ---------------------------------------------------------------------------
 *  DIRECTOR / CFO only. A4 landscape printable pack:
 *
 *    §1  IAS 2 Income Statement by calendar month across the period, with
 *        a % of Revenue column per line — revenue, cost of sales, gross
 *        profit, export logistics, admin overhead, operating profit,
 *        director draw, net profit.
 *    §2  Unit economics: per-product raw AVCO, clean unit cost, waste NRV,
 *        kg dispatched, COGS, revenue allocation and realised margin per kg.
 *    §3  OpEx by CostBucket and by expense category, monthly.
 *
 *  All aggregation happens in grouped SQL (one query per concern) and inside
 *  `Decimal`; the months come from `monthsBetween(start, end)`.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import { monthsBetween, type PeriodBounds } from '@/lib/period';
import { getValuationPayload } from '@/services/valuation-engine';
import { getPeriodCosting, type PeriodCosting } from '@/services/costing-engine';
import { getInventoryPosition, type InventoryPosition } from '@/services/inventory-engine';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s2 = (v: Decimal | string | number) => money(v).toFixed(2);

/** `part / whole × 100`, 1dp, `"—"` when whole is zero. */
function pctOf(part: Decimal, whole: Decimal): string {
  if (whole.lte(0)) return '—';
  return `${part.div(whole).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)}%`;
}

export interface MonthlyColumn {
  month: string;
  label: string;
}

export interface MonthlyIasRow {
  key: 'revenue' | 'cogs' | 'grossProfit' | 'exportLogistics' | 'adminOverhead' | 'depreciation' | 'operatingProfit' | 'stockWriteOff' | 'directorDraw' | 'netProfit';
  label: string;
  kind: 'PLUS' | 'MINUS' | 'SUBTOTAL' | 'RESULT';
  /** One value per monthly column, in column order. */
  values: Array<{ amountNgn: string; pctOfRevenue: string }>;
  totalNgn: string;
  totalPctOfRevenue: string;
}

export interface UnitEconomicsRow {
  productId: string;
  legacyCode: string;
  productName: string;
  rawAvcoPerKg: string;
  cleanUnitCostPerKg: string;
  wasteNrvPerKg: string;
  cleanGeneratedKg: string;
  dispatchedKg: string;
  cogsNgn: string;
  closingCleanValueNgn: string;
}

export interface OpexBucketRow {
  bucket: string;
  label: string;
  months: Array<{ month: string; amountNgn: string }>;
  totalNgn: string;
  shareOfOpex: string;
}

export interface OpexCategoryRow {
  categoryId: string;
  name: string;
  bucketLabel: string;
  totalNgn: string;
  shareOfOpex: string;
}

export interface ManagementReportData {
  period: { label: string; start: string; end: string; reportingDate: string };
  fx: { closing: string; average: string; closingDate: string };
  months: MonthlyColumn[];
  isRows: MonthlyIasRow[];
  totals: {
    revenueNgn: string;
    cogsNgn: string;
    grossProfitNgn: string;
    grossMarginPct: string;
    operatingProfitNgn: string;
    netProfitNgn: string;
    netMarginPct: string;
  };
  unitEconomics: UnitEconomicsRow[];
  unitTotals: {
    dispatchedKg: string;
    cogsNgn: string;
    cogsPerKg: string;
  };
  opexBuckets: OpexBucketRow[];
  opexCategories: OpexCategoryRow[];
  opexTotalNgn: string;
  inventory: {
    closingRawKg: string;
    closingCleanKg: string;
    closingWasteKg: string;
    closingInventoryNgn: string;
  };
  exceptions: Array<{ code: string; severity: string; message: string }>;
}

interface MonthRevenueRow {
  month: string;
  ngn: string;
  usd: string;
  waste: string;
}
interface MonthExpenseRow {
  month: string;
  bucket: string;
  total: string;
}
interface MonthDispatchRow {
  month: string;
  kg: string;
}
interface BucketCategoryRow {
  category_id: string;
  name: string;
  bucket: string;
  total: string;
}

const BUCKET_LABELS: Record<string, string> = {
  DIRECT_FACTORY: 'Direct Factory (capitalised into inventory)',
  EXPORT_LOGISTICS: 'Export & Logistics',
  ADMIN_OVERHEAD: 'Admin Overhead',
  DIRECTOR_DRAW: 'Director Draw',
  OTHER_REVENUE_OFFSET: 'Other Revenue Offset',
  STOCK_WRITE_OFF: 'Stock Write-off (below operating profit)',
  DEPRECIATION: 'Depreciation (non-cash)',
};

/**
 * Full management pack for the resolved period.
 */
export async function getManagementReportData(period: PeriodBounds): Promise<ManagementReportData> {
  const start = utcDay(period.start);
  const end = utcDay(period.end);
  const reportDate = utcDay(period.reportingDate);

  const [valuation, costing, position, revRows, expRows, dispRows, catRows] = await Promise.all([
    getValuationPayload(start, end, reportDate, { season: period.season, label: period.label }),
    getPeriodCosting(start, end),
    getInventoryPosition(start, end),
    db.$queryRawUnsafe<MonthRevenueRow[]>(
      `SELECT to_char(date_trunc('month', po.po_date), 'YYYY-MM') AS month,
              COALESCE(SUM(po.total_amount) FILTER (WHERE po.currency = 'NGN'), 0)::text AS ngn,
              COALESCE(SUM(po.total_amount) FILTER (WHERE po.currency = 'USD'), 0)::text AS usd,
              '0'::text AS waste
       FROM public.purchase_orders po
       WHERE po.status IN ('APPROVED','COMPLETED') AND po.po_date >= $1::date AND po.po_date < $2::date
       GROUP BY 1 ORDER BY 1`,
      start, end,
    ),
    db.$queryRawUnsafe<MonthExpenseRow[]>(
      `SELECT to_char(date_trunc('month', expense_date), 'YYYY-MM') AS month,
              cost_bucket::text AS bucket,
              COALESCE(SUM(amount_ngn), 0)::text AS total
       FROM public.expenses
       WHERE status IN ('APPROVED','PAID') AND expense_date >= $1::date AND expense_date < $2::date
       GROUP BY 1, 2 ORDER BY 1, 2`,
      start, end,
    ),
    db.$queryRawUnsafe<MonthDispatchRow[]>(
      `SELECT to_char(date_trunc('month', dispatch_date), 'YYYY-MM') AS month,
              COALESCE(SUM(qty_kg), 0)::text AS kg
       FROM public.dispatches
       WHERE status <> 'CANCELLED' AND dispatch_date >= $1::date AND dispatch_date < $2::date
       GROUP BY 1 ORDER BY 1`,
      start, end,
    ),
    db.$queryRawUnsafe<BucketCategoryRow[]>(
      `SELECT e.category_id, c.name, e.cost_bucket::text AS bucket,
              COALESCE(SUM(e.amount_ngn), 0)::text AS total
       FROM public.expenses e
       JOIN public.expense_categories c ON c.id = e.category_id
       WHERE e.status IN ('APPROVED','PAID') AND e.expense_date >= $1::date AND e.expense_date < $2::date
       GROUP BY e.category_id, c.name, e.cost_bucket
       ORDER BY total DESC`,
      start, end,
    ),
  ]);

  const wasteRows = await db.$queryRawUnsafe<Array<{ month: string; total: string }>>(
    `SELECT to_char(date_trunc('month', sale_date), 'YYYY-MM') AS month,
            COALESCE(SUM(total_amount_ngn), 0)::text AS total
     FROM public.waste_sales
     WHERE sale_date >= $1::date AND sale_date < $2::date
     GROUP BY 1 ORDER BY 1`,
    start, end,
  );

  const monthDefs = monthsBetween(start, end);
  const months: MonthlyColumn[] = monthDefs.map((m) => ({ month: m.key, label: m.label }));
  const monthIndex = new Map(months.map((m, i) => [m.month, i]));
  const zeroRow = () => months.map(() => new Decimal(0));

  const avgFx = valuation.fx.average;

  // ---------------- §1 Monthly IAS 2 Income Statement ----------------
  const revenueByMonth = zeroRow();
  const directFactoryByMonth = zeroRow();
  const logisticsByMonth = zeroRow();
  const adminByMonth = zeroRow();
  const depreciationByMonth = zeroRow();
  const writeOffByMonth = zeroRow();
  const drawByMonth = zeroRow();

  for (const r of revRows) {
    const i = monthIndex.get(r.month);
    if (i === undefined) continue;
    revenueByMonth[i] = revenueByMonth[i]!.plus(toDecimal(r.ngn)).plus(usdToNgn(toDecimal(r.usd), avgFx));
  }
  for (const w of wasteRows) {
    const i = monthIndex.get(w.month);
    if (i === undefined) continue;
    revenueByMonth[i] = revenueByMonth[i]!.plus(toDecimal(w.total));
  }
  for (const e of expRows) {
    const i = monthIndex.get(e.month);
    if (i === undefined) continue;
    const amt = toDecimal(e.total);
    if (e.bucket === 'DIRECT_FACTORY') directFactoryByMonth[i] = directFactoryByMonth[i]!.plus(amt);
    else if (e.bucket === 'EXPORT_LOGISTICS') logisticsByMonth[i] = logisticsByMonth[i]!.plus(amt);
    else if (e.bucket === 'ADMIN_OVERHEAD') adminByMonth[i] = adminByMonth[i]!.plus(amt);
    else if (e.bucket === 'STOCK_WRITE_OFF') writeOffByMonth[i] = writeOffByMonth[i]!.plus(amt);
    else if (e.bucket === 'DEPRECIATION') depreciationByMonth[i] = depreciationByMonth[i]!.plus(amt);
    else if (e.bucket === 'DIRECTOR_DRAW') drawByMonth[i] = drawByMonth[i]!.plus(amt);
  }

  // Monthly COGS: dispatched kg × period-wide weighted clean unit cost.
  //
  // The PERIOD total is the costing engine's per-product COGS — dispatched kg
  // × that product's clean unit cost, summed — which is the same figure the
  // valuation engine and the Control Center report. It must NOT be recomputed
  // on a global dispatched ÷ clean-generated share: that share is capped at 1,
  // so a product that ships more than it cleans in the period (GR-II opens with
  // clean stock) loses its excess and the pack overstates COGS by ~₦40 M,
  // breaking the tie to the Control Center.
  const periodCogs = money(costing.totalCogsNgn);
  const totalDispatched = costing.totalDispatchedKg;
  const avgCogsPerKg = totalDispatched.gt(0) ? periodCogs.div(totalDispatched) : new Decimal(0);

  const cogsByMonth = zeroRow();
  for (const d of dispRows) {
    const i = monthIndex.get(d.month);
    if (i === undefined) continue;
    cogsByMonth[i] = toDecimal(d.kg).times(avgCogsPerKg).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }
  // Monthly allocation is rounded to the kobo, so it can differ from the
  // period total by a few kobo. Park the residual on the last active month so
  // the column sums to the costing engine's COGS exactly.
  let lastActive = -1;
  for (let i = cogsByMonth.length - 1; i >= 0; i -= 1) {
    if (cogsByMonth[i]!.gt(0)) { lastActive = i; break; }
  }
  if (lastActive >= 0) {
    const allocated = cogsByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
    cogsByMonth[lastActive] = cogsByMonth[lastActive]!.plus(periodCogs.minus(allocated));
  }

  const gpByMonth = revenueByMonth.map((r, i) => r.minus(cogsByMonth[i]!));
  // Depreciation is an operating charge, but it is non-cash and so sits on its
  // own line beside Admin Overhead rather than inside it.
  const opByMonth = gpByMonth.map((g, i) => g.minus(logisticsByMonth[i]!).minus(adminByMonth[i]!).minus(depreciationByMonth[i]!));
  const netByMonth = opByMonth.map((o, i) => o.minus(writeOffByMonth[i]!).minus(drawByMonth[i]!));

  const totalRevenue = revenueByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalCogs = cogsByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalGp = gpByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalLog = logisticsByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalAdmin = adminByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalDepreciation = depreciationByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalOp = opByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalDraw = drawByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalWriteOff = writeOffByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalNet = netByMonth.reduce((a, v) => a.plus(v), new Decimal(0));

  const row = (
    key: MonthlyIasRow['key'],
    label: string,
    kind: MonthlyIasRow['kind'],
    series: Decimal[],
    total: Decimal,
  ): MonthlyIasRow => ({
    key,
    label,
    kind,
    values: series.map((v, i) => ({ amountNgn: s2(v), pctOfRevenue: pctOf(revenueByMonth[i]!, revenueByMonth[i]!) === '—' ? '—' : pctOf(v, revenueByMonth[i]!) })),
    totalNgn: s2(total),
    totalPctOfRevenue: pctOf(total, totalRevenue),
  });

  const isRows: MonthlyIasRow[] = [
    row('revenue', 'Net Export Revenue (POs + waste sales)', 'PLUS', revenueByMonth, totalRevenue),
    row('cogs', 'Cost of Sales (raw + conversion − waste NRV)', 'MINUS', cogsByMonth, totalCogs),
    row('grossProfit', 'Gross Profit', 'SUBTOTAL', gpByMonth, totalGp),
    row('exportLogistics', 'Export & Logistics Expenses', 'MINUS', logisticsByMonth, totalLog),
    row('adminOverhead', 'Admin Overhead', 'MINUS', adminByMonth, totalAdmin),
    row('depreciation', 'Depreciation (non-cash)', 'MINUS', depreciationByMonth, totalDepreciation),
    row('operatingProfit', 'Operating Profit', 'SUBTOTAL', opByMonth, totalOp),
    row('stockWriteOff', 'Stock Write-off (count reset, below operating profit)', 'MINUS', writeOffByMonth, totalWriteOff),
    row('directorDraw', 'Director Draw', 'MINUS', drawByMonth, totalDraw),
    row('netProfit', 'Net Profit', 'RESULT', netByMonth, totalNet),
  ];

  // ---------------- §2 Unit economics ----------------
  const unitEconomics: UnitEconomicsRow[] = costing.products.map((p) => ({
    productId: p.productId,
    legacyCode: p.legacyCode,
    productName: p.name,
    rawAvcoPerKg: s2(p.rawAvcoPerKg),
    cleanUnitCostPerKg: s2(p.cleanUnitCostPerKg),
    wasteNrvPerKg: s2(p.wasteNrvPerKg),
    cleanGeneratedKg: toDecimal(p.cleanGeneratedKg).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
    dispatchedKg: toDecimal(p.dispatchedKg).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
    cogsNgn: s2(p.cogsNgn),
    closingCleanValueNgn: s2(p.closingCleanValueNgn),
  }));

  const unitDispatched = costing.products.reduce((a, p) => a.plus(p.dispatchedKg), new Decimal(0));
  const unitCogs = costing.products.reduce((a, p) => a.plus(p.cogsNgn), new Decimal(0));

  // ---------------- §3 OpEx by bucket / category ----------------
  const opexBucketKeys = ['DIRECT_FACTORY', 'EXPORT_LOGISTICS', 'ADMIN_OVERHEAD', 'DIRECTOR_DRAW', 'OTHER_REVENUE_OFFSET', 'STOCK_WRITE_OFF', 'DEPRECIATION'];
  const bucketMonthMap = new Map<string, Decimal[]>();
  for (const b of opexBucketKeys) bucketMonthMap.set(b, zeroRow());
  let opexTotal = new Decimal(0);
  for (const e of expRows) {
    const i = monthIndex.get(e.month);
    if (i === undefined) continue;
    const series = bucketMonthMap.get(e.bucket);
    if (!series) continue;
    const amt = toDecimal(e.total);
    series[i] = series[i]!.plus(amt);
    opexTotal = opexTotal.plus(amt);
  }
  const opexBuckets: OpexBucketRow[] = opexBucketKeys
    .map((bucket) => {
      const series = bucketMonthMap.get(bucket)!;
      const total = series.reduce((a, v) => a.plus(v), new Decimal(0));
      return {
        bucket,
        label: BUCKET_LABELS[bucket] ?? bucket.replaceAll('_', ' '),
        months: months.map((m, i) => ({ month: m.month, amountNgn: s2(series[i]!) })),
        totalNgn: s2(total),
        shareOfOpex: pctOf(total, opexTotal),
      };
    })
    .filter((b) => !toDecimal(b.totalNgn).isZero() || b.bucket !== 'OTHER_REVENUE_OFFSET');

  const opexCategories: OpexCategoryRow[] = catRows.map((c) => ({
    categoryId: c.category_id,
    name: c.name,
    bucketLabel: BUCKET_LABELS[c.bucket] ?? c.bucket.replaceAll('_', ' '),
    totalNgn: s2(toDecimal(c.total)),
    shareOfOpex: pctOf(toDecimal(c.total), opexTotal),
  }));

  // ---------------- Closing inventory ----------------
  const closingRawKg = position.products.reduce((a, p) => a.plus(p.rawClosingKg), new Decimal(0));
  const closingCleanKg = position.products.reduce((a, p) => a.plus(p.cleanClosingKg), new Decimal(0));
  const closingWasteKg = position.products.reduce((a, p) => a.plus(p.wasteClosingKg), new Decimal(0));
  const closingInventoryNgn = valuation.balanceSheet.inventories.totalNgn;

  const exceptions = [
    ...valuation.exceptions,
    ...position.exceptions.map((e) => ({ code: String(e.code), severity: String(e.severity), message: e.message })),
  ];
  // De-duplicate by code + message (the engines can surface the same control
  // item through two paths).
  const seen = new Set<string>();
  const deduped = exceptions.filter((e) => {
    const k = `${e.code}::${e.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return {
    period: {
      label: period.label,
      start: start.toISOString().slice(0, 10),
      end: end.toISOString().slice(0, 10),
      reportingDate: reportDate.toISOString().slice(0, 10),
    },
    fx: {
      closing: toDecimal(valuation.fx.closing).toFixed(4),
      average: toDecimal(valuation.fx.average).toFixed(4),
      closingDate: valuation.fx.closingDate,
    },
    months,
    isRows,
    totals: {
      revenueNgn: s2(totalRevenue),
      cogsNgn: s2(totalCogs),
      grossProfitNgn: s2(totalGp),
      grossMarginPct: pctOf(totalGp, totalRevenue),
      operatingProfitNgn: s2(totalOp),
      netProfitNgn: s2(totalNet),
      netMarginPct: pctOf(totalNet, totalRevenue),
    },
    unitEconomics,
    unitTotals: {
      dispatchedKg: unitDispatched.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
      cogsNgn: s2(unitCogs),
      cogsPerKg: unitDispatched.gt(0) ? s2(unitCogs.div(unitDispatched)) : '—',
    },
    opexBuckets,
    opexCategories,
    opexTotalNgn: s2(opexTotal),
    inventory: {
      closingRawKg: closingRawKg.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
      closingCleanKg: closingCleanKg.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
      closingWasteKg: closingWasteKg.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
      closingInventoryNgn: s2(closingInventoryNgn),
    },
    exceptions: deduped,
  };
}

/** Exposed for the closing-year pack: re-exported costing handle. */
export type { PeriodCosting, InventoryPosition };
