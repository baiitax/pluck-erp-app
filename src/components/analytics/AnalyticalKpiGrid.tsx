'use client';

import { useState } from 'react';
import { BsArrowUpRight, BsInfoCircle } from 'react-icons/bs';

import type { AnalyticalKpi, MetricProvenance } from '@/services/analytics/types';

import MetricProvenanceDrawer, { TargetBadge, TargetBar } from './MetricProvenanceDrawer';

type Spark = Array<{ label: string; value: string }>;

/** Tiny inline sparkline (no chart lib) — the server already rounded every point. */
function Sparkline({ points }: { points: Spark }) {
  if (points.length < 2) return null;
  const nums = points.map((p) => Number(p.value));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const lo = Math.min(...nums);
  const hi = Math.max(...nums);
  const span = hi - lo || 1;
  const w = 96;
  const h = 26;
  const path = nums
    .map((n, i) => `${i === 0 ? 'M' : 'L'}${((i / (nums.length - 1)) * w).toFixed(1)},${(h - ((n - lo) / span) * (h - 4) - 2).toFixed(1)}`)
    .join(' ');
  const last = nums[nums.length - 1]!;
  const up = last >= nums[0]!;
  return (
    <svg viewBox={`0 0 ${w} ${h}`} width={w} height={h} className="shrink-0 overflow-visible" role="img" aria-label={`Trailing trend: ${points.map((p) => p.label).join(', ')}`}>
      <path d={path} fill="none" stroke={up ? 'var(--color-cfo-green)' : 'var(--color-cfo-red)'} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={w} cy={h - ((last - lo) / span) * (h - 4) - 2} r="2.2" fill={up ? 'var(--color-cfo-green)' : 'var(--color-cfo-red)'} />
    </svg>
  );
}

export function AnalyticalKpiCard({ kpi, onOpen }: { kpi: AnalyticalKpi; onOpen: () => void }) {
  return (
    <article className="cfo-card cfo-card-pad print-avoid-break flex min-w-0 flex-col">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="cfo-kpi-label truncate">{kpi.label}</p>
          <p className="mt-0.5 truncate text-[10px] font-medium uppercase tracking-[0.1em] text-cfo-muted/80">{kpi.provenanceTag}</p>
        </div>
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Open provenance for ${kpi.label}`}
          className="grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-cfo-line text-cfo-muted transition-colors hover:border-cfo-line-2 hover:bg-cfo-surface-2 print:hidden"
        >
          <BsInfoCircle size={13} aria-hidden />
        </button>
      </div>

      <p className="num mt-3 break-words text-[26px] font-bold leading-none tracking-[-0.02em] text-cfo-ink">{kpi.value}</p>
      <p className="mt-1.5 flex items-baseline gap-1.5 text-[11px] text-cfo-muted">
        <span>{kpi.unitLabel}</span>
        {kpi.priorValue ? (
          <span className="num">
            · {kpi.priorLabel ?? 'prior'} <span className="font-semibold text-cfo-ink/70">{kpi.priorValue}</span>
          </span>
        ) : null}
      </p>

      <TargetBar target={kpi.target} />

      <div className="mt-3 flex items-end justify-between gap-2">
        <TargetBadge target={kpi.target} />
        <Sparkline points={kpi.spark} />
      </div>

      <button
        type="button"
        onClick={onOpen}
        className="mt-3 inline-flex min-h-8 items-center gap-1 text-[11px] font-bold text-cfo-green hover:text-cfo-navy print:hidden"
      >
        Provenance <BsArrowUpRight size={11} aria-hidden />
      </button>
    </article>
  );
}

/** Grid of analytical KPI cards with one shared provenance drawer. */
export default function AnalyticalKpiGrid({
  kpis, provenance, columns = 4,
}: {
  kpis: AnalyticalKpi[];
  provenance: Record<string, MetricProvenance>;
  columns?: 3 | 4 | 5;
}) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = openKey ? provenance[openKey] ?? null : null;
  const gridCols = columns === 5 ? 'xl:grid-cols-5 lg:grid-cols-3 sm:grid-cols-2' : columns === 3 ? 'lg:grid-cols-3 sm:grid-cols-2' : 'xl:grid-cols-4 lg:grid-cols-2 sm:grid-cols-2';
  return (
    <>
      <div className={`grid grid-cols-1 gap-3 ${gridCols}`}>
        {kpis.map((kpi) => (
          <AnalyticalKpiCard key={kpi.metricKey} kpi={kpi} onOpen={() => setOpenKey(kpi.metricKey)} />
        ))}
      </div>
      <MetricProvenanceDrawer provenance={open} open={open !== null} onClose={() => setOpenKey(null)} />
    </>
  );
}
