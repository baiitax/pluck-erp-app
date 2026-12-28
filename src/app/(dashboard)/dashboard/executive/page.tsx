import type { Metadata } from 'next';
import Link from 'next/link';
import { LuArrowRight, LuWarehouse } from 'react-icons/lu';

import AnalyticalKpiGrid from '@/components/analytics/AnalyticalKpiGrid';
import AnalyticsMasthead from '@/components/analytics/AnalyticsMasthead';
import InstitutionalChartFrame from '@/components/analytics/InstitutionalChartFrame';
import { PoultrySiteBars, VarianceWaterfall } from '@/components/analytics/InstitutionalCharts';
import SimulatorPanel from '@/components/analytics/SimulatorPanel';
import { ContainerStackTable, CrateCostBreakdownTable, PoultryMatrixTable } from '@/components/analytics/AnalyticsSchedules';
import DivisionSegmentedControl, { type DivisionView } from '@/components/cfo/DivisionSegmentedControl';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import { db } from '@/lib/db';
import { runQuery } from '@/lib/data-result';
import { defaultYearFor, parseSeason, parseYear, yearOptions } from '@/lib/period';
import { requireFinanceOrRedirect } from '@/lib/session';
import {
  buildExecutiveCommand,
  loadAnalyticsContext,
} from '@/services/analytics/cfo-executive-analytics';
import { loadGoverningTargets } from '@/services/analytics/board-targets-engine';

export const metadata: Metadata = { title: 'Executive Command Dashboard' };

export const maxDuration = 30;

const pct = (v: string | null) => (v === null ? '—' : `${v}%`);
const ngn = (v: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n < 0 ? '−' : ''}₦${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
};
const usd = (v: string) => `$${Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
const compactNgn = (v: string) => {
  const n = Number(v);
  const a = Math.abs(n);
  const s = n < 0 ? '−' : '';
  if (a >= 1e9) return `${s}₦${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}₦${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e3) return `${s}₦${(a / 1e3).toFixed(1)}K`;
  return `${s}₦${a.toFixed(2)}`;
};
const kg2 = (v: string) => Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export default async function ExecutiveDashboard({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string; division?: string }>;
}) {
  const session = await requireFinanceOrRedirect();
  const params = await searchParams;
  const division: DivisionView =
    params.division === 'POULTRY_FARM' ? 'POULTRY_FARM' : params.division === 'AGRO_EXPORT' ? 'AGRO_EXPORT' : 'CONSOLIDATED';
  const season = parseSeason(params.season);
  const year = parseYear(params.year, defaultYearFor(season));
  const years = yearOptions(new Date().getUTCFullYear(), 2023);
  const canGovernBoard = session.role === 'DIRECTOR' || session.role === 'CFO';

  const result = await runQuery(async () => {
    const ctx = await loadAnalyticsContext({
      season,
      year,
      division: division === 'CONSOLIDATED' ? null : division,
    });
    const payload = buildExecutiveCommand(ctx);
    //  The governing target set — an ACTIVE_APPROVED target plan wins over the
    //  evergreen seed, so an edit on /dashboard/executive/targets is reflected
    //  here on the next render (cards, ribbons, reference lines, breach badges).
    const boardRows = await loadGoverningTargets({ fiscalYear: year }).then((b) => b.targets).catch(() => []);
    const sites = await db.farmSite
      .findMany({ where: { isActive: true }, orderBy: { siteCode: 'asc' }, select: { id: true, siteCode: true, name: true } })
      .catch(() => []);
    return {
      payload,
      boardTargets: boardRows.map((r) => ({
        id: r.id,
        metricKey: r.metricKey,
        category: r.category as 'AGRO_EXPORT' | 'POULTRY_FARM' | 'WORKING_CAPITAL' | 'GROUP_FINANCIAL',
        label: r.label,
        description: r.description,
        formulaHint: r.metricKey,
        division: (r.division as 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ' | null) ?? null,
        direction: r.direction,
        unit: r.unit,
        targetValue: String(r.targetValue),
        warningThreshold: String(r.warningThreshold),
        criticalThreshold: String(r.criticalThreshold),
        bandUpperTarget: r.bandUpperTarget === null ? '' : String(r.bandUpperTarget),
        boardResolutionRef: r.boardResolutionRef,
        notes: r.notes ?? '',
        isActive: r.isActive,
        version: r.version,
        farmSiteId: r.farmSiteId ?? null,
        fiscalYear: r.fiscalYear ?? null,
      })),
      sites: sites.map((s) => ({ siteId: s.id, siteCode: s.siteCode, siteName: s.name })),
    };
  }, 'ExecutiveCommand');

  if (!result.ok) {
    return (
      <div className="space-y-5">
        <FinancialFailSafe
          source="The Executive Command Dashboard"
          detail={result.code ? `Reference ${result.code} — ${result.error}` : result.error}
          onRetryHref={`/dashboard/executive?season=${season}&year=${year}`}
        />
      </div>
    );
  }

  const { payload: e, boardTargets, sites } = result.data;
  const jumpNav = [
    { id: 'exec-1', label: '1 · Board breaches' },
    { id: 'exec-2', label: '2 · GP bridge' },
    { id: 'exec-3', label: '3 · Stocks ledger review' },
    { id: 'exec-4', label: '4 · Container & deal desk' },
    { id: 'exec-5', label: '5 · Stress test' },
  ];
  const stocks = e.stocksReview;
  const sc = e.systemCommand;
  const kgFmt = (v: string) => Number(v).toLocaleString('en-GB', { maximumFractionDigits: 0 });
  const cashMax = Math.max(1, ...sc.cashTrend.map((c) => Math.abs(Number(c.balanceNgn))));
  const netProfitRow = sc.incomeStatement.find((r) => r.label === 'Net profit');

  const gpSteps = e.gpBridge.steps.map((s) => ({ ...s, amountNgn: Number(s.amountNgn), runningNgn: Number(s.runningNgn) }));
  const container = e.container;

  return (
    <div className="space-y-5 text-cfo-ink">
      <AnalyticsMasthead
        eyebrow="Executive Command Dashboard"
        title="Decision overview"
        standfirst="Board-level breaches, the gross-profit bridge, the stocks ledger review, container unit economics, the poultry site matrix and a live stress-test simulator — in one command surface."
        scope={e.scope}
        boardCounts={{
          onTarget: e.strategicKpis.filter((k) => k.target.status === 'ON_TARGET').length,
          watch: e.strategicKpis.filter((k) => k.target.status === 'WATCH').length,
          breach: e.strategicKpis.filter((k) => k.target.status === 'BREACH').length,
          noData: e.strategicKpis.filter((k) => k.target.status === 'NO_DATA').length,
          total: e.strategicKpis.length,
        }}
        jumpNav={jumpNav}
        pdfHref={`/api/pdf/cfo-executive-pack?type=executive&season=${season}&year=${year}${division !== 'CONSOLIDATED' ? `&division=${division}` : ''}`}
        divisionSlot={<DivisionSegmentedControl value={division} />}
        periodSlot={<div className="rounded-xl bg-white p-1.5 shadow-sm"><PeriodFilterBar season={season} year={year} years={years} /></div>}
        boardRows={boardTargets}
        boardSites={sites}
        canGovernBoard={canGovernBoard}
      />

      {/* ENTERPRISE PULSE — KPI cards + EV hero */}
      <section id="exec-0" className="scroll-mt-16 space-y-3" aria-label="Enterprise pulse">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
          {[
            { label: 'Enterprise Value', value: compactNgn(sc.pulse.enterpriseValueNgn), full: ngn(sc.pulse.enterpriseValueNgn), caption: 'Total assets less total payables', tone: 'text-slate-900' },
            { label: 'Total Assets', value: compactNgn(sc.pulse.totalAssetsNgn), full: ngn(sc.pulse.totalAssetsNgn), caption: 'Carrying value of all assets', tone: 'text-sky-600' },
            { label: 'Cash at Bank', value: compactNgn(sc.pulse.bankNgn), full: ngn(sc.pulse.bankNgn), caption: 'Closing balances across all accounts', tone: 'text-emerald-600' },
            { label: 'Net Working Capital', value: compactNgn(sc.pulse.netWorkingCapitalNgn), full: ngn(sc.pulse.netWorkingCapitalNgn), caption: '(Cash + A/R + Inventory + Advances) − Payables', tone: Number(sc.pulse.netWorkingCapitalNgn) < 0 ? 'text-rose-600' : 'text-emerald-600' },
            { label: `FX Closing · ${sc.pulse.fxDate}`, value: `₦${Number(sc.pulse.fxClosing).toLocaleString('en-GB', { maximumFractionDigits: 0 })}`, full: `₦${Number(sc.pulse.fxClosing).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/$`, caption: `Period average ₦${Number(sc.pulse.fxAverage).toLocaleString('en-GB', { maximumFractionDigits: 0 })}/$`, tone: 'text-slate-700' },
          ].map((c) => (
            <div key={c.label} className="rounded-2xl border border-slate-200 bg-white p-4 text-center shadow-sm" title={c.full}>
              <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-500">{c.label}</p>
              <p className={`mt-1.5 break-words text-[24px] font-extrabold leading-tight ${c.tone}`}>{c.value}</p>
              <p className="mt-1 text-[11px] italic text-slate-400">{c.caption}</p>
            </div>
          ))}
        </div>

        <div className="grid gap-3 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,1fr)]">
          <div className="rounded-2xl bg-slate-900 p-5 text-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="rounded-full bg-amber-400 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide text-slate-900">Asset Bridge</span>
              <span className="rounded-full bg-white/15 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-200">EV = Assets − Payables</span>
            </div>
            <p className="mt-4 text-center text-[12px] font-bold uppercase tracking-[0.2em] text-slate-300">Enterprise Value (EV)</p>
            <p className="mt-1 break-words text-center text-[32px] font-extrabold leading-tight text-amber-400">{ngn(sc.pulse.enterpriseValueNgn)}</p>
            <dl className="mt-4 space-y-1.5 border-t border-white/10 pt-3 text-[12px]">
              <div className="flex items-center justify-between gap-3"><dt className="text-slate-300">Total assets</dt><dd className="num font-semibold">{ngn(sc.pulse.totalAssetsNgn)}</dd></div>
              <div className="flex items-center justify-between gap-3"><dt className="text-slate-300">Less: total payables</dt><dd className="num font-semibold text-rose-300">−{ngn(sc.balanceSheet.totalPayablesNgn)}</dd></div>
              <div className="flex items-center justify-between gap-3"><dt className="text-slate-300">Inventories in EV (opening + purchases)</dt><dd className="num font-semibold text-amber-300">{ngn(stocks.evInventoriesNgn)}</dd></div>
            </dl>
            <p className="mt-3 text-[10.5px] italic leading-relaxed text-slate-400">Formula: EV = Total Assets − Total Payables. Stock enters EV at opening store value plus purchase stock — see the valuation ledger in Zone 4.</p>
          </div>

          <div className="rounded-2xl border border-slate-200 border-t-4 border-t-emerald-500 bg-white p-5 text-center shadow-sm">
            <span className="inline-block rounded-full bg-emerald-100 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide text-emerald-700">Asset Floor</span>
            <p className="mt-3 text-[12px] font-bold uppercase tracking-[0.16em] text-slate-600">Adjusted NAV (Equity Floor)</p>
            <p className="mt-1.5 break-words text-[26px] font-extrabold leading-tight text-emerald-600" title={ngn(sc.pulse.enterpriseValueNgn)}>{compactNgn(sc.pulse.enterpriseValueNgn)}</p>
            <p className="mt-3 text-[11px] italic leading-relaxed text-slate-400">Formula: (Fixed Assets + Cash + Inventory + A/R + Advances) − Payables</p>
          </div>

          <div className="rounded-2xl border border-slate-200 border-t-4 border-t-sky-500 bg-white p-5 text-center shadow-sm">
            <span className="inline-block rounded-full bg-sky-100 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide text-sky-700">Liquidity Metric</span>
            <p className="mt-3 text-[12px] font-bold uppercase tracking-[0.16em] text-slate-600">Net Working Capital</p>
            <p className="mt-1.5 break-words text-[26px] font-extrabold leading-tight text-slate-900" title={ngn(sc.pulse.netWorkingCapitalNgn)}>{compactNgn(sc.pulse.netWorkingCapitalNgn)}</p>
            <p className="mt-3 text-[11px] italic leading-relaxed text-slate-400">Formula: (Cash + A/R + Inventory + Advances) − Payables. Negative NWC means payables fund the operating cycle — watch the Zone 5 aging.</p>
          </div>
        </div>
      </section>
      {/* ZONE 1 — Board breaches & sign-off */}
      <section id="exec-1" className="scroll-mt-16 grid gap-4 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <InstitutionalChartFrame
          index="01"
          kicker="Board scorecard exceptions"
          title="Targets at watch or breach"
          subtitle="Every Board-resolved KPI that is not on target, with the actual, the target and the resolution behind the threshold."
          footnote="A threshold is only changed through the Board KPI targets drawer in the masthead; every change writes an audit row."
          tone={e.boardBreaches.some((b) => b.status === 'BREACH') ? 'alert' : 'default'}
        >
          {e.boardBreaches.length === 0 ? (
            <p className="rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2.5 text-[12px] text-cfo-ink">Every Board-resolved KPI is on target for this period.</p>
          ) : (
            <ul className="divide-y divide-cfo-line">
              {e.boardBreaches.map((b) => (
                <li key={b.metricKey} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <p className="text-[12.5px] font-bold text-cfo-ink">{b.label}</p>
                    <p className="num mt-0.5 text-[11px] text-cfo-muted">
                      {b.actual} vs target {b.target}
                      {b.resolutionRef ? <> · <span className="font-semibold">{b.resolutionRef}</span></> : null}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {b.deltaLabel ? <span className="num text-[11px] text-cfo-muted">{b.deltaLabel}</span> : null}
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.06em] ${b.status === 'BREACH' ? 'bg-cfo-red-soft text-cfo-red' : 'bg-cfo-orange-soft text-cfo-orange'}`}>{b.status.toLowerCase()}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </InstitutionalChartFrame>

        <InstitutionalChartFrame
          index="01"
          kicker="Decision latency"
          title="Approval sign-off queue"
          subtitle={`${e.signOff.total} open approval tickets. ${e.signOff.under24h} under 24h, ${e.signOff.over24h} over 24h, ${e.signOff.over48h} over 48h.`}
          footnote="Aging is measured from requested_at to now across every pending approval ticket."
        >
          <dl className="grid grid-cols-3 gap-3">
            {[
              { label: 'Under 24h', value: e.signOff.under24h, tone: 'text-cfo-green' },
              { label: 'Over 24h', value: e.signOff.over24h, tone: 'text-cfo-orange' },
              { label: 'Over 48h', value: e.signOff.over48h, tone: 'text-cfo-red' },
            ].map((s) => (
              <div key={s.label} className="rounded-lg border border-cfo-line bg-white p-3 text-center">
                <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">{s.label}</dt>
                <dd className={`num mt-1 text-[22px] font-bold ${s.tone}`}>{s.value}</dd>
              </div>
            ))}
          </dl>
          <ul className="mt-3 divide-y divide-cfo-line">
            {e.signOff.oldest.map((o) => (
              <li key={o.ref} className="flex items-center justify-between gap-2 py-2">
                <span className="min-w-0">
                  <span className="block text-[12px] font-semibold text-cfo-ink">{o.label}</span>
                  <span className="num block text-[10.5px] text-cfo-muted">{o.ref}</span>
                </span>
                <span className="num shrink-0 rounded bg-cfo-red-soft px-2 py-0.5 text-[10.5px] font-bold text-cfo-red">{o.ageHours}h old</span>
              </li>
            ))}
          </ul>
          <Link href="/finance/payables" className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
            Open the approval queue <LuArrowRight aria-hidden />
          </Link>
        </InstitutionalChartFrame>
      </section>

      <section className="space-y-3">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-green">Zone 1 · Strategic KPIs</p>
          <h2 className="text-[19px] font-bold tracking-[-0.01em] text-cfo-ink">The Board&apos;s strategic scorecard</h2>
        </div>
        <AnalyticalKpiGrid kpis={e.strategicKpis} provenance={e.provenance} columns={4} />
      </section>

      {/* ZONE 2 — GP bridge & ROCE by division */}
      <section id="exec-2" className="scroll-mt-16 grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <InstitutionalChartFrame
          index="02"
          kicker="Gross-profit bridge"
          title={`${e.gpBridge.priorLabel} → current gross profit`}
          subtitle={`Prior ${ngn(e.gpBridge.priorGrossProfitNgn)} → current ${ngn(e.gpBridge.currentGrossProfitNgn)}; volume, price, raw-cost, yield and FX steps bridge the gap.`}
          footnote={e.gpBridge.ties ? 'Every bridge step sums to the gross-profit movement; the residual is zero.' : `Bridge residual ${ngn(e.gpBridge.residualNgn)} — a step is missing and is shown, not absorbed.`}
          tone={e.gpBridge.ties ? 'default' : 'alert'}
        >
          <VarianceWaterfall steps={gpSteps} height={250} />
          <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-cfo-line pt-3 text-[11.5px] sm:grid-cols-4">
            <div><dt className="text-cfo-muted">Dispatched volume</dt><dd className="num font-semibold">{Number(e.gpBridge.inputs.currentDispatchedKg).toLocaleString('en-GB', { maximumFractionDigits: 0 })} kg</dd></div>
            <div><dt className="text-cfo-muted">Avg selling ₦/kg</dt><dd className="num font-semibold">{e.gpBridge.inputs.currentAvgSellingPerKg ?? '—'}</dd></div>
            <div><dt className="text-cfo-muted">Raw cost ₦/kg</dt><dd className="num font-semibold">{e.gpBridge.inputs.currentRawCostPerKg ?? '—'}</dd></div>
            <div><dt className="text-cfo-muted">Clean yield</dt><dd className="num font-semibold">{pct(e.gpBridge.inputs.currentCleanYieldPct)}</dd></div>
          </dl>
        </InstitutionalChartFrame>

        <InstitutionalChartFrame
          index="02"
          kicker="Returns by division"
          title="ROCE by division"
          subtitle="Operating margin × asset turnover for each division, against the Board's annualised ROCE target."
          footnote="Capital employed = total assets less current liabilities attributable to the division."
        >
          <div className="space-y-2.5">
            {e.roceByDivision.map((d) => (
              <div key={d.division} className="rounded-lg border border-cfo-line bg-white p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[12.5px] font-bold text-cfo-ink">{d.label}</p>
                  <span className="num text-[15px] font-bold text-cfo-ink">{pct(d.rocePct)}</span>
                </div>
                <div className="num mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[10.5px] text-cfo-muted">
                  <span>margin {pct(d.operatingMarginPct)}</span>
                  <span>turnover {d.assetTurnover ?? '—'}</span>
                  <span>capital {ngn(d.capitalEmployedNgn)}</span>
                </div>
              </div>
            ))}
          </div>
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 3 — Financial command: P&L, budget, balance sheet, cash */}
      <section id="exec-3" className="scroll-mt-16 space-y-4">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <InstitutionalChartFrame
            index="03"
            kicker="Income statement"
            title="Profit & loss vs prior period"
            subtitle="Posted-ledger revenue, COGS and overheads for the selected period against the prior comparable period."
            footnote="Export revenue is USD POs translated at the period average FX plus NGN POs; waste NRV credit reduces COGS. Stock write-off is the carrying value removed by unvalued count resets in the period."
          >
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className="border-b border-cfo-line text-left text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">
                    <th className="py-2 pr-3">Line</th>
                    <th className="py-2 pr-3 text-right">Current ₦</th>
                    <th className="py-2 pr-3 text-right">Prior ₦</th>
                    <th className="py-2 text-right">Δ %</th>
                  </tr>
                </thead>
                <tbody>
                  {sc.incomeStatement.map((r) => (
                    <tr key={r.label} className={`border-b border-cfo-line ${r.emphasis === 'profit' ? 'bg-cfo-surface-2/70 font-bold text-cfo-ink' : r.emphasis === 'total' ? 'font-bold text-cfo-ink' : 'text-cfo-ink'}`}>
                      <td className="py-1.5 pr-3">{r.label}</td>
                      <td className="num py-1.5 pr-3 text-right">{ngn(r.currentNgn)}</td>
                      <td className="num py-1.5 pr-3 text-right text-cfo-muted">{r.priorNgn === null ? '—' : ngn(r.priorNgn)}</td>
                      <td className="num py-1.5 text-right text-cfo-muted">{r.deltaPct ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </InstitutionalChartFrame>

          <div className="space-y-4">
            <InstitutionalChartFrame
              index="03"
              kicker="Budget execution"
              title="Actual vs FP&A budget"
              subtitle={sc.budget.available ? `Budget: ${sc.budget.label}. Utilisation over 100% is flagged red.` : 'No FP&A budget is loaded for this period.'}
              footnote={sc.budget.available ? 'Operating expenses actual = export logistics + admin overhead + depreciation from the income statement above.' : 'Load a budget under Accounting → Budgets and the same period will show utilisation here.'}
            >
              {sc.budget.available ? (
                <ul className="space-y-3">
                  {sc.budget.lines.map((l) => {
                    const pctNum = l.pctUsed === null ? null : Number(l.pctUsed.replace('%', ''));
                    return (
                      <li key={l.label}>
                        <div className="flex items-baseline justify-between gap-2 text-[12px]">
                          <span className="font-semibold text-cfo-ink">{l.label}</span>
                          <span className="num text-cfo-muted">{l.pctUsed ?? '—'} of {ngn(l.budgetNgn)}</span>
                        </div>
                        <div className="num mt-1 flex justify-between text-[11px] text-cfo-muted">
                          <span>actual {ngn(l.actualNgn)}</span>
                          <span>budget {ngn(l.budgetNgn)}</span>
                        </div>
                        <div className="mt-1.5 h-2 rounded-full bg-cfo-surface-2">
                          <div
                            className={`h-2 rounded-full ${pctNum !== null && pctNum > 100 ? 'bg-cfo-red' : 'bg-cfo-green'}`}
                            style={{ width: `${pctNum === null ? 0 : Math.min(100, Math.max(0, pctNum))}%` }}
                          />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2.5 text-[12px] text-cfo-ink">
                  No budget lines are loaded for this period yet.
                </p>
              )}
              <Link href="/accounting/budgets" className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
                Open FP&A budgets <LuArrowRight aria-hidden />
              </Link>
            </InstitutionalChartFrame>

            <InstitutionalChartFrame
              index="03"
              kicker="Cash & bank"
              title="Cash by bank account"
              subtitle="Closing balances per bank account and the month-end cash trend."
              footnote="USD accounts are translated at the closing FX rate for the ₦ equivalent column."
            >
              {sc.bankAccounts.length === 0 ? (
                <p className="rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2.5 text-[12px] text-cfo-ink">No bank accounts with closing balances.</p>
              ) : (
                <div className="overflow-x-auto print:overflow-visible">
                  <table className="w-full border-collapse text-[12px]">
                    <thead>
                      <tr className="border-b border-cfo-line text-left text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">
                        <th className="py-2 pr-3">Bank</th>
                        <th className="py-2 pr-3 text-right">Balance</th>
                        <th className="py-2 text-right">₦ equiv</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sc.bankAccounts.map((b) => (
                        <tr key={`${b.bankName}-${b.currency}`} className="border-b border-cfo-line text-cfo-ink">
                          <td className="py-1.5 pr-3 font-semibold">{b.bankName} <span className="num font-normal text-cfo-muted">{b.currency}</span></td>
                          <td className="num py-1.5 pr-3 text-right">{Number(b.balance).toLocaleString('en-GB', { maximumFractionDigits: 0 })}</td>
                          <td className="num py-1.5 text-right">{ngn(b.balanceNgn)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {sc.cashTrend.length > 0 ? (
                <ul className="mt-3 space-y-1 border-t border-cfo-line pt-3">
                  {sc.cashTrend.map((c) => (
                    <li key={c.key} className="flex items-center gap-2 text-[11px]">
                      <span className="num w-16 shrink-0 text-cfo-muted">{c.key}</span>
                      <span className="h-2.5 rounded-sm bg-cfo-green" style={{ width: `${Math.max(1, (Math.abs(Number(c.balanceNgn)) / cashMax) * 100)}%` }} />
                      <span className="num shrink-0 text-cfo-ink">{ngn(c.balanceNgn)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
              <Link href="/treasury/banks" className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
                Open treasury & bank accounts <LuArrowRight aria-hidden />
              </Link>
            </InstitutionalChartFrame>
          </div>
        </div>

        <InstitutionalChartFrame
          index="03"
          kicker="Balance sheet"
          title="What the business owns and owes"
          subtitle="Carrying-value composition at the reporting date. Enterprise value is total assets less the payables below."
          footnote={Number(sc.balanceSheet.overdueNgn) > 0 ? `Overdue corporate payables of ${ngn(sc.balanceSheet.overdueNgn)} need settlement attention — see Zone 5.` : 'No corporate payables are overdue at the reporting date.'}
        >
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">Assets</p>
              <ul className="mt-1.5 divide-y divide-cfo-line text-[12px]">
                {sc.balanceSheet.assets.map((a) => (
                  <li key={a.label} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="text-cfo-ink">{a.label}</span>
                    <span className="num font-semibold text-cfo-ink">{ngn(a.amountNgn)}</span>
                  </li>
                ))}
                <li className="flex items-center justify-between gap-2 py-1.5 font-bold text-cfo-ink">
                  <span>Total assets</span>
                  <span className="num">{ngn(sc.balanceSheet.totalAssetsNgn)}</span>
                </li>
              </ul>
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">Payables</p>
              <ul className="mt-1.5 divide-y divide-cfo-line text-[12px]">
                {sc.balanceSheet.payables.map((a) => (
                  <li key={a.label} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="text-cfo-ink">{a.label}</span>
                    <span className="num font-semibold text-cfo-ink">{ngn(a.amountNgn)}</span>
                  </li>
                ))}
                <li className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-cfo-ink">Of which: overdue</span>
                  <span className={`num font-semibold ${Number(sc.balanceSheet.overdueNgn) > 0 ? 'text-cfo-red' : 'text-cfo-ink'}`}>{ngn(sc.balanceSheet.overdueNgn)}</span>
                </li>
                <li className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-cfo-ink">Of which: maturing ≤ 30 days</span>
                  <span className="num font-semibold text-cfo-ink">{ngn(sc.balanceSheet.maturing30Ngn)}</span>
                </li>
                <li className="flex items-center justify-between gap-2 py-1.5 font-bold text-cfo-ink">
                  <span>Total payables (= EV deduction)</span>
                  <span className="num">{ngn(sc.balanceSheet.totalPayablesNgn)}</span>
                </li>
              </ul>
            </div>
          </div>
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 4 — Stocks ledger review */}
      <section id="exec-4" className="scroll-mt-16 space-y-4">
        <InstitutionalChartFrame
          index="04"
          kicker="Stocks ledger review"
          title="Opening stock + purchase stock build"
          subtitle={`Opening store stock ${ngn(stocks.opening.totalNgn)} plus purchase stock ${ngn(stocks.purchases.valueNgn)} is the ${ngn(stocks.evInventoriesNgn)} carried into enterprise value; closing stock ${ngn(stocks.closing.totalNgn)} is shown so the build ties out.`}
          footnote="Opening = reconciled store balances at the period start (posted stock counts included), valued at raw AVCO, clean IAS 2 unit cost and waste NRV — anchored to the counted stock in store, whatever closing computes to. Purchases = approved stock purchases in the period. Issued = opening + purchases − closing (stock milled, dispatched, sold or written off in the period, at value)."
        >
          {division === 'POULTRY_FARM' ? (
            <div>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { label: 'Egg room stock', value: ngn(stocks.farm.eggRoomStockNgn) },
                  { label: 'Feed & vet store', value: ngn(stocks.farm.feedVetStoreNgn) },
                ].map((v) => (
                  <div key={v.label} className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">{v.label}</p>
                    <p className="num mt-1 break-words text-[15px] font-bold text-cfo-ink">{v.value}</p>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[11px] text-cfo-muted">
                Poultry-division store stocks at carrying value (IAS 2). The gum-arabic ledger below is the AGRO_EXPORT stock book.
                {stocks.farm.unavailable ? ' Farm ledgers could not be read for this period.' : ''}
              </p>
            </div>
          ) : (
            <div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
                {[
                  { label: 'Opening Stock Value', value: compactNgn(stocks.opening.totalNgn), full: ngn(stocks.opening.totalNgn), caption: 'reconciled store balances at period start', tone: 'text-sky-600' },
                  { label: `Purchases · ${kgFmt(stocks.purchases.kg)} kg`, value: compactNgn(stocks.purchases.valueNgn), full: ngn(stocks.purchases.valueNgn), caption: 'approved stock purchases in period', tone: 'text-amber-500' },
                  { label: 'Inventories in EV', value: compactNgn(stocks.evInventoriesNgn), full: ngn(stocks.evInventoriesNgn), caption: 'opening + purchases carried into EV', tone: 'text-violet-600' },
                  { label: 'Closing Stock Value', value: compactNgn(stocks.closing.totalNgn), full: ngn(stocks.closing.totalNgn), caption: 'physical store balances at period end', tone: 'text-emerald-600' },
                  { label: 'Issued in Period', value: compactNgn(stocks.issuedValueNgn), full: ngn(stocks.issuedValueNgn), caption: 'opening + purchases − closing', tone: 'text-rose-600' },
                ].map((v) => (
                  <div key={v.label} className="rounded-2xl border border-slate-200 bg-white p-3.5 text-center shadow-sm" title={v.full}>
                    <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">{v.label}</p>
                    <p className={`mt-1 break-words text-[19px] font-extrabold leading-tight ${v.tone}`}>{v.value}</p>
                    <p className="mt-0.5 text-[10.5px] italic text-slate-400">{v.caption}</p>
                  </div>
                ))}
              </div>

              <div className="mt-4 overflow-hidden rounded-xl border border-cfo-line">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900 px-4 py-3 text-white">
                  <p className="flex items-center gap-2 text-[13px] font-extrabold uppercase tracking-[0.08em]">
                    <LuWarehouse aria-hidden className="text-amber-400" /> Warehouse Inventory Valuation Ledger
                  </p>
                  <span className="shrink-0 rounded-full bg-white px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-slate-900">IAS 2 Balance Sheet Assets</span>
                </div>
                <div className="overflow-x-auto print:overflow-visible">
                  <table className="w-full border-collapse text-[12.5px]">
                    <thead>
                      <tr className="border-b border-cfo-line text-left text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">
                        <th className="px-3 py-2.5">Product Category</th>
                        <th className="px-3 py-2.5">Inventory Stage</th>
                        <th className="px-3 py-2.5 text-right">Physical Balance (KG)</th>
                        <th className="px-3 py-2.5 text-right">IAS 2 Unit Cost (₦/KG)</th>
                        <th className="px-3 py-2.5 text-right text-sky-600">Balance Sheet Value (₦)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stocks.valuationLedger.map((prod) => prod.stages.map((s, i) => (
                        <tr key={`${prod.productId}-${s.stage}`} className="border-b border-cfo-line">
                          {i === 0 ? (
                            <td rowSpan={3} className="border-r border-cfo-line bg-cfo-surface-2/50 px-3 py-3 text-center align-middle">
                              <p className="text-[13px] font-extrabold text-cfo-ink">{prod.productName}</p>
                              {prod.yieldPct ? (
                                <span className="mt-1 inline-block rounded-md bg-slate-600 px-2 py-0.5 text-[10px] font-bold text-white">Yield: {prod.yieldPct}</span>
                              ) : null}
                            </td>
                          ) : null}
                          <td className="px-3 py-2">
                            <span className={`inline-block rounded-md px-2.5 py-1 text-[11px] font-bold ${s.stage === 'RAW' ? 'bg-amber-400 text-slate-900' : s.stage === 'CLEAN' ? 'bg-emerald-600 text-white' : 'bg-slate-500 text-white'}`}>{s.label}</span>
                          </td>
                          <td className="num px-3 py-2 text-right font-semibold text-cfo-ink">{kg2(s.closingKg)} KG</td>
                          <td className="num px-3 py-2 text-right text-cfo-muted">{ngn(s.unitCostNgn)}</td>
                          <td className="num px-3 py-2 text-right font-bold text-cfo-ink">{ngn(s.closingValueNgn)}</td>
                        </tr>
                      )))}
                    </tbody>
                    <tfoot>
                      <tr className="bg-cfo-surface-2/60">
                        <td colSpan={4} className="px-3 py-3 text-right text-[12px] font-extrabold uppercase tracking-wide text-cfo-ink">Total Asset Inventory Carrying Value</td>
                        <td className="num px-3 py-3 text-right text-[15px] font-extrabold text-cfo-ink">{ngn(stocks.closing.totalNgn)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
              <p className="mt-2 text-[11px] text-cfo-muted">Unit costs: raw at AVCO, clean at IAS 2 unit cost, waste at NRV. Physical balances are the counted store positions at the reporting date; the stage flows behind them (opening / in / out) and the waste-by-grade detail follow below.</p>
              {stocks.wasteByProduct.length > 0 ? (
                <div className="mt-4 border-t border-cfo-line pt-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">Waste base by product type</p>
                  <p className="mt-1 text-[11px] text-cfo-muted">
                    By-product stock per product and grade: opening + generated − sold ± adjustments = closing, valued at each product&apos;s waste NRV rate. Only grades with movement in the period are listed.
                  </p>
                  {stocks.wasteByProduct.map((w) => (
                    <div key={w.productId} className="mt-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <p className="text-[12.5px] font-bold text-cfo-ink">{w.productName}</p>
                        <p className="num text-[11.5px] text-cfo-muted">
                          closing {kgFmt(w.closingKg)} kg · {ngn(w.closingValueNgn)}
                        </p>
                      </div>
                      <div className="mt-1.5 overflow-x-auto print:overflow-visible">
                        <table className="w-full border-collapse text-[12px]">
                          <thead>
                            <tr className="border-b border-cfo-line text-left text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">
                              <th className="py-2 pr-3">Grade</th>
                              <th className="py-2 pr-3 text-right">Opening kg</th>
                              <th className="py-2 pr-3 text-right">Generated kg</th>
                              <th className="py-2 pr-3 text-right">Sold kg</th>
                              <th className="py-2 pr-3 text-right">Adj kg</th>
                              <th className="py-2 pr-3 text-right">Closing kg</th>
                              <th className="py-2 text-right">Closing ₦</th>
                            </tr>
                          </thead>
                          <tbody>
                            {w.grades.map((g) => (
                              <tr key={g.wasteGrade} className="border-b border-cfo-line text-cfo-ink">
                                <td className="py-1.5 pr-3 font-semibold">{g.label}</td>
                                <td className="num py-1.5 pr-3 text-right">{kgFmt(g.openingKg)}</td>
                                <td className="num py-1.5 pr-3 text-right">{kgFmt(g.generatedKg)}</td>
                                <td className="num py-1.5 pr-3 text-right">{kgFmt(g.soldKg)}</td>
                                <td className="num py-1.5 pr-3 text-right">{kgFmt(g.adjustmentKg)}</td>
                                <td className="num py-1.5 pr-3 text-right font-semibold">{kgFmt(g.closingKg)}</td>
                                <td className="num py-1.5 text-right">{ngn(g.closingValueNgn)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-3 border-t border-cfo-line pt-2.5 text-[11.5px] text-cfo-muted">No waste movements recorded for any product in this period.</p>
              )}
              {stocks.exceptions.length > 0 ? (
                <ul className="mt-3 divide-y divide-cfo-line border-t border-cfo-line">
                  {stocks.exceptions.map((x, i) => (
                    <li key={`${x.code}-${i}`} className="flex items-center justify-between gap-2 py-2">
                      <span className="min-w-0 text-[12px] text-cfo-ink">{x.message}</span>
                      <span className="num shrink-0 rounded bg-cfo-orange-soft px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.06em] text-cfo-orange">{x.code}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 border-t border-cfo-line pt-2.5 text-[11.5px] text-cfo-muted">No stock exceptions in the period.</p>
              )}
            </div>
          )}
          <Link href="/dashboard/stock" className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
            Open the stock ledger <LuArrowRight aria-hidden />
          </Link>
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 5 — Working capital & settlements */}
      <section id="exec-5" className="scroll-mt-16 grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <InstitutionalChartFrame
          index="05"
          kicker="Receivables"
          title="Customer balances & aging"
          subtitle={`Outstanding ₦${Number(sc.receivables.totalNgn).toLocaleString('en-GB', { maximumFractionDigits: 0 })} plus $${Number(sc.receivables.usd).toLocaleString('en-US', { maximumFractionDigits: 0 })} USD-denominated, aged at the reporting date.`}
          footnote="Buyer-level detail and DSO badges are in Zone 6 (Deal desk). Collection follows the aging below, oldest first."
        >
          {sc.receivables.aging.length === 0 ? (
            <p className="rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2.5 text-[12px] text-cfo-ink">No outstanding receivable balances.</p>
          ) : (
            <div className="overflow-x-auto print:overflow-visible">
              <table className="w-full border-collapse text-[12px]">
                <thead>
                  <tr className="border-b border-cfo-line text-left text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">
                    <th className="py-2 pr-3">Bucket</th>
                    <th className="py-2 pr-3 text-right">Invoices</th>
                    <th className="py-2 text-right">Amount ₦</th>
                  </tr>
                </thead>
                <tbody>
                  {sc.receivables.aging.map((a) => (
                    <tr key={a.label} className="border-b border-cfo-line text-cfo-ink">
                      <td className="py-1.5 pr-3 font-semibold">{a.label}</td>
                      <td className="num py-1.5 pr-3 text-right">{a.count}</td>
                      <td className="num py-1.5 text-right">{ngn(a.amountNgn)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Link href="/accounting/receivables" className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
            Open receivables & invoices <LuArrowRight aria-hidden />
          </Link>
        </InstitutionalChartFrame>

        <InstitutionalChartFrame
          index="05"
          kicker="Payables & statutory"
          title="Supplier, creditor & statutory balances"
          subtitle="What is owed, how much is overdue, and what falls due within 30 days."
          footnote="Aging is days past due on corporate payables at the reporting date."
          tone={Number(sc.payables.overdueNgn) > 0 ? 'alert' : 'default'}
        >
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[
              { label: 'Corporate payables', value: ngn(sc.payables.corporateNgn), tone: 'text-cfo-ink' },
              { label: 'Overdue now', value: ngn(sc.payables.overdueNgn), tone: Number(sc.payables.overdueNgn) > 0 ? 'text-cfo-red' : 'text-cfo-ink' },
              { label: 'Maturing ≤ 30d', value: ngn(sc.payables.maturing30Ngn), tone: 'text-cfo-ink' },
              { label: 'Trade creditors', value: ngn(sc.payables.tradeCreditorsNgn), tone: 'text-cfo-ink' },
              { label: 'Statutory (VAT/WHT)', value: ngn(sc.payables.statutoryNgn), tone: 'text-cfo-ink' },
            ].map((v) => (
              <div key={v.label} className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
                <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">{v.label}</p>
                <p className={`num mt-1 break-words text-[14px] font-bold ${v.tone}`}>{v.value}</p>
              </div>
            ))}
          </div>
          {sc.payables.aging.length > 0 ? (
            <ul className="mt-3 divide-y divide-cfo-line text-[12px]">
              {sc.payables.aging.map((a) => (
                <li key={a.label} className="flex items-center justify-between gap-2 py-1.5">
                  <span className="text-cfo-ink">{a.label}</span>
                  <span className="num font-semibold text-cfo-ink">{ngn(a.amountNgn)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <Link href="/accounting/payables" className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
            Open payables & bills <LuArrowRight aria-hidden />
          </Link>
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 6 — Container economics, deal desk, poultry matrix */}
      <section id="exec-6" className="scroll-mt-16 space-y-4">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <InstitutionalChartFrame
            index="06"
            kicker="Container unit economics"
            title={`One ${container.mtPerContainer} MT FCL container`}
            subtitle={`Realised FOB ${container.realizedFobUsdPerMt ? usd(container.realizedFobUsdPerMt) : '—'}/MT against a ${usd(container.targetFobUsdPerMt)}/MT target; breakeven ${usd(container.breakevenFobUsdPerMt)}/MT.`}
            footnote={`${container.period.containersShipped} container${container.period.containersShipped === 1 ? '' : 's'} shipped this period (${Number(container.period.shippedKg).toLocaleString('en-GB', { maximumFractionDigits: 0 })} kg).`}
          >
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                { label: 'Revenue', value: ngn(container.revenueNgn) },
                { label: 'Total cost', value: ngn(container.totalCostNgn) },
                { label: 'Net profit', value: ngn(container.netProfitNgn) },
                { label: 'Net profit (USD)', value: usd(container.netProfitUsd) },
              ].map((v) => (
                <div key={v.label} className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
                  <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">{v.label}</p>
                  <p className="num mt-1 break-words text-[15px] font-bold text-cfo-ink">{v.value}</p>
                </div>
              ))}
            </div>
            <div className="mt-3"><ContainerStackTable lines={container.lines} /></div>
          </InstitutionalChartFrame>

          <InstitutionalChartFrame
            index="06"
            kicker="Deal desk"
            title="Pipeline, buyers and supplier advances"
            subtitle="Open purchase-order funnel by stage, the largest outstanding buyer balances, and advances out to suppliers."
            footnote="Buyer aging badge: CURRENT ≤ 30 days, WATCH 31–45, BREACH > 45 (or the Board DSO threshold)."
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">PO funnel</p>
                <ul className="mt-1.5 space-y-1.5">
                  {e.dealDesk.poFunnel.map((f) => (
                    <li key={f.stage} className="flex items-center justify-between gap-2 border-b border-cfo-line pb-1.5 text-[12px]">
                      <span className="text-cfo-muted">{f.stage.toLowerCase()} <span className="num text-cfo-ink">×{f.count}</span></span>
                      <span className="num font-semibold text-cfo-ink">{ngn(f.valueNgn)}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[11px] text-cfo-muted">Supplier advances out: <span className="num font-semibold text-cfo-ink">{ngn(e.dealDesk.supplierAdvancesNgn)}</span> across <span className="num font-semibold text-cfo-ink">{e.dealDesk.supplierAdvanceCount}</span> supplier{e.dealDesk.supplierAdvanceCount === 1 ? '' : 's'}.</p>
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">Top buyers outstanding</p>
                <ul className="mt-1.5 space-y-1.5">
                  {e.dealDesk.topBuyers.map((b) => (
                    <li key={b.customerName} className="border-b border-cfo-line pb-1.5">
                      <div className="flex items-center justify-between gap-2 text-[12px]">
                        <span className="truncate font-semibold text-cfo-ink">{b.customerName}</span>
                        <span className="num shrink-0 font-semibold text-cfo-ink">{ngn(b.outstandingNgn)}</span>
                      </div>
                      <div className="num mt-0.5 flex items-center justify-between text-[10.5px] text-cfo-muted">
                        <span>{b.ageDays} days</span>
                        <span className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.06em] ${b.dsoBadge === 'BREACH' ? 'bg-cfo-red-soft text-cfo-red' : b.dsoBadge === 'WATCH' ? 'bg-cfo-orange-soft text-cfo-orange' : 'bg-cfo-green-soft text-cfo-green'}`}>{b.dsoBadge}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </InstitutionalChartFrame>
        </div>

        <InstitutionalChartFrame
          index="06"
          kicker="Poultry site matrix"
          title="Farm-site operating matrix"
          subtitle="Hen-day, crate margin, FCR, mortality, dressing yield and feed runway, site by site."
          footnote={`Group hen-day ${pct(e.poultry.group.henDayPct)} · group crate/egg revenue ${ngn(e.poultry.group.revenueNgn)} · feed cost ${ngn(e.poultry.group.feedCostNgn)} · cold-room stock ${ngn(e.poultry.coldRoom.eggRoomStockNgn)}.`}
        >
          <PoultrySiteBars
            data={e.poultry.sites.map((s) => ({
              siteCode: s.siteCode,
              henDayPct: s.henDayPct === null ? null : Number(s.henDayPct),
              crateMarginPct: s.crateMarginPct === null ? null : Number(s.crateMarginPct),
            }))}
            height={190}
          />
          <div className="mt-4"><PoultryMatrixTable matrix={e.poultry} /></div>
        </InstitutionalChartFrame>

        <InstitutionalChartFrame
          index="06"
          kicker="Crate cost"
          title="Egg crate cost breakdown"
          subtitle="Where the cost of a crate of eggs is built from, per crate and as a share of the total."
          footnote="Cost components are read from the per-site egg cost transferred out of the layer houses."
        >
          <CrateCostBreakdownTable rows={e.poultry.crateCostBreakdown} />
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 7 — Operations & people */}
      <section id="exec-7" className="scroll-mt-16 grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <InstitutionalChartFrame
          index="07"
          kicker="Production & stock movement"
          title="From raw gum to dispatched clean — this period"
          subtitle="Approved purchases milled through cleaning into clean output, dispatched, with by-product waste generated and sold. Kilograms across all products."
          footnote="Closing kilograms are the live store balances after every posted count — a zero here means the stores are empty until new movements post."
        >
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {[
              { label: 'Raw purchased', value: `${kgFmt(sc.operations.rawPurchasedKg)} kg` },
              { label: 'Raw milled', value: `${kgFmt(sc.operations.rawUsedKg)} kg` },
              { label: `Clean produced · yield ${sc.operations.yieldPct === null ? '—' : `${sc.operations.yieldPct}%`}`, value: `${kgFmt(sc.operations.cleanGeneratedKg)} kg` },
              { label: 'Clean dispatched', value: `${kgFmt(sc.operations.cleanDispatchedKg)} kg` },
              { label: `Waste generated · ${sc.operations.wastePct === null ? '—' : `${sc.operations.wastePct}%`}`, value: `${kgFmt(sc.operations.wasteGeneratedKg)} kg` },
              { label: 'Waste sold', value: `${kgFmt(sc.operations.wasteSoldKg)} kg` },
            ].map((v) => (
              <div key={v.label} className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
                <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">{v.label}</p>
                <p className="num mt-1 break-words text-[14px] font-bold text-cfo-ink">{v.value}</p>
              </div>
            ))}
          </div>
          <p className="num mt-3 border-t border-cfo-line pt-2.5 text-[11.5px] text-cfo-muted">
            Closing store stock now: raw {kgFmt(sc.operations.closingRawKg)} kg · clean {kgFmt(sc.operations.closingCleanKg)} kg · waste {kgFmt(sc.operations.closingWasteKg)} kg (stage detail in Zone 4).
          </p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <Link href="/inventory/daily-cleaning" className="inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
              Daily cleaning <LuArrowRight aria-hidden />
            </Link>
            <Link href="/logistics/dispatches" className="inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
              Dispatches <LuArrowRight aria-hidden />
            </Link>
            <Link href="/procurement/stock-purchases" className="inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
              Stock purchases <LuArrowRight aria-hidden />
            </Link>
          </div>
        </InstitutionalChartFrame>

        <InstitutionalChartFrame
          index="07"
          kicker="People"
          title="Headcount & labour cost"
          subtitle="Active workforce and the labour cost carried in the period."
          footnote="Payroll detail, attendance and leave sit in HR & Payroll — this card is the executive summary only."
        >
          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Headcount</p>
              <p className="num mt-1 text-[18px] font-bold text-cfo-ink">{sc.people.headcount}</p>
            </div>
            <div className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Labour cost (period)</p>
              <p className="num mt-1 break-words text-[18px] font-bold text-cfo-ink">{ngn(sc.people.labourCostNgn)}</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
            <Link href="/hr" className="inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
              HR dashboard <LuArrowRight aria-hidden />
            </Link>
            <Link href="/hr/payroll" className="inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
              Payroll <LuArrowRight aria-hidden />
            </Link>
          </div>
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 8 — Risk, exceptions & control integrity */}
      <section id="exec-8" className="scroll-mt-16">
        <InstitutionalChartFrame
          index="08"
          kicker="Risk & data integrity"
          title="Exceptions and control tie-outs"
          subtitle="Live ledger exceptions plus the mechanical checks that prove the numbers on this page tie together."
          footnote={`Provenance: ${sc.integrity.provenanceSources} metric sources feed this dashboard; every KPI card traces to its posted-ledger source.`}
          tone={sc.integrity.exceptions.length > 0 || !sc.integrity.bridgeTies ? 'alert' : 'default'}
        >
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">EV bridge tie-out</p>
              <p className={`num mt-1 text-[14px] font-bold ${sc.integrity.bridgeTies ? 'text-cfo-green' : 'text-cfo-red'}`}>
                {sc.integrity.bridgeTies ? 'Ties ✓' : `Gap ${ngn(sc.integrity.bridgeGapNgn)}`}
              </p>
            </div>
            <div className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Revenue supported</p>
              <p className={`num mt-1 text-[14px] font-bold ${sc.integrity.revenueSupported ? 'text-cfo-green' : 'text-cfo-red'}`}>
                {sc.integrity.revenueSupported ? 'Fully shipped ✓' : `Unsupported ${ngn(sc.integrity.unsupportedRevenueAmount)}`}
              </p>
            </div>
            <div className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Open exceptions</p>
              <p className="num mt-1 text-[14px] font-bold text-cfo-ink">{sc.integrity.exceptions.length}</p>
            </div>
            <div className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
              <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Board breaches</p>
              <p className="num mt-1 text-[14px] font-bold text-cfo-ink">{e.boardBreaches.length} at watch/breach</p>
            </div>
          </div>
          {sc.integrity.exceptions.length > 0 ? (
            <ul className="mt-3 divide-y divide-cfo-line border-t border-cfo-line">
              {sc.integrity.exceptions.map((x, i) => (
                <li key={`${x.code}-${i}`} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0 text-[12px] text-cfo-ink">{x.message}</span>
                  <span className="num shrink-0 rounded bg-cfo-orange-soft px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.06em] text-cfo-orange">{x.code}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 border-t border-cfo-line pt-2.5 text-[11.5px] text-cfo-muted">No ledger exceptions are open for this period.</p>
          )}
          <Link href="/accounting" className="mt-3 inline-flex items-center gap-1 text-[11px] font-bold text-cfo-green print:hidden">
            Open books health <LuArrowRight aria-hidden />
          </Link>
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 9 — Whole-system map */}
      <section id="exec-9" className="scroll-mt-16">
        <InstitutionalChartFrame
          index="09"
          kicker="System map"
          title="Every part of the business, one line each"
          subtitle="Headline figure per module area — tap through to the operating page behind it."
          footnote="Figures are the same posted-ledger reads used by the zones above; the map never computes its own numbers."
        >
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
            {[
              { label: 'Executive Analytics', figure: `EV ${ngn(sc.pulse.enterpriseValueNgn)}`, href: '/dashboard/executive' },
              { label: 'Procurement & Suppliers', figure: `Advances out ${ngn(e.dealDesk.supplierAdvancesNgn)}`, href: '/procurement/stock-purchases' },
              { label: 'Poultry Farm', figure: `Group hen-day ${pct(e.poultry.group.henDayPct)}`, href: '/farm' },
              { label: 'Milling & Warehouse', figure: `Closing raw ${kgFmt(sc.operations.closingRawKg)} kg · clean ${kgFmt(sc.operations.closingCleanKg)} kg`, href: '/inventory/reconciliation' },
              { label: 'Sales & Export', figure: `${kgFmt(String(e.gpBridge.inputs.currentDispatchedKg))} kg dispatched`, href: '/sales/purchase-orders' },
              { label: 'Treasury & Capital', figure: `Bank ${ngn(sc.pulse.bankNgn)} · ${sc.bankAccounts.length} accounts`, href: '/treasury/banks' },
              { label: 'Accounting & GL', figure: `Net profit ${netProfitRow ? ngn(netProfitRow.currentNgn) : '—'}`, href: '/accounting' },
              { label: 'HR & Payroll', figure: `${sc.people.headcount} staff · ${ngn(sc.people.labourCostNgn)} labour`, href: '/hr' },
              { label: 'Documents & Reports', figure: 'Management report & closing pack', href: '/reports/management' },
              { label: 'Finance & Governance', figure: `${e.signOff.total} approvals open · ${sc.integrity.exceptions.length} exceptions`, href: '/finance/payables' },
            ].map((t) => (
              <Link key={t.label} href={t.href} className="group rounded-xl border border-cfo-line bg-white p-3 transition hover:border-cfo-green print:hidden">
                <p className="flex items-center justify-between gap-2 text-[12px] font-bold text-cfo-ink">
                  {t.label}
                  <LuArrowRight aria-hidden className="shrink-0 text-cfo-muted transition group-hover:text-cfo-green" />
                </p>
                <p className="num mt-1 break-words text-[11px] text-cfo-muted">{t.figure}</p>
              </Link>
            ))}
          </div>
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 10 — Stress-test simulator */}
      <section id="exec-10" className="scroll-mt-16">
        <InstitutionalChartFrame
          index="10"
          kicker="Stress test"
          title="Scenario simulator"
          subtitle="Slide six inputs — FX, FOB price, raw gum price, clean yield, feed cost and layer hen-day — and see the consolidated margin, container economics, crate margin, cash runway and projected enterprise value move."
          footnote="Projection only: conversion cost, overhead and the balance sheet are held fixed. The model is pure and deterministic — the same inputs always produce the same scorecard."
        >
          <SimulatorPanel baseline={e.simulatorInputs} />
        </InstitutionalChartFrame>
      </section>

      <p className="pb-2 text-[11px] leading-5 text-cfo-muted">
        Internal management instrument · amounts in NGN unless stated · every figure is read from the posted ledger through the Phase 2 engines and scored against the Board-resolved KPI thresholds · the simulator is a projection, not a forecast.
      </p>
    </div>
  );
}
