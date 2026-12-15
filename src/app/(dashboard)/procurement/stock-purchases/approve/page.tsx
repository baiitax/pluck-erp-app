import type { Metadata } from 'next';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import DecisionForm from '@/components/forms/DecisionForm';
import { approveStockPurchaseAction } from '@/actions/procurement';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Approve Stock Purchases' };

export default async function ApproveStockPage() {
  await requirePermissionOrRedirect('stock.approve');
  const res = await runQuery(
    () => db.stockPurchase.findMany({
      orderBy: [{ purchaseDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true, stockRef: true, qtyKg: true, unitCostNgn: true, totalNgn: true, purchaseDate: true, status: true, notes: true,
        supplier: { select: { name: true } }, product: { select: { legacyCode: true, name: true } },
        createdBy: { select: { fullName: true } },
      },
    }),
    'ApproveStock',
  );

  const pending = res.ok ? res.data.filter((p) => p.status === 'PENDING') : [];
  const recent = res.ok ? res.data.filter((p) => p.status !== 'PENDING').slice(-12).reverse() : [];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Procurement & Suppliers"
        title="Stock Purchase Approval Queue"
        description="Approving a delivery is the event that capitalises RAW inventory and recognises the agent's trade-creditor position. Cancelling leaves stock untouched."
      />
      {!res.ok ? (
        <DataUnavailable message="Approval queue could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto">
            <header className="flex items-center justify-between border-b border-cfo-line px-4 py-3">
              <h3 className="text-[13px] font-bold text-cfo-ink">Pending Approval</h3>
              <span className="cfo-pill cfo-pill-orange">{pending.length} awaiting</span>
            </header>
            <table className="cfo-table">
              <thead>
                <tr><th>Ref</th><th>Date</th><th>Supplier</th><th>Product</th><th className="text-right">Qty</th><th className="text-right">Unit</th><th className="text-right">Total</th><th>Recorded by</th><th>Notes</th><th>Decision</th></tr>
              </thead>
              <tbody>
                {pending.length === 0 && <tr><td colSpan={10} className="py-8 text-center text-[12px] text-cfo-muted">Queue is clear — no pending deliveries.</td></tr>}
                {pending.map((p) => (
                  <tr key={p.id}>
                    <td className="font-mono text-[11px] font-semibold">{p.stockRef}</td>
                    <td>{p.purchaseDate.toLocaleDateString('en-GB')}</td>
                    <td>{p.supplier?.name ?? '—'}</td>
                    <td>{p.product.legacyCode} · {p.product.name}</td>
                    <td className="cfo-num">{kgFormat(p.qtyKg)}</td>
                    <td className="cfo-num"><Money value={p.unitCostNgn} currency="NGN" /></td>
                    <td className="cfo-num"><Money value={p.totalNgn} currency="NGN" className="font-bold" /></td>
                    <td>{p.createdBy.fullName}</td>
                    <td className="max-w-[180px] truncate text-[11px] text-cfo-muted">{p.notes ?? '—'}</td>
                    <td>
                      <DecisionForm action={approveStockPurchaseAction} id={p.id} rejectValue="CANCELLED" rejectLabel="Cancel" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="cfo-card overflow-x-auto">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Recent Decisions</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Date</th><th>Supplier</th><th className="text-right">Qty</th><th className="text-right">Total</th><th>Status</th></tr></thead>
              <tbody>
                {recent.map((p) => (
                  <tr key={p.id}>
                    <td className="font-mono text-[11px]">{p.stockRef}</td>
                    <td>{p.purchaseDate.toLocaleDateString('en-GB')}</td>
                    <td>{p.supplier?.name ?? '—'}</td>
                    <td className="cfo-num">{kgFormat(p.qtyKg)}</td>
                    <td className="cfo-num"><Money value={p.totalNgn} currency="NGN" /></td>
                    <td><Pill status={p.status} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </>
      )}
    </div>
  );
}
