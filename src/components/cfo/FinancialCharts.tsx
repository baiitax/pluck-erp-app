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
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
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
            contentStyle={{ borderRadius: 10, border: '1px solid #e5e7eb', fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Line
            type="monotone"
            dataKey="revenue"
            name="Net Export Revenue"
            stroke="#2563eb"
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
            stroke="#059669"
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

const DONUT_COLORS = ['#0b1220', '#2563eb', '#059669', '#d97706', '#7c3aed', '#dc2626', '#0891b2', '#64748b'];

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
            contentStyle={{ borderRadius: 10, border: '1px solid #e5e7eb', fontSize: 12 }}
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
