import type { ReactNode } from 'react';

import { toDecimal } from '@/lib/money';

/**
 * The P&L headline — the hero of the Control Center.
 *
 * Rationale (review item D4): the largest, darkest element on the page used to
 * be Asset-Backed Enterprise Value, a derived identity (Assets − Payables) with
 * a tautological tie-out. The numbers a Director is accountable for — Revenue,
 * Gross Profit, Net Profit — were small KPI cards above it.
 *
 * This band is the single dark surface on the page: Revenue → COGS → Gross
 * Profit → Net Profit, with the margin and the prior-period move on each.
 * EV is demoted to a secondary card below the fold.
 */

export interface PnlHeroStep {
  label: string;
  /** Raw decimal string. Never pass a formatted amount — this is parsed. */
  value: string;
  /** Compact display, e.g. `₦830.0 M`. */
  display: string;
  /** Exact display, e.g. `₦830,006,053.41`. */
  exact: string;
  /** Margin vs revenue, e.g. `61.0%` (optional). */
  marginPct?: string;
  /** Prior-period absolute move, already formatted, or null. */
  deltaDisplay?: string | null;
  deltaPct?: string | null;
  /** Direction of the move: 1 up, -1 down, 0 flat/null unavailable. */
  deltaDirection?: 1 | -1 | 0 | null;
  /** Small caption under the value. */
  caption?: string;
  /** Highlight the two profit lines. */
  emphasise?: boolean;
  /** A sign prefix the value already carries (opening, deductions). */
  kind?: 'base' | 'deduct' | 'result';
  /** For a cost line, an INCREASE is bad: flip the good/bad colour. */
  invertColour?: boolean;
}

function ngn(value: string): string {
  const v = toDecimal(value);
  const neg = v.lt(0);
  const abs = v.abs();
  const [intPart = '0', frac = '00'] = abs.toFixed(2).split('.');
  return `${neg ? '−' : ''}₦${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`;
}

function Arrow({ dir }: { dir: 1 | -1 | 0 }) {
  if (dir === 0) return <span aria-hidden>·</span>;
  return <span aria-hidden>{dir > 0 ? '▲' : '▼'}</span>;
}

export default function PnlHeroBand({
  periodLabel,
  revenue,
  cogs,
  grossProfit,
  netProfit,
  costRatioNote,
  priorLabel,
  priorAvailable,
  banner,
}: {
  periodLabel: string;
  revenue: PnlHeroStep;
  cogs: PnlHeroStep;
  grossProfit: PnlHeroStep;
  netProfit: PnlHeroStep;
  costRatioNote?: string;
  priorLabel: string;
  priorAvailable: boolean;
  banner?: ReactNode;
}) {
  const steps: PnlHeroStep[] = [revenue, cogs, grossProfit, netProfit];

  return (
    <section
      aria-label="Profit and loss headline"
      className="overflow-hidden rounded-[18px] text-white shadow-cfo-card print:rounded-none print:border print:border-gray-900 print:shadow-none"
      style={{ background: 'linear-gradient(135deg, #14210f 0%, #1d3218 45%, #314a27 100%)' }}
    >
      <header className="flex flex-wrap items-end justify-between gap-3 border-b border-white/10 px-6 pb-4 pt-5 print:px-3 print:pb-2 print:pt-2.5">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-white/55">
            Profit &amp; Loss — period result
          </p>
          <h2 className="mt-1 text-[17px] font-bold tracking-[-0.01em] text-white print:text-[14px]">
            {periodLabel}
          </h2>
        </div>
        <p className="max-w-md text-[10.5px] leading-snug text-white/50 print:hidden">
          Revenue is approved purchase-order value; COGS is dispatched KG at clean unit cost (IAS 2).
          Net profit is after the posted stock write-off and director draws.
        </p>
      </header>

      <ol className="grid grid-cols-1 divide-y divide-white/10 sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4 print:grid-cols-4 print:divide-x">
        {steps.map((s, i) => {
          const tone =
            s.kind === 'deduct'
              ? 'text-white/55'
              : s.emphasise && toDecimal(s.value).lt(0)
                ? 'text-[#fca5a5]'
                : 'text-white';
          const dir = s.deltaDirection ?? null;
          // A cost line moving up is not good news: the arrow keeps its
          // direction, the colour flips.
          const good = dir === null ? null : s.invertColour ? dir < 0 : dir > 0;
          return (
            <li
              key={s.label}
              className={`relative px-5 py-4 print:px-3 print:py-2 ${
                s.emphasise ? 'bg-white/[0.06]' : ''
              }`}
            >
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-white/55">
                  {s.label}
                </p>
                {s.marginPct && (
                  <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-bold tabular text-white/80">
                    {s.marginPct}
                  </span>
                )}
              </div>

              <p
                className={`mt-1.5 text-[21px] font-bold tabular leading-none tracking-[-0.02em] sm:text-[23px] print:text-[16px] ${
                  s.kind === 'deduct' ? 'text-white/80' : ''
                } ${tone}`}
                title={s.exact}
              >
                {s.display}
              </p>
              <p className="mt-1 text-[10.5px] tabular text-white/45 print:text-black/60">{ngn(s.value)}</p>

              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10.5px]">
                {s.deltaDisplay !== null && s.deltaDisplay !== undefined && dir !== null ? (
                  <span
                    className={`inline-flex items-center gap-1 font-semibold tabular ${
                      good === null ? 'text-white/50' : good ? 'text-[#86efac]' : 'text-[#fca5a5]'
                    }`}
                  >
                    <Arrow dir={dir} />
                    {s.deltaDisplay}
                    {s.deltaPct ? ` (${s.deltaPct})` : ''}
                  </span>
                ) : (
                  <span className="text-white/40">Not comparable</span>
                )}
                <span className="text-white/35">vs {priorLabel}</span>
              </div>

              {s.caption && (
                <p className="mt-1.5 text-[10px] leading-snug text-white/40">{s.caption}</p>
              )}
              {/* a hairline at the left edge of each column, on the two profit lines */}
              {i > 0 && (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-y-3 left-0 hidden w-px bg-white/10 sm:block"
                />
              )}
            </li>
          );
        })}
      </ol>

      {(costRatioNote || banner) && (
        <footer className="border-t border-white/10 px-6 py-2.5 text-[10.5px] leading-relaxed text-white/45 print:px-3 print:py-1">
          {costRatioNote && <p>{costRatioNote}</p>}
          {banner}
        </footer>
      )}
    </section>
  );
}
