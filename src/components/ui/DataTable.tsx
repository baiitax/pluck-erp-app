import type { ReactNode } from 'react';

export interface Column<T> {
  key: string;
  header: string;
  /** Right-aligned numeric column. */
  num?: boolean;
  className?: string;
  render: (row: T) => ReactNode;
}

/** Density-tuned ledger table. Header sticks; rows never split when printed. */
export default function DataTable<T>({
  columns, rows, rowKey, empty = 'No records for this filter.', onRowClickHref,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  empty?: string;
  onRowClickHref?: (row: T) => string;
}) {
  if (rows.length === 0) {
    return (
      <div className="cfo-card border-dashed px-6 py-14 text-center text-sm text-cfo-muted">{empty}</div>
    );
  }
  return (
    <div className="cfo-card overflow-x-auto rounded-2xl ring-1 ring-slate-900/[0.03]">
      <table className="cfo-table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={`${c.num ? 'text-right' : ''} ${c.className ?? ''}`}>{c.header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const href = onRowClickHref?.(r);
            return (
              <tr key={rowKey(r)} className={href ? 'cursor-pointer' : ''}>
                {columns.map((c, i) => (
                  <td key={c.key} className={`${c.num ? 'cfo-num' : ''} ${c.className ?? ''}`}>
                    {i === 0 && href ? (
                      <a href={href} className="font-semibold text-cfo-blue hover:underline">{c.render(r)}</a>
                    ) : c.render(r)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
