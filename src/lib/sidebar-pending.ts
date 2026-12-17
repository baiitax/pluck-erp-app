import 'server-only';
import { db } from '@/lib/db';

export type SidebarPendingCounts = Record<string, number | null>;

/** Every farm-house decision awaiting CFO/Director sign-off, across the five
 *  document families of the poultry division. */
async function farmHousePendingCount(): Promise<number> {
  const [flocks, inputs, millings, logs, eggs, sales] = await Promise.all([
    db.flockBatch.count({ where: { status: 'PENDING_APPROVAL' } }),
    db.farmInputTransaction.count({ where: { status: 'PENDING' } }),
    db.feedMillingRun.count({ where: { status: 'PENDING' } }),
    db.dailyFlockLog.count({ where: { status: 'PENDING' } }),
    db.dailyEggCollection.count({ where: { status: 'PENDING' } }),
    db.farmSaleOrder.count({ where: { approvalStatus: 'PENDING' } }),
  ]);
  return flocks + inputs + millings + logs + eggs + sales;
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
  ];
  const allowed = queries.filter(query => allowedHrefs.includes(query.href));
  const results = await Promise.allSettled(allowed.map(query => query.run()));
  return Object.fromEntries(allowed.map((query, index) => {
    const result = results[index];
    return [query.href, result?.status === 'fulfilled' ? result.value : null];
  }));
}
