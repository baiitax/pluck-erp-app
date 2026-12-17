import type { ReactNode } from 'react';

import { kgFormat } from '@/lib/money';
import { FONT_STACK } from '@/lib/typography';

/**
 * A4 document shell — the single layout every shareable PDF is built on.
 *
 * Deliberately dependency-free: black-on-white, 12mm sans, hairline rules and a
 * fixed footer that names the exact source tables. Nothing here reads data, so
 * a document is always a pure function of the rows passed in.
 *
 * Printing is browser-native (`Ctrl/Cmd+P` → save as PDF), which keeps the
 * document identical to what is on screen and avoids shipping a PDF library.
 */
export default function DocumentShell({
  title,
  reference,
  subtitle,
  meta = [],
  children,
  source,
  signatures = ['Prepared by', 'Checked by', 'Authorised by'],
}: {
  title: string;
  reference: string;
  subtitle?: string;
  meta?: Array<{ label: string; value: string }>;
  children: ReactNode;
  /** Exact provenance line, e.g. "purchase_orders · customer_payments". */
  source: string;
  signatures?: string[];
}) {
  return (
    <article className="doc-sheet mx-auto w-full max-w-[820px] bg-white text-slate-900">
      <style>{`
        .doc-sheet { font-family: ${FONT_STACK.sans}; font-size: 11.5px; line-height: 1.45; }
        .doc-rule { border-top: 1px solid #0f172a; }
        .doc-table { width: 100%; border-collapse: collapse; }
        .doc-table th { text-align: left; font-size: 9px; letter-spacing: .06em; text-transform: uppercase; color: #64748b; border-bottom: 1px solid #cbd5e1; padding: 4px 6px; }
        .doc-table td { padding: 4px 6px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
        .doc-table td.num, .doc-table th.num { text-align: right; font-family: ${FONT_STACK.mono}; font-variant-numeric: tabular-nums lining-nums; }
        .doc-sign { flex: 1; border-top: 1px solid #94a3b8; padding-top: 4px; font-size: 9.5px; color: #64748b; }
        @media print {
          @page { size: A4; margin: 12mm; }
          body { background: #fff !important; }
          .doc-no-print { display: none !important; }
          .doc-sheet { box-shadow: none !important; border: 0 !important; max-width: none !important; }
          .doc-table tr { break-inside: avoid; }
        }
      `}</style>

      <header className="flex items-start justify-between gap-6">
        <div>
          <p className="text-[15px] font-bold tracking-[-0.01em]">PLUCK AGRO ALLIED LIMITED</p>
          <p className="mt-0.5 text-[10px] text-slate-500">Gum arabic milling &amp; export · Lagos, Nigeria</p>
          <p className="text-[10px] text-slate-500">RC · TIN · export licence on file</p>
        </div>
        <div className="text-right">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">{title}</p>
          <p className="mt-1 text-[13px] font-bold">{reference}</p>
          {subtitle && <p className="text-[10px] text-slate-500">{subtitle}</p>}
        </div>
      </header>

      <div className="doc-rule mt-3" />

      {meta.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
          {meta.map((item) => (
            <div key={item.label}>
              <dt className="text-[9px] font-semibold uppercase tracking-[0.06em] text-slate-400">{item.label}</dt>
              <dd className="text-[11.5px] font-medium">{item.value}</dd>
            </div>
          ))}
        </dl>
      )}

      <div className="mt-4 space-y-4">{children}</div>

      <div className="mt-8 flex gap-6">
        {signatures.map((role) => (
          <div key={role} className="doc-sign">
            {role}
            <span className="block h-6" />
            Name / date
          </div>
        ))}
      </div>

      <footer className="mt-6 border-t border-slate-200 pt-2 text-[9px] leading-4 text-slate-400">
        <p>Source: {source}</p>
        <p>
          Generated {new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC from the live ledger. Figures are unrounded in the
          database and printed to the precision of their column. This document is a system extract, not a tax invoice.
        </p>
      </footer>
    </article>
  );
}

/** Simple key/value block used by the document bodies. */
export function DocBlock({ title, rows }: { title: string; rows: Array<{ label: string; value: string; strong?: boolean }> }) {
  return (
    <section>
      <h3 className="text-[9px] font-semibold uppercase tracking-[0.08em] text-slate-500">{title}</h3>
      <dl className="mt-1 divide-y divide-slate-100">
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-4 py-1">
            <dt className="text-slate-500">{row.label}</dt>
            <dd className={`text-right tabular ${row.strong ? 'font-semibold' : ''}`}>{row.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Line-item table. */
export function DocTable({
  columns,
  rows,
  empty = 'No lines.',
}: {
  columns: Array<{ key: string; header: string; num?: boolean }>;
  rows: Array<Record<string, ReactNode>>;
  empty?: string;
}) {
  return (
    <table className="doc-table">
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} className={column.num ? 'num' : ''}>{column.header}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 && (
          <tr><td colSpan={columns.length} className="py-3 text-center text-slate-400">{empty}</td></tr>
        )}
        {rows.map((row, index) => (
          <tr key={index}>
            {columns.map((column) => (
              <td key={column.key} className={column.num ? 'num' : ''}>{row[column.key]}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Weights are printed with their unit once, never as a bare number. */
export const weight = (value: string | number) => kgFormat(value);
