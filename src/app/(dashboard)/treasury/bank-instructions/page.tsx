import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPlusCircle } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Section from '@/components/ui/Section';
import Money from '@/components/ui/Money';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createBankInstructionAction, decideBankInstructionAction, advanceBankInstructionAction } from '@/actions/treasury';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Bank Instructions' };

const TYPES = ['INTERNAL_TRANSFER', 'SUPPLIER_PAYMENT', 'CUSTOMER_REFUND', 'PAYABLE_SETTLEMENT', 'IMPREST_FUNDING', 'FX_PURCHASE', 'CASH_WITHDRAWAL', 'OTHER'] as const;

export default async function BankInstructionsPage() {
  const session = await requirePermissionOrRedirect('instructions.read');
  const canCreate = sessionCan(session, 'instructions.create');
  const canApprove = sessionCan(session, 'instructions.approve');

  const res = await runQuery(async () => {
    const [instructions, banks, fx] = await Promise.all([
      db.bankInstruction.findMany({
        orderBy: [{ createdAt: 'desc' }],
        take: 150,
        select: {
          id: true, instructionRef: true, instructionType: true, beneficiaryName: true, beneficiaryBank: true, beneficiaryAccount: true,
          amount: true, currency: true, fxRate: true, purpose: true, status: true, createdAt: true, processedAt: true, createdById: true,
          sourceBank: { select: { bankName: true, accountNumber: true } },
          createdBy: { select: { fullName: true } },
          approvedBy: { select: { fullName: true } },
        },
      }),
      db.bankAccount.findMany({ where: { isActive: true }, orderBy: { bankName: 'asc' }, select: { id: true, bankName: true, currency: true, accountNumber: true } }),
      db.fxRate.findFirst({ orderBy: { effectiveDate: 'desc' }, select: { rateNgnPerUsd: true } }),
    ]);
    return { instructions, banks, fx };
  }, 'BankInstructions');
  const today = new Date().toISOString().slice(0, 10);
  const fxLatest = res.ok ? res.data.fx?.rateNgnPerUsd.toString() ?? '' : '';

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Treasury & Capital"
        title="Bank Instructions Register"
        description="Payment instruction lifecycle: PENDING → APPROVED → SENT → PROCESSED → COMPLETED. Each printed instruction carries dual-director signature blocks; the ID column links to the A4 letterhead view."
      />
      {!res.ok ? (
        <DataUnavailable message="Bank instructions could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <table className="cfo-table">
              <thead>
                <tr><th>Ref</th><th>Date</th><th>Type</th><th>Beneficiary</th><th>Source bank</th><th className="text-right">Amount</th><th>Status</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {res.data.instructions.length === 0 && <tr><td colSpan={8} className="py-8 text-center text-[12px] text-cfo-muted">No bank instructions yet.</td></tr>}
                {res.data.instructions.map((i) => (
                  <tr key={i.id}>
                    <td><Link href={`/treasury/bank-instructions/${i.id}/print`} target="_blank" className="font-mono text-[11px] font-semibold text-cfo-blue hover:underline">{i.instructionRef} ↗</Link></td>
                    <td>{i.createdAt.toLocaleDateString('en-GB')}</td>
                    <td><span className="cfo-pill cfo-pill-slate">{i.instructionType.replaceAll('_', ' ')}</span></td>
                    <td>{i.beneficiaryName}<span className="block text-[10.5px] text-cfo-muted">{[i.beneficiaryBank, i.beneficiaryAccount].filter(Boolean).join(' · ')}</span></td>
                    <td className="text-[11px]">{i.sourceBank ? `${i.sourceBank.bankName}` : '—'}</td>
                    <td className="cfo-num"><Money value={i.amount} currency={i.currency as 'NGN' | 'USD'} className="font-bold" /></td>
                    <td><Pill status={i.status} /></td>
                    <td>
                      <div className="flex flex-wrap gap-1.5">
                        {i.status === 'PENDING' && canApprove && <DecisionForm action={decideBankInstructionAction} id={i.id} approveValue="APPROVE" rejectValue="REJECT" selfCaptured={i.createdById === session.userId} />}
                        {i.status === 'APPROVED' && canApprove && <DecisionForm action={advanceBankInstructionAction} id={i.id} name="next" approveValue="SENT" approveLabel="Mark Sent" />}
                        {i.status === 'SENT' && canApprove && <DecisionForm action={advanceBankInstructionAction} id={i.id} name="next" approveValue="PROCESSED" approveLabel="Processed" />}
                        {i.status === 'PROCESSED' && canApprove && <DecisionForm action={advanceBankInstructionAction} id={i.id} name="next" approveValue="COMPLETED" approveLabel="Completed" />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {canCreate && (
            <Section title="Create Bank Instruction" description="Entered PENDING. Printing and approval are separate authority events.">
              <FormShell action={createBankInstructionAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Source bank account">
                  <Select name="sourceBankId" required defaultValue=""><option value="" disabled>Select…</option>{res.data.banks.map((b) => <option key={b.id} value={b.id}>{b.bankName} ({b.currency}) · {b.accountNumber}</option>)}</Select>
                </Field>
                <Field label="Instruction type">
                  <Select name="instructionType" defaultValue="SUPPLIER_PAYMENT">{TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Beneficiary name"><TextInput name="beneficiaryName" required /></Field>
                <Field label="Beneficiary account"><TextInput name="beneficiaryAccount" /></Field>
                <Field label="Beneficiary bank"><TextInput name="beneficiaryBank" /></Field>
                <Field label="Amount"><TextInput name="amount" type="number" step="0.01" min="0.01" required /></Field>
                <Field label="Currency"><Select name="currency" defaultValue="NGN"><option value="NGN">NGN</option><option value="USD">USD</option></Select></Field>
                <Field label="FX rate (optional)" hint={fxLatest ? `Latest: ₦${Number(fxLatest).toLocaleString()}` : undefined}><TextInput name="fxRate" type="number" step="0.0001" min="0" defaultValue={fxLatest || undefined} /></Field>
                <Field label="Purpose"><TextArea name="purpose" placeholder="e.g. Q4 cleaning factory expenses settlement" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Create Instruction</SubmitButton></div>
              </FormShell>
            </Section>
          )}
        </>
      )}
    </div>
  );
}
