import type { Metadata } from 'next';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import PrintOrientation from './PrintOrientation';
import { requireFinanceOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { getManagementReportData, type ManagementReportData } from '@/lib/queries/management-report';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Management Accounts Pack' };

/** `14523000.50` → `14,523,000.50` (no float arithmetic, sign preserved). */
function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

/** `14523000.50` → `₦14,523,000.50` × 1,000 (display only). */
function ngn000(value: string): string {
  return ngn(value);
}

const ROW_TONE: Record<string, string> = {
  PLUS: '',
  MINUS: '',
  SUBTOTAL: 'bg-cfo-surface-2 font-semibold',
  RESULT: 'bg-cfo-navy text-white font-bold',
};

/**
 * Management Accounts Pack — DIRECTOR / CFO only. A4 landscape.
 *
 *   §1  Multi-column monthly comparative IAS 2 income statement, each line
 *       with its % of revenue, plus period total column.
 *   §2  Unit economics per product (raw AVCO, clean unit cost, waste NRV).
 *   §3  OpEx by CostBucket (monthly) and by expense category.
 *   §4  Closing inventory position (RAW / CLEAN / WASTE kg and NGN value).
 */
export default async function ManagementReportPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string }>;
}) {
  await requireFinanceOrRedirect();
  const sp = await searchParams;
  const year = parseYear(sp.year, defaultYearFor(parseSeason(sp.season)));
  const season = parseSeason(sp.season);
  const period = resolvePeriod(season, year);
  const years = yearOptions(new Date().getUTCFullYear(), 2023);

  const result = await runQuery(() => getManagementReportData(period), 'ManagementReport');

  return (
    <div className="space-y-5 print:space-y-3">
      <PrintOrientation orientation="landscape" />
      <header className="report-header mb-2">
        <div className="report-company">
          <div className="report-logo-placeholder">PA</div>
          <div>
            <p className="report-company-name">Pluck Agro Allied Limited</p>
            <p className="report-doc-title">Management Accounts Pack — {period.label}</p>
            <p className="report-doc-meta">
              Period {period.start.toISOString().slice(0, 10)} to {period.lastDay.toISOString().slice(0, 10)} ·{' '}
              A4 Landscape · Asset-backed IAS 2 basis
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
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">Management Accounts Pack</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
            {period.label} · Monthly comparative IAS 2 income statement with % of revenue, unit economics per
            product, and the full operating-expense analysis. Formatted for A4 landscape printing.
          </p>
        </div>
        <PeriodFilterBar year={year} season={season} years={years} />
      </div>

      {!result.ok ? (
        <FinancialFailSafe
          source="The Management Accounts Pack"
          detail={result.error}
          onRetryHref={`/reports/management?season=${season}&year=${year}`}
        />
      ) : (
        <ReportBody data={result.data} />
      )}
    </div>
  );
}

function ReportBody({ data }: { data: ManagementReportData }) {
  return (
    <>
      {/* ---------------- Header strip ---------------- */}
      <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none print:px-2 print:py-1">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-[11.5px]">
          <p>
            <span className="text-cfo-muted">Period</span>{' '}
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
          <p>
            <span className="text-cfo-muted">Columns</span>{' '}
            <b className="text-cfo-ink">{data.months.length} month{data.months.length === 1 ? '' : 's'} + total</b>
          </p>
        </div>
      </section>

      {/* ---------------- §1 Monthly comparative IAS 2 IS ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
            §1 · Monthly Comparative IAS 2 Income Statement
          </h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Amounts in NGN · each cell shows the amount with its percentage of that month&apos;s revenue beneath ·
            USD revenue translated at the period average rate ₦{data.fx.average}/USD
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 min-w-[220px] bg-cfo-surface-2 text-left print:static">Line Item</th>
                {data.months.map((m) => (
                  <th key={m.month} className="min-w-[92px] text-right">
                    {m.label}
                  </th>
                ))}
                <th className="min-w-[100px] border-l border-cfo-line bg-cfo-navy text-right text-white">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.isRows.map((r) => (
                <tr key={r.key} className={ROW_TONE[r.kind]}>
                  <td
                    className={`sticky left-0 z-10 bg-white print:static ${r.kind === 'RESULT' ? 'bg-cfo-navy font-bold text-white' : ''}`}
                  >
                    {r.label}
                  </td>
                  {r.values.map((v, i) => (
                    <td key={i} className="cfo-num whitespace-nowrap">
                      <div>{ngn(v.amountNgn)}</div>
                      <div className={`text-[9.5px] ${r.kind === 'RESULT' ? 'text-slate-300' : 'text-cfo-muted'}`}>
                        {v.pctOfRevenue}
                      </div>
                    </td>
                  ))}
                  <td className="cfo-num border-l border-cfo-line whitespace-nowrap font-bold">
                    <div>{ngn(r.totalNgn)}</div>
                    <div className={`text-[9.5px] ${r.kind === 'RESULT' ? 'text-slate-300' : 'text-cfo-muted'}`}>
                      {r.totalPctOfRevenue}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid grid-cols-2 gap-3 border-t border-cfo-line px-4 py-3 sm:grid-cols-4 print:grid-cols-4 print:px-2 print:py-1">
          <SummaryCell label="Period Revenue" value={moneyNGN(data.totals.revenueNgn)} />
          <SummaryCell label="Gross Margin" value={data.totals.grossMarginPct} tone={data.totals.grossProfitNgn.startsWith('-') ? 'red' : 'green'} />
          <SummaryCell label="Operating Profit" value={moneyNGN(data.totals.operatingProfitNgn)} tone={data.totals.operatingProfitNgn.startsWith('-') ? 'red' : 'green'} />
          <SummaryCell label="Net Margin" value={data.totals.netMarginPct} tone={data.totals.netProfitNgn.startsWith('-') ? 'red' : 'green'} />
        </div>
      </section>

      {/* ---------------- §2 Unit economics ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§2 · Unit Economics by Product</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Raw AVCO per kg → clean unit cost per kg (raw + allocated conversion − waste NRV credit) → COGS for the
            kg dispatched in the period. Clean unit cost is never clamped to the raw AVCO.
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <thead>
              <tr>
                <th className="text-left">Product</th>
                <th className="text-right">Raw AVCO / kg</th>
                <th className="text-right">Clean Unit Cost / kg</th>
                <th className="text-right">Waste NRV / kg</th>
                <th className="text-right">Clean Generated (kg)</th>
                <th className="text-right">Dispatched (kg)</th>
                <th className="text-right">COGS</th>
                <th className="text-right">Closing Clean Value</th>
              </tr>
            </thead>
            <tbody>
              {data.unitEconomics.map((u) => (
                <tr key={u.productId}>
                  <td className="text-[11.5px] font-semibold text-cfo-ink">
                    {u.productName}
                    <span className="ml-1.5 font-mono text-[9.5px] font-normal text-cfo-muted">{u.legacyCode}</span>
                  </td>
                  <td className="cfo-num">{moneyNGN(u.rawAvcoPerKg)}</td>
                  <td className="cfo-num font-semibold">{moneyNGN(u.cleanUnitCostPerKg)}</td>
                  <td className="cfo-num">{moneyNGN(u.wasteNrvPerKg)}</td>
                  <td className="cfo-num">{ngn(u.cleanGeneratedKg)}</td>
                  <td className="cfo-num">{ngn(u.dispatchedKg)}</td>
                  <td className="cfo-num font-bold">{moneyNGN(u.cogsNgn)}</td>
                  <td className="cfo-num">{moneyNGN(u.closingCleanValueNgn)}</td>
                </tr>
              ))}
              <tr className="bg-cfo-surface-2 font-bold">
                <td>Total</td>
                <td className="cfo-num text-cfo-muted">—</td>
                <td className="cfo-num">{data.unitTotals.cogsPerKg === '—' ? '—' : moneyNGN(data.unitTotals.cogsPerKg)}</td>
                <td className="cfo-num text-cfo-muted">—</td>
                <td className="cfo-num">—</td>
                <td className="cfo-num">{ngn(data.unitTotals.dispatchedKg)}</td>
                <td className="cfo-num">{moneyNGN(data.unitTotals.cogsNgn)}</td>
                <td className="cfo-num">—</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="border-t border-cfo-line px-4 py-1.5 text-[10px] text-cfo-muted print:px-2">
          Total clean unit cost shown in the total row is the weighted COGS per dispatched kg (total COGS ÷ total kg
          dispatched).
        </p>
      </section>

      {/* ---------------- §3 OpEx analysis ---------------- */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2 print:grid-cols-2 print:gap-3">
        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§3a · Operating Expenses by Cost Bucket (monthly)</h3>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table w-full text-[10.5px] print:text-[8.5px]">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 min-w-[170px] bg-cfo-surface-2 text-left print:static">Cost Bucket</th>
                  {data.months.map((m) => (
                    <th key={m.month} className="text-right">
                      {m.label}
                    </th>
                  ))}
                  <th className="text-right">Total</th>
                  <th className="text-right">Share</th>
                </tr>
              </thead>
              <tbody>
                {data.opexBuckets.map((b) => (
                  <tr key={b.bucket}>
                    <td className="sticky left-0 z-10 bg-white text-[11px] print:static">{b.label}</td>
                    {b.months.map((mm) => (
                      <td key={mm.month} className="cfo-num whitespace-nowrap text-[10px]">
                        {ngn000(mm.amountNgn)}
                      </td>
                    ))}
                    <td className="cfo-num whitespace-nowrap font-bold">{ngn000(b.totalNgn)}</td>
                    <td className="cfo-num">{b.shareOfOpex}</td>
                  </tr>
                ))}
                <tr className="bg-cfo-navy font-bold text-white">
                  <td>Total OpEx</td>
                  <td colSpan={data.months.length} className="cfo-num text-right text-slate-300">
                    —
                  </td>
                  <td className="cfo-num">{ngn000(data.opexTotalNgn)}</td>
                  <td className="cfo-num">100.0%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§3b · Operating Expenses by Category</h3>
            <p className="mt-0.5 text-[10.5px] text-cfo-muted">
              Every APPROVED / PAID expense in the period, grouped by its category and snapshotted cost bucket.
            </p>
          </header>
          <div className="max-h-[420px] overflow-auto print:max-h-none print:overflow-visible">
            <table className="cfo-table w-full text-[11px] print:text-[9px]">
              <thead>
                <tr>
                  <th className="sticky top-0 bg-cfo-surface-2 text-left">Category</th>
                  <th className="sticky top-0 bg-cfo-surface-2 text-left">Cost Bucket</th>
                  <th className="sticky top-0 bg-cfo-surface-2 text-right">Amount</th>
                  <th className="sticky top-0 bg-cfo-surface-2 text-right">Share</th>
                </tr>
              </thead>
              <tbody>
                {data.opexCategories.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-[12px] text-cfo-muted">
                      No approved or paid expenses recorded in this period.
                    </td>
                  </tr>
                )}
                {data.opexCategories.map((c) => (
                  <tr key={c.categoryId}>
                    <td className="text-[11.5px] font-medium text-cfo-ink">{c.name}</td>
                    <td className="text-[10.5px] text-cfo-muted">{c.bucketLabel}</td>
                    <td className="cfo-num font-semibold">{moneyNGN(c.totalNgn)}</td>
                    <td className="cfo-num">{c.shareOfOpex}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ---------------- §4 Closing inventory ---------------- */}
      <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none print:px-2 print:py-1">
        <h3 className="mb-2 text-[13px] font-bold tracking-tight text-cfo-ink">§4 · Closing Inventory Position at {data.period.end}</h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 print:grid-cols-4">
          <MiniStat label="RAW closing" value={`${ngn(data.inventory.closingRawKg)} kg`} />
          <MiniStat label="CLEAN closing" value={`${ngn(data.inventory.closingCleanKg)} kg`} />
          <MiniStat label="WASTE closing" value={`${ngn(data.inventory.closingWasteKg)} kg`} />
          <MiniStat label="Carrying value (IAS 2)" value={moneyNGN(data.inventory.closingInventoryNgn)} bold />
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

      <p className="text-[10.5px] text-cfo-muted">
        Prepared on the strict IAS 2 asset-backed basis. No EBITDA, no adjusted earnings, no valuation multiples and
        no sensitivity tables are presented anywhere in this pack — the financial position is stated at verified
        carrying values only.
      </p>
    </>
  );
}

function SummaryCell({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'green' | 'red';
}) {
  const color = tone === 'red' ? 'text-cfo-red' : tone === 'green' ? 'text-cfo-green' : 'text-cfo-ink';
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{label}</p>
      <p className={`mt-0.5 text-[15px] font-bold tabular ${color}`}>{value}</p>
    </div>
  );
}

function MiniStat({ label, value, bold = false }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{label}</p>
      <p className={`mt-0.5 text-[14px] tabular ${bold ? 'font-bold text-cfo-ink' : 'text-cfo-ink'}`}>{value}</p>
    </div>
  );
}
