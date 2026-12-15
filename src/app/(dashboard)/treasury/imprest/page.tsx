import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createImprestAction } from '@/actions/treasury';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyCompact } from '@/lib/money';

export const metadata: Metadata = { title: 'Imprest & Petty Cash' };

const ENTRY_TYPES = ['FUNDING', 'WASTE_SALE_REPAYMENT', 'REPAYMENT_TO_OFFICE', 'ADJUSTMENT'] as const;

export default async function ImprestPage() {
  const session = await requirePermissionOrRedirect('imprest.read');
  const canCapture = sessionCan(session, 'imprest.capture');

  const res = await runQuery(async () => {
    const [accounts, txns, banks, wasteSales] = await Promise.all([
      db.imprestAccount.findMany({
        orderBy: { accountCode: 'asc' },
        select: { id: true, accountCode: true, custodianName: true, location: true, floatCeilingNgn: true, status: true, custodian: { select: { fullName: true } }, transactions: { select: { entryType: true, amountNgn: true } } },
      }),
      db.imprestTransaction.findMany({
        orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
        take: 150,
        select: { id: true, transactionRef: true, entryType: true, amountNgn: true, transactionDate: true, description: true, imprestAccount: { select: { accountCode: true, custodianName: true } }, recordedBy: { select: { fullName: true } } },
      }),
      db.bankAccount.findMany({ where: { isActive: true, currency: 'NGN' }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, accountNumber: true } }),
      db.wasteSale.findMany({ orderBy: { saleDate: 'desc' }, take: 30, select: { id: true, salesRef: true, customerName: true, totalAmountNgn: true } }),
    ]);
    return { accounts, txns, banks, wasteSales };
  }, 'Imprest');
  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Treasury & Capital"
        title="Imprest & Petty Cash Accounts"
        description="Float accounts held by custodians across Kano and Lagos. FUNDING increases cash with the custodian; WASTE_SALE_REPAYMENT and REPAYMENT_TO_OFFICE reduce it as cash returns to the office."
      />
      {!res.ok ? (
        <DataUnavailable message="Imprest accounts could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {res.data.accounts.map((a) => {
              const balance = a.transactions.reduce((sum, t) => sum + Number(t.amountNgn.toString()), 0);
              return (
                <article key={a.id} className="cfo-card cfo-card-pad">
                  <div className="flex items-start justify-between">
                    <div>
                      <p className="text-[12px] font-bold text-cfo-ink">{a.accountCode} · {a.custodianName}</p>
                      <p className="text-[11px] text-cfo-muted">{a.location} · ceiling {moneyCompact(a.floatCeilingNgn, 'NGN')}</p>
                    </div>
                    <span className={`cfo-pill ${a.status === 'ACTIVE' ? 'cfo-pill-green' : 'cfo-pill-slate'}`}>{a.status}</span>
                  </div>
                  <p className="mt-3 text-[20px] font-bold tabular text-cfo-ink">{moneyCompact(balance, 'NGN')}</p>
                  <p className="text-[10.5px] text-cfo-muted">Current float balance</p>
                </article>
              );
            })}
          </div>

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (t) => <span className="font-mono text-[11px] font-semibold">{t.transactionRef}</span> },
              { key: 'date', header: 'Date', render: (t) => t.transactionDate.toLocaleDateString('en-GB') },
              { key: 'account', header: 'Account', render: (t) => `${t.imprestAccount?.accountCode ?? '—'} · ${t.imprestAccount?.custodianName ?? ''}` },
              { key: 'type', header: 'Entry type', render: (t) => <span className="cfo-pill cfo-pill-slate">{t.entryType.replaceAll('_', ' ')}</span> },
              { key: 'amount', header: 'Amount', num: true, render: (t) => <Money value={t.amountNgn} currency="NGN" className="font-bold" /> },
              { key: 'desc', header: 'Description', render: (t) => <span className="text-[11px] text-cfo-muted">{t.description ?? '—'}</span> },
              { key: 'by', header: 'Recorded by', render: (t) => t.recordedBy.fullName },
            ]}
            rows={res.data.txns}
            rowKey={(t) => t.id}
            empty="No imprest transactions recorded."
          />

          {canCapture && (
            <Section title="Record Imprest Movement" description="Negative amounts are allowed for repayments without a separate sign convention.">
              <FormShell action={createImprestAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Imprest account">
                  <Select name="imprestAccountId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.accounts.map((a) => <option key={a.id} value={a.id}>{a.accountCode} — {a.custodianName} ({a.location})</option>)}</Select>
                </Field>
                <Field label="Entry type">
                  <Select name="entryType" defaultValue="FUNDING">{ENTRY_TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Amount (NGN)"><TextInput name="amountNgn" type="number" step="0.01" required /></Field>
                <Field label="Transaction date"><TextInput name="transactionDate" type="date" defaultValue={today} required /></Field>
                <Field label="Bank account (optional)">
                  <Select name="bankAccountId" defaultValue=""><option value="">—</option>{res.data.banks.map((b) => <option key={b.id} value={b.id}>{b.bankName} · {b.accountNumber}</option>)}</Select>
                </Field>
                <Field label="Description"><TextArea name="description" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Entry</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
