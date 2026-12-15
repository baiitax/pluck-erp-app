import { BsExclamationOctagon } from 'react-icons/bs';

/**
 * Dedicated financial fail-safe boundary.
 *
 * A failed query never renders `₦0.00` or `0 kg` — displaying a zero
 * balance for a statement that could not be read would be actively
 * misleading to a board. The boundary names the failed source and offers a
 * retry trigger. (`error.tsx` covers thrown render errors; this component
 * covers `DataResult.ok === false` from `runQuery`.)
 */
export default function FinancialFailSafe({
  source,
  detail,
  onRetryHref,
}: {
  source: string;
  detail?: string;
  onRetryHref?: string;
}) {
  return (
    <div
      role="alert"
      className="cfo-card flex items-start gap-3 border-cfo-red/35 bg-cfo-red-soft px-4 py-3.5 print-avoid-break"
    >
      <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-cfo-red text-white">
        <BsExclamationOctagon size={15} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-bold uppercase tracking-[0.12em] text-cfo-red">
          DATA UNAVAILABLE — SOURCE QUERY FAILED
        </p>
        <p className="mt-1 text-[12.5px] leading-relaxed text-cfo-ink">
          {source} could not be loaded from the ledger, so <b>no figures are shown</b> rather than displaying a
          misleading zero balance. The exception has been logged on the server.
        </p>
        {detail && (
          <p className="mt-1.5 break-all font-mono text-[10px] leading-relaxed text-cfo-muted">{detail}</p>
        )}
        {onRetryHref && (
          <a
            href={onRetryHref}
            className="mt-2.5 inline-flex h-8 items-center rounded-lg bg-cfo-red px-3 text-[11.5px] font-bold text-white"
          >
            Retry
          </a>
        )}
      </div>
    </div>
  );
}
