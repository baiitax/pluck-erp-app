import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { registerPdfFonts } from '@/lib/pdf/fonts';
import AccountingReportPdf from '@/lib/pdf/accounting-report';
import { buildHrPdfModel, isHrPdfType } from '@/lib/pdf/hr-models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/pdf/hr/[type]?… — streams one of the HR documents as a real PDF on
 * Pluck Agro letterhead:
 *
 *   payslip · payroll-register · statutory-remittance · employee-record ·
 *   leave-approval · loan-statement
 *
 * Role gate: `hr.read` AND one of DIRECTOR / CFO / HR_MANAGER (the HOD holds
 * `hr.leave.review` only and may print the leave-approval slip for a queue
 * item). A role that cannot read the record cannot export it either — and the
 * ID numbers on the employee record are masked by the model builder.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ type: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  const { type: rawType } = await context.params;
  if (!isHrPdfType(rawType)) {
    return NextResponse.json({ ok: false, error: 'UNKNOWN_DOCUMENT_TYPE' }, { status: 404 });
  }
  const allowed = ['DIRECTOR', 'CFO', 'HR_MANAGER'].includes(user.role)
    || (user.role === 'HOD' && rawType === 'leave-approval');
  if (!can(user.role, 'hr.read') && !(user.role === 'HOD' && can(user.role, 'hr.leave.review'))) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN: hr.read' }, { status: 403 });
  }
  if (!allowed) return NextResponse.json({ ok: false, error: 'FORBIDDEN: hr' }, { status: 403 });

  const url = new URL(request.url);
  const searchParams = url.searchParams;
  try {
    const model = await buildHrPdfModel(rawType, searchParams);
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
    console.error('[pdf/hr] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}
