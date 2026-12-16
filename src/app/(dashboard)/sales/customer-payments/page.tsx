import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import RecordActions from '@/components/ui/RecordActions';
import { toFormValues } from '@/lib/crud/spec';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createCustomerPaymentAction } from '@/actions/sales';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Customer Payments' };

async function getPageData() {
  const [payments, allPos, banks, latestFx] = await Promise.all([
    db.customerPayment.findMany({
      orderBy: [{ receiptDate: 'desc' }, { createdAt: 'desc' }],
      take: 150,
      select: {
        id: true, paymentRef: true, receiptDate: true, amount: true, currency: true, fxRateAtReceipt: true, bankReference: true, notes: true,
        purchaseOrder: { select: { poNumber: true, currency: true, totalAmount: true, customer: { select: { buyerName: true } } } },
        bankAccount: { select: { bankName: true } },
        recordedBy: { select: { fullName: true } },
      },
    }),
    // Open POs are those with money still owed, computed from the receipts
    // themselves. `payment_status` is a cached flag and cannot be trusted to
    // decide what is still receivable — it is set when a receipt posts, and a
    // PO part-settled by an import or reversed receipt can carry the wrong one.
    db.purchaseOrder.findMany({
      where: { status: { in: ['APPROVED', 'COMPLETED'] } },
      orderBy: { poDate: 'desc' },
      select: {
        id: true, poNumber: true, currency: true, totalAmount: true, paymentStatus: true,
        customer: { select: { buyerName: true } },
        customerPayments: { select: { amount: true, currency: true, fxRateAtReceipt: true } },
      },
    }),
    db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, currency: true, accountNumber: true } }),
    db.fxRate.findFirst({ orderBy: { effectiveDate: 'desc' }, select: { rateNgnPerUsd: true, effectiveDate: true } }),
  ]);
  const openPos = allPos.filter((po) => {
    let paid = 0;
    for (const p of po.customerPayments) {
      const amt = Number(p.amount.toString());
      if (p.currency === po.currency) { paid += amt; continue; }
      const fx = Number(p.fxRateAtReceipt.toString());
      if (!Number.isFinite(fx) || fx <= 0) continue;
      paid += po.currency === 'USD' ? amt / fx : amt * fx;
    }
    return Number(po.totalAmount.toString()) - paid > 0.005;
  }).map(({ customerPayments: _omit, ...po }) => po);
  return { payments, openPos, banks, latestFx };
}

export default async function CustomerPaymentsPage() {
  const session = await requireFinanceOrRedirect();
  const canCapture = sessionCan(session, 'payments.capture');
  const res = await runQuery(getPageData, 'CustomerPayments');
  const today = new Date().toISOString().slice(0, 10);
  const fx = res.ok ? res.data.latestFx?.rateNgnPerUsd.toString() ?? '' : '';

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Sales & Export"
        title="Customer Receipts"
        description="Receipts post against an approved PO, update payment status (UNPAID → PARTIALLY_PAID → PAID) and store the receipt FX rate. Realized FX gain or loss is not yet calculated."
      />
      {!res.ok ? (
        <DataUnavailable message="Customer payments could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Receipt', render: (p) => <span className="font-mono text-[11px] font-semibold">{p.paymentRef}</span> },
              { key: 'date', header: 'Date', render: (p) => p.receiptDate.toLocaleDateString('en-GB') },
              { key: 'po', header: 'PO', render: (p) => <span className="font-mono text-[11px]">{p.purchaseOrder.poNumber}</span> },
              { key: 'customer', header: 'Customer', render: (p) => p.purchaseOrder.customer.buyerName },
              { key: 'amount', header: 'Amount', num: true, render: (p) => <Money value={p.amount} currency={p.currency} className="font-bold" /> },
              { key: 'fx', header: 'FX at receipt', num: true, render: (p) => p.currency === 'USD' ? `₦${p.fxRateAtReceipt.toFixed(4)}` : '—' },
              { key: 'bank', header: 'Bank', render: (p) => p.bankAccount.bankName },
              { key: 'ref2', header: 'Bank ref', render: (p) => <span className="text-[11px] text-cfo-muted">{p.bankReference ?? '—'}</span> },
              { key: 'by', header: 'Recorded by', render: (p) => p.recordedBy.fullName },
              { key: 'actions', header: '', className: 'w-10', render: (p) => (
                <RecordActions
                  entity="customerPayment"
                  id={p.id}
                  reference={p.paymentRef}
                  status="POSTED"
                  values={toFormValues('customerPayment', p)}
                />
              ) },
            ]}
            rows={res.data.payments}
            rowKey={(p) => p.id}
            empty="No customer receipts recorded."
          />

          {canCapture && (
            <Section title="Record Receipt" description="Overpayments are rejected. The receipt, PO and bank currencies must match.">
              <FormShell action={createCustomerPaymentAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Purchase order">
                  <Select name="purchaseOrderId" required defaultValue="">
                    <option value="" disabled>Select open PO…</option>
                    {res.data.openPos.map((p) => (
                      <option key={p.id} value={p.id}>{p.poNumber} · {p.customer.buyerName} · {p.currency} {p.totalAmount.toFixed(2)} ({p.paymentStatus})</option>
                    ))}
                  </Select>
                </Field>
                <Field label="Receiving bank">
                  <Select name="bankAccountId" required defaultValue="">
                    <option value="" disabled>Select bank…</option>
                    {res.data.banks.map((b) => <option key={b.id} value={b.id}>{b.bankName} ({b.currency}) · {b.accountNumber}</option>)}
                  </Select>
                </Field>
                <Field label="Amount"><TextInput name="amount" type="number" step="0.01" min="0.01" required /></Field>
                <Field label="Currency">
                  <Select name="currency" defaultValue="NGN"><option value="NGN">NGN</option><option value="USD">USD</option></Select>
                </Field>
                <Field label="FX rate at receipt (NGN/USD)" hint={fx ? `Latest closing: ₦${Number(fx).toLocaleString()}` : undefined}>
                  <TextInput name="fxRateAtReceipt" type="number" step="0.0001" min="1" defaultValue={fx || undefined} required />
                </Field>
                <Field label="Receipt date"><TextInput name="receiptDate" type="date" defaultValue={today} required /></Field>
                <Field label="Bank reference"><TextInput name="bankReference" /></Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Receipt</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
