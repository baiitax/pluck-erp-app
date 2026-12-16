import DocumentView from '@/components/documents/DocumentView';
import ExportSheetView from '@/components/documents/ExportSheets';
import type { ExportSheet } from '@/lib/documents/export-sheet';
import type { DocumentPayload } from '@/lib/documents/loaders';

/**
 * One entry point for every document body.
 *
 * The four customer-facing PO documents print on the export letterhead
 * (`ExportSheet`), the rest of the catalogue on the generic A4 shell
 * (`DocumentPayload`). Both are pure functions of data passed in, so the screen
 * and the archived snapshot render through this same component.
 */
export type DocumentBody =
  | { form: 'sheet'; sheet: ExportSheet; qrDataUrl?: string }
  | { form: 'payload'; payload: DocumentPayload };

export default function DocumentViewDispatcher({ body }: { body: DocumentBody }) {
  if (body.form === 'sheet') return <ExportSheetView sheet={body.sheet} qrDataUrl={body.qrDataUrl} />;
  return <DocumentView payload={body.payload} />;
}
