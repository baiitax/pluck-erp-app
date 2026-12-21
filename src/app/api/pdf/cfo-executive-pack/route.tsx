import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { registerPdfFonts } from '@/lib/pdf/fonts';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod } from '@/lib/period';
import CfoExecutivePackPdf, { type CfoExecutivePackModel } from '@/lib/pdf/cfo-executive-pack';
import {
  buildCfoControlCenter,
  buildExecutiveCommand,
  loadAnalyticsContext,
} from '@/services/analytics/cfo-executive-analytics';
import { loadControlAccountBalances } from '@/services/analytics/ledger-queries';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/pdf/cfo-executive-pack?type=cfo|executive&season=&year=&division=
 *
 * Streams the Board pack for either analytical dashboard as a real PDF on
 * Pluck Agro letterhead. The pack is built from the SAME `loadAnalyticsContext`
 * → builder path the page uses, so the PDF and the screen cannot disagree.
 *
 * Role gate: `accounting.read` AND DIRECTOR or CFO — a role that cannot open
 * the dashboard cannot export it either.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  if (!can(user.role, 'accounting.read')) return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting.read' }, { status: 403 });
  if (user.role !== 'DIRECTOR' && user.role !== 'CFO') {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN: finance governance' }, { status: 403 });
  }

  const url = new URL(request.url);
  const type = url.searchParams.get('type') === 'executive' ? 'executive' : 'cfo';
  const season = parseSeason(url.searchParams.get('season') ?? undefined);
  const year = parseYear(url.searchParams.get('year') ?? undefined, defaultYearFor(season));
  const divisionRaw = url.searchParams.get('division');
  const division = divisionRaw === 'POULTRY_FARM' || divisionRaw === 'AGRO_EXPORT' ? divisionRaw : null;

  try {
    const period = resolvePeriod(season, year);
    const ctx = await loadAnalyticsContext({ season, year, division });
    const cfo = buildCfoControlCenter(ctx, await loadControlAccountBalances(ctx.asOf, [
      '1010', '1130', '1110', '1210', '1220', '1310', '1410', '1420', '1430', '1440', '1450', '1470',
      '1610', '1620', '1630', '1690', '1550', '1560', '1569', '2110', '2210', '2330', '2340', '2350', '2360',
    ]).catch(() => new Map()));
    const executive = type === 'executive' ? buildExecutiveCommand(ctx) : undefined;

    const model: CfoExecutivePackModel = {
      kind: type,
      scopeLabel: cfo.scope.divisionLabel,
      periodLabel: cfo.scope.periodLabel,
      periodRange: `${period.start.toISOString().slice(0, 10)} to ${period.end.toISOString().slice(0, 10)}`,
      reportingDate: cfo.scope.reportingDate,
      issuedAt: new Date().toISOString().slice(0, 10),
      reference: `PLK-${type === 'cfo' ? 'CFO' : 'EXEC'}-${year}-${division ?? 'GROUP'}`,
      cfo,
      executive,
    };

    registerPdfFonts();
    const { renderToBuffer } = await import('@react-pdf/renderer');
    const buffer = await renderToBuffer(<CfoExecutivePackPdf model={model} />);
    const filename = `${type === 'cfo' ? 'cfo-control-center-pack' : 'executive-command-pack'}-${year}.pdf`;
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('[pdf/cfo-executive-pack] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}
