'use client';

import { Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export interface TrendPoint { month: string; revenue: number; cogs: number; grossProfit: number }

export default function RevenueCogsChart({ data }: { data: TrendPoint[] }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
        <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
        <YAxis tickFormatter={(v: number) => `${Math.round(v / 1_000_000)}M`} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} width={42} />
        <Tooltip formatter={(v, n) => [`₦${(Number(v ?? 0) / 1_000_000).toFixed(1)}M`, String(n)]} contentStyle={{ borderRadius: 10, border: '1px solid #e2e8f0', fontSize: 12 }} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Bar dataKey="revenue" name="Revenue" fill="#306646" radius={[4, 4, 0, 0]} maxBarSize={28} />
        <Bar dataKey="cogs" name="COGS" fill="#94a3b8" radius={[4, 4, 0, 0]} maxBarSize={28} />
        <Line type="monotone" dataKey="grossProfit" name="Gross Profit" stroke="#168643" strokeWidth={2.5} dot={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
