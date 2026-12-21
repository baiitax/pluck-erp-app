'use client';

import type { ReactNode } from 'react';

/**
 * Bloomberg-terminal-style chart frame: numbered panel header, kicker,
 * right-hand controls slot, dismissible caveat strip and a print-safe footer.
 * Every chart on the two analytical dashboards sits inside one of these so
 * the page reads as one instrument, not a pile of cards.
 */
export default function InstitutionalChartFrame({
  index, kicker, title, subtitle, actions, footnote, children, tone = 'default',
}: {
  index?: string;
  kicker: string;
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  footnote?: string;
  children: ReactNode;
  tone?: 'default' | 'alert';
}) {
  return (
    <section className={`cfo-card print-avoid-break flex min-w-0 flex-col overflow-hidden ${tone === 'alert' ? 'border-cfo-red/25' : ''}`}>
      <header className={`flex flex-wrap items-start justify-between gap-3 border-b border-cfo-line px-4 py-3 sm:px-5 ${tone === 'alert' ? 'bg-cfo-red-soft' : 'bg-white'}`}>
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">
            {index ? <span className="num rounded bg-cfo-navy px-1.5 py-0.5 text-[9.5px] font-bold tracking-[0.08em] text-white">{index}</span> : null}
            {kicker}
          </p>
          <h2 className="mt-1.5 text-[15px] font-bold leading-tight tracking-[-0.01em] text-cfo-ink">{title}</h2>
          {subtitle ? <p className="mt-1 text-[11.5px] leading-5 text-cfo-muted">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2 print:hidden">{actions}</div> : null}
      </header>
      <div className="flex-1 px-4 py-4 sm:px-5">{children}</div>
      {footnote ? (
        <footer className="border-t border-cfo-line bg-cfo-surface-2 px-4 py-2 text-[10.5px] leading-4 text-cfo-muted sm:px-5">{footnote}</footer>
      ) : null}
    </section>
  );
}
