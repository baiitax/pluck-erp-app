import { isValidElement, type ReactNode } from 'react';

import DataTableShell, { type ShellColumn, type ShellRow } from '@/components/ui/DataTableShell';

export interface Column<T> {
  key: string;
  header: string;
  /** Right-aligned numeric column. */
  num?: boolean;
  className?: string;
  render: (row: T) => ReactNode;
  /**
   * Optional precise sort key. Without it the table derives one from the
   * rendered text: numbers sort numerically, `dd/mm/yyyy` sorts by date,
   * everything else sorts alphabetically with numeric awareness.
   */
  sortValue?: (row: T) => string | number;
}

/** Plain text of a rendered cell, for search, sorting and CSV export. */
function nodeText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join(' ');
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode; title?: string; value?: unknown };
    const children = nodeText(props.children);
    // Form inputs and selects carry their value, not their children.
    if (typeof props.value === 'string' || typeof props.value === 'number') return `${children} ${props.value}`.trim();
    if (children) return children;
    return typeof props.title === 'string' ? props.title : '';
  }
  return '';
}

const DATE_DMY = /^\s*(\d{2})\/(\d{2})\/(\d{4})\s*$/;

function toSortKey(text: string, numeric: boolean): number | string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t === '' || t === '—' || t === '-') return numeric ? Number.NEGATIVE_INFINITY : '';
  const date = DATE_DMY.exec(t);
  if (date) return `${date[3]}-${date[2]}-${date[1]}`;
  if (numeric) {
    const cleaned = t.replace(/[^0-9.\-−]/g, '').replace('−', '-');
    const n = Number(cleaned);
    if (cleaned !== '' && Number.isFinite(n)) return n;
  }
  return t.toLowerCase();
}

/**
 * Density-tuned ledger table. The header sticks, rows never split when printed,
 * and the whole set is searchable, sortable, pageable and exportable without
 * leaving the page — cells are rendered here on the server, so the interactive
 * layer never has to know how a cell is built.
 */
export default function DataTable<T>({
  columns, rows, rowKey, empty = 'No records for this filter.', onRowClickHref, facetKey,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  empty?: string;
  onRowClickHref?: (row: T) => string;
  /**
   * Column to derive status/category filter pills from. Defaults to a column
   * keyed `status`, which is what every ledger uses — so facets appear without
   * any page being edited.
   */
  facetKey?: string;
}) {
  if (rows.length === 0) {
    return (
      <div className="surface border-dashed px-6 py-14 text-center text-sm text-slate-500">{empty}</div>
    );
  }

  const shellColumns: ShellColumn[] = columns.map((c) => ({
    key: c.key,
    header: c.header,
    num: c.num,
    className: c.className,
  }));

  const shellRows: ShellRow[] = rows.map((row) => {
    const href = onRowClickHref?.(row) ?? null;
    const rendered = columns.map((c, i) => {
      const node = c.render(row);
      return i === 0 && href
        ? <a key={c.key} href={href} className="font-semibold text-cfo-blue hover:underline">{node}</a>
        : <span key={c.key} className="contents">{node}</span>;
    });
    const text = columns.map((c, i) => {
      const explicit = c.sortValue?.(row);
      if (explicit !== undefined) return String(explicit);
      return nodeText(c.render(row));
    });
    const sort = columns.map((c, i) => {
      const explicit = c.sortValue?.(row);
      if (typeof explicit === 'number' || typeof explicit === 'string') return explicit;
      return toSortKey(text[i] ?? '', !!c.num);
    });
    return { key: rowKey(row), href, cells: rendered, text, sort };
  });

  const facetIndex = columns.findIndex((c) => c.key === (facetKey ?? 'status'));
  const facetColumn = facetIndex >= 0 ? columns[facetIndex] : undefined;

  return (
    <DataTableShell
      columns={shellColumns}
      rows={shellRows}
      empty={empty}
      facetIndex={facetIndex >= 0 ? facetIndex : undefined}
      facetLabel={facetColumn ? `Filter by ${facetColumn.header.toLowerCase()}` : undefined}
    />
  );
}
