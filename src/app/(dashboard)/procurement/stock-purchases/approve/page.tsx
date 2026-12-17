import type { Metadata } from 'next';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import EmptyState from '@/components/ui/EmptyState';
import KpiStatCard from '@/components/ui/KpiStatCard';
import Money from '@/components/ui/Money';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import PurchaseDecisionCard, { type PendingPurchase } from '@/components/procurement/PurchaseDecisionCard';
import { approveStockPurchaseAction } from '@/actions/procurement';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { getRawAvcoByProduct } from '@/lib/queries/inventory';
import { kgFormat, moneyCompact, sumDecimals, toDecimal } from '@/lib/money';

export const metadata: Metadata = { title: 'Approve Stock Purchases' };

export default async function ApproveStockPage() {
  const session = await requirePermissionOrRedirect('stock.approve');

  // AVCO basis: every approved layer (opening + purchases) through tomorrow, so
  // a delivery dated today is compared against the price book it will join.
  const avcoTo = new Date();
  avcoTo.setUTCDate(avcoTo.getUTCDate() + 1);

  const res = await runQuery(
    () => Promise.all([
      db.stockPurchase.findMany({
        orderBy: [{ purchaseDate: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true, stockRef: true, qtyKg: true, bagsCount: true, unitCostNgn: true, totalNgn: true, purchaseDate: true, status: true, notes: true, createdById: true,
          supplier: { select: { name: true } }, product: { select: { id: true, legacyCode: true, name: true } },
          createdBy: { select: { fullName: true } },
        },
      }),
      getRawAvcoByProduct(new Date('2020-01-01T00:00:00Z'), avcoTo),
    ]),
    'ApproveStock',
  );

  const purchases = res.ok ? res.data[0] : [];
  const avcoByProduct = new Map((res.ok ? res.data[1] : []).map((row) => [row.productId, row.avcoPerKg]));

  const pending: PendingPurchase[] = purchases
    .filter((p) => p.status === 'PENDING')
    .map((p) => {
      const avco = avcoByProduct.get(p.product.id) ?? toDecimal(0);
      const qty = toDecimal(p.qtyKg.toString());
      return {
        id: p.id,
        stockRef: p.stockRef,
        purchaseDate: p.purchaseDate.toLocaleDateString('en-GB'),
        supplier: p.supplier?.name ?? '—',
        product: `${p.product.legacyCode} · ${p.product.name}`,
        qtyKg: qty.toString(),
        bagsCount: p.bagsCount,
        unitCostNgn: p.unitCostNgn.toString(),
        totalNgn: p.totalNgn.toString(),
        recordedBy: p.createdBy.fullName,
        notes: p.notes,
        avcoPerKg: avco.toString(),
        avcoValueNgn: qty.times(avco).toString(),
        selfCaptured: p.createdById === session.userId,
      };
    });

  const recent = purchases.filter((p) => p.status !== 'PENDING').slice(-12).reverse();

  const spikes = pending.filter((p) => {
    const avco = Number(p.avcoPerKg);
    const unit = Number(p.unitCostNgn);
    return avco > 0 && unit > avco * 1.15;
  });
  const pendingValue = sumDecimals(pending.map((p) => p.totalNgn));

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={['Procurement & suppliers', 'Stock purchases', 'Approval queue']}
        title="Stock Purchase Approval Queue"
        description="Approving a delivery is the event that capitalises RAW inventory and recognises the agent's trade-creditor position. Each card shows the delivery price against the grade's current raw AVCO before you sign."
        badge={<span className="jewel jewel-warn jewel-dot">{pending.length} awaiting</span>}
      />

      {!res.ok ? (
        <DataUnavailable message="Approval queue could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiStatCard label="Pending decisions" value={String(pending.length)} sub="Nothing enters RAW until signed" tone={pending.length > 0 ? 'warning' : 'positive'} source="stock_purchases.status" />
            <KpiStatCard label="Value awaiting sign-off" value={moneyCompact(pendingValue, 'NGN')} sub="Capitalises on approval" tone="info" source="stock_purchases.total_ngn" />
            <KpiStatCard label="Price spikes (>15% AVCO)" value={String(spikes.length)} sub="Lift the weighted average if approved" tone={spikes.length > 0 ? 'negative' : 'positive'} source="unit_cost_ngn vs raw AVCO" />
            <KpiStatCard label="Decided recently" value={String(recent.length)} sub="Approved or cancelled, latest 12" tone="neutral" source="stock_purchases.status" />
          </div>

          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-slate-900">Pending approval</h3>
              <p className="text-[11px] text-slate-500">Ordered oldest first — the oldest delivery is the one holding stock up.</p>
            </div>

            {pending.length === 0 ? (
              <EmptyState
                title="Queue is clear"
                description="No delivery is waiting for a signature. New raw deliveries land here the moment they are recorded."
                actionLabel="View stock purchases"
                actionHref="/procurement/stock-purchases"
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
                {pending.map((purchase) => (
                  <PurchaseDecisionCard key={purchase.id} purchase={purchase} action={approveStockPurchaseAction} />
                ))}
              </div>
            )}
          </section>

          <section>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-slate-900">Recent decisions</h3>
            </div>
            <DataTable
              columns={[
                { key: 'ref', header: 'Ref', render: (p) => <span className="code-chip">{p.stockRef}</span> },
                { key: 'date', header: 'Date', render: (p) => p.purchaseDate.toLocaleDateString('en-GB') },
                { key: 'supplier', header: 'Supplier', render: (p) => p.supplier?.name ?? '—' },
                { key: 'product', header: 'Product', render: (p) => `${p.product.legacyCode} · ${p.product.name}` },
                { key: 'qty', header: 'Qty', num: true, render: (p) => kgFormat(p.qtyKg) },
                { key: 'unit', header: 'Unit cost', num: true, render: (p) => <Money value={p.unitCostNgn} currency="NGN" /> },
                { key: 'total', header: 'Total', num: true, render: (p) => <Money value={p.totalNgn} currency="NGN" className="font-bold" /> },
                { key: 'status', header: 'Status', render: (p) => <Pill status={p.status} /> },
              ]}
              rows={recent}
              rowKey={(p) => p.id}
              empty="No decisions recorded yet."
            />
          </section>
        </>
      )}
    </div>
  );
}
