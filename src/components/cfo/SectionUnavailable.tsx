import { BsExclamationTriangle } from 'react-icons/bs';

import type { SectionGap } from '@/lib/queries/control-center';

/**
 * A section whose engine could not be read.
 *
 * The old failure mode was total: one bank account with no statement before the
 * reporting date threw out of the valuation engine and the whole control center
 * became a fail-safe screen — MAIN_SEASON 2025 rendered nothing at all. Now the
 * section that failed says so, in its own place, and the sections that did load
 * still stand. What it never does is render a zero: "₦0.00" for a balance sheet
 * nobody could read is worse than an empty card.
 */
export default function SectionUnavailable({
  gap,
  what,
}: {
  gap: SectionGap;
  /** What the reader would have seen here, in their language. */
  what: string;
}) {
  return (
    <section
      role="alert"
      aria-label={`${gap.label} unavailable`}
      className="cfo-card border-cfo-orange/45 bg-cfo-orange-soft px-4 py-3.5 print-avoid-break"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-cfo-orange text-white">
          <BsExclamationTriangle size={14} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-cfo-orange">
            Section unavailable — {gap.label}
          </p>
          <p className="mt-1 text-[12px] leading-relaxed text-cfo-ink">
            {what} could not be read from <span className="font-mono text-[11px]">{gap.source}</span>, so no figure is
            shown here. Nothing is rendered as zero — the sections that did load are unaffected.
          </p>
          <p className="mt-1 break-words font-mono text-[10px] leading-relaxed text-cfo-muted">{gap.detail}</p>
        </div>
      </div>
    </section>
  );
}
