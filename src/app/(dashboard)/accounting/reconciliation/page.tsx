import type { Metadata } from 'next';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import { CompleteReconciliationButton, NewReconciliationDrawer } from '@/components/accounting/AccountingDrawers';
import { requireAccountingOrRedirect } from '@/lib/session';
import { db } from '@/lib/db';
import { money, toDecimal } from '@/lib/money';

export const metadata: Metadata = { title: 'Bank Reconciliation' };

/**
 * `/accounting/reconciliation` — bank reconciliation register.
 *
 * A reconciliation starts as a DRAFT (a snapshot of cleared balance vs the
 * statement ending balance). It may only be COMPLETED — locking every cleared
 * transaction as RECONCILED — when the Difference is exactly ₦0.00. The
 * certificate PDF is issued from the completed reconciliation.
 */
export default async function ReconciliationPage({
  searchParams,
}: {
  searchParams: Promise<{ bankAccountId?: string; statementEndingBalance?: string; statementStartDate?: string; statementEndDate?: string; from?: string }>;
}) {
  await requireAccountingOrRedirect();
  const sp = await searchParams;
  // A statement trace carries its account, period and closing balance here so
  // the drawer opens already filled with numbers the statement proved.
  const prefill = {
    bankAccountId: (sp.bankAccountId ?? '').slice(0, 60),
    statementEndingBalance: (sp.statementEndingBalance ?? '').slice(0, 30),
    statementStartDate: (sp.statementStartDate ?? '').slice(0, 10),
    statementEndDate: (sp.statementEndDate ?? '').slice(0, 10),
  };

  const [banks, txs, reconciliations] = await Promise.all([
    db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, accountName: true, accountNumber: true } }),
    db.bankTransaction.findMany({
      where: { reconcileStatus: { in: ['UNRECONCILED', 'CLEARED'] } },
      orderBy: [{ txDate: 'desc' }],
      take: 300,
      select: { id: true, bankAccountId: true, txDate: true, direction: true, amount: true, description: true, reconcileStatus: true },
    }),
    db.bankReconciliation.findMany({
      orderBy: [{ statementEndDate: 'desc' }],
      take: 60,
      include: { bankAccount: { select: { bankName: true, accountNumber: true } } },
    }),
  ]);

  const bankOptions = banks.map((b) => ({ id: b.id, label: `${b.bankName} · ${b.accountName} · ${b.accountNumber}` }));
  const txOptions = txs.map((t) => ({
    id: t.id, bankAccountId: t.bankAccountId,
    label: `${t.description.slice(0, 70)}`,
    amount: money(t.amount).toFixed(2), direction: t.direction, date: t.txDate.toISOString().slice(0, 10),
  }));

  const drafts = reconciliations.filter((r) => r.status === 'DRAFT');
  const completed = reconciliations.filter((r) => r.status !== 'DRAFT');

  return (
    <div className="space-y-5" data-prefill-from={sp.from ?? undefined}>
      <PageHeader
        eyebrow="Accounting & GL · Banking"
        title="Bank Reconciliation"
        description="Reconcile every bank account to its statement. A reconciliation locks only when the difference is exactly ₦0.00; each completed reconciliation issues a letterhead certificate."
        primaryAction={<NewReconciliationDrawer banks={bankOptions} transactions={txOptions} prefill={prefill} />}
      />

      <section className="space-y-3">
        <h2 className="text-[13px] font-bold text-[#111C09]">Draft reconciliations ({drafts.length})</h2>
        {drafts.map((r) => {
          const diff = toDecimal(r.difference);
          const zero = diff.isZero();
          return (
            <article key={r.id} className={`rounded-xl border bg-white ${zero ? 'border-[#0C8838]' : 'border-amber-300'}`}>
              <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-mono text-[12px] font-bold text-[#2C4418]">{r.reconciliationRef}</span>
                  <span className="text-[12px] text-slate-600">{r.bankAccount.bankName} · {r.bankAccount.accountNumber}</span>
                  <span className="text-[11.5px] tabular-nums text-slate-500">{r.statementStartDate.toISOString().slice(0, 10)} → {r.statementEndDate.toISOString().slice(0, 10)}</span>
                  <Pill status="DRAFT" />
                </div>
                {zero ? <CompleteReconciliationButton reconciliationId={r.id} /> : <span className="text-[11.5px] font-semibold text-amber-800">Clear the difference to lock</span>}
              </header>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1 px-4 py-3 sm:grid-cols-4">
                <div><dt className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Statement ending balance</dt><dd className="num text-[13px] font-semibold tabular-nums text-slate-800">₦{toDecimal(r.statementEndingBalance).toFixed(2)}</dd></div>
                <div><dt className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Opening cleared</dt><dd className="num text-[13px] tabular-nums text-slate-800">₦{toDecimal(r.openingClearedBalance).toFixed(2)}</dd></div>
                <div><dt className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Cleared balance</dt><dd className="num text-[13px] font-semibold tabular-nums text-slate-800">₦{toDecimal(r.clearedBalance).toFixed(2)}</dd></div>
                <div><dt className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Difference</dt><dd className={`num text-[13px] font-bold tabular-nums ${zero ? 'text-cfo-green' : 'text-cfo-red'}`}>₦{diff.toFixed(2)}</dd></div>
              </dl>
            </article>
          );
        })}
        {drafts.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-[13px] text-slate-500">No draft reconciliations. Start one above.</div>
        )}
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">Completed reconciliations ({completed.length})</h2>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Reference', 'Bank', 'Period', 'Statement ending', 'Cleared', 'Difference', 'Status', 'Certificate'].map((h) => (
                  <th key={h} className={`px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Statement ending', 'Cleared', 'Difference'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {completed.map((r) => (
                <tr key={r.id} className="hover:bg-[#F9FBF8]">
                  <td className="px-4 py-2 font-mono text-[11.5px] font-semibold text-[#2C4418]">{r.reconciliationRef}</td>
                  <td className="px-4 py-2 text-[12px] text-slate-700">{r.bankAccount.bankName} · {r.bankAccount.accountNumber}</td>
                  <td className="px-4 py-2 text-[11.5px] tabular-nums text-slate-500">{r.statementStartDate.toISOString().slice(0, 10)} → {r.statementEndDate.toISOString().slice(0, 10)}</td>
                  <td className="num px-4 py-2 text-right text-[12px] tabular-nums text-slate-800">₦{toDecimal(r.statementEndingBalance).toFixed(2)}</td>
                  <td className="num px-4 py-2 text-right text-[12px] tabular-nums text-slate-800">₦{toDecimal(r.clearedBalance).toFixed(2)}</td>
                  <td className="num px-4 py-2 text-right text-[12px] font-semibold tabular-nums text-cfo-green">₦{toDecimal(r.difference).toFixed(2)}</td>
                  <td className="px-4 py-2"><Pill status={r.status} /></td>
                  <td className="px-4 py-2">
                    <a href={`/api/pdf/accounting/bank-reconciliation-certificate?id=${r.id}`} target="_blank" rel="noopener noreferrer" className="text-[11.5px] font-semibold text-[#0C8838] hover:underline">Download PDF →</a>
                  </td>
                </tr>
              ))}
              {completed.length === 0 && (
                <tr><td colSpan={8} className="px-4 py-8 text-center text-[12.5px] text-slate-400">No completed reconciliations yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">Open bank transactions ({txs.length})</h2>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Date', 'Description', 'Direction', 'Amount', 'State'].map((h) => (
                  <th key={h} className={`px-4 py-2 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${h === 'Amount' ? 'text-right' : 'text-left'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {txs.slice(0, 60).map((t) => (
                <tr key={t.id} className="hover:bg-[#F9FBF8]">
                  <td className="px-4 py-2 text-[12px] tabular-nums text-slate-600">{t.txDate.toISOString().slice(0, 10)}</td>
                  <td className="max-w-[320px] truncate px-4 py-2 text-[12px] text-slate-700">{t.description}</td>
                  <td className="px-4 py-2 text-[11.5px] text-slate-500">{t.direction}</td>
                  <td className="num px-4 py-2 text-right text-[12px] tabular-nums text-slate-800">₦{money(t.amount).toFixed(2)}</td>
                  <td className="px-4 py-2"><Pill status={t.reconcileStatus} /></td>
                </tr>
              ))}
              {txs.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-8 text-center text-[12.5px] text-slate-400">No open bank transactions.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
