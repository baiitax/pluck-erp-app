'use client';

import { useEffect, useMemo, useState } from 'react';
import { BsArrowDown, BsArrowUp, BsChevronLeft, BsChevronRight, BsDownload, BsSearch, BsXCircle } from 'react-icons/bs';

export interface ShellColumn {
  key: string;
  header: string;
  num?: boolean;
  className?: string;
}

export interface ShellRow {
  key: string;
  href: string | null;
  /** Rendered cells, in column order. */
  cells: React.ReactNode[];
  /** Plain text of each cell, used for search, sorting and CSV. */
  text: string[];
  /** Sort key per column: a number or a lower-cased string. */
  sort: Array<number | string>;
}

const PAGE_SIZES = [25, 50, 100, 0] as const;

/**
 * Interactive ledger table: search, sort, page, export. Rows are rendered on
 * the server and handed over as nodes, so every cell keeps its server-rendered
 * forms, links and pills while the client only filters and orders them.
 *
 * Print is deliberately unaffected: every row is in the DOM, so a printout
 * carries the whole filtered set, not just the page on screen.
 */
export default function DataTableShell({
  columns, rows, empty,
}: {
  columns: ShellColumn[];
  rows: ShellRow[];
  empty: string;
}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ index: number; dir: 1 | -1 } | null>(null);
  const [size, setSize] = useState<number>(50);
  const [page, setPage] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = q === ''
      ? rows
      : rows.filter((r) => r.text.some((t) => t.toLowerCase().includes(q)));
    if (!sort) return base;
    const sorted = [...base].sort((a, b) => {
      const av = a.sort[sort.index];
      const bv = b.sort[sort.index];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sort.dir;
      return String(av).localeCompare(String(bv), 'en', { numeric: true }) * sort.dir;
    });
    return sorted;
  }, [rows, query, sort]);

  useEffect(() => { setPage(0); }, [query, size, sort]);

  const pageCount = size === 0 ? 1 : Math.max(1, Math.ceil(filtered.length / size));
  const current = Math.min(page, pageCount - 1);
  const from = size === 0 ? 0 : current * size;
  const to = size === 0 ? filtered.length : Math.min(from + size, filtered.length);
  const visible = filtered.slice(from, to);

  function toggleSort(index: number) {
    setSort((prev) => {
      if (!prev || prev.index !== index) return { index, dir: 1 };
      if (prev.dir === 1) return { index, dir: -1 };
      return null;
    });
  }

  function exportCsv() {
    const escape = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
    const header = columns.map((c) => escape(c.header)).join(',');
    const body = filtered.map((r) => r.text.map((t) => escape(t.replace(/\s+/g, ' ').trim())).join(','));
    const blob = new Blob([[header, ...body].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pluck-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="cfo-card overflow-hidden rounded-2xl ring-1 ring-slate-900/[0.03]">
      {/* Controls */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 px-3 py-2 print:hidden">
        <label className="relative min-w-[180px] flex-1">
          <BsSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={12} aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${rows.length} row${rows.length === 1 ? '' : 's'}…`}
            aria-label="Search this table"
            className="h-8 w-full rounded-lg border border-slate-200 bg-white pl-7 pr-7 text-[12px] text-slate-800 outline-none focus:border-cfo-blue focus:ring-2 focus:ring-cfo-blue/10"
          />
          {query !== '' && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700">
              <BsXCircle size={12} />
            </button>
          )}
        </label>
        <select
          value={size}
          onChange={(e) => setSize(Number(e.target.value))}
          aria-label="Rows per page"
          className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-[11.5px] font-semibold text-slate-700 outline-none"
        >
          {PAGE_SIZES.map((s) => <option key={s} value={s}>{s === 0 ? 'All rows' : `${s} / page`}</option>)}
        </select>
        <button
          type="button"
          onClick={exportCsv}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50"
        >
          <BsDownload size={11} aria-hidden /> CSV
        </button>
      </div>

      {filtered.length === 0 ? (
        <div className="px-6 py-12 text-center text-sm text-cfo-muted">
          {rows.length === 0 ? empty : `Nothing matches “${query}”.`}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="cfo-table">
            <thead>
              <tr>
                {columns.map((c, i) => (
                  <th key={c.key} className={`${c.num ? 'text-right' : ''} ${c.className ?? ''}`}>
                    <button
                      type="button"
                      onClick={() => toggleSort(i)}
                      className={`inline-flex items-center gap-1 ${c.num ? 'flex-row-reverse' : ''} hover:text-cfo-ink`}
                      title={`Sort by ${c.header}`}
                    >
                      {c.header}
                      {sort?.index === i ? (sort.dir === 1 ? <BsArrowUp size={9} aria-hidden /> : <BsArrowDown size={9} aria-hidden />) : null}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.key} className={r.href ? 'cursor-pointer' : ''}>
                  {r.cells.map((cell, i) => (
                    <td key={columns[i]?.key ?? i} className={`${columns[i]?.num ? 'cfo-num' : ''} ${columns[i]?.className ?? ''}`}>
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 text-[11px] text-slate-500 print:hidden">
        <span>
          {filtered.length === 0 ? 'No rows' : `${from + 1}–${to} of ${filtered.length}`}
          {query !== '' && rows.length !== filtered.length ? ` (filtered from ${rows.length})` : ''}
        </span>
        {size !== 0 && pageCount > 1 && (
          <span className="flex items-center gap-1">
            <button type="button" onClick={() => setPage(Math.max(0, current - 1))} disabled={current === 0}
              className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200 disabled:opacity-40" aria-label="Previous page">
              <BsChevronLeft size={11} />
            </button>
            <span className="px-1 tabular-nums">{current + 1} / {pageCount}</span>
            <button type="button" onClick={() => setPage(Math.min(pageCount - 1, current + 1))} disabled={current >= pageCount - 1}
              className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200 disabled:opacity-40" aria-label="Next page">
              <BsChevronRight size={11} />
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
