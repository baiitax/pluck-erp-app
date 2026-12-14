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
import { createStockPurchaseAction } from '@/actions/procurement';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { kgFormat } from '@/lib/money';

export const metadata: Metadata = { title: 'Stock Purchases' };

async function getPageData() {
  const [purchases, suppliers, products] = await Promise.all([
    db.stockPurchase.findMany({
      orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      select: {
        id: true, stockRef: true, qtyKg: true, bagsCount: true, unitCostNgn: true, totalNgn: true, purchaseDate: true, status: true, isOpeningStock: true,
        supplier: { select: { id: true, name: true } }, product: { select: { id: true, legacyCode: true, name: true } },
      },
    }),
    db.supplier.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true, grade: true } }),
  ]);
  return { purchases, suppliers, products };
}

export default async function StockPurchasesPage() {
  await requirePermissionOrRedirect('stock.read');
  const res = await runQuery(getPageData, 'StockPurchases');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Procurement & Suppliers"
        title="Stock Purchases (Raw Gum Intake)"
        description="Every raw delivery is recorded PENDING and only enters RAW inventory once approved. Approval is the only event that moves stock and creates the supplier trade-creditor position."
        actions={<Link href="/procurement/stock-purchases/approve" className="inline-flex h-9 items-center rounded-lg border border-cfo-line bg-white px-3 text-[12px] font-semibold text-cfo-ink">Approval Queue →</Link>}
      />

      {!res.ok ? (
        <DataUnavailable message="Stock purchases could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (p) => <span className="font-mono text-[11px] font-semibold">{p.stockRef}</span> },
              { key: 'date', header: 'Date', render: (p) => p.purchaseDate.toLocaleDateString('en-GB') },
              { key: 'supplier', header: 'Supplier', render: (p) => p.supplier?.name ?? '—' },
              { key: 'product', header: 'Product', render: (p) => `${p.product.legacyCode} · ${p.product.name}` },
              { key: 'qty', header: 'Qty', num: true, render: (p) => kgFormat(p.qtyKg) },
              { key: 'bags', header: 'Bags', num: true, render: (p) => p.bagsCount ?? '—' },
              { key: 'unit', header: 'Unit cost', num: true, render: (p) => <Money value={p.unitCostNgn} currency="NGN" /> },
              { key: 'total', header: 'Total', num: true, render: (p) => <Money value={p.totalNgn} currency="NGN" className="font-bold" /> },
              { key: 'status', header: 'Status', render: (p) => <Pill status={p.status} /> },
            ]}
            rows={res.data.purchases}
            rowKey={(p) => p.id}
            empty="No stock purchases recorded yet."
          />

          <Section title="Record Raw Delivery" description="Enters as PENDING. The approver queue is a separate control point.">
            <FormShell action={createStockPurchaseAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Supplier">
                <Select name="supplierId" required defaultValue="">
                  <option value="" disabled>Select supplier…</option>
                  {res.data.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </Field>
              <Field label="Product">
                <Select name="productId" required defaultValue="">
                  <option value="" disabled>Select product…</option>
                  {res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}
                </Select>
              </Field>
              <Field label="Quantity (kg)"><TextInput name="qtyKg" type="number" step="0.001" min="0.001" required /></Field>
              <Field label="Bags (optional)"><TextInput name="bagsCount" type="number" min="1" step="1" /></Field>
              <Field label="Unit cost (NGN/kg)"><TextInput name="unitCostNgn" type="number" step="0.0001" min="0" required /></Field>
              <Field label="Purchase date"><TextInput name="purchaseDate" type="date" defaultValue={today} required /></Field>
              <Field label="Notes" hint="Bag count, grading remarks">
                <TextArea name="notes" />
              </Field>
              <div className="flex items-end">
                <SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Delivery</SubmitButton>
              </div>
            </FormShell>
          </Section>
        </>
      )}
    </div>
  );
}
