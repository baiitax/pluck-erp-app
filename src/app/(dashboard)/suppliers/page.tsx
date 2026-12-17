import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPersonPlus } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import FormShell from '@/components/forms/FormShell';
import { Field, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import RecordActions from '@/components/ui/RecordActions';
import DocLink from '@/components/ui/DocLink';
import { toFormValues } from '@/lib/crud/spec';
import { createSupplierAction } from '@/actions/procurement';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { computeSupplierLedger } from '@/services/supplier-ledger-engine';
import { moneyCompact, pct, sumDecimals } from '@/lib/money';

export const metadata: Metadata = { title: 'Suppliers' };

async function getSuppliers() {
  const suppliers = await db.supplier.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true, name: true, city: true, state: true, phone: true, isActive: true,
      contactName: true, email: true, country: true, addressLine1: true, addressLine2: true,
      bankName: true, bankAccountName: true, bankAccountNumber: true, bankSortCode: true, notes: true,
      supplierAdvances: { select: { transactionRef: true, entryType: true, amountNgn: true, transactionDate: true, description: true } },
      stockPurchases: { select: { stockRef: true, purchaseDate: true, totalNgn: true, qtyKg: true, status: true } },
    },
  });
  return suppliers.map((s) => {
    const ledger = computeSupplierLedger(
      s.supplierAdvances.map((a) => ({ id: a.transactionRef, transactionRef: a.transactionRef, entryType: a.entryType, amountNgn: a.amountNgn.toString(), transactionDate: a.transactionDate, description: a.description })),
      s.stockPurchases.map((p) => ({ id: p.stockRef, stockRef: p.stockRef, purchaseDate: p.purchaseDate, totalNgn: p.totalNgn.toString(), qtyKg: p.qtyKg.toString(), status: p.status })),
    );
    return { ...s, ledger };
  });
}

export default async function SuppliersPage() {
  await requirePermissionOrRedirect('stock.read');
  const res = await runQuery(getSuppliers, 'Suppliers');

  // Summed as Decimal, never as JS floats: a ledger total that drifts a kobo
  // from the per-supplier cards on the same page is a real defect.
  const totalAdvance = res.ok ? sumDecimals(res.data.map((s) => s.ledger.prepaidAdvanceNgn)) : null;
  const totalCreditor = res.ok ? sumDecimals(res.data.map((s) => s.ledger.tradeCreditorNgn)) : null;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Procurement & Suppliers"
        title="Supplier & Buying-Agent Ledger"
        description="Each agent carries two ledgers: prepaid advances (current asset) and approved deliveries (trade creditor). They are shown side by side and never netted silently."
      />

      {!res.ok ? (
        <DataUnavailable message="Supplier ledger could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">Prepaid Advances (Asset)</p>
              <p className="mt-1 text-[20px] font-bold tabular text-cfo-green">{moneyCompact(totalAdvance, 'NGN')}</p>
            </div>
            <div className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">Trade Creditors (Liability)</p>
              <p className="mt-1 text-[20px] font-bold tabular text-cfo-orange">{moneyCompact(totalCreditor, 'NGN')}</p>
            </div>
            <div className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">Active Agents</p>
              <p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{res.data.filter((s) => s.isActive).length} / {res.data.length}</p>
            </div>
          </div>

          <DataTable
            columns={[
              { key: 'name', header: 'Supplier', render: (s) => s.name },
              { key: 'loc', header: 'Location', render: (s) => [s.city, s.state].filter(Boolean).join(', ') || '—' },
              { key: 'phone', header: 'Phone', render: (s) => s.phone ?? '—' },
              { key: 'adv', header: 'Prepaid Advance', num: true, render: (s) => <span className="font-semibold tabular text-cfo-green">{moneyCompact(s.ledger.prepaidAdvanceNgn, 'NGN')}</span> },
              { key: 'cred', header: 'Trade Creditor', num: true, render: (s) => <span className="font-semibold tabular text-cfo-orange">{moneyCompact(s.ledger.tradeCreditorNgn, 'NGN')}</span> },
              { key: 'deliv', header: 'Delivered (kg)', num: true, render: (s) => s.ledger.totalDeliveredKg.toFixed(0) },
              { key: 'util', header: 'Advance Utilised', num: true, render: (s) => s.ledger.totalAdvancesNetNgn.gt(0) ? pct(s.ledger.totalDeliveredNgn, s.ledger.totalAdvancesNetNgn, 0) : '—' },
              { key: 'status', header: 'Status', render: (s) => <span className={`cfo-pill ${s.isActive ? 'cfo-pill-green' : 'cfo-pill-slate'}`}>{s.isActive ? 'Active' : 'Inactive'}</span> },
              {
                key: 'actions', header: '', className: 'w-10',
                render: (s) => (
                  <div className="flex items-center justify-end gap-0.5">
                  <DocLink href={`/documents/supplier-ledger/${s.id}`} label="Open supplier ledger" />
                  <RecordActions
                    entity="supplier"
                    id={s.id}
                    reference={s.name}
                    status={s.isActive ? 'ACTIVE' : 'INACTIVE'}
                    active={s.isActive}
                    values={toFormValues('supplier', s)}
                  />
                  </div>
                ),
              },
            ]}
            rows={res.data}
            rowKey={(s) => s.id}
            onRowClickHref={(s) => `/suppliers/${s.id}`}
          />

          <Section title="Add Supplier / Buying Agent" description="Master record only. Legacy codes are preserved for ETL and statements.">
            <FormShell action={createSupplierAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Name"><TextInput name="name" required placeholder="e.g. Alhaji Musa Buying Agency" /></Field>
              <Field label="Contact name"><TextInput name="contactName" /></Field>
              <Field label="Phone"><TextInput name="phone" /></Field>
              <Field label="Email"><TextInput name="email" type="email" /></Field>
              <Field label="City"><TextInput name="city" /></Field>
              <Field label="State"><TextInput name="state" /></Field>
              <Field label="Bank name"><TextInput name="bankName" /></Field>
              <Field label="Account name"><TextInput name="bankAccountName" /></Field>
              <Field label="Account number"><TextInput name="bankAccountNumber" /></Field>
              <div className="flex items-end sm:col-span-2 lg:col-span-4">
                <SubmitButton><BsPersonPlus size={13} aria-hidden /> Create Supplier</SubmitButton>
              </div>
            </FormShell>
          </Section>
        </>
      )}
    </div>
  );
}
