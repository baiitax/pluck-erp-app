import type { ReactNode } from 'react';

import PluckLetterheadWebSheet from '@/components/documents/PluckLetterheadWebSheet';
import { kgFormat } from '@/lib/money';
import { FONT_STACK } from '@/lib/typography';

/**
 * A4 document shell — the single layout every internal document is built on.
 *
 * Since the brand-system upgrade the shell no longer draws its own header
 * band, footers or a separate paper frame: it lays the document out on the ONE
 * corporate letterhead (`PluckLetterheadWebSheet`), which owns the vector
 * crest, the 144 px header, the centred watermark, the angled footer ribbon
 * and the 124 / 112 / 48 / 48 safe zone. The react-pdf twin is
 * `src/lib/pdf/PluckLetterheadPdfPage.tsx`, built to the same geometry.
 *
 * Pure and synchronous: the page and the archived snapshot
 * (`renderToStaticMarkup` in src/lib/documents/render-html.ts) render through
 * this same shell, so the screen and the shared copy cannot disagree.
 */
export default function DocumentShell({
  title,
  reference,
  subtitle,
  meta = [],
  children,
  source,
  signatures = ['Prepared by', 'Checked by', 'Authorised by'],
  date,
}: {
  title: string;
  reference: string;
  subtitle?: string;
  meta?: Array<{ label: string; value: string }>;
  children: ReactNode;
  /** Exact provenance line, e.g. "purchase_orders · customer_payments". */
  source: string;
  signatures?: string[];
  /** Formatted document date for the letterhead badge; defaults to today. */
  date?: string;
}) {
  const badgeDate = date ?? new Date().toISOString().slice(0, 10);
  return (
    <PluckLetterheadWebSheet docType={title} reference={reference} date={badgeDate}>
      <style>{`
        .doc-sheet { font-family: ${FONT_STACK.sans}; font-size: 10.5px; line-height: 1.45; }
        .doc-rule { border-top: 1px solid #111C09; }
        .doc-table { width: 100%; border-collapse: collapse; }
        .doc-table th { text-align: left; font-size: 8.5px; letter-spacing: .06em; text-transform: uppercase; color: #5F6B57; border-bottom: 1px solid #C8D2C4; padding: 4px 6px; }
        .doc-table td { padding: 4px 6px; border-bottom: 1px solid #E5E9E3; vertical-align: top; font-size: 10.5px; }
        .doc-table td.num, .doc-table th.num { text-align: right; font-family: ${FONT_STACK.mono}; font-variant-numeric: tabular-nums lining-nums; }
        .doc-sign { flex: 1; border-top: 1px solid #8B948B; padding-top: 4px; font-size: 9px; color: #5F6B57; }
        @media print { .doc-table tr { break-inside: avoid; } }
      `}</style>

      <header className="flex items-start justify-between gap-6">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-[#5F6B57]">{title}</p>
          <p className="mt-0.5 text-[15px] font-bold tracking-[-0.01em] text-[#111C09] tabular">{reference}</p>
          {subtitle && <p className="text-[10px] text-[#5F6B57]">{subtitle}</p>}
        </div>
        <div className="text-right text-[9.5px] text-[#5F6B57]">
          <p className="font-semibold uppercase tracking-[0.1em]">System extract</p>
          <p className="tabular">{badgeDate}</p>
        </div>
      </header>

      <div className="doc-rule mt-3" />

      {meta.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
          {meta.map((item) => (
            <div key={item.label}>
              <dt className="text-[8.5px] font-semibold uppercase tracking-[0.06em] text-[#8B948B]">{item.label}</dt>
              <dd className="text-[10.5px] font-medium tabular">{item.value}</dd>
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

      <footer className="mt-6 border-t border-[#DDE3DA] pt-2 text-[8.5px] leading-4 text-[#5F6B57]">
        <p>Source: {source}</p>
        <p>
          Generated {new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC from the live ledger. Figures are unrounded in the
          database and printed to the precision of their column. This document is a system extract, not a tax invoice.
        </p>
      </footer>
    </PluckLetterheadWebSheet>
  );
}

/** Simple key/value block used by the document bodies. */
export function DocBlock({ title, rows }: { title: string; rows: Array<{ label: string; value: string; strong?: boolean }> }) {
  return (
    <section>
      <h3 className="text-[8.5px] font-semibold uppercase tracking-[0.08em] text-[#5F6B57]">{title}</h3>
      <dl className="mt-1 divide-y divide-[#EDF1EB]">
        {rows.map((row) => (
          <div key={row.label} className="flex items-baseline justify-between gap-4 py-1">
            <dt className="text-[#5F6B57]">{row.label}</dt>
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
          <tr><td colSpan={columns.length} className="py-3 text-center text-[#8B948B]">{empty}</td></tr>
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
