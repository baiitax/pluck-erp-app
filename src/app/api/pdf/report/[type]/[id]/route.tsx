import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { findDoc } from '@/lib/documents/registry';
import { loadDocument } from '@/lib/documents/loaders';
import { modelFromPayload, INTERNAL_DOC_TYPES } from '@/lib/pdf/reports';
import InternalReportPdf from '@/lib/pdf/internal-report';
import { registerPdfFonts } from '@/lib/pdf/fonts';
import { can } from '@/lib/rbac';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/pdf/report/[type]/[id]
 *
 * Streams an internal operational document (GRN, exit permit, waybill, daily
 * log, supplier/payable ledger, investment report) as a real PDF on Pluck Agro
 * stationery. Permission is the document's own `definition.permission`, checked
 * here exactly as the HTML document page checks it — a role that cannot read the
 * document cannot export it either.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ type: string; id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });

  const { type, id: rawId } = await context.params;
  const definition = findDoc(type);
  if (!definition) return NextResponse.json({ ok: false, error: 'UNKNOWN_DOCUMENT_TYPE' }, { status: 404 });
  if (!INTERNAL_DOC_TYPES.includes(definition.type)) {
    // Customer export documents use /api/pdf/export-dossier/[poId].
    return NextResponse.json({ ok: false, error: 'NOT_AN_INTERNAL_REPORT' }, { status: 404 });
  }
  if (!can(user.role, definition.permission)) {
    return NextResponse.json({ ok: false, error: `FORBIDDEN: ${definition.permission}` }, { status: 403 });
  }

  const id = decodeURIComponent(rawId);
  try {
    const payload = await loadDocument(definition.type, id);
    registerPdfFonts();
    const { renderToBuffer } = await import('@react-pdf/renderer');
    const buffer = await renderToBuffer(<InternalReportPdf report={modelFromPayload(payload)} />);
    const filename = `${definition.type}-${id.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'P2025') return NextResponse.json({ ok: false, error: 'DOCUMENT_NOT_FOUND' }, { status: 404 });
    console.error('[pdf/report] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}
