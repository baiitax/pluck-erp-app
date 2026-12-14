import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PrintToolbar from '@/components/ui/PrintToolbar';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat, mtFormat, moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Purchase Order (Supplier)' };

export default async function SupplierPoPrintPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermissionOrRedirect('stock.read');
  const { id } = await params;

  const res = await runQuery(
    () => db.stockPurchase.findUnique({
      where: { id },
      select: {
        stockRef: true, purchaseDate: true, qtyKg: true, bagsCount: true, unitCostNgn: true, totalNgn: true, status: true, notes: true,
        supplier: { select: { name: true, contactName: true, phone: true, city: true, state: true, bankName: true, bankAccountName: true, bankAccountNumber: true } },
        product: { select: { legacyCode: true, name: true, grade: true } },
        approvedBy: { select: { fullName: true } },
        createdBy: { select: { fullName: true } },
      },
    }),
    'SupplierPoPrint',
  );
  if (!res.ok) return <DataUnavailable message="Purchase order could not be loaded." detail={res.error} />;
  if (!res.data) notFound();
  const p = res.data;

  return (
    <>
      <PrintToolbar backHref="/procurement/stock-purchases" backLabel="Stock Purchases" title={`Purchase Order ${p.stockRef}`} />
      <article className="cfo-card bg-white p-8 print:border-0 print:p-0 print:shadow-none">
        <header className="flex items-start justify-between border-b-2 border-cfo-navy pb-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-cfo-muted">Pluck Agro Allied Limited</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-cfo-navy">PURCHASE ORDER</h1>
            <p className="mt-0.5 text-[12px] text-cfo-muted">Raw Gum Arabic Procurement · Kano Buying Office</p>
          </div>
          <div className="text-right text-[12px]">
            <p className="font-mono text-[15px] font-bold text-cfo-navy">{p.stockRef}</p>
            <p className="text-cfo-muted">Date: <b className="text-cfo-ink">{p.purchaseDate.toLocaleDateString('en-GB')}</b></p>
            <p className="text-cfo-muted">Status: <b className="text-cfo-ink">{p.status}</b></p>
          </div>
        </header>

        <section className="mt-5 grid grid-cols-2 gap-6 text-[12px]">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Supplier</p>
            <p className="mt-1 font-bold text-cfo-ink">{p.supplier?.name ?? '—'}</p>
            <p className="text-cfo-muted">{p.supplier?.contactName ?? ''} {p.supplier?.phone ? `· ${p.supplier.phone}` : ''}</p>
            <p className="text-cfo-muted">{[p.supplier?.city, p.supplier?.state].filter(Boolean).join(', ')}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Payment details on file</p>
            <p className="mt-1 text-cfo-ink">{p.supplier?.bankName ?? '—'}</p>
            <p className="text-cfo-muted">{p.supplier?.bankAccountName ?? ''} {p.supplier?.bankAccountNumber ? `· ${p.supplier.bankAccountNumber}` : ''}</p>
          </div>
        </section>

        <table className="cfo-table mt-6">
          <thead><tr><th>Item</th><th>Grade</th><th className="text-right">Qty</th><th className="text-right">Bags</th><th className="text-right">Unit price</th><th className="text-right">Amount</th></tr></thead>
          <tbody>
            <tr>
              <td className="font-semibold">{p.product.name} <span className="text-cfo-muted">({p.product.legacyCode})</span></td>
              <td>{p.product.grade.replaceAll('_', '-')}</td>
              <td className="cfo-num">{kgFormat(p.qtyKg)}</td>
              <td className="cfo-num">{p.bagsCount ?? '—'}</td>
              <td className="cfo-num">{moneyNGN(p.unitCostNgn)}</td>
              <td className="cfo-num font-bold">{moneyNGN(p.totalNgn)}</td>
            </tr>
          </tbody>
        </table>

        <div className="mt-3 flex justify-between text-[12px]">
          <span className="text-cfo-muted">Net weight: <b className="text-cfo-ink">{mtFormat(p.qtyKg)}</b></span>
          <span className="text-[15px] font-bold text-cfo-navy">Total: {moneyNGN(p.totalNgn)}</span>
        </div>

        {p.notes && <p className="mt-4 text-[11px] text-cfo-muted"><b className="text-cfo-ink">Notes:</b> {p.notes}</p>}

        <section className="mt-12 grid grid-cols-3 gap-8 text-[11px]">
          {['Prepared by (Procurement)', 'Approved by (CFO / Director)', 'Supplier acknowledgement'].map((label) => (
            <div key={label}>
              <div className="h-12 border-b border-cfo-ink" />
              <p className="mt-1 font-semibold text-cfo-ink">{label}</p>
              <p className="text-cfo-muted">Name, signature &amp; date</p>
            </div>
          ))}
        </section>

        <footer className="mt-8 border-t border-cfo-line pt-3 text-[10px] text-cfo-muted">
          Generated {new Date().toLocaleString('en-GB')} · Issued by {p.createdBy.fullName} · Approved by {p.approvedBy?.fullName ?? 'pending'} · Pluck Agro Allied Limited ERP
        </footer>
      </article>
    </>
  );
}
