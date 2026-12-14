import { moneyNGN, moneyUSD, type DecimalInput } from '@/lib/money';

/** Amount cell that keeps currency codes explicit and negative values red. */
export default function Money({
  value, currency = 'NGN', className = '', signed = false, compactCode = true,
}: {
  value: DecimalInput; currency?: 'NGN' | 'USD'; className?: string; signed?: boolean; compactCode?: boolean;
}) {
  const fmt = currency === 'USD' ? moneyUSD(value, { code: compactCode }) : moneyNGN(value, { code: compactCode });
  const isNeg = fmt.includes('-');
  const display = signed && !isNeg ? `+${fmt}` : fmt;
  return <span className={`tabular ${isNeg ? 'text-cfo-red' : ''} ${className}`}>{display}</span>;
}
