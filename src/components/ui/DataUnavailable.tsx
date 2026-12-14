import { BsExclamationTriangle } from 'react-icons/bs';

/** Financial fail-safe banner — shown instead of a misleading ₦0. */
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
      </div>
    </div>
  );
}
