'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  BsArrowLeftRight, BsBank2, BsBook, BsCaretDownFill, BsCheck2Square, BsClipboardData, BsGraphUp, BsJournalBookmark,
  BsPersonWorkspace,
} from 'react-icons/bs';

/**
 * PortalModeToggle — the CFO / DIRECTOR Executive ⇄ Accounting mode switch.
 *
 * Rendered in the Topbar (a two-state segmented control) and at the top of the
 * Sidebar (a summary chip) — and deliberately ABSENT for ACCOUNTANT, HOD,
 * OPERATIONS_STAFF and FARM_MANAGER, who cannot cross between the surfaces.
 *
 *   Executive Control        → /dashboard/executive (DIRECTOR) or / (CFO)
 *   Accounting & Recon       → /accounting, with a caret popover listing the
 *                              accounting suite and live badges:
 *                                Bank Feeds    (For-Review,  pending badge)
 *                                Reconciliation (Open/Draft, pending badge)
 *                                Journals      (pending badge)
 *                                Chart of Accounts · Reports · Period Close
 *
 * The mode persists in the `pluck_portal_mode` cookie (1 year, SameSite=Lax).
 * Keyboard: Alt+A flips the mode. The same actions are also offered in the
 * Command Palette (⌘K).
 */
export interface PortalBadgesProp {
  forReviewFeedLines: number;
  draftReconciliations: number;
  pendingManualJournals: number;
  total: number;
  /** HR/payroll queues awaiting a decision — the HR mode badge total. */
  hrPending?: number;
}

type PortalModeKey = 'EXECUTIVE' | 'ACCOUNTING' | 'HR';

/** Where the three modes land, per role. */
function roleHrLanding(): string { return '/hr'; }

export const PORTAL_MODE_COOKIE = 'pluck_portal_mode';

const ACCOUNTING_LINKS: Array<{
  href: string;
  label: string;
  hint: string;
  badgeKey?: keyof PortalBadgesProp;
  badgePrefix?: string;
  icon: typeof BsBank2;
}> = [
  { href: '/accounting', label: 'Books Health', hint: 'Trial balance proof · GL health', icon: BsBook },
  { href: '/accounting/bank-feeds', label: 'Bank Feeds', hint: 'Statement lines to review', badgeKey: 'forReviewFeedLines', badgePrefix: 'For Review', icon: BsBank2 },
  { href: '/accounting/reconciliation', label: 'Reconciliation', hint: 'Tick-to-clear sessions', badgeKey: 'draftReconciliations', badgePrefix: 'Open / Draft', icon: BsCheck2Square },
  { href: '/accounting/chart-of-accounts', label: 'Chart of Accounts', hint: 'GL master', icon: BsClipboardData },
  { href: '/accounting/journals', label: 'Journals', hint: 'Manual & recurring entries', badgeKey: 'pendingManualJournals', badgePrefix: 'Pending', icon: BsJournalBookmark },
  { href: '/accounting/reports', label: 'Financial Statements', hint: 'P&L, balance sheet, cash flow', icon: BsGraphUp },
  { href: '/accounting/period-close', label: 'Period Close', hint: 'Soft-close & hard-lock', icon: BsArrowLeftRight },
];

function writeModeCookie(mode: PortalModeKey) {
  document.cookie = `${PORTAL_MODE_COOKIE}=${mode}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === 'https:' ? '; Secure' : ''}`;
}

export default function PortalModeToggle({
  roleKey,
  variant = 'topbar',
  badges,
}: {
  roleKey: string;
  variant?: 'topbar' | 'sidebar';
  badges: PortalBadgesProp;
}) {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const isAccountingRoute = pathname === '/accounting' || pathname.startsWith('/accounting/');
  const isHrRoute = pathname === '/hr' || pathname.startsWith('/hr/');
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const executiveHref = roleKey === 'DIRECTOR' ? '/dashboard/executive' : '/';

  const goExecutive = useCallback(() => {
    writeModeCookie('EXECUTIVE');
    setMenuOpen(false);
    router.push(executiveHref);
  }, [router, executiveHref]);

  const goAccounting = useCallback((href = '/accounting') => {
    writeModeCookie('ACCOUNTING');
    setMenuOpen(false);
    router.push(href);
  }, [router]);

  const goHr = useCallback(() => {
    writeModeCookie('HR');
    setMenuOpen(false);
    router.push(roleHrLanding());
  }, [router]);

  // Alt+A flips the mode. Skip when typing in a field.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key.toLowerCase() !== 'a') return;
      const target = event.target as HTMLElement | null;
      const editing = target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '');
      if (editing) return;
      event.preventDefault();
      if (isHrRoute) goExecutive();
      else if (isAccountingRoute) goHr();
      else goAccounting();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isAccountingRoute, isHrRoute, goExecutive, goAccounting, goHr]);

  // Close the popover on outside click.
  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (event: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(event.target as Node)) setMenuOpen(false); };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [menuOpen]);

  const mode = useMemo<PortalModeKey>(
    () => (isHrRoute ? 'HR' : isAccountingRoute ? 'ACCOUNTING' : 'EXECUTIVE'),
    [isAccountingRoute, isHrRoute],
  );

  if (variant === 'sidebar') {
    return (
      <div ref={rootRef} className="relative print:hidden">
        {mode === 'ACCOUNTING' ? (
          <div className="rounded-xl border border-white/10 bg-white/5 p-2.5">
            <button
              type="button"
              onClick={goExecutive}
              className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[11px] font-semibold text-slate-200 hover:bg-white/10"
            >
              <BsArrowLeftRight size={12} aria-hidden /> ← Back to Executive Control
            </button>
            <button
              type="button"
              onClick={goHr}
              className="mt-1 flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left text-[11px] font-semibold text-slate-200 hover:bg-white/10"
            >
              <span className="flex items-center gap-2"><BsPersonWorkspace size={12} aria-hidden /> HR &amp; Payroll</span>
              {(badges.hrPending ?? 0) > 0 ? <span className="num rounded-full bg-amber-400/15 px-1.5 text-[10px] font-semibold text-amber-300 ring-1 ring-inset ring-amber-400/25">{badges.hrPending}</span> : null}
            </button>
            <p className="mt-1.5 px-1.5 text-[10px] text-slate-400">Accounting &amp; Recon mode · Alt+A to flip</p>
          </div>
        ) : mode === 'HR' ? (
          <div className="rounded-xl border border-white/10 bg-white/5 p-2.5">
            <button
              type="button"
              onClick={goExecutive}
              className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[11px] font-semibold text-slate-200 hover:bg-white/10"
            >
              <BsArrowLeftRight size={12} aria-hidden /> ← Back to Executive Control
            </button>
            <button
              type="button"
              onClick={() => goAccounting()}
              className="mt-1 flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left text-[11px] font-semibold text-slate-200 hover:bg-white/10"
            >
              <span className="flex items-center gap-2"><BsCheck2Square size={12} aria-hidden /> Accounting &amp; Recon</span>
              {badges.total > 0 ? <span className="num rounded-full bg-amber-400/15 px-1.5 text-[10px] font-semibold text-amber-300 ring-1 ring-inset ring-amber-400/25">{badges.total}</span> : null}
            </button>
            <p className="mt-1.5 px-1.5 text-[10px] text-slate-400">HR &amp; Payroll mode · Alt+A to flip</p>
          </div>
        ) : (
          <div className="rounded-xl border border-white/10 bg-white/5 p-2.5">
            <button
              type="button"
              onClick={() => goAccounting()}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left text-[11px] font-semibold text-slate-200 hover:bg-white/10"
            >
              <span className="flex items-center gap-2"><BsCheck2Square size={12} aria-hidden /> Accounting &amp; Recon</span>
              {badges.total > 0 ? <span className="num rounded-full bg-amber-400/15 px-1.5 text-[10px] font-semibold text-amber-300 ring-1 ring-inset ring-amber-400/25">{badges.total}</span> : null}
            </button>
            <button
              type="button"
              onClick={goHr}
              className="mt-1 flex w-full items-center justify-between gap-2 rounded-lg px-1.5 py-1 text-left text-[11px] font-semibold text-slate-200 hover:bg-white/10"
            >
              <span className="flex items-center gap-2"><BsPersonWorkspace size={12} aria-hidden /> HR &amp; Payroll</span>
              {(badges.hrPending ?? 0) > 0 ? <span className="num rounded-full bg-amber-400/15 px-1.5 text-[10px] font-semibold text-amber-300 ring-1 ring-inset ring-amber-400/25">{badges.hrPending}</span> : null}
            </button>
            <p className="mt-1.5 px-1.5 text-[10px] text-slate-400">Executive Control mode · Alt+A to flip</p>
          </div>
        )}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="relative hidden print:hidden sm:block">
      <div className="flex items-center gap-0.5 rounded-xl border border-slate-200 bg-slate-50 p-0.5">
        <button
          type="button"
          onClick={goExecutive}
          aria-pressed={mode === 'EXECUTIVE'}
          className={`h-8 rounded-lg px-2.5 text-[11.5px] font-semibold transition-colors ${mode === 'EXECUTIVE' ? 'bg-[#111C09] text-white shadow-sm' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}
          title="Executive Control (Alt+A)"
        >
          Executive Control
        </button>
        <button
          type="button"
          onClick={() => setMenuOpen((v) => !v)}
          aria-pressed={mode === 'ACCOUNTING'}
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          className={`inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-semibold transition-colors ${mode === 'ACCOUNTING' ? 'bg-[#111C09] text-white shadow-sm' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}
          title="Accounting & Recon (Alt+A)"
        >
          <BsCheck2Square size={11} aria-hidden /> Accounting &amp; Recon
          {badges.total > 0 ? <span className="num rounded-full bg-amber-400/20 px-1.5 text-[10px] font-bold text-amber-700">{badges.total}</span> : null}
          <BsCaretDownFill size={8} aria-hidden />
        </button>
        <button
          type="button"
          onClick={goHr}
          aria-pressed={mode === 'HR'}
          className={`inline-flex h-8 items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-semibold transition-colors ${mode === 'HR' ? 'bg-[#111C09] text-white shadow-sm' : 'text-slate-600 hover:bg-white hover:text-slate-900'}`}
          title="HR & Payroll (Alt+A)"
        >
          <BsPersonWorkspace size={11} aria-hidden /> HR &amp; Payroll
          {(badges.hrPending ?? 0) > 0 ? <span className="num rounded-full bg-amber-400/20 px-1.5 text-[10px] font-bold text-amber-700">{badges.hrPending}</span> : null}
        </button>
      </div>

      {menuOpen ? (
        <div role="menu" aria-label="Accounting suite" className="absolute right-0 z-50 mt-1.5 w-[300px] overflow-hidden rounded-2xl border border-slate-200 bg-white p-1.5 shadow-xl">
          <p className="px-2.5 pb-1 pt-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-500">Accounting &amp; Recon</p>
          {ACCOUNTING_LINKS.map((link) => {
            const Icon = link.icon;
            const value = link.badgeKey ? badges[link.badgeKey] : 0;
            return (
              <Link
                key={link.href}
                href={link.href}
                role="menuitem"
                onClick={() => { writeModeCookie('ACCOUNTING'); setMenuOpen(false); }}
                className="flex items-start gap-2.5 rounded-xl px-2.5 py-2 hover:bg-[#F5F7F4]"
              >
                <Icon size={14} className="mt-0.5 shrink-0 text-[#0C8838]" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block text-[12px] font-semibold text-[#111C09]">{link.label}</span>
                  <span className="block text-[10.5px] text-slate-500">{link.hint}</span>
                </span>
                {link.badgeKey && typeof value === 'number' && value > 0 ? (
                  <span className="num mt-0.5 shrink-0 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 ring-1 ring-inset ring-amber-200">
                    {link.badgePrefix} {value}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
