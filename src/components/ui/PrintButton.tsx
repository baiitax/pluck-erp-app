'use client';

import { BsPrinter } from 'react-icons/bs';

/** Triggers the browser print dialog. The @media print sheet strips app chrome. */
export default function PrintButton({ label = 'Print', className = '' }: { label?: string; className?: string }) {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className={`inline-flex h-9 items-center gap-1.5 rounded-lg bg-cfo-navy px-3 text-[12px] font-semibold text-white no-print ${className}`}
    >
      <BsPrinter size={13} aria-hidden /> {label}
    </button>
  );
}
