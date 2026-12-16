'use client';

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
  if (data.length === 0) {
    return (
      <div className="grid h-full place-items-center rounded-xl bg-cfo-surface-2 text-[12px] text-cfo-muted">
        No monthly activity in the selected period.
      </div>
    );
  }

  return (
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
}

export function InventoryCompositionChart({
  data,
  height = 280,
  centerLabel,
  centerValue,
}: InventoryCompositionChartProps) {
  if (data.length === 0) {
    return (
      <div className="grid h-full place-items-center rounded-xl bg-cfo-surface-2 text-[12px] text-cfo-muted">
        No inventory carrying value to display.
      </div>
    );
  }

  return (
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
  );
}

// ---------------------------------------------------------------------------
//  Factories for server components (keeps chart internals client-only)
// ---------------------------------------------------------------------------

export default function FinancialCharts() {
  return null;
}
