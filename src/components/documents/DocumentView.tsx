import DocumentShell from '@/components/documents/DocumentShell';
import type { DocumentPayload } from '@/lib/documents/loaders';

/**
 * The body of a document — the single definition of what an A4 sheet contains.
 *
 * Pure and synchronous on purpose: the same component renders the on-screen
 * page (inside the dashboard) and the archived snapshot (`renderToStaticMarkup`
 * in src/lib/documents/render-html.ts). One layout, one set of numbers, no
 * chance of a shared link disagreeing with the screen.
 */
export default function DocumentView({ payload }: { payload: DocumentPayload }) {
  return (
    <DocumentShell
      title={payload.title}
      reference={payload.reference}
      subtitle={payload.subtitle}
      meta={payload.meta}
      source={payload.source}
      signatures={payload.signatures}
    >
      {payload.sections.map((section) => (
        <section key={section.title}>
          <h3 className="text-[9px] font-semibold uppercase tracking-[0.08em] text-slate-500">{section.title}</h3>
          <dl className="mt-1 divide-y divide-slate-100">
            {section.rows.map((row) => (
              <div key={row.label} className="flex items-baseline justify-between gap-4 py-1">
                <dt className="text-slate-500">{row.label}</dt>
                <dd className={`text-right tabular ${row.strong ? 'font-semibold' : ''}`}>{row.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}

      {payload.table && (
        <table className="doc-table">
          <thead>
            <tr>
              {payload.table.columns.map((column) => (
                <th key={column.key} className={column.num ? 'num' : ''}>{column.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {payload.table.rows.length === 0 && (
              <tr>
                <td colSpan={payload.table.columns.length} className="py-3 text-center text-slate-400">Nothing posted yet.</td>
              </tr>
            )}
            {payload.table.rows.map((row, index) => (
              <tr key={index}>
                {payload.table!.columns.map((column) => (
                  <td key={column.key} className={column.num ? 'num' : ''}>{row[column.key] ?? '—'}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* Additional captioned tables — e.g. the daily-log waste-by-grade breakdown. */}
      {payload.extraTables?.map((block, blockIndex) => (
        <section key={block.title ?? `extra-${blockIndex}`}>
          {block.title && (
            <h3 className="mb-1 text-[9px] font-semibold uppercase tracking-[0.08em] text-slate-500">{block.title}</h3>
          )}
          <table className="doc-table">
            <thead>
              <tr>
                {block.columns.map((column) => (
                  <th key={column.key} className={column.num ? 'num' : ''}>{column.header}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.length === 0 && (
                <tr>
                  <td colSpan={block.columns.length} className="py-3 text-center text-slate-400">Nothing posted yet.</td>
                </tr>
              )}
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {block.columns.map((column) => (
                    <td key={column.key} className={column.num ? 'num' : ''}>{row[column.key] ?? '—'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </DocumentShell>
  );
}
