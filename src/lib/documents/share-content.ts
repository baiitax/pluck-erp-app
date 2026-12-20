import 'server-only';

/**
 * ============================================================================
 *  SHARE PORTAL CONTENT — turn a share link into the exact paper it points at
 *  ---------------------------------------------------------------------------
 *  The recipient portal never re-derives numbers: for a registry document it
 *  calls the SAME `loadDocumentBody()` the in-app page uses; for a bank
 *  instruction it calls the SAME `buildBankInstructionDocument()` the /print
 *  page and the PDF endpoint use. One renderer, one document.
 *
 *  Blind counts are handled explicitly: a stock-count document is shared with
 *  ZERO book quantity — the recipient sees counted quantities only, never a
 *  balance the counter was supposed to be blind to.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { loadDocumentBody } from '@/lib/documents/body';
import { buildBankInstructionDocument, type BankInstructionRow } from '@/lib/documents/bank-instruction';
import type { DocType } from '@/lib/documents/loaders';
import type { DocumentPayload } from '@/lib/documents/loaders';
import type { BankInstructionDocumentModel } from '@/lib/documents/bank-instruction';
import type { DocumentBody } from '@/components/documents/DocumentViewDispatcher';
import { EXTRA_SHARE_KINDS } from '@/lib/documents/share-portal';

export type ShareContent =
  | { form: 'registry'; body: DocumentBody; title: string; reference: string }
  | { form: 'bank-instruction'; model: BankInstructionDocumentModel; title: string; reference: string }
  | { form: 'unavailable'; title: string; reference: string; reason: string };

/** TRUE when the kind is one the registry loader understands. */
function isRegistryKind(kind: string): boolean {
  return !(EXTRA_SHARE_KINDS as readonly string[]).includes(kind);
}

/** Strip any book-quantity figure from a blind-count payload. */
function blindCountSafe(payload: DocumentPayload): DocumentPayload {
  if (payload.table) {
    payload.table = {
      ...payload.table,
      columns: payload.table.columns.filter((column) => !/book/i.test(column.header) && !/book/i.test(column.key)),
      rows: payload.table.rows.map((row) => {
        const clean: Record<string, string> = {};
        for (const [key, value] of Object.entries(row)) if (!/book/i.test(key)) clean[key] = value;
        return clean;
      }),
    };
  }
  return payload;
}

/** Load the document a share link points at. */
export async function loadShareContent(kind: string, sourceId: string, title: string): Promise<ShareContent> {
  if (kind === 'bank-instruction') {
    const row = await db.bankInstruction.findUnique({
      where: { id: sourceId },
      select: {
        instructionRef: true, instructionType: true, beneficiaryName: true, beneficiaryAccount: true, beneficiaryBank: true,
        amount: true, currency: true, fxRate: true, purpose: true, status: true, createdAt: true, processedAt: true,
        sourceBank: { select: { bankName: true, accountName: true, accountNumber: true, swiftCode: true, sortCode: true } },
        createdBy: { select: { fullName: true, role: true } },
        approvedBy: { select: { fullName: true, role: true } },
      },
    });
    if (!row) return { form: 'unavailable', title, reference: '—', reason: 'The source instruction is no longer on file.' };
    const model = buildBankInstructionDocument(row as unknown as BankInstructionRow);
    return { form: 'bank-instruction', model, title: model.docType, reference: model.reference };
  }

  if (kind === 'accounting-report') {
    // Accounting report shares are snapshot-only in-app; the bearer of a share
    // link has no session to re-run `buildAccountingPdfModel` against. We show
    // the branded shell with a pointer to the PDF endpoint the sender filed.
    return { form: 'unavailable', title, reference: sourceId, reason: 'Accounting report shares are served through the PDF endpoint. Download the PDF above.' };
  }

  if (!isRegistryKind(kind)) {
    return { form: 'unavailable', title, reference: '—', reason: 'This document kind is not available on the portal.' };
  }

  try {
    const body = await loadDocumentBody(kind as DocType, sourceId);
    let reference = sourceId;
    if (body.form === 'sheet') {
      reference = body.sheet.kind === 'invoice'
        ? (body.sheet.details[0]?.value ?? sourceId)
        : body.sheet.kind === 'packing-slip'
          ? body.sheet.reference
          : body.sheet.kind === 'wire-transfer'
            ? (body.sheet.dateline.find((d) => d.label.toLowerCase().startsWith('ref'))?.value ?? sourceId)
            : body.sheet.subject;
    } else {
      reference = body.payload.reference;
      // Blind-count safety: never expose book quantities on a shared count.
      body.payload = blindCountSafe(body.payload);
    }
    return { form: 'registry', body, title, reference };
  } catch (error) {
    const code = (error as { code?: string })?.code;
    return {
      form: 'unavailable',
      title,
      reference: '—',
      reason: code === 'P2025' ? 'The source record is no longer on file.' : 'The document could not be rebuilt.',
    };
  }
}
