import type { Metadata } from 'next';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Export Ledger' };

export default async function ExportLedgerPage() {
  await requirePermissionOrRedirect('dispatches.read');

  const res = await runQuery(async () => {
    const entries = await db.exportLedger.findMany({
      orderBy: [{ shipmentDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      select: {
        id: true, containerNo: true, sealNo: true, vesselName: true, billOfLadingNo: true, portOfLoading: true, portOfDischarge: true,
        qtyKg: true, usdValue: true, fxRate: true, ngnValue: true, shipmentDate: true, status: true, notes: true,
        product: { select: { legacyCode: true, name: true } },
        customer: { select: { buyerName: true, country: true } },
        purchaseOrder: { select: { poNumber: true } },
        dispatch: { select: { waybillNo: true } },
        documents: { select: { id: true, documentType: true, documentNo: true, fileUrl: true, createdAt: true } },
      },
    });
    return entries;
  }, 'ExportLedger');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Export Container Registry & Document Vault"
        description="One row per container shipment: BL, NXP, phytosanitary, certificate of origin, invoice and packing list are attached to the container record. NGN value is stored at the shipment FX rate."
      />
      {!res.ok ? (
        <DataUnavailable message="Export ledger could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'container', header: 'Container', render: (e) => <span className="font-mono text-[11px] font-semibold">{e.containerNo}</span> },
              { key: 'date', header: 'Shipment', render: (e) => e.shipmentDate.toLocaleDateString('en-GB') },
              { key: 'product', header: 'Product', render: (e) => `${e.product.legacyCode} · ${e.product.name}` },
              { key: 'customer', header: 'Customer', render: (e) => `${e.customer.buyerName}${e.customer.country ? ` (${e.customer.country})` : ''}` },
              { key: 'route', header: 'Route', render: (e) => <span className="text-[11px]">{e.portOfLoading}{e.portOfDischarge ? ` → ${e.portOfDischarge}` : ''}</span> },
              { key: 'bl', header: 'BL / Vessel', render: (e) => <span className="text-[11px] font-mono">{e.billOfLadingNo ?? '—'}{e.vesselName ? ` · ${e.vesselName}` : ''}</span> },
              { key: 'qty', header: 'Qty', num: true, render: (e) => kgFormat(e.qtyKg) },
              { key: 'usd', header: 'USD value', num: true, render: (e) => <Money value={e.usdValue} currency="USD" className="font-bold" /> },
              { key: 'fx', header: 'FX', num: true, render: (e) => `₦${Number(e.fxRate).toLocaleString()}` },
              { key: 'ngn', header: 'NGN value', num: true, render: (e) => <Money value={e.ngnValue} currency="NGN" /> },
              { key: 'status', header: 'Status', render: (e) => <Pill status={e.status} /> },
              { key: 'docs', header: 'Docs', render: (e) => e.documents.length === 0 ? <span className="text-cfo-muted">—</span> : (
                <div className="flex flex-wrap gap-1">
                  {e.documents.map((doc) => (
                    <a key={doc.id} href={doc.fileUrl} target="_blank" rel="noreferrer" className="cfo-pill cfo-pill-blue hover:underline">{doc.documentType.replaceAll('_', ' ').slice(0, 12)}</a>
                  ))}
                </div>
              ) },
            ]}
            rows={res.data}
            rowKey={(e) => e.id}
            empty="No export containers recorded."
          />

          {res.data.some((e) => e.billOfLadingNo || e.sealNo) && (
            <section className="cfo-card cfo-card-pad">
              <h3 className="mb-2 text-[13px] font-bold text-cfo-ink">Container Detail</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {res.data.filter((e) => e.billOfLadingNo || e.sealNo).slice(0, 6).map((e) => (
                  <div key={e.id} className="rounded-lg border border-cfo-line bg-cfo-surface-2 p-3 text-[11.5px]">
                    <p className="font-mono font-bold text-cfo-ink">{e.containerNo}</p>
                    <p className="text-cfo-muted">Seal: <b className="text-cfo-ink">{e.sealNo ?? '—'}</b></p>
                    <p className="text-cfo-muted">BL: <b className="text-cfo-ink">{e.billOfLadingNo ?? '—'}</b></p>
                    <p className="text-cfo-muted">Vessel: <b className="text-cfo-ink">{e.vesselName ?? '—'}</b></p>
                    <p className="text-cfo-muted">PO: <b className="text-cfo-ink">{e.purchaseOrder?.poNumber ?? '—'}</b> · Waybill: <b className="text-cfo-ink">{e.dispatch?.waybillNo ?? '—'}</b></p>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
