import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import PageHeader, { SecondaryAction } from '@/components/ui/PageHeader';
import ReportExportMenu from '@/components/accounting/ReportExportMenu';
import { AccountingFilterBar } from '@/components/accounting/AccountingShell';
import { requireAccountingOrRedirect } from '@/lib/session';
import { getAccountDrilldownLines } from '@/services/accounting/financial-statements-engine';
import { dateParam, monthStartIso, todayIso, addMonthsIso } from '@/lib/dates';

export const metadata: Metadata = { title: 'Account Register' };

/**
 * `/accounting/chart-of-accounts/[id]/register` — one account's General Ledger
 * register for the chosen window. Opening balance, every debit/credit line with
 * a running balance, and the closing balance. Rows link back to their source
 * document (bill / invoice / bank feed line / journal).
 */
export default async function AccountRegisterPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ startDate?: string; endDate?: string; division?: string }>;
}) {
  await requireAccountingOrRedirect();
  const { id } = await params;
  const sp = await searchParams;
  const today = todayIso();
  const startDate = dateParam(sp.startDate, monthStartIso(today));
  const endDate = dateParam(sp.endDate, today);
  const division = (sp.division && ['ALL_CONSOLIDATED', 'AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'].includes(sp.division) ? sp.division : 'ALL_CONSOLIDATED') as 'ALL_CONSOLIDATED' | 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ';

  const result = await getAccountDrilldownLines({ accountId: id, startDate, endDate, division });
  if (!result.account) notFound();
  const account = result.account;

  const csvHref = `/api/accounting/export?report=gl-register&accountId=${id}&startDate=${startDate}&endDate=${endDate}&division=${division}`;
  const pdfHref = `/api/pdf/accounting/general-ledger-register?accountId=${id}&startDate=${startDate}&endDate=${endDate}&division=${division}`;

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={['Accounting', 'Chart of Accounts', `${account.code} ${account.name}`]}
        title={`${account.code} · ${account.name}`}
        description={`General ledger register — every posted movement for ${account.name}, with opening balance at ${startDate} and closing balance at ${endDate}.`}
        actions={<ReportExportMenu csvHref={csvHref} pdfHref={pdfHref} />}
        secondaryAction={<SecondaryAction href="/accounting/chart-of-accounts">Chart of accounts</SecondaryAction>}
      />

      <AccountingFilterBar action={`/accounting/chart-of-accounts/${id}/register`} startDate={startDate} endDate={endDate} division={division} />

      <section className="grid gap-3 sm:grid-cols-3">
        <Stat label="Opening balance" value={`₦${result.openingBalance.toFixed(2)}`} />
        <Stat label="Period movement" value={`Dr ₦${result.lines.reduce((s, l) => s.plus(l.debit), result.openingBalance.minus(result.openingBalance)).toFixed(2)} / Cr ₦${result.lines.reduce((s, l) => s.plus(l.credit), result.openingBalance.minus(result.openingBalance)).toFixed(2)}`} />
        <Stat label="Closing balance" value={`₦${result.closingBalance.toFixed(2)}`} strong />
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">Register lines</h2>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Date', 'Journal', 'Source', 'Memo', 'Division', 'Debit', 'Credit', 'Running'].map((h) => (
                  <th key={h} className={`px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Debit', 'Credit', 'Running'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {result.lines.map((l, idx) => (
                <tr key={`${l.journalEntryId}-${idx}`} className="hover:bg-[#F9FBF8]">
                  <td className="px-4 py-2 text-[12px] tabular-nums text-slate-600">{l.entryDate.toISOString().slice(0, 10)}</td>
                  <td className="px-4 py-2 font-mono text-[11.5px] text-[#2C4418]">
                    <Link href={`/accounting/journals?entry=${l.journalEntryId}`} className="hover:underline">{l.entryRef}</Link>
                  </td>
                  <td className="px-4 py-2 text-[11.5px] text-slate-500">
                    {l.documentHref ? <Link href={l.documentHref} className="font-semibold text-[#0C8838] hover:underline">{l.sourceType.replaceAll('_', ' ')}</Link> : l.sourceType.replaceAll('_', ' ')}
                  </td>
                  <td className="max-w-[300px] truncate px-4 py-2 text-[12px] text-slate-700">{l.lineMemo ?? l.memo}</td>
                  <td className="px-4 py-2 text-[11px] text-slate-500">{l.division.replaceAll('_', ' ')}</td>
                  <td className="num px-4 py-2 text-right text-[12.5px] tabular-nums text-slate-800">{l.debit.isZero() ? '—' : `₦${l.debit.toFixed(2)}`}</td>
                  <td className="num px-4 py-2 text-right text-[12.5px] tabular-nums text-slate-800">{l.credit.isZero() ? '—' : `₦${l.credit.toFixed(2)}`}</td>
                  <td className="num px-4 py-2 text-right text-[12.5px] font-semibold tabular-nums text-slate-900">₦${l.runningBalance.toFixed(2)}</td>
                </tr>
              ))}
              {result.lines.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-10 text-center text-[12.5px] text-slate-400">No movements posted to this account in the selected window.</td></tr>
              )}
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
