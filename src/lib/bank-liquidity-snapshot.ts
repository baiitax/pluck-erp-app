import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';

type AccountSnapshot = { currency: 'NGN' | 'USD'; closingBalance: string | null };

/** Latest recorded closings are checkpoints, not independently reconciled cash.
 * An absent checkpoint makes the corresponding total unknown, not zero. */
export function bankLiquiditySnapshot(accounts: AccountSnapshot[], fxRate: string | null) {
  const total = (currency: 'NGN' | 'USD'): Decimal | null => {
    const matching = accounts.filter((account) => account.currency === currency);
    if (matching.some((account) => account.closingBalance === null)) return null;
    return matching.reduce((sum, account) => sum.plus(toDecimal(account.closingBalance!)), new Decimal(0));
  };
  const ngn = total('NGN');
  const usd = total('USD');
  let convertedUsd: Decimal | null = null;
  if (usd !== null) {
    if (usd.isZero()) convertedUsd = new Decimal(0);
    else if (fxRate !== null) {
      const rate = toDecimal(fxRate);
      if (rate.isFinite() && rate.gt(0)) convertedUsd = usdToNgn(usd, rate);
    }
  }
  return { ngn, usd, convertedUsd, totalNgn: ngn !== null && convertedUsd !== null ? money(ngn.plus(convertedUsd)) : null };
}
