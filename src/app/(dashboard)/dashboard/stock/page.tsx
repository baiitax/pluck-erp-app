import type { Metadata } from 'next';
import { BsBoxSeam, BsDroplet, BsExclamationTriangle, BsRecycle } from 'react-icons/bs';

import AccountingExceptionsGrid from '@/components/cfo/AccountingExceptionsGrid';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import MillingEfficiencyChart from '@/components/cfo/MillingEfficiencyChart';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import { exceptionHref, severityBand, type ControlCenterException } from '@/lib/queries/control-center';
import { requireUserOrRedirect } from '@/lib/session';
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

/**
 * Stock & Milling Operations Dashboard — the operational landing page for
 * HOD and OPERATIONS_STAFF, also reachable by DIRECTOR and CFO.
 *
 *   • Warehouse physical stock cards in KG and MT (RAW / CLEAN / WASTE)
 *   • Granular 8-grade by-product & waste matrix (generated / sold / closing)
 *   • Factory milling efficiency table + stacked Recharts chart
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
        <PeriodFilterBar year={year} season={season} years={years} />
      </div>

      {!result.ok ? (
        <FinancialFailSafe
          source="The Stock & Milling dashboard"
          detail={result.error}
          onRetryHref={`/dashboard/stock?season=${season}&year=${year}`}
        />
      ) : (
        <StockBody data={result.data} />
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
}> = [
  { key: 'raw', title: 'Raw Warehouse Stock', caption: 'Unprocessed Gum Arabic in store · stock_purchases − cleaning consumption', tone: 'blue', icon: BsBoxSeam },
  { key: 'clean', title: 'Clean Finished Stock', caption: 'Graded export stock · GR-I · GR-II · GR-II Special · PP', tone: 'green', icon: BsDroplet },
  { key: 'waste', title: 'By-Product Waste Stock', caption: 'All eight recoverable grades in store awaiting sale', tone: 'orange', icon: BsRecycle },
];

const CARD_TONE: Record<string, { border: string; badge: string; bar: string }> = {
  blue: { border: 'border-l-cfo-blue', badge: 'bg-cfo-blue-soft text-cfo-blue', bar: 'bg-cfo-blue' },
  green: { border: 'border-l-cfo-green', badge: 'bg-cfo-green-soft text-cfo-green', bar: 'bg-cfo-green' },
  orange: { border: 'border-l-cfo-orange', badge: 'bg-cfo-orange-soft text-cfo-orange', bar: 'bg-cfo-orange' },
};

function StockBody({ data }: { data: StockDashboardData }) {
  const exceptions: ControlCenterException[] = data.exceptions.map((e) => ({
    code: e.code,
    severity: severityBand(e.severity),
    rawSeverity: e.severity,
    message: e.message,
    href: exceptionHref(e.code),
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

  return (
    <>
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
                  <p className="text-[10px] font-bold uppercase tracking-wide text-cfo-muted">Opening</p>
                  <p className="text-[12.5px] font-semibold tabular text-cfo-ink">{kgDisp(w.openingKg)}</p>
                  <p className="mt-0.5 text-[11px] tabular text-cfo-muted">{mt(w.openingKg)}</p>
                </div>
              </div>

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

      {/* ---------------- By-product / waste matrix ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              By-Product &amp; Waste Inventory Matrix — All Eight Grades
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Generated by approved cleaning runs, sold through waste_sales, and the closing physical balance per
              grade (signed reconciliation adjustments included).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="cfo-pill cfo-pill-orange">Generated {kgDisp(data.wasteTotals.generatedKg)}</span>
            <span className="cfo-pill cfo-pill-blue">Sold {kgDisp(data.wasteTotals.soldKg)}</span>
            <span className="cfo-pill cfo-pill-slate">Closing {kgDisp(data.wasteTotals.closingKg)}</span>
          </div>
        </header>

        <div className="overflow-x-auto">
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

      {/* ---------------- Milling efficiency ---------------- */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <section className="cfo-card cfo-card-pad xl:col-span-2 print:hidden">
          <header className="mb-2">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Milling Efficiency — Yield vs Recoverable Waste vs Unseen Loss
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Stacked share of raw processed per product category. The three series sum to 100% when the period
              mass balance is fully explained.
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
              Approved cleaning logs only · yield + recoverable waste + unseen loss = 100% of raw processed.
            </p>
          </header>
          <div className="overflow-x-auto">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Product</th>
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
                    <td colSpan={8} className="py-6 text-center text-[12px] text-cfo-muted">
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
                    <td className="cfo-num">{kgDisp(m.rawUsedKg)}</td>
                    <td className="cfo-num font-semibold text-cfo-green">{kgDisp(m.cleanGeneratedKg)}</td>
                    <td className="cfo-num text-cfo-orange">{kgDisp(m.wasteGeneratedKg)}</td>
                    <td className="cfo-num text-cfo-red">{kgDisp(m.unseenKg)}</td>
                    <td className="cfo-num font-bold">{m.cleanYieldPct}</td>
                    <td className="cfo-num">{m.wastePct}</td>
                    <td className="cfo-num">{m.unseenPct}</td>
                  </tr>
                ))}
                {data.milling.length > 0 && (
                  <tr className="bg-cfo-surface-2 font-bold">
                    <td>All products</td>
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

      {/* ---------------- Control exceptions ---------------- */}
      <AccountingExceptionsGrid exceptions={exceptions} dense />

      <p className="text-[11px] text-cfo-muted">
        Physical balances as of the reporting date · Canonical mass unit KG with gram precision · MT = KG ÷ 1,000 ·
        Negative balances surface as control exceptions and are never clamped to zero.
      </p>
    </>
  );
}
