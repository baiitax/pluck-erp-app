import 'server-only';
import { db } from '@/lib/db';

export type SidebarPendingCounts = Record<string, number | null>;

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
  ];
  const allowed = queries.filter(query => allowedHrefs.includes(query.href));
  const results = await Promise.allSettled(allowed.map(query => query.run()));
  return Object.fromEntries(allowed.map((query, index) => {
    const result = results[index];
    return [query.href, result?.status === 'fulfilled' ? result.value : null];
  }));
}
