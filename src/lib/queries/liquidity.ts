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
    accounts: Array<{ code: string; custodian: string; floatCeilingNgn: string; fundedNgn: string; repaidNgn: string; balanceNgn: string }>;
    fundingNgn: string;
    repaymentsNgn: string;
    netFloatNgn: string;
  };

  exceptions: Array<{ code: string; severity: 'DANGER' | 'WARNING' | 'INFO'; message: string; href: string }>;
}

interface BankRow {
  bank_name: string;
  currency: 'NGN' | 'USD';
  closing_balance: string | null;
}

interface ImprestRow {
  account_code: string;
  custodian_name: string;
  float_ceiling_ngn: string;
  funding_ngn: string;
  repaid_ngn: string;
}

type LadderWindow = LiquidityData['ladder'][number]['window'];

function windowOf(daysToDue: number | null): LadderWindow {
  if (daysToDue === null) return '90+ days';
  if (daysToDue > 0) return '0–30 days'; // overdue obligations are due immediately
  const ahead = -daysToDue;
  if (ahead <= 30) return '0–30 days';
  if (ahead <= 60) return '31–60 days';
  if (ahead <= 90) return '61–90 days';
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

  const [bankRows, receivables, payablePos, supplierOverview, costing, burnRows, imprestRows] = await Promise.all([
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
    db.$queryRawUnsafe<ImprestRow[]>(
      `SELECT ia.account_code, ia.custodian_name, ia.float_ceiling_ngn::text AS float_ceiling_ngn,
              COALESCE(SUM(CASE WHEN t.entry_type::text = 'FUNDING' THEN t.amount_ngn ELSE 0 END), 0)::text AS funding_ngn,
              COALESCE(SUM(CASE WHEN t.entry_type::text IN ('WASTE_SALE_REPAYMENT','REPAYMENT_TO_OFFICE') THEN t.amount_ngn ELSE 0 END), 0)::text AS repaid_ngn
       FROM public.imprest_accounts ia
       LEFT JOIN public.imprest_transactions t ON t.imprest_account_id = ia.id AND t.transaction_date <= $1::date
       GROUP BY ia.account_code, ia.custodian_name, ia.float_ceiling_ngn
       ORDER BY ia.account_code`,
      asOf,
    ),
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

  // Current liabilities: obligations due within 90 days plus unpaid trade creditors
  // (supplier deliveries are short-dated obligations with no contractual due date).
  const dueWithin90 = payablePos.positions
    .filter((p) => {
      if (!p.dueDate) return false;
      const daysToDue = Math.round((toUtcDay(p.dueDate).getTime() - asOf.getTime()) / 86_400_000);
      return daysToDue <= 90;
    })
    .reduce((acc, p) => acc.plus(p.outstandingNgn), new Decimal(0));
  const currentLiabilities = dueWithin90.plus(tradeCreditorsNgn);

  const currentAssets = totalCashNgn.plus(receivablesNgn).plus(inventoryNgn);
  const quickAssets = totalCashNgn.plus(receivablesNgn);
  const nwc = currentAssets.minus(currentLiabilities);

  // ---------------- Burn & runway ----------------
  const monthsObserved = burnRows.length;
  const burnTotal = burnRows.reduce((acc, r) => acc.plus(toDecimal(r.total)), new Decimal(0));
  const avgMonthlyOpex = monthsObserved > 0 ? burnTotal.div(monthsObserved) : new Decimal(0);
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
  let funding = new Decimal(0);
  let repaid = new Decimal(0);
  const imprestAccounts = imprestRows.map((r) => {
    const f = toDecimal(r.funding_ngn);
    const rp = toDecimal(r.repaid_ngn);
    funding = funding.plus(f);
    repaid = repaid.plus(rp);
    return {
      code: r.account_code,
      custodian: r.custodian_name,
      floatCeilingNgn: s2(toDecimal(r.float_ceiling_ngn)),
      fundedNgn: s2(f),
      repaidNgn: s2(rp),
      balanceNgn: s2(f.minus(rp)),
    };
  });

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
      fundingNgn: s2(funding),
      repaymentsNgn: s2(repaid),
      netFloatNgn: s2(funding.minus(repaid)),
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
