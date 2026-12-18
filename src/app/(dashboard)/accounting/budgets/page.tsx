import type { Metadata } from 'next';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import { ApproveBudgetForm, NewBudgetDrawer, type GlAccountOption } from '@/components/accounting/AccountingDrawers';
import { requireAccountingOrRedirect, sessionCan } from '@/lib/session';
import { db } from '@/lib/db';
import { toDecimal } from '@/lib/money';

export const metadata: Metadata = { title: 'Budgets' };

/**
 * `/accounting/budgets` — divisional budgets.
 *
 * A budget header carries per-account, per-period budget lines (each tagged to
 * a division). The ACCOUNTANT drafts; the CFO or Director approves. An approved
 * budget feeds the P&L report's budget-vs-actual comparison.
 */
export default async function BudgetsPage() {
  const session = await requireAccountingOrRedirect();
  const canApprove = sessionCan(session, 'accounting.approve');

  const [accounts, periods, budgets] = await Promise.all([
    db.glAccount.findMany({ where: { isActive: true }, orderBy: { accountCode: 'asc' }, select: { id: true, accountCode: true, name: true, accountType: true, isControlAccount: true } }),
    db.fiscalPeriod.findMany({ orderBy: { periodCode: 'asc' }, take: 24, select: { id: true, periodCode: true, name: true } }),
    db.budgetHeader.findMany({
      orderBy: [{ fiscalYear: 'desc' }, { createdAt: 'desc' }],
      take: 30,
      include: { lines: { include: { glAccount: { select: { accountCode: true, name: true } }, fiscalPeriod: { select: { periodCode: true } } } } },
    }),
  ]);

  const accountsList: GlAccountOption[] = accounts.map((a) => ({ id: a.id, accountCode: a.accountCode, name: a.name, accountType: a.accountType, isControlAccount: a.isControlAccount }));

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Planning"
        title="Budgets"
        description="Divisional budgets by account and period. An approved budget drives the budget-vs-actual column on the Profit & Loss report."
        primaryAction={<NewBudgetDrawer accounts={accountsList} periods={periods} />}
      />

      <section className="space-y-4">
        {budgets.map((b) => {
          const total = b.lines.reduce((s, l) => s.plus(toDecimal(l.budgetAmountNgn)), toDecimal(0));
          return (
            <article key={b.id} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-mono text-[12px] font-bold text-[#2C4418]">{b.budgetCode}</span>
                  <span className="text-[13px] font-semibold text-[#111C09]">{b.name}</span>
                  <span className="rounded bg-[#EFF3ED] px-1.5 py-0.5 text-[10px] font-semibold text-[#2C4418]">FY{b.fiscalYear}</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">{b.divisionScope ? b.divisionScope.replaceAll('_', ' ') : 'All divisions'}</span>
                  <Pill status={b.status} />
                </div>
                <div className="flex items-center gap-2">
                  <span className="num text-[13px] font-bold tabular-nums text-[#2C4418]">₦{total.toFixed(2)}</span>
                  {canApprove && b.status === 'DRAFT' && <ApproveBudgetForm budgetHeaderId={b.id} />}
                </div>
              </header>
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full">
                  <thead>
                    <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                      {['Account', 'Period', 'Division', 'Budget (₦)'].map((h) => (
                        <th key={h} className={`px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${h.includes('Budget') ? 'text-right' : 'text-left'}`}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {b.lines.slice(0, 30).map((l) => (
                      <tr key={l.id}>
                        <td className="px-4 py-1.5 text-[12px] text-slate-800"><span className="font-mono text-[11px] text-slate-500">{l.glAccount.accountCode}</span> · {l.glAccount.name}</td>
                        <td className="px-4 py-1.5 text-[11.5px] tabular-nums text-slate-500">{l.fiscalPeriod.periodCode}</td>
                        <td className="px-4 py-1.5 text-[11.5px] text-slate-500">{l.division.replaceAll('_', ' ')}</td>
                        <td className="num px-4 py-1.5 text-right text-[12px] font-semibold tabular-nums text-slate-900">₦{toDecimal(l.budgetAmountNgn).toFixed(2)}</td>
                      </tr>
                    ))}
                    {b.lines.length === 0 && <tr><td colSpan={4} className="px-4 py-6 text-center text-[12px] text-slate-400">No budget lines.</td></tr>}
                  </tbody>
                </table>
              </div>
              {b.lines.length > 30 && <p className="border-t border-slate-100 px-4 py-2 text-[11.5px] text-slate-400">+ {b.lines.length - 30} more lines.</p>}
            </article>
          );
        })}
        {budgets.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-[13px] text-slate-500">No budgets yet. Draft the first one above.</div>
        )}
      </section>
    </div>
  );
}
