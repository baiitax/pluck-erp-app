/**
 * ============================================================================
 *  SALES & LOGISTICS — progress, deal basis and FX registry reads
 *  ---------------------------------------------------------------------------
 *  Every number these helpers return is a straight aggregation of a stored
 *  column, so a progress bar can always be traced back to the ledger:
 *
 *    Physical %  = SUM(dispatches.qty_kg) / purchase_orders.qty_kg
 *                  (CANCELLED dispatches excluded — a cancelled waybill never
 *                   left the warehouse)
 *    Financial % = SUM(customer_payments.amount in PO currency)
 *                  / purchase_orders.total_amount
 *                  (payments in another currency are converted at
 *                   customer_payments.fx_rate_at_receipt, the same convention
 *                   the receivables aging query already uses)
 *
 *  `getDealBasis()` exposes the IAS 2 clean unit cost and closing clean stock
 *  per product from the costing engine — the SAME engine the management pack
 *  prints — so a deal-authorisation card quotes one cost basis, not a copy.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, moneyNGN, toDecimal } from '@/lib/money';
import { getPeriodCosting } from '@/services/costing-engine';

/** Costing basis window: all recorded history to tomorrow (same as AVCO reads). */
export const COSTING_START = new Date(Date.UTC(2020, 0, 1));
export const costingEnd = () => new Date(Date.now() + 86_400_000);

export interface PoProgress {
  poId: string;
  poNumber: string;
  currency: 'NGN' | 'USD';
  orderedKg: Decimal;
  dispatchedKg: Decimal;
  total: Decimal;
  paid: Decimal;
  /** Unclamped percentages — a 118% dispatch is real and must be visible. */
  physicalPct: number;
  financialPct: number;
}

/** Bar width, clamped to 0–100 so an over-dispatch cannot overflow the cell. */
export const barWidth = (pct: number) => Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));

interface PoProgressSqlRow {
  id: string;
  po_number: string;
  currency: string;
  ordered_kg: string;
  total_amount: string;
  dispatched_kg: string;
  paid_amount: string;
}

/**
 * Physical and financial progress for every purchase order, keyed by PO id.
 * Two grouped sub-selects (dispatches, customer payments) joined onto the PO —
 * one round trip, no N+1.
 */
export async function getPoProgressMap(): Promise<Map<string, PoProgress>> {
  const rows = await db.$queryRawUnsafe<PoProgressSqlRow[]>(
    `SELECT po.id::text                                   AS id,
            po.po_number                                  AS po_number,
            po.currency::text                             AS currency,
            po.qty_kg::text                               AS ordered_kg,
            po.total_amount::text                         AS total_amount,
            COALESCE(d.kg, 0)::text                       AS dispatched_kg,
            COALESCE(p.paid, 0)::text                     AS paid_amount
       FROM public.purchase_orders po
       LEFT JOIN (
            SELECT dd.purchase_order_id, SUM(dd.qty_kg) AS kg
              FROM public.dispatches dd
             WHERE dd.purchase_order_id IS NOT NULL
               AND dd.status <> 'CANCELLED'
             GROUP BY dd.purchase_order_id
       ) d ON d.purchase_order_id = po.id
       LEFT JOIN (
            SELECT cp.purchase_order_id,
                   SUM(CASE WHEN cp.currency = po2.currency
                            THEN cp.amount
                            ELSE cp.amount * cp.fx_rate_at_receipt END) AS paid
              FROM public.customer_payments cp
              JOIN public.purchase_orders po2 ON po2.id = cp.purchase_order_id
             GROUP BY cp.purchase_order_id
       ) p ON p.purchase_order_id = po.id`,
  );

  const map = new Map<string, PoProgress>();
  for (const row of rows) {
    const orderedKg = toDecimal(row.ordered_kg);
    const dispatchedKg = toDecimal(row.dispatched_kg);
    const total = toDecimal(row.total_amount);
    const paid = toDecimal(row.paid_amount);
    map.set(row.id, {
      poId: row.id,
      poNumber: row.po_number,
      currency: row.currency === 'USD' ? 'USD' : 'NGN',
      orderedKg,
      dispatchedKg,
      total,
      paid,
      physicalPct: orderedKg.gt(0) ? dispatchedKg.div(orderedKg).times(100).toNumber() : 0,
      financialPct: total.gt(0) ? paid.div(total).times(100).toNumber() : 0,
    });
  }
  return map;
}

export interface DealBasisProduct {
  cleanCostPerKg: string;
  rawAvcoPerKg: string;
  closingCleanKg: string;
  closingCleanValueNgn: string;
}

export interface DealBasis {
  /** NGN per USD used to value a USD contract. */
  fx: string;
  /** Exact provenance of the FX figure, printed in the drawer. */
  fxSource: string;
  /** The rate on file in the FX registry, for comparison. */
  fxTable: { rate: string; effectiveDate: string } | null;
  products: Record<string, DealBasisProduct>;
  /** Human-readable costing window, printed next to the margin. */
  basisLabel: string;
}

const dmy = (d: Date) => d.toLocaleDateString('en-GB');

/**
 * Cost and stock basis for deal authorisation.
 *
 * FX precedence: the most recently *observed* market rate wins, because a
 * contract is priced at today's market, not at an old registry row. Sources:
 *   1. `fx_rates` (the app's own registry) — latest effective date
 *   2. `customer_payments.fx_rate_at_receipt` — latest actual receipt
 * Whichever is more recent sets `fx`; both are disclosed so the approver can
 * see the registry rate the auditors will use.
 */
export async function getDealBasis(): Promise<DealBasis> {
  const [costing, fxRows, latestReceipt] = await Promise.all([
    getPeriodCosting(COSTING_START, costingEnd()),
    db.fxRate.findMany({ orderBy: { effectiveDate: 'desc' }, take: 1, select: { rateNgnPerUsd: true, effectiveDate: true } }),
    db.customerPayment.findMany({
      orderBy: { receiptDate: 'desc' },
      take: 1,
      select: { fxRateAtReceipt: true, receiptDate: true, paymentRef: true },
    }),
  ]);

  const table = fxRows[0] ?? null;
  const receipt = latestReceipt[0] ?? null;

  const tableRate = table ? toDecimal(table.rateNgnPerUsd.toString()) : null;
  const receiptRate = receipt ? toDecimal(receipt.fxRateAtReceipt.toString()) : null;

  let fx = new Decimal(0);
  let fxSource = 'No FX rate on file';

  if (tableRate && receiptRate && receipt && table) {
    if (receipt.receiptDate.getTime() > table.effectiveDate.getTime()) {
      fx = receiptRate;
      fxSource = `₦${fx.toFixed(2)}/$ — latest customer receipt ${receipt.paymentRef} (${dmy(receipt.receiptDate)})`;
    } else {
      fx = tableRate;
      fxSource = `₦${fx.toFixed(2)}/$ — FX registry effective ${dmy(table.effectiveDate)}`;
    }
  } else if (tableRate && table) {
    fx = tableRate;
    fxSource = `₦${fx.toFixed(2)}/$ — FX registry effective ${dmy(table.effectiveDate)}`;
  } else if (receiptRate && receipt) {
    fx = receiptRate;
    fxSource = `₦${fx.toFixed(2)}/$ — latest customer receipt ${receipt.paymentRef} (${dmy(receipt.receiptDate)})`;
  }

  const products: Record<string, DealBasisProduct> = {};
  for (const p of costing.products) {
    products[p.productId] = {
      cleanCostPerKg: p.cleanUnitCostPerKg.toFixed(4),
      rawAvcoPerKg: p.rawAvcoPerKg.toFixed(4),
      closingCleanKg: p.closingCleanKg.toFixed(3),
      closingCleanValueNgn: p.closingCleanValueNgn.toFixed(2),
    };
  }

  return {
    fx: fx.toFixed(4),
    fxSource,
    fxTable: table ? { rate: toDecimal(table.rateNgnPerUsd.toString()).toFixed(2), effectiveDate: dmy(table.effectiveDate) } : null,
    products,
    basisLabel: `IAS 2 costing engine · all history to ${dmy(costingEnd())}`,
  };
}

/** Formatting helper shared by the drawer and the decision card (₦, 2dp). */
export function naira(value: Decimal | string | number): string {
  return moneyNGN(value);
}
