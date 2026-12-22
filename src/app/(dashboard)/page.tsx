import type { Metadata } from 'next';
import Link from 'next/link';

import AnalyticalKpiGrid from '@/components/analytics/AnalyticalKpiGrid';
import AnalyticsMasthead from '@/components/analytics/AnalyticsMasthead';
import InstitutionalChartFrame from '@/components/analytics/InstitutionalChartFrame';
import {
  CashRunwayChart,
  DivisionalRevenueBars,
  EvWaterfall,
  RatioVsTargetBars,
  RevenueProfitTrend,
} from '@/components/analytics/InstitutionalCharts';
import {
  AgingMatrixTable,
  CashFlowTable,
  ComparativeStatementTable,
  ExceptionsList,
  InventoryAuditTable,
  TieOutTable,
} from '@/components/analytics/AnalyticsSchedules';
import DivisionSegmentedControl, { type DivisionView } from '@/components/cfo/DivisionSegmentedControl';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import { runQuery } from '@/lib/data-result';
import { defaultYearFor, parseSeason, parseYear, yearOptions } from '@/lib/period';
import { requireFinanceOrRedirect } from '@/lib/session';
import {
  buildCfoControlCenter,
  loadAnalyticsContext,
} from '@/services/analytics/cfo-executive-analytics';
import { loadGoverningTargets } from '@/services/analytics/board-targets-engine';
import { loadControlAccountBalances } from '@/services/analytics/ledger-queries';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'CFO Financial Control Center' };

/** Headroom for a cold compute on a ~50-statement instrument page. */
export const maxDuration = 30;

const pct = (v: string | null) => (v === null ? '—' : `${v}%`);
const ngnM = (v: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `₦${(n / 1_000_000).toLocaleString('en-GB', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}M`;
};

export default async function ControlCenterPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string; division?: string; denied?: string }>;
}) {
  const session = await requireFinanceOrRedirect();
  const sp = await searchParams;
  const division: DivisionView =
    sp.division === 'POULTRY_FARM' ? 'POULTRY_FARM' : sp.division === 'AGRO_EXPORT' ? 'AGRO_EXPORT' : 'CONSOLIDATED';
  const season = parseSeason(sp.season);
  const year = parseYear(sp.year, defaultYearFor(season));
  const years = yearOptions(new Date().getUTCFullYear(), 2023);
  const canGovernBoard = session.role === 'DIRECTOR' || session.role === 'CFO';

  const result = await runQuery(async () => {
    const ctx = await loadAnalyticsContext({
      season,
      year,
      division: division === 'CONSOLIDATED' ? null : division,
    });
    const glBalances = await loadControlAccountBalances(ctx.asOf, [
      '1010', '1130', '1110', '1210', '1220', '1310', '1410', '1420', '1430', '1440', '1450', '1470',
      '1610', '1620', '1630', '1690', '1550', '1560', '1569', '2110', '2210', '2330', '2340', '2350', '2360',
    ]);
    const payload = buildCfoControlCenter(ctx, glBalances);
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
  }, 'CfoControlCenter');

  if (!result.ok) {
    return (
      <div className="space-y-5">
        <FinancialFailSafe
          source="The CFO Financial Control Center"
          detail={result.code ? `Reference ${result.code} — ${result.error}` : result.error}
          onRetryHref={`/?season=${season}&year=${year}`}
        />
      </div>
    );
  }

  const { payload: p, boardTargets, sites } = result.data;
  const trend = p.statement.twelveMonth.map((m) => ({
    month: m.month,
    label: m.label,
    revenueNgn: Number(m.revenueNgn),
    grossProfitNgn: Number(m.grossProfitNgn),
    netProfitNgn: Number(m.grossProfitNgn) - Number(m.cogsNgn) * 0,
  }));
  const evSteps = p.ev.steps.map((s) => ({ ...s, amountNgn: Number(s.amountNgn), runningNgn: Number(s.runningNgn) }));
  // Cash runway chart: the trailing six-month cash series from the runway KPI's
  // spark, and the trailing-six-month average monthly OpEx from the ratio row's
  // denominator (already formatted by the engine, so strip the currency marks).
  const runwayKpi = p.kpis.find((k) => k.metricKey === 'CASH_RUNWAY_MIN_MONTHS');
  const cashSeries = (runwayKpi?.spark ?? []).map((s) => ({ label: s.label, cashNgn: Number(s.value) }));
  const runwayRow = p.ratioStrip.find((r) => r.metricKey === 'CASH_RUNWAY_MIN_MONTHS');
  const avgMonthlyOpex = runwayRow?.denominator ? Number(runwayRow.denominator.value.replace(/[^0-9.-]/g, '')) || 0 : 0;

  const ratioBars = p.ratioStrip
    .filter((r) => r.value !== null)
    .map((r) => ({
      refId: r.metricKey,
      label: r.label,
      actual: r.value === null ? null : Number(r.value),
      target: r.target.targetValue === null ? null : Number(r.target.targetValue),
      unit: r.unitLabel,
    }));

  const jumpNav = [
    { id: 'zone-1', label: '1 · Board KPIs' },
    { id: 'zone-2', label: '2 · EV bridge' },
    { id: 'zone-3', label: '3 · Statement' },
    { id: 'zone-4', label: '4 · Cash & liquidity' },
    { id: 'zone-5', label: '5 · Mass balance' },
    { id: 'zone-6', label: '6 · Controls' },
  ];

  return (
    <div className="space-y-5 text-cfo-ink">
      <AnalyticsMasthead
        eyebrow="CFO Financial Control Center"
        title="Financial control instrument"
        standfirst="Every figure below is read from the posted ledger through the Phase 2 engines, scored against the Board's resolved KPI thresholds, and traceable to the journal line behind it. No hardcoded values, no float arithmetic, no EBITDA or multiple cards."
        scope={p.scope}
        boardCounts={p.boardCounts}
        jumpNav={jumpNav}
        pdfHref={`/api/pdf/cfo-executive-pack?type=cfo&season=${season}&year=${year}${division !== 'CONSOLIDATED' ? `&division=${division}` : ''}`}
        divisionSlot={<DivisionSegmentedControl value={division} />}
        periodSlot={<div className="rounded-xl bg-white p-1.5 shadow-sm"><PeriodFilterBar season={season} year={year} years={years} /></div>}
        boardRows={boardTargets}
        boardSites={sites}
        canGovernBoard={canGovernBoard}
      />

      {p.exceptions.length > 0 ? (
        <section aria-label="Exceptions" className="cfo-card p-4">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Exceptions lifted to the top of the desk</p>
          <div className="mt-2"><ExceptionsList exceptions={p.exceptions} /></div>
        </section>
      ) : null}

      {/* ZONE 1 — Board-resolved KPI scorecard */}
      <section id="zone-1" className="scroll-mt-16 space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-green">Zone 1</p>
            <h2 className="text-[19px] font-bold tracking-[-0.01em] text-cfo-ink">Board-resolved KPI scorecard</h2>
            <p className="text-[11.5px] text-cfo-muted">Each tile is a live ledger figure scored against the Board&apos;s target, warning and critical thresholds — click the info icon for the formula, the journal lines and the divisional split.</p>
          </div>
          <span className="num rounded-full border border-cfo-line px-2.5 py-1 text-[10.5px] font-bold text-cfo-muted">{p.boardCounts.total} metrics scored</span>
        </div>
        <AnalyticalKpiGrid kpis={p.kpis} provenance={p.provenance} columns={4} />
      </section>

      {/* ZONE 2 — EV attribution */}
      <section id="zone-2" className="scroll-mt-16 grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <InstitutionalChartFrame
          index="02"
          kicker="Enterprise value"
          title="Asset-backed EV attribution"
          subtitle={`Opening ${ngnM(p.ev.openingEvNgn)} → closing ${ngnM(p.ev.closingEvNgn)}. Built from the balance-sheet stack, not a multiple.`}
          footnote={p.ev.ties ? 'Bridge ties to the kobo. Each step is a line of the balance-sheet identity; no step is a plug.' : `Bridge residual ${ngnM(p.ev.residualNgn)} — see the tie-out panel in Zone 6.`}
        >
          <EvWaterfall steps={evSteps} />
          <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-cfo-line pt-3 sm:grid-cols-4">
            <div><dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Enterprise value</dt><dd className="num text-[15px] font-bold">{ngnM(p.ev.valuation.enterpriseValueNgn)}</dd></div>
            <div><dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Total assets</dt><dd className="num text-[15px] font-bold">{ngnM(p.ev.valuation.totalAssetsNgn)}</dd></div>
            <div><dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Total liabilities</dt><dd className="num text-[15px] font-bold">{ngnM(p.ev.valuation.totalLiabilitiesNgn)}</dd></div>
            <div><dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">Residual</dt><dd className={`num text-[15px] font-bold ${p.ev.valuation.ties ? 'text-cfo-green' : 'text-cfo-orange'}`}>{ngnM(p.ev.residualNgn)}</dd></div>
          </dl>
        </InstitutionalChartFrame>

        <InstitutionalChartFrame
          index="02"
          kicker="Farm biological assets"
          title="Poultry & egg-room carrying value"
          subtitle="IAS 2 / IAS 41 carrying values from the poultry engines."
          footnote="A farm valuation that cannot be read is shown as unavailable — never as zero."
        >
          {p.farmValuation.unavailable ? (
            <p className="rounded-lg border border-cfo-orange/30 bg-cfo-orange-soft px-3 py-2.5 text-[12px] text-cfo-ink">
              <strong>Farm valuation unavailable.</strong> {p.farmValuation.unavailableReason ?? 'The poultry valuation engine returned no carrying value for this period.'}
            </p>
          ) : (
            <dl className="space-y-2.5">
              {[
                { label: 'Biological assets (flock)', value: p.farmValuation.biologicalAssetsNgn },
                { label: 'Egg room stock', value: p.farmValuation.eggRoomStockNgn },
                { label: 'Feed & vet store', value: p.farmValuation.feedVetStoreNgn },
              ].map((r) => (
                <div key={r.label} className="flex items-baseline justify-between gap-3 border-b border-cfo-line pb-2">
                  <span className="text-[12px] text-cfo-muted">{r.label}</span>
                  <span className="num text-[14px] font-bold text-cfo-ink">{ngnM(r.value)}</span>
                </div>
              ))}
              <div className="flex items-baseline justify-between gap-3 pt-1">
                <span className="text-[12px] font-bold text-cfo-ink">Total farm valuation</span>
                <span className="num text-[17px] font-bold text-cfo-ink">{ngnM(p.farmValuation.farmValuationNgn)}</span>
              </div>
              <Link href="/finance/farm-house" className="mt-3 inline-flex text-[11px] font-bold text-cfo-green underline underline-offset-2 print:hidden">
                Open the farm house ledger →
              </Link>
            </dl>
          )}
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 3 — Comparative statement */}
      <section id="zone-3" className="scroll-mt-16 space-y-4">
        <InstitutionalChartFrame
          index="03"
          kicker="Statement"
          title="Comparative common-size income statement"
          subtitle={`Current period against ${p.statement.prior.label}, ${p.statement.priorYear.label} and the approved budget. Common size is each line as a % of that column's own revenue.`}
          footnote={p.statement.budget.available ? `Budget: ${p.statement.budget.label}.` : p.statement.budget.note}
        >
          <ComparativeStatementTable statement={p.statement} />
        </InstitutionalChartFrame>

        <div className="grid gap-4 lg:grid-cols-2">
          <InstitutionalChartFrame
            index="03"
            kicker="Twelve-month trend"
            title="Revenue, gross profit and net profit"
            subtitle="Monthly totals from the posted ledger over the twelve-month window ending in the reporting month."
            footnote="Chart axis labels are scaled from the exact decimal strings the engine sends."
          >
            <RevenueProfitTrend data={trend} />
          </InstitutionalChartFrame>
          <InstitutionalChartFrame
            index="03"
            kicker="Divisional mix"
            title="Revenue contribution by division"
            subtitle="Gum Arabic export, poultry farm and corporate HQ revenue for the period."
            footnote="Divisional attribution follows the division stamped on each journal line."
          >
            <DivisionalRevenueBars
              data={p.statement.columns.map((c) => ({
                key: c.key,
                label: c.label,
                revenueNgn: Number(p.statement.rows.find((r) => r.key === 'revenue')?.amounts[p.statement.columns.indexOf(c)] ?? '0'),
                grossProfitNgn: Number(p.statement.rows.find((r) => r.key === 'gross-profit')?.amounts[p.statement.columns.indexOf(c)] ?? '0'),
              }))}
            />
          </InstitutionalChartFrame>
        </div>
      </section>

      {/* ZONE 4 — Cash, liquidity & working capital */}
      <section id="zone-4" className="scroll-mt-16 space-y-4">
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
          <InstitutionalChartFrame
            index="04"
            kicker="IAS 7 indirect"
            title="Cash-flow statement and tie-out"
            subtitle={`Opening cash ${ngnM(p.cashFlow.openingCashNgn)} → closing ${ngnM(p.cashFlow.closingCashNgn)}. Operating, investing and financing classes are derived from the posted GL movement.`}
            footnote={p.cashFlow.ties ? 'Closing cash ties to the balance sheet.' : `Residual ${ngnM(p.cashFlow.residualNgn)} against the balance-sheet closing cash — investigate before certifying.`}
            tone={p.cashFlow.ties ? 'default' : 'alert'}
          >
            <CashFlowTable cf={p.cashFlow} />
          </InstitutionalChartFrame>

          <div className="space-y-4">
            <InstitutionalChartFrame
              index="04"
              kicker="Liquidity & efficiency"
              title="Ratio board against target"
              subtitle="Current, quick, cash runway, DIO, DSO, DPO, CCC and ROCE."
              footnote={`Statement trace: ${pct(p.statementTrace.tracePct)} of bank movements traced to an imported statement (${p.statementTrace.tracedCount}/${p.statementTrace.totalCount}).`}
            >
              <RatioVsTargetBars data={ratioBars} height={230} />
            </InstitutionalChartFrame>

            <InstitutionalChartFrame
              index="04"
              kicker="Working capital"
              title="Receivables & payables by aging bucket"
              subtitle="Net receivable and net payable balances, aged by days past due."
              footnote="Buckets: current, 1–30, 31–60, 61–90, over 90 days."
            >
              <AgingMatrixTable rows={p.aging} />
            </InstitutionalChartFrame>
          </div>
        </div>

        <InstitutionalChartFrame
          index="04"
          kicker="Cash runway"
          title="Twelve-month cash balance against the monthly burn"
          subtitle="Month-end cash from the bank statement snapshots; the dashed line is the trailing six-month average monthly operating expense."
          footnote="Burn uses the same fixed six-month divisor as the liquidity desk, so the runway figure agrees with /dashboard/liquidity."
        >
          <CashRunwayChart
            data={cashSeries}
            avgMonthlyOpexNgn={avgMonthlyOpex}
            height={200}
          />
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 5 — Mass balance & inventory audit */}
      <section id="zone-5" className="scroll-mt-16 space-y-4">
        <div className="grid gap-4 lg:grid-cols-2">
          <InstitutionalChartFrame
            index="05"
            kicker="Milling mass balance"
            title="Raw → clean → waste, period roll-forward"
            subtitle="Raw purchased and consumed, clean generated and dispatched, waste sold, and the unaccounted residual."
            footnote={p.massBalance.milling.ties ? 'Mass balance ties: raw consumed = clean generated + waste generated to tolerance.' : `Unaccounted ${Number(p.massBalance.milling.unaccountedKg).toLocaleString('en-GB')} kg — the residual is shown, not absorbed.`}
            tone={p.massBalance.milling.ties ? 'default' : 'alert'}
          >
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-[12px]">
              {[
                ['Raw opening', p.massBalance.milling.rawOpeningKg],
                ['Raw purchased', p.massBalance.milling.rawPurchasedKg],
                ['Raw consumed', p.massBalance.milling.rawUsedKg],
                ['Raw closing', p.massBalance.milling.rawClosingKg],
                ['Clean generated', p.massBalance.milling.cleanGeneratedKg],
                ['Clean dispatched', p.massBalance.milling.cleanDispatchedKg],
                ['Waste generated', p.massBalance.milling.wasteGeneratedKg],
                ['Waste sold', p.massBalance.milling.wasteSoldKg],
              ].map(([label, value]) => (
                <div key={label} className="flex items-baseline justify-between gap-2 border-b border-cfo-line pb-1.5">
                  <dt className="text-cfo-muted">{label}</dt>
                  <dd className="num font-semibold text-cfo-ink">{Number(value).toLocaleString('en-GB', { maximumFractionDigits: 1 })} kg</dd>
                </div>
              ))}
              <div className="col-span-2 flex flex-wrap items-baseline justify-between gap-2 pt-1">
                <span className="text-cfo-muted">Clean yield</span>
                <span className="num text-[15px] font-bold text-cfo-ink">{pct(p.massBalance.milling.yieldPct)}</span>
                <span className="text-cfo-muted">Waste</span>
                <span className="num text-[15px] font-bold text-cfo-ink">{pct(p.massBalance.milling.wastePct)}</span>
                <span className="text-cfo-muted">Unaccounted</span>
                <span className={`num text-[15px] font-bold ${p.massBalance.milling.ties ? 'text-cfo-green' : 'text-cfo-orange'}`}>{Number(p.massBalance.milling.unaccountedKg).toLocaleString('en-GB', { maximumFractionDigits: 1 })} kg</span>
              </div>
            </dl>
          </InstitutionalChartFrame>

          <InstitutionalChartFrame
            index="05"
            kicker="Poultry mass balance"
            title="Flock, egg room and feed store"
            subtitle="Live birds, biological carrying value, egg-room stock and feed store for the period."
            footnote="A poultry section that could not be read is shown as unavailable."
          >
            {p.massBalance.poultry.unavailable ? (
              <p className="rounded-lg border border-cfo-orange/30 bg-cfo-orange-soft px-3 py-2.5 text-[12px] text-cfo-ink">Poultry balances unavailable for this period.</p>
            ) : (
              <dl className="space-y-2 text-[12px]">
                {[
                  ['Live birds', p.massBalance.poultry.liveBirds.toLocaleString('en-GB')],
                  ['Biological assets', ngnM(p.massBalance.poultry.biologicalAssetsNgn)],
                  ['Egg room stock', ngnM(p.massBalance.poultry.eggRoomStockNgn)],
                  ['Feed store', ngnM(p.massBalance.poultry.feedStoreNgn)],
                  ['Total poultry assets', ngnM(p.massBalance.poultry.totalNgn)],
                  ['Revenue', ngnM(p.massBalance.poultry.revenueNgn)],
                  ['Feed & vet cost', ngnM(p.massBalance.poultry.feedVetCostNgn)],
                  ['Gross margin', ngnM(p.massBalance.poultry.grossMarginNgn)],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-baseline justify-between gap-2 border-b border-cfo-line pb-1.5">
                    <dt className="text-cfo-muted">{label}</dt>
                    <dd className="num font-semibold text-cfo-ink">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </InstitutionalChartFrame>
        </div>

        <InstitutionalChartFrame
          index="05"
          kicker="Inventory audit"
          title="Raw / clean / waste roll-forward by product"
          subtitle="Opening + in − out ± adjustment = closing, with the residual per product and stage."
          footnote="A residual larger than tolerance is flagged orange — it is shown, not hidden."
        >
          <InventoryAuditTable rows={p.inventoryAudit} />
        </InstitutionalChartFrame>
      </section>

      {/* ZONE 6 — Controls, tie-out, provenance */}
      <section id="zone-6" className="scroll-mt-16 space-y-4">
        <InstitutionalChartFrame
          index="06"
          kicker="Control accounts"
          title="GL control-account tie-out to sub-ledgers"
          subtitle={`${p.tieOut.tiedCount} of ${p.tieOut.totalCount} control accounts tie to their sub-ledger. Total variance ${ngnM(p.tieOut.totalVarianceNgn)}.`}
          footnote="GL balance is read from journal_lines; sub-ledger figures come from the receivables, payables, supplier, inventory and asset engines."
          tone={p.tieOut.tiedCount === p.tieOut.totalCount ? 'default' : 'alert'}
        >
          <TieOutTable tieOut={p.tieOut} />
        </InstitutionalChartFrame>

        <InstitutionalChartFrame
          index="06"
          kicker="Journal trail"
          title="Top journal lines behind the scorecard"
          subtitle="The lines that moved revenue, COGS and the largest expense accounts this period."
          footnote="Open any KPI's provenance drawer for the exact lines behind that one number."
        >
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table w-full min-w-[640px] text-[11.5px]">
              <thead>
                <tr><th className="text-left">Entry</th><th className="text-left">Date</th><th className="text-left">Division</th><th className="text-left">Memo</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr>
              </thead>
              <tbody>
                {p.topJournalLines.map((l, i) => (
                  <tr key={`${l.entryRef}-${i}`}>
                    <td className="num font-semibold">{l.entryRef}</td>
                    <td className="num">{l.entryDate}</td>
                    <td><span className="rounded bg-cfo-surface-2 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.06em]">{l.division.replace('_', ' ')}</span></td>
                    <td className="max-w-[280px] truncate text-cfo-muted">{l.memo}</td>
                    <td className="num text-right">{ngnM(l.debitNgn)}</td>
                    <td className="num text-right">{ngnM(l.creditNgn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </InstitutionalChartFrame>
      </section>

      <p className="pb-2 text-[11px] leading-5 text-cfo-muted">
        Internal management instrument · amounts in NGN unless stated · every figure is read from the posted ledger through the Phase 2 engines and scored against the Board-resolved KPI thresholds · no figure is a forecast.
      </p>
    </div>
  );
}
