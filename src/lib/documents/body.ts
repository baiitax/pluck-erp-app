/**
 * ============================================================================
 *  DOCUMENT BODY — which renderer a document type uses
 *  ---------------------------------------------------------------------------
 *  The four customer-facing PO documents print on the export letterhead; every
 *  other document in the catalogue prints on the generic A4 shell. This module
 *  is the single place that decides, so the page and the snapshot cannot pick
 *  different layouts for the same type.
 * ============================================================================
 */

import { buildExportSheet } from '@/lib/documents/export-sheets';
import { loadDocument, type DocType, type DocumentPayload } from '@/lib/documents/loaders';
import { contactQrDataUrl } from '@/lib/documents/qr';
import type { DocumentBody } from '@/components/documents/DocumentViewDispatcher';

/** Types printed on the export letterhead (the four PO documents). */
export const EXPORT_SHEET_TYPES: readonly DocType[] = ['po-invoice', 'po-packing-slip', 'po-terms', 'po-export-order'];

export function isExportSheetType(type: DocType): boolean {
  return EXPORT_SHEET_TYPES.includes(type);
}

/** Human title/reference for the page <title> and the share filename. */
export function bodyTitle(body: DocumentBody): { title: string; reference: string } {
  if (body.form === 'sheet') {
    const { sheet } = body;
    switch (sheet.kind) {
      case 'invoice': return { title: 'Commercial invoice', reference: sheet.details[0]?.value ?? '' };
      case 'packing-slip': return { title: 'Export packing slip', reference: sheet.reference };
      case 'wire-transfer': return { title: 'Wire transfer instructions', reference: sheet.dateline[1]?.value ?? '' };
      case 'export-order': return { title: 'Shipment acknowledgment', reference: sheet.subject };
    }
  }
  return { title: body.payload.title, reference: body.payload.reference };
}

export async function loadDocumentBody(type: DocType, id: string): Promise<DocumentBody> {
  if (isExportSheetType(type)) {
    const sheet = await buildExportSheet(type, id);
    if (sheet) {
      const qrDataUrl = await contactQrDataUrl();
      return { form: 'sheet', sheet, qrDataUrl };
    }
  }
  const payload: DocumentPayload = await loadDocument(type, id);
  return { form: 'payload', payload };
}
