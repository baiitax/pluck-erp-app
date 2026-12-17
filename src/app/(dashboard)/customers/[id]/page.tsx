import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BsArrowLeft } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import PrintButton from '@/components/ui/PrintButton';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { getCustomerAgingDetail } from '@/lib/queries/customers';
import { moneyInCurrency } from '@/lib/money';

export const metadata: Metadata = { title: 'Customer Statement' };

const BUCKETS = [
  { key: 'current', label: 'Current' },
  { key: 'd1_30', label: '1–30 days' },
  { key: 'd31_60', label: '31–60 days' },
  { key: 'd61_90', label: '61–90 days' },
  { key: 'd90plus', label: '90+ days' },
] as const;

export default async function CustomerDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermissionOrRedirect('po.read');
  const { id } = await params;

  const res = await runQuery(async () => {
    const customer = await db.customer.findUnique({
      where: { id },
      select: {
        id: true, buyerName: true, companyName: true, email: true, phone: true, addressLine1: true, city: true, state: true, country: true, legacyCustomerCode: true,
        purchaseOrders: {
          orderBy: { poDate: 'desc' }, take: 60,
          select: {
            id: true, poNumber: true, poDate: true, currency: true, totalAmount: true, paymentStatus: true, fulfillmentStatus: true, status: true,
            customerPayments: { select: { id: true, paymentRef: true, receiptDate: true, amount: true, currency: true, bankReference: true } },
          },
        },
      },
    });
    if (!customer) return null;
    const aging = await getCustomerAgingDetail(id);
    return { customer, aging };
  }, 'CustomerDetail');

  if (!res.ok) return <DataUnavailable message="Customer statement could not be loaded." detail={res.error} />;
  if (!res.data) notFound();
  const { customer, aging } = res.data;

  type BucketTotals = { current: number; d1_30: number; d31_60: number; d61_90: number; d90plus: number; total: number };
  const bucketsByCcy = new Map<string, BucketTotals>();
  for (const r of aging.rows) {
    const acc: BucketTotals = bucketsByCcy.get(r.currency) ?? { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90plus: 0, total: 0 };
    const amt = Number(r.outstanding.toString());
    acc[r.bucket] = (acc[r.bucket] ?? 0) + amt;
    acc.total += amt;
    bucketsByCcy.set(r.currency, acc);
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Customer Statement"
        title={customer.buyerName}
        description={[customer.companyName, customer.city, customer.country].filter(Boolean).join(' · ')}
        printTitle={`Customer Statement — ${customer.buyerName}`}
        actions={
          <>
            <Link href="/customers" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink no-print"><BsArrowLeft size={13} aria-hidden /> Customers</Link>
            <PrintButton />
          </>
        }
      />

      {/* Aging bands */}
      <section className="cfo-card cfo-card-pad">
        <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Receivable Aging</h3>
        {bucketsByCcy.size === 0 ? (
          <p className="text-[12px] text-cfo-green font-semibold">No open receivables — all approved purchase orders are fully paid.</p>
        ) : (
          <div className="space-y-4">
            {[...bucketsByCcy.entries()].map(([ccy, b]) => (
              <div key={ccy}>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wide text-cfo-muted">{ccy} aging</p>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                  {BUCKETS.map((bk) => (
                    <div key={bk.key} className={`rounded-lg border px-3 py-2 ${b[bk.key] > 0 ? (bk.key === 'd90plus' ? 'border-cfo-red/30 bg-cfo-red-soft' : bk.key === 'd61_90' || bk.key === 'd31_60' ? 'border-cfo-orange/30 bg-cfo-orange-soft' : 'border-cfo-line bg-cfo-surface-2') : 'border-cfo-line bg-cfo-surface-2'}`}>
                      <p className="text-[10px] font-bold uppercase tracking-wide text-cfo-muted">{bk.label}</p>
                      <p className="mt-0.5 text-[13px] font-bold tabular text-cfo-ink">{moneyInCurrency(b[bk.key], ccy as 'NGN' | 'USD', { code: false })}</p>
                    </div>
                  ))}
                  <div className="rounded-lg border border-cfo-navy/20 bg-cfo-navy px-3 py-2 text-white">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">Total</p>
                    <p className="mt-0.5 text-[13px] font-bold tabular">{moneyInCurrency(b.total, ccy as 'NGN' | 'USD', { code: false })}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Open invoice detail */}
      {aging.rows.length > 0 && (
        <section className="cfo-card overflow-x-auto print:overflow-visible">
          <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Outstanding Invoices</h3></header>
          <table className="cfo-table">
            <thead><tr><th>PO</th><th>Date</th><th className="text-right">Total</th><th className="text-right">Received</th><th className="text-right">Outstanding</th><th className="text-right">Days</th><th>Bucket</th></tr></thead>
            <tbody>
              {aging.rows.map((r) => (
                <tr key={r.poId}>
                  <td className="font-mono text-[11px] font-semibold">{r.poNumber}</td>
                  <td>{r.poDate.toLocaleDateString('en-GB')}</td>
                  <td className="cfo-num"><Money value={r.totalAmount} currency={r.currency} /></td>
                  <td className="cfo-num"><Money value={r.received} currency={r.currency} /></td>
                  <td className="cfo-num"><Money value={r.outstanding} currency={r.currency} className="font-bold" /></td>
                  <td className="cfo-num">{r.daysOutstanding}</td>
                  <td><Pill status={r.bucket === 'current' ? 'OPEN' : r.bucket === 'd90plus' ? 'OVERDUE' : 'PENDING'} /> <span className="text-[10.5px] text-cfo-muted">{r.bucket.replace('d', '').replace('_', '–')}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {/* All POs */}
      <section className="cfo-card overflow-x-auto print:overflow-visible">
        <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Purchase Orders & Receipts</h3></header>
        <table className="cfo-table">
          <thead><tr><th>PO</th><th>Date</th><th className="text-right">Total</th><th>Payment</th><th>Fulfilment</th><th>Status</th><th>Receipts</th></tr></thead>
          <tbody>
            {customer.purchaseOrders.map((po) => (
              <tr key={po.id}>
                <td className="font-mono text-[11px] font-semibold">{po.poNumber}</td>
                <td>{po.poDate.toLocaleDateString('en-GB')}</td>
                <td className="cfo-num"><Money value={po.totalAmount} currency={po.currency} className="font-bold" /></td>
                <td><Pill status={po.paymentStatus} /></td>
                <td><Pill status={po.fulfillmentStatus} /></td>
                <td><Pill status={po.status} /></td>
                <td className="text-[11px] text-cfo-muted">
                  {po.customerPayments.length === 0 ? '—' : po.customerPayments.map((p) => `${p.paymentRef} · ${p.receiptDate.toLocaleDateString('en-GB')}`).join(' | ')}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <p className="text-[11px] text-cfo-muted">{[customer.email, customer.phone, customer.addressLine1].filter(Boolean).join(' · ') || 'No contact details on file.'}{customer.legacyCustomerCode ? ` · Legacy code ${customer.legacyCustomerCode}` : ''}</p>
    </div>
  );
}
