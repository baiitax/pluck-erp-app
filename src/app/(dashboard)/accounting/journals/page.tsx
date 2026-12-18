import type { Metadata } from 'next';
import Link from 'next/link';

import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import {
  ApproveJournalForm,
  NewJournalDrawer,
  NewRecurringTemplateDrawer,
  RejectJournalDrawer,
  ReverseJournalDrawer,
  RunAutoReversalsButton,
  RunRecurringButton,
  type GlAccountOption,
} from '@/components/accounting/AccountingDrawers';
import { requireAccountingOrRedirect, sessionCan } from '@/lib/session';
import { db } from '@/lib/db';
import { todayIso, monthStartIso } from '@/lib/dates';

export const metadata: Metadata = { title: 'Journals' };

const STATUS_TABS = [
  { value: '', label: 'All' },
  { value: 'PENDING_APPROVAL', label: 'Pending approval' },
  { value: 'APPROVED_POSTED', label: 'Posted' },
  { value: 'AUTO_POSTED', label: 'Auto-posted' },
  { value: 'REJECTED', label: 'Rejected' },
  { value: 'REVERSED', label: 'Reversed' },
  { value: 'DRAFT', label: 'Draft' },
];

/**
 * `/accounting/journals` — the general journal.
 *
 * Maker-checker: the ACCOUNTANT submits a journal into PENDING_APPROVAL; only
 * the CFO or Director sees Approve / Reject / Reverse. Auto-posted sub-ledger
 * journals are visible but not editable — they belong to their source document.
 */
export default async function JournalsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; entry?: string; page?: string }>;
}) {
  const session = await requireAccountingOrRedirect();
  const canApprove = sessionCan(session, 'accounting.approve');
  const sp = await searchParams;
  const status = sp.status && STATUS_TABS.some((t) => t.value === sp.status) ? sp.status : '';
  const page = Math.max(1, Number(sp.page ?? '1') || 1);
  const PAGE_SIZE = 25;

  const [accounts, journals, total] = await Promise.all([
    db.glAccount.findMany({ where: { isActive: true }, orderBy: { accountCode: 'asc' }, select: { id: true, accountCode: true, name: true, accountType: true, isControlAccount: true } }),
    db.journalEntry.findMany({
      where: status ? { approvalStatus: status as never } : {},
      orderBy: [{ entryDate: 'desc' }, { createdAt: 'desc' }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { lines: { include: { glAccount: { select: { accountCode: true, name: true } } } }, createdBy: { select: { fullName: true } }, approvedBy: { select: { fullName: true } } },
    }),
    db.journalEntry.count({ where: status ? { approvalStatus: status as never } : {} }),
  ]);

  const accountsList: GlAccountOption[] = accounts.map((a) => ({ id: a.id, accountCode: a.accountCode, name: a.name, accountType: a.accountType, isControlAccount: a.isControlAccount }));

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · General journal"
        title="Journals"
        description="Every adjustment, accrual, reclassification and reversal in the books. Manual journals follow maker-checker: capture as ACCOUNTANT, approve as CFO or Director."
        actions={
          <>
            {canApprove && <RunAutoReversalsButton />}
            {canApprove && <RunRecurringButton />}
            <NewRecurringTemplateDrawer accounts={accountsList} />
          </>
        }
        primaryAction={<NewJournalDrawer accounts={accountsList} canApprove={canApprove} />}
      />

      <nav className="flex flex-wrap gap-1.5" aria-label="Journal status filter">
        {STATUS_TABS.map((t) => {
          const active = status === t.value;
          const href = t.value ? `/accounting/journals?status=${t.value}` : '/accounting/journals';
          return (
            <Link key={t.label} href={href} className={`inline-flex h-8 items-center rounded-lg px-3 text-[12px] font-semibold transition-colors ${active ? 'bg-[#111C09] text-white' : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
              {t.label}
            </Link>
          );
        })}
      </nav>

      <section className="space-y-3">
        {journals.map((j) => {
          const debit = j.lines.reduce((s, l) => s + Number(l.debitNgn), 0);
          return (
            <article key={j.id} id={`entry-${j.id}`} className={`rounded-xl border bg-white ${sp.entry === j.id ? 'border-[#0C8838] ring-2 ring-[#0C8838]/20' : 'border-slate-200'}`}>
              <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-mono text-[12px] font-bold text-[#2C4418]">{j.entryRef}</span>
                  <span className="text-[11.5px] tabular-nums text-slate-500">{j.entryDate.toISOString().slice(0, 10)}</span>
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">{j.journalType.replaceAll('_', ' ')}</span>
                  <span className="rounded bg-[#EFF3ED] px-1.5 py-0.5 text-[10px] font-semibold text-[#2C4418]">{j.division.replaceAll('_', ' ')}</span>
                  <Pill status={j.approvalStatus === 'APPROVED_POSTED' ? 'APPROVED' : j.approvalStatus === 'AUTO_POSTED' ? 'POSTED' : j.approvalStatus} />
                  {j.isAutoReversing && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">AUTO-REVERSES {j.autoReverseDate ? j.autoReverseDate.toISOString().slice(0, 10) : ''}</span>}
                  {j.controlOverrideReason && <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-800">CONTROL OVERRIDE</span>}
                </div>
                <div className="flex items-center gap-2">
                  {canApprove && j.approvalStatus === 'PENDING_APPROVAL' && (
                    <>
                      <ApproveJournalForm journalEntryId={j.id} />
                      <RejectJournalDrawer journalEntryId={j.id} entryRef={j.entryRef} />
                    </>
                  )}
                  {canApprove && (j.approvalStatus === 'APPROVED_POSTED' || j.approvalStatus === 'AUTO_POSTED') && (
                    <ReverseJournalDrawer journalEntryId={j.id} entryRef={j.entryRef} />
                  )}
                </div>
              </header>
              <div className="px-4 py-2.5">
                <p className="text-[12.5px] text-slate-800">{j.memo}</p>
                {j.referenceNo && <p className="mt-0.5 text-[11px] text-slate-500">Ref: {j.referenceNo}</p>}
                {j.rejectionReason && <p className="mt-0.5 text-[11px] text-cfo-red">Reason: {j.rejectionReason}</p>}
              </div>
              <div className="overflow-x-auto print:overflow-visible">
                <table className="w-full">
                  <thead>
                    <tr className="border-t border-slate-200 bg-[#F5F7F4]">
                      {['Account', 'Division', 'Memo', 'Debit', 'Credit'].map((h) => (
                        <th key={h} className={`px-4 py-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500 ${['Debit', 'Credit'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-50">
                    {j.lines.map((l) => (
                      <tr key={l.id}>
                        <td className="px-4 py-1.5 text-[12px] text-slate-800"><span className="font-mono text-[11px] text-slate-500">{l.glAccount.accountCode}</span> · {l.glAccount.name}</td>
                        <td className="px-4 py-1.5 text-[11px] text-slate-500">{l.division.replaceAll('_', ' ')}</td>
                        <td className="max-w-[280px] truncate px-4 py-1.5 text-[11.5px] text-slate-500">{l.memo ?? '—'}</td>
                        <td className="num px-4 py-1.5 text-right text-[12px] tabular-nums text-slate-800">{Number(l.debitNgn) === 0 ? '—' : `₦${Number(l.debitNgn).toFixed(2)}`}</td>
                        <td className="num px-4 py-1.5 text-right text-[12px] tabular-nums text-slate-800">{Number(l.creditNgn) === 0 ? '—' : `₦${Number(l.creditNgn).toFixed(2)}`}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-slate-200 bg-[#F5F7F4]">
                      <td colSpan={3} className="px-4 py-1.5 text-[11.5px] font-bold text-[#2C4418]">Total {j.createdBy ? `· captured by ${j.createdBy.fullName}` : ''}{j.approvedBy ? ` · approved by ${j.approvedBy.fullName}` : ''}</td>
                      <td className="num px-4 py-1.5 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{debit.toFixed(2)}</td>
                      <td className="num px-4 py-1.5 text-right text-[12px] font-bold tabular-nums text-[#2C4418]">₦{debit.toFixed(2)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </article>
          );
        })}
        {journals.length === 0 && (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
            <p className="text-[13px] text-slate-500">No journals{status ? ` with status ${status.replaceAll('_', ' ')}` : ''} yet.</p>
          </div>
        )}
      </section>

      {total > PAGE_SIZE && (
        <nav className="flex items-center justify-between text-[12px] text-slate-500" aria-label="Pagination">
          <span>{total} journals · page {page} of {Math.ceil(total / PAGE_SIZE)}</span>
          <div className="flex gap-2">
            {page > 1 && <Link href={`/accounting/journals?${status ? `status=${status}&` : ''}page=${page - 1}`} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold hover:bg-slate-50">← Previous</Link>}
            {page * PAGE_SIZE < total && <Link href={`/accounting/journals?${status ? `status=${status}&` : ''}page=${page + 1}`} className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold hover:bg-slate-50">Next →</Link>}
          </div>
        </nav>
      )}
    </div>
  );
}
