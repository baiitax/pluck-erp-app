import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { registerPdfFonts } from '@/lib/pdf/fonts';
import ExecutiveTargetsMandatePdf, { type ExecutiveTargetsMandateModel, type TargetMandateRow } from '@/lib/pdf/executive-targets-mandate';
import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';
import { boardMetricDefinition } from '@/services/analytics/board-targets-engine';
import { computeWeightedAttainment } from '@/services/fpa/executive-target-engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/pdf/executive-targets-mandate-pdf?planId=&fiscalYear=
 *
 * Streams the Executive Target Mandate for a plan as a real PDF on Pluck Agro
 * letterhead. Role gate: `accounting.read` AND DIRECTOR or CFO — a role that
 * cannot open the target workbench cannot export its mandate either.
 *
 * When a `planId` is omitted the ACTIVE_APPROVED plan for the current fiscal
 * year is used.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  if (!can(user.role, 'accounting.read')) return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting.read' }, { status: 403 });
  if (user.role !== 'DIRECTOR' && user.role !== 'CFO') {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN: finance governance' }, { status: 403 });
  }

  const url = new URL(request.url);
  const planId = url.searchParams.get('planId');
  const fiscalYear = Number(url.searchParams.get('fiscalYear') ?? new Date().getUTCFullYear());

  try {
    const plan = planId
      ? await db.executiveTargetPlan.findUnique({ where: { id: planId } })
      : await db.executiveTargetPlan.findFirst({ where: { status: 'ACTIVE_APPROVED', fiscalYear }, orderBy: [{ divisionScope: 'asc' }] });
    if (!plan) return NextResponse.json({ ok: false, error: 'NO_PLAN' }, { status: 404 });

    const rows = await db.boardKpiTarget.findMany({
      where: { planId: plan.id },
      orderBy: [{ category: 'asc' }, { metricKey: 'asc' }],
    });

    const [preparedBy, approvedBy] = await Promise.all([
      db.user.findUnique({ where: { id: plan.createdById }, select: { fullName: true, email: true } }),
      plan.approvedById ? db.user.findUnique({ where: { id: plan.approvedById }, select: { fullName: true, email: true } }) : Promise.resolve(null),
    ]);

    const mandateRows: TargetMandateRow[] = rows.map((r) => ({
      metricKey: r.metricKey,
      category: r.category,
      label: r.label,
      direction: r.direction,
      unit: r.unit,
      targetValue: String(r.targetValue),
      warningThreshold: String(r.warningThreshold),
      criticalThreshold: String(r.criticalThreshold),
      stretchTargetValue: r.stretchTargetValue === null ? null : String(r.stretchTargetValue),
      scorecardWeight: String(r.scorecardWeight ?? 0),
      ownerRole: r.ownerRole,
      isDerivedFromBudget: r.isDerivedFromBudget,
      derivedFormulaKey: r.derivedFormulaKey,
      boardResolutionRef: r.boardResolutionRef,
    }));

    //  Attainment across the plan (no live actuals for a planning artefact, so
    //  the weighted attainment is 0 unless observations are supplied — keep the
    //  contract honest: only score when there is an actual).
    const attainment = computeWeightedAttainment(
      rows.map((r) => ({ metricKey: r.metricKey, actual: null, target: r as never, weight: r.scorecardWeight })),
    );

    const model: ExecutiveTargetsMandateModel = {
      planRef: plan.planRef,
      name: plan.name,
      fiscalYear: plan.fiscalYear,
      divisionScope: plan.divisionScope,
      status: plan.status,
      boardResolutionRef: plan.boardResolutionRef,
      mandateNarrative: plan.mandateNarrative,
      effectiveFrom: plan.effectiveFrom ? plan.effectiveFrom.toISOString().slice(0, 10) : null,
      effectiveTo: plan.effectiveTo ? plan.effectiveTo.toISOString().slice(0, 10) : null,
      issuedAt: new Date().toISOString().slice(0, 10),
      reference: `PLK-TGT-${plan.fiscalYear}-${plan.planRef}`,
      preparedBy: preparedBy?.fullName ?? preparedBy?.email ?? plan.createdById,
      approvedBy: approvedBy?.fullName ?? approvedBy?.email ?? null,
      approvedAt: plan.approvedAt ? plan.approvedAt.toISOString().slice(0, 10) : null,
      weightedAttainmentPct: attainment.pct === null ? null : `${attainment.pct.toFixed(1)}%`,
      onTarget: attainment.onTarget,
      watch: attainment.watch,
      breach: attainment.breach,
      noData: rows.length,
      total: rows.length,
      rows: mandateRows,
    };

    registerPdfFonts();
    const { renderToBuffer } = await import('@react-pdf/renderer');
    const buffer = await renderToBuffer(<ExecutiveTargetsMandatePdf model={model} />);
    const filename = `executive-targets-mandate-${plan.planRef}.pdf`;
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('[pdf/executive-targets-mandate] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}
