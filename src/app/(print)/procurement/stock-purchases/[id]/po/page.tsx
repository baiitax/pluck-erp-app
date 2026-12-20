import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PluckLetterheadWebSheet from '@/components/documents/PluckLetterheadWebSheet';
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
      <PluckLetterheadWebSheet
        docType="Purchase Order"
        reference={p.stockRef}
        date={p.purchaseDate.toLocaleDateString('en-GB')}
        footerNote={`Issued by ${p.createdBy.fullName} · Approved by ${p.approvedBy?.fullName ?? 'pending'}`}
      >
        <section className="grid grid-cols-2 gap-6 text-[11px]">
          <div>
            <p className="text-[9.5px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Supplier</p>
            <p className="mt-1 font-bold text-cfo-ink">{p.supplier?.name ?? '—'}</p>
            <p className="text-cfo-muted">{p.supplier?.contactName ?? ''} {p.supplier?.phone ? `· ${p.supplier.phone}` : ''}</p>
            <p className="text-cfo-muted">{[p.supplier?.city, p.supplier?.state].filter(Boolean).join(', ')}</p>
          </div>
          <div>
            <p className="text-[9.5px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Payment details on file</p>
            <p className="mt-1 text-cfo-ink">{p.supplier?.bankName ?? '—'}</p>
            <p className="text-cfo-muted">{p.supplier?.bankAccountName ?? ''} {p.supplier?.bankAccountNumber ? `· ${p.supplier.bankAccountNumber}` : ''}</p>
            <p className="mt-1 text-cfo-muted">Status: <b className="text-cfo-ink">{p.status}</b></p>
          </div>
        </section>

        <table className="cfo-table mt-5">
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

        <div className="mt-3 flex justify-between text-[11.5px]">
          <span className="text-cfo-muted">Net weight: <b className="text-cfo-ink">{mtFormat(p.qtyKg)}</b></span>
          <span className="text-[15px] font-bold text-cfo-navy">Total: {moneyNGN(p.totalNgn)}</span>
        </div>

        {p.notes && <p className="mt-3 text-[10.5px] text-cfo-muted"><b className="text-cfo-ink">Notes:</b> {p.notes}</p>}

        <section className="mt-12 grid grid-cols-3 gap-8 text-[10.5px]">
          {['Prepared by (Procurement)', 'Approved by (CFO / Director)', 'Supplier acknowledgement'].map((label) => (
            <div key={label}>
              <div className="h-12 border-b border-cfo-ink" />
              <p className="mt-1 font-semibold text-cfo-ink">{label}</p>
              <p className="text-cfo-muted">Name, signature &amp; date</p>
            </div>
          ))}
        </section>
      </PluckLetterheadWebSheet>
    </>
  );
}
