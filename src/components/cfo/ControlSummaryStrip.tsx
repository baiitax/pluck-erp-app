import Link from 'next/link';
import {
  BsArrowRight,
  BsExclamationOctagon,
  BsExclamationTriangle,
  BsInfoCircle,
} from 'react-icons/bs';

import type { ControlCenterException, PriorPeriodComparison } from '@/lib/queries/control-center';

/**
 * The "read this first" strip under the header.
 *
 * The control center is twelve sections of scroll and its four status cards are
 * neutral-to-green even when the ledger is broken: a Director who gives the page
 * thirty seconds used to leave with "Balanced, profit, EV" whatever the state.
 * This strip states the verdict — how many exceptions, of what severity, the
 * worst three, and how each headline figure moved on the period before.
 */

export default function ControlSummaryStrip({
  summary,
  prior,
}: {
  summary: { severity: { danger: number; warning: number; info: number; total: number }; top: ControlCenterException[] };
  prior: PriorPeriodComparison;
}) {
  const s = summary.severity;
  const clean = s.total === 0;

  return (
    <section aria-label="Control summary" className="space-y-3 print-avoid-break">
      {/* Verdict bar */}
      <div
        className={`cfo-card flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 print-avoid-break ${
          s.danger > 0
            ? 'border-cfo-red/40 bg-cfo-red-soft'
            : s.warning > 0
              ? 'border-cfo-orange/40 bg-cfo-orange-soft'
              : 'border-cfo-green/35 bg-cfo-green-soft'
        }`}
      >
        <div className="flex items-center gap-2">
          {s.danger > 0 ? (
            <BsExclamationOctagon size={16} className="text-cfo-red" aria-hidden />
          ) : s.warning > 0 ? (
            <BsExclamationTriangle size={16} className="text-cfo-orange" aria-hidden />
          ) : (
            <BsInfoCircle size={16} className="text-cfo-green" aria-hidden />
          )}
          <p className="text-[12.5px] font-bold tracking-tight text-cfo-ink">
            {clean
              ? 'No open exceptions in this period'
              : s.danger > 0
                ? `${s.total} open exception${s.total === 1 ? '' : 's'} — ${s.danger} critical`
                : `${s.total} open exception${s.total === 1 ? '' : 's'} — no critical breaks`}
          </p>
        </div>
        {!clean && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {s.danger > 0 && (
              <span className="cfo-pill cfo-pill-red">{s.danger} critical</span>
            )}
            {s.warning > 0 && (
              <span className="cfo-pill cfo-pill-orange">{s.warning} warning{s.warning === 1 ? '' : 's'}</span>
            )}
            {s.info > 0 && <span className="cfo-pill cfo-pill-blue">{s.info} info</span>}
          </div>
        )}
        {!clean && (
          <Link
            href="#accounting-exceptions"
            className="cfo-actions ml-auto text-[11.5px] font-semibold text-cfo-blue hover:underline print:hidden"
          >
            Jump to exceptions →
          </Link>
        )}
      </div>

      {/* Worst three — the "read this first" list */}
      {summary.top.length > 0 && (
        <ol className="grid grid-cols-1 gap-2 lg:grid-cols-3" aria-label="Most severe exceptions">
          {summary.top.map((ex, i) => (
            <li
              key={`${ex.code}-${i}`}
              className={`cfo-card flex flex-col justify-between px-3 py-2.5 print-avoid-break ${
                ex.severity === 'DANGER'
                  ? 'border-cfo-red/35 bg-cfo-red-soft'
                  : ex.severity === 'WARNING'
                    ? 'border-cfo-orange/40 bg-cfo-orange-soft'
                    : 'border-cfo-blue/30 bg-cfo-blue-soft'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-bold tracking-wide text-cfo-ink">{ex.code}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white ${
                      ex.severity === 'DANGER' ? 'bg-cfo-red' : ex.severity === 'WARNING' ? 'bg-cfo-orange' : 'bg-cfo-blue'
                    }`}
                  >
                    {ex.severity === 'DANGER' ? 'Critical' : ex.severity === 'WARNING' ? 'Warning' : 'Info'}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-cfo-ink">{ex.message}</p>
              </div>
              <Link
                href={ex.href}
                className="mt-2 inline-flex items-center gap-1 text-[10.5px] font-semibold text-cfo-blue hover:underline"
              >
                Open the record <BsArrowRight size={10} aria-hidden />
              </Link>
            </li>
          ))}
        </ol>
      )}

      {prior.unavailable && prior.unavailableReason && (
        <p className="text-[10.5px] text-cfo-muted">
          {prior.label} could not be compared: {prior.unavailableReason}
        </p>
      )}
    </section>
  );
}
