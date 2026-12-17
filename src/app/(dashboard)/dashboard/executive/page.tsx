import type { Metadata } from 'next';
import Link from 'next/link';
import { LuArrowRight, LuArrowUpRight, LuChartNoAxesCombined, LuLandmark, LuLayers3, LuScale, LuWallet } from 'react-icons/lu';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import ExecutiveAccountingSchedules from '@/components/cfo/ExecutiveAccountingSchedules';
import { hasIncompleteBankEvidence } from '@/lib/executive-accounting';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import DivisionSegmentedControl, { type DivisionView } from '@/components/cfo/DivisionSegmentedControl';
import FarmDivisionBand from '@/components/cfo/FarmDivisionBand';
import FarmValuationCard from '@/components/cfo/FarmValuationCard';
import { runQuery } from '@/lib/data-result';
import { Decimal, kgFormat, moneyNGN, toDecimal } from '@/lib/money';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { getControlCenterDataResilient, type ControlCenterData } from '@/lib/queries/control-center';
import { requireFinanceOrRedirect } from '@/lib/session';
import { getExecutiveActions, type ExecutiveAction } from '@/services/executive-actions';

export const metadata: Metadata = { title: 'Executive Dashboard' };

/**
 * The control center runs ~48 statements across six engines. A cold Neon
 * compute can add a few seconds, so the route gets headroom rather than being
 * cut off mid-render (which the user would see as a failed page, not a slow one).
 */
export const maxDuration = 30;

const card = 'min-w-0 rounded-2xl border border-slate-200 bg-white shadow-[0_2px_14px_rgba(15,23,42,0.04)] print:break-inside-avoid print:rounded-none print:border-slate-400 print:shadow-none';
const money = (value: string) => moneyNGN(value, { code: false });

export default async function ExecutiveDashboard({ searchParams }: { searchParams: Promise<{ season?: string; year?: string; division?: string }> }) {
  await requireFinanceOrRedirect();
  const params = await searchParams;
  const division: DivisionView = params.division === 'POULTRY_FARM' ? 'POULTRY_FARM' : params.division === 'AGRO_EXPORT' ? 'AGRO_EXPORT' : 'CONSOLIDATED';
  const season = parseSeason(params.season);
  const year = parseYear(params.year, defaultYearFor(season));
  const period = resolvePeriod(season, year);
  const [result, actions] = await Promise.all([
    runQuery(() => getControlCenterDataResilient(season, year), 'ExecutiveDashboard'),
    getExecutiveActions(),
  ]);
  return <div className="space-y-5 text-slate-900">
    <header className="obsidian overflow-hidden rounded-2xl print:rounded-none print:border print:border-slate-400 print:bg-white print:text-black">
      <div className="grid gap-5 p-5 sm:p-7 xl:grid-cols-[1fr_auto] xl:items-end">
        <div><div className="flex flex-wrap items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-[#00BC60] print:text-black"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_0_3px_rgba(52,211,153,0.18)] print:hidden" />Pluck Agro Allied Limited <span className="text-white/40 print:text-black">/</span> Executive intelligence</div>
          <h1 className="mt-3 text-2xl font-semibold tracking-[-0.02em] sm:text-[28px]">Decision overview</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-300 print:text-black">Financial position, operating performance and the decisions requiring attention — in one place.</p>
          <p className="num mt-4 text-[11px] font-medium tracking-[0.02em] text-[#00BC60] print:text-black">{period.label} <span className="mx-2 text-white/40">·</span> NGN reporting <span className="mx-2 text-white/40">·</span> Director / CFO</p>
        </div>
        <div className="flex flex-col items-end gap-2 print:hidden">
          <DivisionSegmentedControl value={division} />
          <div className="rounded-xl bg-white p-1.5 shadow-sm"><PeriodFilterBar season={season} year={year} years={yearOptions(new Date().getUTCFullYear(), 2023)} /></div>
        </div>
      </div>
      <div className="num flex flex-wrap gap-x-6 gap-y-2 border-t border-white/10 bg-white/[0.04] px-5 py-2.5 text-[11px] text-slate-300 sm:px-7 print:border-slate-300 print:text-black">
        <span>Period: {period.start.toISOString().slice(0, 10)} to {period.lastDay.toISOString().slice(0, 10)}</span>
        <span>Reporting date: {period.reportingDate.toISOString().slice(0, 10)}</span>
        <span>Source: ERP financial engines</span>
      </div>
    </header>
    <div role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-5 text-amber-950"><strong>Decision-use caution:</strong> Independent reconciliation is outstanding. Existing source engines use different date cutoffs for some balances and period movements; figures are not a certified statement. Confirm cash snapshots, FX dates and ledger completeness before acting.</div>
    {division === 'POULTRY_FARM' && result.ok && <FarmDivisionBand data={result.data} season={season} year={year} href="/finance/farm-house" />}
    {result.ok && <FarmValuationCard data={result.data} season={season} year={year} href="/finance/farm-house" />}
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#DDE3DA] bg-white px-4 py-2.5 print:hidden">
      <p className="text-[11.5px] text-[#5F6B57]">
        Poultry division master data and farm records — create, edit and retire from the Director dashboard.
      </p>
      <Link href="/dashboard/executive/farm-records" className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[#0C8838] px-3 text-[11.5px] font-bold text-white hover:bg-[#0A6B2C]">
        Open Farm Records (CRUD) <LuArrowRight aria-hidden />
      </Link>
    </div>
    {!result.ok ? <FinancialFailSafe
      source="The Executive Dashboard"
      detail={result.code ? `Reference ${result.code} — ${result.error}` : result.error}
      onRetryHref={`/dashboard/executive?season=${season}&year=${year}`}
    /> : <ExecutiveContent data={result.data} actions={actions} season={season} year={year} />}
  </div>;
}

function ExecutiveContent({ data, actions, season, year }: { data: ControlCenterData; actions: ExecutiveAction[]; season: string; year: number }) {
  const cashIncomplete = hasIncompleteBankEvidence(data.banks, data.period.reportingDate);
  const pendingUnavailable = actions.some(a => a.count === null);
  const pending = actions.reduce((sum, a) => sum + (a.count ?? 0), 0);
  const indicators = [
    { label: 'Book net assets', value: cashIncomplete ? 'Unavailable' : money(data.valuation.enterpriseValueNgn), detail: 'Assets less liabilities', icon: LuScale, href: '/' },
    { label: 'Cash & equivalents', value: cashIncomplete ? 'Unavailable' : money(data.balanceSheet.cashNgn), detail: 'Bank closing balances', icon: LuWallet, href: '/treasury/banks' },
    { label: 'Trade receivables', value: money(data.balanceSheet.tradeReceivablesNgn), detail: 'Outstanding customer positions', icon: LuArrowUpRight, href: '/sales/customer-payments' },
    {
      label: 'Inventory valuation',
      value: money(data.balanceSheet.totalInventoriesNgn),
      // A season that closed with a physical count holds zero stock — say so,
      // otherwise ₦0.00 reads like a failed query.
      detail: data.balanceSheet.inventoryClosingNote ?? 'Raw, clean and by-product',
      icon: LuLayers3,
      href: '/dashboard/stock',
    },
    // The card leads with the CURRENT corporate payable balance: what is still
    // unpaid today, read from the settlement record at today's date. The
    // reporting-date balance (which includes the portion settled since the
    // period end) and trade creditors are stated in the detail line so the
    // card still reconciles to the balance sheet.
    {
      label: 'Payables',
      value: money(data.payableTotals.corporateTodayNgn),
      detail: `Corporate payables outstanding today, ${data.period.today} · reporting-date balance ${money(data.payableTotals.corporateNgn)} · trade creditors ${money(data.payableTotals.tradeCreditorNgn)}`,
      icon: LuLandmark,
      href: '/finance/payables',
    },
  ];
  const maxRevenue = data.monthly.reduce((max, row) => Decimal.max(max, toDecimal(row.revenueNgn).abs()), new Decimal(0));
  const hasRawInput = toDecimal(data.chain.rawProcessedKg).gt(0);
  return <>
    {cashIncomplete && <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"><strong>Bank evidence incomplete or outside the reporting date.</strong> One or more active accounts has no eligible closing snapshot, or there are no active accounts. Cash-dependent indicators are withheld; verify bank records before relying on valuation.</div>}
    <section aria-label="Executive indicators" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {indicators.map(item => <article key={item.label} className={`${card} p-4`}><div className="flex items-start justify-between gap-2"><p className="text-xs font-semibold text-slate-600">{item.label}</p><span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-800"><item.icon size={17} aria-hidden /></span></div><p className="mt-4 break-words text-xl font-bold tracking-tight tabular-nums text-slate-950">{item.value}</p><p className="mt-1 text-xs text-slate-500">{item.detail}</p><Link href={item.href} className="mt-4 inline-flex min-h-10 items-center gap-1 text-xs font-bold text-emerald-800 print:hidden">Review details <LuArrowRight aria-hidden /></Link></article>)}
    </section>
    <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(320px,0.85fr)]">
      <section className={`${card} p-5`}><div className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-700">Performance</p><h2 className="mt-1 text-lg font-bold tracking-tight">Revenue &amp; gross profit</h2><p className="mt-1 text-xs leading-5 text-slate-500">Selected-period activity · NGN · monthly totals from the valuation engine</p></div><LuChartNoAxesCombined className="text-emerald-700" size={20} aria-hidden /></div>
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">{[{ label: 'Net export revenue', value: data.pnl.netExportRevenueNgn }, { label: 'Cost of goods sold', value: data.pnl.cogsNgn }, { label: 'Gross profit', value: data.pnl.grossProfitNgn }].map(v => <div key={v.label} className="rounded-xl bg-slate-50 p-3"><p className="text-xs text-slate-600">{v.label}</p><p className="mt-1 break-words text-base font-bold tabular-nums">{money(v.value)}</p></div>)}</div>
        <div className="mt-5 space-y-2" aria-label="Monthly net export revenue"><p className="text-xs font-semibold text-slate-600">Monthly net export revenue</p>{data.monthly.length === 0 ? <p className="text-sm text-slate-500">No monthly records for this period.</p> : data.monthly.map(row => {
          const val = toDecimal(row.revenueNgn); const width = maxRevenue.isZero() ? '0' : val.abs().div(maxRevenue).times(100).toDecimalPlaces(2).toFixed(2);
          return <div key={row.month} className="grid grid-cols-[54px_minmax(0,1fr)_auto] items-center gap-2 text-xs"><span className="text-slate-600">{row.label}</span><span className="h-2 overflow-hidden rounded-full bg-slate-100"><span className={`block h-full rounded-full ${val.isNegative() ? 'bg-rose-500' : 'bg-emerald-600'}`} style={{ width: `${width}%` }} /></span><span className="text-right font-semibold tabular-nums">{money(row.revenueNgn)}</span></div>;
        })}</div><p className="mt-3 text-[11px] leading-5 text-slate-500">Bar lengths use absolute amounts; negative values are shown in red. No trend forecast is implied.</p>
      </section>
      <section className={`${card} p-5`}><div className="flex items-start justify-between gap-3"><div><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-700">Attention required</p><h2 className="mt-1 text-lg font-bold tracking-tight">Decision queue</h2><p className="mt-1 text-xs leading-5 text-slate-500">Current open items, independent of selected period</p></div><span className="rounded-full bg-amber-100 px-2.5 py-1 text-xs font-bold tabular-nums text-amber-900">{pendingUnavailable ? 'Partial' : `${pending} open`}</span></div>
        <ul className="mt-4 divide-y divide-slate-100">{actions.map(a => <li key={a.href}><Link href={a.href} className="flex min-h-14 items-center justify-between gap-3 py-3 print:text-black"><span className="min-w-0"><span className="block text-sm font-semibold text-slate-800">{a.label}</span><span className="mt-1 block text-xs text-slate-500">{a.count === null ? 'Source unavailable' : [a.exposureNgn !== null ? money(a.exposureNgn) : null, a.exposureKg !== null ? kgFormat(a.exposureKg) : null].filter(Boolean).join(' · ') || 'Review records'}</span></span><span className="shrink-0 rounded-lg bg-slate-100 px-2 py-1 text-sm font-bold tabular-nums">{a.count === null ? '—' : a.count}</span></Link></li>)}</ul>
        <p className="mt-3 text-[11px] leading-5 text-slate-500">Ticket count covers all pending tickets, not assignments. Values are queue exposures, not approved liabilities.</p>
      </section>
    </div>
    <div className="grid min-w-0 gap-5 lg:grid-cols-3">
      <section className={`${card} p-5`}><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-700">Capital &amp; exposure</p><h2 className="mt-1 text-lg font-bold">Balance sheet lens</h2><div className="mt-4 space-y-3">{[{ label: 'Total assets', value: cashIncomplete ? 'Unavailable' : money(data.valuation.totalAssetsNgn) }, { label: 'Total liabilities at ' + data.period.reportingDate, value: money(data.valuation.totalLiabilitiesNgn) }, { label: 'Corporate payables at ' + data.period.reportingDate, value: money(data.payableTotals.corporateNgn) }, { label: 'Corporate payables outstanding today (' + data.period.today + ')', value: money(data.payableTotals.corporateTodayNgn) }, { label: 'Trade creditors', value: money(data.balanceSheet.tradeCreditorsNgn) }, { label: 'Overdue corporate payables at ' + data.period.reportingDate, value: money(data.payableTotals.overdueNgn) }, { label: 'Open PO pipeline', value: money(data.pipelineTotalNgn) }].map(v => <div key={v.label} className="flex flex-wrap justify-between gap-x-2 gap-y-1 border-b border-slate-100 pb-2 text-sm"><span className="text-slate-600">{v.label}</span><span className="font-semibold tabular-nums">{v.value}</span></div>)}</div><p className="mt-3 text-[11px] leading-5 text-slate-500">Total liabilities = corporate payables + trade creditors at the reporting date; the "outstanding today" line reads the settlement record at {data.period.today} and excludes what has been paid since. Overdue covers corporate payables only. Pipeline is not recognised revenue.</p></section>
      <section className={`${card} p-5`}><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-700">Factory to market</p><h2 className="mt-1 text-lg font-bold">Physical movement</h2><div className="mt-4 space-y-3">{[{ label: 'Raw purchased', value: kgFormat(data.chain.rawPurchasedKg) }, { label: 'Raw processed', value: kgFormat(data.chain.rawProcessedKg) }, { label: 'Clean generated', value: kgFormat(data.chain.cleanGeneratedKg) }, { label: 'Clean dispatched', value: kgFormat(data.chain.cleanDispatchedKg) }, { label: 'Clean yield', value: hasRawInput ? data.chain.yieldPct : 'Not available — no raw input' }].map(v => <div key={v.label} className="flex flex-wrap justify-between gap-x-2 gap-y-1 border-b border-slate-100 pb-2 text-sm"><span className="text-slate-600">{v.label}</span><span className="font-semibold tabular-nums">{v.value}</span></div>)}</div><Link href="/dashboard/stock" className="mt-4 inline-flex min-h-10 items-center gap-1 text-xs font-bold text-emerald-800 print:hidden">Open operations <LuArrowRight aria-hidden /></Link></section>
      <section className={`${card} p-5`}><p className="text-[10px] font-bold uppercase tracking-[0.16em] text-emerald-700">Control &amp; provenance</p><h2 className="mt-1 text-lg font-bold">Reporting context</h2><div className="mt-4 space-y-3 text-sm"><p className="flex justify-between gap-3"><span className="text-slate-600">Valuation bridge</span><strong>{cashIncomplete ? 'Unavailable' : data.valuation.ties ? 'Ties' : 'Variance'}</strong></p><p className="flex justify-between gap-3"><span className="text-slate-600">Closing FX / USD</span><strong className="tabular-nums">₦{data.fx.closing}</strong></p><p className="flex justify-between gap-3"><span className="text-slate-600">FX effective date</span><strong>{data.fx.closingDate}</strong></p><p className="flex justify-between gap-3"><span className="text-slate-600">Reporting date</span><strong>{data.period.reportingDate}</strong></p></div><Link href={`/?season=${season}&year=${year}`} className="mt-5 inline-flex min-h-10 items-center gap-1 text-xs font-bold text-emerald-800 print:hidden">Open CFO control center <LuArrowRight aria-hidden /></Link></section>
    </div>
    <ExecutiveAccountingSchedules data={data} />
    <p className="text-xs leading-5 text-slate-500">Internal management view · Amounts are NGN unless otherwise stated · Book net assets represent recorded assets less recorded liabilities, not market value. Figures remain subject to reconciliation.</p>
  </>;
}
