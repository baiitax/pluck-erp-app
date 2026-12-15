'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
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
 * Stacked bar comparing Clean Yield %, Recoverable Waste % and Unseen /
 * Moisture Loss % per product category. The three series should sum to 100%
 * for a mass-balanced period — the stacked bar makes any gap visible.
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
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
          <XAxis dataKey="product" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
          <YAxis
            domain={[0, 100]}
            tickFormatter={(v: number) => `${v}%`}
            tick={{ fontSize: 11, fill: '#64748b' }}
            axisLine={false}
            tickLine={false}
            width={42}
          />
          <Tooltip
            formatter={(value, name) => [`${Number(value ?? 0).toFixed(2)}%`, String(name)]}
            contentStyle={{ borderRadius: 10, border: '1px solid #e5e7eb', fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar dataKey="cleanYieldPct" name="Clean Yield %" stackId="a" fill="#168643" radius={[0, 0, 0, 0]} maxBarSize={54} />
          <Bar dataKey="recoverableWastePct" name="Recoverable Waste %" stackId="a" fill="#d97706" maxBarSize={54} />
          <Bar dataKey="unseenLossPct" name="Unseen / Moisture Loss %" stackId="a" fill="#dc2626" radius={[4, 4, 0, 0]} maxBarSize={54} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
