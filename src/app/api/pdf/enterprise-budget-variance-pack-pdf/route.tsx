import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { registerPdfFonts } from '@/lib/pdf/fonts';
import EnterpriseBudgetVariancePackPdf, {
  type BudgetVariancePackLine,
  type BudgetVariancePackOverride,
  type BudgetVariancePackVirement,
  type EnterpriseBudgetVariancePackModel,
} from '@/lib/pdf/enterprise-budget-variance-pack';
import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';
import { computeComprehensiveBudgetVariance } from '@/services/fpa/enterprise-budget-engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/pdf/enterprise-budget-variance-pack-pdf?budgetHeaderId=
 *
 * Streams the Enterprise Budget & Variance Pack for one budget header as a
 * real PDF on Pluck Agro letterhead. Role gate: `accounting.read` AND
 * DIRECTOR, CFO or ACCOUNTANT — the same set that can open the budget
 * workbench.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  if (!can(user.role, 'accounting.read')) return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting.read' }, { status: 403 });
  if (user.role !== 'DIRECTOR' && user.role !== 'CFO' && user.role !== 'ACCOUNTANT') {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting roles only' }, { status: 403 });
  }

  const url = new URL(request.url);
  const budgetHeaderId = url.searchParams.get('budgetHeaderId');
  if (!budgetHeaderId) return NextResponse.json({ ok: false, error: 'MISSING_BUDGET_HEADER_ID' }, { status: 400 });

  try {
    const header = await db.budgetHeader.findUnique({ where: { id: budgetHeaderId } });
    if (!header) return NextResponse.json({ ok: false, error: 'BUDGET_NOT_FOUND' }, { status: 404 });

    const [lines, gls, virements, overrides] = await Promise.all([
      db.budgetLine.findMany({ where: { budgetHeaderId: header.id }, select: { glAccountId: true, division: true, revisedAmountNgn: true, budgetAmountNgn: true } }),
      db.glAccount.findMany({ select: { id: true, accountCode: true, name: true, accountType: true } }),
      db.budgetVirement.findMany({ where: { budgetHeaderId: header.id }, orderBy: { createdAt: 'desc' }, take: 30, include: { fromGl: { select: { accountCode: true, name: true } }, toGl: { select: { accountCode: true, name: true } } } }),
      db.budgetOverrideLog.findMany({ where: { budgetHeaderId: header.id }, orderBy: { createdAt: 'desc' }, take: 40 }),
    ]);

    const glById = new Map(gls.map((g) => [g.id, g]));
    const budgetByKey = new Map<string, Decimal>();
    for (const l of lines) {
      const original = toDecimal(l.budgetAmountNgn);
      const revised = toDecimal(l.revisedAmountNgn);
      const amount = revised.isZero() && !original.isZero() ? original : revised;
      const key = `${l.glAccountId}|${l.division}`;
      budgetByKey.set(key, (budgetByKey.get(key) ?? toDecimal(0)).plus(amount));
    }

    //  Actuals: net posted movement per (glAccount, division) for the header's
    //  fiscal year. Costs are debit-positive; revenue credit-positive.
    const yearStart = new Date(Date.UTC(header.fiscalYear, 0, 1));
    const yearEnd = new Date(Date.UTC(header.fiscalYear, 11, 31));
    const actualRows = await db.$queryRawUnsafe<Array<{ gl_account_id: string; division: string; amount: string }>>(
      `SELECT jl.gl_account_id::text AS gl_account_id, jl.division::text AS division,
              COALESCE(SUM(CASE WHEN ga.account_type = 'REVENUE' THEN jl.credit_ngn - jl.debit_ngn ELSE jl.debit_ngn - jl.credit_ngn END), 0)::text AS amount
         FROM public.journal_lines jl
         JOIN public.journal_entries je ON je.id = jl.journal_entry_id
         JOIN public.gl_accounts ga ON ga.id = jl.gl_account_id
        WHERE je.entry_date >= $1::date AND je.entry_date <= $2::date
        GROUP BY jl.gl_account_id, jl.division`,
      yearStart.toISOString().slice(0, 10), yearEnd.toISOString().slice(0, 10),
    );
    const actualByKey = new Map<string, Decimal>();
    for (const a of actualRows) actualByKey.set(`${a.gl_account_id}|${a.division}`, toDecimal(a.amount));

    //  Encumbrances: approved vendor bills not yet paid in full, per division.
    const encumbrances = await db.$queryRawUnsafe<Array<{ division: string; amount: string }>>(
      `SELECT vb.target_division::text AS division,
              COALESCE(SUM(vb.net_payable_to_vendor - vb.amount_paid), 0)::text AS amount
         FROM public.vendor_bills vb
        WHERE vb.status IN ('OPEN','PARTIALLY_PAID','PENDING_APPROVAL')
          AND vb.bill_date >= $1::date AND vb.bill_date <= $2::date
        GROUP BY vb.target_division`,
      yearStart.toISOString().slice(0, 10), yearEnd.toISOString().slice(0, 10),
    ).catch(() => [] as Array<{ division: string; amount: string }>);
    const encumbranceByDivision = new Map<string, Decimal>();
    for (const e of encumbrances) encumbranceByDivision.set(e.division, toDecimal(e.amount));

    const packLines: BudgetVariancePackLine[] = [];
    const varianceInputs = [...budgetByKey.entries()].map(([key, budget]) => {
      const [glAccountId, division] = key.split('|');
      const gl = glById.get(glAccountId!);
      const actual = actualByKey.get(key) ?? toDecimal(0);
      return {
        glAccountCode: gl?.accountCode ?? '????',
        glAccountName: gl?.name ?? 'Unknown account',
        glAccountType: gl?.accountType ?? 'EXPENSE',
        division: division as 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ',
        budgetNgn: budget,
        actualNgn: actual,
        encumbranceNgn: toDecimal(0),
      };
    });

    //  Spread the division-level encumbrance across that division's lines in
    //  proportion to budget so each line shows a fair share, not a lump.
    const budgetByDivision = new Map<string, Decimal>();
    for (const l of varianceInputs) {
      budgetByDivision.set(l.division, (budgetByDivision.get(l.division) ?? toDecimal(0)).plus(l.budgetNgn));
    }
    for (const l of varianceInputs) {
      const divBudget = budgetByDivision.get(l.division) ?? toDecimal(0);
      const divEncumbrance = encumbranceByDivision.get(l.division) ?? toDecimal(0);
      if (!divBudget.isZero() && !divEncumbrance.isZero()) {
        l.encumbranceNgn = divEncumbrance.times(l.budgetNgn).div(divBudget).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      }
    }

    const variance = computeComprehensiveBudgetVariance(varianceInputs);
    for (const l of variance.lines) {
      packLines.push({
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
        flexVolumeVarianceNgn: l.flexVolumeVarianceNgn === null ? null : l.flexVolumeVarianceNgn.toFixed(2),
        flexSpendingVarianceNgn: l.flexSpendingVarianceNgn === null ? null : l.flexSpendingVarianceNgn.toFixed(2),
      });
    }

    const packVirements: BudgetVariancePackVirement[] = virements.map((v) => ({
      virementRef: v.virementRef,
      fromLabel: v.fromGl ? `${v.fromGl.accountCode} ${v.fromGl.name}` : '—',
      toLabel: v.toGl ? `${v.toGl.accountCode} ${v.toGl.name}` : '—',
      amountNgn: toDecimal(v.amountNgn).toFixed(2),
      status: v.status,
      reason: v.reason,
    }));

    const packOverrides: BudgetVariancePackOverride[] = overrides.map((o) => ({
      glAccountCode: glById.get(o.glAccountId ?? '')?.accountCode ?? '—',
      guardStatus: o.guardStatus,
      enforcementMode: o.enforcementMode,
      requestedAmountNgn: toDecimal(o.requestedAmountNgn).toFixed(2),
      availableBudgetNgn: toDecimal(o.availableBudgetNgn).toFixed(2),
      overrideGranted: o.overrideGranted,
      reason: o.reason,
      createdAt: o.createdAt.toISOString(),
    }));

    const model: EnterpriseBudgetVariancePackModel = {
      budgetCode: header.budgetCode,
      name: header.name,
      fiscalYear: header.fiscalYear,
      divisionScope: header.divisionScope,
      status: header.status,
      versionType: header.versionType,
      planningFxRateUsdNgn: String(header.planningFxRateUsdNgn),
      inflationEscalationPct: String(header.inflationEscalationPct),
      enforcementMode: header.enforcementMode,
      watchUtilizationPct: String(header.watchUtilizationPct),
      issuedAt: new Date().toISOString().slice(0, 10),
      reference: `PLK-BDG-${header.fiscalYear}-${header.budgetCode}`,
      totals: {
        budgetNgn: variance.totals.budgetNgn.toFixed(2),
        actualNgn: variance.totals.actualNgn.toFixed(2),
        encumbranceNgn: variance.totals.encumbranceNgn.toFixed(2),
        availableNgn: variance.totals.availableNgn.toFixed(2),
        varianceNgn: variance.totals.varianceNgn.toFixed(2),
        utilizationPct: variance.totals.utilizationPct === null ? null : variance.totals.utilizationPct.toFixed(1),
      },
      overBudgetLines: variance.overBudgetLines,
      lines: packLines,
      virements: packVirements,
      overrides: packOverrides,
    };

    registerPdfFonts();
    const { renderToBuffer } = await import('@react-pdf/renderer');
    const buffer = await renderToBuffer(<EnterpriseBudgetVariancePackPdf model={model} />);
    const filename = `enterprise-budget-variance-pack-${header.budgetCode}.pdf`;
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('[pdf/enterprise-budget-variance-pack] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}
