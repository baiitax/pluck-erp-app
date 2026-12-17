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
import { moneyCompact, moneyNGN } from '@/lib/money';
import { getImprestBridge } from '@/services/imprest-engine';

export const metadata: Metadata = { title: 'Imprest & Petty Cash' };

const ENTRY_TYPES = ['FUNDING', 'WASTE_SALE_REPAYMENT', 'REPAYMENT_TO_OFFICE', 'ADJUSTMENT'] as const;

export default async function ImprestPage() {
  const session = await requirePermissionOrRedirect('imprest.read');
  const canCapture = sessionCan(session, 'imprest.capture');

  // Declared before the query closure: the bridge needs the same UTC day.
  const today = new Date().toISOString().slice(0, 10);

  const res = await runQuery(async () => {
    const [accounts, txns, banks, wasteSales, bridge] = await Promise.all([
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
      // The float's own arithmetic: cash in, cash back out, and every approved
      // general expense the purse paid for.
      getImprestBridge(new Date(`${today}T00:00:00.000Z`)),
    ]);
    return { accounts, txns, banks, wasteSales, bridge };
  }, 'Imprest');
  const b = res.ok ? res.data.bridge : null;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Treasury & Capital"
        title="Imprest & Petty Cash Accounts"
        description="Balance available = what the float was given, less what it handed back to the office, less the general expenses it paid. FUNDING puts cash in the custodian's hand; WASTE_SALE_REPAYMENT and REPAYMENT_TO_OFFICE take it back out."
      />
      {!res.ok || !b ? (
        <DataUnavailable message="Imprest accounts could not be loaded." detail={res.ok ? 'Bridge unavailable' : res.error} />
      ) : (
        <>
          {/* The bridge: disbursed -> repaid -> expenses -> available */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <article className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">Disbursed to the float</p>
              <p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{moneyCompact(b.disbursedNgn, 'NGN')}</p>
              <p className="text-[10.5px] text-cfo-muted">FUNDING — cash withdrawn into the custodian&apos;s hand</p>
            </article>
            <article className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">Repaid to the office</p>
              <p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{moneyCompact(b.repaidNgn, 'NGN')}</p>
              <p className="text-[10.5px] text-cfo-muted">Waste-sale repayments and cash returned</p>
            </article>
            <article className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">General expenses paid</p>
              <p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{moneyCompact(b.expensesNgn, 'NGN')}</p>
              <p className="text-[10.5px] text-cfo-muted">
                {b.expenseCount.toLocaleString('en-GB')} approved expenses
                {b.firstExpense && b.lastExpense ? ` · ${b.firstExpense} → ${b.lastExpense}` : ''}
              </p>
            </article>
            <article className={`cfo-card cfo-card-pad ${b.overspent ? 'ring-2 ring-cfo-red/30' : ''}`}>
              <p className="cfo-kpi-label">Balance available</p>
              <p className={`mt-1 text-[20px] font-bold tabular ${b.overspent ? 'cfo-variance-neg' : 'text-cfo-ink'}`}>
                {moneyCompact(b.availableNgn, 'NGN')}
              </p>
              <p className={`text-[10.5px] ${b.overspent ? 'font-semibold text-cfo-red' : 'text-cfo-muted'}`}>
                {b.overspent
                  ? `Float overspent — expenses exceed cash by ${moneyNGN(b.availableNgn.abs(), { code: false })}`
                  : `Disbursed${b.adjustmentNgn && !b.adjustmentNgn.isZero() ? ' + adjustment' : ''} − repaid − expenses · ${b.utilisedPct}% of the float used`}
              </p>
            </article>
          </div>

          <p className="text-[11px] leading-relaxed text-cfo-muted">
            <strong className="text-cfo-ink">Balance available</strong> = {moneyNGN(b.disbursedNgn, { code: false })} disbursed
            {b.adjustmentNgn && !b.adjustmentNgn.isZero() ? <> {b.adjustmentNgn.gt(0) ? '+' : '−'} {moneyNGN(b.adjustmentNgn.abs(), { code: false })} adjustment</> : null}
            − {moneyNGN(b.repaidNgn, { code: false })} repaid − {moneyNGN(b.expensesNgn, { code: false })} general expenses =
            <strong className={b.overspent ? ' cfo-variance-neg' : ''}>
              {' '}{b.overspent ? '−' : ''}{moneyNGN(b.availableNgn.abs(), { code: false })}
            </strong>{' '}
            as at {b.asOf}. Every approved expense is charged to the float, director drawings included: the legacy
            ledger never recorded which purse paid a given expense, so nothing is attributed by guess. A negative figure
            is a real answer, not an error — it means the float paid out more than it received and the shortfall was
            funded from somewhere the petty-cash sheet does not name.
          </p>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {res.data.bridge.accounts.map((a) => (
              <article key={a.code} className="cfo-card cfo-card-pad">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="text-[12px] font-bold text-cfo-ink">{a.code} · {a.custodian}</p>
                    <p className="text-[11px] text-cfo-muted">{a.location} · ceiling {moneyCompact(a.floatCeilingNgn, 'NGN')}</p>
                  </div>
                  <span className={`cfo-pill ${a.status === 'ACTIVE' ? 'cfo-pill-green' : 'cfo-pill-slate'}`}>{a.status}</span>
                </div>
                <p className="mt-3 text-[20px] font-bold tabular text-cfo-ink">{moneyCompact(a.cashWithCustodianNgn, 'NGN')}</p>
                <p className="text-[10.5px] text-cfo-muted">
                  Net cash drawn · {moneyNGN(a.disbursedNgn, { code: false })} funded − {moneyNGN(a.repaidNgn, { code: false })} repaid
                  {a.lastMovement ? ` · last movement ${a.lastMovement}` : ''}
                </p>
                <p className="mt-2 text-[10.5px] text-cfo-muted">
                  Expenses are charged at the float level — they carry no custodian.
                </p>
              </article>
            ))}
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
