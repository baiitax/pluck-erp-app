'use client';

import type { ReactNode } from 'react';

/** Client wrapper so Recharts mounts only after hydration (no SSR mismatch). */
export default function ChartFrame({ title, children, height = 260 }: { title: string; children: ReactNode; height?: number }) {
  return (
    <section className="cfo-card cfo-card-pad">
      <h3 className="mb-2 text-[13px] font-bold tracking-tight text-cfo-ink">{title}</h3>
      <div style={{ width: '100%', height }}>
        {children}
      </div>
    </section>
  );
}
