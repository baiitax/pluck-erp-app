import { Decimal, money, toDecimal } from '@/lib/money';

/** Cap a synthetic follow-up receipt to the unallocated invoice balance. */
export function boundedSeedFollowup(total: string, first: string, desired: string): Decimal {
  const remaining = money(total).minus(money(first));
  if (remaining.lte(0)) return new Decimal(0);
  const proposed = money(desired);
  if (proposed.lte(0)) return new Decimal(0);
  return proposed.gt(remaining) ? remaining : proposed;
}
