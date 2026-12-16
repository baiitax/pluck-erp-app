import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * Architectural SVG empty state. A zero-row ledger should explain what belongs
 * here and offer the one action that fixes it, not leave a blank white void.
 */
export default function EmptyState({
  title, description, actionLabel, actionHref, onAction, icon,
}: {
  title: string;
  description?: string;
  actionLabel?: string;
  actionHref?: string;
  onAction?: () => void;
  icon?: ReactNode;
}) {
  return (
    <div className="surface flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-4 text-slate-300" aria-hidden>
        {icon ?? (
          <svg width="76" height="60" viewBox="0 0 76 60" fill="none" xmlns="http://www.w3.org/2000/svg">
            <rect x="1" y="10" width="74" height="48" rx="6" stroke="currentColor" strokeWidth="1.5" />
            <path d="M1 24h74" stroke="currentColor" strokeWidth="1.5" />
            <rect x="10" y="32" width="24" height="4" rx="2" fill="currentColor" opacity="0.5" />
            <rect x="10" y="42" width="40" height="4" rx="2" fill="currentColor" opacity="0.3" />
            <rect x="42" y="32" width="18" height="4" rx="2" fill="currentColor" opacity="0.3" />
            <path d="M38 4l6-4 6 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            <circle cx="62" cy="34" r="9" fill="white" stroke="currentColor" strokeWidth="1.5" />
            <path d="M62 30v8M58 34h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        )}
      </div>
      <h3 className="text-[14px] font-semibold tracking-[-0.01em] text-slate-800">{title}</h3>
      {description && <p className="mt-1.5 max-w-sm text-[12.5px] leading-5 text-slate-500">{description}</p>}
      {actionLabel && (
        actionHref ? (
          <Link href={actionHref} className="mt-4 inline-flex h-9 items-center rounded-lg bg-[#0B1220] px-4 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#16233B]">
            {actionLabel}
          </Link>
        ) : (
          <button type="button" onClick={onAction} className="mt-4 inline-flex h-9 items-center rounded-lg bg-[#0B1220] px-4 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#16233B]">
            {actionLabel}
          </button>
        )
      )}
    </div>
  );
}
