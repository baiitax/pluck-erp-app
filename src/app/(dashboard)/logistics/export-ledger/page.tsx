import type { Metadata } from 'next';
import Link from 'next/link';
import { BsBox, BsFileEarmarkCheck, BsGlobe2, BsCashStack } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import EmptyState from '@/components/ui/EmptyState';
import KpiStatCard from '@/components/ui/KpiStatCard';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import Section from '@/components/ui/Section';
import CompliancePills, { COMPLIANCE_DOCS, requiredOnFile } from '@/components/logistics/CompliancePills';
import RecordActions from '@/components/ui/RecordActions';
import CreateExportContainerDrawer from '@/components/logistics/CreateExportContainerDrawer';
import { toFormValues } from '@/lib/crud/spec';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { Decimal, kgFormat, moneyUSD, toDecimal } from '@/lib/money';

export const metadata: Metadata = { title: 'Export Ledger' };

export default async function ExportLedgerPage() {
  const session = await requirePermissionOrRedirect('dispatches.read');
  const canCapture = sessionCan(session, 'dispatches.capture');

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

    const [products, customers, purchaseOrders, dispatches, fx] = await Promise.all([
      db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
      db.customer.findMany({ where: { isActive: true }, orderBy: { buyerName: 'asc' }, select: { id: true, buyerName: true, companyName: true } }),
      db.purchaseOrder.findMany({ where: { status: 'APPROVED' }, orderBy: { poDate: 'desc' }, select: { id: true, poNumber: true } }),
      db.dispatch.findMany({ orderBy: { dispatchDate: 'desc' }, take: 200, select: { id: true, trackingRef: true, waybillNo: true } }),
      db.fxRate.findFirst({ orderBy: { effectiveDate: 'desc' }, select: { rateNgnPerUsd: true } }),
    ]);

    return { entries, products, customers, purchaseOrders, dispatches, fx };
  }, 'ExportLedger');

  const entries = res.ok ? res.data.entries : [];
  const totalKg = entries.reduce((a, e) => a.plus(toDecimal(e.qtyKg.toString())), new Decimal(0));
  const totalUsd = entries.reduce((a, e) => a.plus(toDecimal(e.usdValue.toString())), new Decimal(0));
  const docsOnFile = entries.reduce((a, e) => a + e.documents.length, 0);
  const compliant = entries.filter((e) => requiredOnFile(e.documents) === COMPLIANCE_DOCS.filter((d) => d.required).length).length;
  const incomplete = entries.length - compliant;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Export Container Registry & Document Vault"
        description="One row per container shipment: BL, NXP, phytosanitary, certificate of origin, invoice and packing list are attached to the container record. NGN value is stored at the shipment FX rate."
        actions={
          canCapture && res.ok ? (
            <CreateExportContainerDrawer
              products={res.data.products.map((p) => ({ value: p.id, label: `${p.legacyCode} — ${p.name}` }))}
              customers={res.data.customers.map((c) => ({ value: c.id, label: c.companyName ?? c.buyerName }))}
              purchaseOrders={res.data.purchaseOrders.map((p) => ({ value: p.id, label: p.poNumber }))}
              dispatches={res.data.dispatches.map((d) => ({ value: d.id, label: `${d.waybillNo} · ${d.trackingRef}` }))}
              today={new Date().toISOString().slice(0, 10)}
              defaultFx={res.data.fx ? res.data.fx.rateNgnPerUsd.toString() : null}
            />
          ) : undefined
        }
      />
      {!res.ok ? (
        <DataUnavailable message="Export ledger could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <KpiStatCard
              label="Containers on file"
              value={entries.length.toLocaleString('en-GB')}
              sub={`${compliant} export-ready · ${incomplete} with gaps`}
              icon={<BsBox size={16} />}
              tone={incomplete > 0 ? 'warning' : 'neutral'}
              source="export_ledger rows"
            />
            <KpiStatCard
              label="Shipped weight"
              value={kgFormat(totalKg)}
              sub="Physical tonnage across containers"
              icon={<BsGlobe2 size={16} />}
              tone="info"
              source="SUM(export_ledger.qty_kg)"
              exact={totalKg.toFixed(3)}
            />
            <KpiStatCard
              label="Declared USD value"
              value={moneyUSD(totalUsd)}
              sub="At each container's own FX rate"
              icon={<BsCashStack size={16} />}
              tone="positive"
              source="SUM(export_ledger.usd_value)"
              exact={totalUsd.toFixed(2)}
            />
            <KpiStatCard
              label="Documents in vault"
              value={docsOnFile.toLocaleString('en-GB')}
              sub={`${COMPLIANCE_DOCS.filter((d) => d.required).length} mandatory instruments per container`}
              icon={<BsFileEarmarkCheck size={16} />}
              tone={incomplete > 0 ? 'warning' : 'neutral'}
              source="COUNT(export_documents)"
            />
          </div>

          {entries.length === 0 ? (
            <EmptyState
              title="No containers registered yet"
              description="The vault opens when the first container is logged against a dispatch. Until then the mandatory document set is listed below so nothing ships undocumented."
              actionLabel="Go to dispatches"
              actionHref="/logistics/dispatches"
            />
          ) : (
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
                {
                  key: 'ngn', header: 'NGN value', num: true,
                  sortValue: (e) => Number(e.ngnValue),
                  render: (e) => (
                    <span className="inline-flex flex-col items-end">
                      <Money value={e.ngnValue} currency="NGN" />
                      <span className="num text-[9.5px] text-slate-400">@ ₦{Number(e.fxRate).toLocaleString()}/$</span>
                    </span>
                  ),
                },
                {
                  key: 'compliance',
                  header: 'Compliance',
                  sortValue: (e) => requiredOnFile(e.documents),
                  render: (e) => <CompliancePills documents={e.documents} />,
                },
                { key: 'status', header: 'Status', render: (e) => <Pill status={e.status} /> },
                {
                  key: 'actions', header: '', className: 'w-10',
                  render: (e) => (
                    <RecordActions
                      entity="exportLedger"
                      id={e.id}
                      reference={e.containerNo}
                      status={e.status}
                      values={toFormValues('exportLedger', e)}
                    />
                  ),
                },
              ]}
              rows={entries}
              rowKey={(e) => e.id}
              empty="No export containers recorded."
            />
          )}

          <Section
            title="Mandatory export instruments"
            description="Presence is read from export_documents.document_type — a missing instrument is shown as missing, never left blank."
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {COMPLIANCE_DOCS.map((doc) => (
                <div key={doc.type} className="rounded-lg border border-slate-200 bg-white px-3 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11px] font-semibold text-slate-900">{doc.short}</span>
                    <span className={`jewel ${doc.required ? 'jewel-danger' : 'jewel-neutral'}`}>{doc.required ? 'mandatory' : 'conditional'}</span>
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-slate-600">{doc.label}</p>
                  <p className="font-mono text-[10px] text-slate-400">{doc.type}</p>
                </div>
              ))}
            </div>
            <p className="mt-3 text-[11px] leading-4 text-slate-500">
              Containers missing a mandatory instrument are flagged in red on the ledger and stay visible until the document is filed —{' '}
              <Link href="/logistics/dispatches" className="font-semibold text-cfo-blue hover:underline">link a container to a dispatch</Link> to open the vault.
            </p>
          </Section>

          {entries.some((e) => e.billOfLadingNo || e.sealNo) && (
            <Section title="Container detail" description="Seal, BL, vessel and the source documents behind each shipment.">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {entries.filter((e) => e.billOfLadingNo || e.sealNo).slice(0, 6).map((e) => (
                  <div key={e.id} className="rounded-lg border border-cfo-line bg-cfo-surface-2 p-3 text-[11.5px]">
                    <p className="font-mono font-bold text-cfo-ink">{e.containerNo}</p>
                    <p className="text-cfo-muted">Seal: <b className="text-cfo-ink">{e.sealNo ?? '—'}</b></p>
                    <p className="text-cfo-muted">BL: <b className="text-cfo-ink">{e.billOfLadingNo ?? '—'}</b></p>
                    <p className="text-cfo-muted">Vessel: <b className="text-cfo-ink">{e.vesselName ?? '—'}</b></p>
                    <p className="text-cfo-muted">PO: <b className="text-cfo-ink">{e.purchaseOrder?.poNumber ?? '—'}</b> · Waybill: <b className="text-cfo-ink">{e.dispatch?.waybillNo ?? '—'}</b></p>
                  </div>
                ))}
              </div>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
