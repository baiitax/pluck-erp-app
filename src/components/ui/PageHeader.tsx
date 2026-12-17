import Link from 'next/link';
import type { ReactNode } from 'react';

/**
 * Unified institutional masthead.
 *
 *   Operations / Factory Milling / Daily Cleaning Logs      <- breadcrumb trail
 *   Daily Cleaning Logs   [Fiscal Period: OPEN]             <- title + live badge
 *   Subtitle …                                              [actions]
 *
 * The print-only letterhead block is preserved exactly, so A4 statements keep
 * their company header while the interactive chrome disappears.
 */
export default function PageHeader({
  eyebrow, title, description, actions, printTitle, breadcrumb, badge, primaryAction, secondaryAction,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  printTitle?: string;
  /** Trail from the top-level module down to this page. */
  breadcrumb?: string[];
  /** Live contextual badge, e.g. `Fiscal Period: OPEN` or `Audit Freeze Active`. */
  badge?: ReactNode;
  /** High-contrast primary CTA (rendered after `actions`). */
  primaryAction?: ReactNode;
  /** Secondary action (rendered before the primary CTA). */
  secondaryAction?: ReactNode;
}) {
  return (
    <>
      <div className="cfo-print-only mb-4 border-b border-slate-300 pb-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Pluck Agro Allied Limited</p>
        <h2 className="text-lg font-bold text-black">{printTitle ?? title}</h2>
      </div>

      <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 border-b border-slate-200/80 pb-5">
        <div className="min-w-0">
          {breadcrumb && breadcrumb.length > 0 ? (
            <nav aria-label="Breadcrumb" className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-slate-400">
              {breadcrumb.map((crumb, index) => (
                <span key={`${crumb}-${index}`} className="inline-flex items-center gap-1.5">
                  {index > 0 && <span aria-hidden className="text-slate-300">/</span>}
                  <span className={index === breadcrumb.length - 1 ? 'text-slate-600' : ''}>{crumb}</span>
                </span>
              ))}
            </nav>
          ) : (
            eyebrow && <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#0A6B2C]">{eyebrow}</p>
          )}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="text-xl font-semibold leading-tight tracking-[-0.02em] text-slate-900 sm:text-2xl">{title}</h2>
            {badge}
          </div>

          {description && <p className="mt-2 max-w-3xl text-[13px] leading-relaxed text-slate-500">{description}</p>}
        </div>

        <div className="cfo-actions flex flex-wrap items-center gap-2">
          {actions}
          {secondaryAction}
          {primaryAction}
        </div>
      </div>
    </>
  );
}

/** Standard high-contrast primary CTA used in the masthead action cluster. */
export function PrimaryAction({
  href, children, type = 'link', form,
}: {
  href?: string; children: ReactNode; type?: 'link' | 'submit'; form?: string;
}) {
  const cls =
    'inline-flex h-9 items-center gap-2 rounded-lg bg-[#111C09] px-3.5 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 ease-out hover:bg-[#1E3110] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30 focus-visible:ring-offset-1 disabled:opacity-60';
  if (type === 'submit') return <button type="submit" form={form} className={cls}>{children}</button>;
  return href ? <Link href={href} className={cls}>{children}</Link> : <span className={cls}>{children}</span>;
}

/** Secondary action: hairline button that never competes with the CTA. */
export function SecondaryAction({ href, children }: { href?: string; children: ReactNode }) {
  const cls =
    'inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 ease-out hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30';
  return href ? <Link href={href} className={cls}>{children}</Link> : <span className={cls}>{children}</span>;
}
