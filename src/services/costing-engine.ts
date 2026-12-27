/**
 * ============================================================================
 *  COSTING ENGINE — IAS 2 Weighted Average Cost (AVCO)
 *  ---------------------------------------------------------------------------
 *  Pure, framework-agnostic. Computes:
 *
 *    1. Raw material cost of a production run  = raw_used_kg × raw AVCO/KG
 *    2. Conversion cost allocated to the run    = DIRECT_FACTORY expenses for
 *                                                 the period × (run output /
 *                                                 period total output)
 *    3. By-product NRV credit                    = Σ(kg × NRV/kg) over all 8
 *                                                  by-products + unseen loss
 *    4. Clean unit cost                          = (raw + conversion − NRV) /
 *                                                  clean_output_kg
 *    5. Dispatch-matched COGS                     = qty dispatched × AVCO/KG
 *
 *  IAS 2 (Inventories): cost includes conversion costs; by-product realisable
 *  value is deducted from the cost of the main product rather than recognised
 *  as revenue. A negative clean unit cost is impossible in normal operations —
 *  if NRV credits exceed raw + conversion, an `AccountingException` is raised
 *  rather than silently flooring at zero.
 *
 *  All maths is Decimal. `number` never touches money or weight here.
 * ============================================================================
 */

import { Decimal, money, pct, rate, toDecimal } from '@/lib/money';

import { AccountingException, type ExceptionDetail } from './errors';

export interface WasteByProductsKg {
  redGumKg: string;
  dangerKg: string;
  stoneGumKg: string;
  tsakiKg: string;
  dustKg: string;
  grade3Kg: string;
  powderKg: string;
  grade2SpecialKg: string;
  unseenLossKg: string;
}

/** NRV per KG per waste grade (NGN). Missing grades default to 0. */
export type WasteNrvMap = Partial<Record<keyof WasteByProductsKg, string>>;

export interface RawAvcoInput {
  /** Opening raw qty (KG). */
  openingQtyKg: string;
  /** Opening raw value (NGN). */
  openingValueNgn: string;
  /** Approved purchases in the period. */
  purchases: ReadonlyArray<{ qtyKg: string; totalNgn: string }>;
}

export interface RawAvcoResult {
  totalQtyKg: Decimal;
  totalValueNgn: Decimal;
  avcoPerKg: Decimal;
}

/**
 * Weighted average cost per KG for raw stock:
 *   (opening value + Σ purchase value) / (opening qty + Σ purchase qty)
 * Returns avco = 0 when total qty is 0 (no stock → no unit cost).
 */
export function rawAvco(input: RawAvcoInput): RawAvcoResult {
  let qty = toDecimal(input.openingQtyKg);
  let value = toDecimal(input.openingValueNgn);
  for (const p of input.purchases) {
    qty = qty.plus(toDecimal(p.qtyKg));
    value = value.plus(toDecimal(p.totalNgn));
  }
  const avco = qty.gt(0) ? value.div(qty) : new Decimal(0);
  return {
    totalQtyKg: qty,
    totalValueNgn: money(value),
    avcoPerKg: rate(avco),
  };
}

export interface RunCostingInput {
  /** Raw mass fed into the line this run (KG). */
  rawUsedKg: string;
  /** Clean output this run (KG). */
  cleanOutputKg: string;
  /** Raw AVCO per KG (NGN) applied to the raw input. */
  rawAvcoPerKg: string;
  /** Total DIRECT_FACTORY conversion cost pool for the period (NGN). */
  periodConversionPoolNgn: string;
  /** Total clean output for the whole period across all runs (KG). */
  periodTotalCleanOutputKg: string;
  /** By-product quantities produced by this run (KG). */
  byProducts: WasteByProductsKg;
  /** NRV per KG per by-product grade (NGN). Defaults to 0 for unlisted. */
  nrvPerKg: WasteNrvMap;
}

export interface RunCostingResult {
  rawCostNgn: Decimal;
  conversionAllocatedNgn: Decimal;
  byProductNrvCreditNgn: Decimal;
  netCleanCostNgn: Decimal;
  cleanUnitCostPerKg: Decimal;
  /** Yield = clean / raw, e.g. "78.00%". */
  yieldPct: string;
  /** Waste share = by-products total / raw, e.g. "22.00%". */
  wastePct: string;
  /** Unexplained mass gap = raw − (clean + Σ by-products), may be negative. */
  unexplainedGapKg: Decimal;
  byProductBreakdown: Array<{ grade: keyof WasteByProductsKg; qtyKg: Decimal; nrvPerKg: Decimal; creditNgn: Decimal }>;
}

const BYPRODUCT_KEYS: ReadonlyArray<keyof WasteByProductsKg> = [
  'redGumKg',
  'dangerKg',
  'stoneGumKg',
  'tsakiKg',
  'dustKg',
  'grade3Kg',
  'powderKg',
  'grade2SpecialKg',
  'unseenLossKg',
];

export function costRun(input: RunCostingInput): RunCostingResult {
  const rawUsed = toDecimal(input.rawUsedKg);
  const cleanOut = toDecimal(input.cleanOutputKg);
  const rawAvcoPerKg = toDecimal(input.rawAvcoPerKg);
  const pool = toDecimal(input.periodConversionPoolNgn);
  const periodClean = toDecimal(input.periodTotalCleanOutputKg);

  const rawCost = money(rawUsed.times(rawAvcoPerKg));

  // Conversion cost allocated by clean output share. If no period output is
  // known, allocate nothing (caller must supply period totals).
  const share = periodClean.gt(0) ? cleanOut.div(periodClean) : new Decimal(0);
  const conversionAllocated = money(pool.times(share));

  let byProductTotal = new Decimal(0);
  let nrvCredit = new Decimal(0);
  const breakdown: RunCostingResult['byProductBreakdown'] = [];

  for (const grade of BYPRODUCT_KEYS) {
    const qty = toDecimal(input.byProducts[grade]);
    const nrv = toDecimal(input.nrvPerKg[grade]);
    const credit = money(qty.times(nrv));
    byProductTotal = byProductTotal.plus(qty);
    nrvCredit = nrvCredit.plus(credit);
    if (qty.gt(0) || nrv.gt(0)) {
      breakdown.push({ grade, qtyKg: qty, nrvPerKg: nrv, creditNgn: credit });
    }
  }

  const netCost = money(rawCost.plus(conversionAllocated).minus(nrvCredit));

  if (netCost.lt(0) && cleanOut.gt(0)) {
    throw new AccountingException({
      code: 'MASS_BALANCE_GAP',
      severity: 'HIGH',
      message:
        `By-product NRV credit (${nrvCredit.toFixed(2)} NGN) exceeds raw + conversion cost ` +
        `(${rawCost.plus(conversionAllocated).toFixed(2)} NGN). Check the NRV rates on the ` +
        'product master before posting this run.',
      entity: 'COSTING_RUN',
      amountNgn: netCost.toFixed(2),
    });
  }

  const cleanUnitCost = cleanOut.gt(0) ? netCost.div(cleanOut) : new Decimal(0);

  return {
    rawCostNgn: rawCost,
    conversionAllocatedNgn: conversionAllocated,
    byProductNrvCreditNgn: nrvCredit,
    netCleanCostNgn: netCost,
    cleanUnitCostPerKg: rate(cleanUnitCost),
    yieldPct: pct(cleanOut, rawUsed, 2),
    wastePct: pct(byProductTotal, rawUsed, 2),
    unexplainedGapKg: rawUsed.minus(cleanOut).minus(byProductTotal),
    byProductBreakdown: breakdown,
  };
}

export interface AvcoPoolInput {
  /** Existing clean inventory opening qty (KG). */
  openingQtyKg: string;
  /** Existing clean inventory opening value (NGN). */
  openingValueNgn: string;
  /** Runs posted this period, each with net clean cost and clean output. */
  runs: ReadonlyArray<{ cleanOutputKg: string; netCleanCostNgn: string }>;
}

export interface AvcoPoolResult {
  totalQtyKg: Decimal;
  totalValueNgn: Decimal;
  avcoPerKg: Decimal;
}

/**
 * Clean-product AVCO pool: opening clean value + Σ net run costs over
 * opening qty + Σ clean output. This is the rate dispatched COGS is matched at.
 */
export function cleanAvcoPool(input: AvcoPoolInput): AvcoPoolResult {
  let qty = toDecimal(input.openingQtyKg);
  let value = toDecimal(input.openingValueNgn);
  for (const r of input.runs) {
    qty = qty.plus(toDecimal(r.cleanOutputKg));
    value = value.plus(toDecimal(r.netCleanCostNgn));
  }
  const avco = qty.gt(0) ? value.div(qty) : new Decimal(0);
  return { totalQtyKg: qty, totalValueNgn: money(value), avcoPerKg: rate(avco) };
}

/** COGS matched to a dispatch: qty_kg × clean AVCO/KG. */
export function dispatchCogs(qtyKg: string, cleanAvcoPerKg: string): Decimal {
  return money(toDecimal(qtyKg).times(toDecimal(cleanAvcoPerKg)));
}

/**
 * Margin analysis for a quoted export contract:
 *   revenueNgn  = qty_kg × pricePerKg × (currency === 'USD' ? fx : 1)
 *   grossProfit = revenueNgn − qty_kg × landedUnitCostNgn
 *   marginPct   = grossProfit / revenueNgn
 */
export interface ContractMarginInput {
  qtyKg: string;
  unitPrice: string;
  currency: 'NGN' | 'USD';
  fxNgnPerUsd: string;
  landedUnitCostNgn: string;
}

export interface ContractMarginResult {
  revenueNgn: Decimal;
  cogsNgn: Decimal;
  grossProfitNgn: Decimal;
  marginPct: string;
  fobUsdPerMt: Decimal;
}

export function contractMargin(input: ContractMarginInput): ContractMarginResult {
  const qty = toDecimal(input.qtyKg);
  const fx = input.currency === 'USD' ? toDecimal(input.fxNgnPerUsd) : new Decimal(1);
  const pricePerKgNgn = toDecimal(input.unitPrice).times(fx);
  const revenue = money(qty.times(pricePerKgNgn));
  const cogs = money(qty.times(toDecimal(input.landedUnitCostNgn)));
  const profit = revenue.minus(cogs);

  // Breakeven FOB USD/MT from the landed NGN unit cost.
  const fxForUsd = toDecimal(input.fxNgnPerUsd).gt(0) ? toDecimal(input.fxNgnPerUsd) : new Decimal(1);
  const fobUsdPerMt = rate(toDecimal(input.landedUnitCostNgn).times(1000).div(fxForUsd));

  return {
    revenueNgn: revenue,
    cogsNgn: cogs,
    grossProfitNgn: profit,
    marginPct: pct(profit, revenue, 1),
    fobUsdPerMt,
  };
}

// ============================================================================
//  IAS 2 CONVERSION COST ASSIGNMENT & PERIOD COGS MATCHING
//  ---------------------------------------------------------------------------
//  Strict separation of concerns:
//    * `inventory-engine.ts` owns QUANTITY (reconciled KG per stage).
//    * this file owns VALUE: raw AVCO, conversion cost assignment, clean unit
//      cost, and dispatch-matched COGS.
//
//  IAS 2 (para 14) — cost of conversion includes a systematic allocation of
//  fixed and variable production overheads. By-products are measured at NRV
//  and that NRV is DEDUCTED from the cost of the main product:
//
//    Net cost assigned to clean
//       = Raw consumed KG × Raw AVCO/KG
//       + Allocated DIRECT_FACTORY conversion cost
//       − (Waste generated KG × product waste NRV/KG)
//
//    Clean unit cost = Net cost assigned to clean ÷ Clean generated KG
//
//  The clean unit cost is NOT clamped to be ≥ raw AVCO: if a by-product NRV
//  credit legitimately pushes it below the raw input cost, that is the true
//  IAS 2 answer and it is reported. Only a NEGATIVE clean cost (NRV credit
//  exceeding raw + conversion) is an exception.
// ============================================================================

export interface CleanCostAssignmentInput {
  /** Reconciled raw KG consumed in the period (from the quantity engine). */
  rawConsumedKg: string;
  /** Raw weighted-average cost per KG (NGN) up to period end. */
  rawAvcoPerKg: string;
  /** Allocated DIRECT_FACTORY conversion cost for this product / period. */
  directFactoryPoolNgn: string;
  /** Reconciled clean output KG for the period. */
  cleanGeneratedKg: string;
  /** Reconciled total by-product KG generated in the period. */
  wasteGeneratedKg: string;
  /** Configurable waste NRV per KG (NGN) applied to the by-product credit. */
  wasteNrvPerKg: string;
}

export interface CleanCostAssignmentResult {
  rawCostNgn: Decimal;
  conversionCostNgn: Decimal;
  wasteNrvCreditNgn: Decimal;
  netCostAssignedNgn: Decimal;
  cleanUnitCostPerKg: Decimal;
}

/**
 * IAS 2 cost assignment for one product over one period.
 * Returns the exact clean unit cost (Decimal, 4dp) with no clamping.
 */
export function assignCleanCost(input: CleanCostAssignmentInput): CleanCostAssignmentResult {
  const rawKg = toDecimal(input.rawConsumedKg);
  const rawAvco = toDecimal(input.rawAvcoPerKg);
  const pool = toDecimal(input.directFactoryPoolNgn);
  const cleanKg = toDecimal(input.cleanGeneratedKg);
  const wasteKg = toDecimal(input.wasteGeneratedKg);
  const nrvPerKg = toDecimal(input.wasteNrvPerKg);

  const rawCost = money(rawKg.times(rawAvco));
  const conversion = money(pool);
  const nrvCredit = money(wasteKg.times(nrvPerKg));
  const netCost = money(rawCost.plus(conversion).minus(nrvCredit));
  const unitCost = cleanKg.gt(0) ? rate(netCost.div(cleanKg)) : new Decimal(0);

  return {
    rawCostNgn: rawCost,
    conversionCostNgn: conversion,
    wasteNrvCreditNgn: nrvCredit,
    netCostAssignedNgn: netCost,
    cleanUnitCostPerKg: unitCost,
  };
}

/** Convenience wrapper: dispatch-matched COGS at the clean unit cost. */
export function cleanCogsForDispatch(dispatchedKg: string, cleanUnitCostPerKg: string): Decimal {
  return dispatchCogs(dispatchedKg, cleanUnitCostPerKg);
}

/**
 * Allocate a period DIRECT_FACTORY cost pool across products by share of
 * clean output. Pure; used so per-product unit costs sum to the pool.
 */
export function allocateConversionByOutput(
  poolNgn: string,
  products: ReadonlyArray<{ productId: string; cleanGeneratedKg: string }>,
): Map<string, Decimal> {
  const pool = toDecimal(poolNgn);
  const total = products.reduce((a, p) => a.plus(toDecimal(p.cleanGeneratedKg)), new Decimal(0));
  const out = new Map<string, Decimal>();
  for (const p of products) {
    const kg = toDecimal(p.cleanGeneratedKg);
    out.set(p.productId, total.gt(0) ? money(pool.times(kg.div(total))) : new Decimal(0));
  }
  return out;
}

export interface PeriodCostingProductRow {
  productId: string;
  legacyCode: string;
  name: string;
  rawConsumedKg: Decimal;
  rawAvcoPerKg: Decimal;
  rawCostNgn: Decimal;
  conversionAllocatedNgn: Decimal;
  wasteGeneratedKg: Decimal;
  wasteNrvPerKg: Decimal;
  wasteNrvCreditNgn: Decimal;
  netCostAssignedNgn: Decimal;
  cleanGeneratedKg: Decimal;
  cleanUnitCostPerKg: Decimal;
  dispatchedKg: Decimal;
  cogsNgn: Decimal;
  closingCleanKg: Decimal;
  closingCleanValueNgn: Decimal;
  closingRawKg: Decimal;
  closingRawValueNgn: Decimal;
  closingWasteKg: Decimal;
  closingWasteValueNgn: Decimal;
  /**
   * Opening stock — the RECONCILED store balance at the period start (the
   * inventory position's opening kg, which already carries every posted
   * stock count), valued at this period's unit values. Opening is anchored
   * to what is physically in store at the start of the period; it is never
   * derived back from the closing figure, which can drift with movement
   * capture. Opening + purchases is the stock the enterprise valuation
   * captures (see valuation-engine).
   */
  openingRawKg: Decimal;
  openingCleanKg: Decimal;
  openingWasteKg: Decimal;
  openingRawValueNgn: Decimal;
  openingCleanValueNgn: Decimal;
  openingWasteValueNgn: Decimal;
  openingValueNgn: Decimal;
  /** Approved stock purchases inside the period (invoice qty and value). */
  purchasesKg: Decimal;
  purchasesValueNgn: Decimal;
}

export interface WriteOffLine {
  productId: string;
  legacyCode: string;
  stage: string;
  wasteGrade: string | null;
  qtyKg: Decimal;
  valueNgn: Decimal;
  countDate: string | null;
  postedAt: string | null;
  /** How many reconciliation rows this line aggregates. */
  rows: number;
}

export interface PeriodCosting {
  periodStart: Date;
  periodEnd: Date;
  directFactoryPoolNgn: Decimal;
  totalRawConsumedKg: Decimal;
  totalCleanGeneratedKg: Decimal;
  totalDispatchedKg: Decimal;
  totalCogsNgn: Decimal;
  /** Opening stock value by stage — reconciled store balances at period start. */
  totalOpeningRawValueNgn: Decimal;
  totalOpeningCleanValueNgn: Decimal;
  totalOpeningWasteValueNgn: Decimal;
  totalOpeningValueNgn: Decimal;
  /** Approved stock purchases inside the period (kg and value at invoice). */
  totalPurchasesKg: Decimal;
  totalPurchasesValueNgn: Decimal;
  /** The write-off charged in the P&L: the posted STOCK_WRITE_OFF expense when
   *  one exists, otherwise the computed value of count resets posted with no
   *  value (adjustment_value_ngn null or 0). Zero when every count is valued. */
  inventoryWriteOffNgn: Decimal;
  writeOffLines: WriteOffLine[];
  /** What the unvalued count rows are worth at ledger unit cost, whatever was
   *  posted. Equals `inventoryWriteOffNgn` until the expense is posted. */
  unpostedWriteOffNgn: Decimal;
  /** The posted expense that carries the charge (zero when nothing is posted). */
  postedWriteOffNgn: Decimal;
  postedWriteOffRefs: string[];
  /** PO tonnage that shipped but whose dispatch lost its purchase_order_id. */
  unlinkedDispatchKg: Decimal;
  /** PO value (contract currency) with no shipment behind it at all. */
  unsupportedRevenueAmount: Decimal;
  /** Months ('YYYY-MM') in which unlinked shipments / unsupported revenue sit. */
  unlinkedPoMonths: string[];
  unsupportedPoMonths: string[];
  products: PeriodCostingProductRow[];
  exceptions: ExceptionDetail[];
}

interface CostingPurchaseRow {
  product_id: string;
  qty_kg: string;
  total_ngn: string;
}

interface PoolRow {
  product_id: string;
  pool_ngn: string;
}

/**
 * Period costing across products in a bounded number of queries (one per
 * concern — never one per product):
 *   1. `getInventoryPosition` — reconciled KG (single CTE).
 *   2. Raw purchases up to period end, grouped by product — raw AVCO.
 *   3. DIRECT_FACTORY expense pool in the period, grouped by product tag
 *      (expenses are not product-linked; the whole pool is allocated by
 *      clean-output share).
 *   4. Dispatched KG in the period, grouped by product.
 *   6. Approved purchases INSIDE the period — the purchase stock added to
 *      the opening store balance (the cumulative query in (2) feeds AVCO).
 *   5. Approved/completed POs in the period without a dispatch — mismatch
 *      control (`DISPATCH_REVENUE_MISMATCH`), never a silent substitution of
 *      PO tonnage for missing dispatches.
 */
export async function getPeriodCosting(periodStart: Date, periodEnd: Date): Promise<PeriodCosting> {
  const { db } = await import('@/lib/db');
  const { getInventoryPosition } = await import('./inventory-engine');

  const [position, purchaseRows, poolRows, dispatchRows, poRows, resetRows, postedWriteOffRows, inPeriodPurchaseRows] = await Promise.all([
    getInventoryPosition(periodStart, periodEnd),
    db.$queryRawUnsafe<CostingPurchaseRow[]>(
      `SELECT sp.product_id, SUM(sp.qty_kg)::text AS qty_kg, SUM(sp.total_ngn)::text AS total_ngn
       FROM public.stock_purchases sp
       WHERE sp.status = 'APPROVED' AND sp.purchase_date < $1::date
       GROUP BY sp.product_id`,
      periodEnd,
    ),
    db.$queryRawUnsafe<Array<{ total: string }>>(
      `SELECT COALESCE(SUM(e.amount_ngn), 0)::text AS total
       FROM public.expenses e
       WHERE e.status IN ('APPROVED','PAID') AND e.cost_bucket = 'DIRECT_FACTORY'
         AND e.expense_date >= $1::date AND e.expense_date < $2::date`,
      periodStart,
      periodEnd,
    ),
    db.$queryRawUnsafe<Array<{ product_id: string; kg: string }>>(
      `SELECT d.product_id, COALESCE(SUM(d.qty_kg), 0)::text AS kg
       FROM public.dispatches d
       WHERE d.status <> 'CANCELLED' AND d.dispatch_date >= $1::date AND d.dispatch_date < $2::date
       GROUP BY d.product_id`,
      periodStart,
      periodEnd,
    ),
    db.$queryRawUnsafe<Array<{
      id: string; po_number: string; product_id: string; qty_kg: string; status: string;
      customer_id: string;
      po_month: string; currency: string; total_amount: string;
      linked_month: string | null;
      cand_month: string | null; cand_kg: string | null; cand_dispatch_count: string | null;
      cand_product_mismatch: boolean | null;
    }>>(
      // Every approved PO in the period, with the two facts that decide how
      // its revenue is supported:
      //   linked_month  — the month of a dispatch that carries purchase_order_id
      //                   (the link exists; the shipment proves the sale).
      //   cand_*        — dispatches for the SAME CUSTOMER captured without a
      //                   purchase_order_id in a window around the PO date.
      //                   Season 2026 shipped 44,000 kg for a 44,000 kg PO as
      //                   two 22,000 kg dispatches, so the test is the
      //                   CUSTOMER-WIDE tonnage, not a single row.
      //                   cand_product_mismatch records that the shipment was
      //                   booked against a different product — evidence that
      //                   the dispatch itself needs correcting, not only a link.
      `SELECT po.id, po.po_number, po.product_id, po.qty_kg::text AS qty_kg,
              po.fulfillment_status::text AS status, po.customer_id,
              to_char(date_trunc('month', po.po_date), 'YYYY-MM') AS po_month,
              po.currency::text AS currency, po.total_amount::text AS total_amount,
              (SELECT to_char(date_trunc('month', MIN(d.dispatch_date)), 'YYYY-MM')
                 FROM public.dispatches d
                WHERE d.purchase_order_id = po.id AND d.status <> 'CANCELLED') AS linked_month,
              cand.month AS cand_month,
              cand.kg::text AS cand_kg,
              cand.n::text AS cand_dispatch_count,
              cand.product_mismatch AS cand_product_mismatch
       FROM public.purchase_orders po
       LEFT JOIN LATERAL (
         SELECT to_char(date_trunc('month', MIN(d.dispatch_date)), 'YYYY-MM') AS month,
                SUM(d.qty_kg) AS kg,
                COUNT(*) AS n,
                BOOL_OR(d.product_id <> po.product_id) AS product_mismatch
         FROM public.dispatches d
         WHERE d.status <> 'CANCELLED'
           AND d.purchase_order_id IS NULL
           AND d.customer_id = po.customer_id
           AND d.dispatch_date >= po.po_date - INTERVAL '7 days'
           AND d.dispatch_date <= po.po_date + INTERVAL '210 days'
       ) cand ON TRUE
       WHERE po.status IN ('APPROVED','COMPLETED')
         AND po.po_date >= $1::date AND po.po_date < $2::date
       ORDER BY po.po_date`,
      periodStart,
      periodEnd,
    ),
    db.$queryRawUnsafe<Array<{
      product_id: string; stage: string; waste_grade: string | null;
      qty: string; count_date: string | null; posted_at: string | null; rows: string;
    }>>(
      // Stock-count adjustments dated in the period that were posted with NO
      // value. A count that removes 53,000 kg of clean stock must remove the
      // carrying value with it; posting qty only leaves the balance sheet
      // short and the P&L silent — the ₦189.8 M gap found in season 2026.
      // Rows posted more than a week after the count date are the books-reset
      // case: the count was back-dated to close the season.
      `SELECT r.product_id, r.stage::text AS stage, r.waste_grade::text AS waste_grade,
              SUM(r.adjustment_qty_kg)::text AS qty,
              MIN(r.count_date)::text AS count_date,
              MIN(r.posted_at)::text AS posted_at,
              COUNT(*)::text AS rows
       FROM public.stock_reconciliations r
       WHERE r.status = 'POSTED'
         AND r.is_opening_stock = FALSE
         AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) >= $1::date
         AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) <  $2::date
         AND r.adjustment_qty_kg <> 0
         -- NULL = nobody valued the row. An explicit 0.00 is a valuation: a
         -- product with no clean production carries its clean stock at zero.
         AND r.adjustment_value_ngn IS NULL
       GROUP BY r.product_id, r.stage::text, r.waste_grade::text`,
      periodStart,
      periodEnd,
    ),
    // The write-off as POSTED: an approved/paid expense in the STOCK_WRITE_OFF
    // bucket for this period. Once a count reset has been valued on its
    // reconciliation row, the expense below carries it — and this query is what
    // stops the engine charging the same naira a second time.
    db.$queryRawUnsafe<Array<{ total: string; refs: string }>>(
      `SELECT COALESCE(SUM(e.amount_ngn), 0)::text AS total,
              COALESCE(string_agg(e.expense_ref, ', ' ORDER BY e.expense_ref), '') AS refs
       FROM public.expenses e
       WHERE e.status IN ('APPROVED','PAID')
         AND e.cost_bucket = 'STOCK_WRITE_OFF'
         AND e.expense_date >= $1::date AND e.expense_date < $2::date`,
      periodStart,
      periodEnd,
    ),
    // Approved purchases INSIDE the period — the purchase stock the opening
    // balance is built up by. (The AVCO query above is cumulative to period
    // end; this slice is what the period itself bought.)
    db.$queryRawUnsafe<CostingPurchaseRow[]>(
      `SELECT sp.product_id, SUM(sp.qty_kg)::text AS qty_kg, SUM(sp.total_ngn)::text AS total_ngn
       FROM public.stock_purchases sp
       WHERE sp.status = 'APPROVED' AND sp.purchase_date >= $1::date AND sp.purchase_date < $2::date
       GROUP BY sp.product_id`,
      periodStart,
      periodEnd,
    ),
  ]);
  void poolRows;

  const exceptions: ExceptionDetail[] = [];
  const products = position.products;

  // Raw AVCO per product from approved purchases up to period end.
  const avcoByProduct = new Map<string, Decimal>();
  for (const r of purchaseRows) {
    const qty = toDecimal(r.qty_kg);
    const value = toDecimal(r.total_ngn);
    avcoByProduct.set(r.product_id, qty.gt(0) ? rate(value.div(qty)) : new Decimal(0));
  }

  // TOTAL DIRECT_FACTORY pool → allocate by clean output share.
  const totalPool = money(toDecimal(poolRows[0]?.total ?? '0'));
  const allocation = allocateConversionByOutput(
    totalPool.toFixed(2),
    products.map((p) => ({ productId: p.productId, cleanGeneratedKg: p.cleanGeneratedKg.toFixed(3) })),
  );

  const dispatchedByProduct = new Map<string, Decimal>();
  for (const r of dispatchRows) dispatchedByProduct.set(r.product_id, toDecimal(r.kg));

  const purchasesByProduct = new Map<string, { qtyKg: Decimal; valueNgn: Decimal }>();
  for (const r of inPeriodPurchaseRows) {
    purchasesByProduct.set(r.product_id, { qtyKg: toDecimal(r.qty_kg), valueNgn: money(r.total_ngn) });
  }

  // Product waste NRV is configurable on the product master.
  const nrvByProduct = new Map<string, Decimal>();
  {
    const nrvRows = await db.$queryRawUnsafe<Array<{ id: string; default_waste_nrv_per_kg: string }>>(
      `SELECT id, default_waste_nrv_per_kg::text AS default_waste_nrv_per_kg FROM public.products`,
    );
    for (const r of nrvRows) nrvByProduct.set(r.id, toDecimal(r.default_waste_nrv_per_kg));
  }

  let totalRawConsumed = new Decimal(0);
  let totalCleanGenerated = new Decimal(0);
  let totalDispatched = new Decimal(0);
  let totalCogs = new Decimal(0);
  let totalOpeningRawValue = new Decimal(0);
  let totalOpeningCleanValue = new Decimal(0);
  let totalOpeningWasteValue = new Decimal(0);
  let totalPurchasesKg = new Decimal(0);
  let totalPurchasesValue = new Decimal(0);

  const rows: PeriodCostingProductRow[] = products.map((p) => {
    const rawAvco = avcoByProduct.get(p.productId) ?? new Decimal(0);
    const conversion = allocation.get(p.productId) ?? new Decimal(0);
    const nrv = nrvByProduct.get(p.productId) ?? new Decimal(0);

    const assigned = assignCleanCost({
      rawConsumedKg: p.rawUsedKg.toFixed(3),
      rawAvcoPerKg: rawAvco.toFixed(4),
      directFactoryPoolNgn: conversion.toFixed(2),
      cleanGeneratedKg: p.cleanGeneratedKg.toFixed(3),
      wasteGeneratedKg: p.wasteGeneratedKg.toFixed(3),
      wasteNrvPerKg: nrv.toFixed(2),
    });

    if (assigned.netCostAssignedNgn.lt(0) && p.cleanGeneratedKg.gt(0)) {
      exceptions.push({
        code: 'MASS_BALANCE_GAP',
        severity: 'HIGH',
        message:
          `IAS 2 cost assignment for ${p.name} is negative (${assigned.netCostAssignedNgn.toFixed(2)} NGN): ` +
          'the by-product NRV credit exceeds raw plus conversion cost. Review the waste NRV on the product master.',
        entity: 'PRODUCT',
        entityId: p.productId,
        amountNgn: assigned.netCostAssignedNgn.toFixed(2),
      });
    }

    const dispatched = dispatchedByProduct.get(p.productId) ?? new Decimal(0);
    const cogs = cleanCogsForDispatch(dispatched.toFixed(3), assigned.cleanUnitCostPerKg.toFixed(4));

    totalRawConsumed = totalRawConsumed.plus(p.rawUsedKg);
    totalCleanGenerated = totalCleanGenerated.plus(p.cleanGeneratedKg);
    totalDispatched = totalDispatched.plus(dispatched);
    totalCogs = totalCogs.plus(cogs);

    // Closing stock values: raw at AVCO, clean at IAS 2 unit cost, waste at NRV.
    const closingRawValue = money(p.rawClosingKg.times(rawAvco));
    const closingCleanValue = money(p.cleanClosingKg.times(assigned.cleanUnitCostPerKg));
    const closingWasteValue = money(p.wasteClosingKg.times(nrv));

    // Opening stock value: the reconciled store balances at period start,
    // valued at this period's unit values (raw AVCO, clean IAS 2 unit cost,
    // waste NRV). Anchored to the counted store stock — independent of the
    // closing figure above, which is reported alongside for the build.
    const openingRawValue = money(p.rawOpeningKg.times(rawAvco));
    const openingCleanValue = money(p.cleanOpeningKg.times(assigned.cleanUnitCostPerKg));
    const openingWasteValue = money(p.wasteOpeningKg.times(nrv));
    const openingValue = money(openingRawValue.plus(openingCleanValue).plus(openingWasteValue));
    const purchases = purchasesByProduct.get(p.productId) ?? { qtyKg: new Decimal(0), valueNgn: new Decimal(0) };

    totalOpeningRawValue = totalOpeningRawValue.plus(openingRawValue);
    totalOpeningCleanValue = totalOpeningCleanValue.plus(openingCleanValue);
    totalOpeningWasteValue = totalOpeningWasteValue.plus(openingWasteValue);
    totalPurchasesKg = totalPurchasesKg.plus(purchases.qtyKg);
    totalPurchasesValue = totalPurchasesValue.plus(purchases.valueNgn);

    return {
      productId: p.productId,
      legacyCode: p.legacyCode,
      name: p.name,
      rawConsumedKg: p.rawUsedKg,
      rawAvcoPerKg: rawAvco,
      rawCostNgn: assigned.rawCostNgn,
      conversionAllocatedNgn: assigned.conversionCostNgn,
      wasteGeneratedKg: p.wasteGeneratedKg,
      wasteNrvPerKg: nrv,
      wasteNrvCreditNgn: assigned.wasteNrvCreditNgn,
      netCostAssignedNgn: assigned.netCostAssignedNgn,
      cleanGeneratedKg: p.cleanGeneratedKg,
      cleanUnitCostPerKg: assigned.cleanUnitCostPerKg,
      dispatchedKg: dispatched,
      cogsNgn: cogs,
      closingCleanKg: p.cleanClosingKg,
      closingCleanValueNgn: closingCleanValue,
      closingRawKg: p.rawClosingKg,
      closingRawValueNgn: closingRawValue,
      closingWasteKg: p.wasteClosingKg,
      closingWasteValueNgn: closingWasteValue,
      openingRawKg: p.rawOpeningKg,
      openingCleanKg: p.cleanOpeningKg,
      openingWasteKg: p.wasteOpeningKg,
      openingRawValueNgn: openingRawValue,
      openingCleanValueNgn: openingCleanValue,
      openingWasteValueNgn: openingWasteValue,
      openingValueNgn: openingValue,
      purchasesKg: purchases.qtyKg,
      purchasesValueNgn: purchases.valueNgn,
    };
  });

  // ---- Books-reset write-off ----------------------------------------------------
  // Two states, and the accounting treatment differs:
  //
  //   1. POSTED. A stock write-off expense exists in the STOCK_WRITE_OFF bucket
  //      for this period. That is the charge; the P&L line is that expense and
  //      nothing is recomputed here. (Charging it again from the count rows is
  //      the double-count the ₦191.2 M figure would have become.)
  //   2. UNPOSTED. No expense and no value on the count rows. The engine still
  //      values the movement at the ledger's own unit cost so the page can state
  //      what left the books instead of showing a silent zero, and raises
  //      BOOKS_RESET as an open control break.
  const postedWriteOffNgn = money(toDecimal(postedWriteOffRows[0]?.total ?? '0'));
  const postedWriteOffRefs = (postedWriteOffRows[0]?.refs ?? '')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean);

  // ---- Books-reset write-off: value the counts that were posted with none ----
  // A posted count that moves kg but carries no value leaves the balance sheet
  // and the P&L disagreeing. Value it here at the same unit cost the ledger
  // uses (raw AVCO / clean IAS 2 unit cost / waste NRV), so the dashboard can
  // state the number that left the books instead of a silent zero.
  const costByProduct = new Map(rows.map((r) => [r.productId, r]));
  const writeOffLines: WriteOffLine[] = resetRows.map((r) => {
    const row = costByProduct.get(r.product_id);
    const qtyKg = toDecimal(r.qty);
    const unit = !row
      ? new Decimal(0)
      : r.stage === 'RAW'
        ? row.rawAvcoPerKg
        : r.stage === 'CLEAN'
          ? row.cleanUnitCostPerKg
          : row.wasteNrvPerKg;
    return {
      productId: r.product_id,
      legacyCode: row?.legacyCode ?? r.product_id,
      stage: r.stage,
      wasteGrade: r.waste_grade,
      qtyKg,
      valueNgn: money(qtyKg.times(unit)),
      countDate: r.count_date ? r.count_date.slice(0, 10) : null,
      postedAt: r.posted_at ? r.posted_at.slice(0, 19) : null,
      rows: Number(r.rows),
    };
  });
  // The carrying value that left the books is the SIGNED sum: a count that
  // adds 4,000 kg back reduces the loss, and a count that removes 22,000 kg
  // increases it. `inventoryWriteOffNgn` is reported as a positive loss
  // magnitude, with the sign carried separately in `writeOffNetKg`.
  const writeOffSignedNgn = money(writeOffLines.reduce((a, w) => a.plus(w.valueNgn), new Decimal(0)));
  const writeOffNetKg = writeOffLines.reduce((a, w) => a.plus(w.qtyKg), new Decimal(0));
  const unpostedWriteOffNgn = writeOffSignedNgn.lt(0) ? money(writeOffSignedNgn.negated()) : money(0);
  // Once the expense is posted, the P&L line is the expense (it is authoritative
  // and carries a real journal reference); the computed figure survives only as
  // the `unpostedWriteOffNgn` control total.
  const inventoryWriteOffNgn = postedWriteOffNgn.gt(0) ? postedWriteOffNgn : unpostedWriteOffNgn;
  // Only a NET loss is a write-off. Seven waste rows that reclassify 20,406 kg
  // between grades net to zero kg and zero naira — that is a grade correction,
  // not value leaving the books, and raising "₦0.00 of inventory left the
  // balance sheet" as a CRITICAL break is a false alarm.
  if (writeOffLines.length > 0 && postedWriteOffNgn.isZero() && unpostedWriteOffNgn.gt(0)) {
    const netKg = writeOffNetKg;
    // A count posted well after the day it claims to count is the back-dated
    // books reset, not a store check.
    const latePosting = writeOffLines.filter((w) => {
      if (!w.countDate || !w.postedAt) return false;
      const counted = Date.parse(`${w.countDate}T00:00:00Z`);
      const posted = Date.parse(`${w.postedAt.replace(' ', 'T')}Z`);
      return Number.isFinite(counted) && Number.isFinite(posted) && posted - counted > 7 * 86400_000;
    });
    const totalRows = writeOffLines.reduce((a, w) => a + w.rows, 0);
    const lateRows = latePosting.reduce((a, w) => a + w.rows, 0);
    exceptions.push({
      code: 'BOOKS_RESET',
      severity: 'CRITICAL',
      message:
        `${totalRows} stock-count posting(s) moved ${netKg.abs().toFixed(3)} kg ` +
        `(net ${netKg.gte(0) ? '+' : '−'}${netKg.abs().toFixed(3)} kg) with NO carrying value posted. ` +
        `At the ledger's own unit cost that is ₦${inventoryWriteOffNgn.abs().toFixed(2)} of inventory that left ` +
        'the balance sheet without an expense. ' +
        (lateRows > 0
          ? `${lateRows} of them were posted more than 7 days after the count date — a back-dated reset ` +
            'rather than a store check. '
          : '') +
        'Post the write-off to the income statement, or reverse the count.',
      entity: 'STOCK_RECONCILIATION',
      amountNgn: inventoryWriteOffNgn.toFixed(2),
      qtyKg: netKg.toFixed(3),
    });
  }

  // Dispatch / revenue control: every approved PO in the period, classified by
  // whether a shipment actually supports it. Three cases, and the old code
  // collapsed them all into "revenue cannot be matched to COGS":
  //
  //   a) a dispatch carries purchase_order_id          -> linked, fine.
  //   b) no linked dispatch, but the customer has the same tonnage sitting in
  //      unlinked dispatches                           -> the goods shipped.
  //      The dispatch lost its purchase_order_id. That is a linkage defect,
  //      not missing revenue; COGS is already matched to the shipment.
  //      DISPATCH_PO_UNLINKED (MEDIUM).
  //   c) nothing at all shipped                        -> the revenue has no
  //      shipment behind it. DISPATCH_REVENUE_MISMATCH (HIGH) — the DANGER.
  //
  // We still never substitute PO tonnage for COGS.
  let unlinkedDispatchKg = new Decimal(0);
  let unsupportedRevenueAmount = new Decimal(0);
  const unlinkedMonths = new Set<string>();
  const unsupportedMonths = new Set<string>();

  // A customer can hold several POs that TOGETHER match the tonnage they
  // shipped without links (NEXIRA: 22,000 + 23,000 kg against 45,000 kg of
  // unlinked dispatches), so the tonnage test is per customer, not per PO.
  const openByCustomer = new Map<string, { poKg: Decimal; candKg: Decimal; candMonth: string | null; productMismatch: boolean }>();
  for (const po of poRows) {
    if (po.linked_month) continue;
    const key = String(po.customer_id);
    const entry = openByCustomer.get(key) ?? {
      poKg: new Decimal(0),
      candKg: toDecimal(po.cand_kg ?? '0'),
      candMonth: po.cand_month,
      productMismatch: false,
    };
    entry.poKg = entry.poKg.plus(toDecimal(po.qty_kg));
    if (po.cand_kg !== null) entry.candKg = toDecimal(po.cand_kg);
    if (po.cand_month) entry.candMonth = po.cand_month;
    if (po.cand_product_mismatch) entry.productMismatch = true;
    openByCustomer.set(key, entry);
  }
  const customerTonageMatches = (customerId: string): boolean => {
    const e = openByCustomer.get(customerId);
    return !!e && e.candKg.gt(0) && e.candKg.minus(e.poKg).abs().lte(new Decimal(1));
  };

  for (const po of poRows) {
    if (po.linked_month) continue;
    const poKg = toDecimal(po.qty_kg);
    if (customerTonageMatches(po.customer_id) && po.cand_month) {
      unlinkedDispatchKg = unlinkedDispatchKg.plus(poKg);
      unlinkedMonths.add(po.cand_month);
      const entry = openByCustomer.get(String(po.customer_id));
      exceptions.push({
        code: 'DISPATCH_PO_UNLINKED',
        severity: 'MEDIUM',
        message:
          `Purchase order ${po.po_number} (${po.qty_kg} kg) has no dispatch linked to it, but unlinked ` +
          `dispatches for the same customer in ${po.cand_month} carry the same tonnage ` +
          `(${entry?.candKg.toFixed(3) ?? po.cand_kg} kg across ${entry?.poKg.toFixed(3) ?? po.qty_kg} kg of open POs). ` +
          'The goods shipped — link the dispatch to the purchase order so the shipment proves the revenue.' +
          (entry?.productMismatch
            ? ' The dispatch was also booked against a DIFFERENT product: correct the product on the dispatch.'
            : ''),
        entity: 'PURCHASE_ORDER',
        entityId: po.id,
        qtyKg: poKg.toFixed(3),
      });
      continue;
    }
    if (po.po_month) unsupportedMonths.add(po.po_month);
    unsupportedRevenueAmount = unsupportedRevenueAmount.plus(toDecimal(po.total_amount));
    exceptions.push({
      code: 'DISPATCH_REVENUE_MISMATCH',
      severity: 'HIGH',
      message:
        `Purchase order ${po.po_number} (${po.qty_kg} kg, ${po.status}) was booked in the period ` +
        'with no dispatch record and no matching shipment. ' +
        'Revenue cannot be matched to COGS until the physical dispatch is recorded.',
      entity: 'PURCHASE_ORDER',
      entityId: po.id,
      qtyKg: poKg.toFixed(3),
    });
  }

  return {
    periodStart: position.periodStart,
    periodEnd: position.periodEnd,
    directFactoryPoolNgn: totalPool,
    totalRawConsumedKg: totalRawConsumed,
    totalCleanGeneratedKg: totalCleanGenerated,
    totalDispatchedKg: totalDispatched,
    totalCogsNgn: totalCogs,
    totalOpeningRawValueNgn: totalOpeningRawValue,
    totalOpeningCleanValueNgn: totalOpeningCleanValue,
    totalOpeningWasteValueNgn: totalOpeningWasteValue,
    totalOpeningValueNgn: money(totalOpeningRawValue.plus(totalOpeningCleanValue).plus(totalOpeningWasteValue)),
    totalPurchasesKg,
    totalPurchasesValueNgn: totalPurchasesValue,
    inventoryWriteOffNgn,
    writeOffLines,
    unpostedWriteOffNgn,
    postedWriteOffNgn,
    postedWriteOffRefs,
    unlinkedDispatchKg,
    unsupportedRevenueAmount,
    unlinkedPoMonths: [...unlinkedMonths].sort(),
    unsupportedPoMonths: [...unsupportedMonths].sort(),
    products: rows,
    exceptions: [...exceptions, ...position.exceptions],
  };
}
