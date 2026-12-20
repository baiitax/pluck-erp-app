import 'server-only';
import { db } from '@/lib/db';
import { FARM_APPROVAL_QUEUES, totalPending } from '@/lib/farm-approval-queues';

export type SidebarPendingCounts = Record<string, number | null>;

/**
 * Every farm-house decision awaiting CFO/Director sign-off.
 *
 * Counted from `FARM_APPROVAL_QUEUES` so the badge and the Approval Centre
 * panel cannot drift apart: the badge previously counted every pending pen log
 * while the panel listed only abnormal-mortality ones, so an ordinary daily log
 * raised a badge that opened onto an empty queue.
 */
async function farmHousePendingCount(): Promise<number> {
  const counts = await Promise.all(
    FARM_APPROVAL_QUEUES.map((queue) => {
      const where = queue.where as never;
      switch (queue.table) {
        case 'flockBatch': return db.flockBatch.count({ where });
        case 'farmInputTransaction': return db.farmInputTransaction.count({ where });
        case 'feedMillingRun': return db.feedMillingRun.count({ where });
        case 'expense': return db.expense.count({ where });
        case 'dailyFlockLog': return db.dailyFlockLog.count({ where });
        case 'dailyEggCollection': return db.dailyEggCollection.count({ where });
        case 'farmSaleOrder': return db.farmSaleOrder.count({ where });
      }
    }),
  );
  return totalPending(Object.fromEntries(FARM_APPROVAL_QUEUES.map((queue, index) => [queue.key, counts[index] ?? 0])));
}

/** Counts are requested only for links already authorized for this user.
 * Null represents an unavailable query, never an assumed zero. */
export async function getSidebarPendingCounts(allowedHrefs: readonly string[]): Promise<SidebarPendingCounts> {
  const queries: Array<{ href: string; run: () => Promise<number> }> = [
    { href: '/procurement/stock-purchases/approve', run: () => db.stockPurchase.count({ where: { status: 'PENDING' } }) },
    { href: '/inventory/daily-cleaning/approve', run: () => db.dailyCleaningLog.count({ where: { status: 'SUBMITTED' } }) },
    { href: '/sales/approve-po', run: () => db.purchaseOrder.count({ where: { status: 'PENDING' } }) },
    { href: '/inventory/stock-counts', run: () => db.stockCount.count({ where: { status: 'SUBMITTED' } }) },
    { href: '/finance/expenses', run: () => db.expense.count({ where: { status: 'PENDING' } }) },
    // Tickets awaiting a decision. The HOD's mobile "Approvals" sheet offers the
    // tickets page, and its badge is the sum of every href in the triage list —
    // without this entry the badge counted only the pages above and quietly
    // under-reported the HOD's outstanding approvals by every open ticket.
    { href: '/governance/tickets', run: () => db.approvalTicket.count({ where: { status: 'PENDING' } }) },
    // Poultry farm-house approval centre. The badge is the whole queue the CFO
    // will be asked to clear: a flock intake awaiting capitalisation, a feed or
    // vet receipt, a milling run, a daily pen log or egg collection, a write-off
    // and a farm gate sale. Each is an APPROVAL_STATUS PENDING document, so one
    // count over the five farm document tables is the number on the badge.
    { href: '/finance/farm-house', run: farmHousePendingCount },
    // Accounting bank-feed review queue. The badge on `Bank Feeds` is the
    // count of statement lines still FOR_REVIEW — the accountant's to-do.
    // Requested only when the authorized hrefs include the page, so a role
    // without `accounting.read` never runs the query.
    { href: '/accounting/bank-feeds', run: () => db.bankStatementFeedLine.count({ where: { status: 'FOR_REVIEW' } }) },
    // HR & payroll queues (0026). Each is a count of documents still waiting
    // for a decision, matched to the badge the HR rail shows:
    //   /hr/piece-rate — gang sheets captured, not yet approved.
    //   /hr/payroll    — runs that are COMPUTED or HR_APPROVED (awaiting the
    //                    FINANCE signature) so the CFO sees the real backlog.
    //   /hr/leave      — leave requests still SUBMITTED / HOD_REVIEW / HR_REVIEW.
    { href: '/hr/piece-rate', run: () => db.pieceRateWorkSheet.count({ where: { status: 'PENDING' } }) },
    { href: '/hr/payroll', run: () => db.payrollRun.count({ where: { status: { in: ['COMPUTED', 'HR_APPROVED'] } } }) },
    { href: '/hr/leave', run: () => db.leaveRequest.count({ where: { status: { in: ['SUBMITTED', 'HOD_REVIEW', 'HR_REVIEW'] } } }) },
  ];
  const allowed = queries.filter(query => allowedHrefs.includes(query.href));
  const results = await Promise.allSettled(allowed.map(query => query.run()));
  return Object.fromEntries(allowed.map((query, index) => {
    const result = results[index];
    return [query.href, result?.status === 'fulfilled' ? result.value : null];
  }));
}
