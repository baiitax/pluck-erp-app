/**
 * ============================================================================
 *  CFO CONTROL CENTER — data assembly (Phase 3, Module B)
 *  ---------------------------------------------------------------------------
 *  Composes the Phase 2 engines into one typed payload for the Control Center.
 *  Every figure is produced by a pure engine or a grouped SQL aggregate — no
 *  per-row loops, no hardcoded demo values, no float arithmetic.
 *
 *  Sub-engines called in parallel:
 *    valuation-engine             → statement, EV bridge, bridge check, monthly
 *    inventory-engine             → physical position (single CTE)
 *    costing-engine               → IAS 2 unit costs per product
 *    receivables-payables-engine  → customer A/R (+ pipeline), corporate payables
 *    supplier-ledger-engine       → advances (asset) vs trade creditors (liab.)
 *    fx-engine                    → closing / average rate (throws if missing)
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import { resolvePeriod, type PeriodBounds, type Season } from '@/lib/period';
import { getValuationPayload } from '@/services/valuation-engine';
import {
  getInventoryPosition,
  type InventoryPosition,
  type ProductStagePosition,
} from '@/services/inventory-engine';
import { getPeriodCosting, type PeriodCosting, type PeriodCostingProductRow } from '@/services/costing-engine';
import {
  getReceivables,
  getCorporatePayablesPosition,
  type ReceivablesResult,
} from '@/services/receivables-payables-engine';
import { getSupplierPositions } from '@/services/supplier-ledger-engine';
import { getClosingFxRate } from '@/services/fx-engine';
import { isTransientDbError } from '@/lib/db-resilience';
import { inventoryClosingNote } from '@/lib/inventory-close-note';
import type { InventoryLedgerProduct, InventoryLedgerStageRow } from '@/lib/serializers';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s2 = (v: Decimal | string | number) => money(v).toFixed(2);
const s3 = (v: Decimal | string | number) => toDecimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);

function toDay(v: Date | string): Date {
  if (v instanceof Date) return utcDay(v);
  const [y, m, d] = v.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

// ---------------------------------------------------------------------------
//  Shape
// ---------------------------------------------------------------------------

export interface ControlCenterException {
  code: string;
  severity: 'DANGER' | 'WARNING' | 'INFO';
  rawSeverity: string;
  message: string;
  href: string;
  entity?: string;
}

export interface ControlCenterData {
  period: { season: Season; year: number; label: string; start: string; lastDay: string; reportingDate: string; /** Today's UTC day: the date the live settlement record is read at. */ today: string };
  fx: { closing: string; average: string; closingDate: string };

  ribbon: {
    periodLabel: string;
    windowLabel: string;
    closingFxLabel: string;
    bridgeTies: boolean;
    /** EV − the bridge's own running total. This is the figure that can be
     *  non-zero; the old assets − liabilities − EV residual cannot. */
    bridgeResidual: string;
    openPoPipelineCount: number;
    bridgeLabel: string;
  };

  chain: {
    rawOpeningKg: string;
    cleanOpeningKg: string;
    wasteOpeningKg: string;
    rawClosingKg: string;
    cleanClosingKg: string;
    wasteClosingKg: string;
    rawPurchasedKg: string;
    rawProcessedKg: string;
    cleanGeneratedKg: string;
    wasteGeneratedKg: string;
    cleanDispatchedKg: string;
    wasteSoldKg: string;
    unaccountedKg: string;
    cleanPlusWasteExceedsRaw: boolean;
    yieldPct: string;
    wastePct: string;
    unaccountedPct: string;
  };

  balanceSheet: {
    cashNgn: string;
    tradeReceivablesNgn: string;
    totalInventoriesNgn: string;
    /** Non-null when inventory is zero AND a physical count on the reporting date explains it. */
    inventoryClosingNote: string | null;
    totalPayablesNgn: string;
    fixedAssetsNgn: string;
    supplierCreditNgn: string;
    corporatePayablesNgn: string;
    tradeCreditorsNgn: string;
    investmentsNgn: string;
    totalAssetsNgn: string;
    netWorkingCapitalNgn: string;
    rawKg: string;
    cleanKg: string;
    wasteKg: string;
  };

  pnl: {
    netExportRevenueNgn: string;
    cogsNgn: string;
    grossProfitNgn: string;
    grossMarginPct: string;
    operatingExpensesNgn: string;
    operatingProfitNgn: string;
    operatingMarginPct: string;
    netProfitNgn: string;
    netMarginPct: string;
  };

  valuation: {
    enterpriseValueNgn: string;
    totalAssetsNgn: string;
    totalLiabilitiesNgn: string;
    residualNgn: string;
    ties: boolean;
  };

  bridge: Array<{
    label: string;
    /** Plain-English ledger name — what the executive sees. */
    source: string;
    /** Physical table/column reference — shown in the tooltip only. */
    sourceRef: string;
    kind: 'ADD' | 'SUBTRACT';
    amountNgn: string;
    runningNgn: string;
  }>;

  incomeStatement: {
    /** NGN-denominated PO value only. */
    revenueNgn: string;
    /** Export sales in NGN: NGN POs + USD POs at the period average FX. */
    exportRevenueNgn: string;
    wasteRevenueNgn: string;
    netExportRevenueNgn: string;
    cogsRawNgn: string;
    cogsConversionNgn: string;
    cogsWasteNrvCreditNgn: string;
    cogsNgn: string;
    grossProfitNgn: string;
    exportLogisticsNgn: string;
    adminOverheadNgn: string;
    /** Carrying value destroyed by unvalued stock-count resets. */
    stockWriteOffNgn: string;
    operatingProfitNgn: string;
    directorDrawNgn: string;
    netProfitNgn: string;
  };

  /** Revenue-support control: is every PO in the period backed by a shipment? */
  revenueSupport: {
    supported: boolean;
    unlinkedDispatchKg: string;
    /** PO value with no shipment behind it, translated at the period average FX. */
    unsupportedRevenueNgn: string;
    unlinkedPoMonths: string[];
    unsupportedPoMonths: string[];
  };

  monthly: Array<{ month: string; label: string; revenueNgn: string; cogsNgn: string; grossProfitNgn: string }>;
  composition: Array<{ name: string; amountNgn: string }>;
  inventoryCompositionByProduct: Array<{ name: string; amountNgn: string }>;

  ledger: InventoryLedgerProduct[];

  customers: Array<{
    customerName: string;
    legacyCode: string;
    currency: 'NGN' | 'USD';
    invoiced: string;
    paid: string;
    outstanding: string;
    outstandingNgn: string;
    oldestPoDate: string;
    openPoCount: number;
  }>;

  pipeline: Array<{
    poNumber: string;
    poDate: string;
    customerName: string;
    currency: 'NGN' | 'USD';
    totalAmount: string;
    totalAmountNgn: string;
  }>;
  pipelineTotalNgn: string;

  suppliers: Array<{
    name: string;
    legacyCode: string;
    cashFundedNgn: string;
    stockDeliveredNgn: string;
    refundsNgn: string;
    netAdvanceNgn: string;
    tradeCreditorNgn: string;
    deliveredKg: string;
  }>;

  payables: Array<{
    kind: 'CORPORATE' | 'TRADE';
    ref: string;
    creditor: string;
    obligationNgn: string;
    /** Settled up to the reporting date (period-end position). */
    settledNgn: string;
    /** Still outstanding at the reporting date. */
    outstandingNgn: string;
    /** Settled from the settlement record as it stands today. */
    settledTodayNgn: string;
    /** Still outstanding today — what is actually owed now. */
    outstandingTodayNgn: string;
    /** Paid after the reporting date, so the period-end figure no longer stands. */
    settledAfterReportingNgn: string;
    dueDate: string | null;
    daysPastDue: number | null;
    overdue: boolean;
  }>;
  payableTotals: {
    corporateNgn: string;
    tradeCreditorNgn: string;
    totalNgn: string;
    overdueNgn: string;
    /** Corporate payables still unpaid today. */
    corporateTodayNgn: string;
    overdueTodayNgn: string;
    /** Paid since the reporting date. */
    settledAfterReportingNgn: string;
  };

  banks: Array<{
    bankName: string;
    accountNumber: string;
    currency: 'NGN' | 'USD';
    closingBalance: string;
    weekEnding: string | null;
    closingNgn: string;
  }>;
  bankTotals: { ngnAccountNgn: string; usdAccountUsd: string; totalNgn: string };

  exceptions: ControlCenterException[];
}

// ---------------------------------------------------------------------------
//  Exception routing table
// ---------------------------------------------------------------------------

const EXCEPTION_ROUTES: Array<{ match: RegExp; href: string }> = [
  { match: /NEGATIVE_STOCK|NEGATIVE_WASTE|OPENING_NEGATIVE|RECONCILIATION|MASS_BALANCE/i, href: '/inventory/reconciliation' },
  { match: /BOOKS_RESET/i, href: '/inventory/reconciliation' },
  { match: /DISPATCH/i, href: '/logistics/dispatches' },
  { match: /OVER_PAYMENT/i, href: '/sales/customer-payments' },
  { match: /PAYABLE|MATURITY/i, href: '/finance/payables' },
  { match: /FX/i, href: '/treasury/fx-rates' },
  { match: /WORKING_CAPITAL|LIQUIDITY/i, href: '/dashboard/liquidity' },
];

export function exceptionHref(code: string): string {
  const hit = EXCEPTION_ROUTES.find((r) => r.match.test(code));
  return hit?.href ?? '/';
}

export function severityBand(raw: string): 'DANGER' | 'WARNING' | 'INFO' {
  if (raw === 'CRITICAL' || raw === 'HIGH') return 'DANGER';
  if (raw === 'MEDIUM') return 'WARNING';
  return 'INFO';
}

// ---------------------------------------------------------------------------
//  Ledger builder (pure: position + costing → DTO rows)
// ---------------------------------------------------------------------------

function stageRow(
  product: ProductStagePosition,
  stage: 'RAW' | 'CLEAN' | 'WASTE',
  openingKg: Decimal,
  inflowKg: Decimal,
  outflowKg: Decimal,
  closingKg: Decimal,
  unitCost: Decimal,
  carryingValue: Decimal,
  inflowCaption: string,
  outflowCaption: string,
): InventoryLedgerStageRow {
  const deficit = closingKg.lt(0);
  const controlStatus = deficit
    ? 'Deficit Exception'
    : stage === 'WASTE'
      ? 'NRV Basis'
      : product.exceptions.some((e) => e.severity === 'HIGH' || e.severity === 'CRITICAL') && stage === 'RAW'
        ? 'Control Review'
        : 'Reconciled';

  return {
    key: `${product.productId}:${stage}`,
    productId: product.productId,
    productName: product.name,
    legacyCode: product.legacyCode,
    stage,
    openingKg: s3(openingKg),
    openingDisplay: kgDisplay(openingKg),
    inflowKg: s3(inflowKg),
    inflowDisplay: kgDisplay(inflowKg),
    inflowCaption,
    outflowKg: s3(outflowKg),
    outflowDisplay: kgDisplay(outflowKg),
    outflowCaption,
    closingKg: s3(closingKg),
    closingDisplay: kgDisplay(closingKg),
    unitCostNgnPerKg: unitCost.toFixed(4),
    unitCostDisplay: unitCost.toFixed(2),
    carryingValueNgn: s2(carryingValue),
    carryingValueDisplay: moneyDisplay(carryingValue),
    controlStatus,
    controlTone: deficit ? 'danger' : stage === 'WASTE' ? 'ok' : 'ok',
  };
}

function kgDisplay(v: Decimal): string {
  const rounded = v.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
  const neg = rounded.isNegative();
  const [int, frac] = rounded.abs().toFixed(3).split('.');
  const grouped = (int ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${grouped}.${frac ?? '000'}`;
}

function moneyDisplay(v: Decimal): string {
  const rounded = money(v);
  const neg = rounded.isNegative();
  const [int, frac] = rounded.abs().toFixed(2).split('.');
  const grouped = (int ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}₦${grouped}.${frac ?? '00'}`;
}

export function buildInventoryLedger(
  position: InventoryPosition,
  costing: PeriodCosting,
): InventoryLedgerProduct[] {
  const costingBy = new Map<string, PeriodCostingProductRow>(costing.products.map((p) => [p.productId, p]));

  return position.products.map((p) => {
    const c = costingBy.get(p.productId);

    // Signed reconciliation adjustments are split into the inflow/outflow legs
    // by sign — the closing balance is never clamped.
    const positive = (v: Decimal) => (v.gt(0) ? v : new Decimal(0));
    const negative = (v: Decimal) => (v.lt(0) ? v.negated() : new Decimal(0));

    // RAW
    const rawIn = p.rawPurchasedKg.plus(positive(p.rawAdjustmentKg));
    const rawOut = p.rawUsedKg.plus(negative(p.rawAdjustmentKg));
    const rawRow = stageRow(
      p, 'RAW',
      p.rawOpeningKg, rawIn, rawOut, p.rawClosingKg,
      c?.rawAvcoPerKg ?? new Decimal(0),
      c?.closingRawValueNgn ?? new Decimal(0),
      'Purchased (stock_purchases)',
      'Processed (daily_cleaning_logs)',
    );

    // CLEAN — transfers and adjustments fold into the in/out legs so the row ties exactly
    const transferIn = positive(p.cleanTransferNetKg);
    const transferOut = negative(p.cleanTransferNetKg);
    const cleanIn = p.cleanGeneratedKg.plus(transferIn).plus(positive(p.cleanAdjustmentKg));
    const cleanOut = p.cleanDispatchedKg.plus(transferOut).plus(negative(p.cleanAdjustmentKg));
    const cleanRow = stageRow(
      p, 'CLEAN',
      p.cleanOpeningKg, cleanIn, cleanOut, p.cleanClosingKg,
      c?.cleanUnitCostPerKg ?? new Decimal(0),
      c?.closingCleanValueNgn ?? new Decimal(0),
      `Generated${transferIn.gt(0) ? ' + transfers in' : ''}${p.cleanAdjustmentKg.gt(0) ? ' + adjustment' : ''}`,
      `Dispatched${transferOut.gt(0) ? ' + transfers out' : ''}${p.cleanAdjustmentKg.lt(0) ? ' + adjustment' : ''}`,
    );

    // WASTE
    const wasteIn = p.wasteGeneratedKg.plus(positive(p.wasteAdjustmentKg));
    const wasteOut = p.wasteSoldKg.plus(negative(p.wasteAdjustmentKg));
    const wasteRow = stageRow(
      p, 'WASTE',
      p.wasteOpeningKg, wasteIn, wasteOut, p.wasteClosingKg,
      c?.wasteNrvPerKg ?? new Decimal(0),
      c?.closingWasteValueNgn ?? new Decimal(0),
      'Generated by-products (8 grades)',
      'Sold (waste_sales)',
    );

    return {
      productId: p.productId,
      legacyCode: p.legacyCode,
      productName: p.name,
      yieldPct: p.yieldPct,
      wastePct: p.wastePct,
      unaccountedPct: p.unaccountedPct,
      stages: [rawRow, cleanRow, wasteRow],
      hasException: p.exceptions.some((e) => e.severity === 'CRITICAL' || e.severity === 'HIGH'),
    };
  });
}

// ---------------------------------------------------------------------------
//  Main loader
// ---------------------------------------------------------------------------

interface CustomerLookupRow {
  id: string;
  company_name: string | null;
  buyer_name: string;
  legacy_customer_code: string | null;
}

interface BankRow {
  bank_name: string;
  account_number: string;
  currency: 'NGN' | 'USD';
  closing_balance: string | null;
  week_ending: Date | string | null;
}

export async function getControlCenterData(
  season: Season,
  year: number,
  now = new Date(),
): Promise<ControlCenterData> {
  const period: PeriodBounds = resolvePeriod(season, year, now);
  const start = utcDay(period.start);
  const end = utcDay(period.end);
  const reportingDate = utcDay(period.reportingDate);
  const lastDay = utcDay(period.lastDay);

  const closingFxRow = await getClosingFxRate(reportingDate);
  const closingFx = toDecimal(closingFxRow.rateNgnPerUsd);

  const [
    payload,
    position,
    costing,
    receivables,
    payablesPosition,
    payablesNow,
    supplierOverview,
    bankRows,
    closeCountRows,
    payableTxnRows,
    writtenOffRows,
  ] = await Promise.all([
    getValuationPayload(start, end, reportingDate, { season, label: period.label }),
    getInventoryPosition(start, end),
    getPeriodCosting(start, end),
    getReceivables(reportingDate, closingFx, { onOrBefore: reportingDate }),
    getCorporatePayablesPosition(reportingDate),
    // The same schedule struck at today's settlement record: a payable settled
    // after the reporting date is still open on paper for the period end, but
    // the owner needs to see that nothing is owed on it now.
    getCorporatePayablesPosition(utcDay(now)),
    getSupplierPositions(reportingDate),
    // Latest weekly closing balance per active account, as of reporting date.
    db.$queryRawUnsafe<BankRow[]>(
      `SELECT b.bank_name, b.account_number, b.currency::text AS currency,
              cb.closing_balance::text AS closing_balance, cb.week_ending
       FROM public.bank_accounts b
       LEFT JOIN LATERAL (
         SELECT x.closing_balance, x.week_ending
         FROM public.bank_closing_balances x
         WHERE x.bank_account_id = b.id AND x.week_ending <= $1::date
         ORDER BY x.week_ending DESC
         LIMIT 1
       ) cb ON TRUE
       WHERE b.is_active = TRUE
       ORDER BY b.currency, b.bank_name`,
      reportingDate,
    ),
    // Cash funded vs refunded per supplier — one grouped query.
    // Evidence for a zero inventory line: POSTED counts dated the reporting date.
    db.$queryRawUnsafe<Array<{ count: number; net_kg: string }>>(
      `SELECT COUNT(*)::int AS count,
              COALESCE(SUM(r.adjustment_qty_kg), 0)::text AS net_kg
       FROM public.stock_reconciliations r
       WHERE r.status = 'POSTED'
         AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) = $1::date`,
      reportingDate,
    ),
    db.$queryRawUnsafe<Array<{ supplier_id: string; disbursed: string; refunded: string }>>(
      `SELECT supplier_id,
              COALESCE(SUM(CASE WHEN entry_type = 'DISBURSEMENT' THEN amount_ngn ELSE 0 END), 0)::text AS disbursed,
              COALESCE(SUM(CASE WHEN entry_type = 'REFUND' THEN ABS(amount_ngn) ELSE 0 END), 0)::text AS refunded
       FROM public.supplier_advances
       WHERE transaction_date <= $1::date
       GROUP BY supplier_id`,
      reportingDate,
    ),
    // Written-off / cancelled payables: a row that vanishes from today's
    // position because it was WRITTEN_OFF is NOT the same as one that was
    // paid. Without this the schedule reported the whole obligation as
    // "settled after period", inflating the paid figure.
    db.$queryRawUnsafe<Array<{ payable_ref: string; status: string }>>(
      `SELECT payable_ref, status::text AS status FROM public.corporate_payables
       WHERE status IN ('WRITTEN_OFF','CANCELLED')`,
    ),
  ]);

  const customerLookup = await loadCustomerLookup(receivables);

  // ---------------- Physical movement chain ----------------
  const tot = {
    rawPurchased: position.products.reduce((a, p) => a.plus(p.rawPurchasedKg), new Decimal(0)),
    rawUsed: position.products.reduce((a, p) => a.plus(p.rawUsedKg), new Decimal(0)),
    cleanGen: position.products.reduce((a, p) => a.plus(p.cleanGeneratedKg), new Decimal(0)),
    wasteGen: position.products.reduce((a, p) => a.plus(p.wasteGeneratedKg), new Decimal(0)),
    cleanDisp: position.products.reduce((a, p) => a.plus(p.cleanDispatchedKg), new Decimal(0)),
    wasteSold: position.products.reduce((a, p) => a.plus(p.wasteSoldKg), new Decimal(0)),
    unaccounted: position.products.reduce((a, p) => a.plus(p.unaccountedKg), new Decimal(0)),
  };

  const yieldPct = tot.rawUsed.gt(0) ? tot.cleanGen.div(tot.rawUsed).times(100) : new Decimal(0);
  const wastePct = tot.rawUsed.gt(0) ? tot.wasteGen.div(tot.rawUsed).times(100) : new Decimal(0);
  const unaccountedPct = tot.rawUsed.gt(0)
    ? new Decimal(100).minus(yieldPct).minus(wastePct)
    : new Decimal(0);
  const overExplained = tot.cleanGen.plus(tot.wasteGen).gt(tot.rawUsed);

  // ---------------- Ledger ----------------
  const ledger = buildInventoryLedger(position, costing);

  // ---------------- Inventory composition by product (value) ----------------
  // Label by product NAME, not the legacy code — "Plck-Prd-0001" means nothing
  // to a reader, and every consumer of this series is a human-facing chart.
  const inventoryCompositionByProduct = costing.products
    .map((p) => ({
      name: p.name,
      amountNgn: s2(
        p.closingRawValueNgn.plus(p.closingCleanValueNgn).plus(p.closingWasteValueNgn),
      ),
    }))
    .filter((r) => toDecimal(r.amountNgn).gt(0));

  const composition = [
    { name: 'Raw (AVCO)', amountNgn: s2(payload.balanceSheet.inventories.rawValueNgn) },
    { name: 'Clean (IAS 2 cost)', amountNgn: s2(payload.balanceSheet.inventories.cleanValueNgn) },
    { name: 'Waste (NRV)', amountNgn: s2(payload.balanceSheet.inventories.wasteValueNgn) },
  ].filter((r) => toDecimal(r.amountNgn).gt(0));

  // ---------------- Customer receivables (grouped from engine positions) ----------------
  interface CustAcc {
    customerName: string;
    legacyCode: string;
    currency: 'NGN' | 'USD';
    invoiced: Decimal;
    paid: Decimal;
    outstanding: Decimal;
    outstandingNgn: Decimal;
    oldestPoDate: Date;
    openPoCount: number;
  }
  const custAcc = new Map<string, CustAcc>();
  for (const po of receivables.openReceivables) {
    const info = customerLookup.get(po.id);
    const key = `${info?.customerId ?? po.id}::${po.currency}`;
    const prev = custAcc.get(key);
    if (prev) {
      prev.invoiced = prev.invoiced.plus(po.totalAmount);
      prev.paid = prev.paid.plus(po.receivedInPoCurrency);
      prev.outstanding = prev.outstanding.plus(po.outstandingInPoCurrency);
      prev.outstandingNgn = prev.outstandingNgn.plus(po.outstandingNgn);
      prev.openPoCount += 1;
      if (po.poDate < prev.oldestPoDate) prev.oldestPoDate = po.poDate;
    } else {
      custAcc.set(key, {
        customerName: info?.name ?? 'Unknown customer',
        legacyCode: info?.code ?? '—',
        currency: po.currency,
        invoiced: po.totalAmount,
        paid: po.receivedInPoCurrency,
        outstanding: po.outstandingInPoCurrency,
        outstandingNgn: po.outstandingNgn,
        oldestPoDate: po.poDate,
        openPoCount: 1,
      });
    }
  }
  const customers = [...custAcc.values()]
    .sort((a, b) => b.outstandingNgn.comparedTo(a.outstandingNgn))
    .map((c) => ({
      customerName: c.customerName,
      legacyCode: c.legacyCode,
      currency: c.currency,
      invoiced: s2(c.invoiced),
      paid: s2(c.paid),
      outstanding: s2(c.outstanding),
      outstandingNgn: s2(c.outstandingNgn),
      oldestPoDate: c.oldestPoDate.toISOString().slice(0, 10),
      openPoCount: c.openPoCount,
    }));

  const pipeline = receivables.poPipeline
    .map((p) => {
      const info = customerLookup.get(p.id);
      return {
        poNumber: p.poNumber,
        poDate: p.poDate.toISOString().slice(0, 10),
        customerName: info?.name ?? 'Unknown customer',
        currency: p.currency,
        totalAmount: s2(p.totalAmount),
        totalAmountNgn: s2(p.totalAmountNgn),
      };
    })
    .sort((a, b) => toDecimal(b.totalAmountNgn).comparedTo(toDecimal(a.totalAmountNgn)));

  // ---------------- Suppliers ----------------
  const txnBy = new Map<string, { disbursed: Decimal; refunded: Decimal }>();
  for (const r of payableTxnRows as unknown as Array<{ supplier_id: string; disbursed: string; refunded: string }>) {
    txnBy.set(r.supplier_id, { disbursed: toDecimal(r.disbursed), refunded: toDecimal(r.refunded) });
  }
  // Only suppliers that were actually given credit. `credit_sheet` is the legacy
  // book of cash advanced to buying agents, and it is the sole source of
  // `supplier_advances` — so a supplier with no advance row never received
  // credit. Those are unfunded one-off deliveries, not credit lines, and they
  // were padding this table with rows whose Funded / Refunds columns were zero.
  const suppliers = supplierOverview.suppliers
    .filter((s) => txnBy.has(s.supplierId))
    .filter((s) => !s.totalAdvancesNetNgn.isZero() || !s.totalDeliveredNgn.isZero())
    .sort((a, b) =>
      b.prepaidAdvanceNgn.plus(b.totalDeliveredNgn).comparedTo(a.prepaidAdvanceNgn.plus(a.totalDeliveredNgn)),
    )
    .map((s) => {
      const txn = txnBy.get(s.supplierId);
      return {
        name: s.name,
        legacyCode: s.legacyCode ?? '—',
        cashFundedNgn: s2(txn?.disbursed ?? new Decimal(0)),
        stockDeliveredNgn: s2(s.totalDeliveredNgn),
        refundsNgn: s2(txn?.refunded ?? new Decimal(0)),
        netAdvanceNgn: s2(s.prepaidAdvanceNgn),
        tradeCreditorNgn: s2(s.tradeCreditorNgn),
        deliveredKg: s3(s.totalDeliveredKg),
      };
    });

  // ---------------- Liability schedule ----------------
  const todayByRef = new Map(payablesNow.positions.map((p) => [p.payableRef, p]));
  const writtenOffRefs = new Map(writtenOffRows.map((r) => [r.payable_ref, r.status]));
  const seenPayables = new Set<string>();
  const payableRowFor = (p: (typeof payablesPosition.positions)[number]) => {
    seenPayables.add(p.payableRef);
    const now = todayByRef.get(p.payableRef);
    // A payable missing from today's position is no longer carrying a balance.
    // Two very different reasons, and the schedule must not conflate them:
    //   • settled after the reporting date  → cash left the bank; count it.
    //   • WRITTEN_OFF / CANCELLED           → no cash left the bank; the
    //     obligation was extinguished on paper. Counting that as "paid after
    //     period" overstated the paid figure by the whole written-off balance.
    const goneByWriteOff = !now && writtenOffRefs.has(p.payableRef);
    const settledToday = goneByWriteOff
      ? p.settledNgn
      : now
        ? now.settledNgn
        : p.totalObligationNgn;
    const outstandingToday = goneByWriteOff
      ? new Decimal(0)
      : now
        ? now.outstandingNgn
        : new Decimal(0);
    return {
      kind: 'CORPORATE' as const,
      ref: p.payableRef,
      creditor: p.creditorName,
      obligationNgn: s2(p.totalObligationNgn),
      settledNgn: s2(p.settledNgn),
      outstandingNgn: s2(p.outstandingNgn),
      settledTodayNgn: s2(settledToday),
      outstandingTodayNgn: s2(outstandingToday),
      // Floor at zero: an over-settlement is reported as its own exception and
      // must never read as a negative "paid since".
      settledAfterReportingNgn: s2(Decimal.max(new Decimal(0), settledToday.minus(p.settledNgn))),
      dueDate: p.dueDate ? p.dueDate.toISOString().slice(0, 10) : null,
      daysPastDue: p.dueDate ? p.daysPastDue : null,
      overdue: p.overdue,
    };
  };

  const payableRows: ControlCenterData['payables'] = payablesPosition.positions.map(payableRowFor);
  // A payable that only became open after the reporting date still belongs on
  // the schedule, with nothing in the period-end column.
  for (const p of payablesNow.positions) {
    if (seenPayables.has(p.payableRef)) continue;
    payableRows.push({
      kind: 'CORPORATE' as const,
      ref: p.payableRef,
      creditor: p.creditorName,
      obligationNgn: s2(p.totalObligationNgn),
      settledNgn: '0.00',
      outstandingNgn: '0.00',
      settledTodayNgn: s2(p.settledNgn),
      outstandingTodayNgn: s2(p.outstandingNgn),
      settledAfterReportingNgn: s2(p.settledNgn),
      dueDate: p.dueDate ? p.dueDate.toISOString().slice(0, 10) : null,
      daysPastDue: p.dueDate ? p.daysPastDue : null,
      overdue: p.overdue,
    });
  }

  // Outstanding corporate payables only. Suppliers are deliberately NOT listed
  // here: a supplier's unfunded delivery is a trade creditor, it has no payable
  // date and no settled/outstanding split, so mixing it into a payables schedule
  // made the "due date" column meaningless. Trade creditors keep their own home
  // in the supplier-credit table and in `balanceSheet.tradeCreditorsNgn`.
  // `computeCorporatePayables` already drops CANCELLED / WRITTEN_OFF rows and
  // anything with nothing outstanding.
  const largestOpen = (r: ControlCenterData['payables'][number]) =>
    Decimal.max(toDecimal(r.outstandingNgn), toDecimal(r.outstandingTodayNgn));
  const payables = payableRows.sort((a, b) => largestOpen(b).comparedTo(largestOpen(a)));

  // ---------------- Banks ----------------
  let ngnAccountNgn = new Decimal(0);
  let usdAccountUsd = new Decimal(0);
  const banks = bankRows.map((b) => {
    const bal = toDecimal(b.closing_balance ?? '0');
    if (b.currency === 'USD') usdAccountUsd = usdAccountUsd.plus(bal);
    else ngnAccountNgn = ngnAccountNgn.plus(bal);
    const closingNgn = b.currency === 'USD' ? usdToNgn(bal, closingFx) : bal;
    return {
      bankName: b.bank_name,
      accountNumber: b.account_number,
      currency: b.currency,
      closingBalance: s2(bal),
      weekEnding: b.week_ending ? toDay(b.week_ending).toISOString().slice(0, 10) : null,
      closingNgn: s2(closingNgn),
    };
  });
  const bankTotalNgn = ngnAccountNgn.plus(usdToNgn(usdAccountUsd, closingFx));

  // ---------------- Exceptions ----------------
  const exceptions: ControlCenterException[] = payload.exceptions.map((e) => ({
    code: e.code,
    severity: severityBand(e.severity),
    rawSeverity: e.severity,
    message: e.message,
    href: exceptionHref(e.code),
  }));
  if (payload.balanceSheet.netWorkingCapitalNgn.lt(0)) {
    exceptions.push({
      code: 'WORKING_CAPITAL_SHORTFALL',
      severity: 'WARNING',
      rawSeverity: 'MEDIUM',
      message:
        `Net working capital is negative (${payload.balanceSheet.netWorkingCapitalNgn.toFixed(2)} NGN): ` +
        'current payables and trade creditors exceed cash, receivables, advances and inventories.',
      href: '/dashboard/liquidity',
    });
  }
  if (!payload.bridgeCheck.ties) {
    // The residual between totalAssets − totalLiabilities and EV is zero by
    // definition; what can and does fail is the bridge's own running total
    // when a step is dropped, duplicated or mis-signed. Report that gap.
    exceptions.push({
      code: 'VALUATION_BRIDGE_VARIANCE',
      severity: 'DANGER',
      rawSeverity: 'CRITICAL',
      message:
        `Asset-backed valuation bridge does not tie: EV ${payload.bridgeCheck.enterpriseValueNgn.toFixed(2)} NGN ` +
        `vs bridge total (gap ${payload.bridgeCheck.bridgeGapNgn.toFixed(2)} NGN, residual ${payload.bridgeCheck.residualNgn.toFixed(2)} NGN).`,
      href: '/',
    });
  }

  // Stale closing FX: the rate used to revalue USD balances was set long
  // before the reporting date. Season 2026 closed 31 Oct on a rate dated
  // 18 Apr — 196 days earlier — with no signal on the page.
  const fxAgeDays = Math.round((reportingDate.getTime() - utcDay(closingFxRow.effectiveDate).getTime()) / 86400_000);
  if (fxAgeDays > 14) {
    exceptions.push({
      code: 'STALE_CLOSING_FX',
      severity: 'WARNING',
      rawSeverity: 'MEDIUM',
      message:
        `The closing FX rate (₦${closingFx.toFixed(2)}/USD) was set ${closingFxRow.effectiveDate.toISOString().slice(0, 10)} — ` +
        `${fxAgeDays} days before the ${reportingDate.toISOString().slice(0, 10)} reporting date. ` +
        'USD receivables and bank balances are revalued at it.',
      href: '/treasury/fx-rates',
    });
  }

  // ---------------- Bridge with source labels ----------------
  // The label under each bridge line is read by a Director, so it names the
  // LEDGER in plain English. The physical table names are kept in the
  // `sourceRef` field for the tooltip — printing `fixed_assets.net_book_value_ngn`
  // under every line made a board pack read like a schema dump.
  const bridgeSources: Record<string, { label: string; ref: string }> = {
    'Fixed Assets (NBV)': { label: 'Fixed asset register', ref: 'fixed_assets.net_book_value_ngn' },
    'Inventories': { label: 'Stock ledger (purchases → cleaning → waste)', ref: 'stock_purchases · daily_cleaning_logs · waste_sales (IAS 2)' },
    'Supplier Credit (Advances)': { label: 'Supplier advances less prepaid deliveries', ref: 'supplier_advances − stock_purchases (prepaid)' },
    'Bank Balances': { label: 'Latest weekly bank statements at closing FX', ref: 'bank_closing_balances (latest weekly) @ closing FX' },
    'Trade Receivables': { label: 'Approved POs less customer payments', ref: 'purchase_orders − customer_payments (approved)' },
    'Investments': { label: 'Investment register at closing FX', ref: 'investments.current_value @ closing FX' },
    'Corporate Payables': { label: 'Corporate payables less settlements', ref: 'corporate_payables − payable_settlements' },
    'Trade Creditors': { label: 'Supplier deliveries in excess of advances', ref: 'suppliers: deliveries in excess of advances' },
  };

  const is = payload.incomeStatement;
  const opex = is.exportLogisticsNgn.plus(is.adminOverheadNgn);
  const grossMargin = is.netExportRevenueNgn.gt(0) ? is.grossProfitNgn.div(is.netExportRevenueNgn).times(100) : new Decimal(0);
  const opMargin = is.netExportRevenueNgn.gt(0) ? is.operatingProfitNgn.div(is.netExportRevenueNgn).times(100) : new Decimal(0);
  const netMargin = is.netExportRevenueNgn.gt(0) ? is.netProfitNgn.div(is.netExportRevenueNgn).times(100) : new Decimal(0);
  const pctStr = (v: Decimal) => `${v.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)}%`;

  const fmtDay = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

  return {
    period: {
      season,
      year,
      label: period.label,
      start: start.toISOString().slice(0, 10),
      lastDay: lastDay.toISOString().slice(0, 10),
      reportingDate: reportingDate.toISOString().slice(0, 10),
      today: utcDay(now).toISOString().slice(0, 10),
    },
    fx: {
      closing: closingFx.toFixed(4),
      average: payload.fx.average.toFixed(4),
      closingDate: closingFxRow.effectiveDate.toISOString().slice(0, 10),
    },
    ribbon: {
      periodLabel: period.label,
      windowLabel: `${fmtDay(start)} — ${fmtDay(lastDay)}`,
      closingFxLabel: `₦${closingFx.toFixed(2)} / USD`,
      bridgeTies: payload.bridgeCheck.ties,
      bridgeResidual: payload.bridgeCheck.bridgeGapNgn.abs().toFixed(2),
      openPoPipelineCount: receivables.poPipeline.length,
      bridgeLabel: payload.bridgeCheck.ties ? 'Bridge ties to EV' : 'Bridge off EV',
    },
    chain: {
      rawOpeningKg: s3(position.totals.rawOpeningKg),
      cleanOpeningKg: s3(position.totals.cleanOpeningKg),
      wasteOpeningKg: s3(position.totals.wasteOpeningKg),
      rawClosingKg: s3(position.totals.rawClosingKg),
      cleanClosingKg: s3(position.totals.cleanClosingKg),
      wasteClosingKg: s3(position.totals.wasteClosingKg),
      rawPurchasedKg: s3(tot.rawPurchased),
      rawProcessedKg: s3(tot.rawUsed),
      cleanGeneratedKg: s3(tot.cleanGen),
      wasteGeneratedKg: s3(tot.wasteGen),
      cleanDispatchedKg: s3(tot.cleanDisp),
      wasteSoldKg: s3(tot.wasteSold),
      unaccountedKg: s3(tot.unaccounted),
      cleanPlusWasteExceedsRaw: overExplained,
      yieldPct: pctStr(yieldPct),
      wastePct: pctStr(wastePct),
      unaccountedPct: pctStr(unaccountedPct),
    },
    balanceSheet: {
      cashNgn: s2(payload.balanceSheet.bankBalancesNgn),
      tradeReceivablesNgn: s2(payload.balanceSheet.tradeReceivablesNgn),
      totalInventoriesNgn: s2(payload.balanceSheet.inventories.totalNgn),
      inventoryClosingNote: inventoryClosingNote({
        totalNgn: s2(payload.balanceSheet.inventories.totalNgn),
        countOnReportingDate: closeCountRows[0]?.count ?? 0,
        netKgOnReportingDate: closeCountRows[0]?.net_kg ?? '0',
        reportingDateLabel: reportingDate.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }),
      }),
      totalPayablesNgn: s2(payload.balanceSheet.totalPayablesNgn),
      fixedAssetsNgn: s2(payload.balanceSheet.fixedAssetsNgn),
      supplierCreditNgn: s2(payload.balanceSheet.supplierAdvancesNgn),
      corporatePayablesNgn: s2(payload.balanceSheet.corporatePayablesNgn),
      tradeCreditorsNgn: s2(payload.balanceSheet.tradeCreditorsNgn),
      investmentsNgn: s2(payload.balanceSheet.investmentsNgn),
      totalAssetsNgn: s2(payload.balanceSheet.totalAssetsNgn),
      netWorkingCapitalNgn: s2(payload.balanceSheet.netWorkingCapitalNgn),
      rawKg: s3(payload.balanceSheet.inventories.rawKg),
      cleanKg: s3(payload.balanceSheet.inventories.cleanKg),
      wasteKg: s3(payload.balanceSheet.inventories.wasteKg),
    },
    pnl: {
      netExportRevenueNgn: s2(is.netExportRevenueNgn),
      cogsNgn: s2(is.cogsNgn),
      grossProfitNgn: s2(is.grossProfitNgn),
      grossMarginPct: pctStr(grossMargin),
      operatingExpensesNgn: s2(opex),
      operatingProfitNgn: s2(is.operatingProfitNgn),
      operatingMarginPct: pctStr(opMargin),
      netProfitNgn: s2(is.netProfitNgn),
      netMarginPct: pctStr(netMargin),
    },
    valuation: {
      enterpriseValueNgn: s2(payload.valuation.enterpriseValueNgn),
      totalAssetsNgn: s2(payload.valuation.totalAssetsNgn),
      totalLiabilitiesNgn: s2(payload.valuation.totalLiabilitiesNgn),
      residualNgn: payload.bridgeCheck.bridgeGapNgn.abs().toFixed(2),
      ties: payload.bridgeCheck.ties,
    },
    bridge: payload.bridge.map((s) => ({
      label: s.label,
      source: bridgeSources[s.label]?.label ?? 'Ledger',
      sourceRef: bridgeSources[s.label]?.ref ?? '',
      kind: s.kind,
      amountNgn: s2(s.amountNgn),
      runningNgn: s2(s.runningNgn),
    })),
    incomeStatement: {
      revenueNgn: s2(is.revenueNgn),
      exportRevenueNgn: s2(is.exportRevenueNgn),
      wasteRevenueNgn: s2(is.wasteRevenueNgn),
      netExportRevenueNgn: s2(is.netExportRevenueNgn),
      cogsRawNgn: s2(is.cogsRawNgn),
      cogsConversionNgn: s2(is.cogsConversionNgn),
      cogsWasteNrvCreditNgn: s2(is.cogsWasteNrvCreditNgn),
      cogsNgn: s2(is.cogsNgn),
      grossProfitNgn: s2(is.grossProfitNgn),
      exportLogisticsNgn: s2(is.exportLogisticsNgn),
      adminOverheadNgn: s2(is.adminOverheadNgn),
      stockWriteOffNgn: s2(is.stockWriteOffNgn),
      operatingProfitNgn: s2(is.operatingProfitNgn),
      directorDrawNgn: s2(is.directorDrawNgn),
      netProfitNgn: s2(is.netProfitNgn),
    },
    revenueSupport: {
      supported: is.revenueSupported,
      unlinkedDispatchKg: s3(costing.unlinkedDispatchKg),
      // The engine reports the unsupported PO value in its contract currency
      // (all USD in season 2026); translate it with the same period average FX
      // the revenue line uses so the two are comparable.
      unsupportedRevenueNgn: s2(usdToNgn(is.unsupportedRevenueAmount, payload.fx.average)),
      unlinkedPoMonths: costing.unlinkedPoMonths,
      unsupportedPoMonths: costing.unsupportedPoMonths,
    },
    monthly: payload.monthly.map((m) => ({
      month: m.month,
      label: m.label,
      revenueNgn: s2(m.revenueNgn),
      cogsNgn: s2(m.cogsNgn),
      grossProfitNgn: s2(m.grossProfitNgn),
    })),
    composition,
    inventoryCompositionByProduct,
    ledger,
    customers,
    pipeline,
    pipelineTotalNgn: s2(receivables.pipelineTotalNgn),
    suppliers,
    payables,
    payableTotals: {
      corporateNgn: s2(payablesPosition.totalOutstandingNgn),
      corporateTodayNgn: s2(payablesNow.totalOutstandingNgn),
      overdueTodayNgn: s2(payablesNow.overduePayablesNgn),
      settledAfterReportingNgn: s2(
        payableRows.reduce((acc, r) => acc.plus(toDecimal(r.settledAfterReportingNgn)), new Decimal(0)),
      ),
      tradeCreditorNgn: s2(supplierOverview.totals.tradeCreditorNgn),
      totalNgn: s2(payablesPosition.totalOutstandingNgn.plus(supplierOverview.totals.tradeCreditorNgn)),
      overdueNgn: s2(payablesPosition.overduePayablesNgn),
    },
    banks,
    bankTotals: {
      ngnAccountNgn: s2(ngnAccountNgn),
      usdAccountUsd: s2(usdAccountUsd),
      totalNgn: s2(bankTotalNgn),
    },
    exceptions,
  };
}

async function loadCustomerLookup(
  receivables: ReceivablesResult,
): Promise<Map<string, { customerId: string; name: string; code: string }>> {
  const ids = [...new Set([...receivables.openReceivables.map((p) => p.id), ...receivables.poPipeline.map((p) => p.id)])];
  if (ids.length === 0) return new Map();

  const rows = await db.$queryRawUnsafe<Array<CustomerLookupRow & { po_id: string }>>(
    `SELECT po.id AS po_id, c.id, c.company_name, c.buyer_name, c.legacy_customer_code
     FROM public.purchase_orders po
     JOIN public.customers c ON c.id = po.customer_id
     WHERE po.id = ANY($1::uuid[])`,
    ids,
  );

  const map = new Map<string, { customerId: string; name: string; code: string }>();
  for (const r of rows) {
    map.set(r.po_id, {
      customerId: r.id,
      name: r.company_name ?? r.buyer_name,
      code: r.legacy_customer_code ?? '—',
    });
  }
  return map;
}

/** Re-exported for the Stock dashboard: waste-grade matrix + milling efficiency. */
export interface WasteMatrixRow {
  grade: string;
  label: string;
  openingKg: string;
  generatedKg: string;
  soldKg: string;
  adjustmentKg: string;
  closingKg: string;
}

export const WASTE_GRADE_LABELS: Record<string, string> = {
  RED_GUM: 'Red Gum',
  DANGER: 'Danger',
  STONE_GUM: 'Stone Gum',
  TSAKI: 'Tsaki',
  DUST: 'Dust',
  GRADE_3: 'Grade 3',
  POWDER: 'Powder',
  GRADE_2_SPECIAL: 'Grade 2 Special',
};

export function buildWasteMatrix(position: InventoryPosition): WasteMatrixRow[] {
  const order = Object.keys(WASTE_GRADE_LABELS);
  const acc = new Map<string, { opening: Decimal; generated: Decimal; sold: Decimal; adjustment: Decimal; closing: Decimal }>();

  for (const p of position.products) {
    for (const g of p.wasteByGrade) {
      const grade = String(g.wasteGrade);
      const prev = acc.get(grade) ?? {
        opening: new Decimal(0), generated: new Decimal(0), sold: new Decimal(0),
        adjustment: new Decimal(0), closing: new Decimal(0),
      };
      prev.opening = prev.opening.plus(g.openingKg);
      prev.generated = prev.generated.plus(g.generatedKg);
      prev.sold = prev.sold.plus(g.soldKg);
      prev.adjustment = prev.adjustment.plus(g.adjustmentKg);
      prev.closing = prev.closing.plus(g.closingKg);
      acc.set(grade, prev);
    }
  }

  const grades = [...new Set([...order.filter((g) => acc.has(g)), ...acc.keys()])];
  return grades.map((grade) => {
    const a = acc.get(grade) ?? {
      opening: new Decimal(0), generated: new Decimal(0), sold: new Decimal(0),
      adjustment: new Decimal(0), closing: new Decimal(0),
    };
    return {
      grade,
      label: WASTE_GRADE_LABELS[grade] ?? grade.replaceAll('_', ' '),
      openingKg: s3(a.opening),
      generatedKg: s3(a.generated),
      soldKg: s3(a.sold),
      adjustmentKg: s3(a.adjustment),
      closingKg: s3(a.closing),
    };
  });
}

export async function getClosingFxFor(day: Date): Promise<Decimal> {
  const row = await getClosingFxRate(utcDay(day));
  return toDecimal(row.rateNgnPerUsd);
}

// ---------------------------------------------------------------------------
//  Resilience wrapper
// ---------------------------------------------------------------------------

/**
 * The control center as a page should call it.
 *
 * A single load is ~48 statements across six engines. Per-statement retry
 * (`withReadRetry`) already replays a dropped connection, but when the pool is
 * momentarily saturated the failure surfaces at the *bundle* level: one engine
 * exhausts its attempts while the others succeed. Replaying the whole bundle
 * once, after the queue has drained, is what turns that transient into a
 * successful render — and it is safe because every step is a read.
 *
 * The loader is injectable so the retry can be tested without a database.
 */
export async function getControlCenterDataResilient(
  season: Season,
  year: number,
  now = new Date(),
  options: { attempts?: number; delayMs?: number; loader?: typeof getControlCenterData } = {},
): Promise<ControlCenterData> {
  const attempts = options.attempts ?? 2;
  const delayMs = options.delayMs ?? 400;
  const loader = options.loader ?? getControlCenterData;

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await loader(season, year, now);
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !isTransientDbError(error)) throw error;
      console.warn(`[control-center] transient failure, replaying the bundle (attempt ${attempt + 1}/${attempts})`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}
