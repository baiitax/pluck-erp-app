import type { Metadata } from 'next';
import Link from 'next/link';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import { requireAccountingOrRedirect, sessionCan } from '@/lib/session';
import { listFiscalPeriods } from '@/services/fiscal-period';
import { runBooksReview, type ReviewSeverity } from '@/services/accounting/books-review-engine';

export const metadata: Metadata = { title: 'Period Close' };

const SEV_STYLE: Record<ReviewSeverity, string> = {
  OK: 'border-cfo-green/30 bg-cfo-green-soft',
  WARN: 'border-amber-300 bg-amber-50',
  FAIL: 'border-cfo-red/40 bg-cfo-red-soft',
};

/**
 * `/accounting/period-close` — the month-end close cockpit.
 *
 * Shows the current and prior fiscal periods with their lifecycle status, and
 * runs the 8-point books review for the period the accountant selects. The
 * review is advisory to the close register (`/finance/periods`) — the CFO or
 * Director performs the actual OPEN → SOFT_CLOSED → HARD_LOCKED transition
 * there. The ACCOUNTANT can run the diagnostic but may not lock the period.
 */
export default async function PeriodClosePage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const session = await requireAccountingOrRedirect();
  const canLock = sessionCan(session, 'accounting.approve');
  const sp = await searchParams;
  const periods = await listFiscalPeriods(18);
  const todayIso = new Date().toISOString().slice(0, 10);
  const current = periods.find((p) => p.startDate <= todayIso && todayIso <= p.endDate) ?? periods[0] ?? null;
  const selected = sp.period ? periods.find((p) => p.periodCode === sp.period) ?? current : current;

  const review = selected
    ? await runBooksReview({ periodCode: selected.periodCode, startDate: selected.startDate, endDate: selected.endDate })
    : null;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Month-end"
        title="Period Close"
        description="The 8-point books review that must pass before a month is closed. Soft-close and hard-lock are performed by the CFO or Director on the close register."
        secondaryAction={canLock ? <Link href="/finance/periods" className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 hover:bg-slate-50">Open close register →</Link> : undefined}
      />

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="border-b border-slate-200 px-4 py-2.5"><h2 className="text-[13px] font-bold text-[#111C09]">Fiscal periods</h2></header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Period', 'Name', 'Start', 'End', 'Status', ''].map((h) => (
                  <th key={h} className="px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {periods.map((p) => (
                <tr key={p.id} className={`hover:bg-[#F9FBF8] ${selected?.id === p.id ? 'bg-[#EFF3ED]' : ''}`}>
                  <td className="px-4 py-2 font-mono text-[12px] font-semibold text-[#2C4418]">{p.periodCode}</td>
                  <td className="px-4 py-2 text-[12px] text-slate-700">{p.name}</td>
                  <td className="px-4 py-2 text-[11.5px] tabular-nums text-slate-500">{p.startDate}</td>
                  <td className="px-4 py-2 text-[11.5px] tabular-nums text-slate-500">{p.endDate}</td>
                  <td className="px-4 py-2"><Pill status={p.status} /></td>
                  <td className="px-4 py-2 text-right">
                    <Link href={`/accounting/period-close?period=${p.periodCode}`} className="text-[11.5px] font-semibold text-[#0C8838] hover:underline">Review →</Link>
                  </td>
                </tr>
              ))}
              {periods.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-[12.5px] text-slate-400">No fiscal periods provisioned yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      {review && selected && (
        <section className="space-y-3">
          <div className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${SEV_STYLE[review.overallSeverity]}`}>
            <div>
              <h2 className="text-[13.5px] font-bold text-[#111C09]">Books review — {review.periodCode} ({review.startDate} → {review.endDate})</h2>
              <p className="text-[12px] text-slate-600">{review.readyToClose ? 'No blocking issues — this period is ready to close.' : 'Blocking issues must be resolved before the period can close.'}</p>
            </div>
            <span className="rounded-md bg-white/70 px-2.5 py-1 text-[11px] font-bold text-[#111C09]">{review.points.filter((p) => p.severity === 'OK').length}/{review.points.length} checks passed</span>
          </div>

          <div className="space-y-2">
            {review.points.map((p) => (
              <article key={p.key} className={`rounded-xl border bg-white ${p.severity === 'FAIL' ? 'border-cfo-red/40' : p.severity === 'WARN' ? 'border-amber-300' : 'border-slate-200'}`}>
                <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
                  <div className="flex items-center gap-2.5">
                    <span className={`grid h-6 w-6 place-items-center rounded-full text-[10px] font-bold ${p.severity === 'OK' ? 'bg-cfo-green text-white' : p.severity === 'WARN' ? 'bg-amber-500 text-white' : 'bg-cfo-red text-white'}`}>{p.severity === 'OK' ? '✓' : p.severity === 'WARN' ? '!' : '✕'}</span>
                    <h3 className="text-[12.5px] font-bold text-[#111C09]">{p.title}</h3>
                    {p.count > 0 && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">{p.count}</span>}
                  </div>
                  <span className="text-[11.5px] text-slate-500">{p.message}</span>
                </header>
                {p.items && p.items.length > 0 && (
                  <ul className="divide-y divide-slate-100 border-t border-slate-100">
                    {p.items.slice(0, 12).map((it, i) => (
                      <li key={i} className="flex items-center justify-between px-4 py-1.5 text-[12px]">
                        {it.href ? <Link href={it.href} className="text-[#0C8838] hover:underline">{it.label}</Link> : <span className="text-slate-700">{it.label}</span>}
                        {it.amount && <span className="num tabular-nums text-slate-600">{it.amount}</span>}
                      </li>
                    ))}
                    {p.items.length > 12 && <li className="px-4 py-1.5 text-[11.5px] text-slate-400">+ {p.items.length - 12} more…</li>}
                  </ul>
                )}
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
