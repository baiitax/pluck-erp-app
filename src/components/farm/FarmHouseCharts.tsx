'use client';

import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

const compactNgn = (value: number): string => {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1_000_000_000) return `${sign}₦${(abs / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${sign}₦${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}₦${(abs / 1_000).toFixed(0)}K`;
  return `${sign}₦${abs.toFixed(0)}`;
};

export interface FarmMonthlyPoint {
  label: string;
  revenue: number;
  feedVetCost: number;
  margin: number;
}

/**
 * Monthly revenue / feed-vet cost / margin for the poultry division.
 * A ComposedChart: revenue and cost as bars, margin as a line over the top.
 */
export function FarmMonthlyChart({ data, height = 260 }: { data: FarmMonthlyPoint[]; height?: number }) {
  if (data.length === 0) {
    return <p className="px-2 py-10 text-center text-[13px] text-[#5F6B57]">No monthly postings in this period.</p>;
  }
  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: 12, right: 12, left: 4, bottom: 4 }}>
          <CartesianGrid stroke="#DDE3DA" strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#5F6B57' }} tickLine={false} axisLine={{ stroke: '#DDE3DA' }} />
          <YAxis tickFormatter={compactNgn} tick={{ fontSize: 11, fill: '#5F6B57' }} tickLine={false} axisLine={false} width={64} />
          <Tooltip formatter={(v, name) => [compactNgn(Number(v)), String(name)]} contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #DDE3DA' }} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar dataKey="revenue" name="Revenue" fill="#0C8838" radius={[3, 3, 0, 0]} maxBarSize={34} />
          <Bar dataKey="feedVetCost" name="Feed + vet cost" fill="#C68A12" radius={[3, 3, 0, 0]} maxBarSize={34} />
          <Line type="monotone" dataKey="margin" name="Margin" stroke="#111C09" strokeWidth={2} dot={{ r: 2.5 }} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface BatchEconPoint {
  batchRef: string;
  revenue: number;
  cost: number;
  margin: number;
}

/**
 * Per-batch unit economics: revenue vs cost bars with margin as a line.
 */
export function BatchEconomicsChart({ data, height = 260 }: { data: BatchEconPoint[]; height?: number }) {
  if (data.length === 0) {
    return <p className="px-2 py-10 text-center text-[13px] text-[#5F6B57]">No flock batches with economics yet.</p>;
  }
  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: 12, right: 12, left: 4, bottom: 4 }}>
          <CartesianGrid stroke="#DDE3DA" strokeDasharray="3 3" vertical={false} />
          <XAxis dataKey="batchRef" tick={{ fontSize: 11, fill: '#5F6B57' }} tickLine={false} axisLine={{ stroke: '#DDE3DA' }} />
          <YAxis tickFormatter={compactNgn} tick={{ fontSize: 11, fill: '#5F6B57' }} tickLine={false} axisLine={false} width={64} />
          <Tooltip formatter={(v, name) => [compactNgn(Number(v)), String(name)]} contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #DDE3DA' }} />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar dataKey="revenue" name="Revenue" fill="#0C8838" radius={[3, 3, 0, 0]} maxBarSize={34} />
          <Bar dataKey="cost" name="Cost" fill="#C68A12" radius={[3, 3, 0, 0]} maxBarSize={34} />
          <Line type="monotone" dataKey="margin" name="Margin" stroke="#111C09" strokeWidth={2} dot={{ r: 2.5 }} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
