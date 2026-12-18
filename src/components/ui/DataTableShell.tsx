'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  BsArrowDown, BsArrowUp, BsChevronLeft, BsChevronRight, BsColumnsGap, BsDownload,
  BsListUl, BsSearch, BsSliders, BsXCircle,
} from 'react-icons/bs';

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
  /** Plain text of each cell, used for search, sorting, faceting and CSV. */
  text: string[];
  /** Sort key per column: a number or a lower-cased string. */
  sort: Array<number | string>;
}

const PAGE_SIZES = [25, 50, 100, 0] as const;

/**
 * High-density financial / operational grid.
 *
 * Search, status facet pills with live counts, sorting, paging, density toggle,
 * CSV export, and an automatic touch-card fallback below `md` that renders the
 * same server-rendered cells as labelled rows — so a phone gets a structured
 * record card, not a horizontally scrolling table.
 *
 * Print is unaffected by paging or density: every row stays in the DOM.
 */
export default function DataTableShell({
  columns, rows, empty, facetIndex, facetLabel,
}: {
  columns: ShellColumn[];
  rows: ShellRow[];
  empty: string;
  /** Column index to derive status/category filter pills from, if any. */
  facetIndex?: number;
  facetLabel?: string;
}) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<{ index: number; dir: 1 | -1 } | null>(null);
  const [size, setSize] = useState<number>(50);
  const [page, setPage] = useState(0);
  const [facet, setFacet] = useState<string | null>(null);
  const [compact, setCompact] = useState(false);

  /** Distinct facet values, in first-seen order, with their row counts. */
  const facets = useMemo(() => {
    if (facetIndex === undefined) return null;
    const counts = new Map<string, number>();
    for (const row of rows) {
      const value = (row.text[facetIndex] ?? '').trim();
      if (value === '') continue;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    if (counts.size < 2 || counts.size > 12) return null;
    return [...counts.entries()].map(([value, count]) => ({ value, count }));
  }, [rows, facetIndex]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    let base = rows;
    if (facet !== null && facetIndex !== undefined) {
      base = base.filter((r) => (r.text[facetIndex] ?? '').trim() === facet);
    }
    if (q !== '') {
      base = base.filter((r) => r.text.some((t) => t.toLowerCase().includes(q)));
    }
    if (!sort) return base;
    return [...base].sort((a, b) => {
      const av = a.sort[sort.index];
      const bv = b.sort[sort.index];
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * sort.dir;
      return String(av).localeCompare(String(bv), 'en', { numeric: true }) * sort.dir;
    });
  }, [rows, query, sort, facet, facetIndex]);

  useEffect(() => { setPage(0); }, [query, size, sort, facet]);

  const pageCount = size === 0 ? 1 : Math.max(1, Math.ceil(filtered.length / size));
  const current = Math.min(page, pageCount - 1);
  const from = size === 0 ? 0 : current * size;
  const to = size === 0 ? filtered.length : Math.min(from + size, filtered.length);
  const visible = filtered.slice(from, to);
  const isFiltered = query !== '' || facet !== null;

  function toggleSort(index: number) {
    setSort((prev) => {
      if (!prev || prev.index !== index) return { index, dir: 1 };
      if (prev.dir === 1) return { index, dir: -1 };
      return null;
    });
  }

  function exportCsv() {
    // Same formula-injection guard the seven server-side exports use (see
    // lib/database-export-format.ts `csvCell`): a cell that opens with = + - @
    // (or a tab/CR/LF before one) is executed by Excel/Sheets on open, so it
    // is prefixed with an apostrophe and always quoted. Without this, a
    // supplier name like `=HYPERLINK(...)` typed into a free-text field ran as
    // a formula when a director exported the table.
    const escape = (value: string) => {
      const normalised = value.replace(/\s+/g, ' ').trim();
      const guarded = /^[\s\u0000-\u001f]*[=+\-@]/.test(normalised) || /^[\t\r\n]/.test(normalised)
        ? `'${normalised}`
        : normalised;
      return `"${guarded.replace(/"/g, '""')}"`;
    };
    const header = columns.map((c) => escape(c.header)).join(',');
    const body = filtered.map((r) => r.text.map((t) => escape(String(t))).join(','));
    const blob = new Blob([[header, ...body].join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pluck-ledger-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function resetFilters() {
    setQuery('');
    setFacet(null);
  }

  return (
    <div className="surface overflow-hidden print:border-0 print:shadow-none">
      {/* ---- Toolbar ---- */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200/80 px-3 py-2 print:hidden">
        <label className="relative min-w-[180px] flex-1">
          <BsSearch className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" size={12} aria-hidden />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${rows.length} record${rows.length === 1 ? '' : 's'}…`}
            aria-label="Search this table"
            className="h-8 w-full rounded-lg border border-slate-200 bg-white pl-7 pr-7 text-[12px] text-slate-800 outline-none transition focus-visible:border-[#0C8838] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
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
          className="h-8 rounded-lg border border-slate-200 bg-white px-2 text-[11.5px] font-semibold text-slate-700 outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
        >
          {PAGE_SIZES.map((s) => <option key={s} value={s}>{s === 0 ? 'All rows' : `${s} / page`}</option>)}
        </select>

        <button
          type="button"
          onClick={() => setCompact((v) => !v)}
          aria-pressed={compact}
          title={compact ? 'Switch to comfortable rows' : 'Switch to compact rows'}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-semibold transition-colors duration-150 ${compact ? 'border-slate-300 bg-slate-100 text-slate-900' : 'border-slate-200 text-slate-700 hover:bg-slate-50'}`}
        >
          {compact ? <BsColumnsGap size={11} aria-hidden /> : <BsListUl size={11} aria-hidden />}
          <span className="hidden sm:inline">{compact ? 'Compact' : 'Comfortable'}</span>
        </button>

        <button
          type="button"
          onClick={exportCsv}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 text-[11.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50"
        >
          <BsDownload size={11} aria-hidden /> CSV
        </button>
      </div>

      {/* ---- Status / category facets ---- */}
      {facets && (
        <div className="flex items-center gap-2 overflow-x-auto border-b border-slate-200/70 px-3 py-2 print:hidden" role="group" aria-label={facetLabel ?? 'Filter rows'}>
          <BsSliders size={11} className="shrink-0 text-slate-400" aria-hidden />
          <button
            type="button"
            onClick={() => setFacet(null)}
            aria-pressed={facet === null}
            className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors duration-150 ${facet === null ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
          >
            All <span className="num opacity-70">{rows.length}</span>
          </button>
          {facets.map((f) => (
            <button
              key={f.value}
              type="button"
              onClick={() => setFacet(facet === f.value ? null : f.value)}
              aria-pressed={facet === f.value}
              className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold transition-colors duration-150 ${facet === f.value ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}
            >
              {f.value} <span className="num opacity-70">{f.count}</span>
            </button>
          ))}
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="px-6 py-14 text-center">
          <p className="text-sm font-medium text-slate-500">
            {rows.length === 0 ? empty : 'No records match this filter.'}
          </p>
          {isFiltered && (
            <button type="button" onClick={resetFilters} className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">
              <BsXCircle size={11} aria-hidden /> Reset filters
            </button>
          )}
        </div>
      ) : (
        <>
          {/* ---- Desktop grid ---- */}
          <div className="hidden overflow-x-auto md:block print:block">
            <table className={`cfo-table ${compact ? 'density-compact' : ''}`}>
              <thead>
                <tr>
                  {columns.map((c, i) => (
                    <th key={c.key} className={`${c.num ? 'text-right' : ''} ${c.className ?? ''}`}>
                      <button
                        type="button"
                        onClick={() => toggleSort(i)}
                        className={`inline-flex items-center gap-1 ${c.num ? 'flex-row-reverse' : ''} hover:text-slate-900`}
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

          {/* ---- Touch cards below md ---- */}
          <ul className="divide-y divide-slate-100 md:hidden print:hidden">
            {visible.map((r) => (
              <li key={r.key} className="px-3 py-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 text-[13px] font-semibold text-slate-900">{r.cells[0]}</div>
                  {r.cells.length > 2 && <div className="shrink-0 text-right">{r.cells[r.cells.length - 1]}</div>}
                </div>
                <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5">
                  {columns.slice(1, -1).map((c, i) => (
                    <div key={c.key} className="min-w-0">
                      <dt className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">{c.header}</dt>
                      <dd className={`truncate text-[12px] ${c.num ? 'num text-right' : 'text-slate-600'}`}>{r.cells[i + 1]}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}

      {/* ---- Footer ---- */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/80 px-3 py-2 text-[11px] text-slate-500 print:hidden">
        <span>
          {filtered.length === 0
            ? 'No records'
            : `Showing ${from + 1}–${to} of ${filtered.length} record${filtered.length === 1 ? '' : 's'}`}
          {isFiltered && rows.length !== filtered.length ? ` (filtered from ${rows.length})` : ''}
        </span>
        {size !== 0 && pageCount > 1 && (
          <span className="flex items-center gap-1">
            <button type="button" onClick={() => setPage(Math.max(0, current - 1))} disabled={current === 0}
              className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200 transition-colors duration-150 hover:bg-slate-50 disabled:opacity-40" aria-label="Previous page">
              <BsChevronLeft size={11} />
            </button>
            <span className="num px-1">{current + 1} / {pageCount}</span>
            <button type="button" onClick={() => setPage(Math.min(pageCount - 1, current + 1))} disabled={current >= pageCount - 1}
              className="inline-flex h-6 w-6 items-center justify-center rounded border border-slate-200 transition-colors duration-150 hover:bg-slate-50 disabled:opacity-40" aria-label="Next page">
              <BsChevronRight size={11} />
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
