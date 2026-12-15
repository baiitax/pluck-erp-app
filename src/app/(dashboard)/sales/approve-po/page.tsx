import type { Metadata } from 'next';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import DecisionForm from '@/components/forms/DecisionForm';
import { decidePurchaseOrderAction } from '@/actions/sales';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Approve Purchase Orders' };

export default async function ApprovePoPage() {
  await requirePermissionOrRedirect('po.approve');
  const res = await runQuery(
    () => db.purchaseOrder.findMany({
      orderBy: [{ poDate: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true, poNumber: true, poDate: true, currency: true, qtyKg: true, unitPrice: true, totalAmount: true, incoterms: true, status: true, notes: true,
        customer: { select: { buyerName: true, companyName: true } },
        product: { select: { legacyCode: true, name: true } },
        createdBy: { select: { fullName: true } },
      },
    }),
    'ApprovePo',
  );
  const pending = res.ok ? res.data.filter((p) => p.status === 'PENDING') : [];
  const recent = res.ok ? res.data.filter((p) => p.status !== 'PENDING').slice(-12).reverse() : [];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Purchase Order Approval Queue"
        description="Approving a PO recognises the receivable and contract revenue. Cancelling leaves revenue and receivables untouched."
      />
      {!res.ok ? (
        <DataUnavailable message="PO approval queue could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto">
            <header className="flex items-center justify-between border-b border-cfo-line px-4 py-3">
              <h3 className="text-[13px] font-bold text-cfo-ink">Pending Approval</h3>
              <span className="cfo-pill cfo-pill-orange">{pending.length} awaiting</span>
            </header>
            <table className="cfo-table">
              <thead><tr><th>PO</th><th>Date</th><th>Customer</th><th>Product</th><th className="text-right">Qty</th><th className="text-right">Unit</th><th className="text-right">Total</th><th>Terms</th><th>Raised by</th><th>Decision</th></tr></thead>
              <tbody>
                {pending.length === 0 && <tr><td colSpan={10} className="py-8 text-center text-[12px] text-cfo-muted">Queue is clear.</td></tr>}
                {pending.map((p) => (
                  <tr key={p.id}>
                    <td className="font-mono text-[11px] font-semibold">{p.poNumber}</td>
                    <td>{p.poDate.toLocaleDateString('en-GB')}</td>
                    <td>{p.customer.companyName ?? p.customer.buyerName}</td>
                    <td>{p.product.legacyCode} · {p.product.name}</td>
                    <td className="cfo-num">{kgFormat(p.qtyKg)}</td>
                    <td className="cfo-num"><Money value={p.unitPrice} currency={p.currency} /></td>
                    <td className="cfo-num"><Money value={p.totalAmount} currency={p.currency} className="font-bold" /></td>
                    <td>{p.incoterms}</td>
                    <td>{p.createdBy.fullName}</td>
                    <td><DecisionForm action={decidePurchaseOrderAction} id={p.id} rejectValue="CANCELLED" rejectLabel="Cancel" /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section className="cfo-card overflow-x-auto">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Recent Decisions</h3></header>
            <table className="cfo-table">
              <thead><tr><th>PO</th><th>Date</th><th>Customer</th><th className="text-right">Total</th><th>Status</th></tr></thead>
              <tbody>
                {recent.map((p) => (
                  <tr key={p.id}>
                    <td className="font-mono text-[11px]">{p.poNumber}</td>
                    <td>{p.poDate.toLocaleDateString('en-GB')}</td>
                    <td>{p.customer.companyName ?? p.customer.buyerName}</td>
                    <td className="cfo-num"><Money value={p.totalAmount} currency={p.currency} /></td>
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
