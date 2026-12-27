import type { Metadata } from 'next';
import Link from 'next/link';
import { LuArrowRight } from 'react-icons/lu';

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

      {/* ZONE 3 — Stocks ledger review */}
      <section id="exec-3" className="scroll-mt-16 space-y-4">
        <InstitutionalChartFrame
          index="03"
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
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {[
                  { label: 'Opening stock value', value: ngn(stocks.opening.totalNgn) },
                  { label: `Purchases · ${Number(stocks.purchases.kg).toLocaleString('en-GB', { maximumFractionDigits: 0 })} kg`, value: ngn(stocks.purchases.valueNgn) },
                  { label: 'Inventories in EV', value: ngn(stocks.evInventoriesNgn) },
                  { label: 'Closing stock value', value: ngn(stocks.closing.totalNgn) },
                  { label: 'Issued in period', value: ngn(stocks.issuedValueNgn) },
                ].map((v) => (
                  <div key={v.label} className="rounded-lg border border-cfo-line bg-cfo-surface-2/60 p-2.5">
                    <p className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">{v.label}</p>
                    <p className="num mt-1 break-words text-[15px] font-bold text-cfo-ink">{v.value}</p>
                  </div>
                ))}
              </div>
              <div className="mt-3 overflow-x-auto print:overflow-visible">
                <table className="w-full border-collapse text-[12px]">
                  <thead>
                    <tr className="border-b border-cfo-line text-left text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">
                      <th className="py-2 pr-3">Stage</th>
                      <th className="py-2 pr-3 text-right">Opening kg</th>
                      <th className="py-2 pr-3 text-right">In kg</th>
                      <th className="py-2 pr-3 text-right">Out kg</th>
                      <th className="py-2 pr-3 text-right">Closing kg</th>
                      <th className="py-2 pr-3 text-right">Opening ₦</th>
                      <th className="py-2 text-right">Closing ₦</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stocks.stages.map((s) => (
                      <tr key={s.stage} className="border-b border-cfo-line">
                        <td className="py-2 pr-3 font-semibold text-cfo-ink">{s.label}</td>
                        <td className="num py-2 pr-3 text-right">{Number(s.openingKg).toLocaleString('en-GB', { maximumFractionDigits: 0 })}</td>
                        <td className="num py-2 pr-3 text-right">{Number(s.inflowKg).toLocaleString('en-GB', { maximumFractionDigits: 0 })}</td>
                        <td className="num py-2 pr-3 text-right">{Number(s.outflowKg).toLocaleString('en-GB', { maximumFractionDigits: 0 })}</td>
                        <td className="num py-2 pr-3 text-right">{Number(s.closingKg).toLocaleString('en-GB', { maximumFractionDigits: 0 })}</td>
                        <td className="num py-2 pr-3 text-right">{ngn(s.openingValueNgn)}</td>
                        <td className="num py-2 text-right">{ngn(s.closingValueNgn)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-[11px] text-cfo-muted">Flows: raw in = purchased, out = milled · clean in = produced, out = dispatched · waste in = generated, out = sold.</p>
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

      {/* ZONE 4 — Container economics, deal desk, poultry matrix */}
      <section id="exec-4" className="scroll-mt-16 space-y-4">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <InstitutionalChartFrame
            index="04"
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
            index="04"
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
          index="04"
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
          index="04"
          kicker="Crate cost"
          title="Egg crate cost breakdown"
          subtitle="Where the cost of a crate of eggs is built from, per crate and as a share of the total."
          footnote="Cost components are read from the per-site egg cost transferred out of the layer houses."
        >
          <CrateCostBreakdownTable rows={e.poultry.crateCostBreakdown} />
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 5 — Stress-test simulator */}
      <section id="exec-5" className="scroll-mt-16">
        <InstitutionalChartFrame
          index="05"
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
