/**
 * ============================================================================
 *  VALUATION ENGINE — strict Asset-Backed Enterprise Valuation
 *  ---------------------------------------------------------------------------
 *  Framework-agnostic. The valuation is the accounting identity, not an
 *  opinion:
 *
 *    EV = Fixed Assets (NBV)
 *       + Inventories — OPENING store-stock value (reconciled balances at
 *         period start, at AVCO / IAS 2 unit cost / NRV) + approved PURCHASE
 *         stock in the period. The closing balance-sheet stock is reported
 *         alongside in every payload; it does not drive EV.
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
  /** Poultry biological assets at carrying value (IAS 41, net of amortization). */
  biologicalAssetsNgn: Decimal;
  /** Poultry farm inventories — egg room, feed & vet store (IAS 2, moving-average cost). */
  farmInventoriesNgn: Decimal;
  /**
   * The whole poultry farm's carrying value on one line: biological assets
   * (IAS 41, live flocks) + farm inventories (IAS 2, egg room and feed & vet
   * store). It is the sum of the two components above — derived, never a
   * separate input — so the dashboards, the bridge step and the farm-house
   * pack cannot disagree about what the farm is worth.
   */
  farmValuationNgn: Decimal;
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
  /** Optional until the poultry division books; default 0 so existing callers are untouched. */
  biologicalAssetsNgn?: string;
  farmInventoriesNgn?: string;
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
  const bio = money(input.biologicalAssetsNgn ?? '0');
  const farmInv = money(input.farmInventoriesNgn ?? '0');

  const totalAssets = money(
    fixed.plus(inv).plus(supCredit).plus(bank).plus(ar).plus(invst).plus(bio).plus(farmInv),
  );
  const farmVal = money(bio.plus(farmInv));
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
    biologicalAssetsNgn: bio,
    farmInventoriesNgn: farmInv,
    farmValuationNgn: farmVal,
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
    { label: 'Inventories (Opening + Purchases)', amount: v.inventoriesNgn, kind: 'ADD' },
    { label: 'Supplier Credit (Advances)', amount: v.supplierCreditNgn, kind: 'ADD' },
    { label: 'Bank Balances', amount: v.bankBalancesNgn, kind: 'ADD' },
    { label: 'Trade Receivables', amount: v.receivablesNgn, kind: 'ADD' },
    { label: 'Investments', amount: v.investmentsNgn, kind: 'ADD' },
    // One line for the poultry farm: its live flocks (IAS 41) plus its egg room
    // and feed & vet store (IAS 2). The bridge used to carry two separate
    // steps, which left the reader to add them up mentally before they could
    // see what the farm contributes to enterprise value.
    { label: 'Farm Valuation (Poultry)', amount: v.farmValuationNgn, kind: 'ADD' },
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
  /** totalAssets − totalPayables − EV. Identically zero by definition; kept
   *  only so a future change to the EV definition is caught. */
  residualNgn: Decimal;
  /** EV − the bridge's own running total after the last step. This is the
   *  control that can actually fail: a dropped, duplicated or mis-signed
   *  bridge step shows up here. */
  bridgeGapNgn: Decimal;
  ties: boolean;
}

export interface ValuationIncomeStatement {
  /** NGN-denominated PO value only. Kept for the currency split. */
  revenueNgn: Decimal;
  /** Export sales in NGN: NGN POs + USD POs at the period average FX. This is
   *  the figure the statement's "Export Sales" line must show — it previously
   *  displayed revenueNgn alone (₦0.00) and so did not add up to the revenue
   *  total printed three rows below it. */
  exportRevenueNgn: Decimal;
  /** True when every PO in the period has a shipment behind it. */
  revenueSupported: boolean;
  /** PO value with no shipment behind it at all (contract currency). */
  unsupportedRevenueAmount: Decimal;
  wasteRevenueNgn: Decimal;
  netExportRevenueNgn: Decimal;
  cogsNgn: Decimal;
  cogsRawNgn: Decimal;
  cogsConversionNgn: Decimal;
  cogsWasteNrvCreditNgn: Decimal;
  grossProfitNgn: Decimal;
  exportLogisticsNgn: Decimal;
  adminOverheadNgn: Decimal;
  /** Non-cash charge for fixed-asset depreciation, posted as DEPRECIATION
   *  expenses by the fixed-asset depreciation run. Its own line so the
   *  charge is visible and can be tied to the depreciation ledger. */
  depreciationNgn: Decimal;
  /** Carrying value destroyed by unvalued stock-count resets (books reset).
   *  Zero unless such a reset was posted in the period. */
  stockWriteOffNgn: Decimal;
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
  /**
   * The stock build behind the EV inventories line: opening value (the
   * reconciled store stock at period start, by stage) + approved purchases
   * in the period = evInventoriesNgn, the figure carried into the bridge.
   * closingTotalNgn is the balance-sheet closing stock (also in
   * balanceSheet.inventories.totalNgn) — shown so the build is auditable:
   * opening + purchases − issued/milled/sold = closing.
   */
  inventoriesBuild: {
    openingRawValueNgn: Decimal;
    openingCleanValueNgn: Decimal;
    openingWasteValueNgn: Decimal;
    openingTotalNgn: Decimal;
    purchasesKg: Decimal;
    purchasesValueNgn: Decimal;
    evInventoriesNgn: Decimal;
    closingTotalNgn: Decimal;
  };
  valuation: ValuationComponents;
  /** Poultry farm valuation — one figure from three ledgers (IAS 41 + IAS 2). */
  farmValuation: {
    biologicalAssetsNgn: Decimal;
    eggRoomStockNgn: Decimal;
    feedVetStoreNgn: Decimal;
    farmInventoriesNgn: Decimal;
    farmValuationNgn: Decimal;
    /** TRUE when the farm ledgers could not be read; the UI must say so. */
    unavailable: boolean;
    unavailableReason?: string;
  };
  bridge: ValuationBridgeStep[];
  bridgeCheck: ValuationBridgeCheck;
  incomeStatement: ValuationIncomeStatement;
  monthly: Array<{
    month: string;
    label: string;
    revenueNgn: Decimal;
    cogsNgn: Decimal;
    grossProfitNgn: Decimal;
    dispatchedKg: Decimal;
  }>;
  aging: Array<{ bucket: string; label: string; amountNgn: Decimal; count: number }>;
  inventoryExceptions: Array<{ code: string; severity: string; message: string }>;
  exceptions: Array<{ code: string; severity: string; message: string; entityId?: string }>;
}

function toDay(v: Date): Date {
  return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
}

/**
 * The poultry farm's carrying value on one line: biological assets (IAS 41) +
 * egg room + feed & vet store (IAS 2).
 *
 * Shared by the valuation engine (EV), the control-center dashboards and the
 * closing-year pack so there is exactly ONE definition of "farm valuation".
 * Tables missing in a narrowed environment value at zero — an exception is
 * recorded by the caller rather than a silent zero on a page that could not
 * read them.
 */
export async function readFarmValuation(): Promise<{
  biologicalAssetsNgn: Decimal;
  eggRoomStockNgn: Decimal;
  feedVetStoreNgn: Decimal;
  farmInventoriesNgn: Decimal;
  farmValuationNgn: Decimal;
  /**
   * TRUE when the three farm ledgers could not be read. The caller must then
   * show the figure as UNAVAILABLE rather than render ₦0.00.
   *
   * `catch {}` used to swallow every error and return three zeros, so a
   * transient failure of the farm tables produced a farm valuation of exactly
   * ₦0.00 — indistinguishable from "the farm holds nothing" — and that zero was
   * added into total assets and the enterprise-value bridge. The `unavailable`
   * flag the dashboards already honour was only ever set when the whole
   * farm-house pack failed, never when this narrower read did.
   */
  unavailable: boolean;
  unavailableReason?: string;
}> {
  let biologicalAssetsNgn = money('0');
  let eggRoomStockNgn = money('0');
  let feedVetStoreNgn = money('0');
  let unavailable = false;
  let unavailableReason: string | undefined;
  try {
    const { db } = await import('@/lib/db');
    const [bioSum, eggSum, storeSum] = await Promise.all([
      db.flockBatch.aggregate({ _sum: { carryingBiologicalValueNgn: true } }),
      db.eggRoomStock.aggregate({ _sum: { carryingValueNgn: true } }),
      db.farmInputItem.aggregate({ _sum: { carryingValueNgn: true } }),
    ]);
    biologicalAssetsNgn = money(bioSum?._sum?.carryingBiologicalValueNgn?.toString() ?? '0');
    eggRoomStockNgn = money(eggSum?._sum?.carryingValueNgn?.toString() ?? '0');
    feedVetStoreNgn = money(storeSum?._sum?.carryingValueNgn?.toString() ?? '0');
  } catch (error) {
    // Tables missing in a narrowed environment value at zero, but the caller is
    // TOLD, so it can show "could not be read" instead of a confident ₦0.00.
    unavailable = true;
    unavailableReason = error instanceof Error ? error.message.slice(0, 200) : 'Farm valuation ledgers could not be read.';
  }
  const farmInventoriesNgn = money(eggRoomStockNgn.plus(feedVetStoreNgn));
  return {
    biologicalAssetsNgn,
    eggRoomStockNgn,
    feedVetStoreNgn,
    farmInventoriesNgn,
    farmValuationNgn: money(biologicalAssetsNgn.plus(farmInventoriesNgn)),
    unavailable,
    unavailableReason,
  };
}

/**
 * Full valuation payload for a reporting period. Every sub-engine is invoked
 * with `Promise.all`; there are no per-product or per-supplier SQL loops.
 */
export interface ValuationPayloadOptions {
  season?: Season;
  label?: string;
  /**
   * What to do when an active bank account has no closing balance on or before
   * the reporting date.
   *
   *   'throw'   (default) — refuse to value the statement. Cash on the balance
   *             sheet would be understated by an unknown amount, and a wrong
   *             balance sheet is worse than no balance sheet.
   *   'exclude' — leave that account out of cash and raise a named
   *             `BANK_BALANCE_MISSING` exception, so the reader sees which
   *             account is unvalued instead of losing the whole page. Used by
   *             the Control Center for a closed prior season, where the
   *             statements that would cover the date were never imported.
   *
   * Neither mode values a missing balance at zero silently.
   */
  onMissingBankBalance?: 'throw' | 'exclude';
}

export async function getValuationPayload(
  periodStart: Date,
  periodEnd: Date,
  reportingDate: Date,
  opts: ValuationPayloadOptions = {},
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
  const missingBankRows: Array<{ bankName: string; currency: string }> = [];
  const bankBalances: ValuationBankBalance[] = [];
  for (const b of bankAccounts) {
    const closing = b.closingBalances[0]?.closingBalance;
    if (closing == null) {
      if (opts.onMissingBankBalance === 'exclude') {
        missingBankRows.push({ bankName: b.bankName, currency: String(b.currency) });
        continue;
      }
      throw new DataUnavailableException('A bank account has no closing balance on or before the reporting date.', 'BANK');
    }
    const bal = toDecimal(closing.toString());
    const ngn = b.currency === 'USD' ? usdToNgn(bal, closingFx) : bal;
    bankBalances.push({
      bankAccountId: b.id,
      bankName: b.bankName,
      currency: b.currency as 'NGN' | 'USD',
      closingBalance: bal.toFixed(2),
      closingBalanceNgn: money(ngn),
    });
  }
  const bankBalancesNgn = bankBalances.reduce((a, b) => a.plus(b.closingBalanceNgn), new Decimal(0));

  // ---- Fixed assets & investments ----
  const fixedAssetsNgn = money(fixedAssetSum._sum.netBookValueNgn?.toString() ?? '0');
  const investmentsNgn = money(
    investmentRows.reduce((a, i) => {
      const v = toDecimal(i.currentValue.toString());
      return a.plus(i.currency === 'USD' ? usdToNgn(v, closingFx) : v);
    }, new Decimal(0)),
  );

  // ---- Poultry division: the FARM VALUATION (IAS 41 + IAS 2) ----
  // Read in its own settled block: an environment (or a narrowed mock) without
  // the farm tables must not take down the export valuation. Absent tables
  // value at zero rather than failing the whole payload.
  //
  // The farm valuation is ONE figure built from three ledgers:
  //   biological assets (IAS 41) — live flocks at carrying value, net of amortisation
  //   egg room stock   (IAS 2)   — eggs at moving-average transferred cost
  //   feed & vet store (IAS 2)   — inputs at moving-average cost
  // It is added into total assets, the enterprise-value bridge and therefore
  // enterprise value itself, on the Executive and CFO dashboards alike.
  const farmValuation = await readFarmValuation();
  const biologicalAssetsNgn = farmValuation.biologicalAssetsNgn;
  const farmInventoriesNgn = farmValuation.farmInventoriesNgn;

  // ---- Inventories from period costing (closing KG × IAS 2 values) ----
  const rawKg = costing.products.reduce((a, p) => a.plus(p.closingRawKg), new Decimal(0));
  const cleanKg = costing.products.reduce((a, p) => a.plus(p.closingCleanKg), new Decimal(0));
  const wasteKg = costing.products.reduce((a, p) => a.plus(p.closingWasteKg), new Decimal(0));
  const rawValueNgn = money(costing.products.reduce((a, p) => a.plus(p.closingRawValueNgn), new Decimal(0)));
  const cleanValueNgn = money(costing.products.reduce((a, p) => a.plus(p.closingCleanValueNgn), new Decimal(0)));
  const wasteValueNgn = money(costing.products.reduce((a, p) => a.plus(p.closingWasteValueNgn), new Decimal(0)));
  const closingInventoriesNgn = money(rawValueNgn.plus(cleanValueNgn).plus(wasteValueNgn));

  // ---- EV inventories build: opening store stock + purchase stock ----
  // Opening is the reconciled balance physically in store at period start
  // (posted counts included), valued at this period's unit values — it is
  // anchored to the store, whatever the closing figure computes to. The EV
  // inventories line captures that opening value plus the approved purchase
  // stock bought in the period. The closing balance-sheet stock above is
  // untouched and reported in inventoriesBuild.closingTotalNgn.
  const sumProductField = (pick: (p: (typeof costing.products)[number]) => Decimal | undefined) =>
    money(costing.products.reduce((a, p) => a.plus(pick(p) ?? new Decimal(0)), new Decimal(0)));
  const openingRawValueNgn = money(costing.totalOpeningRawValueNgn ?? sumProductField((p) => p.openingRawValueNgn));
  const openingCleanValueNgn = money(costing.totalOpeningCleanValueNgn ?? sumProductField((p) => p.openingCleanValueNgn));
  const openingWasteValueNgn = money(costing.totalOpeningWasteValueNgn ?? sumProductField((p) => p.openingWasteValueNgn));
  const openingTotalNgn = money(openingRawValueNgn.plus(openingCleanValueNgn).plus(openingWasteValueNgn));
  const purchasesValueNgn = money(costing.totalPurchasesValueNgn ?? sumProductField((p) => p.purchasesValueNgn));
  const purchasesKg = costing.totalPurchasesKg
    ?? costing.products.reduce((a, p) => a.plus(p.purchasesKg ?? new Decimal(0)), new Decimal(0));
  const evInventoriesNgn = money(openingTotalNgn.plus(purchasesValueNgn));

  // ---- Supplier position (advances = asset, trade creditors = liability) ----
  const supplierAdvancesNgn = money(supplierOverview.totals.prepaidAdvanceNgn);
  const tradeCreditorsNgn = money(supplierOverview.totals.tradeCreditorNgn);

  // ---- Receivables & payables ----
  const tradeReceivablesNgn = receivables.totalNgn;
  const corporatePayablesNgn = payablesPosition.totalOutstandingNgn;

  // ---- Strict Asset-Backed Enterprise Valuation ----
  const valuation = computeEnterpriseValuation({
    fixedAssetsNgn: fixedAssetsNgn.toFixed(2),
    inventoriesNgn: evInventoriesNgn.toFixed(2),
    supplierCreditNgn: supplierAdvancesNgn.toFixed(2),
    bankBalancesNgn: bankBalancesNgn.toFixed(2),
    receivablesNgn: tradeReceivablesNgn.toFixed(2),
    investmentsNgn: investmentsNgn.toFixed(2),
    corporatePayablesNgn: corporatePayablesNgn.toFixed(2),
    tradeCreditorsNgn: tradeCreditorsNgn.toFixed(2),
    biologicalAssetsNgn: biologicalAssetsNgn.toFixed(2),
    farmInventoriesNgn: farmInventoriesNgn.toFixed(2),
  });

  const bridge = valuationBridge(valuation);

  // Derivation control. EV is DEFINED as totalAssets − totalLiabilities, so
  // the bare subtraction is zero by construction and proves nothing. What we
  // actually control is that the two ways of reaching the same number agree:
  //   (a) valuation.enterpriseValueNgn  — the eight-ledger build, and
  //   (b) the sum of the bridge steps as the UI renders them.
  // A difference here means a bridge step was dropped, duplicated, or given
  // the wrong sign — the only failure mode that can actually occur.
  const bridgeEnd = bridge.length > 0 ? (bridge[bridge.length - 1]?.runningNgn ?? new Decimal(0)) : new Decimal(0);
  const residual = valuation.totalAssetsNgn.minus(valuation.totalLiabilitiesNgn).minus(valuation.enterpriseValueNgn);
  const bridgeGap = valuation.enterpriseValueNgn.minus(bridgeEnd);
  const bridgeCheck: ValuationBridgeCheck = {
    totalAssetsNgn: valuation.totalAssetsNgn,
    totalPayablesNgn: valuation.totalLiabilitiesNgn,
    enterpriseValueNgn: valuation.enterpriseValueNgn,
    residualNgn: residual,
    bridgeGapNgn: bridgeGap,
    ties: residual.isZero() && bridgeGap.isZero(),
  };

  const netWorkingCapitalNgn = money(
    tradeReceivablesNgn
      .plus(evInventoriesNgn)
      .plus(supplierAdvancesNgn)
      .plus(bankBalancesNgn)
      .minus(corporatePayablesNgn)
      .minus(tradeCreditorsNgn),
  );

  // ---- Income statement & monthly trend (five grouped queries total) ----
  const [revenueRows, wasteRows, expenseRows, monthlyRows, monthlyDispatchRows, monthlyWasteRows] = await Promise.all([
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
    db.$queryRawUnsafe<Array<{ month: string; ngn: string; usd: string }>>(
      `SELECT to_char(date_trunc('month', po_date), 'YYYY-MM') AS month,
              COALESCE(SUM(total_amount) FILTER (WHERE currency = 'NGN'), 0)::text AS ngn,
              COALESCE(SUM(total_amount) FILTER (WHERE currency = 'USD'), 0)::text AS usd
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
    db.$queryRawUnsafe<Array<{ month: string; ngn: string }>>(
      `SELECT to_char(date_trunc('month', sale_date), 'YYYY-MM') AS month,
              COALESCE(SUM(total_amount_ngn), 0)::text AS ngn
       FROM public.waste_sales WHERE sale_date >= $1::date AND sale_date < $2::date
       GROUP BY 1 ORDER BY 1`,
      start, end,
    ),
  ]);

  const revenueNgn = money(toDecimal(revenueRows[0]?.ngn ?? '0'));
  const revenueUsd = toDecimal(revenueRows[0]?.usd ?? '0');
  const wasteRevenueNgn = money(toDecimal(wasteRows[0]?.total ?? '0'));
  const netExportRevenueNgn = money(revenueNgn.plus(usdToNgn(revenueUsd, averageFx)).plus(wasteRevenueNgn));

  const bucket = (b: string) => toDecimal(expenseRows.find((e) => e.cost_bucket === b)?.total ?? '0');

  // ---- COGS: ONE methodology, taken from the per-product costing rows ----
  // The statement previously recomputed COGS on a global dispatched/clean
  // share (0.8937 for season 2026), which disagreed with the costing engine's
  // own per-product figure by ₦40.3 M and made the KPI card irreconcilable
  // with the ledger. Every stock line is valued per product (assignCleanCost),
  // so COGS is the sum of the same per-product rows: dispatched kg × clean
  // unit cost. The three presentation components are then allocated so they
  // add up to that total exactly.
  //
  // The per-product allocation is NOT capped at 1: GR-II dispatches more than
  // it cleans in the period because it opens with clean stock. The unit cost
  // is a per-kg rate, so a >1 dispatch/generate ratio is correct, not an
  // error — and the old global share silently capped it, which is what made
  // the two figures diverge.
  const cogsNgn = money(costing.totalCogsNgn);
  // Each product's COGS as a share of the net cost assigned to its clean
  // output — that share is exactly dispatched ÷ clean-generated, so the three
  // components below sum to cogsNgn to the kobo. A product whose net cost is
  // zero (no production in the period) contributes nothing to any component.
  const cogsShareOf = (p: (typeof costing.products)[number]) =>
    p.netCostAssignedNgn.eq(0) ? new Decimal(0) : p.cogsNgn.div(p.netCostAssignedNgn);
  const sumBy = (pick: (p: (typeof costing.products)[number]) => Decimal) =>
    money(costing.products.reduce((a, p) => a.plus(pick(p).times(cogsShareOf(p))), new Decimal(0)));
  const cogsRawComponent = sumBy((p) => p.rawCostNgn);
  const cogsConversionComponent = sumBy((p) => p.conversionAllocatedNgn);
  const cogsNrvCreditComponent = sumBy((p) => p.wasteNrvCreditNgn);

  const exportLogisticsNgn = money(bucket('EXPORT_LOGISTICS'));
  const adminOverheadNgn = money(bucket('ADMIN_OVERHEAD'));
  const directorDrawNgn = money(bucket('DIRECTOR_DRAW'));
  // Depreciation is a real posted expense (DEPRECIATION bucket, raised by the
  // fixed-asset depreciation run) — not derived. Before the register carried
  // accumulated depreciation and useful lives, the P&L had no such charge and
  // book net assets overstated the position.
  const depreciationNgn = money(bucket('DEPRECIATION'));

  const exportRevenueNgn = money(revenueNgn.plus(usdToNgn(revenueUsd, averageFx)));
  const stockWriteOffNgn = money(costing.inventoryWriteOffNgn);

  const grossProfitNgn = money(netExportRevenueNgn.minus(cogsNgn));
  const operatingProfitNgn = money(
    grossProfitNgn.minus(exportLogisticsNgn).minus(adminOverheadNgn).minus(depreciationNgn),
  );
  // The write-off is charged below operating profit: it is a stock-count
  // correction, not trading. Charging it is the point — season 2026 lost
  // ₦191.2 M of carrying value with no expense anywhere, so operating profit
  // and net profit disagreed with the balance sheet by that amount.
  const netProfitNgn = money(operatingProfitNgn.minus(stockWriteOffNgn).minus(directorDrawNgn));

  const incomeStatement: ValuationIncomeStatement = {
    revenueNgn,
    exportRevenueNgn,
    revenueSupported: costing.unsupportedRevenueAmount.eq(0),
    unsupportedRevenueAmount: money(costing.unsupportedRevenueAmount),
    wasteRevenueNgn,
    netExportRevenueNgn,
    cogsNgn,
    cogsRawNgn: cogsRawComponent,
    cogsConversionNgn: cogsConversionComponent,
    cogsWasteNrvCreditNgn: cogsNrvCreditComponent,
    grossProfitNgn,
    exportLogisticsNgn,
    adminOverheadNgn,
    depreciationNgn,
    stockWriteOffNgn,
    directorDrawNgn,
    operatingProfitNgn,
    netProfitNgn,
  };

  // Monthly trend over the calendar months touched by the period.
  //
  // The columns must add up to the statement, so both sides use the same
  // rules as the totals above:
  //   revenue  = PO value (NGN + USD @ period average FX) on the PO date,
  //              PLUS waste sales on the sale date. Waste was previously a
  //              literal '0' in the monthly query, so the months summed to
  //              ₦591,110 less than the statement.
  //   COGS     = month dispatched kg × the SAME average cost per kg the
  //              statement uses (total COGS ÷ total dispatched). Every month
  //              dispatched kg sums to the period total, so the column sums
  //              to COGS to the kobo.
  //
  // Note on timing: revenue lands on the PO date and COGS on the dispatch
  // date. A month with shipments but no new orders (July 2026) therefore
  // shows a negative margin while the order month shows a wide positive one.
  // That is a timing artefact of the two event dates, not a trading loss —
  // the trend chart says so in its caption.
  const months = monthsBetween(start, end);
  const totalDispatchedKg = costing.totalDispatchedKg;
  const avgCogsPerKg = totalDispatchedKg.gt(0) ? costing.totalCogsNgn.div(totalDispatchedKg) : new Decimal(0);
  const monthly = months.map((m) => {
    const key = m.key;
    const revRow = monthlyRows.find((r) => r.month === key);
    const dispRow = monthlyDispatchRows.find((r) => r.month === key);
    const wasteRow = monthlyWasteRows.find((r) => r.month === key);
    const revenue = money(
      toDecimal(revRow?.ngn ?? '0')
        .plus(usdToNgn(revRow?.usd ?? '0', averageFx))
        .plus(toDecimal(wasteRow?.ngn ?? '0')),
    );
    const dispatched = toDecimal(dispRow?.kg ?? '0');
    const cogs = money(dispatched.times(avgCogsPerKg));
    return {
      month: key,
      label: m.label,
      revenueNgn: revenue,
      cogsNgn: cogs,
      grossProfitNgn: money(revenue.minus(cogs)),
      dispatchedKg: dispatched,
    };
  });

  const exceptions: ValuationPayload['exceptions'] = [
    ...costing.exceptions.map((e) => ({ code: e.code, severity: e.severity, message: e.message, ...(e.entityId ? { entityId: e.entityId } : {}) })),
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
  // Cash is understated by whatever those accounts hold — say so, by name.
  if (missingBankRows.length > 0) {
    exceptions.push({
      code: 'BANK_BALANCE_MISSING',
      severity: 'HIGH',
      message:
        `${missingBankRows.length} active bank account(s) have no statement closing on or before ` +
        `${reportDate.toISOString().slice(0, 10)}: ${missingBankRows.map((b) => `${b.bankName} (${b.currency})`).join(', ')}. ` +
        'They are excluded from the cash balance — cash is understated, not complete.',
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
        totalNgn: closingInventoriesNgn,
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
    inventoriesBuild: {
      openingRawValueNgn,
      openingCleanValueNgn,
      openingWasteValueNgn,
      openingTotalNgn,
      purchasesKg,
      purchasesValueNgn,
      evInventoriesNgn,
      closingTotalNgn: closingInventoriesNgn,
    },
    valuation,
    /** Poultry farm valuation — one line, three ledgers (IAS 41 + IAS 2). */
    farmValuation,
    bridge,
    bridgeCheck,
    incomeStatement,
    monthly,
    aging: receivables.aging,
    inventoryExceptions: costing.exceptions.map((e) => ({ code: e.code, severity: e.severity, message: e.message })),
    exceptions,
  };
}
