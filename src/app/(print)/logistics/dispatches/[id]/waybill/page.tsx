import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PrintToolbar from '@/components/ui/PrintToolbar';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat, mtFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Waybill' };

export default async function WaybillPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermissionOrRedirect('dispatches.read');
  const { id } = await params;

  const res = await runQuery(
    () => db.dispatch.findUnique({
      where: { id },
      select: {
        trackingRef: true, waybillNo: true, batchNo: true, containerNo: true, bagsCount: true, qtyKg: true,
        truckNo: true, agentName: true, agentPhone: true, driverName: true, driverPhone: true, escortName: true, escortPhone: true,
        dispatchDate: true, expectedArrivalDate: true, status: true, notes: true,
        product: { select: { legacyCode: true, name: true, grade: true } },
        customer: { select: { buyerName: true, companyName: true, addressLine1: true, city: true, state: true, country: true, phone: true } },
        purchaseOrder: { select: { poNumber: true } },
        createdBy: { select: { fullName: true } },
      },
    }),
    'Waybill',
  );

  if (!res.ok) return <DataUnavailable message="Waybill could not be loaded." detail={res.error} />;
  if (!res.data) notFound();
  const d = res.data;

  return (
    <>
      <PrintToolbar backHref="/logistics/dispatches" backLabel="Dispatches" title={`Waybill ${d.waybillNo}`} />
      <article className="cfo-card bg-white p-8 print:border-0 print:p-0 print:shadow-none">
        {/* Letterhead */}
        <header className="flex items-start justify-between border-b-2 border-cfo-navy pb-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-cfo-muted">Pluck Agro Allied Limited</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-cfo-navy">WAYBILL / DELIVERY NOTE</h1>
            <p className="mt-0.5 text-[12px] text-cfo-muted">Gum Arabic Processing &amp; Export · Kano · Lagos Port</p>
          </div>
          <div className="text-right text-[12px]">
            <p className="font-mono text-[15px] font-bold text-cfo-navy">{d.waybillNo}</p>
            <p className="text-cfo-muted">Tracking: <span className="font-mono font-semibold text-cfo-ink">{d.trackingRef}</span></p>
            <p className="text-cfo-muted">Date: <b className="text-cfo-ink">{d.dispatchDate.toLocaleDateString('en-GB')}</b></p>
            {d.purchaseOrder && <p className="text-cfo-muted">PO: <span className="font-mono font-semibold text-cfo-ink">{d.purchaseOrder.poNumber}</span></p>}
          </div>
        </header>

        {/* Parties */}
        <section className="mt-5 grid grid-cols-2 gap-6 text-[12px]">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Consignor</p>
            <p className="mt-1 font-bold text-cfo-ink">Pluck Agro Allied Limited</p>
            <p className="text-cfo-muted">Kano Main Processing Plant</p>
            <p className="mt-1 text-cfo-muted">Agent: {d.agentName} · {d.agentPhone}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Consignee</p>
            <p className="mt-1 font-bold text-cfo-ink">{d.customer.companyName ?? d.customer.buyerName}</p>
            <p className="text-cfo-muted">{[d.customer.addressLine1, d.customer.city, d.customer.state, d.customer.country].filter(Boolean).join(', ') || '—'}</p>
            <p className="text-cfo-muted">{d.customer.phone ?? ''}</p>
          </div>
        </section>

        {/* Goods */}
        <table className="cfo-table mt-6">
          <thead>
            <tr><th>Description of goods</th><th>Batch</th><th>Container</th><th className="text-right">Bags</th><th className="text-right">Net weight</th><th className="text-right">Metric tonnes</th></tr>
          </thead>
          <tbody>
            <tr>
              <td className="font-semibold text-cfo-ink">{d.product.name} <span className="text-cfo-muted">({d.product.legacyCode} · {d.product.grade.replaceAll('_', '-')})</span></td>
              <td className="font-mono text-[11px]">{d.batchNo}</td>
              <td className="font-mono text-[11px]">{d.containerNo ?? '—'}</td>
              <td className="cfo-num">{d.bagsCount}</td>
              <td className="cfo-num font-bold">{kgFormat(d.qtyKg)}</td>
              <td className="cfo-num">{mtFormat(d.qtyKg)}</td>
            </tr>
          </tbody>
        </table>

        {/* Transport */}
        <section className="mt-6 grid grid-cols-2 gap-x-6 gap-y-2 text-[12px]">
          <div className="col-span-2 grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg border border-cfo-line bg-cfo-surface-2 p-3">
            <p><span className="text-cfo-muted">Truck no.:</span> <b className="font-mono">{d.truckNo}</b></p>
            <p><span className="text-cfo-muted">Expected arrival:</span> <b>{d.expectedArrivalDate ? d.expectedArrivalDate.toLocaleDateString('en-GB') : '—'}</b></p>
            <p><span className="text-cfo-muted">Driver:</span> <b>{d.driverName}</b> · {d.driverPhone}</p>
            <p><span className="text-cfo-muted">Escort:</span> <b>{d.escortName ?? '—'}</b>{d.escortPhone ? ` · ${d.escortPhone}` : ''}</p>
            <p><span className="text-cfo-muted">Status:</span> <b>{d.status.replaceAll('_', ' ')}</b></p>
            <p><span className="text-cfo-muted">Issued by:</span> <b>{d.createdBy.fullName}</b></p>
          </div>
        </section>

        {d.notes && <p className="mt-4 text-[11px] text-cfo-muted"><b className="text-cfo-ink">Notes:</b> {d.notes}</p>}

        {/* Signatures */}
        <section className="mt-12 grid grid-cols-3 gap-8 text-[11px]">
          {['Consignor (Pluck Agro)', 'Driver / Carrier', 'Consignee (Received in good order)'].map((label) => (
            <div key={label}>
              <div className="h-12 border-b border-cfo-ink" />
              <p className="mt-1 font-semibold text-cfo-ink">{label}</p>
              <p className="text-cfo-muted">Name, signature &amp; date</p>
            </div>
          ))}
        </section>

        <footer className="mt-8 border-t border-cfo-line pt-3 text-[10px] text-cfo-muted">
          Generated {new Date().toLocaleString('en-GB')} · Pluck Agro Allied Limited ERP · This document is mass-balanced against the stock ledger.
        </footer>
      </article>
    </>
  );
}
