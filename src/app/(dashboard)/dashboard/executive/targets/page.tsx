import type { Metadata } from 'next';

import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import ExecutiveTargetsWorkbench, { type TargetPlanSummary, type TargetRowView } from '@/components/fpa/ExecutiveTargetsWorkbench';
import { db } from '@/lib/db';
import { backfillImpliedTargets, pctOrDash, type ImpliedView } from '@/lib/fpa/target-views';
import { runQuery } from '@/lib/data-result';
import { requireAccountingOrRedirect, sessionCan } from '@/lib/session';
import { BOARD_METRICS } from '@/services/analytics/board-targets-engine';
import { getActivePlan } from '@/services/fpa/executive-target-engine';

export const metadata: Metadata = { title: 'Executive Target Setting' };
export const maxDuration = 30;

/**
 * `/dashboard/executive/targets` — the executive target-setting workbench.
 *
 * DIRECTOR / CFO only (FINANCE_ONLY_PREFIXES). The page resolves the governing
 * target plan for the fiscal year (creating a seeded baseline on first boot if
 * none exists), shows the plan switcher, the target↔budget coherence banner and
 * the five tabs of KPI targets, and wires the Save Draft / Activate / PDF
 * actions through the client workbench.
 *
 * Everything numerical is computed server-side from the Decimal engine — the
 * client only formats.
 */
export default async function ExecutiveTargetsPage({
  searchParams,
}: {
  searchParams: Promise<{ planId?: string; year?: string }>;
}) {
  const session = await requireAccountingOrRedirect();
  const params = await searchParams;
  const canApprove = sessionCan(session, 'accounting.approve');
  //  ACCOUNTANT has READ-ONLY access to this page: they review the governing
  //  plan and the budget-derived figures, but drafting and activation are
  //  DIRECTOR / CFO actions (the server actions enforce the role again).
  const canEdit = session.role === 'DIRECTOR' || session.role === 'CFO';

  const result = await runQuery(async () => {
    const fiscalYear = params.year ? Number(params.year) : new Date().getUTCFullYear();

    //  Plan switcher — every plan for the year (and any ACTIVE plan).
    const plans = await db.executiveTargetPlan.findMany({
      orderBy: [{ fiscalYear: 'desc' }, { createdAt: 'desc' }],
      take: 40,
      select: {
        id: true, planRef: true, name: true, fiscalYear: true, divisionScope: true, status: true,
        boardResolutionRef: true, linkedBudgetHeaderId: true, autoSyncFinancialTargets: true,
        approvedAt: true, createdAt: true,
      },
    });

    const selectedPlanId =
      params.planId ||
      (await getActivePlan({ fiscalYear }))?.id ||
      plans.find((p) => p.fiscalYear === fiscalYear)?.id ||
      plans[0]?.id ||
      null;

    const selected = selectedPlanId ? plans.find((p) => p.id === selectedPlanId) ?? null : null;

    //  The target rows for the selected plan.
    const targetRows = selected
      ? await db.boardKpiTarget.findMany({
          where: { planId: selected.id },
          orderBy: [{ category: 'asc' }, { metricKey: 'asc' }, { division: 'asc' }],
        })
      : [];

    //  Budget-implied targets for coherence (only when the plan links a budget).
    let impliedByMetric = new Map<string, ImpliedView>();
    let impliedAvailable = false;
    if (selected?.linkedBudgetHeaderId) {
      impliedByMetric = await backfillImpliedTargets(selected.linkedBudgetHeaderId);
      impliedAvailable = impliedByMetric.size > 0;
    }

    //  Kano / Abuja site overrides — poultry targets scoped to a farm site.
    const sites = await db.farmSite
      .findMany({ where: { isActive: true }, orderBy: { siteCode: 'asc' }, select: { id: true, siteCode: true, name: true } })
      .catch(() => []);

    //  A fresh database with zero plans: seed the baseline on first boot (the
    //  action re-checks DIRECTOR/CFO; the SSR call is already gated).
    if (plans.length === 0 && canApprove) {
      try {
        const { seedBaselineTargetPlan } = await import('@/services/fpa/executive-target-engine');
        await seedBaselineTargetPlan({ createdById: session.userId, fiscalYear });
      } catch {
        // The seed is best-effort on first render — the page still renders.
      }
    }

    const planSummaries: TargetPlanSummary[] = plans.map((p) => ({
      id: p.id,
      planRef: p.planRef,
      name: p.name,
      fiscalYear: p.fiscalYear,
      divisionScope: p.divisionScope,
      status: p.status,
      boardResolutionRef: p.boardResolutionRef,
      linkedBudgetHeaderId: p.linkedBudgetHeaderId,
      autoSyncFinancialTargets: p.autoSyncFinancialTargets,
      approvedAt: p.approvedAt ? p.approvedAt.toISOString() : null,
      isSelected: p.id === selectedPlanId,
    }));

    const rows: TargetRowView[] = targetRows.map((r) => {
      const implied = impliedByMetric.get(r.metricKey) ?? null;
      return {
        id: r.id,
        metricKey: r.metricKey,
        category: r.category,
        label: r.label,
        description: r.description,
        division: r.division,
        direction: r.direction,
        unit: r.unit,
        targetValue: String(r.targetValue),
        warningThreshold: String(r.warningThreshold),
        criticalThreshold: String(r.criticalThreshold),
        bandUpperTarget: r.bandUpperTarget === null ? '' : String(r.bandUpperTarget),
        stretchTargetValue: r.stretchTargetValue === null ? '' : String(r.stretchTargetValue),
        scorecardWeight: String(r.scorecardWeight ?? 0),
        ownerRole: r.ownerRole,
        isDerivedFromBudget: r.isDerivedFromBudget,
        derivedFormulaKey: r.derivedFormulaKey,
        boardResolutionRef: r.boardResolutionRef,
        notes: r.notes ?? '',
        version: r.version,
        farmSiteId: r.farmSiteId,
        impliedValue: implied ? implied.value : null,
        impliedStatus: implied ? implied.status : null,
        impliedDerivation: implied ? implied.derivation : null,
      };
    });

    return {
      fiscalYear,
      plans: planSummaries,
      selected,
      rows,
      sites: sites.map((s) => ({ id: s.id, siteCode: s.siteCode, name: s.name })),
      impliedAvailable,
      metricCatalogue: BOARD_METRICS.length,
    };
  }, 'ExecutiveTargets');

  if (!result.ok) {
    return (
      <div className="space-y-5">
        <PageHeader eyebrow="Executive Analytics · Target Setting" title="Target Setting" description="The governing executive target plan." />
        <div className="rounded-xl border border-cfo-line bg-cfo-surface p-6 text-[13px] text-cfo-muted">
          The target workbench could not load: {result.error}
        </div>
      </div>
    );
  }

  const { fiscalYear, plans, selected, rows, sites, impliedAvailable, metricCatalogue } = result.data;

  //  Budget-implied coverage — how many of this plan's targets can be checked
  //  against the linked budget. A zero-row plan yields null (rendered "—").
  const impliedCoverage =
    rows.length === 0 ? null : ((rows.filter((r) => r.impliedValue !== null).length / rows.length) * 100).toFixed(1);

  return (
    <div className="space-y-5 text-cfo-ink">
      <PageHeader
        eyebrow="Executive Analytics · Target Setting"
        title="Executive Target Setting"
        description="One governing target plan per fiscal year. An ACTIVE_APPROVED plan drives every KPI card, ratio ribbon, chart reference line and breach badge on the executive dashboards; a draft is a what-if. Financial targets can be derived from the linked budget so the goal and the plan cannot drift."
      />

      <Section
        title="Workbench"
        description={`Plan switcher, coherence banner, five target tabs and the budget-derived panel across ${metricCatalogue} board metrics${impliedCoverage !== null ? ` · ${pctOrDash(impliedCoverage)} of targets carry a budget-implied value` : ''}.`}
      >
        <ExecutiveTargetsWorkbench
          fiscalYear={fiscalYear}
          plans={plans}
          selected={selected ? {
            id: selected.id,
            planRef: selected.planRef,
            name: selected.name,
            fiscalYear: selected.fiscalYear,
            divisionScope: selected.divisionScope,
            status: selected.status,
            boardResolutionRef: selected.boardResolutionRef,
            linkedBudgetHeaderId: selected.linkedBudgetHeaderId,
            autoSyncFinancialTargets: selected.autoSyncFinancialTargets,
            approvedAt: selected.approvedAt ? selected.approvedAt.toISOString() : null,
          } : null}
          rows={rows}
          sites={sites}
          canApprove={canApprove}
          canEdit={canEdit}
          impliedAvailable={impliedAvailable}
        />
      </Section>
    </div>
  );
}
