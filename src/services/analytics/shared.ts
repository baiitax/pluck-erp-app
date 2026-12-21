/**
 * ============================================================================
 *  CFO / EXECUTIVE ANALYTICS — PURE ARITHMETIC HELPERS
 *  ---------------------------------------------------------------------------
 *  Everything the analytics assembly shares: safe division (zero/negative
 *  denominators return null, never NaN), calendar-month bucketing for the
 *  twelve-month trend, and the DTO converters that freeze a Board target
 *  evaluation into strings.
 *
 *  No I/O in this module — it is unit-testable without a database.
 * ============================================================================
 */

import { Decimal, roundTo, toDecimal } from '@/lib/money';
import type { BoardTargetEvaluation } from './board-targets-engine';
import type { TargetEvaluationDto } from './types';

const HALF_UP = Decimal.ROUND_HALF_UP;

/** Two decimal places, HALF_UP, as a string. */
export function s2(value: Decimal | string | number): string {
  return roundTo(toDecimal(value), 2).toFixed(2);
}

/** Three decimal places for KG. */
export function s3(value: Decimal | string | number): string {
  return roundTo(toDecimal(value), 3).toFixed(3);
}

/** Four decimal places for rates/per-kg. */
export function s4(value: Decimal | string | number): string {
  return roundTo(toDecimal(value), 4).toFixed(4);
}

/**
 * Safe division. Returns null when the denominator is zero or negative — the
 * metric then reads NO_DATA / "—" rather than NaN or Infinity.
 */
export function safeDiv(numerator: Decimal | string | number, denominator: Decimal | string | number, scale = 4): Decimal | null {
  const num = toDecimal(numerator);
  const den = toDecimal(denominator);
  if (den.lte(0)) return null;
  return roundTo(num.div(den), scale);
}

/** ratio → decimal fraction (e.g. margin 0.24), null when undefined. */
export function safeRatio(numerator: Decimal | string | number, denominator: Decimal | string | number): Decimal | null {
  return safeDiv(numerator, denominator, 6);
}

/** ratio → percentage points string, null when undefined. */
export function safePct(numerator: Decimal | string | number, denominator: Decimal | string | number): string | null {
  const r = safeRatio(numerator, denominator);
  if (r === null) return null;
  return s2(r.times(100));
}

export function sum(values: readonly (Decimal | string | number)[]): Decimal {
  return values.reduce((acc: Decimal, v) => acc.plus(toDecimal(v)), new Decimal(0));
}

export function abs2(value: Decimal | string | number): string {
  return s2(toDecimal(value).abs());
}

export function dtoOfTarget(evaluation: BoardTargetEvaluation): TargetEvaluationDto {
  return {
    metricKey: evaluation.metricKey,
    status: evaluation.status,
    actual: evaluation.actual === null ? null : evaluation.actual.toFixed(4),
    targetValue: evaluation.targetValue === null ? null : evaluation.targetValue.toFixed(4),
    warningThreshold: evaluation.warningThreshold === null ? null : evaluation.warningThreshold.toFixed(4),
    criticalThreshold: evaluation.criticalThreshold === null ? null : evaluation.criticalThreshold.toFixed(4),
    direction: evaluation.direction,
    unit: evaluation.unit,
    boardResolutionRef: evaluation.boardResolutionRef,
    favorableDelta: evaluation.favorableDelta === null ? null : evaluation.favorableDelta.toFixed(4),
    formattedDeltaLabel: evaluation.formattedDeltaLabel,
    attainmentPct: evaluation.attainmentPct === null ? null : evaluation.attainmentPct.toFixed(1),
  };
}

/** The NO_DATA target evaluation (used when a metric could not be observed). */
export function emptyTarget(metricKey: string): TargetEvaluationDto {
  return {
    metricKey,
    status: 'NO_DATA',
    actual: null,
    targetValue: null,
    warningThreshold: null,
    criticalThreshold: null,
    direction: null,
    unit: null,
    boardResolutionRef: null,
    favorableDelta: null,
    formattedDeltaLabel: null,
    attainmentPct: null,
  };
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * The last `count` calendar months ending with the month of `endDate`,
 * inclusive, in chronological order. Used for every sparkline (six points)
 * and the twelve-month trend (twelve points).
 */
export function trailingMonthKeys(endDate: Date, count: number): Array<{ key: string; label: string; start: Date; end: Date }> {
  const out: Array<{ key: string; label: string; start: Date; end: Date }> = [];
  const baseYear = endDate.getUTCFullYear();
  const baseMonth = endDate.getUTCMonth();
  for (let i = count - 1; i >= 0; i -= 1) {
    const first = new Date(Date.UTC(baseYear, baseMonth - i, 1));
    const next = new Date(Date.UTC(baseYear, baseMonth - i + 1, 1));
    const y = first.getUTCFullYear();
    const m = first.getUTCMonth();
    out.push({
      key: `${y}-${String(m + 1).padStart(2, '0')}`,
      label: `${MONTH_SHORT[m]} ${String(y).slice(-2)}`,
      start: first,
      end: next,
    });
  }
  return out;
}

/** `YYYY-MM` → short label ("Nov 26"). */
export function monthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-');
  const yi = Number(y);
  const mi = Number(m);
  if (!Number.isFinite(yi) || !Number.isFinite(mi) || mi < 1 || mi > 12) return monthKey;
  return `${MONTH_SHORT[mi - 1]} ${String(yi).slice(-2)}`;
}

/** Format an integer count with thousands separators. */
export function intLabel(value: number | Decimal): string {
  const num = value instanceof Decimal ? value : new Decimal(value);
  return num.toDecimalPlaces(0, HALF_UP).toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** Days in an inclusive date window = end − start (exclusive end). */
export function windowDays(start: Date, endExclusive: Date): number {
  return Math.max(0, Math.round((endExclusive.getTime() - start.getTime()) / 86_400_000));
}

/** The UTC day a date sits on (strips the time-of-day). */
export function utcDay(value: Date): Date {
  return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
}

/** Shift a date by whole days (UTC). */
export function addDays(value: Date, days: number): Date {
  return new Date(value.getTime() + days * 86_400_000);
}
