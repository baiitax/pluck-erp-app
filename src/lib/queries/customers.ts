/**
 * Customer receivable aging. Buckets the outstanding balance of each unpaid
 * invoice (PO) by days past the PO date, in the PO's own currency.
 *   Current: not yet due / < 1 day
 *   1–30, 31–60, 61–90, 90+
 *
 * The outstanding balance is derived from the receipts themselves: total less
 * every payment received ON OR BEFORE `asOf`. It is never read from
 * `payment_status`, because that flag is a snapshot of today. Filtering on it
 * hid a PO settled after the period end (its 31 Oct exposure vanished) and
 * showed a PO dated after the period end as if it were receivable. Two screens
 * then disagreed about the same customer.
 */

import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';

/** UTC day boundary — a Date column compared to an instant would shift a receipt. */
function toDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

export interface AgingBuckets {
  current: Decimal;
  d1_30: Decimal;
  d31_60: Decimal;
  d61_90: Decimal;
  d90plus: Decimal;
  total: Decimal;
}

export interface CustomerAgingRow {
  poId: string;
  poNumber: string;
  poDate: Date;
  currency: 'NGN' | 'USD';
  totalAmount: Decimal;
  received: Decimal;
  outstanding: Decimal;
  daysOutstanding: number;
  bucket: 'current' | 'd1_30' | 'd31_60' | 'd61_90' | 'd90plus';
}

export async function getCustomerAgingDetail(customerId: string, asOf = new Date()): Promise<{ rows: CustomerAgingRow[]; buckets: AgingBuckets }> {
  const day = toDay(asOf);
  const pos = await db.purchaseOrder.findMany({
    where: { customerId, status: { in: ['APPROVED', 'COMPLETED'] }, poDate: { lte: day } },
    select: {
      id: true, poNumber: true, poDate: true, currency: true, totalAmount: true,
      customerPayments: {
        where: { receiptDate: { lte: day } },
        select: { amount: true, currency: true, fxRateAtReceipt: true },
      },
    },
    orderBy: { poDate: 'asc' },
  });

  const rows: CustomerAgingRow[] = [];
  const buckets: AgingBuckets = {
    current: new Decimal(0), d1_30: new Decimal(0), d31_60: new Decimal(0), d61_90: new Decimal(0), d90plus: new Decimal(0), total: new Decimal(0),
  };

  for (const po of pos) {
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
    const days = Math.max(0, Math.floor((asOf.getTime() - po.poDate.getTime()) / 86400_000));
    const bucket: CustomerAgingRow['bucket'] = days <= 0 ? 'current' : days <= 30 ? 'd1_30' : days <= 60 ? 'd31_60' : days <= 90 ? 'd61_90' : 'd90plus';
    buckets[bucket] = buckets[bucket].plus(outstanding);
    buckets.total = buckets.total.plus(outstanding);
    rows.push({ poId: po.id, poNumber: po.poNumber, poDate: po.poDate, currency: po.currency as 'NGN' | 'USD', totalAmount: total, received: paid, outstanding, daysOutstanding: days, bucket });
  }
  return { rows, buckets };
}

export interface AllCustomersAgingRow {
  customerId: string;
  customerName: string;
  currency: 'NGN' | 'USD';
  outstanding: Decimal;
}

/**
 * Open receivable per customer, split by invoice currency (no FX mixed in).
 * Used by the customer master list.
 */
export async function getOpenReceivablesByCustomer(asOf = new Date()): Promise<AllCustomersAgingRow[]> {
  const day = toDay(asOf);
  const pos = await db.purchaseOrder.findMany({
    where: { status: { in: ['APPROVED', 'COMPLETED'] }, poDate: { lte: day } },
    select: {
      customerId: true, currency: true, totalAmount: true,
      customer: { select: { buyerName: true } },
      customerPayments: {
        where: { receiptDate: { lte: day } },
        select: { amount: true, currency: true, fxRateAtReceipt: true },
      },
    },
  });
  const acc = new Map<string, AllCustomersAgingRow>();
  for (const po of pos) {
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
    const key = `${po.customerId}::${po.currency}`;
    const prev = acc.get(key);
    if (prev) prev.outstanding = prev.outstanding.plus(outstanding);
    else acc.set(key, { customerId: po.customerId, customerName: po.customer.buyerName, currency: po.currency as 'NGN' | 'USD', outstanding });
  }
  return [...acc.values()];
}
