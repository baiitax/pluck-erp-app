'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTransition } from 'react';
import { BsArrowRepeat, BsPrinter } from 'react-icons/bs';

/**
 * Period selector for every executive screen.
 *
 *   Year     — the season's CLOSING year (2023 … this year + 1)
 *   Season   — Main Season  (01 Nov [Year-1] — 31 Oct [Year])   ← default
 *              Off Season   (01 Jul [Year]     — 31 Oct [Year])
 *              Full Year    (01 Jan [Year]     — 31 Dec [Year])
 *
 *  The trading season runs November to October, so a "year" is the calendar
 *  year the season closes in: season 2026 = 01 Nov 2025 → 31 Oct 2026.
 *
 * Updates the URL search params with `router.push` inside `useTransition`
 * so the server components re-render without a full page reload and the
 * loading skeleton shows during the transition. The Print button triggers
 * `window.print()` — the `@media print` stylesheet strips all chrome.
 */
export interface PeriodFilterBarProps {
  year: number;
  season: 'MAIN_SEASON' | 'OFF_SEASON' | 'FULL_YEAR';
  years: number[];
  /** Extra query params to preserve across period changes. */
  preserve?: Record<string, string | undefined>;
}

const SEASONS: Array<{ value: PeriodFilterBarProps['season']; label: string }> = [
  { value: 'MAIN_SEASON', label: 'Main Season' },
  { value: 'OFF_SEASON', label: 'Off Season' },
  { value: 'FULL_YEAR', label: 'Full Year' },
];

/** `01 Nov 2025 – 31 Oct 2026` for a season + closing year. */
function resolvedRange(season: PeriodFilterBarProps['season'], year: number): string {
  const fmt = (d: Date) =>
    d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
  if (season === 'MAIN_SEASON') return `${fmt(new Date(Date.UTC(year - 1, 10, 1)))} – ${fmt(new Date(Date.UTC(year, 9, 31)))}`;
  if (season === 'OFF_SEASON') return `${fmt(new Date(Date.UTC(year, 6, 1)))} – ${fmt(new Date(Date.UTC(year, 9, 31)))}`;
  return `${fmt(new Date(Date.UTC(year, 0, 1)))} – ${fmt(new Date(Date.UTC(year, 11, 31)))}`;
}

/** Reporting date for a resolved range: today clamped into the window. */
function resolvedReportingDate(season: PeriodFilterBarProps['season'], year: number): string {
  const today = new Date();
  const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  let start: Date; let last: Date;
  if (season === 'MAIN_SEASON') {
    start = new Date(Date.UTC(year - 1, 10, 1)); last = new Date(Date.UTC(year, 9, 31));
  } else if (season === 'OFF_SEASON') {
    start = new Date(Date.UTC(year, 6, 1)); last = new Date(Date.UTC(year, 9, 31));
  } else {
    start = new Date(Date.UTC(year, 0, 1)); last = new Date(Date.UTC(year, 11, 31));
  }
  const d = todayUtc < start ? start : todayUtc > last ? last : todayUtc;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export default function PeriodFilterBar({ year, season, years, preserve }: PeriodFilterBarProps) {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  const update = (key: 'year' | 'season', value: string) => {
    const next = new URLSearchParams(searchParams?.toString() ?? '');
    next.set(key, value);
    for (const [k, v] of Object.entries(preserve ?? {})) {
      if (v === undefined) next.delete(k);
      else next.set(k, v);
    }
    startTransition(() => {
      router.push(`${pathname}?${next.toString()}`, { scroll: false });
    });
  };

  const activeSeason = SEASONS.find((s) => s.value === season) ?? SEASONS[0]!;
  const activeRange = resolvedRange(season, year);
  const reportingDate = resolvedReportingDate(season, year);

  return (
    <div className="cfo-filters flex flex-wrap items-center gap-2" data-cfo-print="hide">
      <label className="sr-only" htmlFor="cfo-period-season">Reporting period</label>
      <select
        id="cfo-period-season"
        value={season}
        onChange={(e) => update('season', e.target.value)}
        className="h-9 rounded-lg border border-cfo-line bg-white px-2.5 text-[12px] font-semibold text-cfo-ink"
        title={`${activeSeason.label} · ${activeRange}`}
      >
        {SEASONS.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label} — {resolvedRange(s.value, year)}
          </option>
        ))}
      </select>

      <label className="sr-only" htmlFor="cfo-period-year">Reporting year</label>
      <select
        id="cfo-period-year"
        value={String(year)}
        onChange={(e) => update('year', e.target.value)}
        className="h-9 rounded-lg border border-cfo-line bg-white px-2.5 text-[12px] font-semibold text-cfo-ink tabular"
      >
        {years.map((y) => (
          <option key={y} value={String(y)}>
            {y}
          </option>
        ))}
      </select>

      <span className="hidden items-center gap-1.5 text-[11px] font-semibold text-cfo-muted lg:inline-flex" title="Reporting date the statements are struck at">
        Reporting date <span className="tabular text-cfo-ink">{reportingDate}</span>
      </span>

      {pending && (
        <span
          role="status"
          aria-live="polite"
          className="inline-flex items-center gap-1.5 rounded-lg bg-cfo-blue-soft px-2.5 py-1.5 text-[11px] font-semibold text-cfo-blue"
        >
          <BsArrowRepeat size={11} className="animate-spin" aria-hidden />
          Updating period…
        </span>
      )}

      <button
        type="button"
        onClick={() => window.print()}
        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-cfo-navy px-3 text-[12px] font-semibold text-white hover:bg-cfo-navy-2"
        title="Print or save this report as A4 PDF"
      >
        <BsPrinter size={13} aria-hidden />
        Print A4
      </button>
    </div>
  );
}
