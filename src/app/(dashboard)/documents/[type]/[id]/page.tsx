import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BsArrowLeft } from 'react-icons/bs';

import DocumentViewDispatcher from '@/components/documents/DocumentViewDispatcher';
import DocumentToolbar from '@/components/documents/DocumentToolbar';
import DocumentPreviewDrawer from '@/components/documents/DocumentPreviewDrawer';
import PdfLink from '@/components/ui/PdfLink';
import ShareSnapshotButton from '@/components/documents/ShareSnapshotButton';
import ShareDocumentButton from '@/components/documents/ShareDocumentButton';
import DataUnavailable from '@/components/ui/DataUnavailable';
import { findDoc } from '@/lib/documents/registry';
import { bodyTitle, isExportSheetType, loadDocumentBody } from '@/lib/documents/body';
import { INTERNAL_DOC_TYPES } from '@/lib/pdf/reports';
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
  const res = await runQuery(() => loadDocumentBody(definition.type, id), `Document:${definition.type}`);
  // One place decides which endpoint streams this document's PDF, so the
  // preview drawer and the Download link can never disagree.
  const pdfHref = isExportSheetType(definition.type)
    ? `/api/pdf/export-dossier/${encodeURIComponent(id)}?doc=${definition.type}`
    : INTERNAL_DOC_TYPES.includes(definition.type)
      ? `/api/pdf/report/${definition.type}/${encodeURIComponent(id)}`
      : null;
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
        <div className="flex flex-wrap items-start gap-2">
          <DocumentToolbar />
          {pdfHref && (
            <PdfLink
              href={pdfHref}
              label={`Download ${definition.label} as PDF`}
              caption="Download PDF"
            />
          )}
          <ShareDocumentButton kind={definition.type} sourceId={id} title={definition.label} />
          <ShareSnapshotButton type={definition.type} id={id} />
          {res.ok && pdfHref && (
            <DocumentPreviewDrawer
              title={definition.label}
              reference={bodyTitle(res.data).reference}
              pdfHref={pdfHref}
              pageHref={`/documents/${definition.type}/${encodeURIComponent(id)}`}
              preview={<DocumentViewDispatcher body={res.data} />}
            />
          )}
        </div>
      </div>

      {res.ok ? (
        <DocumentViewDispatcher body={res.data} />
      ) : (
        <DataUnavailable message={`${definition.label} could not be loaded`} detail={res.error} />
      )}
    </div>
  );
}
