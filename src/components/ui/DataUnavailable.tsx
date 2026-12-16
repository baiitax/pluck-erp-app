import { BsExclamationTriangle } from 'react-icons/bs';

import RetryButton from '@/components/ui/RetryButton';

/**
 * Financial fail-safe banner — shown instead of a misleading ₦0.
 *
 * Always carries a manual Retry: the read layer retries transient Neon
 * connection failures itself, so if this banner is visible the automatic
 * attempts are exhausted and the operator should be able to trigger the next
 * one without reloading the browser.
 */
export default function DataUnavailable({ message, detail }: { message: string; detail?: string }) {
  return (
    <div
      role="alert"
      className="cfo-card flex items-start gap-3 border-cfo-red/30 bg-cfo-red-soft px-4 py-3"
    >
      <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-cfo-red text-white">
        <BsExclamationTriangle size={14} aria-hidden />
      </span>
      <div className="min-w-0">
        <p className="text-[12px] font-bold uppercase tracking-wide text-cfo-red">
          DATA UNAVAILABLE
        </p>
        <p className="mt-0.5 text-[12px] leading-relaxed text-cfo-ink">{message}</p>
        {detail && <p className="mt-1 font-mono text-[10px] text-cfo-muted">{detail}</p>}
        <RetryButton />
      </div>
    </div>
  );
}
