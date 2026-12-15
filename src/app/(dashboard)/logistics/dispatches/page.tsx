import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createDispatchAction, updateDispatchStatusAction } from '@/actions/sales';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Dispatches' };

async function getPageData() {
  const [dispatches, products, customers, pos] = await Promise.all([
    db.dispatch.findMany({
      orderBy: [{ dispatchDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      select: {
        id: true, trackingRef: true, dispatchDate: true, status: true, waybillNo: true, batchNo: true, containerNo: true, qtyKg: true, bagsCount: true, truckNo: true, driverName: true,
        product: { select: { legacyCode: true, name: true } },
        customer: { select: { buyerName: true } },
        purchaseOrder: { select: { poNumber: true } },
      },
    }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true, grade: true } }),
    db.customer.findMany({ where: { isActive: true }, orderBy: { buyerName: 'asc' }, select: { id: true, buyerName: true } }),
    db.purchaseOrder.findMany({ where: { status: 'APPROVED' }, orderBy: { poDate: 'desc' }, select: { id: true, poNumber: true, customerId: true, productId: true } }),
  ]);
  return { dispatches, products, customers, pos };
}

export default async function DispatchesPage() {
  const session = await requirePermissionOrRedirect('dispatches.read');
  const canCapture = sessionCan(session, 'dispatches.capture');
  const res = await runQuery(getPageData, 'Dispatches');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Dispatches & Waybills"
        description="Outbound CLEAN stock movements to customers and ports. Dispatch reduces CLEAN, drives COGS at clean AVCO, and generates the printable A4 waybill."
      />
      {!res.ok ? (
        <DataUnavailable message="Dispatches could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Tracking', render: (d) => <span className="font-mono text-[11px] font-semibold">{d.trackingRef}</span> },
              { key: 'date', header: 'Date', render: (d) => d.dispatchDate.toLocaleDateString('en-GB') },
              { key: 'waybill', header: 'Waybill', render: (d) => <Link href={`/logistics/dispatches/${d.id}/waybill`} target="_blank" className="font-mono text-[11px] font-semibold text-cfo-blue hover:underline">{d.waybillNo} ↗</Link> },
              { key: 'product', header: 'Product', render: (d) => `${d.product.legacyCode} · ${d.product.name}` },
              { key: 'customer', header: 'Customer', render: (d) => d.customer.buyerName },
              { key: 'po', header: 'PO', render: (d) => d.purchaseOrder?.poNumber ?? '—' },
              { key: 'qty', header: 'Qty', num: true, render: (d) => <span className="font-semibold">{kgFormat(d.qtyKg)}</span> },
              { key: 'bags', header: 'Bags', num: true, render: (d) => d.bagsCount },
              { key: 'truck', header: 'Truck / driver', render: (d) => <>{d.truckNo}<span className="block text-[10.5px] text-cfo-muted">{d.driverName}</span></> },
              { key: 'status', header: 'Status', render: (d) => <Pill status={d.status} /> },
              { key: 'adv', header: '', render: (d) => {
                if (d.status === 'IN_TRANSIT') return <DecisionForm action={updateDispatchStatusAction} id={d.id} name="status" approveValue="OFFLOADED" approveLabel="Offloaded" />;
                if (d.status === 'OFFLOADED') return <DecisionForm action={updateDispatchStatusAction} id={d.id} name="status" approveValue="DELIVERED" approveLabel="Delivered" />;
                return null;
              } },
            ]}
            rows={res.data.dispatches}
            rowKey={(d) => d.id}
            empty="No dispatches recorded."
          />

          {canCapture && (
            <Section title="Record Dispatch" description="Dispatch is created IN_TRANSIT. Stock leaves CLEAN immediately at dispatch.">
              <FormShell action={createDispatchAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Product">
                  <Select name="productId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Customer">
                  <Select name="customerId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.customers.map((c) => <option key={c.id} value={c.id}>{c.buyerName}</option>)}</Select>
                </Field>
                <Field label="Approved purchase order">
                  <Select name="purchaseOrderId" required defaultValue=""><option value="" disabled>Select approved PO…</option>{res.data.pos.map((p) => <option key={p.id} value={p.id}>{p.poNumber}</option>)}</Select>
                </Field>
                <Field label="Container no. (optional)"><TextInput name="containerNo" placeholder="e.g. MSCU4829137" /></Field>
                <Field label="Batch no."><TextInput name="batchNo" required placeholder="e.g. B-2026-041" /></Field>
                <Field label="Waybill no."><TextInput name="waybillNo" required placeholder="e.g. WB-2026-118" /></Field>
                <Field label="Quantity (kg)"><TextInput name="qtyKg" type="number" step="0.001" min="0.001" required /></Field>
                <Field label="Number of bags"><TextInput name="bagsCount" type="number" min="1" step="1" required /></Field>
                <Field label="Truck no."><TextInput name="truckNo" required /></Field>
                <Field label="Agent name"><TextInput name="agentName" required /></Field>
                <Field label="Agent phone"><TextInput name="agentPhone" required /></Field>
                <Field label="Driver name"><TextInput name="driverName" required /></Field>
                <Field label="Driver phone"><TextInput name="driverPhone" required /></Field>
                <Field label="Escort name (optional)"><TextInput name="escortName" /></Field>
                <Field label="Escort phone (optional)"><TextInput name="escortPhone" /></Field>
                <Field label="Dispatch date"><TextInput name="dispatchDate" type="date" defaultValue={today} required /></Field>
                <Field label="Expected arrival"><TextInput name="expectedArrivalDate" type="date" /></Field>
                <Field label="Stock override reason (Director / CFO only)"><TextArea name="overrideReason" placeholder="Required when clean stock is insufficient" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Dispatch</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
