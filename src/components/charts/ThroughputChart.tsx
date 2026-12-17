'use client';

import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export default function ThroughputChart({ data }: { data: Array<{ date: string; rawKg: number; cleanKg: number; yieldPct: number }> }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#DDE3DA" vertical={false} />
        <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#5F6B57' }} axisLine={false} tickLine={false} minTickGap={24} />
        <YAxis yAxisId="kg" tickFormatter={(v: number) => `${(v / 1000).toFixed(0)}t`} tick={{ fontSize: 11, fill: '#5F6B57' }} axisLine={false} tickLine={false} width={38} />
        <YAxis yAxisId="pct" orientation="right" domain={[60, 95]} tickFormatter={(v: number) => `${v}%`} tick={{ fontSize: 11, fill: '#5F6B57' }} axisLine={false} tickLine={false} width={40} />
        <Tooltip contentStyle={{ borderRadius: 10, border: '1px solid #DDE3DA', fontSize: 12 }} />
        <Bar yAxisId="kg" dataKey="rawKg" name="Raw used (kg)" fill="#8B948B" radius={[3, 3, 0, 0]} maxBarSize={18} />
        <Bar yAxisId="kg" dataKey="cleanKg" name="Clean output (kg)" fill="#0C8838" radius={[3, 3, 0, 0]} maxBarSize={18} />
        <Line yAxisId="pct" type="monotone" dataKey="yieldPct" name="Yield %" stroke="#C68A12" strokeWidth={2} dot={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
