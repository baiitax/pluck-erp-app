import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BsArrowLeft } from 'react-icons/bs';

import DocumentShell from '@/components/documents/DocumentShell';
import DocumentToolbar from '@/components/documents/DocumentToolbar';
import DataUnavailable from '@/components/ui/DataUnavailable';
import { findDoc } from '@/lib/documents/registry';
import { loadDocument } from '@/lib/documents/loaders';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';

export const metadata: Metadata = { title: 'Document' };

/**
 * /documents/[type]/[id] — one A4 document, printable and shareable.
 *
 * `id` is whatever identifies the subject: a UUID for record-anchored documents,
 * `yyyy-mm-dd` for the daily production log. The loader switch is exhaustive, so
 * an unknown type never reaches the database.
 */
export default async function DocumentPage({ params }: { params: Promise<{ type: string; id: string }> }) {
  const { type, id: rawId } = await params;
  const definition = findDoc(type);
  if (!definition) notFound();

  await requirePermissionOrRedirect(definition.permission as Parameters<typeof requirePermissionOrRedirect>[0]);

  const id = decodeURIComponent(rawId);
  const res = await runQuery(() => loadDocument(definition.type, id), `Document:${definition.type}`);
  // A mistyped or retired reference is a 404, not a data fault: Prisma reports
  // P2025 for a record that no longer exists.
  if (!res.ok && res.code === 'P2025') notFound();

  return (
    <div className="space-y-4">
      <div className="doc-no-print flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/documents"
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-slate-500 transition-colors duration-150 hover:text-slate-900"
        >
          <BsArrowLeft size={12} aria-hidden /> All documents
        </Link>
        <DocumentToolbar />
      </div>

      {res.ok ? (
        <DocumentShell
          title={res.data.title}
          reference={res.data.reference}
          subtitle={res.data.subtitle}
          meta={res.data.meta}
          source={res.data.source}
          signatures={res.data.signatures}
        >
          {res.data.sections.map((section) => (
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

          {res.data.table && (
            <table className="doc-table">
              <thead>
                <tr>
                  {res.data.table.columns.map((column) => (
                    <th key={column.key} className={column.num ? 'num' : ''}>{column.header}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {res.data.table.rows.length === 0 && (
                  <tr>
                    <td colSpan={res.data.table.columns.length} className="py-3 text-center text-slate-400">Nothing posted yet.</td>
                  </tr>
                )}
                {res.data.table.rows.map((row, index) => (
                  <tr key={index}>
                    {res.data.table!.columns.map((column) => (
                      <td key={column.key} className={column.num ? 'num' : ''}>{row[column.key] ?? '—'}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </DocumentShell>
      ) : (
        <DataUnavailable message={`${definition.label} could not be loaded`} detail={res.error} />
      )}
    </div>
  );
}
