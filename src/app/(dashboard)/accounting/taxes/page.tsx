import type { Metadata } from 'next';

import PageHeader from '@/components/ui/PageHeader';
import ReportExportMenu from '@/components/accounting/ReportExportMenu';
import { AccountingFilterBar } from '@/components/accounting/AccountingShell';
import { requireAccountingOrRedirect } from '@/lib/session';
import { getVatReturnSummary, getWhtSchedule, statutoryDueDate } from '@/services/accounting/tax-engine';
import { DIVISIONS } from '@/services/accounting/types';
import { dateParam, monthEndIso, monthStartIso, todayIso } from '@/lib/dates';

export const metadata: Metadata = { title: 'Taxes' };

/**
 * `/accounting/taxes` — Nigerian VAT return summary and WHT schedule.
 *
 * Both reports read from the posted ledger so they agree with the trial
 * balance: output VAT (2310) less input VAT (1350) is the net position; WHT
 * withheld on vendor bills (2320) is what the company must remit to FIRS, and
 * WHT suffered on its own invoices (1360) is what it can offset. Statutory due
 * date: the 21st of the following month.
 */
export default async function TaxesPage({
  searchParams,
}: {
  searchParams: Promise<{ startDate?: string; endDate?: string; division?: string }>;
}) {
  await requireAccountingOrRedirect();
  const sp = await searchParams;
  const today = todayIso();
  const startDate = dateParam(sp.startDate, monthStartIso(today));
  const endDate = dateParam(sp.endDate, monthEndIso(today));
  const division = (['ALL_CONSOLIDATED', ...DIVISIONS].includes(sp.division ?? '') ? sp.division : 'ALL_CONSOLIDATED') as 'ALL_CONSOLIDATED' | typeof DIVISIONS[number];
  const filters = { startDate, endDate, division };

  const [vat, wht] = await Promise.all([getVatReturnSummary(filters), getWhtSchedule(filters)]);
  const csvHref = `/api/accounting/export?report=tax-vat-wht&startDate=${startDate}&endDate=${endDate}&division=${division}`;
  const pdfHref = `/api/pdf/accounting/tax-vat-wht-schedule?startDate=${startDate}&endDate=${endDate}&division=${division}`;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Tax"
        title="Taxes — VAT & WHT"
        description="The Nigerian VAT return summary and the withholding-tax schedule, straight from the ledger. Net VAT is output less input; WHT payable is what the company remits, WHT receivable is what it can offset."
        actions={<ReportExportMenu csvHref={csvHref} pdfHref={pdfHref} />}
      />

      <AccountingFilterBar action="/accounting/taxes" startDate={startDate} endDate={endDate} division={division} />

      <section className="grid gap-3 sm:grid-cols-4">
        <Stat label="Output VAT (sales)" value={`₦${vat.outputVatTotal.toFixed(2)}`} />
        <Stat label="Input VAT (purchases)" value={`₦${vat.inputVatTotal.toFixed(2)}`} />
        <Stat label={vat.payable ? 'Net VAT payable to FIRS' : 'Net VAT refundable / carry-forward'} value={`₦${vat.netVatPosition.abs().toFixed(2)}`} strong />
        <Stat label={`Due date (for ${endDate})`} value={statutoryDueDate(endDate)} />
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <article className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <header className="border-b border-slate-200 px-4 py-2.5"><h2 className="text-[13px] font-bold text-[#111C09]">Output VAT by tax code</h2></header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                  {['Code', 'Tax', 'Rate', 'Taxable base', 'VAT', '# docs'].map((h) => (
                    <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Taxable base', 'VAT', '# docs'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {vat.outputVat.map((l) => (
                  <tr key={l.taxCodeId}>
                    <td className="px-3 py-1.5 font-mono text-[11.5px] text-[#2C4418]">{l.taxCode}</td>
                    <td className="px-3 py-1.5 text-[12px] text-slate-700">{l.taxName}</td>
                    <td className="px-3 py-1.5 text-[11.5px] tabular-nums text-slate-500">{l.ratePct.toFixed(1)}%</td>
                    <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">₦{l.taxableBase.toFixed(2)}</td>
                    <td className="num px-3 py-1.5 text-right text-[12px] font-semibold tabular-nums text-slate-900">₦${l.taxAmount.toFixed(2)}</td>
                    <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-500">{l.documentCount}</td>
                  </tr>
                ))}
                {vat.outputVat.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-[12.5px] text-slate-400">No output VAT in this window.</td></tr>}
              </tbody>
            </table>
          </div>
        </article>

        <article className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <header className="border-b border-slate-200 px-4 py-2.5"><h2 className="text-[13px] font-bold text-[#111C09]">Input VAT by tax code</h2></header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                  {['Code', 'Tax', 'Rate', 'Taxable base', 'VAT', '# docs'].map((h) => (
                    <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Taxable base', 'VAT', '# docs'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {vat.inputVat.map((l) => (
                  <tr key={l.taxCodeId}>
                    <td className="px-3 py-1.5 font-mono text-[11.5px] text-[#2C4418]">{l.taxCode}</td>
                    <td className="px-3 py-1.5 text-[12px] text-slate-700">{l.taxName}</td>
                    <td className="px-3 py-1.5 text-[11.5px] tabular-nums text-slate-500">{l.ratePct.toFixed(1)}%</td>
                    <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">₦{l.taxableBase.toFixed(2)}</td>
                    <td className="num px-3 py-1.5 text-right text-[12px] font-semibold tabular-nums text-slate-900">₦{l.taxAmount.toFixed(2)}</td>
                    <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-500">{l.documentCount}</td>
                  </tr>
                ))}
                {vat.inputVat.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-[12.5px] text-slate-400">No input VAT in this window.</td></tr>}
              </tbody>
            </table>
          </div>
        </article>
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">WHT withheld from vendors (payable to FIRS)</h2>
          <span className="num text-[12.5px] font-bold tabular-nums text-[#2C4418]">₦{wht.payableTotal.toFixed(2)}</span>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Vendor', 'Document', 'Date', 'Tax code', 'Rate', 'Base', 'WHT'].map((h) => (
                  <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Rate', 'Base', 'WHT'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {wht.payableRows.map((r, i) => (
                <tr key={`${r.documentRef}-${i}`} className="hover:bg-[#F9FBF8]">
                  <td className="px-3 py-1.5 text-[12px] text-slate-800">{r.partyName}</td>
                  <td className="px-3 py-1.5 font-mono text-[11.5px] text-[#2C4418]">{r.documentRef}</td>
                  <td className="px-3 py-1.5 text-[11.5px] tabular-nums text-slate-500">{r.documentDate.toISOString().slice(0, 10)}</td>
                  <td className="px-3 py-1.5 text-[11.5px] text-slate-600">{r.taxCode}</td>
                  <td className="px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-500">{r.ratePct.toFixed(1)}%</td>
                  <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">₦{r.taxableBase.toFixed(2)}</td>
                  <td className="num px-3 py-1.5 text-right text-[12px] font-semibold tabular-nums text-slate-900">₦{r.whtAmount.toFixed(2)}</td>
                </tr>
              ))}
              {wht.payableRows.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-[12.5px] text-slate-400">No WHT withheld in this window.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">WHT suffered by the company (credit receivable)</h2>
          <span className="num text-[12.5px] font-bold tabular-nums text-[#2C4418]">₦{wht.receivableTotal.toFixed(2)}</span>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Customer', 'Invoice', 'Date', 'Tax code', 'Rate', 'Base', 'WHT'].map((h) => (
                  <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Rate', 'Base', 'WHT'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {wht.receivableRows.map((r, i) => (
                <tr key={`${r.documentRef}-${i}`} className="hover:bg-[#F9FBF8]">
                  <td className="px-3 py-1.5 text-[12px] text-slate-800">{r.partyName}</td>
                  <td className="px-3 py-1.5 font-mono text-[11.5px] text-[#2C4418]">{r.documentRef}</td>
                  <td className="px-3 py-1.5 text-[11.5px] tabular-nums text-slate-500">{r.documentDate.toISOString().slice(0, 10)}</td>
                  <td className="px-3 py-1.5 text-[11.5px] text-slate-600">{r.taxCode}</td>
                  <td className="px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-500">{r.ratePct.toFixed(1)}%</td>
                  <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">₦{r.taxableBase.toFixed(2)}</td>
                  <td className="num px-3 py-1.5 text-right text-[12px] font-semibold tabular-nums text-slate-900">₦${r.whtAmount.toFixed(2)}</td>
                </tr>
              ))}
              {wht.receivableRows.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-[12.5px] text-slate-400">No WHT suffered in this window.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`rounded-xl border p-3 ${strong ? 'border-[#2C4418]/30 bg-[#EFF3ED]' : 'border-slate-200 bg-white'}`}>
      <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">{label}</p>
      <p className={`num mt-1 text-[15px] font-bold tabular-nums ${strong ? 'text-[#2C4418]' : 'text-[#111C09]'}`}>{value}</p>
    </div>
  );
}
