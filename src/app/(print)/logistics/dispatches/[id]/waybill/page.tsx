import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PluckLetterheadWebSheet from '@/components/documents/PluckLetterheadWebSheet';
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
      <PluckLetterheadWebSheet
        docType="Waybill / Delivery Note"
        reference={d.waybillNo}
        date={d.dispatchDate.toLocaleDateString('en-GB')}
        footerNote="This document is mass-balanced against the stock ledger."
      >
        {/* Parties */}
        <section className="grid grid-cols-2 gap-6 text-[11px]">
          <div>
            <p className="text-[9.5px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Consignor</p>
            <p className="mt-1 font-bold text-cfo-ink">Pluck Agro Allied Limited</p>
            <p className="text-cfo-muted">Kano Main Processing Plant</p>
            <p className="mt-1 text-cfo-muted">Agent: {d.agentName} · {d.agentPhone}</p>
          </div>
          <div>
            <p className="text-[9.5px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Consignee</p>
            <p className="mt-1 font-bold text-cfo-ink">{d.customer.companyName ?? d.customer.buyerName}</p>
            <p className="text-cfo-muted">{[d.customer.addressLine1, d.customer.city, d.customer.state, d.customer.country].filter(Boolean).join(', ') || '—'}</p>
            <p className="text-cfo-muted">{d.customer.phone ?? ''}</p>
            <p className="mt-1 text-cfo-muted">Tracking: <span className="num font-semibold text-cfo-ink">{d.trackingRef}</span>{d.purchaseOrder ? <> · PO: <span className="num font-semibold text-cfo-ink">{d.purchaseOrder.poNumber}</span></> : null}</p>
          </div>
        </section>

        {/* Goods */}
        <table className="cfo-table mt-5">
          <thead>
            <tr><th>Description of goods</th><th>Batch</th><th>Container</th><th className="text-right">Bags</th><th className="text-right">Net weight</th><th className="text-right">Metric tonnes</th></tr>
          </thead>
          <tbody>
            <tr>
              <td className="font-semibold text-cfo-ink">{d.product.name} <span className="text-cfo-muted">({d.product.legacyCode} · {d.product.grade.replaceAll('_', '-')})</span></td>
              <td className="num text-[10.5px]">{d.batchNo}</td>
              <td className="num text-[10.5px]">{d.containerNo ?? '—'}</td>
              <td className="cfo-num">{d.bagsCount}</td>
              <td className="cfo-num font-bold">{kgFormat(d.qtyKg)}</td>
              <td className="cfo-num">{mtFormat(d.qtyKg)}</td>
            </tr>
          </tbody>
        </table>

        {/* Transport */}
        <section className="mt-5">
          <div className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-lg border border-cfo-line bg-cfo-surface-2 p-3 text-[11px]">
            <p><span className="text-cfo-muted">Truck no.:</span> <b className="num">{d.truckNo}</b></p>
            <p><span className="text-cfo-muted">Expected arrival:</span> <b>{d.expectedArrivalDate ? d.expectedArrivalDate.toLocaleDateString('en-GB') : '—'}</b></p>
            <p><span className="text-cfo-muted">Driver:</span> <b>{d.driverName}</b> · {d.driverPhone}</p>
            <p><span className="text-cfo-muted">Escort:</span> <b>{d.escortName ?? '—'}</b>{d.escortPhone ? ` · ${d.escortPhone}` : ''}</p>
            <p><span className="text-cfo-muted">Status:</span> <b>{d.status.replaceAll('_', ' ')}</b></p>
            <p><span className="text-cfo-muted">Issued by:</span> <b>{d.createdBy.fullName}</b></p>
          </div>
        </section>

        {d.notes && <p className="mt-3 text-[10.5px] text-cfo-muted"><b className="text-cfo-ink">Notes:</b> {d.notes}</p>}

        {/* Signatures */}
        <section className="mt-12 grid grid-cols-3 gap-8 text-[10.5px]">
          {['Consignor (Pluck Agro)', 'Driver / Carrier', 'Consignee (Received in good order)'].map((label) => (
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
