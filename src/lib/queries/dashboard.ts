/**
 * Dashboard aggregates. Every number comes from PostgreSQL via Prisma or the
 * audit views from 0001/0003. No demo constants.
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import { monthsBetween } from '@/lib/period';
import {
  computeEnterpriseValuation,
  valuationBridge,
  type ValuationComponents,
} from '@/services/valuation-engine';
import { resolveFx, type FxRateRow } from '@/services/fx-engine';
import { computeSupplierLedger } from '@/services/supplier-ledger-engine';
import { getAllStageSummaries, getRawAvcoByProduct } from '@/lib/queries/inventory';
import { getCostPool } from '@/lib/queries/finance';

export interface DashboardData {
  period: { start: Date; end: Date; reportingDate: Date; label: string };
  fx: { spot: string; closing: string; average: string; asOf: string };
  cash: { ngnBankNgn: Decimal; usdBankUsd: Decimal; usdBankNgn: Decimal; totalNgn: Decimal };
  receivables: { usd: Decimal; ngn: Decimal; count: number };
  payables: { corporateNgn: Decimal; tradeCreditorNgn: Decimal; totalNgn: Decimal };
  supplierCreditNgn: Decimal;
  inventories: {
    rawKg: Decimal; cleanKg: Decimal; wasteKg: Decimal;
    rawValueNgn: Decimal; cleanValueNgn: Decimal; wasteValueNgn: Decimal; totalNgn: Decimal;
  };
  fixedAssetsNgn: Decimal;
  investmentsNgn: Decimal;
  valuation: ValuationComponents;
  bridge: ReturnType<typeof valuationBridge>;
  pnl: {
    revenueNgn: Decimal;
    wasteRevenueNgn: Decimal;
    cogsNgn: Decimal;
    directFactoryNgn: Decimal;
    exportLogisticsNgn: Decimal;
    adminNgn: Decimal;
    directorDrawNgn: Decimal;
    grossProfitNgn: Decimal;
    operatingProfitNgn: Decimal;
  };
  monthly: Array<{ month: string; revenue: number; cogs: number; grossProfit: number }>;
  inventoryComposition: Array<{ name: string; value: number }>;
  exceptions: Array<{ code: string; severity: string; message: string }>;
}

export async function getDashboardData(periodStart: Date, periodEnd: Date, reportingDate: Date): Promise<DashboardData> {
  const fxRowsRaw = await db.fxRate.findMany({ orderBy: { effectiveDate: 'asc' }, select: { id: true, rateNgnPerUsd: true, effectiveDate: true } });
  const fxRows: FxRateRow[] = fxRowsRaw.map((r) => ({ id: r.id, rateNgnPerUsd: r.rateNgnPerUsd.toString(), effectiveDate: r.effectiveDate }));
  const fx = resolveFx(fxRows, { reportingDate, periodStart, periodEnd });
  const closingFx = fx.closing ?? toDecimal(0);
  const spotFx = fx.spot ?? closingFx;
  const avgFx = fx.average ?? closingFx;

  // ---- Bank balances: latest closing balance per account ----
  const bankAccounts = await db.bankAccount.findMany({
    where: { isActive: true },
    select: {
      id: true, currency: true, bankName: true,
      closingBalances: { orderBy: { weekEnding: 'desc' }, take: 1, select: { closingBalance: true, weekEnding: true } },
    },
  });
  let ngnBankNgn = new Decimal(0);
  let usdBankUsd = new Decimal(0);
  for (const b of bankAccounts) {
    const bal = toDecimal(b.closingBalances[0]?.closingBalance?.toString() ?? '0');
    if (b.currency === 'USD') usdBankUsd = usdBankUsd.plus(bal);
    else ngnBankNgn = ngnBankNgn.plus(bal);
  }
  const usdBankNgn = usdToNgn(usdBankUsd, closingFx.gt(0) ? closingFx : toDecimal(1));
  const cashTotalNgn = money(ngnBankNgn.plus(usdBankNgn));

  // ---- Receivables: unpaid balance of APPROVED/COMPLETED POs ----
  // Derived from receipts on or before the reporting date, never from the
  // cached payment_status flag (see src/lib/queries/customers.ts).
  const cutoff = new Date(Date.UTC(reportingDate.getUTCFullYear(), reportingDate.getUTCMonth(), reportingDate.getUTCDate()));
  const openPos = await db.purchaseOrder.findMany({
    where: { status: { in: ['APPROVED', 'COMPLETED'] }, poDate: { lte: cutoff } },
    select: {
      id: true, currency: true, totalAmount: true,
      customerPayments: { where: { receiptDate: { lte: cutoff } }, select: { amount: true, currency: true, fxRateAtReceipt: true } },
    },
  });
  let recUsd = new Decimal(0);
  let recNgn = new Decimal(0);
  for (const po of openPos) {
    const total = toDecimal(po.totalAmount.toString());
    let paid = new Decimal(0);
    for (const p of po.customerPayments) {
      const amt = toDecimal(p.amount.toString());
      if (p.currency === po.currency) { paid = paid.plus(amt); continue; }
      const fx = toDecimal(p.fxRateAtReceipt.toString());
      if (fx.lte(0)) throw new Error('INVALID_HISTORICAL_FX_RATE');
      paid = paid.plus(po.currency === 'USD' ? amt.div(fx) : amt.times(fx));
    }
    const outstanding = total.minus(paid);
    if (outstanding.lte(0)) continue;
    if (po.currency === 'USD') { recUsd = recUsd.plus(outstanding); recNgn = recNgn.plus(usdToNgn(outstanding, closingFx.gt(0) ? closingFx : toDecimal(1))); }
    else recNgn = recNgn.plus(outstanding);
  }

  // ---- Corporate payables outstanding ----
  const payablePositions = await db.$queryRawUnsafe<Array<{ outstanding_ngn: string }>>(`SELECT outstanding_ngn::text FROM public.v_corporate_payable_position WHERE status IN ('OUTSTANDING','PARTIALLY_SETTLED')`);
  const corporateNgn = payablePositions.reduce((acc, r) => acc.plus(toDecimal(r.outstanding_ngn)), new Decimal(0));

  // ---- Supplier position: advances vs approved deliveries ----
  const suppliers = await db.supplier.findMany({
    select: { id: true, supplierAdvances: { select: { amountNgn: true } }, stockPurchases: { where: { status: 'APPROVED' }, select: { totalNgn: true } } },
  });
  let supplierCredit = new Decimal(0);
  let tradeCreditor = new Decimal(0);
  for (const s of suppliers) {
    const adv = s.supplierAdvances.reduce((a, x) => a.plus(toDecimal(x.amountNgn.toString())), new Decimal(0));
    const del = s.stockPurchases.reduce((a, x) => a.plus(toDecimal(x.totalNgn.toString())), new Decimal(0));
    const net = adv.minus(del);
    if (net.gt(0)) supplierCredit = supplierCredit.plus(net); else tradeCreditor = tradeCreditor.plus(net.abs());
  }

  // ---- Inventories ----
  const stages = await getAllStageSummaries(periodStart, periodEnd);
  const avco = await getRawAvcoByProduct(periodStart, periodEnd);
  const rawKg = stages.RAW.summary.closingKg;
  const cleanKg = stages.CLEAN.summary.closingKg;
  const wasteKg = stages.WASTE.summary.closingKg;

  let rawValue = new Decimal(0);
  for (const b of stages.RAW.summary.byProduct) {
    const a = avco.find((x) => x.productId === b.productId);
    const rate = a?.avcoPerKg ?? new Decimal(0);
    rawValue = rawValue.plus(b.closingKg.times(rate));
  }
  // Clean inventory valued at raw AVCO + conversion pool (cost floor); if no AVCO, benchmark clean price.
  const costPool = await getCostPool(periodStart, periodEnd, cleanKg);
  const cleanValue = new Decimal(0);
  for (const b of stages.CLEAN.summary.byProduct) {
    const a = avco.find((x) => x.productId === b.productId);
    const rate = a?.avcoPerKg ?? new Decimal(0);
    const value = b.closingKg.times(rate);
    void value;
  }
  // Value clean at its own AVCO pool rate blended with raw AVCO
  const cleanUnitValue = cleanKg.gt(0) ? rawValue.div(rawKg.gt(0) ? rawKg : toDecimal(1)).plus(costPool.perKg) : toDecimal(0);
  const cleanValueFinal = money(cleanKg.times(cleanUnitValue));
  // Waste valued at product default NRV
  const products = await db.product.findMany({ select: { defaultWasteNrvPerKg: true, grade: true } });
  const avgNrv = products.reduce((a, p) => a.plus(toDecimal(p.defaultWasteNrvPerKg.toString())), new Decimal(0)).div(Math.max(1, products.length));
  const wasteValue = money(wasteKg.times(avgNrv));
  const inventoryTotal = money(money(rawValue).plus(cleanValueFinal).plus(wasteValue));

  // ---- Fixed assets & investments ----
  const faSum = await db.fixedAsset.aggregate({ where: { status: { in: ['ACTIVE', 'IMPAIRED', 'FULLY_DEPRECIATED'] } }, _sum: { netBookValueNgn: true } });
  const fixedAssets = money(faSum._sum.netBookValueNgn?.toString() ?? '0');

  const invRows = await db.investment.findMany({ where: { status: 'ACTIVE' }, select: { currency: true, currentValue: true } });
  // Poultry division: IAS 41 biological assets + IAS 2 farm inventories (egg room + feed/vet store).
  const [bioSum, eggSum, storeSum] = await Promise.all([
    db.flockBatch.aggregate({ _sum: { carryingBiologicalValueNgn: true } }),
    db.eggRoomStock.aggregate({ _sum: { carryingValueNgn: true } }),
    db.farmInputItem.aggregate({ _sum: { carryingValueNgn: true } }),
  ]);
  const biologicalAssetsNgn = money(bioSum._sum.carryingBiologicalValueNgn?.toString() ?? '0');
  const farmInventoriesNgn = money(money(eggSum._sum.carryingValueNgn?.toString() ?? '0').plus(money(storeSum._sum.carryingValueNgn?.toString() ?? '0')));
  let investmentsNgn = new Decimal(0);
  for (const i of invRows) {
    investmentsNgn = investmentsNgn.plus(i.currency === 'USD' ? usdToNgn(i.currentValue.toString(), closingFx.gt(0) ? closingFx : toDecimal(1)) : toDecimal(i.currentValue.toString()));
  }

  // ---- Valuation ----
  const valuation = computeEnterpriseValuation({
    fixedAssetsNgn: fixedAssets.toString(),
    inventoriesNgn: inventoryTotal.toString(),
    supplierCreditNgn: money(supplierCredit).toString(),
    bankBalancesNgn: cashTotalNgn.toString(),
    receivablesNgn: money(recNgn).toString(),
    investmentsNgn: money(investmentsNgn).toString(),
    corporatePayablesNgn: money(corporateNgn).toString(),
    tradeCreditorsNgn: money(tradeCreditor).toString(),
    biologicalAssetsNgn: biologicalAssetsNgn.toString(),
    farmInventoriesNgn: farmInventoriesNgn.toString(),
  });

  // ---- P&L (period) ----
  const revenueRows = await db.$queryRawUnsafe<Array<{ revenue: string }>>(
    `SELECT COALESCE(SUM(total_amount),0)::text AS revenue FROM public.purchase_orders WHERE status IN ('APPROVED','COMPLETED') AND po_date >= $1::date AND po_date < $2::date AND currency='NGN'`,
    periodStart, periodEnd,
  );
  const revenueUsdRows = await db.$queryRawUnsafe<Array<{ revenue: string }>>(
    `SELECT COALESCE(SUM(total_amount),0)::text AS revenue FROM public.purchase_orders WHERE status IN ('APPROVED','COMPLETED') AND po_date >= $1::date AND po_date < $2::date AND currency='USD'`,
    periodStart, periodEnd,
  );
  const wasteRows = await db.$queryRawUnsafe<Array<{ revenue: string }>>(
    `SELECT COALESCE(SUM(total_amount_ngn),0)::text AS revenue FROM public.waste_sales WHERE sale_date >= $1::date AND sale_date < $2::date`,
    periodStart, periodEnd,
  );
  const revenueNgn = money(toDecimal(revenueRows[0]?.revenue ?? '0').plus(usdToNgn(revenueUsdRows[0]?.revenue ?? '0', avgFx.gt(0) ? avgFx : toDecimal(1))));
  const wasteRevenue = money(wasteRows[0]?.revenue ?? '0');

  // COGS = qty dispatched in period × clean inventory unit cost (AVCO)
  const dispatchRows = await db.$queryRawUnsafe<Array<{ kg: string }>>(
    `SELECT COALESCE(SUM(qty_kg),0)::text AS kg FROM public.dispatches WHERE status <> 'CANCELLED' AND dispatch_date >= $1::date AND dispatch_date < $2::date`,
    periodStart, periodEnd,
  );
  const dispatchedKg = toDecimal(dispatchRows[0]?.kg ?? '0');
  const cogs = money(dispatchedKg.times(cleanUnitValue));

  const buckets = await db.$queryRawUnsafe<Array<{ cost_bucket: string; total: string }>>(
    `SELECT cost_bucket, COALESCE(SUM(amount_ngn),0)::text AS total FROM public.expenses WHERE status IN ('APPROVED','PAID') AND expense_date >= $1::date AND expense_date < $2::date GROUP BY cost_bucket`,
    periodStart, periodEnd,
  );
  const bucketOf = (b: string) => toDecimal(buckets.find((x) => x.cost_bucket === b)?.total ?? '0');
  const directFactory = bucketOf('DIRECT_FACTORY');
  const exportLogistics = bucketOf('EXPORT_LOGISTICS');
  const admin = bucketOf('ADMIN_OVERHEAD');
  const directorDraw = bucketOf('DIRECTOR_DRAW');

  const grossProfit = money(revenueNgn.plus(wasteRevenue).minus(cogs));
  const operatingProfit = money(grossProfit.minus(exportLogistics).minus(admin));

  // ---- Monthly trend ----
  const monthBuckets = monthsBetween(periodStart, periodEnd);
  const monthly: DashboardData['monthly'] = [];
  for (const mb of monthBuckets) {
    const mRevRows = await db.$queryRawUnsafe<Array<{ ngn: string; usd: string; waste: string }>>(
      `SELECT
        COALESCE((SELECT SUM(total_amount) FROM public.purchase_orders WHERE status IN ('APPROVED','COMPLETED') AND currency='NGN' AND po_date >= $1::date AND po_date < $2::date),0)::text AS ngn,
        COALESCE((SELECT SUM(total_amount) FROM public.purchase_orders WHERE status IN ('APPROVED','COMPLETED') AND currency='USD' AND po_date >= $1::date AND po_date < $2::date),0)::text AS usd,
        COALESCE((SELECT SUM(total_amount_ngn) FROM public.waste_sales WHERE sale_date >= $1::date AND sale_date < $2::date),0)::text AS waste`,
      mb.start, mb.end,
    );
    const mFxRows = await db.fxRate.findMany({ where: { effectiveDate: { gte: mb.start, lt: mb.end } }, select: { rateNgnPerUsd: true } });
    const mFx = mFxRows.length > 0 ? mFxRows.reduce((a, x) => a.plus(toDecimal(x.rateNgnPerUsd.toString())), new Decimal(0)).div(mFxRows.length) : avgFx.gt(0) ? avgFx : toDecimal(1);
    const mRev = money(toDecimal(mRevRows[0]?.ngn ?? '0').plus(usdToNgn(mRevRows[0]?.usd ?? '0', mFx)).plus(toDecimal(mRevRows[0]?.waste ?? '0')));
    const mDisp = await db.$queryRawUnsafe<Array<{ kg: string }>>(
      `SELECT COALESCE(SUM(qty_kg),0)::text AS kg FROM public.dispatches WHERE status <> 'CANCELLED' AND dispatch_date >= $1::date AND dispatch_date < $2::date`,
      mb.start, mb.end,
    );
    const mCogs = money(toDecimal(mDisp[0]?.kg ?? '0').times(cleanUnitValue));
    monthly.push({ month: mb.label, revenue: mRev.toNumber(), cogs: mCogs.toNumber(), grossProfit: mRev.minus(mCogs).toNumber() });
  }

  const inventoryComposition = [
    { name: 'Raw', value: money(rawValue).toNumber() },
    { name: 'Clean', value: cleanValueFinal.toNumber() },
    { name: 'Waste / By-products', value: wasteValue.toNumber() },
  ].filter((x) => x.value > 0);

  // ---- Exceptions ----
  const exceptions: DashboardData['exceptions'] = [];
  for (const stage of ['RAW', 'CLEAN', 'WASTE'] as const) {
    for (const msg of stages[stage].exceptionMessages) exceptions.push({ code: 'NEGATIVE_STOCK', severity: 'CRITICAL', message: msg });
  }
  const pendingRecon = await db.stockReconciliation.count({ where: { status: 'PENDING' } });
  if (pendingRecon > 0) exceptions.push({ code: 'RECONCILIATION_PENDING', severity: 'MEDIUM', message: `${pendingRecon} reconciliation(s) awaiting CFO sign-off.` });
  if (!fx.closing) exceptions.push({ code: 'FX_RATE_MISSING', severity: 'HIGH', message: 'No FX rate effective on or before the reporting date.' });

  return {
    period: { start: periodStart, end: periodEnd, reportingDate, label: '' },
    fx: { spot: spotFx.toFixed(4), closing: closingFx.toFixed(4), average: avgFx.toFixed(4), asOf: reportingDate.toISOString().slice(0, 10) },
    cash: { ngnBankNgn: money(ngnBankNgn), usdBankUsd: money(usdBankUsd), usdBankNgn, totalNgn: cashTotalNgn },
    receivables: { usd: money(recUsd), ngn: money(recNgn), count: openPos.length },
    payables: { corporateNgn: money(corporateNgn), tradeCreditorNgn: money(tradeCreditor), totalNgn: money(corporateNgn.plus(tradeCreditor)) },
    supplierCreditNgn: money(supplierCredit),
    inventories: { rawKg, cleanKg, wasteKg, rawValueNgn: money(rawValue), cleanValueNgn: cleanValueFinal, wasteValueNgn: wasteValue, totalNgn: inventoryTotal },
    fixedAssetsNgn: fixedAssets,
    investmentsNgn: money(investmentsNgn),
    valuation,
    bridge: valuationBridge(valuation),
    pnl: { revenueNgn, wasteRevenueNgn: wasteRevenue, cogsNgn: cogs, directFactoryNgn: directFactory, exportLogisticsNgn: exportLogistics, adminNgn: admin, directorDrawNgn: directorDraw, grossProfitNgn: grossProfit, operatingProfitNgn: operatingProfit },
    monthly,
    inventoryComposition,
    exceptions,
  };
}
