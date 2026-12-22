import type { Metadata } from 'next';
import Link from 'next/link';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import { ApproveBudgetForm, NewBudgetDrawer, type GlAccountOption } from '@/components/accounting/AccountingDrawers';
import { requireAccountingOrRedirect, sessionCan } from '@/lib/session';
import { db } from '@/lib/db';
import { toDecimal } from '@/lib/money';

export const metadata: Metadata = { title: 'Budgets' };
export const maxDuration = 30;

/**
 * `/accounting/budgets` — the enterprise budget hub.
 *
 * Lists every budget header grouped by fiscal year: reference, version type
 * (baseline / reforecast), scope, status, its live (revised) total and the
 * link into the five-tab workbench at `/accounting/budgets/[id]`. An approved
 * budget drives the P&L budget-vs-actual column and the pre-spend guard.
 *
 * The ACCOUNTANT drafts; the CFO/Director approves. The page is read-only to
 * the accountant beyond drafting.
 */
export default async function BudgetsPage() {
  const session = await requireAccountingOrRedirect();
  const canApprove = sessionCan(session, 'accounting.approve');

  const [accounts, periods, budgets] = await Promise.all([
    db.glAccount.findMany({ where: { isActive: true }, orderBy: { accountCode: 'asc' }, select: { id: true, accountCode: true, name: true, accountType: true, isControlAccount: true } }),
    db.fiscalPeriod.findMany({ orderBy: { periodCode: 'asc' }, take: 24, select: { id: true, periodCode: true, name: true } }),
    db.budgetHeader.findMany({
      orderBy: [{ fiscalYear: 'desc' }, { createdAt: 'desc' }],
      take: 60,
      include: { _count: { select: { lines: true, virements: true, operationalDrivers: true } } },
    }),
  ]);

  //  Sum the live (revised) amount for each header — one query for all lines.
  const totals = await db.$queryRawUnsafe<Array<{ budget_header_id: string; total: string }>>(
    `SELECT budget_header_id::text AS budget_header_id,
            COALESCE(SUM(CASE WHEN revised_amount_ngn = 0 AND budget_amount_ngn <> 0 THEN budget_amount_ngn ELSE revised_amount_ngn END), 0)::text AS total
       FROM public.budget_lines GROUP BY budget_header_id`,
  ).catch(() => [] as Array<{ budget_header_id: string; total: string }>);
  const totalByHeader = new Map(totals.map((t) => [t.budget_header_id, toDecimal(t.total)]));

  const accountsList: GlAccountOption[] = accounts.map((a) => ({ id: a.id, accountCode: a.accountCode, name: a.name, accountType: a.accountType, isControlAccount: a.isControlAccount }));

  const byYear = new Map<number, typeof budgets>();
  for (const b of budgets) {
    const list = byYear.get(b.fiscalYear) ?? [];
    list.push(b);
    byYear.set(b.fiscalYear, list);
  }
  const years = [...byYear.keys()].sort((a, b) => b - a);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Planning"
        title="Budgets"
        description="Divisional budgets by account and period, with versioning (baseline / reforecast), virements, the pre-spend guard and budget-implied executive targets. An approved budget drives the P&L budget-vs-actual column."
        primaryAction={<NewBudgetDrawer accounts={accountsList} periods={periods} />}
      />

      {years.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-[13px] text-slate-500">No budgets yet. Draft the first one above.</div>
      )}

      {years.map((year) => (
        <Section key={year} title={`FY${year}`} description={`${byYear.get(year)!.length} budget header${byYear.get(year)!.length === 1 ? '' : 's'}`}>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                  {['Reference', 'Name', 'Scope', 'Version', 'Status', 'Lines', 'Live budget', ''].map((h) => (
                    <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${h === 'Live budget' ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {byYear.get(year)!.map((b) => {
                  const total = totalByHeader.get(b.id) ?? toDecimal(0);
                  return (
                    <tr key={b.id} className="hover:bg-[#F5F7F4]/60">
                      <td className="px-3 py-2 font-mono text-[11.5px] font-bold text-[#2C4418]">
                        <Link href={`/accounting/budgets/${b.id}`} className="hover:underline">{b.budgetCode}</Link>
                      </td>
                      <td className="px-3 py-2 text-[12px] font-semibold text-[#111C09]">
                        <Link href={`/accounting/budgets/${b.id}`} className="hover:underline">{b.name}</Link>
                      </td>
                      <td className="px-3 py-2 text-[11px] text-slate-500">{b.divisionScope ? b.divisionScope.replaceAll('_', ' ') : 'All divisions'}</td>
                      <td className="px-3 py-2 text-[11px] text-slate-500">{b.versionType}</td>
                      <td className="px-3 py-2"><Pill status={b.status} /></td>
                      <td className="px-3 py-2 text-[11px] tabular-nums text-slate-500">{b._count.lines}</td>
                      <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{total.toFixed(2)}</td>
                      <td className="px-3 py-2 text-right">
                        <div className="flex items-center justify-end gap-2">
                          {canApprove && (b.status === 'DRAFT' || b.status === 'PENDING_APPROVAL') && <ApproveBudgetForm budgetHeaderId={b.id} />}
                          <Link href={`/accounting/budgets/${b.id}`} className="rounded-md border border-slate-200 px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50">Open</Link>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Section>
      ))}
    </div>
  );
}
