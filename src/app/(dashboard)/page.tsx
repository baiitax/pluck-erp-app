import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  BsBank,
  BsBoxSeam,
  BsCashStack,
  BsExclamationTriangle,
  BsGraphUpArrow,
  BsShieldCheck,
} from 'react-icons/bs';

import AccountingExceptionsGrid from '@/components/cfo/AccountingExceptionsGrid';
import ControlStatusRibbon from '@/components/cfo/ControlStatusRibbon';
import ControlSummaryStrip from '@/components/cfo/ControlSummaryStrip';
import PnlHeroBand from '@/components/cfo/PnlHeroBand';
import SectionUnavailable from '@/components/cfo/SectionUnavailable';
import ExpandableInventoryLedger from '@/components/cfo/ExpandableInventoryLedger';
import FinancialCharts from '@/components/cfo/FinancialCharts';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PhysicalMovementChain from '@/components/cfo/PhysicalMovementChain';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import DivisionSegmentedControl, { type DivisionView } from '@/components/cfo/DivisionSegmentedControl';
import FarmDivisionBand from '@/components/cfo/FarmDivisionBand';
import FarmValuationCard from '@/components/cfo/FarmValuationCard';
import ValuationBridgeCard from '@/components/cfo/ValuationBridgeCard';
import { InventoryCompositionChart, ProfitTrendChart } from '@/components/cfo/FinancialCharts';
import { requireFinanceOrRedirect } from '@/lib/session';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { runQuery } from '@/lib/data-result';
import { getControlCenterDataResilient, type ControlCenterData } from '@/lib/queries/control-center';
import { kgFormat, moneyCompact, moneyNGN, toDecimal } from '@/lib/money';
import { toDonutDto, toProfitTrendDto } from '@/lib/serializers';

export const metadata: Metadata = { title: 'CFO Financial Control Center' };

/** Headroom for a cold Neon compute on a ~48-statement page (see control-center). */
export const maxDuration = 30;

/**
 * Flagship CFO Financial Control Center (DIRECTOR / CFO only).
 *
 * Every figure is read from the live ledger through the Phase 2 engines —
 * zero hardcoded values, zero float arithmetic, zero EBITDA/multiple cards.
 * A failed query renders `<FinancialFailSafe />`, never ₦0.00.
 */
export default async function ControlCenterPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string; denied?: string; division?: string }>;
}) {
  await requireFinanceOrRedirect();
  const sp = await searchParams;
  const division: DivisionView = sp.division === 'POULTRY_FARM' ? 'POULTRY_FARM' : sp.division === 'AGRO_EXPORT' ? 'AGRO_EXPORT' : 'CONSOLIDATED';
  const year = parseYear(sp.year, defaultYearFor(parseSeason(sp.season)));
  const season = parseSeason(sp.season);
  const period = resolvePeriod(season, year);
  const todayUtc = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
  const years = yearOptions(new Date().getUTCFullYear(), 2023);

  const result = await runQuery(() => getControlCenterDataResilient(season, year), 'ControlCenter');

  return (
    <div className="space-y-5">
      {sp.denied && (
        <div
          role="alert"
          className="cfo-card border-cfo-orange/40 bg-cfo-orange-soft px-4 py-2.5 text-[12px] font-semibold text-cfo-orange print:hidden"
        >
          Access denied — that page requires a Director or CFO role.
        </div>
      )}

      {/* ---------------- Executive header ---------------- */}
      <header className="cfo-print-only mb-4 border-b border-slate-300 pb-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Pluck Agro Allied Limited</p>
        <h2 className="text-lg font-bold text-black">CFO Financial Control Center — {period.label}</h2>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-slate-200/80 pb-5">
        <div className="min-w-0">
          <nav aria-label="Breadcrumb" className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
            <span>Executive analytics</span>
            <span aria-hidden className="text-slate-300">/</span>
            <span className="text-slate-600">Control center</span>
          </nav>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-semibold tracking-[-0.02em] text-slate-900 sm:text-2xl print:hidden">
              CFO Financial Control Center
            </h2>
            <PeriodStatusJewel period={period} todayUtc={todayUtc} />
          </div>
          <p className="mt-2 max-w-3xl text-[12.5px] leading-relaxed text-slate-500">
            <span className="font-medium text-slate-700">{period.label}</span> ·{' '}
            <span className="num">{period.start.toLocaleDateString('en-GB', { timeZone: 'UTC' })}</span> —{' '}
            <span className="num">{period.lastDay.toLocaleDateString('en-GB', { timeZone: 'UTC' })}</span> · All amounts in NGN unless stated ·
            Enterprise value is the asset-backed accounting identity.
          </p>
        </div>
        <div className="flex flex-col items-end gap-2 print:hidden">
          <DivisionSegmentedControl value={division} />
          <PeriodFilterBar year={year} season={season} years={years} />
        </div>
      </div>

      {division === 'POULTRY_FARM' && result.ok && (
        <FarmDivisionBand data={result.data} season={season} year={year} href="/finance/farm-house" />
      )}

      {/* Farm valuation — shown in the CONSOLIDATED view as well as the poultry
          view: the farm is an asset of the group, not a footnote. */}
      {result.ok && (
        <FarmValuationCard data={result.data} season={season} year={year} href="/finance/farm-house" />
      )}

      {division === 'POULTRY_FARM' && (
        <p className="rounded-xl border border-[#DDE3DA] bg-[#EFF3ED] px-4 py-2.5 text-[11.5px] leading-5 text-[#5F6B57] print:hidden">
          Showing the poultry division. The export-division statements below are shown for context and are unchanged; the division band above is the poultry-only view.
        </p>
      )}

      {!result.ok ? (
        <FinancialFailSafe
          source="The CFO Financial Control Center"
          detail={result.code ? `Reference ${result.code} — ${result.error}` : result.error}
          onRetryHref={`/?season=${season}&year=${year}`}
        />
      ) : (
        <ControlCenterBody data={result.data} season={season} year={year} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Body
// ---------------------------------------------------------------------------

function ControlCenterBody({
  data,
  season,
  year,
}: {
  data: ControlCenterData;
  season: string;
  year: number;
}) {
  const bs = data.balanceSheet;
  const pnl = data.pnl;
  const is = data.incomeStatement;
  // A section whose engine failed renders its own card, in place — the rest of
  // the control center stands.
  const gapFor = (section: string) => data.summary.gaps.find((g) => g.section === section);
  const coreGap = gapFor('incomeStatement') ?? gapFor('balanceSheet') ?? gapFor('valuation');

  const trend = toProfitTrendDto(
    data.monthly.map((m) => ({
      month: m.month,
      label: m.label,
      revenueNgn: m.revenueNgn,
      cogsNgn: m.cogsNgn,
      grossProfitNgn: m.grossProfitNgn,
    })),
  );
  const compositionByProduct = toDonutDto(data.inventoryCompositionByProduct);

  // Prior-period deltas for the hero band. Percentage change is suppressed
  // against a zero or negative base; only direction + absolute move is shown.
  const prior = data.priorPeriod;
  const delta = (current: string, before: string) => {
    if (prior.unavailable) return { dir: null as null | 1 | -1 | 0, display: null as string | null, pct: null as string | null };
    const cur = toDecimal(current);
    const pre = toDecimal(before);
    const diff = cur.minus(pre);
    if (diff.isZero()) return { dir: 0 as const, display: 'no change', pct: null };
    const dir: 1 | -1 = diff.gt(0) ? 1 : -1;
    const abs = diff.abs();
    const compact =
      abs.gte(1_000_000_000)
        ? `₦${abs.div(1_000_000_000).toDecimalPlaces(2).toFixed(2)} B`
        : abs.gte(1_000_000)
          ? `₦${abs.div(1_000_000).toDecimalPlaces(1).toFixed(1)} M`
          : `₦${abs.toDecimalPlaces(0).toFixed(0)}`;
    const pct = pre.gt(0) ? `${diff.div(pre).times(100).abs().toFixed(1)}%` : null;
    return { dir, display: `${dir > 0 ? '+' : '−'}${compact}`, pct };
  };

  return (
    <>
      {/* 1 — Control status ribbon */}
      <ControlStatusRibbon
        periodLabel={data.ribbon.periodLabel}
        windowLabel={data.ribbon.windowLabel}
        closingFxLabel={data.ribbon.closingFxLabel}
        closingFxDate={data.fx.closingDate}
        closingFxAgeDays={data.fxAgeDays}
        bridgeNumber={moneyCompact(data.valuation.enterpriseValueNgn, 'NGN')}
        bridgeTies={data.ribbon.bridgeTies}
        bridgeResidual={data.ribbon.bridgeResidual}
        openPoPipelineCount={data.ribbon.openPoPipelineCount}
      />

      {data.degraded && (
        <div
          role="status"
          className="cfo-card border-cfo-orange/45 bg-cfo-orange-soft px-4 py-2.5 text-[11.5px] font-semibold text-cfo-ink print-avoid-break"
        >
          Partially loaded — {data.summary.gaps.length} of the sections below could not be read from the ledger
          {': '}
          <span className="font-normal">
            {data.summary.gaps.map((g) => g.label).join(', ')}. Those cards say so; every other figure is live.
          </span>
        </div>
      )}

      {/* 1b — Control summary: verdict, worst three, prior-period deltas */}
      {/* The prior-period deltas now live in the P&L hero band (which carries
          revenue, COGS, gross, net, operating and EV moves). The strip keeps
          the verdict, the worst three and the "not comparable" reason. */}
      <ControlSummaryStrip
        summary={{ severity: data.summary.severity, top: data.summary.top }}
        prior={data.priorPeriod}
      />

      {/* 1c — P&L hero: the numbers a Director is accountable for.
          (D4: this replaces the EV card as the page's largest element.) */}
      {coreGap ? null : (
        <PnlHeroBand
          periodLabel={data.period.label}
          priorLabel={prior.label}
          priorAvailable={!prior.unavailable}
          revenue={{
            label: 'Net Export Revenue',
            value: is.netExportRevenueNgn,
            display: moneyCompact(is.netExportRevenueNgn, 'NGN'),
            exact: moneyNGN(is.netExportRevenueNgn),
            caption: `Export ${moneyCompact(is.exportRevenueNgn, 'NGN', { code: false })} + waste ${moneyCompact(is.wasteRevenueNgn, 'NGN', { code: false })}`,
            kind: 'base',
            deltaDisplay: delta(is.netExportRevenueNgn, prior.netExportRevenueNgn).display,
            deltaPct: delta(is.netExportRevenueNgn, prior.netExportRevenueNgn).pct,
            deltaDirection: delta(is.netExportRevenueNgn, prior.netExportRevenueNgn).dir,
          }}
          cogs={{
            label: 'Cost of Sales',
            value: is.cogsNgn,
            display: moneyCompact(is.cogsNgn, 'NGN'),
            exact: moneyNGN(is.cogsNgn),
            caption: `Raw ${moneyCompact(is.cogsRawNgn, 'NGN', { code: false })} + conversion ${moneyCompact(is.cogsConversionNgn, 'NGN', { code: false })} less waste NRV ${moneyCompact(is.cogsWasteNrvCreditNgn, 'NGN', { code: false })}`,
            kind: 'deduct',
            invertColour: true,
            deltaDisplay: delta(is.cogsNgn, prior.cogsNgn).display,
            deltaPct: delta(is.cogsNgn, prior.cogsNgn).pct,
            deltaDirection: delta(is.cogsNgn, prior.cogsNgn).dir,
          }}
          grossProfit={{
            label: 'Gross Profit',
            value: is.grossProfitNgn,
            display: moneyCompact(is.grossProfitNgn, 'NGN'),
            exact: moneyNGN(is.grossProfitNgn),
            marginPct: pnl.grossMarginPct,
            emphasise: true,
            deltaDisplay: delta(is.grossProfitNgn, prior.grossProfitNgn).display,
            deltaPct: delta(is.grossProfitNgn, prior.grossProfitNgn).pct,
            deltaDirection: delta(is.grossProfitNgn, prior.grossProfitNgn).dir,
          }}
          netProfit={{
            label: 'Net Profit',
            value: is.netProfitNgn,
            display: moneyCompact(is.netProfitNgn, 'NGN'),
            exact: moneyNGN(is.netProfitNgn),
            marginPct: pnl.netMarginPct,
            emphasise: true,
            caption: `After operating expenses, ${moneyCompact(is.stockWriteOffNgn, 'NGN', { code: false })} stock write-off and ${moneyCompact(is.directorDrawNgn, 'NGN', { code: false })} director draws`,
            deltaDisplay: delta(is.netProfitNgn, prior.netProfitNgn).display,
            deltaPct: delta(is.netProfitNgn, prior.netProfitNgn).pct,
            deltaDirection: delta(is.netProfitNgn, prior.netProfitNgn).dir,
          }}
          costRatioNote={`Cost of sales ratio ${toDecimal(is.netExportRevenueNgn).gt(0) ? `${toDecimal(is.cogsNgn).div(toDecimal(is.netExportRevenueNgn)).times(100).toFixed(1)}% of revenue` : 'not measurable'} · operating profit ${moneyCompact(pnl.operatingProfitNgn, 'NGN')} (${pnl.operatingMarginPct}) ${delta(pnl.operatingProfitNgn, prior.operatingProfitNgn).display ?? ''} · enterprise value ${moneyCompact(data.valuation.enterpriseValueNgn, 'NGN')} ${delta(data.valuation.enterpriseValueNgn, prior.enterpriseValueNgn).display ?? ''} vs ${prior.label}`}
        />
      )}

      {/* 2 — Physical movement chain */}
      {gapFor('chain') ? (
        <SectionUnavailable gap={gapFor('chain')!} what="The physical movement chain" />
      ) : (
      <PhysicalMovementChain
        rawPurchasedKg={data.chain.rawPurchasedKg}
        rawProcessedKg={data.chain.rawProcessedKg}
        cleanGeneratedKg={data.chain.cleanGeneratedKg}
        wasteGeneratedKg={data.chain.wasteGeneratedKg}
        cleanDispatchedKg={data.chain.cleanDispatchedKg}
        wasteSoldKg={data.chain.wasteSoldKg}
        unaccountedKg={data.chain.unaccountedKg}
        cleanPlusWasteExceedsRaw={data.chain.cleanPlusWasteExceedsRaw}
        yieldPct={data.chain.yieldPct}
        wastePct={data.chain.wastePct}
        unaccountedPct={data.chain.unaccountedPct}
      />
      )}

      {/* 3 — Balance sheet snapshot */}
      {coreGap ? (
        <SectionUnavailable gap={coreGap} what="The balance sheet snapshot" />
      ) : (
      <section aria-label="Balance sheet snapshot">
        <SectionHeading
          title="Balance Sheet Snapshot"
          description="Assets and obligations as of the reporting date. Each card cites the ledger it is computed from."
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 print:grid-cols-6 print:gap-2">
          <KpiCard
            label="Cash & Equivalents"
            value={moneyCompact(bs.cashNgn, 'NGN')}
            sub={`NGN ${moneyCompact(data.bankTotals.ngnAccountNgn, 'NGN', { code: false })} · USD ${moneyCompact(data.bankTotals.usdAccountUsd, 'USD', { code: false })}`}
            footnote="bank_closing_balances"
            icon={<BsCashStack size={14} />}
            tone="green"
            href="#treasury-liquidity"
            linkLabel="Open treasury liquidity"
          />
          <KpiCard
            label="Trade Receivables"
            value={moneyCompact(bs.tradeReceivablesNgn, 'NGN')}
            sub={`${data.customers.length} open customer position${data.customers.length === 1 ? '' : 's'}`}
            footnote="purchase_orders − customer_payments"
            icon={<BsGraphUpArrow size={14} />}
            tone="blue"
            href="/sales/customer-payments"
            linkLabel="Open customer payments"
          />
          <KpiCard
            label="Total Inventories"
            value={moneyCompact(bs.totalInventoriesNgn, 'NGN')}
            sub={`${kgFormat(bs.cleanKg, { decimals: 0 })} clean · ${kgFormat(bs.rawKg, { decimals: 0 })} raw`}
            footnote={bs.inventoryClosingNote ?? 'IAS 2: AVCO raw + clean cost + waste NRV'}
            icon={<BsBoxSeam size={14} />}
            tone="blue"
            href="/inventory/reconciliation"
            linkLabel="Open stock reconciliation"
          />
          <KpiCard
            label="Total Payables"
            value={moneyCompact(bs.totalPayablesNgn, 'NGN')}
            sub={`Corp ${moneyCompact(bs.corporatePayablesNgn, 'NGN', { code: false })} · Trade ${moneyCompact(bs.tradeCreditorsNgn, 'NGN', { code: false })}`}
            footnote="corporate_payables + trade creditors"
            icon={<BsBank size={14} />}
            tone="red"
            href="/finance/payables"
            linkLabel="Open payables"
          />
          <KpiCard
            label="Fixed Assets"
            value={moneyCompact(bs.fixedAssetsNgn, 'NGN')}
            sub="Net book value (PPE)"
            footnote="fixed_assets.net_book_value_ngn"
            icon={<BsShieldCheck size={14} />}
            tone="slate"
            href="/treasury/fixed-assets"
            linkLabel="Open fixed assets"
          />
          <KpiCard
            label="Supplier Credit"
            value={moneyCompact(bs.supplierCreditNgn, 'NGN')}
            sub="Prepaid advances (asset)"
            footnote="supplier_advances − approved deliveries"
            icon={<BsGraphUpArrow size={14} />}
            tone="green"
            href="/procurement/supplier-advances"
            linkLabel="Open supplier advances"
          />
        </div>
      </section>
      )}

      {/* 4 — Supporting P&L lines (the hero carries revenue, GP and net) */}
      {coreGap ? null : (
      <section aria-label="Supporting profit and loss lines">
        <SectionHeading
          title="From Gross Profit to Net Profit"
          description="The lines between the hero's gross and net figures. Every detail is in the IAS 2 statement below."
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 print:grid-cols-4 print:gap-2">
          <KpiCard
            label="Operating Expenses"
            value={moneyCompact(pnl.operatingExpensesNgn, 'NGN')}
            sub={`Logistics ${moneyCompact(is.exportLogisticsNgn, 'NGN', { code: false })} · Admin ${moneyCompact(is.adminOverheadNgn, 'NGN', { code: false })}`}
            footnote="expenses: EXPORT_LOGISTICS + ADMIN_OVERHEAD"
            icon={<BsBank size={14} />}
            tone="orange"
            href="/finance/expenses"
            linkLabel="Open expenses"
          />
          <KpiCard
            label="Operating Profit"
            value={moneyCompact(pnl.operatingProfitNgn, 'NGN')}
            sub={`Margin ${pnl.operatingMarginPct}`}
            footnote="Gross profit − operating expenses"
            icon={<BsGraphUpArrow size={14} />}
            tone={toDecimal(pnl.operatingProfitNgn).gte(0) ? 'green' : 'red'}
            href="#ias2-statement"
            linkLabel="See the statement"
          />
          <KpiCard
            label="Stock Write-Off"
            value={moneyCompact(is.stockWriteOffNgn, 'NGN')}
            sub={toDecimal(is.stockWriteOffNgn).gt(0) ? 'Posted count-reset expense' : 'No write-off in this period'}
            footnote="expenses: STOCK_WRITE_OFF (posted)"
            icon={<BsBoxSeam size={14} />}
            tone={toDecimal(is.stockWriteOffNgn).gt(0) ? 'red' : 'slate'}
            href="/inventory/reconciliation"
            linkLabel="Open reconciliation"
          />
          <KpiCard
            label="Director Draws"
            value={moneyCompact(is.directorDrawNgn, 'NGN')}
            sub="Equity distribution, not overhead"
            footnote="expenses: DIRECTOR_DRAW"
            icon={<BsCashStack size={14} />}
            tone="slate"
            href="/finance/expenses"
            linkLabel="Open expenses"
          />
        </div>
      </section>
      )}

      {/* 5 — Asset-backed valuation bridge */}
      {coreGap ? null : (
      <ValuationBridgeCard
        enterpriseValueNgn={data.valuation.enterpriseValueNgn}
        enterpriseValueDisplay={moneyCompact(data.valuation.enterpriseValueNgn, 'NGN')}
        asOfLabel={new Date(`${data.period.lastDay}T00:00:00Z`).toLocaleDateString('en-GB', {
          day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC',
        })}
        totalAssetsDisplay={moneyCompact(data.valuation.totalAssetsNgn, 'NGN')}
        totalLiabilitiesDisplay={moneyCompact(data.valuation.totalLiabilitiesNgn, 'NGN')}
        residualDisplay={data.valuation.residualNgn}
        ties={data.valuation.ties}
        steps={data.bridge}
        closingFx={data.fx.closing}
        investments={data.investments.rows}
      />
      )}

      {/* 6 — Monthly trend + the single inventory composition donut
          (D5: the donut used to be rendered in three places, two of them empty). */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3 print:hidden">
        <section className="cfo-card cfo-card-pad xl:col-span-2">
          <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
                Monthly Net Export Revenue · COGS · Gross Profit
              </h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                {data.period.label} · monthly buckets at period average FX ₦{data.fx.average}/USD.
                Revenue lands on the PO date and COGS on the dispatch date — a month with shipments
                but no new orders can read negative on paper; it is timing, not a trading loss.
              </p>
            </div>
          </header>
          <ProfitTrendChart data={trend} height={280} />
        </section>

        <section className="cfo-card cfo-card-pad">
          <header className="mb-2">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Inventory Carrying Value by Product
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              IAS 2 value at {data.period.reportingDate} · the only inventory composition chart on the page
            </p>
          </header>
          <InventoryCompositionChart
            data={compositionByProduct}
            height={230}
            centerLabel="Total inventory"
            centerValue={moneyCompact(bs.totalInventoriesNgn, 'NGN')}
            emptyNote={
              toDecimal(is.stockWriteOffNgn).gt(0)
                ? `Inventory is nil because ₦${moneyCompact(is.stockWriteOffNgn, 'NGN', { code: false }).replace('₦', '')} was written off in the count reset of 31 Oct. See the stock write-off line in the P&L and the reconciliation ledger.`
                : undefined
            }
          />
        </section>
      </div>

      {/* 7 — Detailed IAS 2 income statement */}
      {coreGap ? null : (
      <section id="ias2-statement" className="cfo-card overflow-hidden scroll-mt-24 print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
            IAS 2 Income Statement — {data.period.label}
          </h3>
          <p className="mt-0.5 text-[11px] text-cfo-muted">
            Direct factory conversion is capitalised into clean cost; waste NRV credits offset COGS at the
            dispatched share of clean production.
          </p>
        </header>

        {/* Revenue support — was every PO in the period backed by a shipment? */}
        {(!data.revenueSupport.supported || toDecimal(data.revenueSupport.unlinkedDispatchKg).gt(0)) && (
          <div
            className={`border-b border-cfo-line px-4 py-2.5 text-[11px] print:px-2 ${
              data.revenueSupport.supported ? 'bg-cfo-orange-soft' : 'bg-cfo-red-soft'
            }`}
          >
            <p className="font-semibold text-cfo-ink">
              Revenue support:&nbsp;
              {data.revenueSupport.supported
                ? 'every PO in the period has a shipment behind it.'
                : 'part of this revenue has no shipment behind it.'}
            </p>
            <p className="mt-0.5 text-cfo-muted">
              {toDecimal(data.revenueSupport.unlinkedDispatchKg).gt(0) && (
                <>
                  {kgFormat(data.revenueSupport.unlinkedDispatchKg)} kg shipped on dispatches that carry no
                  purchase-order link — the goods moved, the link is missing.{' '}
                </>
              )}
              {!data.revenueSupport.supported && (
                <>
                  {moneyNGN(data.revenueSupport.unsupportedRevenueNgn)} of PO value has no dispatch record at
                  all.
                </>
              )}
            </p>
          </div>
        )}

        <div className="grid grid-cols-1 gap-0 lg:grid-cols-2">
          <div className="overflow-x-auto border-b border-cfo-line lg:border-b-0 lg:border-r print:overflow-visible">
            <table className="cfo-table">
              <tbody>
                <StmtRow label="Export Sales (approved POs @ period avg FX)" value={is.exportRevenueNgn} />
                <StmtRow label="Waste / By-Product Sales" value={is.wasteRevenueNgn} />
                <StmtRow label="Net Export Revenue" value={is.netExportRevenueNgn} bold />
                <StmtRow label="Raw Material Consumed (dispatched kg × raw AVCO)" value={is.cogsRawNgn} negative />
                <StmtRow label="Allocated Direct Factory Conversion" value={is.cogsConversionNgn} negative />
                <StmtRow label="Less: Waste NRV Cost Offset" value={is.cogsWasteNrvCreditNgn} credit />
                <StmtRow label="Total COGS" value={is.cogsNgn} negative bold />
                <StmtRow label="Gross Profit" value={is.grossProfitNgn} bold highlight />
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <tbody>
                <StmtRow label="Gross Profit (brought forward)" value={is.grossProfitNgn} bold />
                <StmtRow label="Export Logistics & Port Charges" value={is.exportLogisticsNgn} negative />
                <StmtRow label="Admin & General Overhead" value={is.adminOverheadNgn} negative />
                {toDecimal(is.depreciationNgn).gt(0) && (
                  <StmtRow label="Depreciation (non-cash)" value={is.depreciationNgn} negative />
                )}
                <StmtRow label="Operating Profit" value={is.operatingProfitNgn} bold highlight />
                {toDecimal(is.stockWriteOffNgn).gt(0) && (
                  <StmtRow label="Stock write-off — count resets (posted expense)" value={is.stockWriteOffNgn} negative />
                )}
                <StmtRow label="Director Draws (equity distribution)" value={is.directorDrawNgn} negative />
                <StmtRow label="Net Profit" value={is.netProfitNgn} bold highlight />
                <tr>
                  <td className="text-[11px] text-cfo-muted" colSpan={2}>
                    Director draws are tracked in the DIRECTOR_DRAW cost bucket and presented as an equity
                    distribution, not an operating expense.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>
      )}

      {/* 8 — Expandable inventory ledger */}
      {gapFor('ledger') ? (
        <SectionUnavailable gap={gapFor('ledger')!} what="The inventory ledger and unit costing" />
      ) : (
      <ExpandableInventoryLedger products={data.ledger} season={season} year={year} />
      )}

      {/* 9 — Customer & supplier exposure. Single column: both tables are now
          wide (the supplier table carries seven columns), so a two-up grid left
          half the row empty. */}
      <div className="grid grid-cols-1 gap-5">
        {/* Trade receivables */}
        {gapFor('receivables') ? (
          <SectionUnavailable gap={gapFor('receivables')!} what="The trade receivables schedule" />
        ) : (
        <section className="cfo-card overflow-hidden print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Trade Receivables — Approved / Completed Unpaid POs
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Outstanding per customer in the contract currency, translated at closing FX ₦{data.fx.closing}/USD.
            </p>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Customer</th>
                  <th className="text-left">Ccy</th>
                  <th className="text-right">Invoiced</th>
                  <th className="text-right">Paid</th>
                  <th className="text-right">Net Owed</th>
                  <th className="text-right">NGN @ Closing</th>
                </tr>
              </thead>
              <tbody>
                {data.customers.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-[12px] text-cfo-muted">
                      No open receivables — every approved PO is fully settled.
                    </td>
                  </tr>
                )}
                {data.customers.map((c) => (
                  <tr key={`${c.legacyCode}-${c.currency}`}>
                    <td className="min-w-[160px]">
                      <span className="block font-semibold text-cfo-ink">{c.customerName}</span>
                      <span className="block font-mono text-[10px] text-cfo-muted">
                        {c.legacyCode} · {c.openPoCount} PO{c.openPoCount === 1 ? '' : 's'} · oldest {c.oldestPoDate}
                      </span>
                    </td>
                    <td className="text-[11px] font-semibold">{c.currency}</td>
                    <td className="cfo-num">{fmtCurrency(c.invoiced, c.currency)}</td>
                    <td className="cfo-num">{fmtCurrency(c.paid, c.currency)}</td>
                    <td className="cfo-num font-bold">{fmtCurrency(c.outstanding, c.currency)}</td>
                    <td className="cfo-num font-semibold">{moneyNGN(c.outstandingNgn)}</td>
                  </tr>
                ))}
                {data.customers.length > 0 && (
                  <tr className="bg-cfo-surface-2 font-bold">
                    <td colSpan={5}>Total trade receivables (NGN value)</td>
                    <td className="cfo-num">{moneyNGN(bs.tradeReceivablesNgn)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pending PO commercial pipeline callout */}
          <div className="m-4 rounded-xl border border-dashed border-cfo-orange/50 bg-cfo-orange-soft px-3.5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-cfo-orange">
                <BsExclamationTriangle size={12} aria-hidden />
                Pending PO Commercial Pipeline — NOT AUTOMATIC A/R
              </p>
              <span className="text-[11px] font-bold tabular text-cfo-ink">
                {moneyCompact(data.pipelineTotalNgn, 'NGN')}
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-cfo-muted">
              Purchase orders awaiting approval are commercial intent only. They are excluded from
              receivables and from enterprise value until approved by the CFO/Director.
            </p>
            {data.pipeline.length > 0 && (
              <div className="overflow-x-auto print:overflow-visible">
              <table className="cfo-table mt-2">
                <thead>
                  <tr>
                    <th className="text-left">PO</th>
                    <th className="text-left">Date</th>
                    <th className="text-left">Customer</th>
                    <th className="text-right">Amount</th>
                    <th className="text-right">NGN Value</th>
                  </tr>
                </thead>
                <tbody>
                  {data.pipeline.map((p) => (
                    <tr key={p.poNumber}>
                      <td className="font-mono text-[10.5px] font-semibold">{p.poNumber}</td>
                      <td className="text-[11px]">{p.poDate}</td>
                      <td className="text-[11px]">{p.customerName}</td>
                      <td className="cfo-num">{fmtCurrency(p.totalAmount, p.currency)}</td>
                      <td className="cfo-num">{moneyNGN(p.totalAmountNgn)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </div>
        </section>

        )}

        {/* Supplier credit / prepaid advances — full width: the table carries
            seven columns (credit, delivery, refunds, utilisation, position) and
            a half-width card clipped the last three. */}
        {gapFor('suppliers') ? (
          <SectionUnavailable gap={gapFor('suppliers')!} what="The supplier credit schedule" />
        ) : (
        <section className="cfo-card overflow-hidden xl:col-span-2 print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Supplier Credit / Prepaid Advances
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Cash advanced to buying agents on the legacy <span className="font-mono text-[10.5px]">credit_sheet</span>{' '}
              against approved physical stock delivered. Every supplier still holding a position appears — cash
              advanced (prepaid) or stock delivered beyond the cash (trade creditor) — so the rows sum to the
              supplier-advance and trade-creditor lines on the balance sheet.
            </p>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Supplier</th>
                  <th className="text-right">Credit Funded</th>
                  <th className="text-right">Stock Delivered</th>
                  <th className="text-right">Refunds</th>
                  <th className="text-left">Credit Applied</th>
                  <th className="text-right">Net Position (₦)</th>
                  <th className="text-left">Position</th>
                </tr>
              </thead>
              <tbody>
                {data.suppliers.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-[12px] text-cfo-muted">
                      No supplier credit recorded on credit_sheet for this selection.
                    </td>
                  </tr>
                )}
                {data.suppliers.map((s) => {
                  const funded = toDecimal(s.cashFundedNgn);
                  const delivered = toDecimal(s.stockDeliveredNgn);
                  // Signed: positive = cash still sitting with the agent (asset),
                  // negative = stock received beyond the cash advanced (creditor).
                  const net = toDecimal(s.netAdvanceNgn).minus(toDecimal(s.tradeCreditorNgn));
                  const rawPct = funded.gt(0) ? delivered.div(funded).times(100) : toDecimal(0);
                  const appliedPct = Math.min(100, Math.max(0, rawPct.toDecimalPlaces(0).toNumber()));
                  const overApplied = net.lt(0);
                  // Funded at zero with stock delivered = an unfunded supplier
                  // that now carries a trade creditor. Calling that "over-delivered"
                  // implies a credit line that never existed.
                  const unfunded = funded.isZero() && delivered.gt(0);
                  const tone = net.gt(0) ? 'cfo-pill-green' : overApplied ? 'cfo-pill-orange' : 'cfo-pill-slate';
                  const label = net.gt(0) ? 'Prepaid' : unfunded ? 'Unfunded delivery' : overApplied ? 'Over-delivered' : 'Fully applied';
                  return (
                    <tr key={s.legacyCode + s.name}>
                      <td className="min-w-[170px]">
                        <span className="block font-semibold text-cfo-ink">{s.name}</span>
                        <span className="block font-mono text-[10px] text-cfo-muted">
                          {s.legacyCode} · {kgFormat(s.deliveredKg, { decimals: 0 })} delivered
                        </span>
                      </td>
                      <td className="cfo-num">{moneyNGN(s.cashFundedNgn)}</td>
                      <td className="cfo-num">{moneyNGN(s.stockDeliveredNgn)}</td>
                      <td className="cfo-num">{moneyNGN(s.refundsNgn)}</td>
                      <td className="min-w-[130px]">
                        <span className="block text-[11px] font-semibold tabular-nums text-cfo-ink">
                          {funded.gt(0) ? `${appliedPct}%` : '—'}
                        </span>
                        <span
                          className="mt-1 block h-1.5 w-full overflow-hidden rounded-full bg-cfo-surface-2"
                          role="img"
                          aria-label={funded.gt(0) ? `${appliedPct}% of credit applied` : 'no credit funded'}
                        >
                          <span
                            className={`block h-full rounded-full ${overApplied ? 'bg-cfo-orange' : 'bg-cfo-green'}`}
                            style={{ width: `${appliedPct}%` }}
                          />
                        </span>
                      </td>
                      <td
                        className={`cfo-num font-bold ${net.gt(0) ? 'text-cfo-green' : net.lt(0) ? 'text-cfo-orange' : 'text-cfo-muted'}`}
                      >
                        {moneyNGN(net.toFixed(2))}
                      </td>
                      <td>
                        <span className={`cfo-pill ${tone}`}>{label}</span>
                      </td>
                    </tr>
                  );
                })}
                {data.suppliers.length > 0 && (
                  <>
                    <tr className="bg-cfo-surface-2 font-bold">
                      <td colSpan={5}>
                        Prepaid advance asset (suppliers still holding cash) · {data.suppliers.length} supplier
                        {data.suppliers.length === 1 ? '' : 's'} carrying a position
                      </td>
                      <td className="cfo-num text-cfo-green">{moneyNGN(bs.supplierCreditNgn)}</td>
                      <td />
                    </tr>
                    <tr className="bg-cfo-surface-2 font-bold">
                      <td colSpan={5}>Trade creditor (stock delivered beyond the credit advanced)</td>
                      <td className="cfo-num text-cfo-orange">{moneyNGN(bs.tradeCreditorsNgn)}</td>
                      <td />
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>

        </section>
        )}
      </div>

      {/* 10 — Combined liability schedule */}
      {gapFor('payables') ? (
        <SectionUnavailable gap={gapFor('payables')!} what="The payable schedule" />
      ) : (
      <section className="cfo-card overflow-hidden print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Payable Schedule — Outstanding Obligations
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Every corporate obligation still carrying a balance, with what is outstanding on it. Settled,
              written-off and cancelled payables are excluded, as are suppliers — unfunded stock deliveries are
              trade creditors, not dated payables, and are shown in the supplier-credit table above.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="cfo-pill cfo-pill-orange">Corporate {moneyCompact(data.payableTotals.corporateNgn, 'NGN')}</span>
            <span className="cfo-pill cfo-pill-red">Overdue {moneyCompact(data.payableTotals.overdueNgn, 'NGN')}</span>
            <span className="cfo-pill cfo-pill-green" title={`Settlement record as at ${data.period.today}`}>
              Unpaid today {moneyCompact(data.payableTotals.corporateTodayNgn, 'NGN')}
            </span>
          </div>
        </header>

        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table">
            <thead>
              <tr>
                <th className="text-left">Reference</th>
                <th className="text-left">Creditor</th>
                <th className="text-right">Obligation</th>
                <th className="text-right">Settled</th>
                <th className="text-right">Outstanding</th>
                <th className="text-left">Due Date</th>
                <th className="text-left">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.payables.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-[12px] text-cfo-muted">
                    No outstanding payables for this selection.
                  </td>
                </tr>
              )}
              {data.payables.map((p, i) => (
                <tr key={`${p.kind}-${p.ref}-${i}`}>
                  <td className="font-mono text-[10.5px] font-semibold">{p.ref}</td>
                  <td className="min-w-[160px] text-[12px]">
                    {p.creditor}
                    <span className="mt-0.5 block text-[10px] font-normal text-cfo-muted">
                      {p.obligationNgn !== p.outstandingNgn ? `${moneyNGN(p.settledNgn)} settled` : 'nothing settled'}
                    </span>
                  </td>
                  <td className="cfo-num">{moneyNGN(p.obligationNgn)}</td>
                  <td className="cfo-num">{moneyNGN(p.settledNgn)}</td>
                  <td className="cfo-num font-bold">{moneyNGN(p.outstandingNgn)}</td>
                  <td className="text-[11px] tabular">{p.dueDate ?? '—'}</td>
                  <td>
                    {Number(p.outstandingTodayNgn) === 0 && Number(p.settledAfterReportingNgn) > 0 ? (
                      <span
                        className="cfo-pill cfo-pill-slate"
                        title={`${moneyNGN(p.settledAfterReportingNgn)} settled after ${data.period.reportingDate}`}
                      >
                        Paid after period
                      </span>
                    ) : p.overdue ? (
                      <span
                        className="cfo-pill cfo-pill-red"
                        title={p.daysPastDue !== null ? `${p.daysPastDue} days past due` : undefined}
                      >
                        Overdue{p.daysPastDue !== null ? ` · ${p.daysPastDue}d` : ''}
                      </span>
                    ) : (
                      <span className="cfo-pill cfo-pill-green">Current</span>
                    )}
                  </td>
                </tr>
              ))}
              {data.payables.length > 0 && (
                <>
                  <tr className="bg-cfo-surface-2 font-bold">
                    <td colSpan={4}>
                      Outstanding at {data.period.reportingDate} · {data.payables.length} obligor
                      {data.payables.length === 1 ? '' : 's'}
                    </td>
                    <td className="cfo-num">{moneyNGN(data.payableTotals.corporateNgn)}</td>
                    <td colSpan={2} />
                  </tr>
                  <tr className="bg-cfo-surface-2 font-bold">
                    <td colSpan={4}>
                      Still unpaid today ({data.period.today}) · {moneyNGN(data.payableTotals.settledAfterReportingNgn)} settled since the reporting date
                    </td>
                    <td className="cfo-num">{moneyNGN(data.payableTotals.corporateTodayNgn)}</td>
                    <td colSpan={2} />
                  </tr>
                </>
              )}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {/* 11 — Treasury bank liquidity */}
      {gapFor('banks') ? (
        <SectionUnavailable gap={gapFor('banks')!} what="The treasury bank liquidity table" />
      ) : (
      <section id="treasury-liquidity" className="cfo-card scroll-mt-24 overflow-hidden print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Treasury Bank Liquidity</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Splits the register at the reporting date. Only balances dated on or before{' '}
              {data.period.reportingDate} enter the balance-sheet cash figure; a later statement is
              shown for information and labelled as such. Age is measured from the balance date to the
              reporting date; more than 60 days is flagged stale.
            </p>
          </div>
          <Link href="/treasury/banks" className="cfo-actions text-[11.5px] font-semibold text-cfo-blue hover:underline">
            Bank ledger →
          </Link>
        </header>

        {(() => {
          // Every row in `atDate` carries its balance-sheet snapshot (a statement
          // on or before the reporting date). `after` is the later statement on
          // the same accounts, shown for information only.
          const atDate = data.banks;
          const after = data.banks.filter((b) => b.hasLaterStatement);
          const bankRow = (b: typeof data.banks[number]) => (
            <tr key={b.accountNumber + b.bankName}>
              <td className="font-semibold">{b.bankName}</td>
              <td className="font-mono text-[11px]">{b.accountNumber}</td>
              <td>
                <span className={`cfo-pill ${b.currency === 'USD' ? 'cfo-pill-green' : 'cfo-pill-blue'}`}>
                  {b.currency}
                </span>
              </td>
              <td className="text-[11px] tabular">
                {b.weekEnding ?? '—'}
                {b.ageDays !== null && (
                  <span
                    className={`ml-1.5 rounded px-1 py-px text-[9.5px] font-bold ${
                      b.stale ? 'bg-cfo-orange-soft text-cfo-orange' : 'bg-cfo-surface-2 text-cfo-muted'
                    }`}
                    title={`Statement is ${b.ageDays} days old at the reporting date`}
                  >
                    {b.ageDays}d{b.stale ? ' · STALE' : ''}
                  </span>
                )}
                {b.hasLaterStatement && (
                  <span
                    className="ml-1.5 rounded bg-cfo-surface-2 px-1 py-px text-[9.5px] font-bold text-cfo-muted"
                    title={`A later statement is dated ${b.latestWeekEnding} — shown below, not in the cash figure`}
                  >
                    later stmt ↓
                  </span>
                )}
              </td>
              <td className="cfo-num font-semibold">{fmtCurrency(b.closingBalance, b.currency)}</td>
              <td className="cfo-num font-bold">{moneyNGN(b.closingNgn)}</td>
            </tr>
          );
          const afterRow = (b: typeof data.banks[number]) => {
            const days = b.latestWeekEnding
              ? Math.round((new Date(b.latestWeekEnding).getTime() - new Date(data.period.reportingDate).getTime()) / 86400_000)
              : null;
            return (
              <tr key={`after-${b.accountNumber}${b.bankName}`}>
                <td className="font-semibold">{b.bankName}</td>
                <td className="font-mono text-[11px]">{b.accountNumber}</td>
                <td>
                  <span className={`cfo-pill ${b.currency === 'USD' ? 'cfo-pill-green' : 'cfo-pill-blue'}`}>
                    {b.currency}
                  </span>
                </td>
                <td className="text-[11px] tabular">
                  {b.latestWeekEnding ?? '—'}
                  {days !== null && (
                    <span
                      className="ml-1.5 rounded px-1 py-px text-[9.5px] font-bold bg-cfo-orange-soft text-cfo-orange"
                      title="Statement is dated after the reporting date — excluded from the balance-sheet cash figure"
                    >
                      {days}d after
                    </span>
                  )}
                </td>
                <td className="cfo-num font-semibold">
                  {b.latestClosingBalance ? fmtCurrency(b.latestClosingBalance, b.currency) : '—'}
                </td>
                <td className="cfo-num font-bold">
                  {b.latestClosingNgn ? moneyNGN(b.latestClosingNgn) : '—'}
                </td>
              </tr>
            );
          };
          return (
            <div className="overflow-x-auto print:overflow-visible">
              <table className="cfo-table">
                <caption className="sr-only">
                  Bank account closing balances at the reporting date, followed by later statements on the same accounts
                </caption>
                <thead>
                  <tr>
                    <th className="text-left">Bank Account</th>
                    <th className="text-left">Account No.</th>
                    <th className="text-left">Ccy</th>
                    <th className="text-left">Statement Closing</th>
                    <th className="text-right">Raw Balance</th>
                    <th className="text-right">NGN @ Closing FX</th>
                  </tr>
                </thead>
                <tbody>
                  {data.banks.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-[12px] text-cfo-muted">
                        No active bank accounts on the treasury register.
                      </td>
                    </tr>
                  )}

                  {atDate.length > 0 && (
                    <tr className="bg-cfo-surface-2">
                      <td colSpan={6} className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-cfo-muted">
                        At the reporting date — {data.period.reportingDate} · included in the cash figure
                      </td>
                    </tr>
                  )}
                  {atDate.map(bankRow)}
                  {atDate.length > 0 && (
                    <tr className="bg-cfo-surface-2 font-bold">
                      <td colSpan={4}>
                        Cash per balance sheet — {moneyCompact(data.bankTotals.ngnAccountNgn, 'NGN')} · USD{' '}
                        {moneyCompact(data.bankTotals.usdAccountUsd, 'USD', { code: false })}
                      </td>
                      <td className="cfo-num">—</td>
                      <td className="cfo-num">{moneyNGN(data.bankTotals.totalNgn)}</td>
                    </tr>
                  )}

                  {after.length > 0 && (
                    <>
                      <tr className="bg-cfo-orange-soft">
                        <td colSpan={6} className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-cfo-orange">
                          Statements after the reporting date — NOT in the balance sheet
                        </td>
                      </tr>
                      {after.map(afterRow)}
                      <tr className="bg-cfo-surface-2 font-bold">
                        <td colSpan={4}>
                          Latest statements after{' '}{data.period.reportingDate} — information only, excluded from cash
                        </td>
                        <td className="cfo-num">—</td>
                        <td className="cfo-num">{moneyNGN(data.bankAfterReporting.totalNgn)}</td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>
          );
        })()}
      </section>
      )}

      {/* 12 — Accounting exceptions */}
      <AccountingExceptionsGrid exceptions={data.exceptions} />

      <p className="text-[11px] text-cfo-muted">
        Generated from the live ledger for {data.period.label} · Reporting date {data.period.reportingDate} ·
        Closing FX ₦{data.fx.closing}/USD · Mass in canonical KG · Valuation identity: EV = Assets − Payables.
      </p>
    </>
  );
}

// ---------------------------------------------------------------------------
//  Small presentational helpers
// ---------------------------------------------------------------------------

function SectionHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="cfo-section-heading mb-2.5">
      <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">{title}</h3>
      <p className="mt-0.5 text-[11.5px] text-cfo-muted">{description}</p>
    </div>
  );
}

const TONE_STYLES: Record<string, string> = {
  green: 'bg-cfo-green-soft text-cfo-green',
  blue: 'bg-cfo-blue-soft text-cfo-blue',
  orange: 'bg-cfo-orange-soft text-cfo-orange',
  red: 'bg-cfo-red-soft text-cfo-red',
  slate: 'bg-cfo-surface-2 text-cfo-muted',
};

function KpiCard({
  label,
  value,
  sub,
  footnote,
  icon,
  tone = 'slate',
  href,
  linkLabel,
}: {
  label: string;
  value: string;
  sub?: string;
  footnote?: string;
  icon?: ReactNode;
  tone?: 'green' | 'blue' | 'orange' | 'red' | 'slate';
  /** Optional drill-through (review item U5): where the number came from. */
  href?: string;
  linkLabel?: string;
}) {
  return (
    <article className="cfo-card cfo-card-pad print:avoid-break print:rounded-none print:border print:border-gray-900 print:p-2 print:shadow-none">
      <div className="flex items-start justify-between gap-2">
        <p className="cfo-kpi-label">{label}</p>
        {icon && (
          <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${TONE_STYLES[tone]}`}>
            {icon}
          </span>
        )}
      </div>
      <p className="cfo-kpi-value mt-2">{value}</p>
      {sub && <p className="mt-1 text-[11px] leading-snug text-cfo-muted">{sub}</p>}
      {footnote && (
        <p className="mt-1.5 border-t border-cfo-line pt-1 font-mono text-[9.5px] leading-tight text-cfo-muted/80">
          {footnote}
        </p>
      )}
      {href && (
        <Link
          href={href}
          className="cfo-actions mt-1.5 inline-flex items-center gap-1 text-[10.5px] font-semibold text-cfo-blue hover:underline print:hidden"
        >
          {linkLabel ?? 'Open the ledger'} →
        </Link>
      )}
    </article>
  );
}

/**
 * Whether the selected period is still running, has closed, or has not started.
 * Previously this badge was the hard-coded string "Period OPEN", which said the
 * same thing about a season that ended 31 October — six weeks before the page
 * was read.
 */
function PeriodStatusJewel({ period, todayUtc }: { period: ReturnType<typeof resolvePeriod>; todayUtc: Date }) {
  const endExclusive = period.end;
  const status: 'OPEN' | 'CLOSED' | 'UPCOMING' =
    todayUtc >= endExclusive ? 'CLOSED' : todayUtc < period.start ? 'UPCOMING' : 'OPEN';
  const cls =
    status === 'OPEN' ? 'jewel jewel-info jewel-dot' : status === 'CLOSED' ? 'jewel jewel-neutral' : 'jewel jewel-warn';
  const label =
    status === 'OPEN'
      ? 'Period OPEN'
      : status === 'CLOSED'
        ? `Period CLOSED · ${Math.round((todayUtc.getTime() - endExclusive.getTime()) / 86400_000)}d ago`
        : 'Period NOT STARTED';
  return (
    <span className={cls} title={`Reporting period ${period.start.toISOString().slice(0, 10)} → ${period.lastDay.toISOString().slice(0, 10)}`}>
      {label}
    </span>
  );
}

function StmtRow({
  label,
  value,
  bold = false,
  negative = false,
  credit = false,
  highlight = false,
}: {
  label: string;
  value: string;
  bold?: boolean;
  negative?: boolean;
  credit?: boolean;
  highlight?: boolean;
}) {
  const shown = moneyNGN(value);
  const isNegative = toDecimal(value).lt(0);
  return (
    <tr className={highlight ? 'bg-cfo-surface-2' : undefined}>
      <td className={`${bold ? 'font-bold text-cfo-ink' : 'text-cfo-muted'}`}>
        {label}
        {credit && !isNegative ? <span className="ml-1 text-[10px] font-semibold text-cfo-green">(credit)</span> : null}
        {negative && !isNegative ? <span className="ml-1 text-[10px] font-semibold text-cfo-muted">(deducted)</span> : null}
      </td>
      <td className={`cfo-num ${bold ? 'font-bold' : ''} ${isNegative ? 'text-cfo-red' : ''}`}>{shown}</td>
    </tr>
  );
}

/** Currency-aware display of an exact decimal string. */
function fmtCurrency(value: string, currency: 'NGN' | 'USD' | string): string {
  return currency === 'USD' ? `$${withThousands(value)}` : `₦${withThousands(value)}`;
}

function withThousands(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}
