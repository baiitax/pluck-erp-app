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
}

export interface PeriodCosting {
  periodStart: Date;
  periodEnd: Date;
  directFactoryPoolNgn: Decimal;
  totalRawConsumedKg: Decimal;
  totalCleanGeneratedKg: Decimal;
  totalDispatchedKg: Decimal;
  totalCogsNgn: Decimal;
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
 *   5. Approved/completed POs in the period without a dispatch — mismatch
 *      control (`DISPATCH_REVENUE_MISMATCH`), never a silent substitution of
 *      PO tonnage for missing dispatches.
 */
export async function getPeriodCosting(periodStart: Date, periodEnd: Date): Promise<PeriodCosting> {
  const { db } = await import('@/lib/db');
  const { getInventoryPosition } = await import('./inventory-engine');

  const [position, purchaseRows, poolRows, dispatchRows, poRows] = await Promise.all([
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
    db.$queryRawUnsafe<Array<{ id: string; po_number: string; product_id: string; qty_kg: string; status: string }>>(
      `SELECT po.id, po.po_number, po.product_id, po.qty_kg::text AS qty_kg, po.fulfillment_status::text AS status
       FROM public.purchase_orders po
       WHERE po.status IN ('APPROVED','COMPLETED') AND po.po_date >= $1::date AND po.po_date < $2::date
         AND NOT EXISTS (SELECT 1 FROM public.dispatches d WHERE d.purchase_order_id = po.id AND d.status <> 'CANCELLED')`,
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
    };
  });

  // Dispatch / revenue mismatch: approved POs in period with zero dispatches.
  // We DO NOT substitute PO tonnage for COGS — we surface the control break.
  for (const po of poRows) {
    exceptions.push({
      code: 'DISPATCH_REVENUE_MISMATCH',
      severity: 'HIGH',
      message:
        `Purchase order ${po.po_number} (${po.qty_kg} kg, ${po.status}) was booked in the period ` +
        'with no dispatch record. Revenue cannot be matched to COGS until the physical dispatch is recorded.',
      entity: 'PURCHASE_ORDER',
      entityId: po.id,
      qtyKg: toDecimal(po.qty_kg).toFixed(3),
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
    products: rows,
    exceptions: [...exceptions, ...position.exceptions],
  };
}
