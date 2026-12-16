import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import RecordActions from '@/components/ui/RecordActions';
import { toFormValues } from '@/lib/crud/spec';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createWasteSaleAction } from '@/actions/sales';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { Decimal, kgFormat, moneyCompact } from '@/lib/money';

export const metadata: Metadata = { title: 'Waste / By-Product Sales' };

const GRADES = ['RED_GUM', 'DANGER', 'STONE_GUM', 'TSAKI', 'DUST', 'GRADE_3', 'POWDER', 'GRADE_2_SPECIAL'] as const;

export default async function WasteSalesPage() {
  const session = await requirePermissionOrRedirect('waste.read');
  const canCapture = sessionCan(session, 'waste.capture');

  const res = await runQuery(async () => {
    const [sales, products] = await Promise.all([
      db.wasteSale.findMany({
        orderBy: [{ saleDate: 'desc' }, { createdAt: 'desc' }],
        take: 150,
        select: {
          id: true, salesRef: true, saleDate: true, wasteGrade: true, qtyKg: true, unitPriceNgn: true, totalAmountNgn: true, customerName: true, notes: true,
          product: { select: { legacyCode: true, name: true } },
          recordedBy: { select: { fullName: true } },
        },
      }),
      db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true, defaultWasteNrvPerKg: true } }),
    ]);
    return { sales, products };
  }, 'WasteSales');

  const totalNgn = res.ok ? res.data.sales.reduce((a, s) => a.plus(s.totalAmountNgn.toString()), new Decimal(0)) : new Decimal(0);
  const totalKg = res.ok ? res.data.sales.reduce((a, s) => a.plus(s.qtyKg.toString()), new Decimal(0)) : new Decimal(0);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="By-Product & Waste Monetisation"
        description="Historical waste sales are shown below. New postings are disabled until proceeds destination and per-grade stock controls are implemented."
      />
      {!res.ok ? (
        <DataUnavailable message="Waste sales could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Recorded Sales (recent)</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-green">{moneyCompact(totalNgn, 'NGN')}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Volume Sold (recent)</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{kgFormat(totalKg)}</p></div>
            <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Entries Shown</p><p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{res.data.sales.length}</p></div>
          </div>

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (s) => <span className="font-mono text-[11px] font-semibold">{s.salesRef}</span> },
              { key: 'date', header: 'Date', render: (s) => s.saleDate.toLocaleDateString('en-GB') },
              { key: 'product', header: 'Product', render: (s) => `${s.product.legacyCode} · ${s.product.name}` },
              { key: 'grade', header: 'Waste grade', render: (s) => <span className="cfo-pill cfo-pill-slate">{s.wasteGrade.replaceAll('_', ' ')}</span> },
              { key: 'qty', header: 'Qty', num: true, render: (s) => <span className="font-semibold">{kgFormat(s.qtyKg)}</span> },
              { key: 'unit', header: 'Unit price', num: true, render: (s) => <Money value={s.unitPriceNgn} currency="NGN" /> },
              { key: 'total', header: 'Total', num: true, render: (s) => <Money value={s.totalAmountNgn} currency="NGN" className="font-bold" /> },
              { key: 'customer', header: 'Buyer', render: (s) => s.customerName },
              { key: 'by', header: 'By', render: (s) => s.recordedBy.fullName },
              { key: 'actions', header: '', className: 'w-10', render: (s) => (
                <RecordActions
                  entity="wasteSale"
                  id={s.id}
                  reference={s.salesRef}
                  status="POSTED"
                  values={toFormValues('wasteSale', s)}
                />
              ) },
            ]}
            rows={res.data.sales}
            rowKey={(s) => s.id}
            empty="No waste sales recorded."
          />

          {canCapture && (
            <Section title="Record Waste Sale" description="Reduces WASTE stock for the selected product and waste grade.">
              <FormShell action={createWasteSaleAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Sale date"><TextInput name="saleDate" type="date" defaultValue={today} required /></Field>
                <Field label="Product">
                  <Select name="productId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Waste grade">
                  <Select name="wasteGrade" defaultValue="RED_GUM">{GRADES.map((g) => <option key={g} value={g}>{g.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Quantity (kg)"><TextInput name="qtyKg" type="number" step="0.001" min="0.001" required /></Field>
                <Field label="Unit price (NGN/kg)"><TextInput name="unitPriceNgn" type="number" step="0.01" min="0" required /></Field>
                <Field label="Buyer name"><TextInput name="customerName" required placeholder="e.g. Lagos Feed Mill" /></Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton disabled><BsPlusCircle size={13} aria-hidden /> Posting unavailable</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
