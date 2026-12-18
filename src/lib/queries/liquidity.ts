/**
 * ============================================================================
 *  LIQUIDITY & WORKING CAPITAL — data assembly (Phase 3, Module B)
 *  ---------------------------------------------------------------------------
 *  DIRECTOR / CFO only. Everything is computed with `Decimal`; ratios are
 *  returned as exact 2dp strings. No float arithmetic on money.
 *
 *  Inputs (all grouped queries / engines, never per-row loops):
 *    • bank_accounts + latest bank_closing_balances (≤ reporting date)
 *    • receivables-payables-engine  → A/R aging + corporate payable maturity
 *    • supplier-ledger-engine       → trade creditors
 *    • inventory-engine             → inventory carrying value at cost/NRV
 *    • expenses                     → monthly OpEx burn (trailing 6 calendar months)
 *    • imprest_transactions         → petty-cash float inflows vs repayments
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import { getClosingFxRate } from '@/services/fx-engine';
import { getImprestBridge } from '@/services/imprest-engine';
import { getReceivables, getCorporatePayablesPosition } from '@/services/receivables-payables-engine';
import { getSupplierPositions } from '@/services/supplier-ledger-engine';
import { getPeriodCosting } from '@/services/costing-engine';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s2 = (v: Decimal | string | number) => money(v).toFixed(2);
const ratioStr = (num: Decimal, den: Decimal): string => {
  if (den.lte(0)) return '—';
  return `${num.div(den).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}×`;
};

export interface LiquidityData {
  asOf: string;
  fx: { closing: string; closingDate: string };

  cash: {
    ngnCash: string;
    usdCash: string;
    usdCashNgn: string;
    totalNgn: string;
  };

  burn: {
    avgMonthlyOpexNgn: string;
    monthsObserved: number;
    runwayMonths: string;
    runwayStatus: 'healthy' | 'watch' | 'critical' | 'no-burn';
  };

  workingCapital: {
    cashNgn: string;
    receivablesNgn: string;
    inventoryNgn: string;
    /** Prepaid supplier credit — a current asset in the engine's NWC identity. */
    supplierAdvancesNgn: string;
    currentAssetsNgn: string;
    corporatePayablesNgn: string;
    tradeCreditorsNgn: string;
    currentLiabilitiesNgn: string;
    netWorkingCapitalNgn: string;
  };

  ratios: {
    current: string;
    quick: string;
    cash: string;
  };

  ladder: Array<{
    window: '0–30 days' | '31–60 days' | '61–90 days' | '90+ days';
    payablesNgn: string;
    receivablesNgn: string;
    netNgn: string;
  }>;

  payables: Array<{
    ref: string;
    creditor: string;
    outstandingNgn: string;
    dueDate: string | null;
    daysToDue: number | null;
    overdue: boolean;
    window: '0–30 days' | '31–60 days' | '61–90 days' | '90+ days' | 'CURRENT';
  }>;

  receivables: Array<{
    poNumber: string;
    customerName: string;
    poDate: string;
    currency: 'NGN' | 'USD';
    outstanding: string;
    outstandingNgn: string;
    ageDays: number;
    bucket: string;
  }>;

  imprest: {
    accounts: Array<{
      code: string;
      custodian: string;
      floatCeilingNgn: string;
      fundedNgn: string;
      repaidNgn: string;
      /** funded − repaid: cash drawn, before the expenses the float paid for. */
      balanceNgn: string;
    }>;
    fundingNgn: string;
    repaymentsNgn: string;
    expensesNgn: string;
    /** disbursed − repaid − general expenses: what is actually left. */
    availableNgn: string;
    overspent: boolean;
  };

  exceptions: Array<{ code: string; severity: 'DANGER' | 'WARNING' | 'INFO'; message: string; href: string }>;
}

interface BankRow {
  bank_name: string;
  currency: 'NGN' | 'USD';
  closing_balance: string | null;
}

type LadderWindow = LiquidityData['ladder'][number]['window'];

/**
 * Bucket a payable by how many days remain before its due date.
 *
 * `daysToDue` is DUE DATE MINUS AS-OF: positive means it falls due that many
 * days in the FUTURE, negative means it is ALREADY OVERDUE.
 *
 * The previous implementation had this backwards — it treated a positive value
 * as overdue ("due immediately") and negated it before comparing, so a payable
 * due in 5 days was bucketed using ahead = −5 and a payable 45 days overdue was
 * treated as 45 days AHEAD. Every obligation landed in the wrong maturity
 * bucket, and the ladder summed to the right total under the wrong headings.
 */
function windowOf(daysToDue: number | null): LadderWindow {
  if (daysToDue === null) return '90+ days';
  if (daysToDue <= 0) return '0–30 days'; // already overdue — due immediately
  if (daysToDue <= 30) return '0–30 days';
  if (daysToDue <= 60) return '31–60 days';
  if (daysToDue <= 90) return '61–90 days';
  return '90+ days';
}

const AGING_TO_WINDOW: Record<string, LadderWindow> = {
  CURRENT: '0–30 days',
  DAYS_1_30: '0–30 days',
  DAYS_31_60: '31–60 days',
  DAYS_61_90: '61–90 days',
  DAYS_90_PLUS: '90+ days',
};

export async function getLiquidityData(asOfInput = new Date()): Promise<LiquidityData> {
  const asOf = utcDay(asOfInput);
  const fxRow = await getClosingFxRate(asOf);
  const closingFx = toDecimal(fxRow.rateNgnPerUsd);

  const trailingStart = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - 5, 1));

  const [bankRows, receivables, payablePos, supplierOverview, costing, burnRows, imprestBridge] = await Promise.all([
    db.$queryRawUnsafe<BankRow[]>(
      `SELECT b.bank_name, b.currency::text AS currency,
              cb.closing_balance::text AS closing_balance
       FROM public.bank_accounts b
       LEFT JOIN LATERAL (
         SELECT x.closing_balance
         FROM public.bank_closing_balances x
         WHERE x.bank_account_id = b.id AND x.week_ending <= $1::date
         ORDER BY x.week_ending DESC
         LIMIT 1
       ) cb ON TRUE
       WHERE b.is_active = TRUE`,
      asOf,
    ),
    getReceivables(asOf, closingFx, { onOrBefore: asOf }),
    getCorporatePayablesPosition(asOf),
    getSupplierPositions(asOf),
    getPeriodCosting(new Date(Date.UTC(asOf.getUTCFullYear(), 0, 1)), new Date(asOf.getTime() + 86_400_000)),
    db.$queryRawUnsafe<Array<{ month: string; total: string }>>(
      `SELECT to_char(date_trunc('month', expense_date), 'YYYY-MM') AS month,
              COALESCE(SUM(amount_ngn), 0)::text AS total
       FROM public.expenses
       WHERE status IN ('APPROVED','PAID')
         AND cost_bucket::text IN ('DIRECT_FACTORY','EXPORT_LOGISTICS','ADMIN_OVERHEAD')
         AND expense_date >= $1::date AND expense_date <= $2::date
       GROUP BY 1 ORDER BY 1`,
      trailingStart, asOf,
    ),
    // One definition of the float across the app: disbursed − repaid − expenses.
    getImprestBridge(asOf),
  ]);

  // ---------------- Cash ----------------
  let ngnCash = new Decimal(0);
  let usdCash = new Decimal(0);
  for (const b of bankRows) {
    const bal = toDecimal(b.closing_balance ?? '0');
    if (b.currency === 'USD') usdCash = usdCash.plus(bal);
    else ngnCash = ngnCash.plus(bal);
  }
  const usdCashNgn = usdToNgn(usdCash, closingFx);
  const totalCashNgn = ngnCash.plus(usdCashNgn);

  // ---------------- Inventory at IAS 2 carrying value ----------------
  const inventoryNgn = costing.products.reduce(
    (acc, p) => acc.plus(p.closingRawValueNgn).plus(p.closingCleanValueNgn).plus(p.closingWasteValueNgn),
    new Decimal(0),
  );

  // ---------------- Receivables & payables ----------------
  const receivablesNgn = receivables.totalNgn;
  const corporatePayablesNgn = payablePos.totalOutstandingNgn;
  const tradeCreditorsNgn = supplierOverview.totals.tradeCreditorNgn;

  // Working capital — ONE definition across the app, matching the valuation
  // engine behind the CFO Control Center and Executive Dashboard:
  //
  //   current assets      = cash + trade receivables + inventories + supplier
  //                         advances (prepaid supplier credit is a current asset)
  //   current liabilities = ALL corporate payables outstanding + unpaid trade
  //                         creditors
  //   NWC                 = current assets − current liabilities
  //
  // The page previously (a) read items due within 90 days only, so a payable
  // falling due in month four vanished from liabilities, and (b) omitted the
  // supplier advances from current assets. Together those printed +₦230.3 M of
  // net working capital against the −₦121.6 M the Control Center reported for
  // the same date. The maturity ladder below still buckets by due date, so the
  // 90-day view is preserved where it belongs.
  const supplierAdvancesNgn = supplierOverview.totals.prepaidAdvanceNgn;
  const currentLiabilities = corporatePayablesNgn.plus(tradeCreditorsNgn);
  const currentAssets = totalCashNgn.plus(receivablesNgn).plus(inventoryNgn).plus(supplierAdvancesNgn);
  const quickAssets = totalCashNgn.plus(receivablesNgn).plus(supplierAdvancesNgn);
  const nwc = currentAssets.minus(currentLiabilities);

  // ---------------- Burn & runway ----------------
  // The lookback is a FIXED six-month window (`trailingStart` = the 1st of the
  // month five months back, so `asOf` is the sixth month). Dividing by
  // `burnRows.length` — the number of months that HAPPENED to record an expense
  // — divided by the smallest possible denominator. A company that spent in only
  // two of the last six months had its monthly burn computed as half of one
  // month's spend plus one month's, and its runway (cash ÷ burn) came out
  // overstated by up to 3x. The divisor is the window, and the months actually
  // observed are still reported so the reader can see the coverage.
  const monthsObserved = burnRows.length;
  const windowMonths = 6;
  const burnTotal = burnRows.reduce((acc, r) => acc.plus(toDecimal(r.total)), new Decimal(0));
  const avgMonthlyOpex = burnTotal.gt(0) ? burnTotal.div(windowMonths) : new Decimal(0);
  const runway = avgMonthlyOpex.gt(0) ? totalCashNgn.div(avgMonthlyOpex) : new Decimal(0);
  const runwayMonths = runway.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1);
  const runwayStatus: LiquidityData['burn']['runwayStatus'] =
    avgMonthlyOpex.lte(0) ? 'no-burn' : runway.lt(3) ? 'critical' : runway.lt(6) ? 'watch' : 'healthy';

  // ---------------- Maturity ladder ----------------
  const ladder: LiquidityData['ladder'] = [
    { window: '0–30 days', payablesNgn: '0.00', receivablesNgn: '0.00', netNgn: '0.00' },
    { window: '31–60 days', payablesNgn: '0.00', receivablesNgn: '0.00', netNgn: '0.00' },
    { window: '61–90 days', payablesNgn: '0.00', receivablesNgn: '0.00', netNgn: '0.00' },
    { window: '90+ days', payablesNgn: '0.00', receivablesNgn: '0.00', netNgn: '0.00' },
  ];
  const ladderAcc = new Map<LadderWindow, { pay: Decimal; rec: Decimal }>(
    ladder.map((l) => [l.window, { pay: new Decimal(0), rec: new Decimal(0) }]),
  );

  const payables: LiquidityData['payables'] = payablePos.positions.map((p) => {
    const daysToDue = p.dueDate ? Math.round((toUtcDay(p.dueDate).getTime() - asOf.getTime()) / 86_400_000) : null;
    const w = windowOf(daysToDue);
    ladderAcc.get(w)!.pay = ladderAcc.get(w)!.pay.plus(p.outstandingNgn);
    return {
      ref: p.payableRef,
      creditor: p.creditorName,
      outstandingNgn: s2(p.outstandingNgn),
      dueDate: p.dueDate ? p.dueDate.toISOString().slice(0, 10) : null,
      daysToDue,
      overdue: p.overdue,
      window: w,
    };
  });
  // Trade creditors are short-dated: placed in the 0–30 day ladder bucket.
  if (tradeCreditorsNgn.gt(0)) {
    ladderAcc.get('0–30 days')!.pay = ladderAcc.get('0–30 days')!.pay.plus(tradeCreditorsNgn);
  }

  // Receivable aging buckets → ladder windows.
  const agingByBucket = new Map<string, Decimal>(receivables.aging.map((a) => [a.bucket, a.amountNgn]));
  for (const [bucket, window] of Object.entries(AGING_TO_WINDOW)) {
    const amount = agingByBucket.get(bucket) ?? new Decimal(0);
    ladderAcc.get(window)!.rec = ladderAcc.get(window)!.rec.plus(amount);
  }

  for (const l of ladder) {
    const acc = ladderAcc.get(l.window)!;
    l.payablesNgn = s2(acc.pay);
    l.receivablesNgn = s2(acc.rec);
    l.netNgn = s2(acc.rec.minus(acc.pay));
  }

  // ---------------- Receivables detail (aging) ----------------
  const customerNames =
    receivables.openReceivables.length > 0
      ? await loadPoCustomers(receivables.openReceivables.map((p) => p.id))
      : new Map<string, string>();
  const receivablesRows = receivables.openReceivables
    .map((p) => ({
      poNumber: p.poNumber,
      customerName: customerNames.get(p.id) ?? '—',
      poDate: p.poDate.toISOString().slice(0, 10),
      currency: p.currency,
      outstanding: s2(p.outstandingInPoCurrency),
      outstandingNgn: s2(p.outstandingNgn),
      ageDays: p.ageDays,
      bucket: p.bucket,
    }))
    .sort((a, b) => b.ageDays - a.ageDays);

  // ---------------- Imprest / petty cash ----------------
  const imprestAccounts = imprestBridge.accounts.map((a) => ({
    code: a.code,
    custodian: a.custodian,
    floatCeilingNgn: s2(toDecimal(a.floatCeilingNgn)),
    fundedNgn: s2(toDecimal(a.disbursedNgn)),
    repaidNgn: s2(toDecimal(a.repaidNgn)),
    balanceNgn: s2(toDecimal(a.cashWithCustodianNgn)),
  }));

  // ---------------- Exceptions ----------------
  const exceptions: LiquidityData['exceptions'] = [];
  if (nwc.lt(0)) {
    exceptions.push({
      code: 'WORKING_CAPITAL_SHORTFALL',
      severity: 'DANGER',
      message:
        `Net working capital is negative (${money(nwc).toFixed(2)} NGN): current liabilities of ` +
        `${money(currentLiabilities).toFixed(2)} NGN exceed cash, receivables and inventory of ` +
        `${money(currentAssets).toFixed(2)} NGN.`,
      href: '/finance/payables',
    });
  }
  if (payablePos.overduePayablesNgn.gt(0)) {
    exceptions.push({
      code: 'PAYABLES_OVERDUE',
      severity: 'WARNING',
      message: `${payablePos.positions.filter((p) => p.overdue).length} corporate payable(s) totaling ` +
        `${money(payablePos.overduePayablesNgn).toFixed(2)} NGN are past their due date.`,
      href: '/finance/payables',
    });
  }
  for (const e of payablePos.exceptions) {
    exceptions.push({ code: e.code, severity: 'WARNING', message: e.message, href: '/finance/payables' });
  }
  for (const e of receivables.exceptions) {
    exceptions.push({ code: e.code, severity: 'WARNING', message: e.message, href: '/sales/receivables' });
  }
  if (runwayStatus === 'critical') {
    exceptions.push({
      code: 'RUNWAY_CRITICAL',
      severity: 'DANGER',
      message: `Cash runway is ${runwayMonths} months at the trailing average monthly OpEx burn of ` +
        `${money(avgMonthlyOpex).toFixed(2)} NGN.`,
      href: '/dashboard/liquidity',
    });
  }

  return {
    asOf: asOf.toISOString().slice(0, 10),
    fx: { closing: closingFx.toFixed(4), closingDate: fxRow.effectiveDate.toISOString().slice(0, 10) },
    cash: { ngnCash: s2(ngnCash), usdCash: s2(usdCash), usdCashNgn: s2(usdCashNgn), totalNgn: s2(totalCashNgn) },
    burn: {
      avgMonthlyOpexNgn: s2(avgMonthlyOpex),
      monthsObserved,
      runwayMonths,
      runwayStatus,
    },
    workingCapital: {
      cashNgn: s2(totalCashNgn),
      receivablesNgn: s2(receivablesNgn),
      inventoryNgn: s2(inventoryNgn),
      supplierAdvancesNgn: s2(supplierAdvancesNgn),
      currentAssetsNgn: s2(currentAssets),
      corporatePayablesNgn: s2(corporatePayablesNgn),
      tradeCreditorsNgn: s2(tradeCreditorsNgn),
      currentLiabilitiesNgn: s2(currentLiabilities),
      netWorkingCapitalNgn: s2(nwc),
    },
    ratios: {
      current: ratioStr(currentAssets, currentLiabilities),
      quick: ratioStr(quickAssets, currentLiabilities),
      cash: ratioStr(totalCashNgn, currentLiabilities),
    },
    ladder,
    payables,
    receivables: receivablesRows,
    imprest: {
      accounts: imprestAccounts,
      fundingNgn: s2(imprestBridge.disbursedNgn),
      repaymentsNgn: s2(imprestBridge.repaidNgn),
      expensesNgn: s2(imprestBridge.expensesNgn),
      availableNgn: s2(imprestBridge.availableNgn),
      overspent: imprestBridge.overspent,
    },
    exceptions,
  };
}

function toUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

async function loadPoCustomers(poIds: string[]): Promise<Map<string, string>> {
  const rows = await db.$queryRawUnsafe<Array<{ id: string; name: string }>>(
    `SELECT po.id, COALESCE(c.company_name, c.buyer_name) AS name
     FROM public.purchase_orders po
     JOIN public.customers c ON c.id = po.customer_id
     WHERE po.id = ANY($1::uuid[])`,
    poIds,
  );
  return new Map(rows.map((r) => [r.id, r.name]));
}
