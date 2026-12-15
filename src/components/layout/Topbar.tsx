'use client';

import { usePathname } from 'next/navigation';
import { BsBoxArrowLeft, BsList, BsPrinter } from 'react-icons/bs';

import { logoutAction } from '@/actions/auth-actions';
import { NAV_SECTIONS } from '@/lib/nav';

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

export default function Topbar({ onOpenMobile }: { onOpenMobile?: () => void }) {
  const { section, page } = useBreadcrumb();

  return (
    <header
      data-cfo-chrome="true"
      className="sticky top-0 z-30 flex h-16 items-center gap-4 border-b border-cfo-line bg-white/85 px-4 backdrop-blur-md sm:px-6"
    >
      <button
        type="button"
        onClick={onOpenMobile}
        className="grid h-9 w-9 place-items-center rounded-lg border border-cfo-line text-cfo-ink hover:bg-cfo-surface-2 lg:hidden"
        aria-label="Open navigation"
      >
        <BsList size={18} />
      </button>

      <div className="min-w-0 flex-1">
        <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">
          {section}
        </p>
        <h1 className="truncate text-[15px] font-bold tracking-tight text-cfo-ink">{page}</h1>
      </div>

      <div className="flex items-center gap-2">
        <span className="hidden items-center gap-1.5 rounded-full border border-cfo-line bg-cfo-surface-2 px-3 py-1 text-[11px] font-semibold text-cfo-muted sm:inline-flex">
          <span className="h-1.5 w-1.5 rounded-full bg-cfo-green" aria-hidden />
          NGN · USD dual ledger
        </span>
        <form action={logoutAction}>
          <button type="submit" className="cfo-actions inline-flex items-center gap-1.5 rounded-lg border border-cfo-line px-3 py-1.5 text-[12px] font-semibold text-cfo-muted hover:bg-cfo-surface-2 hover:text-cfo-ink" title="Sign out">
            <BsBoxArrowLeft size={14} aria-hidden /><span className="hidden sm:inline">Sign out</span>
          </button>
        </form>
        <button
          type="button"
          onClick={() => window.print()}
          className="cfo-actions inline-flex items-center gap-2 rounded-lg border border-cfo-line px-3 py-1.5 text-[12px] font-semibold text-cfo-ink hover:bg-cfo-surface-2"
          title="Print / export the current statement to A4 PDF"
        >
          <BsPrinter size={14} aria-hidden />
          <span className="hidden sm:inline">Print A4</span>
        </button>
      </div>
    </header>
  );
}
