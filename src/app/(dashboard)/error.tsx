'use client';

import { BsExclamationOctagon, BsArrowClockwise } from 'react-icons/bs';

/**
 * Financial fail-safe error boundary for the (dashboard) route group.
 *
 * When any Server Component or engine throws during render, the boundary
 * renders `DATA UNAVAILABLE` with the Next.js error digest — never a
 * `₦0.00` placeholder. The digest ties the screen to the server log entry.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div
      role="alert"
      className="cfo-card border-cfo-red/35 bg-cfo-red-soft p-6 print-avoid-break"
    >
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-cfo-red text-white">
          <BsExclamationOctagon size={17} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-bold uppercase tracking-[0.1em] text-cfo-red">
            DATA UNAVAILABLE — SOURCE QUERY FAILED
          </h2>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-cfo-ink">
            This financial view could not be loaded, so <b>no figures are shown</b>. Displaying a zero balance
            here would be misleading — a statement that cannot be read must never look like a statement that
            balances at zero.
          </p>

          <dl className="mt-3 grid grid-cols-1 gap-1.5 text-[11.5px] sm:grid-cols-2">
            <div>
              <dt className="font-bold uppercase tracking-wide text-cfo-muted">Error digest</dt>
              <dd className="mt-0.5 break-all font-mono text-[10.5px] text-cfo-ink">
                {error.digest ?? 'no digest (development mode)'}
              </dd>
            </div>
            <div>
              <dt className="font-bold uppercase tracking-wide text-cfo-muted">Message</dt>
              <dd className="mt-0.5 break-all font-mono text-[10.5px] text-cfo-red">{error.message}</dd>
            </div>
          </dl>

          <button
            type="button"
            onClick={reset}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-cfo-red px-3 py-1.5 text-[12px] font-bold text-white hover:bg-cfo-red/90"
          >
            <BsArrowClockwise size={12} aria-hidden /> Retry this view
          </button>
        </div>
      </div>
    </div>
  );
}
