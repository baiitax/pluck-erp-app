/**
 * ============================================================================
 *  PLUCK AGRO ALLIED LIMITED — FINANCIAL ARITHMETIC LIBRARY
 *  ---------------------------------------------------------------------------
 *  Every monetary and weight calculation in the ERP MUST route through this
 *  module. JavaScript `number` is IEEE-754 binary floating point and cannot
 *  represent 0.1 or 1/3 exactly; using it for naira, dollars or kilograms is
 *  how ledgers drift by kobo and warehouses drift by grams.
 *
 *  Rules enforced here:
 *    - decimal.js configured globally: ROUND_HALF_UP, 34 significant digits.
 *    - Money:   NGN / USD -> 2 decimal places, formatted `NGN 1,234,567.89`.
 *    - Mass:    canonical KG -> 3 decimal places, formatted `12,500.000 kg`.
 *    - Ratios:  percentages -> 1-2 dp, never used as money.
 *    - No helper in this file ever returns a raw JS `number` for money/weight.
 *
 *  Prisma returns `Decimal` columns as `Prisma.Decimal` (a decimal.js
 *  instance) or as strings depending on the driver adapter. `toDecimal()`
 *  accepts both, plus `number | bigint | null | undefined`, so call sites
 *  never need to care.
 * ============================================================================
 */

import Decimal from 'decimal.js';

// ---------------------------------------------------------------------------
//  Global decimal.js configuration — set once, applies to every instance.
// ---------------------------------------------------------------------------

Decimal.set({
  precision: 34, // retain at least 34 significant digits in intermediate arithmetic
  rounding: Decimal.ROUND_HALF_UP, // commercial rounding: 0.005 -> 0.01
  toExpNeg: -9, // never render monetary values in scientific notation
  toExpPos: 30,
});

export { Decimal };

/** Anything that can legitimately represent a financial/weight quantity. */
export type DecimalInput =
  | Decimal
  | string
  | number
  | bigint
  | null
  | undefined;

export type CurrencyCode = 'NGN' | 'USD';

/** Rounding modes used across the ledger. */
export const MONEY_ROUNDING = Decimal.ROUND_HALF_UP;

/** Canonical scale constants (match the PostgreSQL NUMERIC column scales). */
export const SCALE = {
  /** NUMERIC(20,2) — totals, balances, payables. */
  MONEY: 2,
  /** NUMERIC(18,4) — unit prices, FX rates, investment quantities. */
  RATE: 4,
  /** NUMERIC(15,3) — canonical kilograms. */
  WEIGHT: 3,
  /** NUMERIC(12,2) — per-kg NRV / benchmarks. */
  BENCHMARK: 2,
} as const;

// ---------------------------------------------------------------------------
//  Core coercion
// ---------------------------------------------------------------------------

/**
 * Coerce any supported input to a Decimal. `null` / `undefined` / `NaN` /
 * non-finite numbers become `Decimal(0)` so aggregations never explode —
 * callers that need to distinguish "missing" from "zero" should check the
 * input before calling.
 *
 * Throws on malformed numeric strings (fail loud, never silently zero a typo
 * like `"12,500"` or `"12.5.3"`).
 */
export function toDecimal(input: DecimalInput, fallback: DecimalInput = 0): Decimal {
  if (input instanceof Decimal) return input;

  if (input === null || input === undefined || input === '') {
    return new Decimal(toDecimal(fallback).toString());
  }

  if (typeof input === 'number' && !Number.isFinite(input)) {
    return new Decimal(toDecimal(fallback).toString());
  }

  try {
    return new Decimal(input);
  } catch {
    throw new Error(
      `[money] Cannot coerce ${JSON.stringify(String(input))} to a Decimal. ` +
        'Strip thousands separators before calling toDecimal().',
    );
  }
}

/** True when the value is a valid, finite Decimal representation. */
export function isNumericInput(input: unknown): boolean {
  if (input instanceof Decimal) return input.isFinite();
  if (typeof input === 'number') return Number.isFinite(input);
  if (typeof input === 'string') {
    if (input.trim() === '') return false;
    try {
      return new Decimal(input).isFinite();
    } catch {
      return false;
    }
  }
  if (typeof input === 'bigint') return true;
  return false;
}

/** Round to a fixed scale using commercial (HALF_UP) rounding. */
export function roundTo(input: DecimalInput, scale: number): Decimal {
  return toDecimal(input).toDecimalPlaces(scale, MONEY_ROUNDING);
}

// ---------------------------------------------------------------------------
//  Money
// ---------------------------------------------------------------------------

const CURRENCY_SYMBOL: Record<CurrencyCode, string> = {
  NGN: '₦',
  USD: '$',
};

/**
 * Round a monetary amount to kobo/cents. Use before ANY persistence so the
 * value written to NUMERIC(20,2) is exactly what was displayed.
 */
export function money(input: DecimalInput): Decimal {
  return roundTo(input, SCALE.MONEY);
}

/** Round a unit price / FX rate to NUMERIC(18,4). */
export function rate(input: DecimalInput): Decimal {
  return roundTo(input, SCALE.RATE);
}

/** Round a physical mass to grams (NUMERIC(15,3)). */
export function kg(input: DecimalInput): Decimal {
  return roundTo(input, SCALE.WEIGHT);
}

/**
 * Format `NGN 1,234,567.89`.
 *
 * @param input  amount in NGN
 * @param opts.code  include the `NGN` prefix (default true)
 * @param opts.compact  use compact notation (₦1.23M) — default false
 */
export function moneyNGN(
  input: DecimalInput,
  opts: { code?: boolean; compact?: boolean } = {},
): string {
  const { code = true, compact = false } = opts;
  const value = money(input);

  if (compact) {
    return `${code ? 'NGN ' : CURRENCY_SYMBOL.NGN}${toCompactString(value)}`;
  }

  const body = value.toNumber() < 0
    ? `-${formatThousands(value.abs().toFixed(SCALE.MONEY))}`
    : formatThousands(value.toFixed(SCALE.MONEY));

  return code ? `NGN ${body}` : `${CURRENCY_SYMBOL.NGN}${body}`;
}

/**
 * Format `USD 12,500.00`.
 *
 * @param input  amount in USD
 * @param opts.code  include the `USD` prefix (default true)
 * @param opts.compact  use compact notation ($12.5K) — default false
 */
export function moneyUSD(
  input: DecimalInput,
  opts: { code?: boolean; compact?: boolean } = {},
): string {
  const { code = true, compact = false } = opts;
  const value = money(input);

  if (compact) {
    return `${code ? 'USD ' : CURRENCY_SYMBOL.USD}${toCompactString(value)}`;
  }

  const body = value.toNumber() < 0
    ? `-${formatThousands(value.abs().toFixed(SCALE.MONEY))}`
    : formatThousands(value.toFixed(SCALE.MONEY));

  return code ? `USD ${body}` : `${CURRENCY_SYMBOL.USD}${body}`;
}

/** Dispatch on currency: `moneyInCurrency(amt, 'USD')` -> `USD 1,000.00`. */
export function moneyInCurrency(
  input: DecimalInput,
  currency: CurrencyCode,
  opts: { code?: boolean; compact?: boolean } = {},
): string {
  return currency === 'USD' ? moneyUSD(input, opts) : moneyNGN(input, opts);
}

/**
 * Compact executive notation for dashboards:
 *   NGN 1,234,567,890   ->  "NGN 1.23B"
 *   NGN 12,500,000      ->  "NGN 12.50M"
 *   NGN 845,000         ->  "NGN 845.00K"
 *   NGN 48,250.5        ->  "NGN 48.25K"
 *   NGN 950             ->  "NGN 950.00"
 *
 * Negative values keep their sign.
 */
export function moneyCompact(
  input: DecimalInput,
  currency: CurrencyCode = 'NGN',
  opts: { code?: boolean } = {},
): string {
  const { code = true } = opts;
  const value = money(input);
  const prefix = code ? `${currency} ` : CURRENCY_SYMBOL[currency];
  const sign = value.isNegative() ? '-' : '';

  return `${sign}${prefix}${toCompactString(value.abs())}`;
}

/** Convert USD -> NGN at an explicit FX rate (NGN per USD). */
export function usdToNgn(usd: DecimalInput, fxRateNgnPerUsd: DecimalInput): Decimal {
  const fx = toDecimal(fxRateNgnPerUsd);
  if (fx.lte(0)) {
    throw new Error(
      `[money] Cannot convert USD->NGN with a non-positive FX rate (${fx.toString()}).`,
    );
  }
  return money(toDecimal(usd).times(fx));
}

/** Convert NGN -> USD at an explicit FX rate (NGN per USD), rounded to cents. */
export function ngnToUsd(ngn: DecimalInput, fxRateNgnPerUsd: DecimalInput): Decimal {
  const fx = toDecimal(fxRateNgnPerUsd);
  if (fx.lte(0)) {
    throw new Error(
      `[money] Cannot convert NGN->USD with a non-positive FX rate (${fx.toString()}).`,
    );
  }
  return money(toDecimal(ngn).div(fx));
}

// ---------------------------------------------------------------------------
//  Weight (canonical KG)
// ---------------------------------------------------------------------------

/**
 * Format kilograms with gram precision: `12,500.000 kg`.
 * Negative values (only valid on reconciliation variances) keep their sign.
 */
export function kgFormat(
  input: DecimalInput,
  opts: { unit?: string; decimals?: number } = {},
): string {
  const { unit = 'kg', decimals = SCALE.WEIGHT } = opts;
  const value = roundTo(input, decimals);
  const sign = value.isNegative() ? '-' : '';
  const body = formatThousands(value.abs().toFixed(decimals));
  return unit ? `${sign}${body} ${unit}` : `${sign}${body}`;
}

/** Metric tonnes from canonical KG (for container/export summaries). */
export function kgToMt(input: DecimalInput): Decimal {
  return roundTo(toDecimal(input).div(1000), SCALE.WEIGHT);
}

/** Format canonical KG as metric tonnes: `12.500 MT`. */
export function mtFormat(input: DecimalInput): string {
  const mt = kgToMt(input);
  const sign = mt.isNegative() ? '-' : '';
  return `${sign}${formatThousands(mt.abs().toFixed(3))} MT`;
}

// ---------------------------------------------------------------------------
//  Percentages & ratios
// ---------------------------------------------------------------------------

/**
 * Percentage of `part` in `whole`, e.g. `pct(6240, 8000) -> "78.0%"`.
 * Returns `"0.0%"` when `whole` is zero (never `NaN`/`Infinity`).
 *
 * @param decimals decimal places (default 1)
 * @param opts.sign   prefix positive values with `+` (for variance columns)
 * @param opts.suffix include `%` (default true)
 */
export function pct(
  part: DecimalInput,
  whole: DecimalInput,
  decimals = 1,
  opts: { sign?: boolean; suffix?: boolean } = {},
): string {
  const { sign = false, suffix = true } = opts;
  const w = toDecimal(whole);
  if (w.isZero()) return suffix ? `${(0).toFixed(decimals)}%` : (0).toFixed(decimals);

  const ratio = toDecimal(part).div(w).times(100);
  const rounded = roundTo(ratio, decimals);
  const body = formatThousands(rounded.abs().toFixed(decimals));
  const prefix = rounded.isNegative() ? '-' : sign && rounded.gt(0) ? '+' : '';

  return `${prefix}${body}${suffix ? '%' : ''}`;
}

/** A plain ratio (0-1 scale) rounded to `decimals` places. */
export function ratio(part: DecimalInput, whole: DecimalInput, decimals = 4): Decimal {
  const w = toDecimal(whole);
  if (w.isZero()) return new Decimal(0);
  return roundTo(toDecimal(part).div(w), decimals);
}

/** Yield = clean output / raw input, as a percentage string. */
export function yieldPct(rawKg: DecimalInput, cleanKg: DecimalInput, decimals = 2): string {
  return pct(cleanKg, rawKg, decimals);
}

/** Sum any list of decimal-ish values without accumulating float error. */
export function sumDecimals(values: readonly DecimalInput[]): Decimal {
  return values.reduce<Decimal>(
    (acc, v) => acc.plus(toDecimal(v)),
    new Decimal(0),
  );
}

/** Multiply `qty * unitPrice` and round to money scale. */
export function lineTotal(qty: DecimalInput, unitPrice: DecimalInput): Decimal {
  return money(toDecimal(qty).times(toDecimal(unitPrice)));
}

/** Validate a positive FX rate (throws with a useful message if not). */
export function assertPositiveRate(fx: DecimalInput, label = 'FX rate'): Decimal {
  const value = toDecimal(fx);
  if (value.lte(0)) {
    throw new Error(`[money] ${label} must be greater than zero (got ${value.toString()}).`);
  }
  return rate(value);
}

// ---------------------------------------------------------------------------
//  Internal formatting helpers (no Intl dependency — deterministic SSR output)
// ---------------------------------------------------------------------------

/** Insert thousands separators into a fixed-notation numeric string. */
function formatThousands(fixed: string): string {
  const [intPart = '0', fracPart] = fixed.split('.');
  const negative = intPart.startsWith('-');
  const digits = negative ? intPart.slice(1) : intPart;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const result = fracPart !== undefined ? `${grouped}.${fracPart}` : grouped;
  return negative ? `-${result}` : result;
}

/** 1_234_567 -> "1.23M"; 950 -> "950.00". Input must be >= 0. */
function toCompactString(value: Decimal): string {
  const abs = value.abs();
  const units: Array<{ threshold: Decimal; suffix: string }> = [
    { threshold: new Decimal(1_000_000_000), suffix: 'B' },
    { threshold: new Decimal(1_000_000), suffix: 'M' },
    { threshold: new Decimal(1_000), suffix: 'K' },
  ];

  for (const { threshold, suffix } of units) {
    if (abs.gte(threshold)) {
      const scaled = abs.div(threshold).toDecimalPlaces(2, MONEY_ROUNDING);
      return `${formatThousands(scaled.toFixed(2))}${suffix}`;
    }
  }

  return formatThousands(abs.toFixed(2));
}

// ---------------------------------------------------------------------------
//  Persistence helpers — always serialise money/weight as STRINGS for Prisma
//  NUMERIC columns, never as JS numbers.
// ---------------------------------------------------------------------------

/** Serialise a money value for Prisma `@db.Decimal(20, 2)` columns. */
export function toMoneyString(input: DecimalInput): string {
  return money(input).toFixed(SCALE.MONEY);
}

/** Serialise a rate / unit price for Prisma `@db.Decimal(18, 4)` columns. */
export function toRateString(input: DecimalInput): string {
  return rate(input).toFixed(SCALE.RATE);
}

/** Serialise a weight for Prisma `@db.Decimal(15, 3)` columns. */
export function toKgString(input: DecimalInput): string {
  return kg(input).toFixed(SCALE.WEIGHT);
}
