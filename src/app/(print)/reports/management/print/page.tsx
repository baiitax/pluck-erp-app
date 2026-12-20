import type { Metadata } from 'next';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PluckLetterheadWebSheet from '@/components/documents/PluckLetterheadWebSheet';
import PrintToolbar from '@/components/ui/PrintToolbar';
import PrintOrientation from '@/app/(dashboard)/reports/management/PrintOrientation';
import { requirePermissionOrRedirect } from '@/lib/session';
import { defaultYearFor, parseSeason, parseYear, resolvePeriod } from '@/lib/period';
import { runQuery } from '@/lib/data-result';
import { getManagementReportData, type ManagementReportData } from '@/lib/queries/management-report';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Management Accounts Pack (Print)' };

function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

const ROW_TONE: Record<string, string> = {
  PLUS: '',
  MINUS: '',
  SUBTOTAL: 'bg-cfo-surface-2 font-semibold',
  RESULT: 'bg-cfo-navy text-white font-bold',
};

/**
 * Standalone A4-landscape printable Management Accounts Pack. Uses the same
 * Phase 3 `getManagementReportData` engine as the dashboard page, so the two
 * views tie to the kobo.
 */
export default async function ManagementPrintPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string }>;
}) {
  await requirePermissionOrRedirect('reports.view');
  const sp = await searchParams;
  const year = parseYear(sp.year, defaultYearFor(parseSeason(sp.season)));
  const season = parseSeason(sp.season);
  const period = resolvePeriod(season, year);

  const res = await runQuery(() => getManagementReportData(period), 'ManagementPrint');

  return (
    <>
      <PrintOrientation orientation="landscape" />
      <PrintToolbar
        backHref={`/reports/management?season=${season}&year=${year}`}
        backLabel="Management Accounts"
        title={`Management Accounts Pack — ${period.label}`}
      />
      {!res.ok ? (
        <div className="p-8">
          <FinancialFailSafe source="The Management Accounts Pack" detail={res.error} onRetryHref={`/reports/management?season=${season}&year=${year}`} />
        </div>
      ) : (
        <ManagementPrintBody data={res.data} />
      )}
    </>
  );
}

function ManagementPrintBody({ data }: { data: ManagementReportData }) {
  return (
    <PluckLetterheadWebSheet
      docType="Management Accounts Pack"
      reference={data.period.label}
      date={new Date().toISOString().slice(0, 10)}
      orientation="landscape"
      footerNote="Asset-backed IAS 2 basis — ties to the ledger to the kobo."
    >
      <header className="mb-3 flex flex-wrap items-end justify-between gap-2 border-b border-cfo-line pb-2">
        <div>
          <p className="text-[13px] font-bold text-cfo-navy">Management Accounts Pack — {data.period.label}</p>
          <p className="text-[10px] text-cfo-muted">
            Period {data.period.start} → {data.period.end} · A4 Landscape · Asset-backed IAS 2 basis
          </p>
        </div>
        <div className="text-right text-[10px] text-cfo-muted">
          <p>Generated</p>
          <p className="font-semibold text-cfo-ink">{new Date().toISOString().slice(0, 10)}</p>
        </div>
      </header>

      <section className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-y border-cfo-line py-1.5 text-[11px]">
        <p>
          <span className="text-cfo-muted">Reporting date</span> <b>{data.period.reportingDate}</b>
        </p>
        <p>
          <span className="text-cfo-muted">Closing FX</span> <b className="tabular">₦{data.fx.closing}/USD</b>
        </p>
        <p>
          <span className="text-cfo-muted">Average FX</span> <b className="tabular">₦{data.fx.average}/USD</b>
        </p>
        <p>
          <span className="text-cfo-muted">Months</span> <b>{data.months.length}</b>
        </p>
      </section>

      <h2 className="mb-1 text-[13px] font-bold text-cfo-navy">§1 · Monthly Comparative IAS 2 Income Statement</h2>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
        <thead>
          <tr>
            <th className="text-left">Line Item</th>
            {data.months.map((m) => (
              <th key={m.month} className="text-right">
                {m.label}
              </th>
            ))}
            <th className="text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {data.isRows.map((r) => (
            <tr key={r.key} className={ROW_TONE[r.kind]}>
              <td>{r.label}</td>
              {r.values.map((v, i) => (
                <td key={i} className="cfo-num whitespace-nowrap">
                  <div>{ngn(v.amountNgn)}</div>
                  <div className={`text-[8px] ${r.kind === 'RESULT' ? 'text-slate-300' : 'text-cfo-muted'}`}>
                    {v.pctOfRevenue}
                  </div>
                </td>
              ))}
              <td className="cfo-num whitespace-nowrap font-bold">
                <div>{ngn(r.totalNgn)}</div>
                <div className={`text-[8px] ${r.kind === 'RESULT' ? 'text-slate-300' : 'text-cfo-muted'}`}>
                  {r.totalPctOfRevenue}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-2 grid grid-cols-4 gap-2 text-center">
        {[
          { l: 'Period Revenue', v: moneyNGN(data.totals.revenueNgn) },
          { l: 'Gross Margin', v: data.totals.grossMarginPct },
          { l: 'Operating Profit', v: moneyNGN(data.totals.operatingProfitNgn) },
          { l: 'Net Margin', v: data.totals.netMarginPct },
        ].map((k) => (
          <div key={k.l} className="rounded-lg border border-cfo-line p-2">
            <p className="text-[8.5px] font-bold uppercase tracking-wide text-cfo-muted">{k.l}</p>
            <p className="mt-0.5 text-[12px] font-bold tabular text-cfo-ink">{k.v}</p>
          </div>
        ))}
      </div>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§2 · Unit Economics by Product</h2>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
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
              <td className="font-semibold">{u.productName}</td>
              <td className="cfo-num">{ngn(u.rawAvcoPerKg)}</td>
              <td className="cfo-num font-semibold">{ngn(u.cleanUnitCostPerKg)}</td>
              <td className="cfo-num">{ngn(u.wasteNrvPerKg)}</td>
              <td className="cfo-num">{ngn(u.cleanGeneratedKg)}</td>
              <td className="cfo-num">{ngn(u.dispatchedKg)}</td>
              <td className="cfo-num font-bold">{ngn(u.cogsNgn)}</td>
              <td className="cfo-num">{ngn(u.closingCleanValueNgn)}</td>
            </tr>
          ))}
          <tr className="bg-cfo-surface-2 font-bold">
            <td>Total</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">{data.unitTotals.cogsPerKg === '—' ? '—' : ngn(data.unitTotals.cogsPerKg)}</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">{ngn(data.unitTotals.dispatchedKg)}</td>
            <td className="cfo-num">{ngn(data.unitTotals.cogsNgn)}</td>
            <td className="cfo-num">—</td>
          </tr>
        </tbody>
      </table>

      <div className="mt-5 grid grid-cols-2 gap-4">
        <div>
          <h2 className="mb-1 text-[13px] font-bold text-cfo-navy">§3a · Operating Expenses by Cost Bucket</h2>
          <table className="cfo-table w-full text-[9px] print:text-[7.5px]">
            <thead>
              <tr>
                <th className="text-left">Bucket</th>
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
                  <td>{b.label.split(' (')[0]}</td>
                  {b.months.map((mm) => (
                    <td key={mm.month} className="cfo-num whitespace-nowrap">
                      {ngn(mm.amountNgn)}
                    </td>
                  ))}
                  <td className="cfo-num whitespace-nowrap font-bold">{ngn(b.totalNgn)}</td>
                  <td className="cfo-num">{b.shareOfOpex}</td>
                </tr>
              ))}
              <tr className="bg-cfo-navy font-bold text-white">
                <td>Total OpEx</td>
                <td colSpan={data.months.length} className="text-right text-slate-300">
                  —
                </td>
                <td className="cfo-num">{ngn(data.opexTotalNgn)}</td>
                <td className="cfo-num">100.0%</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div>
          <h2 className="mb-1 text-[13px] font-bold text-cfo-navy">§3b · Operating Expenses by Category</h2>
          <table className="cfo-table w-full text-[9px] print:text-[7.5px]">
            <thead>
              <tr>
                <th className="text-left">Category</th>
                <th className="text-left">Cost Bucket</th>
                <th className="text-right">Amount</th>
                <th className="text-right">Share</th>
              </tr>
            </thead>
            <tbody>
              {data.opexCategories.map((c) => (
                <tr key={c.categoryId}>
                  <td>{c.name}</td>
                  <td className="text-cfo-muted">{c.bucketLabel.split(' (')[0]}</td>
                  <td className="cfo-num">{ngn(c.totalNgn)}</td>
                  <td className="cfo-num">{c.shareOfOpex}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§4 · Closing Inventory Position at {data.period.end}</h2>
      <table className="cfo-table w-full text-[10px]">
        <tbody>
          <tr>
            <td>RAW closing</td>
            <td className="cfo-num">{ngn(data.inventory.closingRawKg)} kg</td>
          </tr>
          <tr>
            <td>CLEAN closing</td>
            <td className="cfo-num">{ngn(data.inventory.closingCleanKg)} kg</td>
          </tr>
          <tr>
            <td>WASTE closing</td>
            <td className="cfo-num">{ngn(data.inventory.closingWasteKg)} kg</td>
          </tr>
          <tr className="font-bold">
            <td>Carrying value (IAS 2)</td>
            <td className="cfo-num">{moneyNGN(data.inventory.closingInventoryNgn)}</td>
          </tr>
        </tbody>
      </table>

      {data.exceptions.length > 0 && (
        <>
          <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-red">Control Exceptions Carried in This Pack</h2>
          <ul className="text-[9.5px]">
            {data.exceptions.map((e, i) => (
              <li key={`${e.code}-${i}`} className="border-b border-cfo-line py-1">
                <b className="font-mono">{e.code}</b> — {e.message}
              </li>
            ))}
          </ul>
        </>
      )}

      <p className="mt-6 border-t border-cfo-line pt-2 text-[9px] text-cfo-muted">
        Generated {new Date().toISOString().slice(0, 16).replace('T', ' ')} from the live ledger · Strict IAS 2
        asset-backed basis — no EBITDA, no multiples, no sensitivity tables · All amounts NGN unless stated.
      </p>
    </PluckLetterheadWebSheet>
  );
}
