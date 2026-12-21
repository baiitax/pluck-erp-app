'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';

import type { AnalyticsScopeInfo } from '@/services/analytics/types';

import BoardTargetsDrawer, {
  BoardTargetsTrigger,
  type BoardTargetFormRow,
  type BoardTargetSiteOption,
} from './BoardTargetsDrawer';

/**
 * The instrument header both analytical dashboards share: the dark terminal
 * band with the scope line, the Board-target compliance counter, the print /
 * PDF action, the jump nav and the Board KPI targets trigger.
 */
export default function AnalyticsMasthead({
  eyebrow, title, standfirst, scope, boardCounts, jumpNav, pdfHref, divisionSlot, periodSlot, boardRows, boardSites, canGovernBoard,
}: {
  eyebrow: string;
  title: string;
  standfirst: string;
  scope: AnalyticsScopeInfo;
  boardCounts: { onTarget: number; watch: number; breach: number; noData: number; total: number };
  jumpNav: Array<{ id: string; label: string }>;
  pdfHref: string;
  divisionSlot?: ReactNode;
  periodSlot?: ReactNode;
  boardRows: BoardTargetFormRow[];
  boardSites: BoardTargetSiteOption[];
  canGovernBoard: boolean;
}) {
  const [targetsOpen, setTargetsOpen] = useState(false);

  return (
    <header className="obsidian overflow-hidden rounded-2xl print:rounded-none print:border print:border-slate-400 print:bg-white print:text-black">
      <div className="grid gap-4 p-5 sm:p-6 xl:grid-cols-[minmax(0,1fr)_auto] xl:items-end">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#34d399] print:text-black">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_0_3px_rgba(52,211,153,0.18)] print:hidden" />
            Pluck Agro Allied Limited
            <span className="text-white/40 print:text-black">/</span>
            {eyebrow}
          </p>
          <h1 className="mt-2.5 text-[26px] font-semibold leading-tight tracking-[-0.02em] sm:text-[30px]">{title}</h1>
          <p className="mt-2 max-w-3xl text-[13px] leading-6 text-slate-300 print:text-black">{standfirst}</p>
          <p className="num mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-medium tracking-[0.02em] text-[#34d399] print:text-black">
            <span>{scope.periodLabel}</span>
            <span className="text-white/30">·</span>
            <span>{scope.periodStart} → {scope.periodEnd}</span>
            <span className="text-white/30">·</span>
            <span>{scope.divisionLabel}</span>
            {scope.farmSiteLabel ? <><span className="text-white/30">·</span><span>{scope.farmSiteLabel}</span></> : null}
            <span className="text-white/30">·</span>
            <span>Reporting date {scope.reportingDate}</span>
          </p>
        </div>
        <div className="flex flex-col items-stretch gap-2 xl:items-end print:hidden">
          {divisionSlot}
          <div className="flex items-center gap-2">
            {periodSlot}
            <Link
              href={pdfHref}
              target="_blank"
              rel="noopener"
              className="inline-flex min-h-10 items-center rounded-xl border border-white/15 bg-white/5 px-3 text-[11px] font-bold text-white hover:bg-white/10"
            >
              PDF pack
            </Link>
          </div>
        </div>
      </div>

      {/* Board compliance ribbon + governance trigger */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-white/[0.04] px-5 py-2.5 sm:px-6 print:border-slate-300 print:bg-white">
        <div className="num flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-300 print:text-black">
          <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-slate-400 print:text-black">Board scorecard</span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-400" />{boardCounts.onTarget} on target</span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-amber-400" />{boardCounts.watch} watch</span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-rose-400" />{boardCounts.breach} breach</span>
          <span className="text-slate-500 print:text-black">{boardCounts.noData} no data · {boardCounts.total} metrics</span>
        </div>
        {canGovernBoard ? (
          <div className="flex items-center gap-2">
            <div className="rounded-lg bg-white/95 p-0.5">
              <BoardTargetsTrigger onClick={() => setTargetsOpen(true)} breachCount={boardCounts.breach} />
            </div>
          </div>
        ) : null}
      </div>

      {/* Sticky jump nav */}
      <nav aria-label="Page sections" className="sticky top-0 z-30 flex gap-1 overflow-x-auto border-t border-white/10 bg-[#111c09]/95 px-3 py-1.5 backdrop-blur print:hidden">
        {jumpNav.map((j) => (
          <a
            key={j.id}
            href={`#${j.id}`}
            className="num shrink-0 rounded-lg px-2.5 py-1.5 text-[10.5px] font-bold uppercase tracking-[0.08em] text-slate-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            {j.label}
          </a>
        ))}
      </nav>

      <BoardTargetsDrawer
        open={targetsOpen}
        onClose={() => setTargetsOpen(false)}
        rows={boardRows}
        sites={boardSites}
        fiscalYear={scope.fiscalYear}
      />
    </header>
  );
}
