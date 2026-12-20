import { NextResponse } from 'next/server';

import { db } from '@/lib/db';
import { resolveShareLink, unlockShare } from '@/lib/documents/share-portal';
import { loadDocumentBody, isExportSheetType } from '@/lib/documents/body';
import { loadDocument, type DocType } from '@/lib/documents/loaders';
import { buildBankInstructionDocument, type BankInstructionRow } from '@/lib/documents/bank-instruction';
import { modelFromPayload, INTERNAL_DOC_TYPES } from '@/lib/pdf/reports';
import { registerPdfFonts } from '@/lib/pdf/fonts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/share/pdf?token=<raw token>[&pin=<6 digits>]
 *
 * Streams the PDF for a share link WITHOUT a session, gated exactly like the
 * HTML portal: the link must resolve ACTIVE (or be unlocked by its PIN), must
 * not be expired or revoked, and must allow PDF download (`allow_pdf_download`).
 * The document is rebuilt by the same loaders the in-app page uses, so the
 * PDF the recipient downloads is the paper the sender filed.
 */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const token = url.searchParams.get('token') ?? '';
  const pin = (url.searchParams.get('pin') ?? '').replace(/\D/g, '');

  let resolution = await resolveShareLink(token);
  if (resolution.state === 'NOT_FOUND') return NextResponse.json({ ok: false, error: 'LINK_NOT_FOUND' }, { status: 404 });
  if (resolution.state === 'EXPIRED') return NextResponse.json({ ok: false, error: 'LINK_EXPIRED' }, { status: 410 });
  if (resolution.state === 'REVOKED') return NextResponse.json({ ok: false, error: 'LINK_REVOKED' }, { status: 410 });
  if (resolution.state === 'PIN_LOCKED') return NextResponse.json({ ok: false, error: 'PIN_LOCKED' }, { status: 429 });
  if (resolution.state === 'PIN_REQUIRED') {
    if (!pin) return NextResponse.json({ ok: false, error: 'PIN_REQUIRED' }, { status: 401 });
    const unlocked = await unlockShare(token, pin);
    if (!unlocked.ok) return NextResponse.json({ ok: false, error: unlocked.locked ? 'PIN_LOCKED' : 'PIN_INCORRECT' }, { status: unlocked.locked ? 429 : 401 });
    resolution = { state: 'ACTIVE', link: resolution.link };
  }

  const link = resolution.link;
  if (!link.allowPdfDownload) return NextResponse.json({ ok: false, error: 'PDF_DOWNLOAD_DISABLED' }, { status: 403 });

  try {
    registerPdfFonts();
    const { renderToBuffer } = await import('@react-pdf/renderer');

    if (link.documentKind === 'bank-instruction') {
      const row = await db.bankInstruction.findUnique({
        where: { id: link.sourceEntityId },
        select: {
          instructionRef: true, instructionType: true, beneficiaryName: true, beneficiaryAccount: true, beneficiaryBank: true,
          amount: true, currency: true, fxRate: true, purpose: true, status: true, createdAt: true, processedAt: true,
          sourceBank: { select: { bankName: true, accountName: true, accountNumber: true, swiftCode: true, sortCode: true } },
          createdBy: { select: { fullName: true, role: true } },
          approvedBy: { select: { fullName: true, role: true } },
        },
      });
      if (!row) return NextResponse.json({ ok: false, error: 'SOURCE_NOT_FOUND' }, { status: 404 });
      const model = buildBankInstructionDocument(row as unknown as BankInstructionRow);
      const BankMandateLetterPdf = (await import('@/lib/pdf/bank-mandate-letter')).default;
      const buffer = await renderToBuffer(<BankMandateLetterPdf model={model} />);
      return pdfResponse(buffer, `${model.reference}.pdf`);
    }

    if (link.documentKind === 'accounting-report') {
      return NextResponse.json({ ok: false, error: 'PDF_NOT_AVAILABLE_FOR_KIND' }, { status: 409 });
    }

    const kind = link.documentKind as DocType;
    if (isExportSheetType(kind)) {
      const body = await loadDocumentBody(kind, link.sourceEntityId);
      if (body.form !== 'sheet') return NextResponse.json({ ok: false, error: 'SOURCE_NOT_FOUND' }, { status: 404 });
      const { ExportDossierPdf } = await import('@/lib/pdf/export-dossier');
      const buffer = await renderToBuffer(<ExportDossierPdf sheets={[body.sheet]} />);
      return pdfResponse(buffer, `${kind}-${link.sourceEntityId}.pdf`);
    }
    if (!INTERNAL_DOC_TYPES.includes(kind)) {
      return NextResponse.json({ ok: false, error: 'PDF_NOT_AVAILABLE_FOR_KIND' }, { status: 409 });
    }
    const payload = await loadDocument(kind, link.sourceEntityId);
    // Blind counts: strip any book quantity column before the PDF is rendered.
    if (kind === 'daily-log' && payload.table) {
      payload.table = {
        ...payload.table,
        columns: payload.table.columns.filter((column) => !/book/i.test(column.header) && !/book/i.test(column.key)),
        rows: payload.table.rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => !/book/i.test(key)))),
      };
    }
    const InternalReportPdf = (await import('@/lib/pdf/internal-report')).default;
    const buffer = await renderToBuffer(<InternalReportPdf report={modelFromPayload(payload)} />);
    return pdfResponse(buffer, `${kind}-${link.sourceEntityId}.pdf`);
  } catch (error) {
    console.error('[share/pdf] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}

function pdfResponse(buffer: Uint8Array, filename: string): Response {
  return new Response(new Uint8Array(buffer), {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${filename.replace(/[^A-Za-z0-9._-]+/g, '-')}"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
