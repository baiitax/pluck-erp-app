import type { Metadata } from 'next';
import Link from 'next/link';

import PageHeader, { PrimaryAction } from '@/components/ui/PageHeader';
import { NewGlAccountDrawer, type GlAccountOption } from '@/components/accounting/AccountingDrawers';
import ReportExportMenu from '@/components/accounting/ReportExportMenu';
import { requireAccountingOrRedirect } from '@/lib/session';
import { db } from '@/lib/db';
import { toDecimal } from '@/lib/money';
import { POSTED_STATUSES } from '@/services/accounting/financial-statements-engine';
import { ACCOUNT_TYPE_LABEL, presentationGroup } from '@/services/accounting/codes';
import { todayIso, monthStartIso } from '@/lib/dates';

export const metadata: Metadata = { title: 'Chart of Accounts' };

/**
 * `/accounting/chart-of-accounts` — the company-wide IFRS chart.
 *
 * Grouped by presentation group (Cash, Receivables, Inventories, Biological
 * Assets, PP&E, Payables, Tax, Equity, Revenue, Cost of Sales, Expenses).
 * Each row carries its closing debit-side balance to date and links to its own
 * register. Seeded accounts are system-locked — no edit controls are rendered.
 */
export default async function ChartOfAccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ showZero?: string; division?: string }>;
}) {
  await requireAccountingOrRedirect();
  const sp = await searchParams;
  const showZero = sp.showZero === '1';
  const divisionFilter = sp.division && ['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'].includes(sp.division) ? sp.division : null;

  const today = todayIso();
  const accounts = await db.glAccount.findMany({
    where: { ...(divisionFilter ? { division: divisionFilter as never } : {}) },
    orderBy: [{ accountCode: 'asc' }],
    select: {
      id: true, accountCode: true, name: true, accountType: true, division: true,
      normalBalance: true, isControlAccount: true, isSystemLocked: true, isActive: true, detailType: true,
    },
  });

  const lines = await db.journalLine.findMany({
    where: { journalEntry: { approvalStatus: { in: [...POSTED_STATUSES] }, entryDate: { lte: new Date(today) } } },
    select: { glAccountId: true, debitNgn: true, creditNgn: true },
  });
  const byAccount = new Map<string, { debit: ReturnType<typeof toDecimal>; credit: ReturnType<typeof toDecimal> }>();
  for (const l of lines) {
    const cur = byAccount.get(l.glAccountId) ?? { debit: toDecimal(0), credit: toDecimal(0) };
    cur.debit = cur.debit.plus(toDecimal(l.debitNgn));
    cur.credit = cur.credit.plus(toDecimal(l.creditNgn));
    byAccount.set(l.glAccountId, cur);
  }

  const rows = accounts.map((a) => {
    const sums = byAccount.get(a.id) ?? { debit: toDecimal(0), credit: toDecimal(0) };
    const signed = a.normalBalance === 'DEBIT' ? sums.debit.minus(sums.credit) : sums.credit.minus(sums.debit);
    return { ...a, balance: signed, group: presentationGroup(a.accountCode, a.accountType) };
  }).filter((r) => showZero || !r.balance.isZero() || r.isControlAccount);

  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!groups.has(r.group)) groups.set(r.group, []);
    groups.get(r.group)!.push(r);
  }
  const groupOrder = ['Cash & Cash Equivalents', 'Trade & Other Receivables', 'Inventories', 'Biological Assets', 'Property, Plant & Equipment', 'Long-Term Investments', 'Trade & Other Payables', 'Borrowings & Sukuk', 'Statutory & Tax Payables', 'Accruals', 'Shareholders’ Equity', 'Revenue', 'Other Income', 'Cost of Sales', 'Operating Expenses', 'Administrative Expenses', 'Other Expenses', 'Less: Accumulated Depreciation', 'Other Assets', 'Other Liabilities'];
  const orderedGroups = [...groups.keys()].sort((a, b) => {
    const ia = groupOrder.indexOf(a); const ib = groupOrder.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });

  const optionList: GlAccountOption[] = accounts.map((a) => ({ id: a.id, accountCode: a.accountCode, name: a.name, accountType: a.accountType, isControlAccount: a.isControlAccount }));

  const csvHref = `/api/accounting/export?report=chart-of-accounts${divisionFilter ? `&division=${divisionFilter}` : ''}`;
  const pdfHref = `/api/pdf/accounting/chart-of-accounts?division=${divisionFilter ?? 'ALL_CONSOLIDATED'}`;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Master data"
        title="Chart of Accounts"
        description="The single IFRS chart for Agro Export, the Poultry Farm and Corporate HQ. Auto-generated from the ledger — never typed by hand. Control accounts are flagged and may only be posted by sub-ledger engines."
        actions={
          <>
            <ReportExportMenu csvHref={csvHref} pdfHref={pdfHref} />
            <Link href={divisionFilter ? '/accounting/chart-of-accounts' : '/accounting/chart-of-accounts?division=POULTRY_FARM'} className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">
              {divisionFilter ? 'All divisions' : 'Poultry accounts only'}
            </Link>
            <Link href={showZero ? '/accounting/chart-of-accounts' : '/accounting/chart-of-accounts?showZero=1'} className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">
              {showZero ? 'Hide zero balances' : 'Show zero balances'}
            </Link>
          </>
        }
        primaryAction={<div className="flex gap-2"><NewGlAccountDrawer /></div>}
      />

      <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-500">
        <span className="inline-flex items-center gap-1.5 rounded-md bg-[#EFF3ED] px-2 py-0.5 font-semibold text-[#2C4418]">CONTROL</span>
        <span>sub-ledger control account — manual postings need a CFO/DIRECTOR override</span>
        <span className="ml-3 inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-600">LOCKED</span>
        <span>seeded account — code and type cannot change</span>
      </div>

      {orderedGroups.map((group) => {
        const groupRows = groups.get(group)!;
        const groupTotal = groupRows.reduce((s, r) => s.plus(r.balance), toDecimal(0));
        return (
          <section key={group} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
            <header className="flex items-center justify-between border-b border-slate-200 bg-[#F5F7F4] px-4 py-2.5">
              <h2 className="text-[12px] font-bold uppercase tracking-[0.06em] text-[#2C4418]">{group}</h2>
              <span className="num text-[12px] font-bold tabular-nums text-[#2C4418]">₦{groupTotal.toFixed(2)}</span>
            </header>
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-200">
                    {['Code', 'Account', 'Type', 'Division', 'Detail type', 'Flags', 'Closing balance', ''].map((h) => (
                      <th key={h} className="px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {groupRows.map((r) => (
                    <tr key={r.id} className={`hover:bg-[#F9FBF8] ${r.isActive ? '' : 'opacity-50'}`}>
                      <td className="px-4 py-2 font-mono text-[11.5px] font-semibold text-[#2C4418]">{r.accountCode}</td>
                      <td className="px-4 py-2 text-[12.5px] text-slate-800">{r.name}</td>
                      <td className="px-4 py-2 text-[11.5px] text-slate-500">{ACCOUNT_TYPE_LABEL[r.accountType] ?? r.accountType}</td>
                      <td className="px-4 py-2 text-[11.5px] text-slate-500">{r.division.replaceAll('_', ' ')}</td>
                      <td className="px-4 py-2 text-[11.5px] text-slate-500">{r.detailType}</td>
                      <td className="px-4 py-2">
                        <div className="flex gap-1">
                          {r.isControlAccount && <span className="rounded bg-[#EFF3ED] px-1.5 py-0.5 text-[9.5px] font-bold text-[#2C4418]">CONTROL</span>}
                          {r.isSystemLocked && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9.5px] font-bold text-slate-600">LOCKED</span>}
                        </div>
                      </td>
                      <td className={`num px-4 py-2 text-right text-[12.5px] font-semibold tabular-nums ${r.balance.lt(0) ? 'text-cfo-red' : 'text-slate-900'}`}>₦{r.balance.toFixed(2)}</td>
                      <td className="px-4 py-2 text-right">
                        <Link href={`/accounting/chart-of-accounts/${r.id}/register`} className="text-[11.5px] font-semibold text-[#0C8838] hover:underline">Register →</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}

      {orderedGroups.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-[13px] text-slate-500">No accounts match this filter.</p>
        </div>
      )}
    </div>
  );
}
