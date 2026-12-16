'use client';

import { useState } from 'react';
import { BsChevronDown, BsChevronRight } from 'react-icons/bs';
import {
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import type { DonutSlice, ProfitTrendPoint } from '@/lib/serializers';

// ---------------------------------------------------------------------------
//  Shared formatters — compact NGN ticks (₦10.5M, ₦1.2B) without float drift
// ---------------------------------------------------------------------------

const TICK_UNITS: Array<{ threshold: number; suffix: string; divisor: number }> = [
  { threshold: 1_000_000_000, suffix: 'B', divisor: 1_000_000_000 },
  { threshold: 1_000_000, suffix: 'M', divisor: 1_000_000 },
  { threshold: 1_000, suffix: 'K', divisor: 1_000 },
];

/**
 * Format an axis tick (the only place a JS number is used is the chart
 * coordinate itself; the label is produced by string scaling, not financial
 * arithmetic — every authoritative figure is sent as an exact decimal string).
 */
export function compactNgnTick(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  for (const u of TICK_UNITS) {
    if (abs >= u.threshold) {
      return `${sign}₦${(abs / u.divisor).toFixed(1)}${u.suffix}`;
    }
  }
  return `${sign}₦${abs.toFixed(0)}`;
}

export function fullNgnLabel(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  const [intPart = '0', frac = '00'] = abs.toFixed(2).split('.');
  return `${sign}₦${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`;
}

// ---------------------------------------------------------------------------
//  ProfitTrendChart — monthly Net Export Revenue / COGS / Gross Profit
// ---------------------------------------------------------------------------

export interface ProfitTrendChartProps {
  data: ProfitTrendPoint[];
  height?: number;
}


/**
 * Dark-obsidian floating tooltip used by every chart on the platform. Figures
 * are mono/tabular so a tooltip value lines up with the table below it.
 */
const OBSIDIAN_TOOLTIP = {
  contentStyle: {
    background: '#0B1220',
    border: '1px solid rgba(255,255,255,0.10)',
    borderRadius: 12,
    padding: '10px 14px',
    boxShadow: '0 12px 32px -12px rgba(15,23,42,0.55)',
    fontSize: 12,
  },
  itemStyle: { color: '#F8FAFC', fontVariantNumeric: 'tabular-nums' as const },
  labelStyle: { color: '#94A3B8', fontSize: 10, textTransform: 'uppercase' as const, letterSpacing: '0.06em', marginBottom: 4 },
  cursor: { stroke: '#CBD5E1', strokeDasharray: '3 3' },
} as const;

const GRID_STROKE = { stroke: '#E2E8F0', strokeDasharray: '3 3', strokeOpacity: 0.9 } as const;

export function ProfitTrendChart({ data, height = 280 }: ProfitTrendChartProps) {
  const [showTable, setShowTable] = useState(false);
  if (data.length === 0) {
    return (
      <div className="grid h-full place-items-center rounded-xl bg-cfo-surface-2 text-[12px] text-cfo-muted">
        No monthly activity in the selected period.
      </div>
    );
  }

  // The y-axis is anchored to the largest revenue/COGS month. A single month
  // whose revenue was booked on an order date and whose COGS landed on a later
  // dispatch date (the known timing artefact, C4) can dip far below zero, and
  // letting it drive the scale shrinks twelve months of trading into a
  // hairline at the top. Cap the negative side at the deepest real month scaled
  // by a sensible margin; the dip is still visible, it just isn't the story.
  const nums = data.flatMap((d) => [Number(d.revenue), Number(d.cogs), Number(d.grossProfit)]);
  const maxPos = Math.max(0, ...nums);
  const minNeg = Math.min(0, ...nums);
  const yDomain: [number, number] = [
    minNeg < 0 ? Math.max(minNeg, -maxPos * 0.35) : 0,
    maxPos > 0 ? maxPos * 1.08 : 1,
  ];

  return (
    <div>
      <div style={{ width: '100%', height }}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
            <CartesianGrid {...GRID_STROKE} vertical={false} />
            <XAxis
              dataKey="month"
              tick={{ fontSize: 11, fill: '#64748b' }}
              axisLine={false}
              tickLine={false}
              minTickGap={12}
            />
            <YAxis
              domain={yDomain}
              tickFormatter={(v: number) => compactNgnTick(v)}
              tick={{ fontSize: 11, fill: '#64748b' }}
              axisLine={false}
              tickLine={false}
              width={64}
            />
          <Tooltip
            formatter={(value, name) => [fullNgnLabel(Number(value ?? 0)), String(name)]}
            {...OBSIDIAN_TOOLTIP}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Line
            type="monotone"
            dataKey="revenue"
            name="Net Export Revenue"
            stroke="#2563EB"
            strokeWidth={2.5}
            dot={{ r: 2.5 }}
            activeDot={{ r: 4 }}
          />
          <Line
            type="monotone"
            dataKey="cogs"
            name="COGS"
            stroke="#94a3b8"
            strokeWidth={2}
            strokeDasharray="4 3"
            dot={false}
          />
          <Line
            type="monotone"
            dataKey="grossProfit"
            name="Gross Profit"
            stroke="#168643"
            strokeWidth={2.5}
            dot={false}
          />
        </LineChart>
        </ResponsiveContainer>
      </div>

      <ChartTableToggle
        open={showTable}
        onToggle={() => setShowTable((v) => !v)}
        label="View monthly figures as a table"
        columns={['Month', 'Revenue', 'COGS', 'Gross Profit']}
        rows={data.map((d) => [d.month, fullNgnLabel(Number(d.revenue)), fullNgnLabel(Number(d.cogs)), fullNgnLabel(Number(d.grossProfit))])}
      />
    </div>
  );
}

/** Accessible table beneath a chart — screen-reader and copy-paste friendly. */
function ChartTableToggle({
  open,
  onToggle,
  label,
  columns,
  rows,
}: {
  open: boolean;
  onToggle: () => void;
  label: string;
  columns: string[];
  rows: string[][];
}) {
  return (
    <div className="mt-2 print:hidden">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="cfo-actions inline-flex items-center gap-1 text-[10.5px] font-semibold text-cfo-blue hover:underline"
      >
        {open ? <BsChevronDown size={10} aria-hidden /> : <BsChevronRight size={10} aria-hidden />}
        {open ? 'Hide the table' : label}
      </button>
      {open && (
        <div className="mt-1.5 max-h-[220px] overflow-auto rounded-lg border border-cfo-line">
          <table className="cfo-table">
            <caption className="sr-only">{label}</caption>
            <thead>
              <tr>
                {columns.map((c, i) => (
                  <th key={c} className={i === 0 ? 'text-left' : 'text-right'}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((cell, ci) => (
                    <td key={ci} className={ci === 0 ? '' : 'cfo-num'}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
//  InventoryCompositionChart — doughnut by product category / stage
// ---------------------------------------------------------------------------

const DONUT_COLORS = ['#1d3218', '#306646', '#168643', '#d97706', '#7c3aed', '#dc2626', '#0891b2', '#64748b'];

export interface InventoryCompositionChartProps {
  data: DonutSlice[];
  height?: number;
  centerLabel?: string;
  centerValue?: string;
  /** Shown when there is nothing to draw — the reason, not "no data". */
  emptyNote?: string;
}

export function InventoryCompositionChart({
  data,
  height = 280,
  centerLabel,
  centerValue,
  emptyNote,
}: InventoryCompositionChartProps) {
  const [showTable, setShowTable] = useState(false);
  if (data.length === 0) {
    return (
      <div className="grid h-full place-items-center rounded-xl bg-cfo-surface-2 px-4 py-6 text-center">
        <div>
          <p className="text-[12px] font-semibold text-cfo-ink">No inventory carrying value at the reporting date</p>
          <p className="mx-auto mt-1 max-w-xs text-[11px] leading-snug text-cfo-muted">
            {emptyNote ??
              'Stock on hand is nil. That is a recorded position, not a missing figure — the inventory ledger and the exceptions grid show the movement that took it to zero.'}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div>
    <div className="relative" style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={data}
            dataKey="value"
            nameKey="name"
            innerRadius="58%"
            outerRadius="84%"
            paddingAngle={2}
            stroke="#fff"
            strokeWidth={2}
          >
            {data.map((_, i) => (
              <Cell key={i} fill={DONUT_COLORS[i % DONUT_COLORS.length]} />
            ))}
          </Pie>
          <Tooltip
            formatter={(value, name) => [fullNgnLabel(Number(value ?? 0)), String(name)]}
            {...OBSIDIAN_TOOLTIP}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
        </PieChart>
      </ResponsiveContainer>
      {centerValue && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-8">
          <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">{centerLabel}</span>
          <span className="mt-0.5 text-[15px] font-bold tabular text-cfo-ink">{centerValue}</span>
        </div>
      )}
    </div>
    <ChartTableToggle
      open={showTable}
      onToggle={() => setShowTable((v) => !v)}
      label="View composition as a table"
      columns={['Component', 'Carrying value']}
      rows={data.map((d) => [String(d.name), fullNgnLabel(Number(d.value))])}
    />
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Factories for server components (keeps chart internals client-only)
// ---------------------------------------------------------------------------

export default function FinancialCharts() {
  return null;
}
