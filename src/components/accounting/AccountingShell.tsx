'use client';

import { useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { BsX } from 'react-icons/bs';

/**
 * ============================================================================
 *  ACCOUNTING SHELL — client-side drawer host and shared layout pieces
 *  ---------------------------------------------------------------------------
 *  Every accounting page renders its drawers through this provider. The drawer
 *  itself is a right-hand slide-over (960px max) that closes on Escape, on a
 *  backdrop click, or when the action inside it reports success.
 *
 *  Keeping it one component means the payables, receivables, journals and bank
 *  feed pages all share exactly the same a11y contract and keyboard handling.
 * ============================================================================
 */

export interface DrawerState {
  title: string;
  subtitle?: string;
  content: React.ReactNode;
}

export function AccountingDrawer({
  open,
  title,
  subtitle,
  onClose,
  children,
  width = 'wide',
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  width?: 'narrow' | 'wide' | 'xwide';
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const maxW = width === 'narrow' ? 'max-w-md' : width === 'xwide' ? 'max-w-[1100px]' : 'max-w-3xl';
  return (
    <div
      className={`${open ? 'fixed inset-0 z-50' : 'hidden'} print:hidden`}
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
    >
      <div className="absolute inset-0 bg-[#111C09]/40 backdrop-blur-[1px]" onClick={onClose} aria-hidden />
      <div ref={panelRef} className={`absolute right-0 top-0 flex h-full w-full ${maxW} flex-col bg-white shadow-2xl`}>
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-[16px] font-bold tracking-[-0.01em] text-[#111C09]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-[12px] text-slate-500">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
          >
            <BsX size={18} aria-hidden />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

/** A small helper hook: `openDrawer` toggles the state a page needs. */
export function useAccountingDrawer() {
  const router = useRouter();
  const refresh = useCallback(() => router.refresh(), [router]);
  return { refresh };
}

/**
 * Filter bar shared across every accounting report/ledger page: start date,
 * end date, division, comparison mode. Renders as a GET form so the filter
 * survives a refresh and is bookmarkable.
 */
export function AccountingFilterBar({
  action,
  startDate,
  endDate,
  division,
  comparisonMode,
  showZero,
  statusOptions,
  statusValue,
  extra,
}: {
  action: string;
  startDate: string;
  endDate: string;
  division?: string;
  comparisonMode?: string;
  showZero?: boolean;
  statusOptions?: Array<{ value: string; label: string }>;
  statusValue?: string;
  extra?: React.ReactNode;
}) {
  return (
    <form action={action} method="GET" className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
      <label className="flex flex-col gap-1">
        <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">From</span>
        <input type="date" name="startDate" defaultValue={startDate} className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-[12.5px] text-slate-800 focus:border-[#0C8838] focus:outline-none focus:ring-2 focus:ring-[#0C8838]/20" />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">To</span>
        <input type="date" name="endDate" defaultValue={endDate} className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-[12.5px] text-slate-800 focus:border-[#0C8838] focus:outline-none focus:ring-2 focus:ring-[#0C8838]/20" />
      </label>
      {division !== undefined && (
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Division</span>
          <select name="division" defaultValue={division} className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-[12.5px] text-slate-800 focus:border-[#0C8838] focus:outline-none focus:ring-2 focus:ring-[#0C8838]/20">
            <option value="ALL_CONSOLIDATED">All (consolidated)</option>
            <option value="AGRO_EXPORT">Agro Export</option>
            <option value="POULTRY_FARM">Poultry Farm</option>
            <option value="CORPORATE_HQ">Corporate HQ</option>
          </select>
        </label>
      )}
      {comparisonMode !== undefined && (
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Compare</span>
          <select name="comparisonMode" defaultValue={comparisonMode} className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-[12.5px] text-slate-800 focus:border-[#0C8838] focus:outline-none focus:ring-2 focus:ring-[#0C8838]/20">
            <option value="NONE">None</option>
            <option value="PRIOR_PERIOD">Prior period</option>
            <option value="PRIOR_YEAR">Prior year</option>
            <option value="BUDGET">Budget</option>
          </select>
        </label>
      )}
      {statusOptions && (
        <label className="flex flex-col gap-1">
          <span className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Status</span>
          <select name="status" defaultValue={statusValue ?? ''} className="h-9 rounded-lg border border-slate-200 bg-white px-2.5 text-[12.5px] text-slate-800 focus:border-[#0C8838] focus:outline-none focus:ring-2 focus:ring-[#0C8838]/20">
            <option value="">All</option>
            {statusOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
      )}
      {showZero !== undefined && (
        <label className="flex h-9 items-center gap-2 text-[12px] font-medium text-slate-600">
          <input type="checkbox" name="showZero" value="1" defaultChecked={showZero} className="h-4 w-4 rounded border-slate-300 text-[#0C8838] focus:ring-[#0C8838]/30" />
          Show zero-balance accounts
        </label>
      )}
      {extra}
      <button type="submit" className="h-9 rounded-lg bg-[#111C09] px-4 text-[12.5px] font-semibold text-white transition-colors hover:bg-[#1E3110] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30">
        Apply
      </button>
    </form>
  );
}
