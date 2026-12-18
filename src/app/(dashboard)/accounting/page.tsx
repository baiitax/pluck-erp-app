import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowRight, BsBank2, BsBook, BsCashStack, BsExclamationTriangle, BsJournalBookmark } from 'react-icons/bs';

import PageHeader, { PrimaryAction, SecondaryAction } from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import { requireAccountingOrRedirect, sessionCan } from '@/lib/session';
import { db } from '@/lib/db';
import { toDecimal } from '@/lib/money';
import { getBalanceSheet, getTrialBalance, POSTED_STATUSES } from '@/services/accounting/financial-statements-engine';
import { monthStartIso, todayIso } from '@/lib/dates';

export const metadata: Metadata = { title: 'Accounting' };

/**
 * `/accounting` — the company-wide accounting home (QuickBooks Online
 * Advanced caliber). DIRECTOR, CFO and ACCOUNTANT only.
 *
 * One screen answers three questions before anything else:
 *   1. Does the ledger balance (Trial Balance Dr = Cr)?
 *   2. What is the cash & bank position, split across the three divisions?
 *   3. What is waiting on me (unapproved journals, bills, drafts, feed lines)?
 */
export default async function AccountingHomePage() {
  const session = await requireAccountingOrRedirect();
  const canApprove = sessionCan(session, 'accounting.approve');

  const today = todayIso();
  const periodStart = monthStartIso(today);
  const periodEnd = today;
  const yearStart = `${today.slice(0, 4)}-01-01`;

  const [tb, bs, journalCounts, billCounts, invoiceCounts, feedCounts, glCount, recentJournals] = await Promise.all([
    getTrialBalance({ startDate: periodStart, endDate: periodEnd, comparisonMode: 'NONE', division: 'ALL_CONSOLIDATED', showZeroBalanceAccounts: false }),
    getBalanceSheet({ startDate: yearStart, endDate: periodEnd, comparisonMode: 'NONE', division: 'ALL_CONSOLIDATED', showZeroBalanceAccounts: false }),
    db.journalEntry.groupBy({ by: ['approvalStatus'], _count: { _all: true } }),
    db.vendorBill.groupBy({ by: ['status'], _count: { _all: true } }),
    db.accountingInvoice.groupBy({ by: ['status'], _count: { _all: true } }),
    db.bankStatementFeedLine.groupBy({ by: ['status'], _count: { _all: true } }),
    db.glAccount.count({ where: { isActive: true } }),
    db.journalEntry.findMany({
      where: { approvalStatus: { in: [...POSTED_STATUSES] } },
      orderBy: [{ entryDate: 'desc' }, { createdAt: 'desc' }],
      take: 8,
      select: { id: true, entryRef: true, entryDate: true, memo: true, division: true, journalType: true, approvalStatus: true },
    }),
  ]);

  const countOf = (rows: Array<{ _count: { _all: number } }>, key: string, statuses: string[]): number =>
    rows.filter((r) => statuses.includes((r as unknown as Record<string, string>)[key] ?? '')).reduce((s, r) => s + r._count._all, 0);

  const pendingJournals = countOf(journalCounts, 'approvalStatus', ['PENDING_APPROVAL']);
  const draftBills = countOf(billCounts, 'status', ['DRAFT', 'PENDING_APPROVAL']);
  const draftInvoices = countOf(invoiceCounts, 'status', ['DRAFT', 'PENDING_APPROVAL']);
  const feedForReview = countOf(feedCounts, 'status', ['FOR_REVIEW']);

  // Cash position: sum of the cash & bank accounts' closing debit balance.
  const cashCodes = ['1010', '1110', '1130'];
  const cashAccounts = await db.glAccount.findMany({ where: { accountCode: { in: cashCodes } }, select: { id: true, accountCode: true, name: true, division: true } });
  const cashLines = await db.journalLine.findMany({
    where: { glAccountId: { in: cashAccounts.map((a) => a.id) }, journalEntry: { approvalStatus: { in: [...POSTED_STATUSES] }, entryDate: { lte: new Date(periodEnd) } } },
    select: { glAccountId: true, debitNgn: true, creditNgn: true },
  });
  const cashByAccount = new Map<string, { debit: ReturnType<typeof toDecimal>; credit: ReturnType<typeof toDecimal> }>();
  for (const l of cashLines) {
    const cur = cashByAccount.get(l.glAccountId) ?? { debit: toDecimal(0), credit: toDecimal(0) };
    cur.debit = toDecimal(cur.debit).plus(toDecimal(l.debitNgn));
    cur.credit = toDecimal(cur.credit).plus(toDecimal(l.creditNgn));
    cashByAccount.set(l.glAccountId, cur);
  }
  let cashTotal = toDecimal(0);
  const cashRows = cashAccounts.map((a) => {
    const s = cashByAccount.get(a.id) ?? { debit: toDecimal(0), credit: toDecimal(0) };
    const bal = toDecimal(s.debit).minus(toDecimal(s.credit));
    cashTotal = cashTotal.plus(bal);
    return { ...a, balance: bal };
  }).sort((a, b) => a.accountCode.localeCompare(b.accountCode));

  const stats = [
    { label: 'Active GL accounts', value: String(glCount), sub: 'IFRS chart · 3 divisions', icon: BsBook, href: '/accounting/chart-of-accounts' },
    { label: 'Cash & bank (closing)', value: `₦${cashTotal.toFixed(2)}`, sub: `Valued at ${periodEnd}`, icon: BsBank2, href: '/accounting/reports' },
    { label: 'Journals awaiting approval', value: String(pendingJournals), sub: canApprove ? 'CFO / DIRECTOR only' : 'Maker-checker queue', icon: BsJournalBookmark, href: '/accounting/journals?status=PENDING_APPROVAL' },
    { label: 'Documents to review', value: String(draftBills + draftInvoices + feedForReview), sub: `${feedForReview} bank feed · ${draftBills} bills · ${draftInvoices} invoices`, icon: BsCashStack, href: '/accounting/bank-feeds' },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Accounting & GL · Company-wide"
        title="Accounting"
        description="One set of books for Agro Export, the Poultry Farm and Corporate HQ — every sub-ledger posting lands in the general ledger with an immutable audit trail."
        actions={<SecondaryAction href="/accounting/reports">Financial statements</SecondaryAction>}
        primaryAction={<PrimaryAction href="/accounting/journals">New journal</PrimaryAction>}
      />

      {/* Ledger integrity banner */}
      {!tb.balanced && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-cfo-red/30 bg-cfo-red-soft px-4 py-3">
          <BsExclamationTriangle size={18} className="mt-0.5 shrink-0 text-cfo-red" aria-hidden />
          <div className="text-[12.5px] leading-relaxed text-cfo-red">
            <p className="font-bold">The ledger is out of balance by ₦{tb.totals.periodDebit.minus(tb.totals.periodCredit).toFixed(2)}.</p>
            <p>Postings date {periodStart} → {periodEnd}. Do not close the period until this is cleared.</p>
          </div>
        </div>
      )}

      {/* KPI row */}
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {stats.map((s) => {
          const Icon = s.icon;
          return (
            <Link key={s.label} href={s.href} className="group rounded-xl border border-slate-200 bg-white p-4 transition-colors hover:border-[#2C4418]/40 hover:bg-[#F5F7F4]">
              <div className="flex items-start justify-between">
                <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#EFF3ED] text-[#2C4418]"><Icon size={15} aria-hidden /></span>
                <BsArrowRight size={14} className="text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-[#0C8838]" aria-hidden />
              </div>
              <p className="mt-3 text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">{s.label}</p>
              <p className="num mt-0.5 text-[18px] font-bold tabular-nums text-[#111C09]">{s.value}</p>
              <p className="mt-0.5 text-[11px] text-slate-400">{s.sub}</p>
            </Link>
          );
        })}
      </section>

      {/* Trial balance proof + balance sheet proof */}
      <section className="grid gap-4 lg:grid-cols-2">
        <article className="rounded-xl border border-slate-200 bg-white">
          <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <h2 className="text-[13px] font-bold text-[#111C09]">Trial balance proof</h2>
            <Pill status={tb.balanced ? 'APPROVED' : 'REJECTED'} />
          </header>
          <dl className="divide-y divide-slate-100">
            <Row label="Period debits" value={`₦${tb.totals.periodDebit.toFixed(2)}`} />
            <Row label="Period credits" value={`₦${tb.totals.periodCredit.toFixed(2)}`} />
            <Row label="Difference" value={`₦${tb.totals.periodDebit.minus(tb.totals.periodCredit).toFixed(2)}`} strong />
          </dl>
        </article>
        <article className="rounded-xl border border-slate-200 bg-white">
          <header className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <h2 className="text-[13px] font-bold text-[#111C09]">Balance sheet identity</h2>
            <Pill status={bs.balanced ? 'APPROVED' : 'REJECTED'} />
          </header>
          <dl className="divide-y divide-slate-100">
            <Row label="Total assets" value={`₦${bs.totals.assetsTotal.toFixed(2)}`} />
            <Row label="Liabilities + equity" value={`₦${bs.totals.liabilitiesAndEquityTotal.toFixed(2)}`} />
            <Row label="Difference" value={`₦${bs.totals.difference.toFixed(2)}`} strong />
          </dl>
        </article>
      </section>

      {/* Cash by account */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">Cash &amp; bank position</h2>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                <th className="px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Account</th>
                <th className="px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Division</th>
                <th className="px-4 py-2 text-right text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">Closing balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {cashRows.map((c) => (
                <tr key={c.id} className="hover:bg-[#F9FBF8]">
                  <td className="px-4 py-2 text-[12.5px] text-slate-800"><span className="font-mono text-[11px] text-slate-500">{c.accountCode}</span> · {c.name}</td>
                  <td className="px-4 py-2 text-[11.5px] text-slate-500">{c.division.replaceAll('_', ' ')}</td>
                  <td className="num px-4 py-2 text-right text-[12.5px] font-semibold tabular-nums text-slate-900">₦{c.balance.toFixed(2)}</td>
                </tr>
              ))}
              {cashRows.length === 0 && (
                <tr><td colSpan={3} className="px-4 py-6 text-center text-[12.5px] text-slate-400">No cash accounts in the seeded chart.</td></tr>
              )}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-[#2C4418] bg-[#F5F7F4]">
                <td colSpan={2} className="px-4 py-2 text-[12.5px] font-bold text-[#2C4418]">Total cash &amp; bank</td>
                <td className="num px-4 py-2 text-right text-[13px] font-bold tabular-nums text-[#2C4418]">₦{cashTotal.toFixed(2)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      {/* Recent journals */}
      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-[#111C09]">Latest journals in the books</h2>
          <Link href="/accounting/journals" className="text-[11.5px] font-semibold text-[#0C8838] hover:underline">All journals →</Link>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                {['Reference', 'Date', 'Type', 'Division', 'Memo', 'Status'].map((h) => (
                  <th key={h} className="px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-500">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recentJournals.map((j) => (
                <tr key={j.id} className="hover:bg-[#F9FBF8]">
                  <td className="px-4 py-2 font-mono text-[11.5px] font-semibold text-[#2C4418]">{j.entryRef}</td>
                  <td className="px-4 py-2 text-[12px] tabular-nums text-slate-600">{j.entryDate.toISOString().slice(0, 10)}</td>
                  <td className="px-4 py-2 text-[11px] text-slate-500">{j.journalType.replaceAll('_', ' ')}</td>
                  <td className="px-4 py-2 text-[11px] text-slate-500">{j.division.replaceAll('_', ' ')}</td>
                  <td className="max-w-[320px] truncate px-4 py-2 text-[12px] text-slate-700">{j.memo}</td>
                  <td className="px-4 py-2"><Pill status={j.approvalStatus} /></td>
                </tr>
              ))}
              {recentJournals.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-8 text-center text-[12.5px] text-slate-400">No journals have posted yet — the books are ready for their first entry.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between px-4 py-2">
      <dt className="text-[12px] text-slate-500">{label}</dt>
      <dd className={`num text-[13px] tabular-nums ${strong ? 'font-bold text-[#111C09]' : 'text-slate-800'}`}>{value}</dd>
    </div>
  );
}
