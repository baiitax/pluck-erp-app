import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { buildExportSheet } from '@/lib/documents/export-sheets';
import { EXPORT_SHEET_TYPES } from '@/lib/documents/body';
import { ExportDossierPdf } from '@/lib/pdf/export-dossier';
import { registerPdfFonts } from '@/lib/pdf/fonts';
import { can } from '@/lib/rbac';
import type { DocType } from '@/lib/documents/loaders';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * ============================================================================
 *  GET /api/pdf/export-dossier/[poId]?doc=<type|all>
 *  ---------------------------------------------------------------------------
 *  Streams the customer-facing export documents as a real PDF (%PDF- bytes) on
 *  Pluck Agro letterhead.
 *
 *    doc=po-invoice       Commercial invoice         (PLC-<poNumber>)
 *    doc=po-packing-slip  Export packing slip        (PLC-EXP-<poNumber>)
 *    doc=po-terms         Wire transfer instructions (PLC/BANK/PO-<poNumber>)
 *    doc=po-export-order  Shipment acknowledgment    (PLC-ACK-<poNumber>)
 *    doc=all              all four, one PDF dossier
 *
 *  Permission: `po.read` — the same permission the HTML document pages require,
 *  so a role that may read a PO may also export it; a role that may not gets 403.
 *  The figures are NOT recomputed here: `buildExportSheet` is the single source
 *  the on-screen sheet uses.
 * ============================================================================
 */

const ALLOWED: readonly DocType[] = EXPORT_SHEET_TYPES;

export async function GET(
  request: Request,
  context: { params: Promise<{ poId: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  if (!can(user.role, 'po.read')) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN: po.read' }, { status: 403 });
  }

  const { poId } = await context.params;
  const url = new URL(request.url);
  const requested = url.searchParams.get('doc') ?? 'all';

  let types: DocType[];
  if (requested === 'all') {
    types = [...ALLOWED];
  } else if (ALLOWED.includes(requested as DocType)) {
    types = [requested as DocType];
  } else {
    return NextResponse.json({ ok: false, error: 'UNKNOWN_EXPORT_DOCUMENT' }, { status: 404 });
  }

  // Resolve the PO first so a bad id is a clean 404, not a stack trace.
  const po = await db.purchaseOrder.findUnique({ where: { id: poId }, select: { poNumber: true } });
  if (!po) return NextResponse.json({ ok: false, error: 'PURCHASE_ORDER_NOT_FOUND' }, { status: 404 });

  try {
    registerPdfFonts();
    const sheets = [];
    for (const type of types) {
      const sheet = await buildExportSheet(type, poId);
      if (sheet) sheets.push(sheet);
    }
    if (sheets.length === 0) {
      return NextResponse.json({ ok: false, error: 'NO_SHEETS_BUILT' }, { status: 404 });
    }

    const { renderToBuffer } = await import('@react-pdf/renderer');
    const buffer = await renderToBuffer(<ExportDossierPdf sheets={sheets} />);

    const slug = requested === 'all' ? 'export-dossier' : requested.replace(/^po-/, '');
    const filename = `PLC-${slug}-${po.poNumber.replace(/[^A-Za-z0-9]+/g, '-')}.pdf`;

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('[pdf/export-dossier] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}
