'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface MillingPoint {
  product: string;
  cleanYieldPct: number;
  recoverableWastePct: number;
  unseenLossPct: number;
  cleanYieldLabel: string;
  wasteLabel: string;
  unseenLabel: string;
}

/**
 * Stacked bar: Clean Yield %, Recoverable Waste % and Unseen / Moisture Loss %
 * per grade. The three are shares of the same raw input, so they sum to exactly
 * 100 % on a mass-balanced set — the reference line makes any gap visible.
 *
 * UNSEEN CAN BE NEGATIVE. `unseen_loss_kg` is the balancing figure: on a run
 * where clean + by-products exceed the raw used (nine legacy rows), unseen is
 * stored negative and this series is a negative bar. The axis therefore has to
 * admit below zero — the old fixed `domain={[0, 100]}` clipped that bar out of
 * existence, so the chart drew a stack that looked complete while a whole
 * grade's over-output was invisible.
 */
export default function MillingEfficiencyChart({ data }: { data: MillingPoint[] }) {
  if (data.length === 0) {
    return (
      <div className="grid h-full place-items-center rounded-xl bg-cfo-surface-2 text-[12px] text-cfo-muted">
        No approved cleaning runs in the selected period.
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height: '100%' }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#DDE3DA" vertical={false} />
          <XAxis dataKey="product" tick={{ fontSize: 11, fill: '#5F6B57' }} axisLine={false} tickLine={false} />
          <YAxis
            domain={[(dataMin: number) => Math.min(0, Math.floor((dataMin - 2) / 5) * 5), 100]}
            tickFormatter={(v: number) => `${v}%`}
            tick={{ fontSize: 11, fill: '#5F6B57' }}
            axisLine={false}
            tickLine={false}
            width={44}
          />
          <ReferenceLine y={0} stroke="#8B948B" strokeWidth={1} />
          <ReferenceLine y={100} stroke="#8B948B" strokeDasharray="4 4" strokeWidth={1} />
          <Tooltip
            formatter={(value, name) => [`${Number(value ?? 0).toFixed(2)}%`, String(name)]}
            contentStyle={{ borderRadius: 10, border: '1px solid #DDE3DA', fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar dataKey="cleanYieldPct" name="Clean Yield %" stackId="a" fill="#0C8838" maxBarSize={54} />
          <Bar dataKey="recoverableWastePct" name="Recoverable Waste %" stackId="a" fill="#C68A12" maxBarSize={54} />
          <Bar dataKey="unseenLossPct" name="Unseen / Moisture Loss %" stackId="a" fill="#dc2626" radius={[4, 4, 0, 0]} maxBarSize={54} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
