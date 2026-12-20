import type { Metadata } from 'next';
import Link from 'next/link';
import {
  BsArrowDownRight,
  BsArrowUpRight,
  BsBank,
  BsCalendar3,
  BsCashStack,
  BsClockHistory,
  BsGraphUpArrow,
  BsWallet2,
} from 'react-icons/bs';

import AccountingExceptionsGrid from '@/components/cfo/AccountingExceptionsGrid';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PrintButton from '@/components/ui/PrintButton';
import { requireFinanceOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { getLiquidityData, type LiquidityData } from '@/lib/queries/liquidity';
import { moneyCompact, moneyNGN } from '@/lib/money';
import type { ControlCenterException } from '@/lib/queries/control-center';

export const metadata: Metadata = { title: 'Liquidity & Working Capital' };

const RUNWAY_TONE: Record<LiquidityData['burn']['runwayStatus'], { card: string; label: string }> = {
  healthy: { card: 'border-cfo-green/40', label: 'Healthy' },
  watch: { card: 'border-cfo-orange/40', label: 'Watch' },
  critical: { card: 'border-cfo-red/40 bg-cfo-red-soft', label: 'Critical' },
  'no-burn': { card: '', label: 'No burn' },
};

/**
 * Liquidity & Working Capital Overview — DIRECTOR / CFO only.
 *
 *   • Treasury KPIs: NGN cash, USD cash (native + NGN), burn, runway, NWC
 *   • Current / Quick / Cash ratios computed from live balances
 *   • 30 / 60 / 90 / 90+ maturity ladder: payables vs receivable aging
 *   • Imprest / petty-cash float summary
 */
export default async function LiquidityPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string }>;
}) {
  await requireFinanceOrRedirect();
  const params = await searchParams;
  const season = parseSeason(params.season);
  const year = parseYear(params.year, defaultYearFor(season));
  const period = resolvePeriod(season, year);
  // The position is struck at the SAME reporting date the CFO Control Center
  // and Executive Dashboard use for this period, not at "today". Today's date
  // silently settled payables and picked up newer bank snapshots, which is why
  // this page reported +₦230.3 M of working capital against the −₦121.6 M the
  // Control Center showed for the same selection.
  const result = await runQuery(() => getLiquidityData(period.reportingDate), 'Liquidity');

  return (
    <div className="space-y-5">
      <header className="cfo-print-only mb-4 border-b border-slate-300 pb-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Pluck Agro Allied Limited</p>
        <h2 className="text-lg font-bold text-black">Liquidity &amp; Working Capital</h2>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Executive Analytics</p>
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">Liquidity &amp; Working Capital</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
            Cash position, burn runway, working-capital ratios and a 30/60/90-day maturity ladder of investor and
            supplier obligations against export receivables.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <div className="rounded-xl bg-white p-1 shadow-sm">
            <PeriodFilterBar season={season} year={year} years={yearOptions(new Date().getUTCFullYear(), 2023)} />
          </div>
          <PrintButton label="Print Report" />
        </div>
      </div>
      <p className="num text-[11px] text-cfo-muted">
        {period.label} <span className="mx-1.5">·</span> Period {period.start.toISOString().slice(0, 10)} to{' '}
        {period.lastDay.toISOString().slice(0, 10)} <span className="mx-1.5">·</span> Reporting date{' '}
        {period.reportingDate.toISOString().slice(0, 10)} — the same date the Control Center and Executive Dashboard
        use.
      </p>

      {/* Cross-mode deep links (portal swap between Executive Control and Accounting & Recon).
          Print-hidden: this is navigation chrome, not part of the report. */}
      <nav aria-label="Go to the accounting view" className="flex flex-wrap items-center gap-2 print:hidden">
        <Link href="/accounting/reconciliation" className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-[#0A6B2C] shadow-sm hover:bg-[#0C8838]/10">
          Reconcile / Feeds →
        </Link>
        <Link href="/accounting" className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-cfo-ink shadow-sm hover:bg-slate-50">
          Accounting &amp; Recon mode
        </Link>
        <Link href="/treasury/banks" className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-cfo-ink shadow-sm hover:bg-slate-50">
          Bank accounts →
        </Link>
      </nav>

      {!result.ok ? (
        <FinancialFailSafe source="The liquidity position" detail={result.error} onRetryHref="/dashboard/liquidity" />
      ) : (
        <LiquidityBody data={result.data} />
      )}
    </div>
  );
}

function LiquidityBody({ data }: { data: LiquidityData }) {
  const c = data.cash;
  const wc = data.workingCapital;
  const b = data.burn;
  const tone = RUNWAY_TONE[b.runwayStatus];

  const exceptions: ControlCenterException[] = data.exceptions.map((e) => ({
    code: e.code,
    severity: e.severity,
    rawSeverity: e.severity,
    message: e.message,
    href: e.href,
  }));

  return (
    <>
      {/* ---------------- Treasury KPIs ---------------- */}
      <section aria-label="Treasury position" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <article className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <div className="flex items-start justify-between gap-2">
            <p className="cfo-kpi-label">Total NGN Cash</p>
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-blue-soft text-cfo-blue">
              <BsBank size={13} aria-hidden />
            </span>
          </div>
          <p className="cfo-kpi-value mt-2">{moneyCompact(c.ngnCash, 'NGN')}</p>
          <p className="mt-1 text-[11px] text-cfo-muted">
            Bank closing balances in Naira as of {data.asOf}
          </p>
        </article>

        <article className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <div className="flex items-start justify-between gap-2">
            <p className="cfo-kpi-label">Total USD Cash</p>
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-green-soft text-cfo-green">
              <BsCashStack size={13} aria-hidden />
            </span>
          </div>
          <p className="cfo-kpi-value mt-2">{moneyCompact(c.usdCash, 'USD')}</p>
          <p className="mt-1 text-[11px] text-cfo-muted">
            ≈ {moneyNGN(c.usdCashNgn)} at closing ₦{data.fx.closing}/USD
          </p>
        </article>

        <article className={`cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none ${tone.card}`}>
          <div className="flex items-start justify-between gap-2">
            <p className="cfo-kpi-label">Cash Runway</p>
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-orange-soft text-cfo-orange">
              <BsCalendar3 size={13} aria-hidden />
            </span>
          </div>
          <p className="cfo-kpi-value mt-2">
            {b.runwayStatus === 'no-burn' ? '∞' : `${b.runwayMonths} mo`}
          </p>
          <p className="mt-1 text-[11px] text-cfo-muted">
            Avg monthly OpEx burn {moneyCompact(b.avgMonthlyOpexNgn, 'NGN')} over {b.monthsObserved} month
            {b.monthsObserved === 1 ? '' : 's'} · <b>{tone.label}</b>
          </p>
        </article>

        <article
          className={`cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none ${
            wc.netWorkingCapitalNgn.startsWith('-') ? 'border-cfo-red/40 bg-cfo-red-soft' : ''
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="cfo-kpi-label">Net Working Capital</p>
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-blue-soft text-cfo-blue">
              <BsGraphUpArrow size={13} aria-hidden />
            </span>
          </div>
          <p className={`cfo-kpi-value mt-2 ${wc.netWorkingCapitalNgn.startsWith('-') ? 'text-cfo-red' : ''}`}>
            {moneyCompact(wc.netWorkingCapitalNgn, 'NGN')}
          </p>
          <p className="mt-1 text-[11px] text-cfo-muted">
            Current assets {moneyCompact(wc.currentAssetsNgn, 'NGN')} − current liabilities{' '}
            {moneyCompact(wc.currentLiabilitiesNgn, 'NGN')}
          </p>
        </article>
      </section>

      {/* ---------------- Ratios + working capital composition ---------------- */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <h3 className="mb-3 text-[13px] font-bold tracking-tight text-cfo-ink">Working Capital Ratios</h3>
          <dl className="space-y-3">
            <RatioRow
              label="Current Ratio"
              value={data.ratios.current}
              hint={`(Cash ${moneyCompact(wc.cashNgn, 'NGN', { code: false })} + A/R ${moneyCompact(wc.receivablesNgn, 'NGN', { code: false })} + Inventory ${moneyCompact(wc.inventoryNgn, 'NGN', { code: false })}) ÷ current liabilities ${moneyCompact(wc.currentLiabilitiesNgn, 'NGN', { code: false })}`}
              good={isAtLeast(data.ratios.current, 1.5)}
            />
            <RatioRow
              label="Quick Ratio"
              value={data.ratios.quick}
              hint="Cash + receivables only (inventory excluded) ÷ current liabilities"
              good={isAtLeast(data.ratios.quick, 1)}
            />
            <RatioRow
              label="Cash Ratio"
              value={data.ratios.cash}
              hint="Cash only ÷ current liabilities"
              good={isAtLeast(data.ratios.cash, 0.5)}
            />
          </dl>
        </section>

        <section className="cfo-card cfo-card-pad xl:col-span-2 print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <h3 className="mb-3 text-[13px] font-bold tracking-tight text-cfo-ink">Working Capital Composition</h3>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <tbody>
                <WcRow label="Cash & equivalents (NGN + USD @ closing FX)" value={wc.cashNgn} />
                <WcRow label="Trade receivables (unpaid approved POs)" value={wc.receivablesNgn} />
                <WcRow label="Inventories (IAS 2 carrying value)" value={wc.inventoryNgn} />
                <WcRow label="Supplier advances (prepaid supplier credit)" value={wc.supplierAdvancesNgn} />
                <WcRow label="Current assets" value={wc.currentAssetsNgn} bold />
                <WcRow label="Corporate payables outstanding (all due dates, incl. overdue)" value={wc.corporatePayablesNgn} negative />
                <WcRow label="Trade creditors (unpaid supplier deliveries)" value={wc.tradeCreditorsNgn} negative />
                <WcRow label="Current liabilities" value={wc.currentLiabilitiesNgn} bold />
                <WcRow label="Net working capital" value={wc.netWorkingCapitalNgn} bold highlight />
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[10.5px] text-cfo-muted">
            Corporate payables shown here are every obligation still outstanding at {data.asOf} (overdue items
            included) — the same basis the Control Center uses — so working capital ties across the executive
            screens. The maturity ladder below buckets the same obligations by due date (30/60/90 day windows).
          </p>
        </section>
      </div>

      {/* ---------------- Debt maturity & cash-flow ladder ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div className="flex items-center gap-2">
            <BsClockHistory size={13} className="text-cfo-blue" aria-hidden />
            <div>
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
                Debt Maturity &amp; Cash-Flow Ladder
              </h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Maturing corporate payables (plus short-dated trade creditors) juxtaposed against open trade
                receivable aging.
              </p>
            </div>
          </div>
        </header>

        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4 print:grid-cols-4 print:gap-2 print:p-2">
          {data.ladder.map((l) => {
            const netNegative = l.netNgn.startsWith('-');
            return (
              <article
                key={l.window}
                className={`rounded-xl border p-3.5 print:rounded-none print:border-gray-900 ${
                  netNegative ? 'border-cfo-red/35 bg-cfo-red-soft' : 'border-cfo-green/30 bg-cfo-green-soft'
                }`}
              >
                <p className="text-[11px] font-bold uppercase tracking-wide text-cfo-muted">{l.window}</p>
                <div className="mt-2 space-y-1.5 text-[12px]">
                  <p className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-cfo-muted">
                      <BsArrowUpRight size={11} className="text-cfo-green" aria-hidden /> Inflows (A/R)
                    </span>
                    <b className="tabular text-cfo-green">{moneyCompact(l.receivablesNgn, 'NGN', { code: false })}</b>
                  </p>
                  <p className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-cfo-muted">
                      <BsArrowDownRight size={11} className="text-cfo-red" aria-hidden /> Outflows (payables)
                    </span>
                    <b className="tabular text-cfo-red">{moneyCompact(l.payablesNgn, 'NGN', { code: false })}</b>
                  </p>
                </div>
                <p
                  className={`mt-2.5 border-t border-current/10 pt-2 text-[13.5px] font-bold tabular ${
                    netNegative ? 'text-cfo-red' : 'text-cfo-green'
                  }`}
                >
                  Net {netNegative ? '' : '+'}
                  {moneyCompact(l.netNgn, 'NGN', { code: false })}
                </p>
              </article>
            );
          })}
        </div>
      </section>

      {/* ---------------- Detail schedules ---------------- */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Corporate Payable Maturity Schedule</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">Investor / Sukuk obligations with contractual due dates.</p>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Ref</th>
                  <th className="text-left">Creditor</th>
                  <th className="text-left">Due Date</th>
                  <th className="text-right">Days</th>
                  <th className="text-right">Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {data.payables.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-[12px] text-cfo-muted">
                      No open corporate payables.
                    </td>
                  </tr>
                )}
                {data.payables.map((p) => (
                  <tr key={p.ref}>
                    <td className="font-mono text-[10.5px] font-semibold">{p.ref}</td>
                    <td className="min-w-[140px] text-[12px]">{p.creditor}</td>
                    <td className="text-[11px] tabular">{p.dueDate ?? '—'}</td>
                    {/* `daysToDue` is due date MINUS as-of: NEGATIVE is already
                        overdue. The colour logic previously read the sign the
                        other way round, so a payable due next week showed in red
                        and one 45 days past its due date showed in plain grey. */}
                    <td
                      className={`cfo-num ${
                        p.daysToDue !== null && p.daysToDue < 0
                          ? 'font-bold text-cfo-red'
                          : p.daysToDue !== null && p.daysToDue <= 30
                            ? 'font-bold text-cfo-orange'
                            : ''
                      }`}
                    >
                      {p.daysToDue ?? '—'}
                    </td>
                    <td className="cfo-num font-bold">{moneyNGN(p.outstandingNgn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Open Export Receivables by Aging</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Unpaid approved / completed POs, aged from the PO date to {data.asOf}.
            </p>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">PO</th>
                  <th className="text-left">Customer</th>
                  <th className="text-left">PO Date</th>
                  <th className="text-left">Ccy</th>
                  <th className="text-right">Outstanding</th>
                  <th className="text-right">Age (d)</th>
                  <th className="text-right">NGN Value</th>
                </tr>
              </thead>
              <tbody>
                {data.receivables.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-[12px] text-cfo-muted">
                      No open receivables — every approved PO is fully settled.
                    </td>
                  </tr>
                )}
                {data.receivables.map((r) => (
                  <tr key={r.poNumber}>
                    <td className="font-mono text-[10.5px] font-semibold">{r.poNumber}</td>
                    <td className="min-w-[130px] text-[12px]">{r.customerName}</td>
                    <td className="text-[11px] tabular">{r.poDate}</td>
                    <td className="text-[11px] font-semibold">{r.currency}</td>
                    <td className="cfo-num font-semibold">
                      {r.currency === 'USD' ? '$' : '₦'}
                      {withThousands(r.outstanding)}
                    </td>
                    <td className={`cfo-num ${r.ageDays > 90 ? 'font-bold text-cfo-red' : r.ageDays > 60 ? 'font-bold text-cfo-orange' : ''}`}>
                      {r.ageDays}
                    </td>
                    <td className="cfo-num font-bold">{moneyNGN(r.outstandingNgn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ---------------- Imprest / petty cash ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div className="flex items-center gap-2">
            <BsWallet2 size={13} className="text-cfo-orange" aria-hidden />
            <div>
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Imprest / Petty-Cash Float</h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Balance available = funded to the custodians − repaid to the office − the general expenses the float
                paid. Expenses are charged at the float level because the ledger never recorded which purse paid them.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="cfo-pill cfo-pill-blue">Funded {moneyCompact(data.imprest.fundingNgn, 'NGN')}</span>
            <span className="cfo-pill cfo-pill-green">Repaid {moneyCompact(data.imprest.repaymentsNgn, 'NGN')}</span>
            <span className="cfo-pill cfo-pill-slate">Expenses {moneyCompact(data.imprest.expensesNgn, 'NGN')}</span>
            <span className={`cfo-pill ${data.imprest.overspent ? 'cfo-pill-red' : 'cfo-pill-slate'}`}>
              Available {moneyCompact(data.imprest.availableNgn, 'NGN')}
            </span>
          </div>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table">
            <thead>
              <tr>
                <th className="text-left">Account</th>
                <th className="text-left">Custodian</th>
                <th className="text-right">Float Ceiling</th>
                <th className="text-right">Cash Funded</th>
                <th className="text-right">Repayments / Returns</th>
                <th className="text-right">Balance In Hand</th>
              </tr>
            </thead>
            <tbody>
              {data.imprest.accounts.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[12px] text-cfo-muted">
                    No imprest accounts registered.
                  </td>
                </tr>
              )}
              {data.imprest.accounts.map((a) => (
                <tr key={a.code}>
                  <td className="font-mono text-[11px] font-semibold">{a.code}</td>
                  <td className="text-[12px]">{a.custodian}</td>
                  <td className="cfo-num text-cfo-muted">{moneyNGN(a.floatCeilingNgn)}</td>
                  <td className="cfo-num">{moneyNGN(a.fundedNgn)}</td>
                  <td className="cfo-num">{moneyNGN(a.repaidNgn)}</td>
                  <td className="cfo-num font-bold">{moneyNGN(a.balanceNgn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="border-t border-cfo-line px-4 py-2 print:hidden">
          <Link href="/treasury/imprest" className="text-[11.5px] font-semibold text-cfo-blue hover:underline">
            Imprest ledger →
          </Link>
        </div>
      </section>

      {/* ---------------- Exceptions ---------------- */}
      <AccountingExceptionsGrid exceptions={exceptions} dense />

      <p className="text-[11px] text-cfo-muted">
        As of {data.asOf} · Closing FX ₦{data.fx.closing}/USD effective {data.fx.closingDate} · Burn = mean monthly
        APPROVED/PAID expense across DIRECT_FACTORY, EXPORT_LOGISTICS and ADMIN_OVERHEAD over the trailing six
        calendar months · Ratios use Decimal arithmetic rounded to 2 decimals.
      </p>
    </>
  );
}

// ---------------------------------------------------------------------------
//  Presentational helpers
// ---------------------------------------------------------------------------

function withThousands(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

/** `"12.34×"` → TRUE when the ratio is at least `threshold`. No float money risk. */
function isAtLeast(ratio: string, threshold: number): boolean {
  const num = Number.parseFloat(ratio.replace('×', ''));
  return Number.isFinite(num) && num >= threshold;
}

function RatioRow({ label, value, hint, good }: { label: string; value: string; hint: string; good: boolean }) {
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <dt className="text-[11px] font-bold uppercase tracking-wide text-cfo-muted">{label}</dt>
        <dd className={`text-[20px] font-bold tabular ${good ? 'text-cfo-green' : 'text-cfo-orange'}`}>{value}</dd>
      </div>
      <p className="mt-1 text-[10.5px] leading-snug text-cfo-muted">{hint}</p>
    </div>
  );
}

function WcRow({
  label,
  value,
  bold = false,
  negative = false,
  highlight = false,
}: {
  label: string;
  value: string;
  bold?: boolean;
  negative?: boolean;
  highlight?: boolean;
}) {
  return (
    <tr className={highlight ? 'bg-cfo-navy text-white' : undefined}>
      <td className={highlight ? 'font-bold text-white' : bold ? 'font-bold text-cfo-ink' : 'text-cfo-muted'}>
        {label}
        {negative ? <span className="ml-1 text-[10px] text-cfo-muted">(liability)</span> : null}
      </td>
      <td className={`cfo-num ${highlight ? 'font-bold text-white' : bold ? 'font-bold' : ''}`}>
        {moneyNGN(value)}
      </td>
    </tr>
  );
}
