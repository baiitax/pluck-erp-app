import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import BudgetWorkbench from '@/components/fpa/BudgetWorkbench';
import BudgetWorkbookUpload from '@/components/fpa/BudgetWorkbookUpload';
import { requireAccountingOrRedirect, sessionCan } from '@/lib/session';
import { db } from '@/lib/db';
import { toDecimal } from '@/lib/money';
import { backfillImpliedTargets } from '@/lib/fpa/target-views';
import { computeComprehensiveBudgetVariance } from '@/services/fpa/enterprise-budget-engine';
import { DRIVER_COMPILATION_RULES } from '@/services/fpa/enterprise-budget-engine';

export const metadata: Metadata = { title: 'Budget Workbench' };
export const maxDuration = 30;

/**
 * `/accounting/budgets/[id]` — the five-tab budget workbench.
 *
 * Tabs:
 *   1 · Lines          — per-account/month budget lines, live revised amount
 *   2 · Drivers        — operational drivers (FOB container, hen-day, crates, milling)
 *   3 · Variance       — budget vs actual vs encumbrance with utilisation
 *   4 · Virements      — maker-checker transfers between lines (VIR-YYMM-XXX)
 *   5 · Pre-spend      — guard evaluations & overrides
 *
 * The page is component-composed with a client wrapper for the tab state,
 * while all numeric data is computed server-side and serialised.
 */
export default async function BudgetWorkbenchPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireAccountingOrRedirect();
  const { id } = await params;

  const header = await db.budgetHeader.findUnique({ where: { id } });
  if (!header) notFound();

  const canApprove = sessionCan(session, 'accounting.approve');
  const canDraft = sessionCan(session, 'accounting.capture');

  const [lines, gls, virements, overrides, drivers, implied] = await Promise.all([
    db.budgetLine.findMany({
      where: { budgetHeaderId: id },
      orderBy: [{ division: 'asc' }, { glAccountId: 'asc' }, { fiscalPeriodId: 'asc' }],
      include: { glAccount: { select: { accountCode: true, name: true, accountType: true } }, fiscalPeriod: { select: { periodCode: true } } },
    }),
    db.glAccount.findMany({ where: { isActive: true }, orderBy: { accountCode: 'asc' }, select: { id: true, accountCode: true, name: true, accountType: true } }),
    db.budgetVirement.findMany({
      where: { budgetHeaderId: id },
      orderBy: { createdAt: 'desc' },
      take: 40,
      include: { fromGl: { select: { accountCode: true, name: true } }, toGl: { select: { accountCode: true, name: true } }, requestedBy: { select: { fullName: true, email: true } } },
    }),
    db.budgetOverrideLog.findMany({ where: { budgetHeaderId: id }, orderBy: { createdAt: 'desc' }, take: 40 }),
    db.budgetOperationalDriver.findMany({ where: { budgetHeaderId: id }, orderBy: { driverKey: 'asc' } }),
    backfillImpliedTargets(id),
  ]);

  //  Aggregate the lines by (glAccount, division) for the variance view.
  const glById = new Map(gls.map((g) => [g.id, g]));
  const aggByKey = new Map<string, { glAccountId: string; division: string; budget: import('@/lib/money').Decimal; original: import('@/lib/money').Decimal }>();
  for (const l of lines) {
    const key = `${l.glAccountId}|${l.division}`;
    const existing = aggByKey.get(key) ?? { glAccountId: l.glAccountId, division: l.division, budget: toDecimal(0), original: toDecimal(0) };
    const original = toDecimal(l.budgetAmountNgn);
    const revised = toDecimal(l.revisedAmountNgn);
    existing.original = existing.original.plus(original);
    existing.budget = existing.budget.plus(revised.isZero() && !original.isZero() ? original : revised);
    aggByKey.set(key, existing);
  }
  const varianceInputs = [...aggByKey.values()].map((a) => {
    const gl = glById.get(a.glAccountId);
    return {
      glAccountCode: gl?.accountCode ?? '????',
      glAccountName: gl?.name ?? 'Unknown account',
      glAccountType: gl?.accountType ?? 'EXPENSE',
      division: a.division as 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ',
      budgetNgn: a.budget,
      actualNgn: toDecimal(0),
      encumbranceNgn: toDecimal(0),
    };
  });
  const variance = computeComprehensiveBudgetVariance(varianceInputs);

  const periods = await db.fiscalPeriod.findMany({ where: { fiscalYear: header.fiscalYear }, orderBy: { periodCode: 'asc' }, select: { id: true, periodCode: true } });

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Budget Workbench"
        title={header.name}
        description={`${header.budgetCode} · FY${header.fiscalYear} · ${header.divisionScope ? header.divisionScope.replaceAll('_', ' ') : 'All divisions'} · ${header.versionType} · ${header.enforcementMode.replaceAll('_', ' ')}`}
        breadcrumb={['Accounting & GL', 'Budgets', header.budgetCode]}
        primaryAction={
          <div className="flex flex-wrap items-center gap-2">
            <a href={`/api/pdf/enterprise-budget-variance-pack-pdf?budgetHeaderId=${header.id}`} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">Variance Pack PDF</a>
            <a href={`/api/accounting/budgets/template?budgetHeaderId=${header.id}`} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-[11.5px] font-semibold text-slate-700 hover:bg-slate-50">Download Template</a>
          </div>
        }
      />

      {(header.status === 'DRAFT' || header.status === 'REJECTED') && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-slate-500">Import from .xlsx</p>
          <BudgetWorkbookUpload budgetHeaderId={header.id} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 px-1 text-[12px] text-slate-600">
        <Pill status={header.status} />
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold">{header.versionType}</span>
        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold">{header.enforcementMode.replaceAll('_', ' ')}</span>
        <span className="num text-[11px]">FX ₦{String(header.planningFxRateUsdNgn)}/USD</span>
        <span className="num text-[11px]">Inflation {String(header.inflationEscalationPct)}%</span>
        <span className="num text-[11px]">Watch {String(header.watchUtilizationPct)}%</span>
        <Link href="/accounting/budgets" className="ml-auto text-[11px] font-semibold text-[#0C8838] hover:underline">← All budgets</Link>
      </div>

      <BudgetWorkbench
        budgetHeaderId={header.id}
        budgetCode={header.budgetCode}
        fiscalYear={header.fiscalYear}
        enforcementMode={header.enforcementMode}
        watchUtilizationPct={String(header.watchUtilizationPct)}
        status={header.status}
        canApprove={canApprove}
        canDraft={canDraft && (header.status === 'DRAFT' || header.status === 'REJECTED')}
        accounts={gls.map((g) => ({ id: g.id, accountCode: g.accountCode, name: g.name, accountType: g.accountType }))}
        periods={periods.map((p) => ({ id: p.id, periodCode: p.periodCode }))}
        lines={lines.map((l) => ({
          id: l.id,
          glAccountId: l.glAccountId,
          glAccountCode: l.glAccount.accountCode,
          glAccountName: l.glAccount.name,
          division: l.division,
          periodCode: l.fiscalPeriod.periodCode,
          budgetAmountNgn: toDecimal(l.budgetAmountNgn).toFixed(2),
          virementNetNgn: toDecimal(l.virementNetNgn).toFixed(2),
          revisedAmountNgn: toDecimal(l.revisedAmountNgn).toFixed(2),
          spreadMethod: l.spreadMethod,
          notes: l.notes,
        }))}
        drivers={drivers.map((d) => ({
          id: d.id,
          driverKey: d.driverKey,
          label: d.label,
          unit: d.unit,
          division: d.division,
          driverQuantity: toDecimal(d.driverQuantity).toFixed(4),
          rateNgn: toDecimal(d.rateNgn).toFixed(4),
          glAccountCode: d.glAccountCode,
        }))}
        driverRules={DRIVER_COMPILATION_RULES.map((r) => ({ driverKey: r.driverKey, label: r.label, glAccountCode: r.glAccountCode, division: r.division }))}
        varianceRows={variance.lines.map((l) => ({
          glAccountCode: l.glAccountCode,
          glAccountName: l.glAccountName,
          division: l.division,
          budgetNgn: l.budgetNgn.toFixed(2),
          actualNgn: l.actualNgn.toFixed(2),
          encumbranceNgn: l.encumbranceNgn.toFixed(2),
          availableNgn: l.availableNgn.toFixed(2),
          utilizationPct: l.utilizationPct === null ? null : l.utilizationPct.toFixed(1),
          varianceNgn: l.varianceNgn.toFixed(2),
          status: l.status,
        }))}
        varianceTotals={{
          budgetNgn: variance.totals.budgetNgn.toFixed(2),
          actualNgn: variance.totals.actualNgn.toFixed(2),
          encumbranceNgn: variance.totals.encumbranceNgn.toFixed(2),
          availableNgn: variance.totals.availableNgn.toFixed(2),
          utilizationPct: variance.totals.utilizationPct === null ? null : variance.totals.utilizationPct.toFixed(1),
        }}
        virements={virements.map((v) => ({
          id: v.id,
          virementRef: v.virementRef,
          fromGl: v.fromGl ? `${v.fromGl.accountCode} ${v.fromGl.name}` : '—',
          toGl: v.toGl ? `${v.toGl.accountCode} ${v.toGl.name}` : '—',
          fromDivision: v.fromDivision,
          toDivision: v.toDivision,
          amountNgn: toDecimal(v.amountNgn).toFixed(2),
          reason: v.reason,
          status: v.status,
          requestedBy: v.requestedBy.fullName ?? v.requestedBy.email ?? '—',
        }))}
        overrides={overrides.map((o) => ({
          id: o.id,
          glAccountCode: glById.get(o.glAccountId ?? '')?.accountCode ?? '—',
          guardStatus: o.guardStatus,
          enforcementMode: o.enforcementMode,
          requestedAmountNgn: toDecimal(o.requestedAmountNgn).toFixed(2),
          availableBudgetNgn: toDecimal(o.availableBudgetNgn).toFixed(2),
          utilizationPct: o.utilizationPct === null ? null : toDecimal(o.utilizationPct).toFixed(1),
          overrideGranted: o.overrideGranted,
          reason: o.reason,
          createdAt: o.createdAt.toISOString(),
        }))}
        impliedTargets={[...implied.values()].map((v) => ({ metricKey: v.metricKey, value: v.value, status: v.status, derivation: v.derivation, unit: v.unit, direction: v.direction }))}
      />
    </div>
  );
}
