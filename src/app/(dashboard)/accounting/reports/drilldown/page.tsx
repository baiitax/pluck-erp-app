import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import PageHeader, { SecondaryAction } from '@/components/ui/PageHeader';
import { requireAccountingOrRedirect } from '@/lib/session';
import { getAccountDrilldownLines, type DivisionFilter } from '@/services/accounting/financial-statements-engine';
import { DIVISIONS } from '@/services/accounting/types';
import { dateParam, monthEndIso, monthStartIso, todayIso } from '@/lib/dates';

export const metadata: Metadata = { title: 'Account Drill-down' };

/**
 * `/accounting/reports/drilldown` — the register lines behind a clicked figure.
 *
 * Every Trial Balance / Balance Sheet / P&L account figure links here with the
 * account id and the same date window + division filter, and the sum of the
 * lines here equals the cell that was clicked.
 */
export default async function DrilldownPage({
  searchParams,
}: {
  searchParams: Promise<{ accountId?: string; startDate?: string; endDate?: string; division?: string }>;
}) {
  await requireAccountingOrRedirect();
  const sp = await searchParams;
  const today = todayIso();
  if (!sp.accountId) notFound();
  const startDate = dateParam(sp.startDate, monthStartIso(today));
  const endDate = dateParam(sp.endDate, monthEndIso(today));
  const division = (['ALL_CONSOLIDATED', ...DIVISIONS].includes(sp.division ?? '') ? sp.division : 'ALL_CONSOLIDATED') as DivisionFilter;

  const result = await getAccountDrilldownLines({ accountId: sp.accountId, startDate, endDate, division });
  if (!result.account) notFound();
  const account = result.account;
  const totalDebit = result.lines.reduce((s, l) => s.plus(l.debit), result.lines[0]?.debit.minus(result.lines[0]?.debit) ?? result.openingBalance.minus(result.openingBalance));
  const totalCredit = result.lines.reduce((s, l) => s.plus(l.credit), result.openingBalance.minus(result.openingBalance));

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={['Accounting', 'Reports', 'Drill-down']}
        title={`${account.code} · ${account.name}`}
        description={`The journal lines that make up the ${account.name} figure for ${startDate} → ${endDate} (${division.replaceAll('_', ' ')}).`}
        secondaryAction={<SecondaryAction href={`/accounting/reports?startDate=${startDate}&endDate=${endDate}&division=${division}`}>Back to reports</SecondaryAction>}
      />

      <section className="grid gap-3 sm:grid-cols-4">
        <Stat label="Opening balance" value={`₦${result.openingBalance.toFixed(2)}`} />
        <Stat label="Period debits" value={`₦${totalDebit.toFixed(2)}`} />
        <Stat label="Period credits" value={`₦${totalCredit.toFixed(2)}`} />
        <Stat label="Closing balance" value={`₦${result.closingBalance.toFixed(2)}`} strong />
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="border-b border-slate-200 px-4 py-2.5"><h2 className="text-[13px] font-bold text-[#111C09]">Supporting journal lines ({result.lines.length})</h2></header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Date', 'Journal', 'Source', 'Memo', 'Division', 'Debit', 'Credit', 'Running'].map((h) => (
                  <th key={h} className={`px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Debit', 'Credit', 'Running'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {result.lines.map((l, idx) => (
                <tr key={`${l.journalEntryId}-${idx}`} className="hover:bg-[#F9FBF8]">
                  <td className="px-3 py-1.5 text-[12px] tabular-nums text-slate-600">{l.entryDate.toISOString().slice(0, 10)}</td>
                  <td className="px-3 py-1.5 font-mono text-[11.5px] text-[#2C4418]"><Link href={`/accounting/journals?entry=${l.journalEntryId}`} className="hover:underline">{l.entryRef}</Link></td>
                  <td className="px-3 py-1.5 text-[11.5px] text-slate-500">{l.documentHref ? <Link href={l.documentHref} className="font-semibold text-[#0C8838] hover:underline">{l.sourceType.replaceAll('_', ' ')}</Link> : l.sourceType.replaceAll('_', ' ')}</td>
                  <td className="max-w-[320px] truncate px-3 py-1.5 text-[12px] text-slate-700">{l.lineMemo ?? l.memo}</td>
                  <td className="px-3 py-1.5 text-[11px] text-slate-500">{l.division.replaceAll('_', ' ')}</td>
                  <td className="num px-3 py-1.5 text-right text-[12px] tabular-nums text-slate-800">{l.debit.isZero() ? '—' : `₦${l.debit.toFixed(2)}`}</td>
                  <td className="num px-3 py-1.5 text-right text-[12px] tabular-nums text-slate-800">{l.credit.isZero() ? '—' : `₦${l.credit.toFixed(2)}`}</td>
                  <td className="num px-3 py-1.5 text-right text-[12px] font-semibold tabular-nums text-slate-900">₦${l.runningBalance.toFixed(2)}</td>
                </tr>
              ))}
              {result.lines.length === 0 && <tr><td colSpan={8} className="px-4 py-10 text-center text-[12.5px] text-slate-400">No journal lines in this window.</td></tr>}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-[#2C4418] bg-[#F5F7F4]">
                <td colSpan={5} className="px-3 py-2 text-[12px] font-bold text-[#2C4418]">Totals</td>
                <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{totalDebit.toFixed(2)}</td>
                <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{totalCredit.toFixed(2)}</td>
                <td className="num px-3 py-2 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{result.closingBalance.toFixed(2)}</td>
              </tr>
            </tfoot>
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
