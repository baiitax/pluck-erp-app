'use client';

import { BsDownload, BsFileEarmarkPdfFill, BsThreeDotsVertical } from 'react-icons/bs';
import { useEffect, useRef, useState } from 'react';

/**
 * ============================================================================
 *  REPORT EXPORT MENU — CSV + PDF for any accounting report
 *  ---------------------------------------------------------------------------
 *  Every accounting report (trial balance, GL register, P&L, balance sheet,
 *  cash flow, AR/AP aging, VAT/WHT schedule) exports through one control:
 *
 *    • CSV  — `/api/accounting/export?report=…&params` (server-side, formula-
 *             injection guarded by `csvCell`).
 *    • PDF  — `/api/pdf/accounting/[type]/[params]` (Pluck letterhead page).
 *
 *  Both links are plain anchors so Next's router never intercepts the streamed
 *  response, and both re-run the same role guard the report page ran.
 * ============================================================================
 */
export default function ReportExportMenu({
  csvHref,
  pdfHref,
  label = 'Export',
  disabled,
}: {
  csvHref: string;
  pdfHref: string;
  label?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  if (disabled) return null;

  return (
    <div ref={ref} className="relative print:hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
      >
        <BsDownload size={13} aria-hidden /> {label} <BsThreeDotsVertical size={12} aria-hidden className="text-slate-400" />
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-1.5 w-56 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-xl">
          <a href={csvHref} role="menuitem" className="flex items-center gap-2.5 px-3 py-2 text-[12.5px] font-medium text-slate-700 hover:bg-[#F5F7F4]">
            <BsDownload size={13} aria-hidden className="text-[#0C8838]" /> Download CSV
          </a>
          <a href={pdfHref} target="_blank" rel="noopener noreferrer" role="menuitem" className="flex items-center gap-2.5 px-3 py-2 text-[12.5px] font-medium text-slate-700 hover:bg-[#F5F7F4]">
            <BsFileEarmarkPdfFill size={13} aria-hidden className="text-[#C0392B]" /> Print PDF (letterhead)
          </a>
        </div>
      )}
    </div>
  );
}
