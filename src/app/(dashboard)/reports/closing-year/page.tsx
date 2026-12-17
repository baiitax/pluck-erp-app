import type { Metadata } from 'next';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import { requireFinanceOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { resolvePeriod } from '@/lib/period';
import { getClosingYearData, type ClosingYearData } from '@/lib/queries/closing-year';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Closing-Year Financial Pack' };

/** `14523000.50` → `14,523,000.50` (no float arithmetic, sign preserved). */
function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

/** `230173.000` kg → `230.173 MT` (display only — pure string shift on an exact decimal). */
function mtFromKg(kg: string): string {
  const d = kg.startsWith('-') ? kg.slice(1) : kg;
  const neg = kg.startsWith('-');
  const [intPart = '0', frac = '000'] = d.split('.');
  const paddedInt = intPart.padStart(4, '0');
  const intOut = paddedInt.slice(0, -3).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${intOut}.${paddedInt.slice(-3)}${frac.slice(0, 3)} MT`;
}


/**
 * Closing-Year Financial Pack — DIRECTOR / CFO only. A4 portrait.
 *
 *   §1  Annual Executive Summary: revenue/profit lines + asset-backed EV
 *       opening vs closing with the movement by balance-sheet component.
 *   §2  Inventory & IAS 2 roll-forward per product (RAW / CLEAN / WASTE kg),
 *       closing carrying values and the COGS build-up.
 *   §3  PPE schedule with cost, accumulated depreciation, impairment and NBV.
 *   §4  Year-end schedules: corporate payables, trade creditors, closing
 *       balance sheet summary and the Dual-Director / CFO sign-off blocks.
 */
export default async function ClosingYearPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}) {
  await requireFinanceOrRedirect();
  const sp = await searchParams;
  const parsed = Number.parseInt(sp.year ?? '', 10);
  const year = Number.isFinite(parsed) && parsed >= 2023 && parsed <= 2100 ? parsed : new Date().getUTCFullYear();
  const period = resolvePeriod('FULL_YEAR', year);

  const result = await runQuery(() => getClosingYearData(year, period), 'ClosingYear');

  return (
    <div className="space-y-5 print:space-y-3">
      <header className="report-header mb-2">
        <div className="report-company">
          <div className="report-logo-placeholder">PA</div>
          <div>
            <p className="report-company-name">Pluck Agro Allied Limited</p>
            <p className="report-doc-title">Closing-Year Financial Pack — FY {year}</p>
            <p className="report-doc-meta">
              Year ended {period.lastDay.toISOString().slice(0, 10)} · A4 Portrait · Strict IAS 2 asset-backed basis
            </p>
          </div>
        </div>
        <div className="report-generated">
          <p>Generated</p>
          <p className="font-semibold">{new Date().toISOString().slice(0, 10)}</p>
        </div>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Statutory & Board Reporting</p>
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">Closing-Year Financial Pack</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
            Financial year ending {period.lastDay.toISOString().slice(0, 10)}. Annual executive summary with the
            asset-backed Enterprise Value opening vs closing, IAS 2 inventory roll-forward, PPE schedule,
            year-end creditor schedules and the dual sign-off blocks — formatted for A4 portrait printing.
          </p>
        </div>
        <div className="flex items-center gap-2 print:hidden">
          <YearPicker year={year} />
          <PrintButton />
        </div>
      </div>

      {!result.ok ? (
        <FinancialFailSafe source="The Closing-Year Financial Pack" detail={result.error} onRetryHref={`/reports/closing-year?year=${year}`} />
      ) : (
        <ClosingBody data={result.data} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Small client-free controls (plain links — the year picker is a native form)
// ---------------------------------------------------------------------------

function YearPicker({ year }: { year: number }) {
  const years: number[] = [];
  for (let y = Math.max(2023, year - 5); y <= Math.min(new Date().getUTCFullYear(), year + 1); y += 1) years.push(y);
  return (
    <form method="get" action="/reports/closing-year" className="flex items-center gap-1.5">
      <select
        name="year"
        defaultValue={String(year)}
        aria-label="Financial year"
        className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[12px] font-semibold text-cfo-ink focus:border-cfo-navy focus:outline-none"
      >
        {years.map((y) => (
          <option key={y} value={y}>
            FY {y}
          </option>
        ))}
      </select>
      <button
        type="submit"
        className="rounded-lg bg-cfo-navy px-3 py-1.5 text-[12px] font-bold text-white transition hover:opacity-90"
      >
        Open
      </button>
    </form>
  );
}

function PrintButton() {
  // Server component can't call window.print — render a link to the print
  // portal route which triggers the browser dialog on load.
  return (
    <a
      href="/reports/closing-year/print"
      target="_blank"
      rel="noopener noreferrer"
      className="rounded-lg border border-cfo-line bg-white px-3 py-1.5 text-[12px] font-bold text-cfo-ink transition hover:border-cfo-navy"
    >
      Print / Save PDF
    </a>
  );
}

// ---------------------------------------------------------------------------
//  Body
// ---------------------------------------------------------------------------

function ClosingBody({ data }: { data: ClosingYearData }) {
  const exec = data.executive;
  const inv = data.inventory;
  const ppe = data.ppe;
  const sched = data.schedules;

  return (
    <>
      {/* ---------------- Header strip ---------------- */}
      <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none print:px-2 print:py-1">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-[11.5px]">
          <p>
            <span className="text-cfo-muted">Financial year</span>{' '}
            <b className="text-cfo-ink">
              {data.period.start} → {data.period.end}
            </b>
          </p>
          <p>
            <span className="text-cfo-muted">Reporting date</span>{' '}
            <b className="text-cfo-ink">{data.period.reportingDate}</b>
          </p>
          <p>
            <span className="text-cfo-muted">Closing FX</span>{' '}
            <b className="tabular text-cfo-ink">₦{data.fx.closing}/USD</b>{' '}
            <span className="text-cfo-muted">(eff. {data.fx.closingDate})</span>
          </p>
          <p>
            <span className="text-cfo-muted">Average FX</span>{' '}
            <b className="tabular text-cfo-ink">₦{data.fx.average}/USD</b>
          </p>
        </div>
      </section>

      {/* ---------------- §1 Executive summary ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§1 · Annual Executive Summary</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Full-year results on the strict IAS 2 basis, and the asset-backed Enterprise Value measured at{' '}
            {data.fx.openingDate} (opening) against {data.period.reportingDate} (closing).
          </p>
        </header>

        <div className="grid grid-cols-2 gap-3 border-b border-cfo-line p-4 sm:grid-cols-4 print:grid-cols-4 print:gap-2 print:p-2">
          <ExecStat label="Net Export Revenue" value={moneyNGN(exec.revenueNgn)} />
          <ExecStat label="Gross Profit" value={moneyNGN(exec.grossProfitNgn)} tone={exec.grossProfitNgn.startsWith('-') ? 'red' : 'green'} />
          <ExecStat label="Operating Profit" value={moneyNGN(exec.operatingProfitNgn)} tone={exec.operatingProfitNgn.startsWith('-') ? 'red' : 'green'} />
          <ExecStat label="Net Profit" value={moneyNGN(exec.netProfitNgn)} tone={exec.netProfitNgn.startsWith('-') ? 'red' : 'green'} />
        </div>

        <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-3 print:grid-cols-3 print:gap-2 print:p-2">
          <article
            className="rounded-[14px] p-4 text-white print:rounded-none print:border print:border-gray-900 print:p-2"
            style={{ background: 'linear-gradient(135deg, #1d3218, #314a27)' }}
          >
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Enterprise Value — Opening</p>
            <p className="mt-1.5 text-[18px] font-bold tabular text-white">{moneyNGN(exec.openingEvNgn)}</p>
            <p className="mt-2 border-t border-white/10 pt-1.5 text-[10.5px] text-slate-400">
              At {data.fx.openingDate} · Assets {moneyNGN(exec.openingTotalAssetsNgn)} − Liabilities{' '}
              {moneyNGN(exec.openingTotalLiabilitiesNgn)}
            </p>
          </article>
          <article
            className="rounded-[14px] p-4 text-white print:rounded-none print:border print:border-gray-900 print:p-2"
            style={{ background: 'linear-gradient(135deg, #1d3218, #314a27)' }}
          >
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Enterprise Value — Closing</p>
            <p className={`mt-1.5 text-[18px] font-bold tabular ${exec.closingEvNgn.startsWith('-') ? 'text-rose-300' : 'text-white'}`}>
              {moneyNGN(exec.closingEvNgn)}
            </p>
            <p className="mt-2 border-t border-white/10 pt-1.5 text-[10.5px] text-slate-400">
              At {data.period.reportingDate} · Assets {moneyNGN(exec.closingTotalAssetsNgn)} − Liabilities{' '}
              {moneyNGN(exec.closingTotalLiabilitiesNgn)}
            </p>
          </article>
          <article
            className={`rounded-[14px] border p-4 print:rounded-none print:border-gray-900 print:p-2 ${
              exec.movementNgn.startsWith('-') ? 'border-cfo-red/40 bg-cfo-red-soft' : 'border-cfo-green/30 bg-cfo-green-soft'
            }`}
          >
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Movement FY {data.year}</p>
            <p className={`mt-1.5 text-[18px] font-bold tabular ${exec.movementNgn.startsWith('-') ? 'text-cfo-red' : 'text-cfo-green'}`}>
              {moneyNGN(exec.movementNgn)}
            </p>
            <p className="mt-2 border-t border-current/10 pt-1.5 text-[10.5px] text-cfo-muted">
              Bridge {exec.bridgeTies ? 'ties out' : `residual ${moneyNGN(exec.bridgeResidualNgn)}`} · Closing EV =
              Assets − Liabilities to the kobo
            </p>
          </article>
        </div>

        <div className="overflow-x-auto border-t border-cfo-line print:overflow-visible">
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <thead>
              <tr>
                <th className="text-left">Balance-sheet component</th>
                <th className="text-right">Opening ({data.fx.openingDate})</th>
                <th className="text-right">Closing ({data.period.reportingDate})</th>
                <th className="text-right">Movement</th>
              </tr>
            </thead>
            <tbody>
              {exec.components.map((c) => (
                <tr key={c.label}>
                  <td className="text-[11.5px]">
                    {c.label}
                    {c.kind === 'LIABILITY' ? (
                      <span className="ml-1.5 rounded bg-cfo-surface-2 px-1.5 py-0.5 text-[9px] font-semibold text-cfo-muted">
                        deduction
                      </span>
                    ) : null}
                  </td>
                  <td className="cfo-num">{ngn(c.openingNgn)}</td>
                  <td className="cfo-num font-semibold">{ngn(c.closingNgn)}</td>
                  <td className={`cfo-num font-bold ${c.movementNgn.startsWith('-') ? 'text-cfo-red' : 'text-cfo-green'}`}>
                    {ngn(c.movementNgn)}
                  </td>
                </tr>
              ))}
              <tr className="bg-cfo-navy font-bold text-white">
                <td>Net Asset-Backed Enterprise Value</td>
                <td className="cfo-num">{ngn(exec.openingEvNgn)}</td>
                <td className="cfo-num">{ngn(exec.closingEvNgn)}</td>
                <td className="cfo-num">{ngn(exec.movementNgn)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="border-t border-cfo-line px-4 py-1.5 text-[10px] text-cfo-muted print:px-2">
          Opening balances are measured from pre-year-date data and translated at the closing FX basis for a
          like-for-like comparison. Liability movements are shown as the change in the obligation (a positive number
          reduces Enterprise Value).
        </p>
      </section>

      {/* ---------------- §2 Inventory & IAS 2 roll-forward ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§2 · Inventory &amp; IAS 2 Roll-Forward</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Opening + inflows − outflows ± adjustments = closing, per stage and per product. KG at gram precision;
            MT = KG ÷ 1,000.
          </p>
        </header>

        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[10px] print:text-[8px]">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 bg-cfo-surface-2 text-left print:static">Product</th>
                <th className="text-left">Stage</th>
                <th className="text-right">Opening</th>
                <th className="text-right">Inflow</th>
                <th className="text-right">Outflow</th>
                <th className="text-right">Adjustment</th>
                <th className="text-right">Closing</th>
                <th className="text-right">Closing MT</th>
                <th className="text-right">Carrying Value</th>
              </tr>
            </thead>
            <tbody>
              {inv.rows.map((r) => (
                <InventoryTriplet key={r.productId} row={r} />
              ))}
              <tr className="bg-cfo-navy font-bold text-white">
                <td>Total</td>
                <td>ALL</td>
                <td className="cfo-num">{ngn(inv.totals.rawOpeningKg)}</td>
                <td className="cfo-num text-slate-300">—</td>
                <td className="cfo-num text-slate-300">—</td>
                <td className="cfo-num text-slate-300">—</td>
                <td className="cfo-num">{ngn(inv.totals.rawClosingKg)}</td>
                <td className="cfo-num">{mtFromKg(inv.totals.rawClosingKg)}</td>
                <td className="cfo-num">{ngn(inv.totals.closingValueNgn)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-2 gap-3 border-t border-cfo-line p-4 sm:grid-cols-4 print:grid-cols-4 print:gap-2 print:p-2">
          <MiniStat label="RAW closing value" value={moneyNGN(inv.totals.rawClosingValueNgn)} />
          <MiniStat label="CLEAN closing value" value={moneyNGN(inv.totals.cleanClosingValueNgn)} />
          <MiniStat label="WASTE closing value" value={moneyNGN(inv.totals.wasteClosingValueNgn)} />
          <MiniStat label="Total inventory (IAS 2)" value={moneyNGN(inv.totals.closingValueNgn)} bold />
        </div>

        <div className="border-t border-cfo-line p-4 print:p-2">
          <h4 className="mb-2 text-[11.5px] font-bold tracking-tight text-cfo-ink">
            Period COGS build-up (dispatched {ngn(inv.cogsBuild.dispatchedKg)} kg · avg ₦
            {ngn(inv.cogsBuild.avgUnitCostPerKg)}/kg)
          </h4>
          <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <tbody>
              <tr>
                <td>Raw cost of material consumed (allocated to dispatched kg)</td>
                <td className="cfo-num">{ngn(inv.cogsBuild.rawCostNgn)}</td>
              </tr>
              <tr>
                <td>+ Direct factory conversion (allocated)</td>
                <td className="cfo-num">{ngn(inv.cogsBuild.conversionNgn)}</td>
              </tr>
              <tr>
                <td>− Waste NRV credit (allocated)</td>
                <td className="cfo-num">{ngn(inv.cogsBuild.wasteNrvCreditNgn)}</td>
              </tr>
              <tr className="bg-cfo-surface-2 font-bold">
                <td>= Cost of Sales recognised in the income statement</td>
                <td className="cfo-num">{ngn(inv.cogsBuild.cogsNgn)}</td>
              </tr>
            </tbody>
          </table>
          </div>
        </div>
      </section>

      {/* ---------------- §3 PPE schedule ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§3 · Property, Plant &amp; Equipment Schedule</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            {ppe.totals.count} active asset{ppe.totals.count === 1 ? '' : 's'} carried at net book value as of{' '}
            {data.period.reportingDate}.
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[10.5px] print:text-[8.5px]">
            <thead>
              <tr>
                <th className="text-left">Asset</th>
                <th className="text-left">Category</th>
                <th className="text-left">Acquired</th>
                <th className="text-right">Acquisition Cost</th>
                <th className="text-right">Accum. Depreciation</th>
                <th className="text-right">Impairment</th>
                <th className="text-right">Net Book Value</th>
                <th className="text-right">Life (mo)</th>
                <th className="text-left">Status</th>
              </tr>
            </thead>
            <tbody>
              {ppe.rows.map((a) => (
                <tr key={a.assetCode} className={a.status === 'DISPOSED' ? 'text-cfo-muted line-through' : undefined}>
                  <td className="text-[11px] font-semibold text-cfo-ink">
                    {a.assetName}
                    <span className="ml-1.5 font-mono text-[9px] font-normal text-cfo-muted">{a.assetCode}</span>
                  </td>
                  <td className="text-[10.5px]">{a.category}</td>
                  <td className="text-[10.5px] tabular">{a.purchaseDate}</td>
                  <td className="cfo-num">{ngn(a.acquisitionCostNgn)}</td>
                  <td className="cfo-num">{ngn(a.accumulatedDepreciationNgn)}</td>
                  <td className="cfo-num">{ngn(a.impairmentNgn)}</td>
                  <td className="cfo-num font-bold">{ngn(a.netBookValueNgn)}</td>
                  <td className="cfo-num">{a.usefulLifeMonths ?? '—'}</td>
                  <td className="text-[9.5px] font-semibold">
                    <span
                      className={`rounded px-1.5 py-0.5 ${
                        a.status === 'ACTIVE'
                          ? 'bg-cfo-green-soft text-cfo-green'
                          : a.status === 'DISPOSED'
                            ? 'bg-cfo-surface-2 text-cfo-muted'
                            : 'bg-cfo-orange-soft text-cfo-orange'
                      }`}
                    >
                      {a.status.replaceAll('_', ' ')}
                    </span>
                  </td>
                </tr>
              ))}
              <tr className="bg-cfo-navy font-bold text-white">
                <td colSpan={3}>Total active assets</td>
                <td className="cfo-num">{ngn(ppe.totals.acquisitionCostNgn)}</td>
                <td className="cfo-num">{ngn(ppe.totals.accumulatedDepreciationNgn)}</td>
                <td className="cfo-num">{ngn(ppe.totals.impairmentNgn)}</td>
                <td className="cfo-num">{ngn(ppe.totals.netBookValueNgn)}</td>
                <td className="cfo-num text-slate-300">—</td>
                <td className="text-slate-300">{ppe.totals.count} assets</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------------- §4 Year-end schedules ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§4a · Corporate Payables Schedule</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Investor / corporate obligations at {data.period.reportingDate}: total obligation, settlements to date and
            the open balance with its due date and overdue status.
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[10.5px] print:text-[8.5px]">
            <thead>
              <tr>
                <th className="text-left">Ref</th>
                <th className="text-left">Creditor</th>
                <th className="text-right">Principal</th>
                <th className="text-right">Markup</th>
                <th className="text-right">Total Obligation</th>
                <th className="text-right">Settled</th>
                <th className="text-right">Outstanding</th>
                <th className="text-left">Due Date</th>
                <th className="text-right">Days Past Due</th>
              </tr>
            </thead>
            <tbody>
              {sched.corporatePayables.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-6 text-center text-[12px] text-cfo-muted">
                    No corporate payables on record at the reporting date.
                  </td>
                </tr>
              )}
              {sched.corporatePayables.map((p) => (
                <tr key={p.payableRef}>
                  <td className="font-mono text-[9.5px] font-semibold">{p.payableRef}</td>
                  <td className="text-[11px]">
                    {p.creditorName}
                    {p.overdue ? (
                      <span className="ml-1.5 rounded bg-cfo-red-soft px-1.5 py-0.5 text-[8.5px] font-bold text-cfo-red">
                        OVERDUE
                      </span>
                    ) : null}
                  </td>
                  <td className="cfo-num">{ngn(p.principalNgn)}</td>
                  <td className="cfo-num">{ngn(p.markupNgn)}</td>
                  <td className="cfo-num">{ngn(p.totalObligationNgn)}</td>
                  <td className="cfo-num">{ngn(p.settledNgn)}</td>
                  <td className="cfo-num font-bold">{ngn(p.outstandingNgn)}</td>
                  <td className="text-[10.5px] tabular">{p.dueDate ?? '—'}</td>
                  <td className={`cfo-num ${p.overdue ? 'font-bold text-cfo-red' : ''}`}>
                    {p.daysPastDue > 0 ? p.daysPastDue : '—'}
                  </td>
                </tr>
              ))}
              <tr className="bg-cfo-surface-2 font-bold">
                <td colSpan={6}>Total outstanding</td>
                <td className="cfo-num">{ngn(sched.corporatePayablesTotalNgn)}</td>
                <td colSpan={2} className="text-[10.5px] font-semibold text-cfo-red">
                  Overdue {ngn(sched.corporatePayablesOverdueNgn)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <header className="border-t border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§4b · Trade Creditors &amp; Supplier Ledger</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Approved deliveries not yet covered by supplier funding, per supplier. Prepaid advances are current
            assets and shown for completeness.
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[10.5px] print:text-[8.5px]">
            <thead>
              <tr>
                <th className="text-left">Supplier</th>
                <th className="text-right">Total Delivered</th>
                <th className="text-right">Prepaid Advance</th>
                <th className="text-right">Trade Creditor</th>
              </tr>
            </thead>
            <tbody>
              {sched.tradeCreditors.map((s) => (
                <tr key={s.supplierId}>
                  <td className="text-[11px] font-semibold text-cfo-ink">
                    {s.name}
                    <span className="ml-1.5 font-mono text-[9px] font-normal text-cfo-muted">{s.legacyCode}</span>
                  </td>
                  <td className="cfo-num">{ngn(s.totalDeliveredNgn)}</td>
                  <td className="cfo-num">{ngn(s.prepaidAdvanceNgn)}</td>
                  <td className="cfo-num font-bold">{ngn(s.tradeCreditorNgn)}</td>
                </tr>
              ))}
              <tr className="bg-cfo-surface-2 font-bold">
                <td>Total</td>
                <td className="cfo-num text-cfo-muted">—</td>
                <td className="cfo-num">{ngn(sched.supplierAdvancesTotalNgn)}</td>
                <td className="cfo-num">{ngn(sched.tradeCreditorsTotalNgn)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <header className="border-t border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§4c · Closing Balance Sheet Summary</h3>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <tbody>
              {sched.balanceSheet.map((line, i) => (
                <tr
                  key={`${line.label}-${i}`}
                  className={
                    line.kind === 'SUBTOTAL'
                      ? i === sched.balanceSheet.length - 1
                        ? 'bg-cfo-navy font-bold text-white'
                        : 'bg-cfo-surface-2 font-semibold'
                      : undefined
                  }
                >
                  <td className={line.kind === 'LIABILITY' ? 'pl-5' : undefined}>{line.label}</td>
                  <td className="cfo-num">{ngn(line.amountNgn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------------- Exceptions ---------------- */}
      {data.exceptions.length > 0 && (
        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Control Exceptions Carried in This Pack</h3>
          </header>
          <ul className="divide-y divide-cfo-line px-4 py-1 text-[11px] print:px-2">
            {data.exceptions.map((e, i) => (
              <li key={`${e.code}-${i}`} className="flex items-start gap-2 py-1.5">
                <span className="cfo-pill cfo-pill-orange mt-0.5 shrink-0 font-mono text-[9px]">{e.code}</span>
                <span className="text-cfo-muted">{e.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ---------------- Sign-off ---------------- */}
      <section className="cfo-signature-row grid grid-cols-1 gap-6 sm:grid-cols-3 print:mt-8">
        <div>
          <p className="text-[11px] font-bold text-cfo-ink">Director 1 — Signature &amp; Date</p>
          <p className="mt-4 border-t border-cfo-ink pt-1 text-[10px] text-cfo-muted">Name / Designation</p>
        </div>
        <div>
          <p className="text-[11px] font-bold text-cfo-ink">Director 2 — Signature &amp; Date</p>
          <p className="mt-4 border-t border-cfo-ink pt-1 text-[10px] text-cfo-muted">Name / Designation</p>
        </div>
        <div>
          <p className="text-[11px] font-bold text-cfo-ink">Chief Financial Officer — Signature &amp; Date</p>
          <p className="mt-4 border-t border-cfo-ink pt-1 text-[10px] text-cfo-muted">Name / Designation</p>
        </div>
      </section>

      <p className="text-[10.5px] text-cfo-muted">
        Prepared on the strict IAS 2 asset-backed basis. No EBITDA, no adjusted earnings, no valuation multiples and
        no sensitivity tables are presented anywhere in this pack — the financial position is stated at verified
        carrying values only. Figures are exact decimal strings rounded to the kobo at the point of display.
      </p>
    </>
  );
}

// ---------------------------------------------------------------------------
//  Sub-components
// ---------------------------------------------------------------------------

function InventoryTriplet({ row }: { row: ClosingYearData['inventory']['rows'][number] }) {
  const stages = [
    {
      key: 'RAW',
      opening: row.rawOpeningKg,
      inflow: row.rawPurchasedKg,
      outflow: row.rawUsedKg,
      adjustment: row.rawAdjustmentKg,
      closing: row.rawClosingKg,
      value: row.rawClosingValueNgn,
    },
    {
      key: 'CLEAN',
      opening: row.cleanOpeningKg,
      inflow: addStrings(row.cleanGeneratedKg, row.cleanTransferNetKg),
      outflow: row.cleanDispatchedKg,
      adjustment: row.cleanAdjustmentKg,
      closing: row.cleanClosingKg,
      value: row.cleanClosingValueNgn,
    },
    {
      key: 'WASTE',
      opening: row.wasteOpeningKg,
      inflow: row.wasteGeneratedKg,
      outflow: row.wasteSoldKg,
      adjustment: row.wasteAdjustmentKg,
      closing: row.wasteClosingKg,
      value: row.wasteClosingValueNgn,
    },
  ];

  return (
    <>
      {stages.map((s, i) => (
        <tr key={`${row.productId}-${s.key}`} className={i === 0 ? 'border-t-2 border-cfo-line' : undefined}>
          <td className="sticky left-0 z-10 bg-white print:static">
            {i === 0 ? (
              <>
                <span className="text-[11px] font-bold text-cfo-ink">{row.productName}</span>
                <span className="ml-1.5 font-mono text-[9px] text-cfo-muted">{row.legacyCode}</span>
              </>
            ) : (
              <span className="text-[9.5px] text-cfo-muted">&nbsp;</span>
            )}
          </td>
          <td className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{s.key}</td>
          <td className="cfo-num">{ngn(s.opening)}</td>
          <td className="cfo-num">{ngn(s.inflow)}</td>
          <td className="cfo-num">{ngn(s.outflow)}</td>
          <td className="cfo-num">{ngn(s.adjustment)}</td>
          <td className={`cfo-num font-semibold ${s.closing.startsWith('-') ? 'text-cfo-red' : ''}`}>{ngn(s.closing)}</td>
          <td className="cfo-num text-[10px]">{mtFromKg(s.closing)}</td>
          <td className="cfo-num">{ngn(s.value)}</td>
        </tr>
      ))}
    </>
  );
}

/** Exact decimal-string addition for display of composite inflow (never float). */
function addStrings(a: string, b: string): string {
  const negA = a.startsWith('-');
  const negB = b.startsWith('-');
  const [ai = '0', af = '000'] = (negA ? a.slice(1) : a).split('.');
  const [bi = '0', bf = '000'] = (negB ? b.slice(1) : b).split('.');
  const scale = 1000;
  const toInt = (i: string, f: string, neg: boolean): bigint => {
    const v = BigInt(i || '0') * BigInt(scale) + BigInt(f.padEnd(3, '0').slice(0, 3));
    return neg ? -v : v;
  };
  const total = toInt(ai, af, negA) + toInt(bi, bf, negB);
  const neg = total < BigInt(0);
  const abs = neg ? -total : total;
  const intPart = abs / BigInt(scale);
  const frac = (abs % BigInt(scale)).toString().padStart(3, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${frac}`;
}

function ExecStat({ label, value, tone }: { label: string; value: string; tone?: 'green' | 'red' }) {
  const color = tone === 'red' ? 'text-cfo-red' : tone === 'green' ? 'text-cfo-green' : 'text-cfo-ink';
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2 print:rounded-none print:border-gray-900">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{label}</p>
      <p className={`mt-0.5 text-[15px] font-bold tabular ${color}`}>{value}</p>
    </div>
  );
}

function MiniStat({ label, value, bold = false }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2 print:rounded-none print:border-gray-900">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{label}</p>
      <p className={`mt-0.5 text-[14px] tabular ${bold ? 'font-bold text-cfo-ink' : 'text-cfo-ink'}`}>{value}</p>
    </div>
  );
}
