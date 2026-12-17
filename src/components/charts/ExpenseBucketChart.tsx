'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export default function ExpenseBucketChart({ data }: { data: Array<{ bucket: string; total: number }> }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#DDE3DA" horizontal={false} />
        <XAxis type="number" tickFormatter={(v: number) => `${Math.round(v / 1_000_000)}M`} tick={{ fontSize: 11, fill: '#5F6B57' }} axisLine={false} tickLine={false} />
        <YAxis type="category" dataKey="bucket" tick={{ fontSize: 11, fill: '#0f172a' }} axisLine={false} tickLine={false} width={130} />
        <Tooltip formatter={(v) => `₦${(Number(v ?? 0) / 1_000_000).toFixed(1)}M`} contentStyle={{ borderRadius: 10, border: '1px solid #DDE3DA', fontSize: 12 }} />
        <Bar dataKey="total" fill="#0C8838" radius={[0, 4, 4, 0]} maxBarSize={22} />
      </BarChart>
    </ResponsiveContainer>
  );
}
