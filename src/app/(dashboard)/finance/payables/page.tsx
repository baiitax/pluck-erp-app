import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPlusCircle, BsFileEarmarkPdf } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createPayableAction, settlePayableAction } from '@/actions/treasury';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyCompact, moneyNGN } from '@/lib/money';
import { computePayableLedger } from '@/services/receivables-payables-engine';

export const metadata: Metadata = { title: 'Corporate Payables' };

export default async function PayablesPage() {
  const session = await requirePermissionOrRedirect('payables.read');
  const canWrite = sessionCan(session, 'payables.write');
  const canSettle = sessionCan(session, 'settlements.capture');

  const res = await runQuery(async () => {
    const [payables, banks] = await Promise.all([
      db.corporatePayable.findMany({
        orderBy: [{ status: 'asc' }, { dueDate: 'asc' }],
        select: {
          id: true, payableRef: true, creditorName: true, description: true, principalNgn: true, markupNgn: true, dueDate: true, status: true, createdAt: true,
          settlements: { orderBy: { settlementDate: 'desc' }, select: { id: true, settlementRef: true, amountNgn: true, settlementDate: true, bankAccount: { select: { bankName: true } } } },
        },
      }),
      db.bankAccount.findMany({ where: { isActive: true, currency: 'NGN' }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, accountNumber: true } }),
    ]);
    return { payables, banks };
  }, 'Payables');
  const today = new Date().toISOString().slice(0, 10);

  // One definition of outstanding for the cards, the row headers and the
  // ledger PDF: obligation (principal + markup) less settlements dated to
  // today, floored at zero, cancelled and written-off excluded. The old cards
  // were read from a view that summed every settlement ever posted, and the
  // third card added up principal + markup across ALL payables — settled ones
  // included — so it read as an accumulated ₦1.9 bn beside ₦55 m outstanding.
  const ledger = res.ok
    ? computePayableLedger(
        res.data.payables.map((p) => ({
          id: p.id,
          payableRef: p.payableRef,
          creditorName: p.creditorName,
          principalNgn: p.principalNgn.toString(),
          markupNgn: p.markupNgn.toString(),
          dueDate: p.dueDate,
          status: p.status,
          settlements: p.settlements.map((s) => ({ amountNgn: s.amountNgn.toString(), settlementDate: s.settlementDate })),
        })),
        new Date(`${today}T23:59:59.999Z`),
      )
    : null;
  const lineByRef = new Map(ledger ? ledger.lines.map((line) => [line.payableRef, line]) : []);
  const openFacilities = ledger?.openCount ?? 0;
  const overdueOutstanding = ledger
    ? ledger.lines.reduce(
        (sum, line) =>
          line.live && line.outstandingNgn.gt(0) && line.dueDate && line.dueDate.getTime() < Date.parse(`${today}T00:00:00Z`)
            ? sum.plus(line.outstandingNgn)
            : sum,
        ledger.outstandingNgn.minus(ledger.outstandingNgn),
      )
    : null;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Finance & Governance"
        title="Corporate Payables & Sukuk-like Facilities"
        description="Structured creditor obligations with principal plus contractual markup. Settlement tracks OUTSTANDING → PARTIALLY_SETTLED → SETTLED; over-settlement is blocked server-side. Only the outstanding balance is deducted in the enterprise valuation — settled obligations are already out of it."
              actions={
          <Link
            href="/documents/payable-ledger/all"
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50"
          >
            <BsFileEarmarkPdf size={13} aria-hidden /> Payable ledger PDF
          </Link>
        }
/>
      {!res.ok ? (
        <DataUnavailable message="Corporate payables could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">Total Outstanding</p>
              <p className="mt-1 text-[20px] font-bold tabular text-cfo-orange">{moneyCompact(ledger?.outstandingNgn ?? 0, 'NGN')}</p>
              <p className="mt-1 text-[10.5px] text-cfo-muted">Owed now: obligation less settlements to {today}</p>
            </div>
            <div className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">Open Facilities</p>
              <p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{openFacilities}</p>
              <p className="mt-1 text-[10.5px] text-cfo-muted">Payables still carrying a balance</p>
            </div>
            <div className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">Overdue Outstanding</p>
              <p className="mt-1 text-[20px] font-bold tabular text-cfo-ink">{moneyCompact(overdueOutstanding ?? 0, 'NGN')}</p>
              <p className="mt-1 text-[10.5px] text-cfo-muted">Outstanding past its due date</p>
            </div>
          </div>

          <div className="space-y-4">
            {res.data.payables.map((p) => {
              const outstanding = lineByRef.get(p.payableRef)?.outstandingNgn ?? p.principalNgn.plus(p.markupNgn);
              return (
                <article key={p.id} className="cfo-card p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[13px] font-bold text-cfo-ink">{p.payableRef} · {p.creditorName}</p>
                      <p className="text-[11.5px] text-cfo-muted">{p.description ?? '—'}{p.dueDate ? ` · due ${p.dueDate.toLocaleDateString('en-GB')}` : ''}</p>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="text-right">
                        <p className="text-[10px] font-bold uppercase tracking-wide text-cfo-muted">Outstanding</p>
                        <p className="text-[15px] font-bold tabular text-cfo-orange">{moneyNGN(outstanding)}</p>
                      </div>
                      <Pill status={p.status} />
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-3 text-[11.5px] sm:grid-cols-4">
                    <p><span className="text-cfo-muted">Principal:</span> <b className="tabular">{moneyNGN(p.principalNgn)}</b></p>
                    <p><span className="text-cfo-muted">Markup:</span> <b className="tabular">{moneyNGN(p.markupNgn)}</b></p>
                    <p><span className="text-cfo-muted">Settled:</span> <b className="tabular">{moneyNGN(p.settlements.reduce((s, x) => s + Number(x.amountNgn.toString()), 0))}</b></p>
                    <p><span className="text-cfo-muted">Installments:</span> <b>{p.settlements.length}</b></p>
                  </div>
                  {p.settlements.length > 0 && (
                    <ul className="mt-2 space-y-1 border-t border-cfo-line pt-2 text-[11px] text-cfo-muted">
                      {p.settlements.map((s) => (
                        <li key={s.id} className="flex justify-between gap-3">
                          <span className="font-mono">{s.settlementRef} · {s.settlementDate.toLocaleDateString('en-GB')} · {s.bankAccount.bankName}</span>
                          <span className="tabular font-semibold text-cfo-ink">{moneyNGN(s.amountNgn)}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {canSettle && (p.status === 'OUTSTANDING' || p.status === 'PARTIALLY_SETTLED') && (
                    <div className="mt-3 border-t border-cfo-line pt-3">
                      <FormShell action={settlePayableAction} className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2 lg:grid-cols-5">
                        <input type="hidden" name="corporatePayableId" value={p.id} />
                        <Field label="Bank account">
                          <Select name="bankAccountId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.banks.map((b) => <option key={b.id} value={b.id}>{b.bankName} · {b.accountNumber}</option>)}</Select>
                        </Field>
                        <Field label="Amount (NGN)"><TextInput name="amountNgn" type="number" step="0.01" min="0.01" required /></Field>
                        <Field label="Settlement date"><TextInput name="settlementDate" type="date" defaultValue={today} required /></Field>
                        <Field label="Notes"><TextArea name="notes" /></Field>
                        <div><SubmitButton variant="success">Record Settlement</SubmitButton></div>
                      </FormShell>
                    </div>
                  )}
                </article>
              );
            })}
          </div>

          {canWrite && (
            <Section title="Add Corporate Payable" description="Principal plus markup forms the full obligation; settlement cannot exceed it.">
              <FormShell action={createPayableAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Creditor name"><TextInput name="creditorName" required /></Field>
                <Field label="Description"><TextInput name="description" /></Field>
                <Field label="Principal (NGN)"><TextInput name="principalNgn" type="number" step="0.01" min="0" required /></Field>
                <Field label="Markup (NGN)"><TextInput name="markupNgn" type="number" step="0.01" min="0" defaultValue="0" /></Field>
                <Field label="Due date (optional)"><TextInput name="dueDate" type="date" /></Field>
                <Field label="Notes"><TextArea name="notes" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Create Payable</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
