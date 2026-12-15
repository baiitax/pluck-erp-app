'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTransition } from 'react';

const SEASONS = [
  { v: 'MAIN_SEASON', l: 'Main Season (Nov–Oct)' },
  { v: 'OFF_SEASON', l: 'Off Season (Jul–Oct)' },
  { v: 'FULL_YEAR', l: 'Full Year (Jan–Dec)' },
];

/** URL-driven period filter (?season=...&year=...) — server components read it. */
export default function PeriodFilter({ season, year, years }: { season: string; year: number; years: number[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const [pending, startTransition] = useTransition();

  const update = (key: string, value: string) => {
    const next = new URLSearchParams(sp.toString());
    next.set(key, value);
    startTransition(() => router.push(`${pathname}?${next.toString()}`));
  };

  return (
    <div className="cfo-filters flex flex-wrap items-center gap-2">
      <select
        aria-label="Season"
        value={season}
        onChange={(e) => update('season', e.target.value)}
        className="h-9 rounded-lg border border-cfo-line bg-white px-2.5 text-[12px] font-semibold text-cfo-ink"
      >
        {SEASONS.map((s) => <option key={s.v} value={s.v}>{s.l}</option>)}
      </select>
      <select
        aria-label="Year"
        value={String(year)}
        onChange={(e) => update('year', e.target.value)}
        className="h-9 rounded-lg border border-cfo-line bg-white px-2.5 text-[12px] font-semibold text-cfo-ink"
      >
        {years.map((y) => <option key={y} value={String(y)}>{y}</option>)}
      </select>
      {pending && <span className="text-[11px] text-cfo-muted">Loading…</span>}
    </div>
  );
}
