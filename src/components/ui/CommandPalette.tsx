'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { BsArrowReturnLeft, BsCalculator, BsCommand, BsPlusCircle, BsSearch } from 'react-icons/bs';

import { NAV_SECTIONS } from '@/lib/nav';

export interface PaletteAction {
  label: string;
  href: string;
  hint?: string;
  /** href that must be permitted for the action to show. */
  requires?: string;
}

/** Quick-create actions offered in the palette, gated by the same route allow-list. */
const QUICK_ACTIONS: PaletteAction[] = [
  { label: 'Log daily cleaning', href: '/inventory/daily-cleaning', hint: 'Milling', requires: '/inventory/daily-cleaning' },
  { label: 'Receive raw stock purchase', href: '/procurement/stock-purchases', hint: 'Procurement', requires: '/procurement/stock-purchases' },
  { label: 'Create purchase order', href: '/sales/purchase-orders', hint: 'Commercial', requires: '/sales/purchase-orders' },
  { label: 'Approve stock purchases', href: '/procurement/stock-purchases/approve', hint: 'Approval queue', requires: '/procurement/stock-purchases/approve' },
  { label: 'Batch factory expenses', href: '/finance/expenses', hint: 'Finance', requires: '/finance/expenses' },
  { label: 'Record customer payment', href: '/sales/customer-payments', hint: 'Commercial', requires: '/sales/customer-payments' },
  { label: 'Container cost calculator', href: '/tools/cost-calculator', hint: 'Decision tool', requires: '/tools/cost-calculator' },
  { label: 'Open imprest & petty cash', href: '/treasury/imprest', hint: 'Treasury', requires: '/treasury/imprest' },
  { label: 'Management report', href: '/reports/management', hint: 'Reports', requires: '/reports/management' },
  { label: 'Farm daily report', href: '/farm/daily-report', hint: 'Poultry farm', requires: '/farm/daily-report' },
  { label: 'Farm records console', href: '/dashboard/executive/farm-records', hint: 'Poultry farm', requires: '/dashboard/executive/farm-records' },
  // Portal-mode commands (CFO / DIRECTOR). `requires` ties each command to a
  // route that role can actually open, so the palette never offers a jump the
  // proxy would bounce.
  { label: 'Switch to Accounting & Recon mode', href: '/accounting', hint: 'Portal mode · Alt+A', requires: '/accounting' },
  { label: 'Switch to Executive Control mode', href: '/dashboard/executive', hint: 'Portal mode · Alt+A', requires: '/dashboard/executive' },
  { label: 'Reconcile bank accounts', href: '/accounting/reconciliation', hint: 'Accounting · Reconciliation', requires: '/accounting/reconciliation' },
  { label: 'Review bank feeds', href: '/accounting/bank-feeds', hint: 'Accounting · Bank Feeds', requires: '/accounting/bank-feeds' },
  { label: 'Open chart of accounts', href: '/accounting/chart-of-accounts', hint: 'Accounting · GL master', requires: '/accounting/chart-of-accounts' },
  { label: 'Open manual journals', href: '/accounting/journals', hint: 'Accounting · Journals', requires: '/accounting/journals' },
  // Treasury deep links into the reconciliation queue.
  { label: 'Reconcile / Feeds → bank accounts', href: '/treasury/banks', hint: 'Treasury · deep links', requires: '/treasury/banks' },
];

interface Entry {
  id: string;
  label: string;
  hint: string;
  href: string;
  kind: 'page' | 'action';
}

/**
 * Global ERP spotlight (⌘K / Ctrl+K).
 *
 * Searches only routes the signed-in role is permitted to open — the same
 * allow-list the sidebar uses — plus the quick-create actions it can reach.
 * Arrow keys move, Enter opens, Esc closes.
 */
export default function CommandPalette({ allowedHrefs }: { allowedHrefs: string[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const entries = useMemo<Entry[]>(() => {
    const allowed = new Set(allowedHrefs);
    const pages: Entry[] = NAV_SECTIONS
      .flatMap((section) => section.items.map((item) => ({ section: section.title, item })))
      .filter(({ item }) => allowed.has(item.href))
      .map(({ section, item }) => ({
        id: `page:${item.href}`,
        label: item.label,
        hint: section,
        href: item.href,
        kind: 'page' as const,
      }));
    const actions: Entry[] = QUICK_ACTIONS
      .filter((action) => !action.requires || allowed.has(action.requires))
      .map((action) => ({
        id: `action:${action.href}`,
        label: action.label,
        hint: action.hint ?? 'Quick action',
        href: action.href,
        kind: 'action' as const,
      }));
    return [...actions, ...pages];
  }, [allowedHrefs]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === '') return entries.slice(0, 9);
    return entries.filter((entry) => `${entry.label} ${entry.hint} ${entry.href}`.toLowerCase().includes(q)).slice(0, 12);
  }, [entries, query]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isCommandK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k';
      if (isCommandK) {
        event.preventDefault();
        setOpen((value) => !value);
        setQuery('');
        setActive(0);
      }
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  function go(entry: Entry | undefined) {
    if (!entry) return;
    // Persist the portal-mode cookie for the two portal commands so the
    // sidebar/chrome reflects the chosen mode on arrival.
    if (entry.id.endsWith(':action:/accounting') || entry.href.startsWith('/accounting')) {
      document.cookie = 'pluck_portal_mode=ACCOUNTING; Path=/; Max-Age=31536000; SameSite=Lax';
    } else if (entry.href === '/dashboard/executive' || entry.href === '/') {
      document.cookie = 'pluck_portal_mode=EXECUTIVE; Path=/; Max-Age=31536000; SameSite=Lax';
    }
    setOpen(false);
    router.push(entry.href);
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[150] print:hidden" role="presentation">
      <button type="button" tabIndex={-1} aria-label="Close search" onClick={() => setOpen(false)}
        className="absolute inset-0 h-full w-full cursor-default bg-slate-950/30 backdrop-blur-[2px]" />
      <div className="relative mx-auto mt-[12vh] w-[min(640px,calc(100%-1.5rem))] overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-center gap-2 border-b border-slate-100 px-3">
          <BsSearch size={13} className="text-slate-400" aria-hidden />
          <input
            ref={input}
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActive(0); }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') { event.preventDefault(); setActive((i) => Math.min(i + 1, results.length - 1)); }
              if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
              if (event.key === 'Enter') { event.preventDefault(); go(results[active]); }
            }}
            placeholder="Search pages and actions…"
            aria-label="Search pages and actions"
            className="h-12 w-full bg-transparent text-[14px] text-slate-900 outline-none placeholder:text-slate-400"
          />
          <kbd className="hidden rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 sm:block">Esc</kbd>
        </div>

        <ul role="listbox" aria-label="Search results" className="cfo-scrollbar max-h-[52vh] overflow-y-auto py-1.5">
          {results.length === 0 && (
            <li className="px-4 py-6 text-center text-[12.5px] text-slate-500">No page or action matches “{query}”.</li>
          )}
          {results.map((entry, index) => (
            <li key={entry.id} role="option" aria-selected={index === active}>
              <button
                type="button"
                onClick={() => go(entry)}
                onMouseEnter={() => setActive(index)}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left transition-colors duration-100 ${index === active ? 'bg-[#0C8838]/10' : 'hover:bg-slate-50'}`}
              >
                <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${entry.kind === 'action' ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-500'}`}>
                  {entry.kind === 'action' ? <BsPlusCircle size={13} aria-hidden /> : <BsSearch size={12} aria-hidden />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium text-slate-900">{entry.label}</span>
                  <span className="block truncate text-[10.5px] uppercase tracking-[0.05em] text-slate-400">{entry.hint}</span>
                </span>
                {index === active && <BsArrowReturnLeft size={12} className="shrink-0 text-slate-400" aria-hidden />}
              </button>
            </li>
          ))}
        </ul>

        <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/60 px-3 py-1.5 text-[10.5px] text-slate-500">
          <span className="inline-flex items-center gap-1.5"><BsCommand size={10} aria-hidden /> K to open anywhere</span>
          <span className="inline-flex items-center gap-3">
            <span>↑↓ move</span><span>↵ open</span>
            <span className="inline-flex items-center gap-1"><BsCalculator size={10} aria-hidden /> {entries.length} entries</span>
          </span>
        </div>
      </div>
    </div>
  );
}
