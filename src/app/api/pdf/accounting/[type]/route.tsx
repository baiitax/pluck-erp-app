import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { registerPdfFonts } from '@/lib/pdf/fonts';
import AccountingReportPdf from '@/lib/pdf/accounting-report';
import { buildAccountingPdfModel, isAccountingPdfType } from '@/lib/pdf/accounting-models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/pdf/accounting/[type]?… — streams one of the accounting documents as
 * a real PDF on Pluck Agro letterhead:
 *
 *   trial-balance · general-ledger-register · financial-statements-pack ·
 *   bank-reconciliation-certificate · vendor-bill-voucher ·
 *   accounting-invoice · tax-vat-wht-schedule
 *
 * Role gate: `accounting.read` AND one of DIRECTOR / CFO / ACCOUNTANT — a role
 * that cannot open the report page cannot export it either.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ type: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  if (!can(user.role, 'accounting.read')) return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting.read' }, { status: 403 });
  if (!['DIRECTOR', 'CFO', 'ACCOUNTANT'].includes(user.role)) return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting' }, { status: 403 });

  const { type: rawType } = await context.params;
  if (!isAccountingPdfType(rawType)) {
    return NextResponse.json({ ok: false, error: 'UNKNOWN_DOCUMENT_TYPE', allowed: true }, { status: 404 });
  }

  const url = new URL(request.url);
  const searchParams = url.searchParams;
  try {
    const model = await buildAccountingPdfModel(rawType, searchParams);
    registerPdfFonts();
    const { renderToBuffer } = await import('@react-pdf/renderer');
    const buffer = await renderToBuffer(<AccountingReportPdf model={model} />);
    const filename = `${model.docType.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${model.reference.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    const e = error as { code?: string; message?: string };
    if (e.code === 'P2025' || e.code === 'BAD_REQUEST') {
      return NextResponse.json({ ok: false, error: e.message ?? 'DOCUMENT_NOT_FOUND' }, { status: e.code === 'BAD_REQUEST' ? 400 : 404 });
    }
    console.error('[pdf/accounting] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}
