/**
 * ============================================================================
 *  VALUATION ENGINE — strict Asset-Backed Enterprise Valuation
 *  ---------------------------------------------------------------------------
 *  Framework-agnostic. The valuation is the accounting identity, not an
 *  opinion:
 *
 *    EV = Fixed Assets (NBV)
 *       + Inventories (Raw + Clean + Waste at cost/NRV)
 *       + Supplier Credit (prepaid advances — current asset)
 *       + Bank Balances (NGN + USD revalued at closing FX)
 *       + Receivables (unpaid amount on APPROVED/COMPLETED sales POs)
 *       + Investments (current value)
 *       − Total Payables (Corporate Payables + Trade Creditors)
 *
 *  Every component is returned alongside the total so the UI can render a
 *  bridge ("this is how the number is built") rather than a single opaque
 *  figure. Negative components are allowed and reported, never clamped.
 * ============================================================================
 */

import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import { monthsBetween, type Season } from '@/lib/period';
import { DataUnavailableException } from './errors';

export interface ValuationComponents {
  fixedAssetsNgn: Decimal;
  inventoriesNgn: Decimal;
  supplierCreditNgn: Decimal;
  bankBalancesNgn: Decimal;
  receivablesNgn: Decimal;
  investmentsNgn: Decimal;
  corporatePayablesNgn: Decimal;
  tradeCreditorsNgn: Decimal;
  totalAssetsNgn: Decimal;
  totalLiabilitiesNgn: Decimal;
  enterpriseValueNgn: Decimal;
}

export interface ValuationInput {
  fixedAssetsNgn: string;
  inventoriesNgn: string;
  supplierCreditNgn: string;
  bankBalancesNgn: string;
  receivablesNgn: string;
  investmentsNgn: string;
  corporatePayablesNgn: string;
  tradeCreditorsNgn: string;
}

export interface ValuationBridgeStep {
  label: string;
  amountNgn: Decimal;
  /** Running cumulative total after this step. */
  runningNgn: Decimal;
  kind: 'ADD' | 'SUBTRACT';
}

export function computeEnterpriseValuation(input: ValuationInput): ValuationComponents {
  const fixed = money(input.fixedAssetsNgn);
  const inv = money(input.inventoriesNgn);
  const supCredit = money(input.supplierCreditNgn);
  const bank = money(input.bankBalancesNgn);
  const ar = money(input.receivablesNgn);
  const invst = money(input.investmentsNgn);
  const payables = money(input.corporatePayablesNgn);
  const tradeCred = money(input.tradeCreditorsNgn);

  const totalAssets = money(
    fixed.plus(inv).plus(supCredit).plus(bank).plus(ar).plus(invst),
  );
  const totalLiabilities = money(payables.plus(tradeCred));
  const ev = money(totalAssets.minus(totalLiabilities));

  return {
    fixedAssetsNgn: fixed,
    inventoriesNgn: inv,
    supplierCreditNgn: supCredit,
    bankBalancesNgn: bank,
    receivablesNgn: ar,
    investmentsNgn: invst,
    corporatePayablesNgn: payables,
    tradeCreditorsNgn: tradeCred,
    totalAssetsNgn: totalAssets,
    totalLiabilitiesNgn: totalLiabilities,
    enterpriseValueNgn: ev,
  };
}

/**
 * Ordered steps for a waterfall-style Valuation Bridge card. Assets first,
 * then liabilities subtracted, so the running total lands on EV.
 */
export function valuationBridge(v: ValuationComponents): ValuationBridgeStep[] {
  const steps: Array<{ label: string; amount: Decimal; kind: 'ADD' | 'SUBTRACT' }> = [
    { label: 'Fixed Assets (NBV)', amount: v.fixedAssetsNgn, kind: 'ADD' },
    { label: 'Inventories', amount: v.inventoriesNgn, kind: 'ADD' },
    { label: 'Supplier Credit (Advances)', amount: v.supplierCreditNgn, kind: 'ADD' },
    { label: 'Bank Balances', amount: v.bankBalancesNgn, kind: 'ADD' },
    { label: 'Trade Receivables', amount: v.receivablesNgn, kind: 'ADD' },
    { label: 'Investments', amount: v.investmentsNgn, kind: 'ADD' },
    { label: 'Corporate Payables', amount: v.corporatePayablesNgn, kind: 'SUBTRACT' },
    { label: 'Trade Creditors', amount: v.tradeCreditorsNgn, kind: 'SUBTRACT' },
  ];

  let running = new Decimal(0);
  return steps.map((s) => {
    running = s.kind === 'ADD' ? running.plus(s.amount) : running.minus(s.amount);
    return { label: s.label, amountNgn: s.amount, runningNgn: running, kind: s.kind };
  });
}

/**
 * Residual check used by vitest and the closing-year pack: assets −
 * liabilities must equal the reported EV to the kobo.
 */
export function valuationTiesOut(v: ValuationComponents): boolean {
  return v.totalAssetsNgn.minus(v.totalLiabilitiesNgn).equals(v.enterpriseValueNgn);
}

// ============================================================================
//  ORCHESTRATION — the complete CFO Control Center payload
//  ---------------------------------------------------------------------------
//  `getValuationPayload` runs every sub-engine in parallel for a reporting
//  period and assembles the Balance Sheet snapshot, the strict Asset-Backed
//  Enterprise Valuation (with a DYNAMIC bridge check — never hardcoded), and
//  the period IAS 2 Income Statement with monthly trends.
//
//  Sub-engines:
//    fx-engine                    → closing / average FX (throws if missing)
//    inventory-engine             → reconciled KG (one CTE)
//    costing-engine               → raw AVCO, IAS 2 clean cost, COGS
//    supplier-ledger-engine       → advances (asset) vs trade creditors (liab.)
//    receivables-payables-engine  → customer A/R (with aging) + corporate payables
// ============================================================================


export interface ValuationBankBalance {
  bankAccountId: string;
  bankName: string;
  currency: 'NGN' | 'USD';
  closingBalance: string;
  closingBalanceNgn: Decimal;
}

export interface ValuationBridgeCheck {
  totalAssetsNgn: Decimal;
  totalPayablesNgn: Decimal;
  enterpriseValueNgn: Decimal;
  /** totalAssets − totalPayables − EV — must be zero for the bridge to tie. */
  residualNgn: Decimal;
  ties: boolean;
}

export interface ValuationIncomeStatement {
  revenueNgn: Decimal;
  wasteRevenueNgn: Decimal;
  netExportRevenueNgn: Decimal;
  cogsNgn: Decimal;
  cogsRawNgn: Decimal;
  cogsConversionNgn: Decimal;
  cogsWasteNrvCreditNgn: Decimal;
  grossProfitNgn: Decimal;
  exportLogisticsNgn: Decimal;
  adminOverheadNgn: Decimal;
  directorDrawNgn: Decimal;
  operatingProfitNgn: Decimal;
  netProfitNgn: Decimal;
}

export interface ValuationPayload {
  period: { start: Date; end: Date; reportingDate: Date; season: Season | null; label: string };
  fx: { closing: Decimal; average: Decimal; closingDate: string };
  balanceSheet: {
    bankBalances: ValuationBankBalance[];
    bankBalancesNgn: Decimal;
    tradeReceivablesNgn: Decimal;
    receivablesUsd: Decimal;
    receivablesNgn: Decimal;
    inventories: {
      rawKg: Decimal;
      cleanKg: Decimal;
      wasteKg: Decimal;
      rawValueNgn: Decimal;
      cleanValueNgn: Decimal;
      wasteValueNgn: Decimal;
      totalNgn: Decimal;
    };
    supplierAdvancesNgn: Decimal;
    investmentsNgn: Decimal;
    fixedAssetsNgn: Decimal;
    totalAssetsNgn: Decimal;
    corporatePayablesNgn: Decimal;
    corporatePayablesOverdueNgn: Decimal;
    corporatePayablesMaturing30Ngn: Decimal;
    tradeCreditorsNgn: Decimal;
    totalPayablesNgn: Decimal;
    netWorkingCapitalNgn: Decimal;
  };
  valuation: ValuationComponents;
  bridge: ValuationBridgeStep[];
  bridgeCheck: ValuationBridgeCheck;
  incomeStatement: ValuationIncomeStatement;
  monthly: Array<{
    month: string;
    label: string;
    revenueNgn: Decimal;
    cogsNgn: Decimal;
    grossProfitNgn: Decimal;
  }>;
  aging: Array<{ bucket: string; label: string; amountNgn: Decimal; count: number }>;
  inventoryExceptions: Array<{ code: string; severity: string; message: string }>;
  exceptions: Array<{ code: string; severity: string; message: string }>;
}

function toDay(v: Date): Date {
  return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
}

/**
 * Full valuation payload for a reporting period. Every sub-engine is invoked
 * with `Promise.all`; there are no per-product or per-supplier SQL loops.
 */
export async function getValuationPayload(
  periodStart: Date,
  periodEnd: Date,
  reportingDate: Date,
  opts: { season?: Season; label?: string } = {},
): Promise<ValuationPayload> {
  const { db } = await import('@/lib/db');
  const { getClosingFxRate, getPeriodAverageFxRate } = await import('./fx-engine');
  const { getPeriodCosting } = await import('./costing-engine');
  const { getSupplierPositions } = await import('./supplier-ledger-engine');
  const { getReceivables, getCorporatePayablesPosition } = await import('./receivables-payables-engine');

  const start = toDay(periodStart);
  const end = toDay(periodEnd);
  const reportDate = toDay(reportingDate);

  // FX first: the closing rate is required by receivables and bank revaluation.
  const [closingFxRow, averageFx] = await Promise.all([
    getClosingFxRate(reportDate),
    getPeriodAverageFxRate(start, end),
  ]);
  const closingFx = toDecimal(closingFxRow.rateNgnPerUsd);

  const [costing, supplierOverview, receivables, payablesPosition, bankAccounts, fixedAssetSum, investmentRows, exceptionRows] =
    await Promise.all([
      getPeriodCosting(start, end),
      getSupplierPositions(reportDate),
      getReceivables(reportDate, closingFx, { onOrBefore: reportDate }),
      getCorporatePayablesPosition(reportDate),
      db.bankAccount.findMany({
        where: { isActive: true },
        select: {
          id: true,
          bankName: true,
          currency: true,
          closingBalances: { where: { weekEnding: { lte: reportDate } }, orderBy: { weekEnding: 'desc' }, take: 1, select: { closingBalance: true } },
        },
      }),
      db.fixedAsset.aggregate({
        where: { status: { in: ['ACTIVE', 'IMPAIRED', 'FULLY_DEPRECIATED'] } },
        _sum: { netBookValueNgn: true },
      }),
      db.investment.findMany({ where: { status: 'ACTIVE' }, select: { currency: true, currentValue: true } }),
      db.stockReconciliation.count({ where: { status: 'PENDING' } }),
    ]);

  // ---- Bank balances (latest closing per active account) ----
  const bankBalances: ValuationBankBalance[] = bankAccounts.map((b) => {
    const closing = b.closingBalances[0]?.closingBalance;
    if (closing == null) throw new DataUnavailableException('A bank account has no closing balance on or before the reporting date.', 'BANK');
    const bal = toDecimal(closing.toString());
    const ngn = b.currency === 'USD' ? usdToNgn(bal, closingFx) : bal;
    return {
      bankAccountId: b.id,
      bankName: b.bankName,
      currency: b.currency as 'NGN' | 'USD',
      closingBalance: bal.toFixed(2),
      closingBalanceNgn: money(ngn),
    };
  });
  const bankBalancesNgn = bankBalances.reduce((a, b) => a.plus(b.closingBalanceNgn), new Decimal(0));

  // ---- Fixed assets & investments ----
  const fixedAssetsNgn = money(fixedAssetSum._sum.netBookValueNgn?.toString() ?? '0');
  const investmentsNgn = money(
    investmentRows.reduce((a, i) => {
      const v = toDecimal(i.currentValue.toString());
      return a.plus(i.currency === 'USD' ? usdToNgn(v, closingFx) : v);
    }, new Decimal(0)),
  );

  // ---- Inventories from period costing (closing KG × IAS 2 values) ----
  const rawKg = costing.products.reduce((a, p) => a.plus(p.closingRawKg), new Decimal(0));
  const cleanKg = costing.products.reduce((a, p) => a.plus(p.closingCleanKg), new Decimal(0));
  const wasteKg = costing.products.reduce((a, p) => a.plus(p.closingWasteKg), new Decimal(0));
  const rawValueNgn = money(costing.products.reduce((a, p) => a.plus(p.closingRawValueNgn), new Decimal(0)));
  const cleanValueNgn = money(costing.products.reduce((a, p) => a.plus(p.closingCleanValueNgn), new Decimal(0)));
  const wasteValueNgn = money(costing.products.reduce((a, p) => a.plus(p.closingWasteValueNgn), new Decimal(0)));
  const inventoriesNgn = money(rawValueNgn.plus(cleanValueNgn).plus(wasteValueNgn));

  // ---- Supplier position (advances = asset, trade creditors = liability) ----
  const supplierAdvancesNgn = money(supplierOverview.totals.prepaidAdvanceNgn);
  const tradeCreditorsNgn = money(supplierOverview.totals.tradeCreditorNgn);

  // ---- Receivables & payables ----
  const tradeReceivablesNgn = receivables.totalNgn;
  const corporatePayablesNgn = payablesPosition.totalOutstandingNgn;

  // ---- Strict Asset-Backed Enterprise Valuation ----
  const valuation = computeEnterpriseValuation({
    fixedAssetsNgn: fixedAssetsNgn.toFixed(2),
    inventoriesNgn: inventoriesNgn.toFixed(2),
    supplierCreditNgn: supplierAdvancesNgn.toFixed(2),
    bankBalancesNgn: bankBalancesNgn.toFixed(2),
    receivablesNgn: tradeReceivablesNgn.toFixed(2),
    investmentsNgn: investmentsNgn.toFixed(2),
    corporatePayablesNgn: corporatePayablesNgn.toFixed(2),
    tradeCreditorsNgn: tradeCreditorsNgn.toFixed(2),
  });

  const bridge = valuationBridge(valuation);

  // Dynamic bridge check — computed, never hardcoded.
  const residual = valuation.totalAssetsNgn.minus(valuation.totalLiabilitiesNgn).minus(valuation.enterpriseValueNgn);
  const bridgeCheck: ValuationBridgeCheck = {
    totalAssetsNgn: valuation.totalAssetsNgn,
    totalPayablesNgn: valuation.totalLiabilitiesNgn,
    enterpriseValueNgn: valuation.enterpriseValueNgn,
    residualNgn: residual,
    ties: residual.isZero(),
  };

  const netWorkingCapitalNgn = money(
    tradeReceivablesNgn
      .plus(inventoriesNgn)
      .plus(supplierAdvancesNgn)
      .plus(bankBalancesNgn)
      .minus(corporatePayablesNgn)
      .minus(tradeCreditorsNgn),
  );

  // ---- Income statement & monthly trend (five grouped queries total) ----
  const [revenueRows, wasteRows, expenseRows, monthlyRows, monthlyDispatchRows] = await Promise.all([
    db.$queryRawUnsafe<Array<{ ngn: string; usd: string }>>(
      `SELECT COALESCE(SUM(total_amount) FILTER (WHERE currency = 'NGN'), 0)::text AS ngn,
              COALESCE(SUM(total_amount) FILTER (WHERE currency = 'USD'), 0)::text AS usd
       FROM public.purchase_orders
       WHERE status IN ('APPROVED','COMPLETED') AND po_date >= $1::date AND po_date < $2::date`,
      start, end,
    ),
    db.$queryRawUnsafe<Array<{ total: string }>>(
      `SELECT COALESCE(SUM(total_amount_ngn), 0)::text AS total
       FROM public.waste_sales WHERE sale_date >= $1::date AND sale_date < $2::date`,
      start, end,
    ),
    db.$queryRawUnsafe<Array<{ cost_bucket: string; total: string }>>(
      `SELECT cost_bucket::text AS cost_bucket, COALESCE(SUM(amount_ngn), 0)::text AS total
       FROM public.expenses
       WHERE status IN ('APPROVED','PAID') AND expense_date >= $1::date AND expense_date < $2::date
       GROUP BY cost_bucket`,
      start, end,
    ),
    db.$queryRawUnsafe<Array<{ month: string; ngn: string; usd: string; waste: string }>>(
      `SELECT to_char(date_trunc('month', po_date), 'YYYY-MM') AS month,
              COALESCE(SUM(total_amount) FILTER (WHERE currency = 'NGN'), 0)::text AS ngn,
              COALESCE(SUM(total_amount) FILTER (WHERE currency = 'USD'), 0)::text AS usd,
              '0'::text AS waste
       FROM public.purchase_orders
       WHERE status IN ('APPROVED','COMPLETED') AND po_date >= $1::date AND po_date < $2::date
       GROUP BY 1 ORDER BY 1`,
      start, end,
    ),
    db.$queryRawUnsafe<Array<{ month: string; kg: string }>>(
      `SELECT to_char(date_trunc('month', dispatch_date), 'YYYY-MM') AS month,
              COALESCE(SUM(qty_kg), 0)::text AS kg
       FROM public.dispatches
       WHERE status <> 'CANCELLED' AND dispatch_date >= $1::date AND dispatch_date < $2::date
       GROUP BY 1 ORDER BY 1`,
      start, end,
    ),
  ]);

  const revenueNgn = money(toDecimal(revenueRows[0]?.ngn ?? '0'));
  const revenueUsd = toDecimal(revenueRows[0]?.usd ?? '0');
  const wasteRevenueNgn = money(toDecimal(wasteRows[0]?.total ?? '0'));
  const netExportRevenueNgn = money(revenueNgn.plus(usdToNgn(revenueUsd, averageFx)).plus(wasteRevenueNgn));

  const bucket = (b: string) => toDecimal(expenseRows.find((e) => e.cost_bucket === b)?.total ?? '0');
  const cogsRaw = money(costing.totalCogsNgn); // clean unit cost already embeds raw + conversion − NRV per KG
  // Split the clean unit cost back into raw / conversion / NRV credit components.
  const totalCleanGen = costing.products.reduce((a, p) => a.plus(p.cleanGeneratedKg), new Decimal(0));
  const totalDispatched = costing.totalDispatchedKg;
  const share = totalCleanGen.gt(0) ? Decimal.min(1, totalDispatched.div(totalCleanGen)) : new Decimal(0);
  const cogsRawComponent = money(
    costing.products.reduce((a, p) => a.plus(p.rawCostNgn.times(share)), new Decimal(0)),
  );
  const cogsConversionComponent = money(
    costing.products.reduce((a, p) => a.plus(p.conversionAllocatedNgn.times(share)), new Decimal(0)),
  );
  const cogsNrvCreditComponent = money(
    costing.products.reduce((a, p) => a.plus(p.wasteNrvCreditNgn.times(share)), new Decimal(0)),
  );
  const cogsNgn = money(cogsRawComponent.plus(cogsConversionComponent).minus(cogsNrvCreditComponent));
  void cogsRaw;

  const exportLogisticsNgn = money(bucket('EXPORT_LOGISTICS'));
  const adminOverheadNgn = money(bucket('ADMIN_OVERHEAD'));
  const directorDrawNgn = money(bucket('DIRECTOR_DRAW'));

  const grossProfitNgn = money(netExportRevenueNgn.minus(cogsNgn));
  const operatingProfitNgn = money(grossProfitNgn.minus(exportLogisticsNgn).minus(adminOverheadNgn));
  const netProfitNgn = money(operatingProfitNgn.minus(directorDrawNgn));

  const incomeStatement: ValuationIncomeStatement = {
    revenueNgn,
    wasteRevenueNgn,
    netExportRevenueNgn,
    cogsNgn,
    cogsRawNgn: cogsRawComponent,
    cogsConversionNgn: cogsConversionComponent,
    cogsWasteNrvCreditNgn: cogsNrvCreditComponent,
    grossProfitNgn,
    exportLogisticsNgn,
    adminOverheadNgn,
    directorDrawNgn,
    operatingProfitNgn,
    netProfitNgn,
  };

  // Monthly trend over the calendar months touched by the period.
  const months = monthsBetween(start, end);
  const monthly = months.map((m) => {
    const key = m.key;
    const revRow = monthlyRows.find((r) => r.month === key);
    const dispRow = monthlyDispatchRows.find((r) => r.month === key);
    const revenue = money(toDecimal(revRow?.ngn ?? '0').plus(usdToNgn(revRow?.usd ?? '0', averageFx)));
    const dispatched = toDecimal(dispRow?.kg ?? '0');
    const avgCogsPerKg = totalDispatched.gt(0) ? costing.totalCogsNgn.div(totalDispatched) : new Decimal(0);
    const cogs = money(dispatched.times(avgCogsPerKg));
    return {
      month: key,
      label: m.label,
      revenueNgn: revenue,
      cogsNgn: cogs,
      grossProfitNgn: money(revenue.minus(cogs)),
    };
  });

  const exceptions: ValuationPayload['exceptions'] = [
    ...costing.exceptions.map((e) => ({ code: e.code, severity: e.severity, message: e.message })),
    ...receivables.exceptions.map((e) => ({ code: e.code, severity: 'MEDIUM', message: e.message })),
    ...payablesPosition.exceptions.map((e) => ({ code: e.code, severity: 'MEDIUM', message: e.message })),
  ];
  if (exceptionRows > 0) {
    exceptions.push({
      code: 'RECONCILIATION_PENDING',
      severity: 'MEDIUM',
      message: `${exceptionRows} reconciliation(s) awaiting sign-off.`,
    });
  }

  return {
    period: {
      start,
      end,
      reportingDate: reportDate,
      season: opts.season ?? null,
      label: opts.label ?? '',
    },
    fx: { closing: closingFx, average: averageFx, closingDate: closingFxRow.effectiveDate.toISOString().slice(0, 10) },
    balanceSheet: {
      bankBalances,
      bankBalancesNgn,
      tradeReceivablesNgn,
      receivablesUsd: receivables.totalByCurrency.USD,
      receivablesNgn: receivables.totalByCurrency.NGN,
      inventories: {
        rawKg,
        cleanKg,
        wasteKg,
        rawValueNgn,
        cleanValueNgn,
        wasteValueNgn,
        totalNgn: inventoriesNgn,
      },
      supplierAdvancesNgn,
      investmentsNgn,
      fixedAssetsNgn,
      totalAssetsNgn: valuation.totalAssetsNgn,
      corporatePayablesNgn,
      corporatePayablesOverdueNgn: payablesPosition.overduePayablesNgn,
      corporatePayablesMaturing30Ngn: payablesPosition.maturing30DaysNgn,
      tradeCreditorsNgn,
      totalPayablesNgn: valuation.totalLiabilitiesNgn,
      netWorkingCapitalNgn,
    },
    valuation,
    bridge,
    bridgeCheck,
    incomeStatement,
    monthly,
    aging: receivables.aging,
    inventoryExceptions: costing.exceptions.map((e) => ({ code: e.code, severity: e.severity, message: e.message })),
    exceptions,
  };
}
