'use client';

import { useState } from 'react';
import { BsCheck2, BsLink45Deg, BsPrinter } from 'react-icons/bs';

/**
 * Print / share controls. Printing is browser-native (Ctrl/Cmd+P → save as PDF);
 * the share affordance copies the stable URL of this exact document, which is
 * already permission-guarded, so nothing is exposed by sharing the link.
 */
export default function DocumentToolbar() {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="doc-no-print flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={() => window.print()}
        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#0B1220] px-3.5 text-[12.5px] font-semibold text-white transition-colors duration-150 hover:bg-[#16233B]"
      >
        <BsPrinter size={13} aria-hidden /> Print / save PDF
      </button>
      <button
        type="button"
        onClick={copy}
        className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50"
      >
        {copied ? <BsCheck2 size={13} aria-hidden /> : <BsLink45Deg size={13} aria-hidden />}
        {copied ? 'Link copied' : 'Copy share link'}
      </button>
    </div>
  );
}
