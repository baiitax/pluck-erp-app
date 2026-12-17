import type { Metadata } from 'next';
import Link from 'next/link';
import {
  BsArrowRight,
  BsBoxSeam,
  BsCheckCircle,
  BsDroplet,
  BsExclamationOctagon,
  BsExclamationTriangle,
  BsRecycle,
} from 'react-icons/bs';

import AccountingExceptionsGrid from '@/components/cfo/AccountingExceptionsGrid';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import MillingEfficiencyChart from '@/components/cfo/MillingEfficiencyChart';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import PrintButton from '@/components/ui/PrintButton';
import { severityBand, type ControlCenterException } from '@/lib/queries/control-center';
import { exceptionHrefForRole } from '@/lib/exception-routing';
import { requireUserOrRedirect } from '@/lib/session';
import { visibleNavigation } from '@/lib/nav';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { runQuery } from '@/lib/data-result';
import { getStockDashboardData, type StockDashboardData } from '@/lib/queries/stock-dashboard';
import { Decimal, kgFormat, toDecimal } from '@/lib/money';
import { operationsBalanceVisibility } from '@/services/operations-blind-count';

export const metadata: Metadata = { title: 'Stock & Milling Operations' };

/** Warehouse stock in canonical KG and metric tonnes (÷ 1,000). */
function mt(kgDecimalString: string): string {
  const tonnes = toDecimal(kgDecimalString).div(1000).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
  return `${tonnes.toFixed(3)} MT`;
}

function kgDisp(v: string): string {
  return kgFormat(v);
}

/** Signed KG with an explicit minus, for a residual that can go either way. */
function signedKg(v: string): string {
  const d = toDecimal(v);
  return d.isZero() ? '0.000 kg' : `${d.gt(0) ? '+' : ''}${kgFormat(d)}`;
}

/** Quick-action tile for the hub: what an HOD does most, at the top. */
const HUB_ACTIONS: Array<{ label: string; href: string; hint: string }> = [
  { label: 'Log a cleaning run', href: '/inventory/daily-cleaning', hint: 'Raw in, clean out, eight by-products' },
  { label: 'Approve cleaning logs', href: '/inventory/daily-cleaning/approve', hint: 'Submitted runs awaiting a signature' },
  { label: 'Record a stock count', href: '/inventory/stock-counts', hint: 'Counter reads the store; the ERP follows' },
  { label: 'Gate dispatch / waybill', href: '/logistics/dispatches', hint: 'Clean goods leaving the yard' },
  { label: 'Factory expenses', href: '/finance/expenses', hint: 'Direct factory costs into the conversion pool' },
  { label: 'Inter-grade transfer', href: '/inventory/transfers', hint: 'Move clean stock between grades' },
];

/**
 * Stock & Milling Operations — the operational landing page for HOD and
 * OPERATIONS_STAFF, also reachable by DIRECTOR and CFO.
 *
 *   • The verdict strip: does the period's milling mass balance close?
 *   • Warehouse physical stock cards in KG and MT (RAW / CLEAN / WASTE)
 *   • Granular 8-grade by-product & waste matrix (generated / sold / closing)
 *   • Factory milling efficiency table + stacked Recharts chart
 *   • The rows whose stored unseen figure does not close their own quantities
 */
export default async function StockPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string }>;
}) {
  const user = await requireUserOrRedirect();
  const visibility = await operationsBalanceVisibility(user.role);
  if (visibility !== 'visible') {
    return (
      <section className="rounded-xl border border-amber-300 bg-amber-50 p-6 text-slate-900" role="status">
        <h2 className="text-xl font-bold">{visibility === 'blind' ? 'Blind Count Active' : 'Stock visibility unavailable'}</h2>
        <p className="mt-2">{visibility === 'blind'
          ? 'Warehouse balances are hidden while a physical count is open. Contact your supervisor when the count is complete.'
          : 'The count status could not be checked. Warehouse balances are withheld until it can be verified.'}</p>
      </section>
    );
  }
  const sp = await searchParams;
  const year = parseYear(sp.year, defaultYearFor(parseSeason(sp.season)));
  const season = parseSeason(sp.season);
  const period = resolvePeriod(season, year);
  const years = yearOptions(new Date().getUTCFullYear(), 2023);

  const result = await runQuery(() => getStockDashboardData(period.start, period.end), 'StockDashboard');

  return (
    <div className="space-y-5">
      <header className="cfo-print-only mb-4 border-b border-slate-300 pb-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Pluck Agro Allied Limited</p>
        <h2 className="text-lg font-bold text-black">Stock &amp; Milling Operations — {period.label}</h2>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Factory Operations</p>
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">Stock &amp; Milling Operations</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
            {period.label} · {period.start.toLocaleDateString('en-GB', { timeZone: 'UTC' })} —{' '}
            {period.lastDay.toLocaleDateString('en-GB', { timeZone: 'UTC' })} · Physical warehouse balances in KG
            and MT, all eight by-product classes, and cleaning-line yield efficiency.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PrintButton label="Print" />
          <PeriodFilterBar year={year} season={season} years={years} />
        </div>
      </div>

      {!result.ok ? (
        <FinancialFailSafe
          source="The Stock & Milling dashboard"
          detail={result.error}
          onRetryHref={`/dashboard/stock?season=${season}&year=${year}`}
        />
      ) : (
        <StockBody
          data={result.data}
          role={user.role}
          allowedHrefs={visibleNavigation(user.role).flatMap((s) => s.items.map((i) => i.href))}
        />
      )}
    </div>
  );
}

const STAGE_CARDS: Array<{
  key: 'raw' | 'clean' | 'waste';
  title: string;
  caption: string;
  tone: 'blue' | 'green' | 'orange';
  icon: typeof BsBoxSeam;
  /** Ledger labels for the three flow columns, in the stage's own language. */
  inflowLabel: string;
  outflowLabel: string;
}> = [
  { key: 'raw', title: 'Raw Warehouse Stock', caption: 'Unprocessed Gum Arabic in store', tone: 'blue', icon: BsBoxSeam, inflowLabel: 'Purchased', outflowLabel: 'Milled' },
  { key: 'clean', title: 'Clean Finished Stock', caption: 'Graded export stock · GR-I · GR-II · GR-II Special · PP', tone: 'green', icon: BsDroplet, inflowLabel: 'Produced', outflowLabel: 'Dispatched' },
  { key: 'waste', title: 'By-Product Waste Stock', caption: 'All eight recoverable grades in store awaiting sale', tone: 'orange', icon: BsRecycle, inflowLabel: 'Generated', outflowLabel: 'Sold' },
];

const CARD_TONE: Record<string, { border: string; badge: string }> = {
  blue: { border: 'border-l-cfo-blue', badge: 'bg-cfo-blue-soft text-cfo-blue' },
  green: { border: 'border-l-cfo-green', badge: 'bg-cfo-green-soft text-cfo-green' },
  orange: { border: 'border-l-cfo-orange', badge: 'bg-cfo-orange-soft text-cfo-orange' },
};

function StockBody({
  data,
  role,
  allowedHrefs,
}: {
  data: StockDashboardData;
  role: Parameters<typeof exceptionHrefForRole>[1];
  allowedHrefs: string[];
}) {
  const exceptions: ControlCenterException[] = data.exceptions.map((e) => ({
    code: e.code,
    severity: severityBand(e.severity),
    rawSeverity: e.severity,
    message: e.message,
    href: exceptionHrefForRole(e.code, role, e.entityId),
  }));

  const chartData = data.milling.map((m) => ({
    product: m.legacyCode,
    cleanYieldPct: m.cleanYieldAxis,
    recoverableWastePct: m.wasteAxis,
    unseenLossPct: m.unseenAxis,
    cleanYieldLabel: m.cleanYieldPct,
    wasteLabel: m.wastePct,
    unseenLabel: m.unseenPct,
  }));

  const mb = data.massBalance;
  const ledger = data.ledger;

  return (
    <>
      {/* ---------------- The verdict: does the milling mass balance close? ---------------- */}
      <section
        aria-label="Mass balance control"
        className={`cfo-card flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 print-avoid-break ${
          mb.closes ? 'border-cfo-green/35 bg-cfo-green-soft' : 'border-cfo-red/40 bg-cfo-red-soft'
        }`}
      >
        <div className="flex items-center gap-2">
          {mb.closes ? (
            <BsCheckCircle size={16} className="text-cfo-green" aria-hidden />
          ) : (
            <BsExclamationOctagon size={16} className="text-cfo-red" aria-hidden />
          )}
          <p className="text-[12.5px] font-bold tracking-tight text-cfo-ink">
            {mb.runs === 0
              ? 'No approved cleaning runs in this period'
              : mb.closes
                ? `Mass balance closes — ${mb.runs} run${mb.runs === 1 ? '' : 's'} · residual ${signedKg(mb.residualKg)}`
                : `Mass balance does NOT close — residual ${signedKg(mb.residualKg)} across ${mb.offCount} run${mb.offCount === 1 ? '' : 's'}`}
          </p>
        </div>
        {mb.runs > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="cfo-pill cfo-pill-slate">clean + by-products + unseen = 100% of raw</span>
            {mb.overOutputRuns > 0 && (
              <span className="cfo-pill cfo-pill-orange">
                {mb.overOutputRuns} run{mb.overOutputRuns === 1 ? '' : 's'} booked output above raw ({kgDisp(mb.overOutputKg)}) — booked as negative unseen loss
              </span>
            )}
          </div>
        )}
        {!mb.closes && mb.offCount > 0 && (
          <Link href="#mass-balance-issues" className="cfo-actions ml-auto text-[11.5px] font-semibold text-cfo-blue hover:underline print:hidden">
            See the {mb.offCount} run{mb.offCount === 1 ? '' : 's'} →
          </Link>
        )}
      </section>

      {/* ---------------- Warehouse stock cards (KG + MT) ---------------- */}
      <section aria-label="Warehouse physical stock" className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {STAGE_CARDS.map((card) => {
          const w = data.warehouses[card.key];
          const tone = CARD_TONE[card.tone]!;
          const Icon = card.icon;
          return (
            <article
              key={card.key}
              className={`cfo-card border-l-4 ${tone.border} p-5 print-avoid-break print:rounded-none print:border print:border-gray-900 print:p-2 print:shadow-none ${
                w.deficit ? 'bg-cfo-red-soft' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">{card.title}</p>
                  <p className="mt-0.5 max-w-xs text-[11px] leading-snug text-cfo-muted">{card.caption}</p>
                </div>
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${tone.badge}`}>
                  <Icon size={15} aria-hidden />
                </span>
              </div>

              <div className="mt-3 flex items-end justify-between gap-3">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wide text-cfo-muted">Closing</p>
                  <p className={`text-[22px] font-bold tabular leading-tight tracking-tight ${w.deficit ? 'text-cfo-red' : 'text-cfo-ink'}`}>
                    {kgDisp(w.closingKg)}
                  </p>
                  <p className="mt-0.5 text-[12px] font-semibold tabular text-cfo-muted">{mt(w.closingKg)}</p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-cfo-muted">
                    {ledger.openingIsSeasonOpen ? 'Opening at period start' : `Opening ${ledger.opensOn.slice(0, 4)}`}
                  </p>
                  <p className="text-[12.5px] font-semibold tabular text-cfo-ink">{kgDisp(w.openingKg)}</p>
                  <p className="mt-0.5 text-[11px] tabular text-cfo-muted">{mt(w.openingKg)}</p>
                </div>
              </div>

              {/* The proof: opening + flows = closing, in the order a ledger reads. */}
              <dl className="mt-3 space-y-1 border-t border-cfo-line pt-2.5 text-[11px]">
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-cfo-muted">{card.inflowLabel}</dt>
                  <dd className="cfo-num font-semibold text-cfo-green">+{kgDisp(w.inflowKg)}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-cfo-muted">{card.outflowLabel}</dt>
                  <dd className="cfo-num font-semibold text-cfo-blue">−{kgDisp(w.outflowKg)}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-cfo-muted">Reconciliation adjustment</dt>
                  <dd className={`cfo-num font-semibold ${toDecimal(w.adjustmentKg).lt(0) ? 'text-cfo-red' : 'text-cfo-ink'}`}>
                    {signedKg(w.adjustmentKg)}
                  </dd>
                </div>
                {toDecimal(w.residualKg).abs().gt(0) && (
                  <div className="flex items-baseline justify-between gap-2 rounded bg-cfo-red-soft px-1.5 py-1">
                    <dt className="font-semibold text-cfo-red">Does not tie to the engine</dt>
                    <dd className="cfo-num font-bold text-cfo-red">{signedKg(w.residualKg)}</dd>
                  </div>
                )}
              </dl>

              {w.deficit && (
                <p className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-cfo-red px-2.5 py-1.5 text-[11px] font-bold text-white">
                  <BsExclamationTriangle size={11} aria-hidden />
                  Physical deficit — negative closing balance (not clamped)
                </p>
              )}
            </article>
          );
        })}
      </section>

      <p className="-mt-1 text-[11px] leading-relaxed text-cfo-muted print:hidden">
        {ledger.openingIsSeasonOpen
          ? `Warehouse cards are the season ${ledger.seasonYear} ledger — it opens at 0 kg on ${ledger.opensOn} and ignores everything earlier — so "opening" is the season opening, not the opening of this period.`
          : `Warehouse cards are the season ${ledger.seasonYear} ledger, which opened at 0 kg on ${ledger.opensOn}; these are its balances as at ${ledger.endOn}.`}{' '}
        Milling efficiency below is the runs dated inside the selected period only.
      </p>

      {/* ---------------- Milling efficiency ---------------- */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <section className="cfo-card cfo-card-pad xl:col-span-2 print:hidden">
          <header className="mb-2">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Milling Efficiency — Yield vs Recoverable Waste vs Unseen Loss
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Stacked share of raw processed per grade. The three series sum to 100% because unseen loss is the
              balancing figure; a bar that drops below the zero line means outputs were booked above the raw used.
            </p>
          </header>
          <div className="h-[260px]">
            <MillingEfficiencyChart data={chartData} />
          </div>
        </section>

        <section className="cfo-card overflow-hidden xl:col-span-3 print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Factory Milling Efficiency Table</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Approved cleaning logs only · {data.millingTotals.runs} run{data.millingTotals.runs === 1 ? '' : 's'} · yield + recoverable waste + unseen loss = 100% of raw processed.
            </p>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Product</th>
                  <th className="text-right">Runs</th>
                  <th className="text-right">Raw Processed</th>
                  <th className="text-right">Clean Output</th>
                  <th className="text-right">Recoverable Waste</th>
                  <th className="text-right">Unseen Loss</th>
                  <th className="text-right">Clean Yield %</th>
                  <th className="text-right">Waste %</th>
                  <th className="text-right">Unseen %</th>
                </tr>
              </thead>
              <tbody>
                {data.milling.length === 0 && (
                  <tr>
                    <td colSpan={9} className="py-6 text-center text-[12px] text-cfo-muted">
                      No approved cleaning runs in this period.
                    </td>
                  </tr>
                )}
                {data.milling.map((m) => (
                  <tr key={m.productId}>
                    <td className="font-semibold text-cfo-ink">
                      {m.legacyCode}
                      <span className="ml-1.5 font-normal text-cfo-muted">· {m.productName}</span>
                    </td>
                    <td className="cfo-num text-cfo-muted">{m.runs}</td>
                    <td className="cfo-num">{kgDisp(m.rawUsedKg)}</td>
                    <td className="cfo-num font-semibold text-cfo-green">{kgDisp(m.cleanGeneratedKg)}</td>
                    <td className="cfo-num text-cfo-orange">{kgDisp(m.wasteGeneratedKg)}</td>
                    <td className={`cfo-num ${toDecimal(m.unseenKg).lt(0) ? 'font-semibold text-cfo-red' : 'text-cfo-red'}`}>{kgDisp(m.unseenKg)}</td>
                    <td className="cfo-num font-bold">{m.cleanYieldPct}</td>
                    <td className="cfo-num">{m.wastePct}</td>
                    <td className="cfo-num">{m.unseenPct}</td>
                  </tr>
                ))}
                {data.milling.length > 0 && (
                  <tr className="bg-cfo-surface-2 font-bold">
                    <td>All products</td>
                    <td className="cfo-num">{data.millingTotals.runs}</td>
                    <td className="cfo-num">{kgDisp(data.millingTotals.rawUsedKg)}</td>
                    <td className="cfo-num">{kgDisp(data.millingTotals.cleanGeneratedKg)}</td>
                    <td className="cfo-num">{kgDisp(data.millingTotals.wasteGeneratedKg)}</td>
                    <td className="cfo-num">{kgDisp(data.millingTotals.unseenKg)}</td>
                    <td className="cfo-num">{data.millingTotals.cleanYieldPct}</td>
                    <td className="cfo-num">{data.millingTotals.wastePct}</td>
                    <td className="cfo-num">{data.millingTotals.unseenPct}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ---------------- Runs whose unseen figure does not close the row ---------------- */}
      <section
        id="mass-balance-issues"
        className="cfo-card overflow-hidden scroll-mt-4 print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none"
      >
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Runs That Do Not Close Their Own Mass Balance</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              A run closes when <span className="font-mono">raw used − clean output − Σ eight by-products = unseen loss</span>.
              The missing figure is what was recorded as unseen loss instead; the implied figure is what the row&apos;s own quantities require.
            </p>
          </div>
          <span className={`cfo-pill ${mb.offCount === 0 ? 'cfo-pill-green' : 'cfo-pill-red'}`}>
            {mb.offCount === 0 ? 'All runs close' : `${mb.offCount} run${mb.offCount === 1 ? '' : 's'} off`}
          </span>
        </header>

        {mb.offCount === 0 ? (
          <div className="flex items-center gap-2 px-4 py-4 text-[12px] font-semibold text-cfo-green">
            <BsCheckCircle size={13} aria-hidden />
            Every approved run in this period balances to the gram: raw used equals clean output plus the eight
            by-products plus the recorded unseen loss.
          </div>
        ) : (
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Run</th>
                  <th className="text-right">Raw Used</th>
                  <th className="text-right">Clean Output</th>
                  <th className="text-right">By-Products</th>
                  <th className="text-right">Stored Unseen</th>
                  <th className="text-right">Implied Unseen</th>
                  <th className="text-right">Residual</th>
                  <th className="text-left">Direction</th>
                </tr>
              </thead>
              <tbody>
                {mb.issues.map((issue) => (
                  <tr key={issue.key}>
                    <td className="font-mono text-[11px] font-semibold text-cfo-ink">{issue.label}</td>
                    <td className="cfo-num">{kgDisp(issue.rawUsedKg)}</td>
                    <td className="cfo-num">{kgDisp(issue.cleanOutputKg)}</td>
                    <td className="cfo-num">{kgDisp(issue.byProductKg)}</td>
                    <td className="cfo-num">{kgDisp(issue.storedUnseenKg)}</td>
                    <td className="cfo-num">{kgDisp(issue.impliedUnseenKg)}</td>
                    <td className="cfo-num font-bold text-cfo-red">{signedKg(issue.residualKg)}</td>
                    <td>
                      <span className={`cfo-pill ${issue.direction === 'OVER_OUTPUT' ? 'cfo-pill-orange' : 'cfo-pill-slate'}`}>
                        {issue.direction === 'OVER_OUTPUT' ? 'Output above raw' : 'Raw above output'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {mb.issuesTruncated && (
              <p className="px-4 py-2 text-[11px] text-cfo-muted">
                Showing the most recent {mb.issues.length} of {mb.offCount} runs. Narrow the period or open Daily
                Cleaning to see the rest.
              </p>
            )}
          </div>
        )}
      </section>

      {/* ---------------- By-product / waste matrix ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              By-Product &amp; Waste Inventory Matrix — All Eight Grades
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Generated by approved cleaning runs, sold through waste_sales, and the closing physical balance per
              grade (signed reconciliation adjustments included). The unseen-loss cell is a control balance, not a
              grade of stock, so it is not listed as a ninth row.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="cfo-pill cfo-pill-orange">Generated {kgDisp(data.wasteTotals.generatedKg)}</span>
            <span className="cfo-pill cfo-pill-blue">Sold {kgDisp(data.wasteTotals.soldKg)}</span>
            <span className="cfo-pill cfo-pill-slate">Closing {kgDisp(data.wasteTotals.closingKg)}</span>
            {data.unseenLossControlKg !== null && (
              <span className="cfo-pill cfo-pill-red">Unseen-loss control cell {signedKg(data.unseenLossControlKg)}</span>
            )}
          </div>
        </header>

        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table">
            <thead>
              <tr>
                <th className="text-left">Waste Grade</th>
                <th className="text-right">Opening (KG)</th>
                <th className="text-right">Generated (KG)</th>
                <th className="text-right">Sold (KG)</th>
                <th className="text-right">Adjustment (KG)</th>
                <th className="text-right">Closing Physical (KG)</th>
                <th className="text-right">Closing (MT)</th>
              </tr>
            </thead>
            <tbody>
              {data.wasteMatrix.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-[12px] text-cfo-muted">
                    No by-product movements recorded in this period.
                  </td>
                </tr>
              )}
              {data.wasteMatrix.map((row) => {
                const closing = toDecimal(row.closingKg);
                return (
                  <tr key={row.grade}>
                    <td className="font-semibold text-cfo-ink">
                      {row.label}
                      <span className="ml-1.5 font-mono text-[9.5px] font-normal text-cfo-muted">{row.grade}</span>
                    </td>
                    <td className="cfo-num">{kgDisp(row.openingKg)}</td>
                    <td className="cfo-num font-semibold text-cfo-orange">{kgDisp(row.generatedKg)}</td>
                    <td className="cfo-num text-cfo-blue">{kgDisp(row.soldKg)}</td>
                    <td className={`cfo-num ${toDecimal(row.adjustmentKg).lt(0) ? 'text-cfo-red' : 'text-cfo-muted'}`}>
                      {kgDisp(row.adjustmentKg)}
                    </td>
                    <td className={`cfo-num font-bold ${closing.lt(0) ? 'text-cfo-red' : 'text-cfo-ink'}`}>
                      {kgDisp(row.closingKg)}
                    </td>
                    <td className="cfo-num text-cfo-muted">{mt(row.closingKg)}</td>
                  </tr>
                );
              })}
              {data.wasteMatrix.length > 0 && (
                <tr className="bg-cfo-surface-2 font-bold">
                  <td>Total across grades</td>
                  <td className="cfo-num">—</td>
                  <td className="cfo-num">{kgDisp(data.wasteTotals.generatedKg)}</td>
                  <td className="cfo-num">{kgDisp(data.wasteTotals.soldKg)}</td>
                  <td className="cfo-num">—</td>
                  <td className="cfo-num">{kgDisp(data.wasteTotals.closingKg)}</td>
                  <td className="cfo-num">{mt(data.wasteTotals.closingKg)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------------- Control exceptions ---------------- */}
      <AccountingExceptionsGrid exceptions={exceptions} dense />

      {/* ---------------- Hub: what an HOD reaches from here ---------------- */}
      <section aria-label="Operations shortcuts" className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 print:hidden">
        {HUB_ACTIONS.filter((a) => allowedHrefs.includes(a.href)).map((a) => (
          <Link
            key={a.href}
            href={a.href}
            className="surface group flex items-center justify-between gap-3 p-4 transition-colors hover:border-[#0C8838]/35"
          >
            <span className="min-w-0">
              <span className="block text-[12.5px] font-semibold text-slate-900">{a.label}</span>
              <span className="mt-0.5 block text-[11px] text-slate-500">{a.hint}</span>
            </span>
            <BsArrowRight size={12} className="shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5" aria-hidden />
          </Link>
        ))}
      </section>

      <p className="text-[11px] text-cfo-muted">
        Physical balances as of the reporting date · Canonical mass unit KG with gram precision · MT = KG ÷ 1,000 ·
        Negative balances surface as control exceptions and are never clamped to zero.
      </p>
    </>
  );
}
