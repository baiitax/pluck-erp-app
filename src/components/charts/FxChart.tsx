'use client';

import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export default function FxChart({ data }: { data: Array<{ date: string; rate: number }> }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#DDE3DA" vertical={false} />
        <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#5F6B57' }} axisLine={false} tickLine={false} minTickGap={24} />
        <YAxis domain={['auto', 'auto']} tick={{ fontSize: 11, fill: '#5F6B57' }} axisLine={false} tickLine={false} width={48} />
        <Tooltip formatter={(v) => [`₦${Number(v ?? 0).toLocaleString()}`, 'NGN/USD']} contentStyle={{ borderRadius: 10, border: '1px solid #DDE3DA', fontSize: 12 }} />
        <Line type="monotone" dataKey="rate" stroke="#0C8838" strokeWidth={2.5} dot={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}
