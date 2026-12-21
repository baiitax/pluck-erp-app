'use client';

import { useId } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { compactNgnTick } from '@/components/cfo/FinancialCharts';

// ---------------------------------------------------------------------------
//  Shared chart chrome — one tooltip, one axis, one palette
// ---------------------------------------------------------------------------

const AXIS = { fontSize: 10.5, fill: 'var(--color-cfo-muted)' } as const;
const GRID = { stroke: 'var(--color-cfo-line)', strokeDasharray: '2 3' } as const;

const TONE = {
  green: 'var(--color-cfo-green)',
  red: 'var(--color-cfo-red)',
  orange: 'var(--color-cfo-orange)',
  navy: 'var(--color-cfo-navy)',
  line: 'var(--color-cfo-line-2)',
  muted: 'var(--color-cfo-muted)',
} as const;

function TerminalTooltip({
  active, payload, label, format,
}: {
  active?: boolean;
  payload?: Array<{ name?: string; value?: number | string; color?: string; payload?: Record<string, unknown> }>;
  label?: string | number;
  format?: (value: number, name?: string) => string;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-lg border border-cfo-line-2 bg-white px-3 py-2 shadow-cfo-pop">
      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">{label}</p>
      <ul className="mt-1.5 space-y-0.5">
        {payload.map((p, i) => (
          <li key={i} className="flex items-center justify-between gap-4 text-[11.5px]">
            <span className="flex items-center gap-1.5 text-cfo-ink">
              <span className="h-2 w-2 rounded-sm" style={{ background: p.color }} />
              {p.name}
            </span>
            <span className="num font-bold text-cfo-ink">
              {format && typeof p.value === 'number' ? format(p.value, p.name) : String(p.value)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const ngnFormat = (v: number) => `₦${compactNgnTick(v)}`;
const plainFormat = (v: number) => v.toLocaleString('en-GB', { maximumFractionDigits: 2 });

// ---------------------------------------------------------------------------
//  A. Monthly revenue / gross profit / net profit trend
// ---------------------------------------------------------------------------

export interface TrendPoint { month: string; label: string; revenueNgn: number; grossProfitNgn: number; netProfitNgn: number }

export function RevenueProfitTrend({ data, height = 240 }: { data: TrendPoint[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
        <CartesianGrid {...GRID} vertical={false} />
        <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: TONE.line }} />
        <YAxis tick={AXIS} tickLine={false} axisLine={false} tickFormatter={(v: number) => compactNgnTick(v)} width={52} />
        <Tooltip content={<TerminalTooltip format={ngnFormat} />} cursor={{ stroke: TONE.line }} />
        <Legend wrapperStyle={{ fontSize: 10.5, paddingTop: 6 }} iconType="plainline" />
        <ReferenceLine y={0} stroke={TONE.line} />
        <Line type="monotone" dataKey="revenueNgn" name="Revenue" stroke={TONE.navy} strokeWidth={2} dot={{ r: 2 }} activeDot={{ r: 4 }} />
        <Line type="monotone" dataKey="grossProfitNgn" name="Gross profit" stroke={TONE.green} strokeWidth={2} dot={{ r: 2 }} activeDot={{ r: 4 }} />
        <Line type="monotone" dataKey="netProfitNgn" name="Net profit" stroke={TONE.orange} strokeWidth={1.75} strokeDasharray="4 3" dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

// ---------------------------------------------------------------------------
//  B. Divisional revenue contribution (horizontal bars)
// ---------------------------------------------------------------------------

export interface DivisionRevenuePoint { key: string; label: string; revenueNgn: number; grossProfitNgn: number }

export function DivisionalRevenueBars({ data, height = 180 }: { data: DivisionRevenuePoint[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 4 }}>
        <CartesianGrid {...GRID} horizontal={false} />
        <XAxis type="number" tick={AXIS} tickLine={false} axisLine={false} tickFormatter={(v: number) => compactNgnTick(v)} />
        <YAxis type="category" dataKey="label" tick={{ ...AXIS, fontSize: 10 }} width={112} tickLine={false} axisLine={false} />
        <Tooltip content={<TerminalTooltip format={ngnFormat} />} cursor={{ fill: 'var(--color-cfo-surface-2)' }} />
        <Bar dataKey="revenueNgn" name="Revenue" radius={[0, 3, 3, 0]} maxBarSize={22}>
          {data.map((d, i) => (
            <Cell key={d.key} fill={i === 0 ? TONE.navy : i === 1 ? TONE.green : TONE.muted} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

// ---------------------------------------------------------------------------
//  C. Cash balance & burn trend
// ---------------------------------------------------------------------------

export interface CashTrendPoint { label: string; cashNgn: number }

export function CashRunwayChart({ data, avgMonthlyOpexNgn, height = 190 }: { data: CashTrendPoint[]; avgMonthlyOpexNgn: number; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
        <CartesianGrid {...GRID} vertical={false} />
        <XAxis dataKey="label" tick={AXIS} tickLine={false} axisLine={{ stroke: TONE.line }} />
        <YAxis tick={AXIS} tickLine={false} axisLine={false} tickFormatter={(v: number) => compactNgnTick(v)} width={52} />
        <Tooltip content={<TerminalTooltip format={ngnFormat} />} cursor={{ stroke: TONE.line }} />
        <Line type="monotone" dataKey="cashNgn" name="Cash at month end" stroke={TONE.navy} strokeWidth={2.25} dot={{ r: 2.2 }} activeDot={{ r: 4.5 }} />
        {avgMonthlyOpexNgn > 0 ? (
          <ReferenceLine y={avgMonthlyOpexNgn} stroke={TONE.red} strokeDasharray="4 3" label={{ value: 'Monthly OpEx burn', position: 'insideTopRight', fontSize: 10, fill: TONE.red }} />
        ) : null}
      </LineChart>
    </ResponsiveContainer>
  );
}

// ---------------------------------------------------------------------------
//  D. Ratio radar-like "board" (paired horizontal bars: actual vs target)
// ---------------------------------------------------------------------------

export interface RatioBarPoint { refId: string; label: string; actual: number | null; target: number | null; unit: string }

export function RatioVsTargetBars({ data, height = 260 }: { data: RatioBarPoint[]; height?: number }) {
  const clean = data.filter((d) => d.actual !== null);
  if (clean.length === 0) return <p className="text-[12px] text-cfo-muted">No ratio can be computed from the current balances.</p>;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={clean} layout="vertical" margin={{ top: 4, right: 20, bottom: 0, left: 4 }}>
        <CartesianGrid {...GRID} horizontal={false} />
        <XAxis type="number" tick={AXIS} tickLine={false} axisLine={false} />
        <YAxis type="category" dataKey="label" tick={{ ...AXIS, fontSize: 10 }} width={132} tickLine={false} axisLine={false} />
        <Tooltip content={<TerminalTooltip format={plainFormat} />} cursor={{ fill: 'var(--color-cfo-surface-2)' }} />
        <Legend wrapperStyle={{ fontSize: 10.5, paddingTop: 6 }} />
        <Bar dataKey="target" name="Board target" fill={TONE.line} radius={[0, 3, 3, 0]} maxBarSize={12} />
        <Bar dataKey="actual" name="Actual" radius={[0, 3, 3, 0]} maxBarSize={12}>
          {clean.map((d) => (
            <Cell key={d.refId} fill={d.actual !== null && d.target !== null && d.actual >= d.target ? TONE.green : TONE.orange} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

// ---------------------------------------------------------------------------
//  E. GP variance waterfall (pure SVG — deterministic, prints cleanly)
// ---------------------------------------------------------------------------

export interface WaterfallPoint { key: string; label: string; amountNgn: number; runningNgn: number; kind: 'START' | 'BRIDGE' | 'END'; favorable: boolean }

export function VarianceWaterfall({ steps, height = 250 }: { steps: WaterfallPoint[]; height?: number }) {
  const gid = useId().replaceAll(':', '');
  if (steps.length === 0) return null;
  const values = steps.flatMap((s) => [s.runningNgn, s.runningNgn - s.amountNgn]);
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const span = hi - lo || 1;
  const w = 720;
  const h = height;
  const padL = 48;
  const padR = 8;
  const padT = 14;
  const padB = 62;
  const plotH = h - padT - padB;
  const plotW = w - padL - padR;
  const stepW = plotW / steps.length;
  const barW = Math.max(6, stepW * 0.52);
  const y = (v: number) => padT + plotH - ((v - lo) / span) * plotH;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-auto w-full" role="img" aria-label="Variance waterfall">
      <defs>
        <linearGradient id={`up-${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--color-cfo-green)" stopOpacity="0.95" />
          <stop offset="100%" stopColor="var(--color-cfo-green)" stopOpacity="0.55" />
        </linearGradient>
        <linearGradient id={`down-${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--color-cfo-red)" stopOpacity="0.55" />
          <stop offset="100%" stopColor="var(--color-cfo-red)" stopOpacity="0.95" />
        </linearGradient>
      </defs>

      {[0, 0.5, 1].map((f) => {
        const v = lo + span * f;
        return (
          <g key={f}>
            <line x1={padL} x2={w - padR} y1={y(v)} y2={y(v)} stroke="var(--color-cfo-line)" strokeDasharray="2 3" />
            <text x={padL - 6} y={y(v) + 3} textAnchor="end" fontSize="9.5" fill="var(--color-cfo-muted)" className="num">{compactNgnTick(v)}</text>
          </g>
        );
      })}
      <line x1={padL} x2={w - padR} y1={y(0)} y2={y(0)} stroke="var(--color-cfo-line-2)" />

      {steps.map((s, i) => {
        const cx = padL + stepW * i + stepW / 2;
        const from = s.kind === 'START' ? 0 : s.runningNgn - s.amountNgn;
        const to = s.kind === 'BRIDGE' ? s.runningNgn : s.kind === 'END' ? s.runningNgn : s.amountNgn;
        const top = Math.min(y(from), y(to));
        const bottom = Math.max(y(from), y(to));
        const isTotal = s.kind !== 'BRIDGE';
        const fill = isTotal ? 'var(--color-cfo-navy)' : s.favorable ? `url(#up-${gid})` : `url(#down-${gid})`;
        const label = s.label.length > 17 ? `${s.label.slice(0, 16)}…` : s.label;
        return (
          <g key={s.key}>
            <rect
              x={cx - barW / 2}
              y={top}
              width={barW}
              height={Math.max(1.5, bottom - top)}
              rx="2"
              fill={fill}
            />
            <text x={cx} y={h - padB + 14} textAnchor="middle" fontSize="9" fill="var(--color-cfo-muted)" className="num">
              {label}
            </text>
            <text x={cx} y={h - padB + 26} textAnchor="middle" fontSize="9" fontWeight="700" fill="var(--color-cfo-ink)" className="num">
              {isTotal ? compactNgnTick(to) : `${s.favorable ? '+' : '−'}${compactNgnTick(Math.abs(s.amountNgn))}`}
            </text>
            {i < steps.length - 1 ? (
              <line
                x1={cx + barW / 2}
                x2={cx + stepW - barW / 2}
                y1={y(to)}
                y2={y(to)}
                stroke="var(--color-cfo-line-2)"
                strokeDasharray="2 2"
              />
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------------------
//  F. EV attribution waterfall
// ---------------------------------------------------------------------------

export function EvWaterfall({ steps }: { steps: Array<{ key: string; label: string; amountNgn: number; runningNgn: number; kind: 'START' | 'BRIDGE' | 'END'; favorable: boolean }> }) {
  return <VarianceWaterfall steps={steps} height={230} />;
}

// ---------------------------------------------------------------------------
//  G. Poultry site comparison (crates margin + hen-day)
// ---------------------------------------------------------------------------

export interface SiteBarPoint { siteCode: string; henDayPct: number | null; crateMarginPct: number | null }

export function PoultrySiteBars({ data, height = 200 }: { data: SiteBarPoint[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
        <CartesianGrid {...GRID} vertical={false} />
        <XAxis dataKey="siteCode" tick={AXIS} tickLine={false} axisLine={{ stroke: TONE.line }} />
        <YAxis tick={AXIS} tickLine={false} axisLine={false} tickFormatter={(v: number) => `${v}%`} width={40} />
        <Tooltip content={<TerminalTooltip format={(v) => `${v.toFixed(1)}%`} />} cursor={{ fill: 'var(--color-cfo-surface-2)' }} />
        <Legend wrapperStyle={{ fontSize: 10.5, paddingTop: 6 }} />
        <Bar dataKey="henDayPct" name="Hen-day %" fill={TONE.navy} radius={[3, 3, 0, 0]} maxBarSize={26} />
        <Bar dataKey="crateMarginPct" name="Crate margin %" fill={TONE.green} radius={[3, 3, 0, 0]} maxBarSize={26} />
      </BarChart>
    </ResponsiveContainer>
  );
}
