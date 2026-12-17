import 'server-only';
import { db } from '@/lib/db';

export interface ExecutiveAction {
  label: string;
  href: string;
  count: number | null;
  exposureNgn: string | null;
  exposureKg: string | null;
}

/** Live operational queues are intentionally independent of the reporting period. */
export async function getExecutiveActions(): Promise<ExecutiveAction[]> {
  const queries: Array<{ label: string; href: string; run: () => Promise<{ count: number; exposureNgn?: string | null; exposureKg?: string | null }> }> = [
    { label: 'Raw purchase approvals', href: '/procurement/stock-purchases/approve', run: async () => {
      const r = await db.stockPurchase.aggregate({ where: { status: 'PENDING' }, _count: { _all: true }, _sum: { totalNgn: true, qtyKg: true } });
      return { count: r._count._all, exposureNgn: r._sum.totalNgn?.toString() ?? (r._count._all === 0 ? '0' : null), exposureKg: r._sum.qtyKg?.toString() ?? (r._count._all === 0 ? '0' : null) };
    } },
    { label: 'Cleaning runs for approval', href: '/inventory/daily-cleaning/approve', run: async () => {
      const r = await db.dailyCleaningLog.aggregate({ where: { status: 'SUBMITTED' }, _count: { _all: true }, _sum: { rawUsedKg: true } });
      return { count: r._count._all, exposureKg: r._sum.rawUsedKg?.toString() ?? (r._count._all === 0 ? '0' : null) };
    } },
    { label: 'Submitted physical counts', href: '/inventory/stock-counts', run: async () => ({ count: await db.stockCount.count({ where: { status: 'SUBMITTED' } }) }) },
    { label: 'Pending expenses', href: '/finance/expenses', run: async () => {
      const r = await db.expense.aggregate({ where: { status: 'PENDING' }, _count: { _all: true }, _sum: { amountNgn: true } });
      return { count: r._count._all, exposureNgn: r._sum.amountNgn?.toString() ?? (r._count._all === 0 ? '0' : null) };
    } },
    { label: 'Pending approval tickets', href: '/governance/tickets', run: async () => ({ count: await db.approvalTicket.count({ where: { status: 'PENDING' } }) }) },
    // Poultry farm urgent approvals — abnormal mortality write-offs and DOC
    // capitalisations waiting on a CFO/Director signature. Surfaced in the
    // Director bottleneck strip alongside the export queues.
    { label: 'Urgent farm approvals (mortality / DOC)', href: '/finance/farm-house', run: async () => {
      const [abnormal, flocks] = await Promise.all([
        db.dailyFlockLog.count({ where: { isAbnormalMortality: true, status: 'PENDING' } }),
        db.flockBatch.count({ where: { status: 'PENDING_APPROVAL' } }),
      ]);
      return { count: abnormal + flocks };
    } },
  ];
  const settled = await Promise.allSettled(queries.map(q => q.run()));
  return queries.map((q, i) => {
    const result = settled[i];
    return result?.status === 'fulfilled'
      ? { label: q.label, href: q.href, count: result.value.count, exposureNgn: result.value.exposureNgn ?? null, exposureKg: result.value.exposureKg ?? null }
      : { label: q.label, href: q.href, count: null, exposureNgn: null, exposureKg: null };
  });
}
