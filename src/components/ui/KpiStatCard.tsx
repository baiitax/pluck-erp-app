import type { ReactNode } from 'react';

export type KpiTone = 'positive' | 'negative' | 'warning' | 'info' | 'neutral';

const MEDALLION: Record<KpiTone, string> = {
  positive: 'bg-emerald-50 text-emerald-600 ring-emerald-600/15',
  negative: 'bg-rose-50 text-rose-600 ring-rose-600/15',
  warning: 'bg-amber-50 text-amber-600 ring-amber-600/15',
  info: 'bg-[#0C8838]/10 text-[#0C8838] ring-[#0C8838]/15',
  neutral: 'bg-slate-100 text-slate-500 ring-slate-400/20',
};

const LEGACY_TONE: Record<string, KpiTone> = {
  green: 'positive', blue: 'info', orange: 'warning', red: 'negative', slate: 'neutral',
};

/**
 * Executive / operational metric card.
 *
 * Tier 1 white surface, uppercase micro-label, 36px icon medallion, a mono
 * headline figure that carries the exact unrounded value in its `title` (hover
 * and long-press both read it), and a footer strip for the period delta and the
 * ledger the number came from — so every figure on the page is attributable.
 */
export default function KpiStatCard({
  label, value, sub, icon, tone = 'neutral', delta, deltaTone, source, exact, className = '',
}: {
  label: string;
  value: string;
  /** Micro-caption under the figure. */
  sub?: string;
  icon?: ReactNode;
  tone?: KpiTone | 'green' | 'blue' | 'orange' | 'red' | 'slate';
  /** Period delta pill, e.g. "+12.4%". */
  delta?: string;
  deltaTone?: 'positive' | 'negative' | 'neutral';
  /** Where the figure came from, e.g. "IAS 2 stock ledger · 15/12/2026". */
  source?: string;
  /** Exact unrounded figure shown on hover / tap via the title attribute. */
  exact?: string;
  className?: string;
}) {
  const resolved = (LEGACY_TONE[tone] ?? tone) as KpiTone;
  const deltaCls = deltaTone === 'positive'
    ? 'jewel jewel-pos'
    : deltaTone === 'negative'
      ? 'jewel jewel-danger'
      : 'jewel jewel-neutral';

  return (
    <article className={`surface flex flex-col p-5 ${className}`}>
      <div className="flex items-start justify-between gap-3">
        <p className="text-[11px] font-semibold uppercase leading-4 tracking-[0.06em] text-slate-500">{label}</p>
        {icon && (
          <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-xl ring-1 ring-inset ${MEDALLION[resolved]}`} aria-hidden>
            {icon}
          </span>
        )}
      </div>

      <p
        className="num mt-2 break-words text-[22px] font-semibold leading-7 tracking-[-0.02em] text-slate-900"
        title={exact ?? value}
      >
        {value}
      </p>

      {sub && <p className="mt-1 text-[11px] leading-4 text-slate-500">{sub}</p>}

      {(delta || source) && (
        <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          {delta && <span className={deltaCls}>{delta}</span>}
          {source && <span className="truncate text-[10px] font-medium uppercase tracking-[0.04em] text-slate-400">{source}</span>}
        </div>
      )}
    </article>
  );
}
