import Link from 'next/link';
import type { ReactNode } from 'react';

import Pill from '@/components/ui/Pill';

/**
 * Shared chrome for the eight `/farm/*` operational pages.
 *
 * The farm suite has its own visual voice inside the group shell: the brand
 * palette (`#111C09` canopy, `#2C4418` forest, `#0C8838` emerald, `#00BC60`
 * bright, `#F5F7F4` canvas, `#EFF3ED` well), Plus Jakarta Sans for prose and
 * JetBrains Mono for every figure. Nothing here invents a colour.
 */

export const FARM_PAGES = [
  { href: '/farm', label: 'Farm Hub', short: 'Hub' },
  { href: '/farm/flocks', label: 'Flock Batches', short: 'Flocks' },
  { href: '/farm/daily-logs', label: 'Daily Pen Logs', short: 'Pen Logs' },
  { href: '/farm/eggs', label: 'Egg Collections', short: 'Eggs' },
  { href: '/farm/feed-vet', label: 'Feed & Vet Store', short: 'Store' },
  { href: '/farm/health', label: 'Health & Biosecurity', short: 'Health' },
  { href: '/farm/sales', label: 'Farm Gate Sales', short: 'Sales' },
  { href: '/farm/expenses', label: 'Farm Expenses', short: 'Expenses' },
  { href: '/farm/daily-report', label: 'Daily Report', short: 'Daily Report' },
] as const;

/** The farm hero: canopy gradient band with the page title and a live badge. */
export function FarmHero({
  title, subtitle, badge, actions, children,
}: {
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-2xl bg-gradient-to-br from-[#111C09] via-[#1E3110] to-[#2C4418] text-white shadow-[0_12px_32px_-12px_rgba(15,23,42,0.25)] print:rounded-none print:border print:border-slate-400 print:bg-white print:text-black">
      <div className="grid gap-4 p-5 sm:p-6 xl:grid-cols-[1fr_auto] xl:items-end">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#00BC60] print:text-black">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 print:hidden" />
            Pluck Agro Allied Limited <span className="text-white/40 print:text-black">/</span> Poultry Farm Division
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-semibold tracking-[-0.02em] sm:text-2xl">{title}</h1>
            {badge}
          </div>
          {subtitle && <p className="mt-2 max-w-2xl text-[13px] leading-6 text-slate-300 print:text-black">{subtitle}</p>}
        </div>
        {actions && <div className="shrink-0 print:hidden">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** A horizontal strip of the eight farm pages, current page highlighted. */
export function FarmSubnav({ current }: { current: string }) {
  return (
    <nav aria-label="Farm sections" className="flex flex-wrap gap-1.5 print:hidden">
      {FARM_PAGES.map((page) => {
        const active = current === page.href;
        return (
          <Link
            key={page.href}
            href={page.href}
            aria-current={active ? 'page' : undefined}
            className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition-colors ${
              active ? 'bg-[#0C8838] text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-[#EFF3ED] hover:text-[#2C4418]'
            }`}
          >
            {page.short}
          </Link>
        );
      })}
    </nav>
  );
}

/** A compact KPI tile for the farm pages (brand-tinted, mono figure). */
export function FarmStat({ label, value, sub, tone = 'neutral' }: { label: string; value: string; sub?: string; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const toneClass = {
    neutral: 'text-[#14200D]',
    good: 'text-[#0C8838]',
    warn: 'text-[#C68A12]',
    bad: 'text-rose-700',
  }[tone];
  return (
    <div className="rounded-xl border border-[#DDE3DA] bg-white p-3.5">
      <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-[#5F6B57]">{label}</p>
      <p className={`num mt-1.5 break-words text-[19px] font-bold leading-6 tracking-[-0.01em] ${toneClass}`}>{value}</p>
      {sub && <p className="mt-1 text-[11px] leading-4 text-[#5F6B57]">{sub}</p>}
    </div>
  );
}

/** Approval status pill with farm-tinted tones. */
export function FarmStatus({ status }: { status: string }) {
  return <Pill status={status} />;
}

/** Empty-state card for a farm list. */
export function FarmEmpty({ message }: { message: string }) {
  return (
    <div className="rounded-xl border border-dashed border-[#C8D4C3] bg-[#F5F7F4] px-6 py-12 text-center text-[13px] text-[#5F6B57]">
      {message}
    </div>
  );
}

/** A farm-surface table wrapper: scrolls on a phone, unclips on print. */
export function FarmTable({ head, children, caption }: { head: ReactNode; children: ReactNode; caption?: string }) {
  return (
    <section className="overflow-hidden rounded-xl border border-[#DDE3DA] bg-white">
      {caption && <header className="border-b border-[#DDE3DA] px-4 py-2.5"><h3 className="text-[13px] font-bold text-[#14200D]">{caption}</h3></header>}
      <div className="overflow-x-auto print:overflow-visible">
        <table className="cfo-table">
          <thead>{head}</thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </section>
  );
}
