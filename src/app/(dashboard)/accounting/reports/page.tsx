import type { Metadata } from 'next';
import Link from 'next/link';

import PageHeader from '@/components/ui/PageHeader';
import ReportExportMenu from '@/components/accounting/ReportExportMenu';
import { AccountingFilterBar } from '@/components/accounting/AccountingShell';
import { requireAccountingOrRedirect } from '@/lib/session';
import { getApAging, getArAging, getBalanceSheet, getIndirectCashFlow, getProfitAndLoss, getTrialBalance, moneyOrDash, type DivisionFilter, type StatementFilters } from '@/services/accounting/financial-statements-engine';
import { DIVISIONS, DIVISION_LABEL } from '@/services/accounting/types';
import { monthEndIso, monthStartIso, dateParam, todayIso } from '@/lib/dates';

export const metadata: Metadata = { title: 'Financial Reports' };

const TABS = [
  { key: 'trial-balance', label: 'Trial Balance' },
  { key: 'profit-loss', label: 'Profit & Loss' },
  { key: 'balance-sheet', label: 'Balance Sheet' },
  { key: 'cash-flow', label: 'Cash Flow' },
  { key: 'ar-aging', label: 'AR Aging' },
  { key: 'ap-aging', label: 'AP Aging' },
] as const;

/**
 * `/accounting/reports` — the seven statutory reports with a shared filter bar
 * (date window, division, comparison mode). Every statement proves its own
 * identity: the trial balance balances, the balance sheet's Assets = L + E, the
 * indirect cash flow's Opening + O + I + F + FX = Closing.
 */
export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; startDate?: string; endDate?: string; division?: string; comparisonMode?: string; showZero?: string }>;
}) {
  await requireAccountingOrRedirect();
  const sp = await searchParams;
  const today = todayIso();
  const tab = TABS.some((t) => t.key === sp.tab) ? sp.tab! : 'trial-balance';
  const startDate = dateParam(sp.startDate, monthStartIso(today));
  const endDate = dateParam(sp.endDate, monthEndIso(today));
  const division = (['ALL_CONSOLIDATED', ...DIVISIONS].includes(sp.division ?? '') ? sp.division : 'ALL_CONSOLIDATED') as DivisionFilter;
  const comparisonMode = (['NONE', 'PRIOR_PERIOD', 'PRIOR_YEAR', 'BUDGET'].includes(sp.comparisonMode ?? '') ? sp.comparisonMode : 'NONE') as StatementFilters['comparisonMode'];
  const showZero = sp.showZero === '1';
  const filters: StatementFilters = { startDate, endDate, division, comparisonMode, showZeroBalanceAccounts: showZero };

  const qs = `startDate=${startDate}&endDate=${endDate}&division=${division}&comparisonMode=${comparisonMode}&showZero=${showZero ? '1' : '0'}`;
  const csvHref = `/api/accounting/export?report=${tab}&${qs}`;
  const pdfHref = `/api/pdf/accounting/${tab === 'profit-loss' ? 'financial-statements-pack' : tab}?${qs}`;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Reports"
        title="Financial Reports"
        description="The statutory statements for the whole company or any division. Every total drills down to the journal lines behind it."
        actions={<ReportExportMenu csvHref={csvHref} pdfHref={pdfHref} />}
      />

      <AccountingFilterBar action="/accounting/reports" startDate={startDate} endDate={endDate} division={division} comparisonMode={comparisonMode} showZero={showZero} extra={<input type="hidden" name="tab" value={tab} />} />

      <nav className="flex flex-wrap gap-1.5" aria-label="Report tabs">
        {TABS.map((t) => {
          const active = tab === t.key;
          return (
            <Link key={t.key} href={`/accounting/reports?tab=${t.key}&${qs}`} className={`inline-flex h-8 items-center rounded-lg px-3 text-[12px] font-semibold transition-colors ${active ? 'bg-[#111C09] text-white' : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
              {t.label}
            </Link>
          );
        })}
      </nav>

      {tab === 'trial-balance' && <TrialBalanceView filters={filters} />}
      {tab === 'profit-loss' && <ProfitLossView filters={filters} />}
      {tab === 'balance-sheet' && <BalanceSheetView filters={filters} />}
      {tab === 'cash-flow' && <CashFlowView filters={filters} />}
      {tab === 'ar-aging' && <AgingView filters={filters} kind="ar" />}
      {tab === 'ap-aging' && <AgingView filters={filters} kind="ap" />}
    </div>
  );
}

// ---------------------------------------------------------------------------

async function TrialBalanceView({ filters }: { filters: StatementFilters }) {
  const report = await getTrialBalance(filters);
  const qs = `startDate=${filters.startDate}&endDate=${filters.endDate}&division=${filters.division}`;
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <header className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
        <h2 className="text-[13px] font-bold text-[#111C09]">Trial Balance · {filters.startDate} → {filters.endDate}</h2>
        <span className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${report.balanced ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red-soft text-cfo-red'}`}>
          {report.balanced ? 'Dr = Cr ✓' : `Out by ₦${report.totals.periodDebit.minus(report.totals.periodCredit).toFixed(2)}`}
        </span>
      </header>
      <div className="overflow-x-auto print:overflow-visible">
        <table className="w-full">
          <thead>
            <tr className="border-b border-slate-200 bg-[#F5F7F4]">
              {['Code', 'Account', 'Opening Dr', 'Opening Cr', 'Period Dr', 'Period Cr', 'Closing Dr', 'Closing Cr'].map((h) => (
                <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${h !== 'Code' && h !== 'Account' ? 'text-right' : 'text-left'}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {report.rows.map((r) => (
              <tr key={r.accountId} className="hover:bg-[#F9FBF8]">
                <td className="px-3 py-1.5 font-mono text-[11.5px] text-[#2C4418]">
                  <Link href={`/accounting/reports/drilldown?accountId=${r.accountId}&${qs}`} className="hover:underline">{r.code}</Link>
                </td>
                <td className="px-3 py-1.5 text-[12px] text-slate-800">{r.name}</td>
                <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">{moneyOrDash(r.openingDebit)}</td>
                <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">{moneyOrDash(r.openingCredit)}</td>
                <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">{moneyOrDash(r.periodDebit)}</td>
                <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">{moneyOrDash(r.periodCredit)}</td>
                <td className="num px-3 py-1.5 text-right text-[11.5px] font-semibold tabular-nums text-slate-900">{moneyOrDash(r.closingDebit)}</td>
                <td className="num px-3 py-1.5 text-right text-[11.5px] font-semibold tabular-nums text-slate-900">{moneyOrDash(r.closingCredit)}</td>
              </tr>
            ))}
            {report.rows.length === 0 && <tr><td colSpan={8} className="px-4 py-10 text-center text-[12.5px] text-slate-400">No posted movements in this window.</td></tr>}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-[#2C4418] bg-[#F5F7F4]">
              <td colSpan={2} className="px-3 py-2 text-[12px] font-bold text-[#2C4418]">Totals</td>
              <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{report.totals.openingDebit.toFixed(2)}</td>
              <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{report.totals.openingCredit.toFixed(2)}</td>
              <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{report.totals.periodDebit.toFixed(2)}</td>
              <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{report.totals.periodCredit.toFixed(2)}</td>
              <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{report.totals.closingDebit.toFixed(2)}</td>
              <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{report.totals.closingCredit.toFixed(2)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

async function ProfitLossView({ filters }: { filters: StatementFilters }) {
  const report = await getProfitAndLoss(filters);
  const qs = `startDate=${filters.startDate}&endDate=${filters.endDate}&division=ALL_CONSOLIDATED`;
  const section = (title: string, rows: typeof report.revenue) => (
    <tbody>
      <tr className="bg-[#F5F7F4]"><td colSpan={7} className="px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.06em] text-[#2C4418]">{title}</td></tr>
      {rows.map((r) => (
        <tr key={r.accountId} className="hover:bg-[#F9FBF8]">
          <td className="px-3 py-1.5 font-mono text-[11.5px] text-[#2C4418]"><Link href={`/accounting/reports/drilldown?accountId=${r.accountId}&${qs}`} className="hover:underline">{r.code}</Link></td>
          <td className="px-3 py-1.5 text-[12px] text-slate-800">{r.name}</td>
          {DIVISIONS.map((d) => <td key={d} className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">{moneyOrDash(r.byDivision[d])}</td>)}
          <td className="num px-3 py-1.5 text-right text-[12px] font-semibold tabular-nums text-slate-900">{moneyOrDash(r.total)}</td>
          <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-500">{r.budget === null ? '—' : moneyOrDash(r.budget)}</td>
        </tr>
      ))}
    </tbody>
  );
  return (
    <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
      <header className="border-b border-slate-200 px-4 py-2.5">
        <h2 className="text-[13px] font-bold text-[#111C09]">Profit &amp; Loss · {filters.startDate} → {filters.endDate}{filters.comparisonMode === 'BUDGET' ? ' · budget vs actual' : ''}</h2>
      </header>
      <div className="overflow-x-auto print:overflow-visible">
        <table className="w-full">
          <thead>
            <tr className="border-b border-slate-200 bg-[#F5F7F4]">
              <th className="px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Code</th>
              <th className="px-3 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Account</th>
              {DIVISIONS.map((d) => <th key={d} className="px-3 py-2 text-right text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{DIVISION_LABEL[d]}</th>)}
              <th className="px-3 py-2 text-right text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Consolidated</th>
              <th className="px-3 py-2 text-right text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Budget</th>
            </tr>
          </thead>
          {section('Revenue', report.revenue)}
          {section('Other income', report.otherIncome)}
          {section('Cost of sales', report.cogs)}
          {section('Operating expenses', report.expenses)}
          {section('Other expenses', report.otherExpenses)}
          <tfoot>
            <tr className="border-t-2 border-[#2C4418] bg-[#F5F7F4]">
              <td colSpan={2} className="px-3 py-2 text-[12px] font-bold text-[#2C4418]">Gross profit</td>
              {DIVISIONS.map((d) => <td key={d} className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">{moneyOrDash(report.totals.grossProfitByDivision[d])}</td>)}
              <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{report.totals.grossProfitTotal.toFixed(2)}</td>
              <td className="num px-3 py-2 text-right text-[12px] tabular-nums text-slate-500">—</td>
            </tr>
            <tr className="bg-[#EFF3ED]">
              <td colSpan={2} className="px-3 py-2 text-[12.5px] font-bold text-[#111C09]">Net profit</td>
              {DIVISIONS.map((d) => <td key={d} className="num px-3 py-2 text-right text-[12.5px] font-bold tabular-nums text-[#111C09]">{moneyOrDash(report.totals.netProfitByDivision[d])}</td>)}
              <td className="num px-3 py-2 text-right text-[12.5px] font-bold tabular-nums text-[#111C09]">₦{report.totals.netProfitTotal.toFixed(2)}</td>
              <td className="num px-3 py-2 text-right text-[12px] font-semibold tabular-nums text-slate-700">₦{report.totals.netProfitBudget.toFixed(2)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {report.monthly.length > 0 && (
        <div className="border-t border-slate-200 px-4 py-3">
          <h3 className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Monthly trend</h3>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
            {report.monthly.map((m) => (
              <div key={m.month} className="rounded-lg border border-slate-200 p-2">
                <p className="text-[10px] font-semibold text-slate-400">{m.month}</p>
                <p className="num text-[12.5px] font-bold tabular-nums text-[#111C09]">₦{m.netProfit.toFixed(2)}</p>
                <p className="text-[10px] text-slate-400">net profit</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

async function BalanceSheetView({ filters }: { filters: StatementFilters }) {
  const report = await getBalanceSheet(filters);
  const qs = `startDate=${filters.startDate}&endDate=${filters.endDate}&division=${filters.division}`;
  const block = (title: string, rows: typeof report.assets, total: string) => (
    <div className="rounded-xl border border-slate-200 bg-white">
      <header className="flex items-center justify-between border-b border-slate-200 bg-[#F5F7F4] px-4 py-2.5">
        <h3 className="text-[12px] font-bold uppercase tracking-[0.06em] text-[#2C4418]">{title}</h3>
        <span className="num text-[12.5px] font-bold tabular-nums text-[#2C4418]">₦{total}</span>
      </header>
      <ul className="divide-y divide-slate-100">
        {rows.map((r) => (
          <li key={r.accountId} className="flex items-center justify-between px-4 py-1.5 text-[12px]">
            <Link href={`/accounting/reports/drilldown?accountId=${r.accountId}&${qs}`} className="text-slate-700 hover:text-[#0C8838] hover:underline"><span className="font-mono text-[11px] text-slate-400">{r.code}</span> {r.name}</Link>
            <span className="num tabular-nums font-semibold text-slate-900">{moneyOrDash(r.balance)}</span>
          </li>
        ))}
        {rows.length === 0 && <li className="px-4 py-3 text-[12px] text-slate-400">No balances.</li>}
      </ul>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between rounded-xl border px-4 py-2.5 bg-white" style={{ borderColor: report.balanced ? '#0C8838' : '#C0392B' }}>
        <span className="text-[12.5px] font-semibold text-slate-700">Balance sheet as at {filters.endDate}</span>
        <span className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${report.balanced ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red-soft text-cfo-red'}`}>
          {report.balanced ? 'Assets = Liabilities + Equity ✓' : `Difference ₦${report.totals.difference.toFixed(2)}`}
        </span>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {block('Assets', report.assets, report.totals.assetsTotal.toFixed(2))}
        <div className="space-y-4">
          {block('Liabilities', report.liabilities, report.totals.liabilitiesTotal.toFixed(2))}
          {block('Equity', [...report.equity, { accountId: 'current-earnings', code: '3120', name: 'Current period earnings (unclosed)', type: 'EQUITY', normalBalance: 'CREDIT' as const, balance: report.totals.currentPeriodEarnings }], report.totals.equityTotal.plus(report.totals.currentPeriodEarnings).toFixed(2))}
        </div>
      </div>
    </div>
  );
}

async function CashFlowView({ filters }: { filters: StatementFilters }) {
  const report = await getIndirectCashFlow(filters);
  const section = (title: string, block: { lines: Array<{ label: string; amount: import('@/lib/money').Decimal }>; total: import('@/lib/money').Decimal }) => (
    <div className="rounded-xl border border-slate-200 bg-white">
      <header className="flex items-center justify-between border-b border-slate-200 bg-[#F5F7F4] px-4 py-2.5">
        <h3 className="text-[12px] font-bold uppercase tracking-[0.06em] text-[#2C4418]">{title}</h3>
        <span className="num text-[12.5px] font-bold tabular-nums text-[#2C4418]">₦{block.total.toFixed(2)}</span>
      </header>
      <ul className="divide-y divide-slate-100">
        {block.lines.map((l, i) => (
          <li key={`${l.label}-${i}`} className="flex items-center justify-between px-4 py-1.5 text-[12px]">
            <span className="text-slate-700">{l.label}</span>
            <span className={`num tabular-nums ${l.amount.lt(0) ? 'text-cfo-red' : 'text-slate-900'}`}>₦{l.amount.toFixed(2)}</span>
          </li>
        ))}
        {block.lines.length === 0 && <li className="px-4 py-3 text-[12px] text-slate-400">No movement.</li>}
      </ul>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between rounded-xl border bg-white px-4 py-2.5" style={{ borderColor: report.identityHolds ? '#0C8838' : '#C0392B' }}>
        <span className="text-[12.5px] font-semibold text-slate-700">Indirect cash flow · {filters.startDate} → {filters.endDate}</span>
        <span className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${report.identityHolds ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red-soft text-cfo-red'}`}>
          {report.identityHolds ? 'Opening + O + I + F + FX = Closing ✓' : 'Identity does not hold'}
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3"><p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Opening cash</p><p className="num mt-1 text-[16px] font-bold tabular-nums text-[#111C09]">₦{report.openingCash.toFixed(2)}</p></div>
        <div className="rounded-xl border border-slate-200 bg-white p-3"><p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Net increase</p><p className="num mt-1 text-[16px] font-bold tabular-nums text-[#111C09]">₦{report.netIncrease.toFixed(2)}</p></div>
        <div className="rounded-xl border border-[#2C4418]/30 bg-[#EFF3ED] p-3"><p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Closing cash</p><p className="num mt-1 text-[16px] font-bold tabular-nums text-[#2C4418]">₦{report.closingCash.toFixed(2)}</p></div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {section('Operating activities', report.operating)}
        <div className="space-y-4">
          {section('Investing activities', report.investing)}
          {section('Financing activities', report.financing)}
          <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-[12px] flex items-center justify-between">
            <span className="text-slate-700">FX effect</span>
            <span className="num font-semibold tabular-nums text-slate-900">₦{report.fxEffect.toFixed(2)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

async function AgingView({ filters, kind }: { filters: StatementFilters; kind: 'ar' | 'ap' }) {
  const report = kind === 'ar' ? await getArAging(filters) : await getApAging(filters);
  const bucketLabels: Array<{ key: keyof typeof report.buckets; label: string }> = [
    { key: 'CURRENT', label: 'Current' }, { key: '1_30', label: '1–30 days' }, { key: '31_60', label: '31–60 days' }, { key: '61_90', label: '61–90 days' }, { key: 'OVER_90', label: '90+ days' },
  ];
  return (
    <div className="space-y-4">
      <section className="grid gap-3 sm:grid-cols-6">
        {bucketLabels.map((b) => (
          <div key={b.key} className="rounded-xl border border-slate-200 bg-white p-3">
            <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">{b.label}</p>
            <p className="num mt-1 text-[14px] font-bold tabular-nums text-[#111C09]">₦{report.buckets[b.key].toFixed(2)}</p>
          </div>
        ))}
        <div className="rounded-xl border border-[#2C4418]/30 bg-[#EFF3ED] p-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Total</p>
          <p className="num mt-1 text-[14px] font-bold tabular-nums text-[#2C4418]">₦{report.total.toFixed(2)}</p>
        </div>
      </section>
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="border-b border-slate-200 px-4 py-2.5"><h2 className="text-[13px] font-bold text-[#111C09]">{kind === 'ar' ? 'Accounts receivable' : 'Accounts payable'} aging as at {report.asOf}</h2></header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Party', 'Document', 'Date', 'Due', 'Days overdue', 'Outstanding', 'Bucket'].map((h) => (
                  <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Days overdue', 'Outstanding'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {report.rows.map((r) => (
                <tr key={r.documentId} className="hover:bg-[#F9FBF8]">
                  <td className="px-3 py-1.5 text-[12px] text-slate-800">{r.partyName}</td>
                  <td className="px-3 py-1.5 font-mono text-[11.5px] text-[#2C4418]">{r.documentRef}</td>
                  <td className="px-3 py-1.5 text-[11.5px] tabular-nums text-slate-500">{r.documentDate.toISOString().slice(0, 10)}</td>
                  <td className="px-3 py-1.5 text-[11.5px] tabular-nums text-slate-500">{r.dueDate.toISOString().slice(0, 10)}</td>
                  <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-600">{r.daysOverdue}</td>
                  <td className="num px-3 py-1.5 text-right text-[12px] font-semibold tabular-nums text-slate-900">₦{r.outstanding.toFixed(2)}</td>
                  <td className="px-3 py-1.5 text-[11px] text-slate-500">{r.bucket.replaceAll('_', ' ')}</td>
                </tr>
              ))}
              {report.rows.length === 0 && <tr><td colSpan={7} className="px-4 py-10 text-center text-[12.5px] text-slate-400">Nothing outstanding.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
