import type { Metadata } from 'next';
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
import { createSupplierAdvanceAction } from '@/actions/procurement';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Supplier Advances' };

async function getPageData() {
  const [advances, suppliers, products, banks] = await Promise.all([
    db.supplierAdvance.findMany({
      orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      select: {
        id: true, transactionRef: true, entryType: true, amountNgn: true, transactionDate: true, description: true,
        supplier: { select: { id: true, name: true } }, product: { select: { name: true } },
        bankAccount: { select: { bankName: true, accountNumber: true } },
        recordedBy: { select: { fullName: true } },
      },
    }),
    db.supplier.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    db.product.findMany({ where: { isActive: true }, orderBy: { legacyCode: 'asc' }, select: { id: true, legacyCode: true, name: true } }),
    db.bankAccount.findMany({ where: { isActive: true, currency: 'NGN' }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, accountNumber: true } }),
  ]);
  return { advances, suppliers, products, banks };
}

export default async function SupplierAdvancesPage() {
  await requirePermissionOrRedirect('advances.read');
  const res = await runQuery(getPageData, 'SupplierAdvances');
  const today = new Date().toISOString().slice(0, 10);
  const session = await requirePermissionOrRedirect('advances.read');
  const canCapture = sessionCan(session, 'advances.capture');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Procurement & Suppliers"
        title="Supplier Advances (Prepaid Inventory Asset)"
        description="Cash disbursed to buying agents before goods arrive. DISBURSEMENT increases the advance asset; REFUND reduces it and may be negative when the agent returns cash; ADJUSTMENT corrects either way."
      />
      {!res.ok ? (
        <DataUnavailable message="Supplier advances could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (a) => <span className="font-mono text-[11px] font-semibold">{a.transactionRef}</span> },
              { key: 'date', header: 'Date', render: (a) => a.transactionDate.toLocaleDateString('en-GB') },
              { key: 'supplier', header: 'Supplier', render: (a) => a.supplier.name },
              { key: 'type', header: 'Entry type', render: (a) => <Pill status={a.entryType === 'DISBURSEMENT' ? 'SUBMITTED' : a.entryType === 'REFUND' ? 'OPEN' : 'PENDING'} /> },
              { key: 'amount', header: 'Amount', num: true, render: (a) => <Money value={a.amountNgn} currency="NGN" className="font-bold" /> },
              { key: 'product', header: 'Product', render: (a) => a.product?.name ?? '—' },
              { key: 'bank', header: 'Bank', render: (a) => a.bankAccount ? `${a.bankAccount.bankName}` : '—' },
              { key: 'desc', header: 'Description', render: (a) => <span className="block max-w-[240px] truncate text-[11px] text-cfo-muted">{a.description ?? '—'}</span> },
              { key: 'by', header: 'Recorded by', render: (a) => a.recordedBy.fullName },
            ]}
            rows={res.data.advances}
            rowKey={(a) => a.id}
            empty="No supplier advances recorded."
          />

          {canCapture && (
            <Section title="Record Advance / Refund" description="Disbursement amounts are positive; refunds may be entered negative when cash returns from the agent.">
              <FormShell action={createSupplierAdvanceAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Supplier">
                  <Select name="supplierId" required defaultValue="">
                    <option value="" disabled>Select supplier…</option>
                    {res.data.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </Select>
                </Field>
                <Field label="Entry type">
                  <Select name="entryType" defaultValue="DISBURSEMENT">
                    <option value="DISBURSEMENT">Disbursement</option>
                    <option value="REFUND">Refund</option>
                    <option value="ADJUSTMENT">Adjustment</option>
                  </Select>
                </Field>
                <Field label="Amount (NGN)" hint="Negative allowed for REFUND/ADJUSTMENT">
                  <TextInput name="amountNgn" type="number" step="0.01" required />
                </Field>
                <Field label="Transaction date"><TextInput name="transactionDate" type="date" defaultValue={today} required /></Field>
                <Field label="Product (optional)">
                  <Select name="productId" defaultValue=""><option value="">—</option>{res.data.products.map((p) => <option key={p.id} value={p.id}>{p.legacyCode} — {p.name}</option>)}</Select>
                </Field>
                <Field label="Bank account (optional)">
                  <Select name="bankAccountId" defaultValue=""><option value="">—</option>{res.data.banks.map((b) => <option key={b.id} value={b.id}>{b.bankName} · {b.accountNumber}</option>)}</Select>
                </Field>
                <Field label="Description"><TextArea name="description" /></Field>
                <div className="flex items-end">
                  <SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Entry</SubmitButton>
                </div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
