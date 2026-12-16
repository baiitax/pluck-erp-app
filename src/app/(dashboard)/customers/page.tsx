import type { Metadata } from 'next';
import { BsPersonPlus } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import RecordActions from '@/components/ui/RecordActions';
import { toFormValues } from '@/lib/crud/spec';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createCustomerAction } from '@/actions/sales';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { getOpenReceivablesByCustomer } from '@/lib/queries/customers';
import { moneyCompact } from '@/lib/money';

export const metadata: Metadata = { title: 'Customers' };

async function getPageData() {
  const [customers, aging] = await Promise.all([
    db.customer.findMany({
      orderBy: { buyerName: 'asc' },
      select: {
        id: true, buyerName: true, companyName: true, country: true, city: true, state: true, phone: true, email: true, isActive: true,
        addressLine1: true, addressLine2: true, notes: true,
        _count: { select: { purchaseOrders: true, dispatches: true } },
      },
    }),
    getOpenReceivablesByCustomer(),
  ]);
  return { customers, aging };
}

export default async function CustomersPage() {
  await requirePermissionOrRedirect('po.read');
  const res = await runQuery(getPageData, 'Customers');
  const receivablesByCustomer = new Map<string, Array<{ currency: 'NGN' | 'USD'; outstanding: string }>>();
  if (res.ok) {
    for (const a of res.data.aging) {
      const list = receivablesByCustomer.get(a.customerId) ?? [];
      list.push({ currency: a.currency, outstanding: a.outstanding.toString() });
      receivablesByCustomer.set(a.customerId, list);
    }
  }

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Customer Master & Receivables"
        description="Export buyers and domestic customers. Open receivable balances are computed from approved purchase orders less receipts; click through for the aging statement."
      />
      {!res.ok ? (
        <DataUnavailable message="Customer master could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'buyer', header: 'Buyer', render: (c) => c.buyerName },
              { key: 'company', header: 'Company', render: (c) => c.companyName ?? '—' },
              { key: 'country', header: 'Country', render: (c) => [c.city, c.country].filter(Boolean).join(', ') },
              { key: 'phone', header: 'Phone', render: (c) => c.phone ?? '—' },
              { key: 'email', header: 'Email', render: (c) => c.email ?? '—' },
              { key: 'pos', header: 'POs', num: true, render: (c) => c._count.purchaseOrders },
              { key: 'disp', header: 'Dispatches', num: true, render: (c) => c._count.dispatches },
              { key: 'actions', header: '', className: 'w-10', render: (c) => (
                <RecordActions
                  entity="customer"
                  id={c.id}
                  reference={c.buyerName}
                  status={c.isActive ? 'ACTIVE' : 'INACTIVE'}
                  active={c.isActive}
                  values={toFormValues('customer', c)}
                />
              ) },
              { key: 'outstanding', header: 'Open receivable', num: true, render: (c) => {
                const list = receivablesByCustomer.get(c.id);
                if (!list || list.length === 0) return <span className="text-cfo-muted">—</span>;
                return <span className="font-semibold text-cfo-orange">{list.map((r) => r.currency === 'USD' ? `USD ${Number(r.outstanding).toLocaleString('en-US', { maximumFractionDigits: 0 })}` : moneyCompact(r.outstanding, 'NGN')).join(' + ')}</span>;
              } },
              { key: 'status', header: 'Status', render: (c) => <span className={`cfo-pill ${c.isActive ? 'cfo-pill-green' : 'cfo-pill-slate'}`}>{c.isActive ? 'Active' : 'Inactive'}</span> },
            ]}
            rows={res.data.customers}
            rowKey={(c) => c.id}
            onRowClickHref={(c) => `/customers/${c.id}`}
            empty="No customers recorded."
          />

          <Section title="Add Customer" description="Buyer master — used on POs, dispatches, waybills and the export ledger.">
            <FormShell action={createCustomerAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Buyer name"><TextInput name="buyerName" required /></Field>
              <Field label="Company"><TextInput name="companyName" /></Field>
              <Field label="Email"><TextInput name="email" type="email" /></Field>
              <Field label="Phone"><TextInput name="phone" /></Field>
              <Field label="Address"><TextInput name="addressLine1" /></Field>
              <Field label="City"><TextInput name="city" /></Field>
              <Field label="Country"><TextInput name="country" /></Field>
              <div className="flex items-end"><SubmitButton><BsPersonPlus size={13} aria-hidden /> Create Customer</SubmitButton></div>
            </FormShell>
          </Section>
        </>
      )}
    </div>
  );
}
