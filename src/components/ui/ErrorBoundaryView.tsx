'use client';

import { useEffect } from 'react';
import { BsExclamationOctagon, BsArrowClockwise } from 'react-icons/bs';

import { classifyClientError } from '@/lib/client-error-kind';

/** Only auto-reload once per stale page, and never in a loop. */
const AUTO_RELOAD_KEY = 'pluck:stale-reload';
const AUTO_RELOAD_WINDOW_MS = 10_000;

/**
 * The body of the route-group error boundaries.
 *
 * Extracted so every route group (dashboard, auth) renders the same thing for
 * the same error, and so the one decision that matters — is this a stale page
 * or a failed read? — is made in exactly one place.
 *
 * A stale page reloads itself ONCE (the reload is what fixes it; making the
 * operator click is just friction), guarded by sessionStorage so a page that is
 * genuinely broken can never reload-loop.
 */
export default function ErrorBoundaryView({
  error,
  reset,
  scope = 'page',
}: {
  error: Error & { digest?: string };
  reset?: () => void;
  /** What was being loaded — shown only on the data-fault branch. */
  scope?: string;
}) {
  const verdict = classifyClientError(error);
  const stale = verdict.kind !== 'OTHER';

  useEffect(() => {
    if (!stale || typeof window === 'undefined') return;
    try {
      const last = Number(window.sessionStorage.getItem(AUTO_RELOAD_KEY) ?? '0');
      if (Date.now() - last < AUTO_RELOAD_WINDOW_MS) return;
      window.sessionStorage.setItem(AUTO_RELOAD_KEY, String(Date.now()));
    } catch {
      // No sessionStorage (private mode, or blocked): fall back to the button.
      return;
    }
    window.location.reload();
  }, [stale]);

  if (stale) {
    return (
      <div role="alert" className="cfo-card border-cfo-orange/40 bg-cfo-orange-soft p-6 print-avoid-break">
        <div className="flex items-start gap-3">
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-cfo-orange text-white">
            <BsExclamationOctagon size={17} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-bold uppercase tracking-[0.1em] text-cfo-ink">
              PAGE OUT OF DATE — RELOAD TO CONTINUE
            </h2>
            <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-cfo-ink">{verdict.summary}</p>
            <p className="mt-1 max-w-2xl text-[12.5px] leading-relaxed text-cfo-muted">{verdict.remedy}</p>

            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#0C8838] px-3 py-1.5 text-[12px] font-bold text-white hover:bg-[#0A6B2C]"
            >
              <BsArrowClockwise size={12} aria-hidden /> Reload this page
            </button>

            <details className="mt-3">
              <summary className="cursor-pointer text-[11px] font-semibold text-cfo-muted">Technical detail</summary>
              <p className="mt-1 break-all font-mono text-[10px] leading-relaxed text-cfo-muted">
                {verdict.kind} · {error.message}
              </p>
            </details>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div role="alert" className="cfo-card border-cfo-red/35 bg-cfo-red-soft p-6 print-avoid-break">
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-cfo-red text-white">
          <BsExclamationOctagon size={17} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-bold uppercase tracking-[0.1em] text-cfo-red">
            DATA UNAVAILABLE — SOURCE QUERY FAILED
          </h2>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-cfo-ink">{verdict.summary}</p>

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
            onClick={reset ?? (() => window.location.reload())}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-cfo-red px-3 py-1.5 text-[12px] font-bold text-white hover:bg-cfo-red/90"
          >
            <BsArrowClockwise size={12} aria-hidden /> Retry this view
          </button>

          <p className="mt-2 text-[10.5px] text-cfo-muted">Source: {scope} · the server log holds the detail behind the digest.</p>
        </div>
      </div>
    </div>
  );
}
