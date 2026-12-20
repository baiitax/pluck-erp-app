import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import RecordActions from '@/components/ui/RecordActions';
import { toFormValues } from '@/lib/crud/spec';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Kpi from '@/components/ui/Kpi';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createBankClosingAction } from '@/actions/treasury';
import CreateBankAccountDrawer from '@/components/treasury/CreateBankAccountDrawer';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyCompact, moneyNGN, moneyUSD } from '@/lib/money';
import { bankLiquiditySnapshot } from '@/lib/bank-liquidity-snapshot';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Bank Accounts' };

export default async function BanksPage() {
  const session = await requirePermissionOrRedirect('banks.read');
  const canWrite = sessionCan(session, 'banks.write');

  const asOf = new Date();
  asOf.setUTCHours(0, 0, 0, 0);
  const res = await runQuery(async () => {
    const [accounts, fx] = await Promise.all([
      db.bankAccount.findMany({
        orderBy: [{ currency: 'asc' }, { bankName: 'asc' }],
        select: {
          id: true, bankName: true, accountName: true, accountNumber: true, currency: true, swiftCode: true, sortCode: true, intermediaryBank: true, isActive: true, notes: true,
          closingBalances: { where: { weekEnding: { lte: asOf } }, orderBy: { weekEnding: 'desc' }, take: 8, select: { id: true, weekEnding: true, closingBalance: true } },
        },
      }),
      db.fxRate.findFirst({ where: { effectiveDate: { lte: asOf } }, orderBy: { effectiveDate: 'desc' }, select: { rateNgnPerUsd: true, effectiveDate: true } }),
    ]);
    return { accounts, fx };
  }, 'Banks');

  const snapshot = res.ok ? bankLiquiditySnapshot(
    res.data.accounts.map((b) => ({ currency: b.currency, closingBalance: b.closingBalances[0]?.closingBalance.toString() ?? null })),
    res.data.fx?.rateNgnPerUsd.toString() ?? null,
  ) : null;
  const today = new Date().toISOString().slice(0, 10);
  const weekEnd = today;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Treasury & Capital"
        title="Bank Accounts & Weekly Closings"
        description="NGN and USD accounts. Recorded closing checkpoints are displayed through today. They are not a bank reconciliation and may differ from other reporting cutoffs."
        actions={canWrite ? <CreateBankAccountDrawer /> : undefined}
      />
      {!res.ok ? (
        <DataUnavailable message="Bank accounts could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Kpi label="NGN Cash" value={snapshot?.ngn != null ? moneyCompact(snapshot.ngn, 'NGN') : 'Unavailable'} sub="Latest recorded account checkpoints; not a reconciled bank balance" />
            <Kpi label="USD Cash" value={snapshot?.usd != null ? moneyCompact(snapshot.usd, 'USD') : 'Unavailable'} sub={snapshot?.convertedUsd != null ? `NGN equivalent: ${moneyCompact(snapshot.convertedUsd, 'NGN')}` : 'Missing account checkpoint or valid FX rate'} />
            <Kpi label="Total Cash (NGN equiv.)" value={snapshot?.totalNgn != null ? moneyCompact(snapshot.totalNgn, 'NGN') : 'Unavailable'} sub="Unavailable if a closing balance or required FX rate is missing" />
          </div>

          <DataTable
            columns={[
              { key: 'bank', header: 'Bank', render: (b) => <span className="font-semibold">{b.bankName}</span> },
              { key: 'name', header: 'Account name', render: (b) => b.accountName },
              { key: 'no', header: 'Account no.', render: (b) => <span className="font-mono text-[11px]">{b.accountNumber}</span> },
              { key: 'ccy', header: 'Ccy', render: (b) => <span className={`cfo-pill ${b.currency === 'USD' ? 'cfo-pill-blue' : 'cfo-pill-slate'}`}>{b.currency}</span> },
              { key: 'swift', header: 'SWIFT', render: (b) => b.swiftCode ?? '—' },
              { key: 'bal', header: 'Latest closing', num: true, render: (b) => b.closingBalances[0] ? <Money value={b.closingBalances[0].closingBalance.toString()} currency={b.currency} className="font-bold" /> : 'Not recorded' },
              { key: 'asof', header: 'As of', render: (b) => b.closingBalances[0] ? b.closingBalances[0].weekEnding.toLocaleDateString('en-GB') : '—' },
              { key: 'status', header: 'Status', render: (b) => <span className={`cfo-pill ${b.isActive ? 'cfo-pill-green' : 'cfo-pill-slate'}`}>{b.isActive ? 'Active' : 'Inactive'}</span> },
              { key: 'reconcile', header: 'Accounting', render: (b) => (
                <span className="flex flex-wrap gap-1.5 text-[10.5px] font-semibold">
                  <Link href={`/accounting/reconciliation?bankAccountId=${b.id}`} className="rounded-md bg-[#0C8838]/10 px-2 py-0.5 text-[#0A6B2C] hover:bg-[#0C8838]/20">Reconcile / Feeds →</Link>
                </span>
              ) },
              { key: 'actions', header: '', className: 'w-10', render: (b) => (
                <RecordActions
                  entity="bankAccount"
                  id={b.id}
                  reference={`${b.bankName} · ${b.accountNumber}`}
                  status={b.isActive ? 'ACTIVE' : 'INACTIVE'}
                  active={b.isActive}
                  values={toFormValues('bankAccount', b)}
                />
              ) },
            ]}
            rows={res.data.accounts}
            rowKey={(b) => b.id}
          />

          {/* Recent weekly history */}
          <Section title="Recent Weekly Closing Balances">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {res.data.accounts.filter((b) => b.closingBalances.length > 0).map((b) => (
                <div key={b.id} className="rounded-lg border border-cfo-line bg-cfo-surface-2 p-3">
                  <p className="text-[12px] font-bold text-cfo-ink">{b.bankName} <span className="font-normal text-cfo-muted">· {b.currency}</span></p>
                  <ul className="mt-2 space-y-1 text-[11.5px]">
                    {b.closingBalances.slice(0, 5).map((c) => (
                      <li key={c.id} className="flex justify-between gap-2">
                        <span className="text-cfo-muted">{c.weekEnding.toLocaleDateString('en-GB')}</span>
                        <span className="tabular font-semibold">{b.currency === 'USD' ? moneyUSD(c.closingBalance, { code: false }) : moneyNGN(c.closingBalance, { code: false })}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </Section>

          {canWrite && (
            <Section title="Record Weekly Closing Balance" description="Upserts by bank account + week ending date — re-entering the same week overwrites it.">
              <FormShell action={createBankClosingAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Bank account">
                  <Select name="bankAccountId" required defaultValue=""><option value="" disabled>Select account…</option>{res.data.accounts.filter((b) => b.isActive).map((b) => <option key={b.id} value={b.id}>{b.bankName} ({b.currency}) · {b.accountNumber}</option>)}</Select>
                </Field>
                <Field label="Closing balance"><TextInput name="closingBalance" type="number" step="0.01" min="0" required /></Field>
                <Field label="Week ending"><TextInput name="weekEnding" type="date" defaultValue={weekEnd} required /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Save Closing</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
