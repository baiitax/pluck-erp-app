/**
 * ============================================================================
 *  FISCAL PERIOD RESOLUTION (Phase 3 canonical windows)
 *  ---------------------------------------------------------------------------
 *  The reporting period is selected by YEAR + SEASON where `year` is the
 *  CALENDAR year in which the period CLOSES:
 *
 *    MAIN_SEASON : 1 November [Year-1] → 31 October [Year] (the whole season)
 *    OFF_SEASON  : 1 July     [Year]   → 31 October [Year] (the off-crop tail)
 *    FULL_YEAR   : 1 January  [Year]   → 31 December [Year]
 *
 *  MAIN_SEASON is the trading season and the DEFAULT window: it runs 1 November
 *  to 31 October, so `year` is the calendar year the season CLOSES in — season
 *  2026 = Nov 2025 → Oct 2026. OFF_SEASON is a sub-window at the tail of that
 *  same season, kept because the off-crop months are reported separately.
 *
 *  All bounds are UTC-midnight Dates so they bind cleanly to PostgreSQL DATE
 *  columns (`>= $1::date AND < $2::date`). `end` is EXCLUSIVE; `lastDay` is
 *  the inclusive final day (used for display and as the reporting date).
 * ============================================================================
 */

export type Season = 'MAIN_SEASON' | 'OFF_SEASON' | 'FULL_YEAR';

export interface PeriodBounds {
  season: Season;
  /** Calendar year in which the period ENDS. */
  year: number;
  start: Date;
  end: Date; // exclusive
  /** Inclusive final day of the period. */
  lastDay: Date;
  reportingDate: Date;
  label: string;
}

const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

export function resolvePeriod(season: Season, year: number, today = new Date()): PeriodBounds {
  const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));

  if (season === 'MAIN_SEASON') {
    // 1 November [year-1] → 31 October [year]: one full trading season.
    const start = utc(year - 1, 11, 1);
    const end = utc(year, 11, 1);
    return {
      season,
      year,
      start,
      end,
      lastDay: utc(year, 10, 31),
      reportingDate: clampToPeriod(todayUtc, start, end),
      label: `Main Season ${year - 1}/${String(year).slice(-2)}`,
    };
  }

  if (season === 'OFF_SEASON') {
    const start = utc(year, 7, 1);
    const end = utc(year, 11, 1);
    return {
      season,
      year,
      start,
      end,
      lastDay: utc(year, 10, 31),
      reportingDate: clampToPeriod(todayUtc, start, end),
      label: `Off Season ${year}`,
    };
  }

  const start = utc(year, 1, 1);
  const end = utc(year + 1, 1, 1);
  return {
    season: 'FULL_YEAR',
    year,
    start,
    end,
    lastDay: utc(year, 12, 31),
    reportingDate: clampToPeriod(todayUtc, start, end),
    label: `Full Year ${year}`,
  };
}

/** Short label of the exact window a season covers for a given closing year. */
export function periodRangeLabel(season: Season, year: number): string {
  const { start, lastDay } = resolvePeriod(season, year);
  const fmt = (d: Date) =>
    d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return `${fmt(start)} \u2013 ${fmt(lastDay)}`;
}

function clampToPeriod(today: Date, start: Date, endExclusive: Date): Date {
  const lastInclusive = new Date(endExclusive.getTime() - 86400_000);
  if (today < start) return start;
  if (today > lastInclusive) return lastInclusive;
  return today;
}

/**
 * Parse the season. The trading season is the default view everywhere, and the
 * default YEAR is the season in progress on the real current date: today is
 * mid-December 2026, so the default window is Main Season 2027 (1 Nov 2026 →
 * 31 Oct 2027). The year selector still lists every year, and a past season is
 * one click away.
 */
export function parseSeason(raw: string | undefined): Season {
  if (raw === 'OFF_SEASON' || raw === 'FULL_YEAR' || raw === 'MAIN_SEASON') return raw;
  // The trading season is the default view everywhere.
  return 'MAIN_SEASON';
}

/**
 * Default year for a season when the URL carries none, measured on the real
 * current date: the trading season in progress (today 17 Dec 2026 → Main
 * Season 2027) for MAIN_SEASON/OFF_SEASON, and the current calendar year for
 * FULL_YEAR (a full-year view is named by its calendar year, so defaulting it
 * to 2027 would open an empty window).
 */
export function defaultYearFor(season: Season, today = new Date()): number {
  return season === 'FULL_YEAR' ? today.getUTCFullYear() : seasonYearOf(today);
}

/** `parseSeason` + `parseYear` + `resolvePeriod` with the real-date defaults. */
export function resolvePeriodParams(
  seasonRaw: string | undefined,
  yearRaw: string | undefined,
  today = new Date(),
): PeriodBounds {
  const season = parseSeason(seasonRaw);
  const year = parseYear(yearRaw, defaultYearFor(season, today));
  return resolvePeriod(season, year, today);
}

export function parseYear(raw: string | undefined, fallback = new Date().getUTCFullYear()): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 2015 || n > 2100) return fallback;
  return n;
}

/**
 * Inclusive list of season years (closing years) offered by the selector.
 *
 * The running season closes in `current + 1` — from 1 November the books are
 * already inside the next season — so it is offered alongside the closed ones.
 */
export function yearOptions(current: number, from = 2023): number[] {
  const years: number[] = [];
  for (let y = from; y <= current + 1; y += 1) years.push(y);
  return years;
}

/**
 * The season a single day falls in, expressed as the closing year: anything
 * from 1 November belongs to the season that closes the following October.
 */
export function seasonYearOf(date: Date): number {
  return date.getUTCMonth() >= 10 ? date.getUTCFullYear() + 1 : date.getUTCFullYear();
}

/** Inclusive bounds of a season: 1 November [year-1] → 31 October [year]. */
export function seasonBoundsOf(year: number): { start: Date; end: Date } {
  return {
    start: new Date(Date.UTC(year - 1, 10, 1)),
    end: new Date(Date.UTC(year, 9, 31)),
  };
}

/** `Season 2027 · 01/11/2026 → 31/10/2027` — the label used on screen. */
export function seasonLabel(year: number): string {
  const { start, end } = seasonBoundsOf(year);
  const fmt = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  return `Season ${year} · ${fmt(start)} → ${fmt(end)}`;
}

/** Month buckets across [start, end) for trend charts and monthly packs. */
export function monthsBetween(start: Date, end: Date): Array<{ key: string; label: string; start: Date; end: Date }> {
  const out: Array<{ key: string; label: string; start: Date; end: Date }> = [];
  let cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  while (cursor < end) {
    const next = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
    out.push({
      key: `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`,
      label: cursor.toLocaleString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
      start: cursor,
      end: next,
    });
    cursor = next;
  }
  return out;
}

/** `dd/mm/yyyy` for consistent statement headers (UTC, deterministic SSR). */
export function formatDay(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Where the selected period stands relative to the real date.
 *
 * The Topbar used to print a hard-coded "Period OPEN" chip on every page — it
 * said the same thing about a season that had ended six weeks earlier, and it
 * contradicted the truthful jewel on `/`. One function now answers the
 * question for both, so the chrome and the dashboard cannot disagree.
 */
export interface PeriodStatusInfo {
  status: 'OPEN' | 'CLOSED' | 'UPCOMING';
  label: string;
  /** ISO window, e.g. `2026-11-01 → 2027-10-31`, for the pill's tooltip. */
  windowLabel: string;
  /** True when the period has not started yet. */
  upcoming: boolean;
  /** Whole days since the period closed (only when CLOSED). */
  daysSinceClose: number | null;
}

export function periodStatus(
  period: Pick<PeriodBounds, 'start' | 'end'>,
  today: Date = new Date(),
): PeriodStatusInfo {
  const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  // `end` is exclusive; the inclusive final day is one day earlier.
  const lastDay = new Date(period.end.getTime() - 86_400_000);
  const windowLabel = `${period.start.toISOString().slice(0, 10)} → ${lastDay.toISOString().slice(0, 10)}`;
  if (todayUtc >= period.end) {
    const days = Math.round((todayUtc.getTime() - period.end.getTime()) / 86_400_000);
    return { status: 'CLOSED', label: `Period CLOSED · ${days}d ago`, windowLabel, upcoming: false, daysSinceClose: days };
  }
  if (todayUtc < period.start) {
    return { status: 'UPCOMING', label: 'Period NOT STARTED', windowLabel, upcoming: true, daysSinceClose: null };
  }
  return { status: 'OPEN', label: 'Period OPEN', windowLabel, upcoming: false, daysSinceClose: null };
}
