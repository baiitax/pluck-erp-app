'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { BsPlusLg } from 'react-icons/bs';

/**
 * `+ Quick Accounting Entry` — the top-right create menu on every `/accounting/*`
 * page (and available to the accounting roles in the topbar). Renders only for
 * the accounting roles; each href is a page that opens its entry drawer.
 */
const ITEMS: Array<{ href: string; label: string; hint: string }> = [
  { href: '/accounting/journals?new=1', label: 'Journal entry', hint: 'Manual / adjusting journal' },
  { href: '/accounting/bank-feeds?new=1', label: 'Import bank statement', hint: 'CSV statement into the feed' },
  { href: '/accounting/payables?new=1', label: 'Vendor bill', hint: 'Dr expense, Cr AP' },
  { href: '/accounting/receivables?new=1', label: 'Customer invoice', hint: 'Dr AR, Cr revenue' },
  { href: '/accounting/chart-of-accounts?new=1', label: 'New GL account', hint: 'Add to the chart' },
  { href: '/accounting/budgets?new=1', label: 'New budget', hint: 'Divisional budget lines' },
];

export default function QuickAccountingEntryMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);

  return (
    <div ref={ref} className="relative print:hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#111C09] px-3 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1E3110] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
      >
        <BsPlusLg size={11} aria-hidden /> Quick Accounting Entry
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-50 mt-1.5 w-64 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl">
          {ITEMS.map((it) => (
            <Link
              key={it.href}
              href={it.href}
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex flex-col gap-0.5 px-3.5 py-2 transition-colors hover:bg-[#F5F7F4]"
            >
              <span className="text-[12.5px] font-semibold text-[#111C09]">{it.label}</span>
              <span className="text-[11px] text-slate-400">{it.hint}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
