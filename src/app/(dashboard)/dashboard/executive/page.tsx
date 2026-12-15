import type { Metadata } from 'next';
import Link from 'next/link';
import AccountingExceptionsGrid from '@/components/cfo/AccountingExceptionsGrid';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import { runQuery } from '@/lib/data-result';
import { moneyNGN } from '@/lib/money';
import { parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { getControlCenterData } from '@/lib/queries/control-center';
import { requireFinanceOrRedirect } from '@/lib/session';

export const metadata: Metadata = { title: 'Executive Dashboard' };

/** Uses the same accounting data and fail-safe boundary as the control center. */
export default async function ExecutiveDashboard({ searchParams }: {
  searchParams: Promise<{ season?: string; year?: string }>;
}) {
  await requireFinanceOrRedirect();
  const params = await searchParams;
  const season = parseSeason(params.season);
  const year = parseYear(params.year);
  const period = resolvePeriod(season, year);
  const result = await runQuery(() => getControlCenterData(season, year), 'ExecutiveDashboard');

  return <div className="space-y-5">
    <header className="rounded-2xl bg-[#0b1220] p-5 text-white sm:p-7 print:rounded-none print:border print:border-slate-900 print:bg-white print:text-black">
      <p className="text-xs font-bold uppercase tracking-widest text-emerald-300 print:text-black">Pluck Agro Allied Limited</p>
      <div className="mt-2 flex flex-wrap items-end justify-between gap-4">
        <div><h1 className="text-2xl font-bold">Executive Dashboard</h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-200 print:text-black">{period.label} · Asset-backed valuation and financial controls · NGN reporting</p></div>
        <PeriodFilterBar season={season} year={year} years={yearOptions(new Date().getUTCFullYear(), 2023)} />
      </div>
    </header>
    {!result.ok ? <FinancialFailSafe source="The Executive Dashboard" detail={result.error} onRetryHref={`/dashboard/executive?season=${season}&year=${year}`} /> : <>
      <section aria-label="Executive indicators" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5 print:grid-cols-2">
        {[
          { label: 'Asset-backed enterprise value', value: result.data.valuation.enterpriseValueNgn, description: 'Total assets less total liabilities' },
          { label: 'Cash and equivalents', value: result.data.balanceSheet.cashNgn, description: 'Bank balances at reporting date' },
          { label: 'Trade receivables', value: result.data.balanceSheet.tradeReceivablesNgn, description: 'Outstanding customer positions' },
          { label: 'Total inventories', value: result.data.balanceSheet.totalInventoriesNgn, description: 'Inventory valuation at reporting date' },
          { label: 'Total payables', value: result.data.balanceSheet.totalPayablesNgn, description: 'Corporate and trade obligations' },
        ].map(card => <article key={card.label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm print:break-inside-avoid print:shadow-none">
          <h2 className="text-xs font-semibold text-slate-600">{card.label}</h2>
          <p className="mt-3 break-words text-xl font-bold tabular-nums text-slate-950">{moneyNGN(card.value)}</p>
          <p className="mt-2 text-xs text-slate-600">{card.description}</p>
        </article>)}
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700 print:break-inside-avoid">
        <h2 className="font-bold text-slate-950">Valuation bridge</h2>
        <p className="mt-2 tabular-nums">Assets {moneyNGN(result.data.valuation.totalAssetsNgn)} − liabilities {moneyNGN(result.data.valuation.totalLiabilitiesNgn)} = {moneyNGN(result.data.valuation.enterpriseValueNgn)}</p>
        <p className="mt-1">Bridge check: {result.data.valuation.ties ? 'ties' : 'variance detected'} · residual {moneyNGN(result.data.valuation.residualNgn)}</p>
        <p className="mt-2 text-xs">Closing FX rate: {result.data.fx.closing} NGN per USD · {result.data.fx.closingDate}. Figures are subject to independent reconciliation.</p>
      </section>
      <AccountingExceptionsGrid exceptions={result.data.exceptions} />
      <nav aria-label="Executive drill-down" className="flex flex-wrap gap-2 print:hidden">
        <Link href={`/?season=${season}&year=${year}`} className="rounded-lg bg-slate-900 px-4 py-3 text-sm font-semibold text-white">Open CFO control center</Link>
        <Link href="/dashboard/liquidity" className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900">Liquidity</Link>
        <Link href="/reports/management" className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm font-semibold text-slate-900">Management report</Link>
      </nav>
    </>}
  </div>;
}
