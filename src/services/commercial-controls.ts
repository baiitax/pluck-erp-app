import { Decimal, toDecimal } from '@/lib/money';

export type CommercialCurrency = 'NGN' | 'USD';
export type Receipt = { amount: string; currency: CommercialCurrency; fxRateAtReceipt: string };

/** Translate historical receipts to the contract currency at each receipt's recorded rate. */
export function receiptsInPoCurrency(receipts: readonly Receipt[], poCurrency: CommercialCurrency): Decimal {
  return receipts.reduce((total, receipt) => {
    const amount = toDecimal(receipt.amount);
    if (receipt.currency === poCurrency) return total.plus(amount);
    const fx = toDecimal(receipt.fxRateAtReceipt);
    if (fx.lte(0)) throw new Error('INVALID_HISTORICAL_FX_RATE');
    return total.plus(poCurrency === 'USD' ? amount.div(fx) : amount.times(fx));
  }, new Decimal(0));
}

export function paymentState(paid: Decimal, total: Decimal): 'UNPAID' | 'PARTIALLY_PAID' | 'PAID' {
  if (paid.lte(0)) return 'UNPAID';
  return paid.gte(total) ? 'PAID' : 'PARTIALLY_PAID';
}

export function contractTotal(qtyKg: string, unitPrice: string, freight: string): Decimal {
  const unit = toDecimal(unitPrice).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  const subtotal = toDecimal(qtyKg).times(unit).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const freightAmount = toDecimal(freight).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return subtotal.plus(freightAmount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/**
 * The canonical state of a corporate payable, derived from its settlement
 * total. One rule, used by `settlePayableAction` (which writes it) and by the
 * reconciliation diagnostic (which checks it), so a stored status can never
 * drift from the settlements behind it.
 *
 * The stored `status` column used to be written only by the settlement action;
 * rows created by the legacy import carried the source sheet's own wording
 * ("Unpaid") and were never re-derived when their settlements arrived, so a
 * facility 80% settled still read OUTSTANDING.
 */
export type PayableState = 'OUTSTANDING' | 'PARTIALLY_SETTLED' | 'SETTLED';

export function payableState(settledNgn: Decimal | string, obligationNgn: Decimal | string): PayableState {
  const settled = toDecimal(settledNgn);
  const obligation = toDecimal(obligationNgn);
  return settled.gte(obligation) ? 'SETTLED' : settled.gt(0) ? 'PARTIALLY_SETTLED' : 'OUTSTANDING';
}
