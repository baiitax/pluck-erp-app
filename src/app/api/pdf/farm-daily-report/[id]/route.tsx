import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { getFarmDailyReport } from '@/lib/queries/farm-daily-report';
import { registerPdfFonts } from '@/lib/pdf/fonts';
import FarmDailyReportPdf from '@/lib/pdf/farm-daily-report';
import { canRoleAccessPath } from '@/lib/route-access';
import { can } from '@/lib/rbac';
import { resolveFarmScope } from '@/lib/farm-scope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/pdf/farm-daily-report/[id]
 *
 * Streams a frozen farm daily report as a PDF on Pluck Agro stationery.
 * Permission: `farm.read` and the farm route policy — the same roles that can
 * open `/farm/daily-report` can download its report; nothing wider.
 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  if (!can(user.role, 'farm.read') || !canRoleAccessPath(user.role, '/farm/daily-report')) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN: farm.read' }, { status: 403 });
  }

  const { id } = await context.params;
  try {
    // SITE SCOPE. `farm.read` says the caller may read farm data, not WHICH
    // site's data. Without this a manager assigned to Kano could download
    // Abuja's frozen report by guessing or reusing its id — the PDF route had
    // only the role/permission check. A scoped manager's own sites are passed
    // through, so an out-of-scope id resolves to "not found" rather than
    // disclosing that it exists.
    const scope = await resolveFarmScope(user);
    const report = await getFarmDailyReport(decodeURIComponent(id), scope.allSites ? null : scope.siteIds);
    if (!report) return NextResponse.json({ ok: false, error: 'REPORT_NOT_FOUND' }, { status: 404 });
    registerPdfFonts();
    const { renderToBuffer } = await import('@react-pdf/renderer');
    const buffer = await renderToBuffer(<FarmDailyReportPdf report={report} />);
    const filename = `${report.reportRef || 'farm-daily-report'}.pdf`;
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('[pdf/farm-daily-report] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}
