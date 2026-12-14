/**
 * ============================================================================
 *  FISCAL PERIOD RESOLUTION (Phase 3 canonical windows)
 *  ---------------------------------------------------------------------------
 *  The reporting period is selected by YEAR + SEASON where `year` is the
 *  CALENDAR year in which the period CLOSES:
 *
 *    MAIN_SEASON : 1 November [Year-1] → 30 June [Year]   (8 months)
 *    OFF_SEASON  : 1 July     [Year]   → 31 October [Year] (4 months)
 *    FULL_YEAR   : 1 January  [Year]   → 31 December [Year]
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
    const start = utc(year - 1, 11, 1);
    const end = utc(year, 7, 1);
    return {
      season,
      year,
      start,
      end,
      lastDay: utc(year, 6, 30),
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

function clampToPeriod(today: Date, start: Date, endExclusive: Date): Date {
  const lastInclusive = new Date(endExclusive.getTime() - 86400_000);
  if (today < start) return start;
  if (today > lastInclusive) return lastInclusive;
  return today;
}

export function parseSeason(raw: string | undefined): Season {
  if (raw === 'OFF_SEASON' || raw === 'FULL_YEAR' || raw === 'MAIN_SEASON') return raw;
  return 'FULL_YEAR';
}

export function parseYear(raw: string | undefined, fallback = new Date().getUTCFullYear()): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 2015 || n > 2100) return fallback;
  return n;
}

/** Inclusive list of years offered by the period selector. */
export function yearOptions(current: number, from = 2023): number[] {
  const years: number[] = [];
  for (let y = Math.max(from, current - 3); y <= current; y += 1) years.push(y);
  return years;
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
