/**
 * ============================================================================
 *  CLOSING-YEAR PACK — annual financial statements data (Phase 3)
 *  ---------------------------------------------------------------------------
 *  DIRECTOR / CFO only. A4 portrait, four sections:
 *
 *    §1  Annual Executive Summary — the full-year asset-backed Enterprise
 *        Value opening vs closing, with the movement by component.
 *    §2  Inventory & IAS 2 Roll-Forward — RAW / CLEAN / WASTE opening kg,
 *        movements and closing kg per product, plus closing carrying values
 *        and the period COGS build-up (raw + conversion − waste NRV credit).
 *    §3  PPE Schedule — every fixed asset with cost, accumulated
 *        depreciation, impairment, net book value, useful life and status.
 *    §4  Year-end schedules — corporate payables, trade creditors and the
 *        closing balance sheet summary, followed by the Dual-Director and
 *        CFO sign-off blocks.
 *
 *  Measurement basis for the opening column
 *  -----------------------------------------
 *  Every opening balance is measured from data dated strictly BEFORE 1
 *  January of the year and translated at the CLOSING rate of the reporting
 *  date (a like-for-like comparison; the FX movement is disclosed on the
 *  face of §1 rather than being silently embedded in a per-date rate that
 *  may not exist in the registry). No rate is ever assumed to be 1: the
 *  closing FX comes from `getValuationPayload`, which throws a typed
 *  `DataUnavailableException` if no rate is registered.
 *
 *  Opening inventory is valued with the same costing engine
 *  (`getPeriodCosting`) over a zero-length window ending 1 January, so the
 *  opening carrying value obeys the identical IAS 2 rules as the closing.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import type { PeriodBounds } from '@/lib/period';
import { getValuationPayload } from '@/services/valuation-engine';
import { getPeriodCosting } from '@/services/costing-engine';
import { getInventoryPosition } from '@/services/inventory-engine';
import { getCorporatePayablesPosition } from '@/services/receivables-payables-engine';
import { getSupplierPositions } from '@/services/supplier-ledger-engine';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s2 = (v: Decimal | string | number) => money(v).toFixed(2);
const s3 = (v: Decimal | string | number) => toDecimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);

export interface ClosingYearComponent {
  label: string;
  openingNgn: string;
  closingNgn: string;
  /** closing − opening (assets) or increase in obligation (liabilities). */
  movementNgn: string;
  kind: 'ASSET' | 'LIABILITY';
}

export interface ClosingYearData {
  year: number;
  period: { label: string; start: string; end: string; reportingDate: string };
  fx: { closing: string; average: string; closingDate: string; openingDate: string };

  executive: {
    openingEvNgn: string;
    closingEvNgn: string;
    movementNgn: string;
    openingTotalAssetsNgn: string;
    closingTotalAssetsNgn: string;
    openingTotalLiabilitiesNgn: string;
    closingTotalLiabilitiesNgn: string;
    components: ClosingYearComponent[];
    bridgeTies: boolean;
    bridgeResidualNgn: string;
    revenueNgn: string;
    grossProfitNgn: string;
    operatingProfitNgn: string;
    netProfitNgn: string;
  };

  inventory: {
    rows: Array<{
      productId: string;
      legacyCode: string;
      productName: string;
      rawOpeningKg: string;
      rawPurchasedKg: string;
      rawUsedKg: string;
      rawAdjustmentKg: string;
      rawClosingKg: string;
      cleanOpeningKg: string;
      cleanGeneratedKg: string;
      cleanDispatchedKg: string;
      cleanTransferNetKg: string;
      cleanAdjustmentKg: string;
      cleanClosingKg: string;
      wasteOpeningKg: string;
      wasteGeneratedKg: string;
      wasteSoldKg: string;
      wasteAdjustmentKg: string;
      wasteClosingKg: string;
      rawClosingValueNgn: string;
      cleanClosingValueNgn: string;
      wasteClosingValueNgn: string;
      closingValueNgn: string;
    }>;
    totals: {
      rawOpeningKg: string;
      rawClosingKg: string;
      cleanOpeningKg: string;
      cleanClosingKg: string;
      wasteOpeningKg: string;
      wasteClosingKg: string;
      rawClosingValueNgn: string;
      cleanClosingValueNgn: string;
      wasteClosingValueNgn: string;
      closingValueNgn: string;
    };
    cogsBuild: {
      rawCostNgn: string;
      conversionNgn: string;
      wasteNrvCreditNgn: string;
      cogsNgn: string;
      dispatchedKg: string;
      avgUnitCostPerKg: string;
    };
  };

  ppe: {
    rows: Array<{
      assetCode: string;
      assetName: string;
      category: string;
      purchaseDate: string;
      acquisitionCostNgn: string;
      accumulatedDepreciationNgn: string;
      impairmentNgn: string;
      netBookValueNgn: string;
      usefulLifeMonths: number | null;
      status: string;
    }>;
    totals: {
      acquisitionCostNgn: string;
      accumulatedDepreciationNgn: string;
      impairmentNgn: string;
      netBookValueNgn: string;
      count: number;
    };
  };

  schedules: {
    corporatePayables: Array<{
      payableRef: string;
      creditorName: string;
      principalNgn: string;
      markupNgn: string;
      totalObligationNgn: string;
      settledNgn: string;
      outstandingNgn: string;
      dueDate: string | null;
      daysPastDue: number;
      overdue: boolean;
    }>;
    corporatePayablesTotalNgn: string;
    corporatePayablesOverdueNgn: string;
    tradeCreditors: Array<{
      supplierId: string;
      legacyCode: string;
      name: string;
      tradeCreditorNgn: string;
      prepaidAdvanceNgn: string;
      totalDeliveredNgn: string;
    }>;
    tradeCreditorsTotalNgn: string;
    supplierAdvancesTotalNgn: string;
    balanceSheet: Array<{ label: string; amountNgn: string; kind: 'ASSET' | 'LIABILITY' | 'SUBTOTAL' }>;
  };

  exceptions: Array<{ code: string; severity: string; message: string }>;
}

interface PpeDbRow {
  asset_code: string;
  asset_name: string;
  category: string | null;
  purchase_date: Date | string;
  acquisition_cost_ngn: string;
  accumulated_depreciation_ngn: string;
  impairment_ngn: string;
  net_book_value_ngn: string;
  useful_life_months: number | null;
  status: string;
}

export async function getClosingYearData(year: number, period: PeriodBounds): Promise<ClosingYearData> {
  const start = utcDay(period.start);
  const end = utcDay(period.end);
  const reportDate = utcDay(period.reportingDate);
  const openingDay = new Date(Date.UTC(year, 0, 1));

  const [closingVal, closingCosting, closingPosition, closingPayables, supplierOverview, ppeRows] = await Promise.all([
    getValuationPayload(start, end, reportDate, { season: period.season, label: period.label }),
    getPeriodCosting(start, end),
    getInventoryPosition(start, end),
    getCorporatePayablesPosition(reportDate),
    getSupplierPositions(reportDate),
    db.$queryRawUnsafe<PpeDbRow[]>(
      `SELECT asset_code, asset_name, category, purchase_date,
              acquisition_cost_ngn::text AS acquisition_cost_ngn,
              accumulated_depreciation_ngn::text AS accumulated_depreciation_ngn,
              impairment_ngn::text AS impairment_ngn,
              net_book_value_ngn::text AS net_book_value_ngn,
              useful_life_months, status::text AS status
       FROM public.fixed_assets
       WHERE status IN ('ACTIVE','IMPAIRED','FULLY_DEPRECIATED','DISPOSED')
         AND purchase_date <= $1::date
       ORDER BY category NULLS LAST, asset_code`,
      reportDate,
    ),
  ]);

  const closingFx = toDecimal(closingVal.fx.closing);
  const opening = await loadOpeningBalanceSheet(openingDay, closingFx);

  const closingBs = closingVal.balanceSheet;

  // ---------------- §1 Executive summary ----------------
  const components: ClosingYearComponent[] = [
    comp('Fixed Assets (NBV)', opening.fixedAssetsNgn, closingBs.fixedAssetsNgn, 'ASSET'),
    comp('Inventories (RAW + CLEAN + WASTE)', opening.inventoriesNgn, closingBs.inventories.totalNgn, 'ASSET'),
    comp('Supplier Credit (Prepaid Advances)', opening.supplierAdvancesNgn, closingBs.supplierAdvancesNgn, 'ASSET'),
    comp('Bank Balances (NGN + USD @ closing FX)', opening.bankBalancesNgn, closingBs.bankBalancesNgn, 'ASSET'),
    comp('Trade Receivables', opening.tradeReceivablesNgn, closingBs.tradeReceivablesNgn, 'ASSET'),
    comp('Investments (current value)', opening.investmentsNgn, closingBs.investmentsNgn, 'ASSET'),
    comp('Corporate Payables', opening.corporatePayablesNgn, closingBs.corporatePayablesNgn, 'LIABILITY'),
    comp('Trade Creditors', opening.tradeCreditorsNgn, closingBs.tradeCreditorsNgn, 'LIABILITY'),
  ];

  const closingEv = closingVal.valuation.enterpriseValueNgn;

  // ---------------- §2 Inventory & IAS 2 roll-forward ----------------
  const costingByProduct = new Map(closingCosting.products.map((p) => [p.productId, p]));
  const invRows: ClosingYearData['inventory']['rows'] = closingPosition.products.map((p) => {
    const c = costingByProduct.get(p.productId);
    const rawV = c?.closingRawValueNgn ?? new Decimal(0);
    const cleanV = c?.closingCleanValueNgn ?? new Decimal(0);
    const wasteV = c?.closingWasteValueNgn ?? new Decimal(0);
    return {
      productId: p.productId,
      legacyCode: p.legacyCode,
      productName: p.name,
      rawOpeningKg: s3(p.rawOpeningKg),
      rawPurchasedKg: s3(p.rawPurchasedKg),
      rawUsedKg: s3(p.rawUsedKg),
      rawAdjustmentKg: s3(p.rawAdjustmentKg),
      rawClosingKg: s3(p.rawClosingKg),
      cleanOpeningKg: s3(p.cleanOpeningKg),
      cleanGeneratedKg: s3(p.cleanGeneratedKg),
      cleanDispatchedKg: s3(p.cleanDispatchedKg),
      cleanTransferNetKg: s3(p.cleanTransferNetKg),
      cleanAdjustmentKg: s3(p.cleanAdjustmentKg),
      cleanClosingKg: s3(p.cleanClosingKg),
      wasteOpeningKg: s3(p.wasteOpeningKg),
      wasteGeneratedKg: s3(p.wasteGeneratedKg),
      wasteSoldKg: s3(p.wasteSoldKg),
      wasteAdjustmentKg: s3(p.wasteAdjustmentKg),
      wasteClosingKg: s3(p.wasteClosingKg),
      rawClosingValueNgn: s2(rawV),
      cleanClosingValueNgn: s2(cleanV),
      wasteClosingValueNgn: s2(wasteV),
      closingValueNgn: s2(rawV.plus(cleanV).plus(wasteV)),
    };
  });

  const t = closingPosition.totals;
  const totalRawValue = closingCosting.products.reduce((a, p) => a.plus(p.closingRawValueNgn), new Decimal(0));
  const totalCleanValue = closingCosting.products.reduce((a, p) => a.plus(p.closingCleanValueNgn), new Decimal(0));
  const totalWasteValue = closingCosting.products.reduce((a, p) => a.plus(p.closingWasteValueNgn), new Decimal(0));

  // COGS = the costing engine's per-product figure (dispatched kg × that
  // product's clean unit cost), which is what the valuation engine and the
  // Control Center report. The former global dispatched ÷ clean-generated share
  // was capped at 1, so a product that ships more than it cleans (GR-II opens
  // with clean stock) lost the excess and the pack overstated COGS.
  const cogs = money(closingCosting.totalCogsNgn);
  const totalDispatched = closingCosting.totalDispatchedKg;
  // Presentation split: each product's COGS as a share of the net cost assigned
  // to its clean output (dispatched ÷ clean-generated — NOT capped, so a >1
  // ratio is preserved). The three components then sum to cogs to the kobo.
  const cogsShareOf = (p: (typeof closingCosting.products)[number]) =>
    p.netCostAssignedNgn.eq(0) ? new Decimal(0) : p.cogsNgn.div(p.netCostAssignedNgn);
  const component = (pick: (p: (typeof closingCosting.products)[number]) => Decimal) =>
    money(closingCosting.products.reduce((a, p) => a.plus(pick(p).times(cogsShareOf(p))), new Decimal(0)));
  const convCogs = component((p) => p.conversionAllocatedNgn);
  const nrvCogs = component((p) => p.wasteNrvCreditNgn);
  // Raw cost is the balancing component: per-product rounding can leave the
  // three components a kobo off the engine total, and a COGS build-up that does
  // not add up to its own COGS line is worse than absorbing the kobo here.
  const rawCogs = money(cogs.minus(convCogs).plus(nrvCogs));

  // ---------------- §3 PPE schedule ----------------
  const ppe: ClosingYearData['ppe']['rows'] = ppeRows.map((r) => ({
    assetCode: r.asset_code,
    assetName: r.asset_name,
    category: r.category ?? 'Uncategorised',
    purchaseDate: dayStr(r.purchase_date),
    acquisitionCostNgn: s2(r.acquisition_cost_ngn),
    accumulatedDepreciationNgn: s2(r.accumulated_depreciation_ngn),
    impairmentNgn: s2(r.impairment_ngn),
    netBookValueNgn: s2(r.net_book_value_ngn),
    usefulLifeMonths: r.useful_life_months,
    status: r.status,
  }));
  const ppeActive = ppe.filter((a) => a.status !== 'DISPOSED');
  const ppeTotals = {
    acquisitionCostNgn: s2(ppeActive.reduce((a, r) => a.plus(toDecimal(r.acquisitionCostNgn)), new Decimal(0))),
    accumulatedDepreciationNgn: s2(ppeActive.reduce((a, r) => a.plus(toDecimal(r.accumulatedDepreciationNgn)), new Decimal(0))),
    impairmentNgn: s2(ppeActive.reduce((a, r) => a.plus(toDecimal(r.impairmentNgn)), new Decimal(0))),
    netBookValueNgn: s2(ppeActive.reduce((a, r) => a.plus(toDecimal(r.netBookValueNgn)), new Decimal(0))),
    count: ppeActive.length,
  };

  // ---------------- §4 Year-end schedules ----------------
  const corporatePayables = closingPayables.positions.map((p) => ({
    payableRef: p.payableRef,
    creditorName: p.creditorName,
    principalNgn: s2(p.principalNgn),
    markupNgn: s2(p.markupNgn),
    totalObligationNgn: s2(p.totalObligationNgn),
    settledNgn: s2(p.settledNgn),
    outstandingNgn: s2(p.outstandingNgn),
    dueDate: p.dueDate ? utcDay(p.dueDate).toISOString().slice(0, 10) : null,
    daysPastDue: p.daysPastDue,
    overdue: p.overdue,
  }));

  const balanceSheet: ClosingYearData['schedules']['balanceSheet'] = [
    { label: 'Fixed Assets (NBV)', amountNgn: s2(closingBs.fixedAssetsNgn), kind: 'ASSET' },
    { label: 'Inventories (IAS 2 carrying value)', amountNgn: s2(closingBs.inventories.totalNgn), kind: 'ASSET' },
    { label: 'Supplier Credit (Prepaid Advances)', amountNgn: s2(closingBs.supplierAdvancesNgn), kind: 'ASSET' },
    { label: 'Bank Balances (NGN + USD @ closing FX)', amountNgn: s2(closingBs.bankBalancesNgn), kind: 'ASSET' },
    { label: 'Trade Receivables', amountNgn: s2(closingBs.tradeReceivablesNgn), kind: 'ASSET' },
    { label: 'Investments (current value)', amountNgn: s2(closingBs.investmentsNgn), kind: 'ASSET' },
    { label: 'Total Assets', amountNgn: s2(closingBs.totalAssetsNgn), kind: 'SUBTOTAL' },
    { label: 'Corporate Payables', amountNgn: s2(closingBs.corporatePayablesNgn), kind: 'LIABILITY' },
    { label: 'Trade Creditors', amountNgn: s2(closingBs.tradeCreditorsNgn), kind: 'LIABILITY' },
    { label: 'Total Payables', amountNgn: s2(closingBs.totalPayablesNgn), kind: 'SUBTOTAL' },
    { label: 'Net Asset-Backed Enterprise Value', amountNgn: s2(closingVal.valuation.enterpriseValueNgn), kind: 'SUBTOTAL' },
  ];

  const exceptions = [
    ...closingVal.exceptions,
    ...closingPosition.exceptions.map((e) => ({ code: String(e.code), severity: String(e.severity), message: e.message })),
  ];
  const seen = new Set<string>();
  const deduped = exceptions.filter((e) => {
    const k = `${e.code}::${e.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return {
    year,
    period: {
      label: period.label,
      start: start.toISOString().slice(0, 10),
      end: end.toISOString().slice(0, 10),
      reportingDate: reportDate.toISOString().slice(0, 10),
    },
    fx: {
      closing: toDecimal(closingVal.fx.closing).toFixed(4),
      average: toDecimal(closingVal.fx.average).toFixed(4),
      closingDate: closingVal.fx.closingDate,
      openingDate: openingDay.toISOString().slice(0, 10),
    },
    executive: {
      openingEvNgn: s2(opening.enterpriseValueNgn),
      closingEvNgn: s2(closingEv),
      movementNgn: s2(closingEv.minus(opening.enterpriseValueNgn)),
      openingTotalAssetsNgn: s2(opening.totalAssetsNgn),
      closingTotalAssetsNgn: s2(closingBs.totalAssetsNgn),
      openingTotalLiabilitiesNgn: s2(opening.totalLiabilitiesNgn),
      closingTotalLiabilitiesNgn: s2(closingBs.totalPayablesNgn),
      components,
      bridgeTies: closingVal.bridgeCheck.ties,
      bridgeResidualNgn: s2(closingVal.bridgeCheck.residualNgn),
      revenueNgn: s2(closingVal.incomeStatement.netExportRevenueNgn),
      grossProfitNgn: s2(closingVal.incomeStatement.grossProfitNgn),
      operatingProfitNgn: s2(closingVal.incomeStatement.operatingProfitNgn),
      netProfitNgn: s2(closingVal.incomeStatement.netProfitNgn),
    },
    inventory: {
      rows: invRows,
      totals: {
        rawOpeningKg: s3(t.rawOpeningKg),
        rawClosingKg: s3(t.rawClosingKg),
        cleanOpeningKg: s3(t.cleanOpeningKg),
        cleanClosingKg: s3(t.cleanClosingKg),
        wasteOpeningKg: s3(t.wasteOpeningKg),
        wasteClosingKg: s3(t.wasteClosingKg),
        rawClosingValueNgn: s2(totalRawValue),
        cleanClosingValueNgn: s2(totalCleanValue),
        wasteClosingValueNgn: s2(totalWasteValue),
        closingValueNgn: s2(totalRawValue.plus(totalCleanValue).plus(totalWasteValue)),
      },
      cogsBuild: {
        rawCostNgn: s2(rawCogs),
        conversionNgn: s2(convCogs),
        wasteNrvCreditNgn: s2(nrvCogs),
        cogsNgn: s2(cogs),
        dispatchedKg: s3(totalDispatched),
        avgUnitCostPerKg: totalDispatched.gt(0) ? s2(cogs.div(totalDispatched)) : '—',
      },
    },
    ppe: { rows: ppe, totals: ppeTotals },
    schedules: {
      corporatePayables,
      corporatePayablesTotalNgn: s2(closingPayables.totalOutstandingNgn),
      corporatePayablesOverdueNgn: s2(closingPayables.overduePayablesNgn),
      tradeCreditors: supplierOverview.suppliers.map((s) => ({
        supplierId: s.supplierId,
        legacyCode: s.legacyCode ?? '—',
        name: s.name,
        tradeCreditorNgn: s2(s.tradeCreditorNgn),
        prepaidAdvanceNgn: s2(s.prepaidAdvanceNgn),
        totalDeliveredNgn: s2(s.totalDeliveredNgn),
      })),
      tradeCreditorsTotalNgn: s2(supplierOverview.totals.tradeCreditorNgn),
      supplierAdvancesTotalNgn: s2(supplierOverview.totals.prepaidAdvanceNgn),
      balanceSheet,
    },
    exceptions: deduped,
  };
}

// ---------------------------------------------------------------------------
//  Opening balance sheet at 1 January — pre-date data only, closing FX basis
// ---------------------------------------------------------------------------

interface OpeningBalanceSheet {
  fixedAssetsNgn: Decimal;
  inventoriesNgn: Decimal;
  supplierAdvancesNgn: Decimal;
  bankBalancesNgn: Decimal;
  tradeReceivablesNgn: Decimal;
  investmentsNgn: Decimal;
  corporatePayablesNgn: Decimal;
  tradeCreditorsNgn: Decimal;
  totalAssetsNgn: Decimal;
  totalLiabilitiesNgn: Decimal;
  enterpriseValueNgn: Decimal;
}

async function loadOpeningBalanceSheet(openingDay: Date, closingFx: Decimal): Promise<OpeningBalanceSheet> {
  const [ppeRow, investmentRows, bankRows, receivables, payables, suppliers, openingCosting] = await Promise.all([
    db.$queryRawUnsafe<Array<{ nbv: string }>>(
      `SELECT COALESCE(SUM(net_book_value_ngn), 0)::text AS nbv
       FROM public.fixed_assets
       WHERE status IN ('ACTIVE','IMPAIRED','FULLY_DEPRECIATED')
         AND purchase_date < $1::date`,
      openingDay,
    ),
    db.$queryRawUnsafe<Array<{ currency: string; value: string }>>(
      `SELECT currency::text AS currency, COALESCE(SUM(current_value), 0)::text AS value
       FROM public.investments
       WHERE status = 'ACTIVE' AND purchase_date < $1::date
       GROUP BY 1`,
      openingDay,
    ),
    db.$queryRawUnsafe<Array<{ currency: string; closing_balance: string | null }>>(
      `SELECT b.currency::text AS currency, cb.closing_balance::text AS closing_balance
       FROM public.bank_accounts b
       LEFT JOIN LATERAL (
         SELECT x.closing_balance FROM public.bank_closing_balances x
         WHERE x.bank_account_id = b.id AND x.week_ending < $1::date
         ORDER BY x.week_ending DESC LIMIT 1
       ) cb ON TRUE
       WHERE b.is_active = TRUE`,
      openingDay,
    ),
    // Opening receivables: unpaid portion of POs dated before 1 January,
    // receipts up to that date offset. Translated at the closing FX.
    db.$queryRawUnsafe<Array<{ ngn: string; usd: string }>>(
      `WITH po AS (
         SELECT po.id, po.currency::text AS currency, po.total_amount
         FROM public.purchase_orders po
         WHERE po.status IN ('PENDING','APPROVED','COMPLETED') AND po.po_date < $1::date
       ),
       paid AS (
         SELECT purchase_order_id,
                COALESCE(SUM(CASE WHEN currency = 'NGN' THEN amount ELSE 0 END), 0) AS paid_ngn,
                COALESCE(SUM(CASE WHEN currency = 'USD' THEN amount ELSE 0 END), 0) AS paid_usd
         FROM public.customer_payments
         WHERE receipt_date < $1::date
         GROUP BY purchase_order_id
       )
       SELECT COALESCE(SUM(GREATEST(po.total_amount - COALESCE(paid.paid_ngn, 0), 0)) FILTER (WHERE po.currency = 'NGN'), 0)::text AS ngn,
              COALESCE(SUM(GREATEST(po.total_amount - COALESCE(paid.paid_usd, 0), 0)) FILTER (WHERE po.currency = 'USD'), 0)::text AS usd
       FROM po LEFT JOIN paid ON paid.purchase_order_id = po.id`,
      openingDay,
    ),
    getCorporatePayablesPosition(openingDay),
    getSupplierPositions(openingDay),
    // Opening inventory carrying value: the costing engine over a zero-length
    // window ending 1 January applies the identical IAS 2 rules.
    getPeriodCosting(openingDay, openingDay),
  ]);

  const fixedAssetsNgn = money(ppeRow[0]?.nbv ?? '0');
  const investmentsNgn = investmentRows.reduce(
    (a, i) => a.plus(i.currency === 'USD' ? usdToNgn(toDecimal(i.value), closingFx) : toDecimal(i.value)),
    new Decimal(0),
  );
  const bankBalancesNgn = bankRows.reduce(
    (a, b) =>
      a.plus(
        b.currency === 'USD'
          ? usdToNgn(toDecimal(b.closing_balance ?? '0'), closingFx)
          : toDecimal(b.closing_balance ?? '0'),
      ),
    new Decimal(0),
  );
  const tradeReceivablesNgn = toDecimal(receivables[0]?.ngn ?? '0').plus(
    usdToNgn(toDecimal(receivables[0]?.usd ?? '0'), closingFx),
  );
  const inventoriesNgn = openingCosting.products.reduce(
    (a, p) => a.plus(p.closingRawValueNgn).plus(p.closingCleanValueNgn).plus(p.closingWasteValueNgn),
    new Decimal(0),
  );
  const supplierAdvancesNgn = suppliers.totals.prepaidAdvanceNgn;
  const tradeCreditorsNgn = suppliers.totals.tradeCreditorNgn;
  const corporatePayablesNgn = payables.totalOutstandingNgn;

  const totalAssetsNgn = fixedAssetsNgn
    .plus(inventoriesNgn)
    .plus(supplierAdvancesNgn)
    .plus(bankBalancesNgn)
    .plus(tradeReceivablesNgn)
    .plus(investmentsNgn);
  const totalLiabilitiesNgn = corporatePayablesNgn.plus(tradeCreditorsNgn);

  return {
    fixedAssetsNgn: money(fixedAssetsNgn),
    inventoriesNgn: money(inventoriesNgn),
    supplierAdvancesNgn: money(supplierAdvancesNgn),
    bankBalancesNgn: money(bankBalancesNgn),
    tradeReceivablesNgn: money(tradeReceivablesNgn),
    investmentsNgn: money(investmentsNgn),
    corporatePayablesNgn: money(corporatePayablesNgn),
    tradeCreditorsNgn: money(tradeCreditorsNgn),
    totalAssetsNgn: money(totalAssetsNgn),
    totalLiabilitiesNgn: money(totalLiabilitiesNgn),
    enterpriseValueNgn: money(totalAssetsNgn.minus(totalLiabilitiesNgn)),
  };
}

function comp(
  label: string,
  opening: Decimal,
  closing: Decimal,
  kind: 'ASSET' | 'LIABILITY',
): ClosingYearComponent {
  return {
    label,
    openingNgn: s2(opening),
    closingNgn: s2(closing),
    movementNgn: s2(toDecimal(closing).minus(toDecimal(opening))),
    kind,
  };
}

function dayStr(v: Date | string): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return v.slice(0, 10);
}
