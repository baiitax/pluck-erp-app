import DocumentPreviewDrawer from '@/components/documents/DocumentPreviewDrawer';
import DocumentViewDispatcher from '@/components/documents/DocumentViewDispatcher';
import { bodyTitle, isExportSheetType, loadDocumentBody } from '@/lib/documents/body';
import { findDoc } from '@/lib/documents/registry';
import type { DocType } from '@/lib/documents/loaders';

/** Where the streamed PDF for a document type lives (one endpoint per family). */
export function pdfHrefFor(type: DocType, id: string): string {
  return isExportSheetType(type)
    ? `/api/pdf/export-dossier/${encodeURIComponent(id)}?doc=${type}`
    : `/api/pdf/report/${type}/${encodeURIComponent(id)}`;
}

/**
 * A farm-page shortcut into the document studio.
 *
 * The three poultry documents (financial pack, flock lifecycle, farm-gate
 * invoice) already have A4 screens and PDF endpoints under `/documents`. This
 * renders the very same body inside the preview drawer, on the farm page where
 * the operator is standing, so nobody has to leave the pen log to see what
 * will print.
 *
 * Permission is checked by the document's own `definition.permission` before
 * the body is loaded — the same rule the document route and the PDF route
 * enforce — and the caller passes `can`, so a role without the permission
 * simply gets no button. Failures degrade to no button rather than breaking
 * the farm page: the document is a convenience here, not the data.
 */
export default async function FarmDocPreview({
  type,
  id,
  can,
}: {
  type: DocType;
  id: string;
  can: boolean;
}) {
  const definition = findDoc(type);
  if (!definition || !can) return null;

  let body: Awaited<ReturnType<typeof loadDocumentBody>>;
  try {
    body = await loadDocumentBody(type, id);
  } catch {
    return null;
  }
  const { title, reference } = bodyTitle(body);

  return (
    <DocumentPreviewDrawer
      title={definition.label}
      reference={reference || title}
      preview={<DocumentViewDispatcher body={body} />}
      pdfHref={pdfHrefFor(type, id)}
      pageHref={`/documents/${type}/${encodeURIComponent(id)}`}
    />
  );
}
