'use client';

import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { BsBell, BsBoxArrowLeft, BsList, BsPersonCircle, BsSearch } from 'react-icons/bs';

import { logoutAction } from '@/actions/auth-actions';
import { NAV_SECTIONS } from '@/lib/nav';
import QuickAccountingEntryMenu from '@/components/accounting/QuickAccountingEntryMenu';
import PortalModeToggle, { type PortalBadgesProp } from '@/components/layout/PortalModeToggle';

/** Resolve the section + item label for the current route (breadcrumb). */
function useBreadcrumb(): { section: string; page: string } {
  const pathname = usePathname() ?? '/';
  const matches = NAV_SECTIONS.flatMap((section) => section.items.map((item) => ({ section, item })))
    .filter(({ item }) => item.href === '/' ? pathname === '/' : pathname === item.href || pathname.startsWith(`${item.href}/`))
    .sort((a, b) => b.item.href.length - a.item.href.length);
  if (matches[0]) return { section: matches[0].section.title, page: matches[0].item.label };
  if (pathname === '/profile') return { section: 'Your account', page: 'My profile' };
  return { section: 'Pluck Agro ERP', page: 'Workspace' };
}

export default function Topbar({
  onOpenMobile, fx, pendingApprovals, periodStatus, roleKey, portalBadges,
}: {
  onOpenMobile?: () => void;
  /** Closing FX, read from the fx_rates ledger by the dashboard layout. */
  fx?: { rate: string; asOf: string } | null;
  pendingApprovals?: number;
  /** Real state of the reporting period, resolved server-side by the layout. */
  periodStatus?: { status: 'OPEN' | 'CLOSED' | 'UPCOMING'; label: string; windowLabel?: string };
  /** Role key — only DIRECTOR and CFO see the portal-mode toggle. */
  roleKey?: string;
  /** Accounting-mode badge total from the server layout. */
  portalBadges?: PortalBadgesProp;
}) {
  const { section, page } = useBreadcrumb();
  const isAccountingRoute = (usePathname() ?? '').startsWith('/accounting');
  const showPortalToggle = (roleKey === 'DIRECTOR' || roleKey === 'CFO') && Boolean(portalBadges);

  return (
    <header
      data-cfo-chrome="true"
      className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-slate-200/80 bg-white/85 px-4 backdrop-blur-md sm:gap-4 sm:px-6"
    >
      <button
        type="button"
        onClick={onOpenMobile}
        className="grid h-9 w-9 place-items-center rounded-lg border border-slate-200 text-slate-700 transition-colors duration-150 hover:bg-slate-50 lg:hidden"
        aria-label="Open navigation"
      >
        <BsList size={18} />
      </button>

      <div className="min-w-0 flex-1">
        <p className="truncate text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-400">
          {section}
        </p>
        <h1 className="truncate text-[14px] font-semibold tracking-[-0.01em] text-slate-900">{page}</h1>
      </div>

      {/* Global spotlight trigger */}
      <button
        type="button"
        onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))}
        className="hidden h-9 min-w-[210px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 text-[12px] font-medium text-slate-400 transition-colors duration-150 hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30 md:flex"
        aria-label="Search pages and actions (Command K)"
      >
        <BsSearch size={12} aria-hidden />
        <span className="flex-1 text-left">Search or jump to…</span>
        <kbd className="rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] font-semibold text-slate-500">⌘K</kbd>
      </button>

      <div className="flex items-center gap-2">
        {showPortalToggle && roleKey && portalBadges ? (
          <PortalModeToggle roleKey={roleKey} variant="topbar" badges={portalBadges} />
        ) : null}
        {fx && (
          <span
            className="hidden items-center gap-1.5 rounded-full border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-600 sm:inline-flex"
            title={`Closing FX ${fx.asOf}`}
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden />
            <span className="text-slate-400">USD/NGN</span>
            <span className="num text-slate-900">₦{fx.rate}</span>
          </span>
        )}
        {periodStatus && (
          <span
            className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold lg:inline-flex ${
              periodStatus.status === 'OPEN'
                ? 'border-slate-200 bg-white text-slate-600'
                : periodStatus.status === 'CLOSED'
                  ? 'border-slate-200 bg-slate-50 text-slate-500'
                  : 'border-amber-200 bg-amber-50 text-amber-800'
            }`}
            title={`Reporting period ${periodStatus.windowLabel ?? periodStatus.label}`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                periodStatus.status === 'OPEN' ? 'bg-[#00BC60]' : periodStatus.status === 'CLOSED' ? 'bg-slate-400' : 'bg-amber-500'
              }`}
              aria-hidden
            />
            {periodStatus.label}
          </span>
        )}
        {typeof pendingApprovals === 'number' && pendingApprovals > 0 && (
          <span
            className="hidden items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-800 sm:inline-flex"
            title={`${pendingApprovals} item(s) awaiting your approval`}
          >
            <BsBell size={11} aria-hidden />
            <span className="num">{pendingApprovals}</span>
            <span className="hidden lg:inline">pending</span>
          </span>
        )}
        {isAccountingRoute && <QuickAccountingEntryMenu />}
        {/* /my-hr — the signed-in employee's own record. Every role has an
            Employee row or an honest empty state; the link sits beside Sign out
            so it is reachable from any page without widening the rail. */}
        <Link
          href="/my-hr"
          className="cfo-actions hidden h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[12px] font-semibold text-slate-600 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900 sm:inline-flex"
          title="My HR record"
        >
          <BsPersonCircle size={14} aria-hidden /><span className="hidden lg:inline">My HR</span>
        </Link>
        <form action={logoutAction}>
          <button type="submit" className="cfo-actions inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[12px] font-semibold text-slate-600 transition-colors duration-150 hover:bg-slate-50 hover:text-slate-900" title="Sign out">
            <BsBoxArrowLeft size={14} aria-hidden /><span className="hidden sm:inline">Sign out</span>
          </button>
        </form>
      </div>
    </header>
  );
}
