/**
 * ============================================================================
 *  BOOKS REVIEW ENGINE — 8-point pre-close diagnostic
 *  ---------------------------------------------------------------------------
 *  Runs before a period is soft-closed. Each point returns OK / WARN / FAIL and
 *  a count + the offending rows so the close register can link straight to the
 *  fix. Read-only — it never writes.
 *
 *    1. Trial balance           — period debits must equal credits.
 *    2. Uncategorized bank feed — FOR_REVIEW statement lines awaiting action.
 *    3. Unmatched bank txns     — ERP bank transactions not yet reconciled.
 *    4. Open reconciliations    — DRAFT reconciliations with a non-zero diff.
 *    5. Unposted sub-ledgers    — approved bills/invoices with no journal.
 *    6. Control-account manual  — manual journals that hit a control account.
 *    7. Journals pending        — PENDING_APPROVAL manual journals.
 *    8. Suspense / negative cash— debit-side cash balances and suspense hits.
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { Decimal, money, toDecimal } from '@/lib/money';
import { utcDate } from '@/services/accounting/posting-engine';
import { getTrialBalance } from '@/services/accounting/financial-statements-engine';
import { GL_CODE } from '@/services/accounting/types';

type Db = PrismaClient | Prisma.TransactionClient;

export type ReviewSeverity = 'OK' | 'WARN' | 'FAIL';

export interface ReviewPoint {
  key: string;
  title: string;
  severity: ReviewSeverity;
  count: number;
  message: string;
  /** Optional list of offending rows (label + identifier) for the drawer. */
  items?: Array<{ label: string; href?: string; amount?: string }>;
}

export interface BooksReviewReport {
  periodCode: string;
  startDate: string;
  endDate: string;
  generatedAt: Date;
  points: ReviewPoint[];
  overallSeverity: ReviewSeverity;
  readyToClose: boolean;
}

export async function runBooksReview(
  period: { periodCode: string; startDate: string; endDate: string },
  client: Db = rootDb,
): Promise<BooksReviewReport> {
  const start = utcDate(period.startDate);
  const end = utcDate(period.endDate);
  const points: ReviewPoint[] = [];

  // 1. Trial balance must balance.
  const tb = await getTrialBalance({ startDate: period.startDate, endDate: period.endDate, comparisonMode: 'NONE', division: 'ALL_CONSOLIDATED', showZeroBalanceAccounts: false }, client);
  points.push({
    key: 'TRIAL_BALANCE', title: 'Trial balance balances',
    severity: tb.balanced ? 'OK' : 'FAIL',
    count: tb.balanced ? 0 : 1,
    message: tb.balanced
      ? `Debits ₦${tb.totals.periodDebit.toFixed(2)} = Credits ₦${tb.totals.periodCredit.toFixed(2)}.`
      : `Out by ₦${tb.totals.periodDebit.minus(tb.totals.periodCredit).toFixed(2)} — investigate before closing.`,
  });

  // 2. Uncategorized bank feed lines.
  const pendingFeed = await client.bankStatementFeedLine.findMany({
    where: { status: 'FOR_REVIEW', txDate: { gte: start, lte: end } },
    select: { id: true, txDate: true, description: true, amount: true, direction: true },
    orderBy: { txDate: 'asc' },
    take: 50,
  });
  points.push({
    key: 'UNCATEGORIZED_FEED', title: 'Bank feed lines reviewed',
    severity: pendingFeed.length === 0 ? 'OK' : 'WARN',
    count: pendingFeed.length,
    message: pendingFeed.length === 0 ? 'No statement lines are awaiting categorisation.' : `${pendingFeed.length} bank feed line(s) are still FOR_REVIEW.`,
    items: pendingFeed.map((r) => ({ label: `${r.txDate.toISOString().slice(0, 10)} · ${r.description.slice(0, 60)}`, href: `/accounting/bank-feeds?line=${r.id}`, amount: `${r.direction === 'INFLOW' ? '+' : '-'}₦${money(r.amount).toFixed(2)}` })),
  });

  // 3. Unreconciled bank transactions.
  const unreconciled = await client.bankTransaction.findMany({
    where: { reconcileStatus: 'UNRECONCILED', txDate: { gte: start, lte: end } },
    select: { id: true, txRef: true, txDate: true, description: true, amount: true },
    orderBy: { txDate: 'asc' },
    take: 50,
  });
  points.push({
    key: 'UNRECONCILED_BANK_TX', title: 'Bank transactions reconciled',
    severity: unreconciled.length === 0 ? 'OK' : 'WARN',
    count: unreconciled.length,
    message: unreconciled.length === 0 ? 'Every bank transaction in the period is cleared or reconciled.' : `${unreconciled.length} bank transaction(s) are still UNRECONCILED.`,
    items: unreconciled.map((r) => ({ label: `${r.txRef} · ${r.description.slice(0, 60)}`, href: `/accounting/reconciliation?tx=${r.id}`, amount: `₦${money(r.amount).toFixed(2)}` })),
  });

  // 4. Draft reconciliations with a non-zero difference.
  const openRecs = await client.bankReconciliation.findMany({
    where: { status: 'DRAFT', statementEndDate: { gte: start, lte: end } },
    select: { id: true, reconciliationRef: true, difference: true, bankAccount: { select: { bankName: true, accountNumber: true } } },
    take: 50,
  });
  const badRecs = openRecs.filter((r) => !toDecimal(r.difference).isZero());
  points.push({
    key: 'OPEN_RECONCILIATIONS', title: 'Reconciliations agree to the statement',
    severity: badRecs.length === 0 ? 'OK' : 'FAIL',
    count: badRecs.length,
    message: badRecs.length === 0 ? 'No draft reconciliation shows a non-zero difference.' : `${badRecs.length} draft reconciliation(s) have Difference ≠ ₦0.00.`,
    items: badRecs.map((r) => ({ label: `${r.reconciliationRef} · ${r.bankAccount.bankName} ${r.bankAccount.accountNumber}`, href: `/accounting/reconciliation?id=${r.id}`, amount: `Difference ₦${toDecimal(r.difference).toFixed(2)}` })),
  });

  // 5. Approved sub-ledgers with no journal (bills + invoices).
  const [billsNoJournal, invoicesNoJournal] = await Promise.all([
    client.vendorBill.findMany({ where: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PAID'] }, journalEntryId: null, billDate: { gte: start, lte: end } }, select: { id: true, billRef: true, netPayableToVendor: true }, take: 50 }),
    client.accountingInvoice.findMany({ where: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PAID'] }, journalEntryId: null, invoiceDate: { gte: start, lte: end } }, select: { id: true, invoiceRef: true, grossTotalAmount: true }, take: 50 }),
  ]);
  const gapCount = billsNoJournal.length + invoicesNoJournal.length;
  points.push({
    key: 'UNPOSTED_SUBLEDGERS', title: 'Approved sub-ledgers posted to the GL',
    severity: gapCount === 0 ? 'OK' : 'FAIL',
    count: gapCount,
    message: gapCount === 0 ? 'Every approved bill and invoice has a journal entry.' : `${gapCount} approved document(s) have no journal entry — run the sub-ledger sync.`,
    items: [
      ...billsNoJournal.map((b) => ({ label: `Bill ${b.billRef}`, href: `/accounting/payables?bill=${b.id}`, amount: `₦${money(b.netPayableToVendor).toFixed(2)}` })),
      ...invoicesNoJournal.map((i) => ({ label: `Invoice ${i.invoiceRef}`, href: `/accounting/receivables?invoice=${i.id}`, amount: `₦${money(i.grossTotalAmount).toFixed(2)}` })),
    ],
  });

  // 6. Manual journals that hit a control account WITH an override reason (audit trail).
  const controlHits = await client.journalEntry.findMany({
    where: { approvalStatus: { in: ['APPROVED_POSTED', 'AUTO_POSTED'] }, controlOverrideReason: { not: null }, entryDate: { gte: start, lte: end } },
    select: { id: true, entryRef: true, controlOverrideReason: true, entryDate: true },
    take: 50,
  });
  points.push({
    key: 'CONTROL_ACCOUNT_OVERRIDES', title: 'Control-account overrides documented',
    severity: controlHits.length === 0 ? 'OK' : 'WARN',
    count: controlHits.length,
    message: controlHits.length === 0 ? 'No manual journal overrode a control account in the period.' : `${controlHits.length} manual journal(s) posted to a control account under an override.`,
    items: controlHits.map((j) => ({ label: `${j.entryRef} · ${(j.controlOverrideReason ?? '').slice(0, 60)}`, href: `/accounting/journals?entry=${j.id}` })),
  });

  // 7. Manual journals awaiting approval.
  const pendingApproval = await client.journalEntry.count({ where: { approvalStatus: 'PENDING_APPROVAL', entryDate: { gte: start, lte: end } } });
  points.push({
    key: 'PENDING_JOURNALS', title: 'No journals awaiting approval',
    severity: pendingApproval === 0 ? 'OK' : 'WARN',
    count: pendingApproval,
    message: pendingApproval === 0 ? 'No manual journals are awaiting CFO/DIRECTOR approval.' : `${pendingApproval} manual journal(s) are PENDING_APPROVAL.`,
  });

  // 8. Cash accounts must not carry a negative debit-side balance (suspense check).
  const cashAccounts = await client.glAccount.findMany({ where: { accountCode: { in: [GL_CODE.CASH_ON_HAND, GL_CODE.BANK_CORPORATE, GL_CODE.FARM_CASH] } }, select: { id: true, accountCode: true, name: true } });
  const negativeCash: Array<{ code: string; name: string; balance: Decimal }> = [];
  for (const acc of cashAccounts) {
    const agg = await client.journalLine.aggregate({ where: { glAccountId: acc.id, journalEntry: { approvalStatus: { in: ['AUTO_POSTED', 'APPROVED_POSTED'] }, entryDate: { lte: end } } }, _sum: { debitNgn: true, creditNgn: true } });
    const bal = toDecimal(agg._sum.debitNgn ?? 0).minus(toDecimal(agg._sum.creditNgn ?? 0));
    if (bal.lt(0)) negativeCash.push({ code: acc.accountCode, name: acc.name, balance: bal });
  }
  points.push({
    key: 'NEGATIVE_CASH', title: 'No cash or bank account is overdrawn',
    severity: negativeCash.length === 0 ? 'OK' : 'FAIL',
    count: negativeCash.length,
    message: negativeCash.length === 0 ? 'Every cash and bank account has a debit (positive) balance.' : `${negativeCash.length} cash account(s) show a credit balance — a posting is likely misclassified.`,
    items: negativeCash.map((c) => ({ label: `${c.code} · ${c.name}`, href: `/accounting/chart-of-accounts?account=${c.code}`, amount: `₦${c.balance.toFixed(2)}` })),
  });

  // 9. Statement-centric checks: running-balance continuity must foot and no
  //    line may still be carrying a balance break in the period. A statement
  //    that does not foot means a row was misread or is missing — closing on
  //    it would freeze an error into the ledger.
  const breaks = await client.bankStatementFeedLine.findMany({
    where: { txDate: { gte: start, lte: end }, balanceCheckDelta: { not: '0' } },
    select: { id: true, traceCode: true, txDate: true, description: true, balanceCheckDelta: true },
    orderBy: [{ txDate: 'asc' }],
    take: 50,
  });
  points.push({
    key: 'STATEMENT_BALANCE_CONTINUITY', title: 'Statement running balances foot',
    severity: breaks.length === 0 ? 'OK' : 'FAIL',
    count: breaks.length,
    message: breaks.length === 0
      ? 'No imported statement line in the period breaks the running-balance continuity chain.'
      : `${breaks.length} statement line(s) do not follow from the previous running balance — the statement does not foot.`,
    items: breaks.map((b) => ({
      label: `${b.traceCode ?? b.txDate.toISOString().slice(0, 10)} · ${b.description.slice(0, 60)}`,
      href: `/accounting/bank-feeds?status=FOR_REVIEW&line=${b.id}&filter=breaks`,
      amount: `Δ ₦${money(b.balanceCheckDelta).toFixed(2)}`,
    })),
  });

  const hasFail = points.some((p) => p.severity === 'FAIL');
  const hasWarn = points.some((p) => p.severity === 'WARN');
  const overallSeverity: ReviewSeverity = hasFail ? 'FAIL' : hasWarn ? 'WARN' : 'OK';
  return {
    periodCode: period.periodCode, startDate: period.startDate, endDate: period.endDate,
    generatedAt: new Date(), points, overallSeverity,
    readyToClose: !hasFail,
  };
}
