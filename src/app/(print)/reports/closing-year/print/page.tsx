import type { Metadata } from 'next';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PluckLetterheadWebSheet from '@/components/documents/PluckLetterheadWebSheet';
import PrintToolbar from '@/components/ui/PrintToolbar';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { resolvePeriod } from '@/lib/period';
import { getClosingYearData, type ClosingYearData } from '@/lib/queries/closing-year';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Closing-Year Financial Pack (Print)' };

function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

function mtFromKg(kg: string): string {
  const neg = kg.startsWith('-');
  const d = neg ? kg.slice(1) : kg;
  const [intPart = '0', frac = '000'] = d.split('.');
  const paddedInt = intPart.padStart(4, '0');
  const intOut = paddedInt.slice(0, -3).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${intOut}.${paddedInt.slice(-3)}${frac.slice(0, 3)} MT`;
}

function addStrings(a: string, b: string): string {
  const negA = a.startsWith('-');
  const negB = b.startsWith('-');
  const [ai = '0', af = '000'] = (negA ? a.slice(1) : a).split('.');
  const [bi = '0', bf = '000'] = (negB ? b.slice(1) : b).split('.');
  const scale = BigInt(1000);
  const toInt = (i: string, f: string, neg: boolean): bigint => {
    const v = BigInt(i || '0') * scale + BigInt(f.padEnd(3, '0').slice(0, 3));
    return neg ? -v : v;
  };
  const total = toInt(ai, af, negA) + toInt(bi, bf, negB);
  const neg = total < BigInt(0);
  const abs = neg ? -total : total;
  const intPart = abs / scale;
  const frac = (abs % scale).toString().padStart(3, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${frac}`;
}

/**
 * Standalone A4-portrait printable Closing-Year Financial Pack built on the
 * Phase 3 `getClosingYearData` engine (same figures as the dashboard page).
 */
export default async function ClosingYearPrintPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}) {
  await requirePermissionOrRedirect('reports.view');
  const sp = await searchParams;
  const parsed = Number.parseInt(sp.year ?? '', 10);
  const year = Number.isFinite(parsed) && parsed >= 2023 && parsed <= 2100 ? parsed : new Date().getUTCFullYear();
  const period = resolvePeriod('FULL_YEAR', year);

  const res = await runQuery(() => getClosingYearData(year, period), 'ClosingYearPrint');

  return (
    <>
      <PrintToolbar backHref={`/reports/closing-year?year=${year}`} backLabel="Closing-Year Pack" title={`Closing-Year Financial Pack — FY ${year}`} />
      {!res.ok ? (
        <div className="p-8">
          <FinancialFailSafe source="The Closing-Year Financial Pack" detail={res.error} onRetryHref={`/reports/closing-year?year=${year}`} />
        </div>
      ) : (
        <ClosingPrintBody data={res.data} />
      )}
    </>
  );
}

function ClosingPrintBody({ data }: { data: ClosingYearData }) {
  const exec = data.executive;
  const inv = data.inventory;
  const ppe = data.ppe;
  const sched = data.schedules;

  return (
    <PluckLetterheadWebSheet
      docType="Closing-Year Financial Pack"
      reference={`FY ${data.year} · ${data.period.reportingDate}`}
      date={new Date().toISOString().slice(0, 10)}
      footerNote="Strict IAS 2 asset-backed basis — audit pack retained with the company secretary."
    >
      <header className="mb-3 flex flex-wrap items-end justify-between gap-2 border-b border-cfo-line pb-2">
        <div>
          <p className="text-[13px] font-bold text-cfo-navy">Closing-Year Financial Pack — FY {data.year}</p>
          <p className="text-[10px] text-cfo-muted">
            Year ended {data.period.end === `${data.year + 1}-01-01` ? `${data.year}-12-31` : data.period.end} · A4
            Portrait · Strict IAS 2 asset-backed basis
          </p>
        </div>
        <div className="text-right text-[10px] text-cfo-muted">
          <p>Generated</p>
          <p className="font-semibold text-cfo-ink">{new Date().toISOString().slice(0, 10)}</p>
        </div>
      </header>

      <section className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-y border-cfo-line py-1.5 text-[10.5px]">
        <p>
          <span className="text-cfo-muted">Reporting date</span> <b>{data.period.reportingDate}</b>
        </p>
        <p>
          <span className="text-cfo-muted">Closing FX</span> <b className="tabular">₦{data.fx.closing}/USD</b>
        </p>
        <p>
          <span className="text-cfo-muted">Average FX</span> <b className="tabular">₦{data.fx.average}/USD</b>
        </p>
      </section>

      <h2 className="mb-1 text-[13px] font-bold text-cfo-navy">§1 · Annual Executive Summary</h2>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
        <tbody>
          <tr>
            <td>Net Export Revenue</td>
            <td className="cfo-num">{ngn(exec.revenueNgn)}</td>
          </tr>
          <tr>
            <td>Gross Profit</td>
            <td className="cfo-num">{ngn(exec.grossProfitNgn)}</td>
          </tr>
          <tr>
            <td>Operating Profit</td>
            <td className="cfo-num">{ngn(exec.operatingProfitNgn)}</td>
          </tr>
          <tr className="font-bold">
            <td>Net Profit</td>
            <td className="cfo-num">{ngn(exec.netProfitNgn)}</td>
          </tr>
        </tbody>
      </table>

      <table className="cfo-table mt-2 w-full text-[10px] print:text-[8px]">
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
              <td>
                {c.label}
                {c.kind === 'LIABILITY' ? ' (deduction)' : ''}
              </td>
              <td className="cfo-num">{ngn(c.openingNgn)}</td>
              <td className="cfo-num font-semibold">{ngn(c.closingNgn)}</td>
              <td className="cfo-num font-bold">{ngn(c.movementNgn)}</td>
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
      <p className="mt-1 text-[9px] text-cfo-muted">
        EV Opening {moneyNGN(exec.openingEvNgn)} · EV Closing {moneyNGN(exec.closingEvNgn)} · Bridge{' '}
        {exec.bridgeTies ? 'ties out' : `residual ${moneyNGN(exec.bridgeResidualNgn)}`}
      </p>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§2 · Inventory &amp; IAS 2 Roll-Forward</h2>
      <table className="cfo-table w-full text-[8.5px] print:text-[7.5px]">
        <thead>
          <tr>
            <th className="text-left">Product</th>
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
          {inv.rows.map((r) => {
            const stages = [
              { key: 'RAW', opening: r.rawOpeningKg, inflow: r.rawPurchasedKg, outflow: r.rawUsedKg, adjustment: r.rawAdjustmentKg, closing: r.rawClosingKg, value: r.rawClosingValueNgn },
              { key: 'CLEAN', opening: r.cleanOpeningKg, inflow: addStrings(r.cleanGeneratedKg, r.cleanTransferNetKg), outflow: r.cleanDispatchedKg, adjustment: r.cleanAdjustmentKg, closing: r.cleanClosingKg, value: r.cleanClosingValueNgn },
              { key: 'WASTE', opening: r.wasteOpeningKg, inflow: r.wasteGeneratedKg, outflow: r.wasteSoldKg, adjustment: r.wasteAdjustmentKg, closing: r.wasteClosingKg, value: r.wasteClosingValueNgn },
            ];
            return stages.map((s, i) => (
              <tr key={`${r.productId}-${s.key}`}>
                <td>{i === 0 ? r.productName : ''}</td>
                <td className="font-bold">{s.key}</td>
                <td className="cfo-num">{ngn(s.opening)}</td>
                <td className="cfo-num">{ngn(s.inflow)}</td>
                <td className="cfo-num">{ngn(s.outflow)}</td>
                <td className="cfo-num">{ngn(s.adjustment)}</td>
                <td className="cfo-num font-semibold">{ngn(s.closing)}</td>
                <td className="cfo-num">{mtFromKg(s.closing)}</td>
                <td className="cfo-num">{ngn(s.value)}</td>
              </tr>
            ));
          })}
          <tr className="bg-cfo-navy font-bold text-white">
            <td colSpan={2}>Total</td>
            <td className="cfo-num">{ngn(inv.totals.rawOpeningKg)}</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">{ngn(inv.totals.rawClosingKg)}</td>
            <td className="cfo-num">{mtFromKg(inv.totals.rawClosingKg)}</td>
            <td className="cfo-num">{ngn(inv.totals.closingValueNgn)}</td>
          </tr>
        </tbody>
      </table>

      <table className="cfo-table mt-2 w-full text-[10px] print:text-[8px]">
        <tbody>
          <tr>
            <td>RAW closing value</td>
            <td className="cfo-num">{ngn(inv.totals.rawClosingValueNgn)}</td>
          </tr>
          <tr>
            <td>CLEAN closing value</td>
            <td className="cfo-num">{ngn(inv.totals.cleanClosingValueNgn)}</td>
          </tr>
          <tr>
            <td>WASTE closing value</td>
            <td className="cfo-num">{ngn(inv.totals.wasteClosingValueNgn)}</td>
          </tr>
          <tr className="font-bold">
            <td>Total inventory (IAS 2)</td>
            <td className="cfo-num">{ngn(inv.totals.closingValueNgn)}</td>
          </tr>
        </tbody>
      </table>

      <h3 className="mb-1 mt-3 text-[11px] font-bold text-cfo-navy">Period COGS build-up</h3>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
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
          <tr className="font-bold">
            <td>= Cost of Sales recognised</td>
            <td className="cfo-num">{ngn(inv.cogsBuild.cogsNgn)}</td>
          </tr>
          <tr>
            <td>Dispatched {ngn(inv.cogsBuild.dispatchedKg)} kg · avg ₦{ngn(inv.cogsBuild.avgUnitCostPerKg)}/kg</td>
            <td className="cfo-num">—</td>
          </tr>
        </tbody>
      </table>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§3 · Property, Plant &amp; Equipment Schedule</h2>
      <table className="cfo-table w-full text-[9.5px] print:text-[8px]">
        <thead>
          <tr>
            <th className="text-left">Asset</th>
            <th className="text-left">Category</th>
            <th className="text-left">Acquired</th>
            <th className="text-right">Acquisition Cost</th>
            <th className="text-right">Accum. Dep.</th>
            <th className="text-right">Impairment</th>
            <th className="text-right">NBV</th>
            <th className="text-right">Life (mo)</th>
            <th className="text-left">Status</th>
          </tr>
        </thead>
        <tbody>
          {ppe.rows.map((a) => (
            <tr key={a.assetCode}>
              <td className="font-semibold">{a.assetName}</td>
              <td>{a.category}</td>
              <td className="tabular">{a.purchaseDate}</td>
              <td className="cfo-num">{ngn(a.acquisitionCostNgn)}</td>
              <td className="cfo-num">{ngn(a.accumulatedDepreciationNgn)}</td>
              <td className="cfo-num">{ngn(a.impairmentNgn)}</td>
              <td className="cfo-num font-bold">{ngn(a.netBookValueNgn)}</td>
              <td className="cfo-num">{a.usefulLifeMonths ?? '—'}</td>
              <td>{a.status.replaceAll('_', ' ')}</td>
            </tr>
          ))}
          <tr className="bg-cfo-navy font-bold text-white">
            <td colSpan={3}>Total active assets</td>
            <td className="cfo-num">{ngn(ppe.totals.acquisitionCostNgn)}</td>
            <td className="cfo-num">{ngn(ppe.totals.accumulatedDepreciationNgn)}</td>
            <td className="cfo-num">{ngn(ppe.totals.impairmentNgn)}</td>
            <td className="cfo-num">{ngn(ppe.totals.netBookValueNgn)}</td>
            <td className="cfo-num">—</td>
            <td>{ppe.totals.count} assets</td>
          </tr>
        </tbody>
      </table>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§4a · Corporate Payables Schedule</h2>
      <table className="cfo-table w-full text-[9.5px] print:text-[8px]">
        <thead>
          <tr>
            <th className="text-left">Ref</th>
            <th className="text-left">Creditor</th>
            <th className="text-right">Principal</th>
            <th className="text-right">Markup</th>
            <th className="text-right">Total Obligation</th>
            <th className="text-right">Settled</th>
            <th className="text-right">Outstanding</th>
            <th className="text-left">Due</th>
            <th className="text-right">Past Due (d)</th>
          </tr>
        </thead>
        <tbody>
          {sched.corporatePayables.map((p) => (
            <tr key={p.payableRef}>
              <td className="font-mono">{p.payableRef}</td>
              <td>
                {p.creditorName}
                {p.overdue ? ' (OVERDUE)' : ''}
              </td>
              <td className="cfo-num">{ngn(p.principalNgn)}</td>
              <td className="cfo-num">{ngn(p.markupNgn)}</td>
              <td className="cfo-num">{ngn(p.totalObligationNgn)}</td>
              <td className="cfo-num">{ngn(p.settledNgn)}</td>
              <td className="cfo-num font-bold">{ngn(p.outstandingNgn)}</td>
              <td className="tabular">{p.dueDate ?? '—'}</td>
              <td className="cfo-num">{p.daysPastDue > 0 ? p.daysPastDue : '—'}</td>
            </tr>
          ))}
          <tr className="bg-cfo-surface-2 font-bold">
            <td colSpan={6}>Total outstanding</td>
            <td className="cfo-num">{ngn(sched.corporatePayablesTotalNgn)}</td>
            <td colSpan={2}>Overdue {ngn(sched.corporatePayablesOverdueNgn)}</td>
          </tr>
        </tbody>
      </table>

      <h2 className="mb-1 mt-4 text-[13px] font-bold text-cfo-navy">§4b · Trade Creditors &amp; Supplier Ledger</h2>
      <table className="cfo-table w-full text-[9.5px] print:text-[8px]">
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
              <td className="font-semibold">{s.name}</td>
              <td className="cfo-num">{ngn(s.totalDeliveredNgn)}</td>
              <td className="cfo-num">{ngn(s.prepaidAdvanceNgn)}</td>
              <td className="cfo-num font-bold">{ngn(s.tradeCreditorNgn)}</td>
            </tr>
          ))}
          <tr className="bg-cfo-surface-2 font-bold">
            <td>Total</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">{ngn(sched.supplierAdvancesTotalNgn)}</td>
            <td className="cfo-num">{ngn(sched.tradeCreditorsTotalNgn)}</td>
          </tr>
        </tbody>
      </table>

      <h2 className="mb-1 mt-4 text-[13px] font-bold text-cfo-navy">§4c · Closing Balance Sheet Summary</h2>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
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
              <td>{line.label}</td>
              <td className="cfo-num">{ngn(line.amountNgn)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {data.exceptions.length > 0 && (
        <>
          <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-red">Control Exceptions Carried in This Pack</h2>
          <ul className="text-[9px]">
            {data.exceptions.map((e, i) => (
              <li key={`${e.code}-${i}`} className="border-b border-cfo-line py-0.5">
                <b className="font-mono">{e.code}</b> — {e.message}
              </li>
            ))}
          </ul>
        </>
      )}

      <section className="cfo-signature-row print-avoid-break">
        <div>
          <p className="font-semibold">Director 1 — Name, Signature &amp; Date</p>
        </div>
        <div>
          <p className="font-semibold">Director 2 — Name, Signature &amp; Date</p>
        </div>
        <div>
          <p className="font-semibold">Chief Financial Officer — Name, Signature &amp; Date</p>
        </div>
      </section>

      <p className="mt-6 border-t border-cfo-line pt-2 text-[9px] text-cfo-muted">
        Generated {new Date().toISOString().slice(0, 16).replace('T', ' ')} from the live ledger · Strict IAS 2
        asset-backed basis — no EBITDA, no multiples, no sensitivity tables.
      </p>
    </PluckLetterheadWebSheet>
  );
}
