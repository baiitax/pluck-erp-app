/**
 * ============================================================================
 *  AMOUNT IN WORDS — for the "figures AND words" line on the commercial invoice
 *  ---------------------------------------------------------------------------
 *  A commercial invoice states the grand total twice: in figures and in words,
 *  so a bank or customs officer reading only the words cannot be misled by a
 *  smudged digit. This converts a Decimal amount to that words line.
 *
 *  Money is Decimal from `@/lib/money`; the rounding is half-up to the minor
 *  unit before conversion. Neither the words nor the figures are ever invented:
 *  an amount with no column behind it is never passed here.
 * ============================================================================
 */

import { Decimal, toDecimal } from '@/lib/money';

const ONES = [
  'ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE',
  'TEN', 'ELEVEN', 'TWELVE', 'THIRTEEN', 'FOURTEEN', 'FIFTEEN', 'SIXTEEN', 'SEVENTEEN',
  'EIGHTEEN', 'NINETEEN',
];
const TENS = ['', '', 'TWENTY', 'THIRTY', 'FORTY', 'FIFTY', 'SIXTY', 'SEVENTY', 'EIGHTY', 'NINETY'];

/** Units scale for a three-digit group. */
function threeDigits(n: number): string {
  if (n === 0) return '';
  if (n < 20) return ONES[n]!;
  if (n < 100) {
    const t = Math.floor(n / 10);
    const rest = n % 10;
    return rest === 0 ? TENS[t]! : `${TENS[t]}-${ONES[rest]}`;
  }
  const h = Math.floor(n / 100);
  const rest = n % 100;
  return rest === 0 ? `${ONES[h]} HUNDRED` : `${ONES[h]} HUNDRED AND ${threeDigits(rest)}`;
}

const SCALE_WORDS = ['', 'THOUSAND', 'MILLION', 'BILLION', 'TRILLION'];

/** Whole-number words: 213400 → "TWO HUNDRED AND THIRTEEN THOUSAND, FOUR HUNDRED". */
function wholeNumberWords(value: number): string {
  if (value === 0) return 'ZERO';
  const groups: number[] = [];
  let n = value;
  while (n > 0) {
    groups.push(n % 1000);
    n = Math.floor(n / 1000);
  }
  const parts: string[] = [];
  for (let i = groups.length - 1; i >= 0; i -= 1) {
    const g = groups[i]!;
    if (g === 0) continue;
    const word = threeDigits(g);
    parts.push(SCALE_WORDS[i] ? `${word} ${SCALE_WORDS[i]}` : word);
  }
  return parts.join(', ');
}

const CURRENCY_NAME: Record<string, string> = {
  USD: 'US DOLLARS',
  NGN: 'NAIRA',
  GBP: 'POUNDS STERLING',
  EUR: 'EUROS',
};

/**
 * `213400.00`, `'USD'` → "TWO HUNDRED AND THIRTEEN THOUSAND, FOUR HUNDRED US DOLLARS ONLY".
 * A non-zero minor unit is spelled out: "... US DOLLARS AND FIFTY CENTS ONLY".
 */
export function amountInWords(amount: Decimal | string | number, currency: string): string {
  const dec = toDecimal(typeof amount === 'number' ? amount.toFixed(2) : amount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const negative = dec.isNegative();
  const abs = dec.abs();
  const whole = abs.trunc().toNumber();
  const cents = abs.minus(whole).times(100).round().toNumber();

  const unitName = CURRENCY_NAME[currency.toUpperCase()] ?? currency.toUpperCase();
  const minorName = currency.toUpperCase() === 'NGN' ? 'KOBO' : 'CENTS';

  const wholeText = wholeNumberWords(whole);
  const minorText = cents > 0 ? ` AND ${wholeNumberWords(cents)} ${minorName}` : '';
  return `${negative ? 'MINUS ' : ''}${wholeText} ${unitName}${minorText} ONLY`;
}
