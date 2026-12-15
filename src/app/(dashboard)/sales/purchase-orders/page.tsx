import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createPurchaseOrderAction } from '@/actions/sales';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Purchase Orders' };

async function getPageData() {
  const [pos, customers, products, banks] = await Promise.all([
    db.purchaseOrder.findMany({
      orderBy: [{ poDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      select: {
        id: true, poNumber: true, poDate: true, currency: true, unitPrice: true, totalAmount: true, freightAmount: true, incoterms: true, qtyKg: true,
        paymentStatus: true, fulfillmentStatus: true, status: true,
        customer: { select: { buyerName: true, companyName: true } },
        product: { select: { legacyCode: true, name: true } },
        createdBy: { select: { fullName: true } },
      },
    }),
    db.customer.findMany({ where: { isActive: true }, orderBy: { buyerName: 'asc' }, select: { id: true, buyerName: true, companyName: true } }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
    db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, currency: true, accountNumber: true } }),
  ]);
  return { pos, customers, products, banks };
}

export default async function PurchaseOrdersPage() {
  const session = await requirePermissionOrRedirect('po.read');
  const canCapture = sessionCan(session, 'po.capture');
  const res = await runQuery(getPageData, 'PurchaseOrders');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Purchase Orders (Export & Domestic Sales)"
        description="Every sales contract enters PENDING. Only APPROVED POs count toward revenue and receivables; total = qty × unit price + freight in the PO currency."
        actions={<Link href="/sales/approve-po" className="inline-flex h-9 items-center rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink">Approval Queue →</Link>}
      />
      {!res.ok ? (
        <DataUnavailable message="Purchase orders could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'po', header: 'PO No.', render: (p) => <span className="font-mono text-[11px] font-semibold">{p.poNumber}</span> },
              { key: 'date', header: 'Date', render: (p) => p.poDate.toLocaleDateString('en-GB') },
              { key: 'customer', header: 'Customer', render: (p) => p.customer.companyName ?? p.customer.buyerName },
              { key: 'product', header: 'Product', render: (p) => `${p.product.legacyCode} · ${p.product.name}` },
              { key: 'qty', header: 'Qty', num: true, render: (p) => kgFormat(p.qtyKg) },
              { key: 'unit', header: 'Unit price', num: true, render: (p) => <Money value={p.unitPrice} currency={p.currency} /> },
              { key: 'terms', header: 'Incoterms', render: (p) => <span className="cfo-pill cfo-pill-slate">{p.incoterms}</span> },
              { key: 'total', header: 'Total', num: true, render: (p) => <Money value={p.totalAmount} currency={p.currency} className="font-bold" /> },
              { key: 'pay', header: 'Payment', render: (p) => <Pill status={p.paymentStatus} /> },
              { key: 'fulfil', header: 'Fulfilment', render: (p) => <Pill status={p.fulfillmentStatus} /> },
              { key: 'status', header: 'Status', render: (p) => <Pill status={p.status} /> },
            ]}
            rows={res.data.pos}
            rowKey={(p) => p.id}
            empty="No purchase orders recorded."
          />

          {canCapture && (
            <Section title="Create Purchase Order" description="PO number must be unique. USD orders are revalued at closing FX in the valuation engine.">
              <FormShell action={createPurchaseOrderAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="PO number"><TextInput name="poNumber" required placeholder="e.g. PO-2026-014" /></Field>
                <Field label="PO date"><TextInput name="poDate" type="date" defaultValue={today} required /></Field>
                <Field label="Customer">
                  <Select name="customerId" required defaultValue=""><option value="" disabled>Select customer…</option>{res.data.customers.map((c) => <option key={c.id} value={c.id}>{c.companyName ? `${c.companyName} — ${c.buyerName}` : c.buyerName}</option>)}</Select>
                </Field>
                <Field label="Product">
                  <Select name="productId" required defaultValue=""><option value="" disabled>Select product…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Quantity (kg)"><TextInput name="qtyKg" type="number" step="0.001" min="0.001" required /></Field>
                <Field label="Bags (optional)"><TextInput name="bagsCount" type="number" min="1" step="1" /></Field>
                <Field label="Bag size (kg)"><TextInput name="bagSizeKg" type="number" step="0.001" min="0.001" placeholder="50" /></Field>
                <Field label="Unit price" hint="Per kg in PO currency"><TextInput name="unitPrice" type="number" step="0.0001" min="0.0001" required /></Field>
                <Field label="Currency">
                  <Select name="currency" defaultValue="USD"><option value="USD">USD</option><option value="NGN">NGN</option></Select>
                </Field>
                <Field label="Incoterms">
                  <Select name="incoterms" defaultValue="FOB"><option value="FOB">FOB</option><option value="CIF">CIF</option><option value="CFR">CFR</option><option value="EXW">EXW</option></Select>
                </Field>
                <Field label="Freight amount"><TextInput name="freightAmount" type="number" step="0.01" min="0" defaultValue="0" /></Field>
                <Field label="Receiving bank (optional)">
                  <Select name="receivingBankId" defaultValue=""><option value="">—</option>{res.data.banks.map((b) => <option key={b.id} value={b.id}>{b.bankName} ({b.currency}) · {b.accountNumber}</option>)}</Select>
                </Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Create PO</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
