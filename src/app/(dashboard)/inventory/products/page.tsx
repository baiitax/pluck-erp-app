import type { Metadata } from 'next';

import DataTable from '@/components/ui/DataTable';
import RecordActions from '@/components/ui/RecordActions';
import { toFormValues } from '@/lib/crud/spec';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import { requirePermissionOrRedirect } from '@/lib/session';
import { saveProductBenchmarkAction } from '@/actions/product-benchmarks';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import Section from '@/components/ui/Section';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Products & Pricing' };

export default async function ProductsPage() {
  const session = await requirePermissionOrRedirect('master.read');
  const canEdit = session.role === 'CFO' || session.role === 'DIRECTOR';
  const today = new Date().toISOString().slice(0, 10);

  const res = await runQuery(async () => {
    const products = await db.product.findMany({
      orderBy: { legacyCode: 'asc' },
      select: {
        id: true, legacyCode: true, grade: true, name: true, description: true, isActive: true, defaultWasteNrvPerKg: true,
        cleanPrices: { orderBy: { effectiveDate: 'desc' }, select: { id: true, currency: true, pricePerKg: true, effectiveDate: true, sourceNote: true } },
        costTemplates: { where: { isActive: true }, orderBy: { effectiveDate: 'desc' }, take: 1, select: { templateName: true, containerCount: true, tonnagePerContainer: true, currency: true } },
        _count: { select: { stockPurchases: true, purchaseOrders: true, dispatches: true } },
      },
    });
    return products;
  }, 'Products');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Milling & Warehouse"
        title="Products, Grades & Pricing"
        description="Grade master: GR-I, GR-II, GR-II Special and PP. Latest clean price and active cost template are shown per product; waste NRV feeds the IAS 2 by-product credit."
      />
      {!res.ok ? (
        <DataUnavailable message="Product master could not be loaded." detail={res.error} />
      ) : (
        <>
        <DataTable
          columns={[
            { key: 'code', header: 'Legacy code', render: (p) => <span className="font-mono text-[11px] font-semibold">{p.legacyCode}</span> },
            { key: 'name', header: 'Product', render: (p) => <>{p.name}{p.description && <span className="block text-[11px] text-cfo-muted">{p.description}</span>}</> },
            { key: 'grade', header: 'Grade', render: (p) => <Pill status={p.grade} /> },
            { key: 'nrv', header: 'Waste NRV / kg', num: true, render: (p) => moneyNGN(p.defaultWasteNrvPerKg) },
            { key: 'price', header: 'Current NGN benchmark', num: true, render: (p) => {
              const c = p.cleanPrices.find((price) => price.currency === 'NGN' && price.effectiveDate.toISOString().slice(0, 10) <= today);
              if (!c) return <span className="text-cfo-muted">—</span>;
              return <span>{c.currency === 'USD' ? `USD ${c.pricePerKg.toFixed(2)}` : moneyNGN(c.pricePerKg)}<span className="block text-[10px] text-cfo-muted">per kg · {c.effectiveDate.toLocaleDateString('en-GB')}</span></span>;
            } },
            { key: 'template', header: 'Cost template', render: (p) => p.costTemplates[0] ? <span className="text-[11.5px]">{p.costTemplates[0].templateName}<span className="block text-[10.5px] text-cfo-muted">{p.costTemplates[0].containerCount} × {p.costTemplates[0].tonnagePerContainer.toFixed(1)} MT</span></span> : <span className="text-cfo-muted">—</span> },
            { key: 'activity', header: 'Activity', render: (p) => <span className="text-[11px] text-cfo-muted">{p._count.stockPurchases} buys · {p._count.purchaseOrders} POs · {p._count.dispatches} dispatches</span> },
            { key: 'status', header: 'Status', render: (p) => <Pill status={p.isActive ? 'ACTIVE' : 'CLOSED'} /> },
            { key: 'actions', header: '', className: 'w-10', render: (p) => (
              <RecordActions
                entity="product"
                id={p.id}
                reference={p.legacyCode}
                status={p.isActive ? 'ACTIVE' : 'INACTIVE'}
                active={p.isActive}
                values={toFormValues('product', { ...p, isActive: p.isActive ? 'true' : 'false' })}
              />
            ) },
          ]}
          rows={res.data}
          rowKey={(p) => p.id}
        />
        <Section title="Clean benchmark prices" description="Dated indicative prices, not transaction prices. Historical edits require a reason and are audited.">
          <div className="space-y-4">
            {res.data.map((p) => <details key={p.id} className="rounded-lg border border-cfo-line p-4">
              <summary className="cursor-pointer font-semibold">{p.legacyCode} · {p.name} {!p.isActive && '(inactive)'}</summary>
              {p.cleanPrices.length === 0 ? <p className="mt-3 text-sm">No benchmarks recorded.</p> : <ul className="mt-3 space-y-3">{p.cleanPrices.map((price) => <li key={price.id} className="rounded-lg bg-cfo-surface-2 p-3 text-sm">
                <p>{price.effectiveDate.toISOString().slice(0, 10)} · {price.currency} {price.pricePerKg.toFixed(4)} / kg{price.sourceNote ? ` · ${price.sourceNote}` : ''}</p>
                {canEdit && p.isActive && <details className="mt-2"><summary className="cursor-pointer font-semibold">Edit benchmark</summary><BenchmarkForm productId={p.id} price={{ id: price.id, currency: price.currency, amount: price.pricePerKg.toFixed(4), date: price.effectiveDate.toISOString().slice(0, 10), note: price.sourceNote ?? '' }} /></details>}
              </li>)}</ul>}
              {canEdit && p.isActive && <details className="mt-3"><summary className="cursor-pointer font-semibold">Add benchmark</summary><BenchmarkForm productId={p.id} /></details>}
            </details>)}
          </div>
        </Section>
        </>
      )}
    </div>
  );
}

function BenchmarkForm({ productId, price }: { productId: string; price?: { id: string; currency: 'NGN' | 'USD'; amount: string; date: string; note: string } }) {
  return <FormShell action={saveProductBenchmarkAction} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
    <input type="hidden" name="productId" value={productId} />
    <input type="hidden" name="priceId" value={price?.id ?? ''} />
    <Field label="Currency"><Select name="currency" defaultValue={price?.currency ?? 'NGN'}><option value="NGN">NGN</option><option value="USD">USD</option></Select></Field>
    <Field label="Price per kg"><TextInput name="pricePerKg" inputMode="decimal" type="text" required defaultValue={price?.amount} placeholder="0.0000" /></Field>
    <Field label="Effective date"><TextInput name="effectiveDate" type="date" required defaultValue={price?.date} /></Field>
    <Field label="Source note"><TextInput name="sourceNote" maxLength={200} defaultValue={price?.note} /></Field>
    {price && <Field label="Reason for correction"><TextInput name="changeReason" required minLength={5} maxLength={500} /></Field>}
    <div className="flex items-end"><SubmitButton>Save benchmark</SubmitButton></div>
  </FormShell>;
}
