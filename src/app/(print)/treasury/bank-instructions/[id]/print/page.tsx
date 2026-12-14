import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PrintToolbar from '@/components/ui/PrintToolbar';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyInCurrency } from '@/lib/money';

export const metadata: Metadata = { title: 'Bank Instruction Letter' };

export default async function BankInstructionPrintPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePermissionOrRedirect('instructions.read');
  const { id } = await params;

  const res = await runQuery(
    () => db.bankInstruction.findUnique({
      where: { id },
      select: {
        instructionRef: true, instructionType: true, beneficiaryName: true, beneficiaryAccount: true, beneficiaryBank: true,
        amount: true, currency: true, fxRate: true, purpose: true, status: true, createdAt: true, processedAt: true,
        sourceBank: { select: { bankName: true, accountName: true, accountNumber: true, swiftCode: true, sortCode: true } },
        createdBy: { select: { fullName: true, role: true } },
        approvedBy: { select: { fullName: true, role: true } },
      },
    }),
    'BankInstructionPrint',
  );
  if (!res.ok) return <DataUnavailable message="Bank instruction could not be loaded." detail={res.error} />;
  if (!res.data) notFound();
  const i = res.data;

  return (
    <>
      <PrintToolbar backHref="/treasury/bank-instructions" backLabel="Instructions" title={`Instruction ${i.instructionRef}`} />
      <article className="cfo-card bg-white p-8 print:border-0 print:p-0 print:shadow-none">
        {/* Formal letterhead */}
        <header className="border-b-4 border-cfo-navy pb-4 text-center">
          <p className="text-[10px] font-bold uppercase tracking-[0.28em] text-cfo-muted">Pluck Agro Allied Limited</p>
          <h1 className="mt-1 text-[22px] font-bold tracking-tight text-cfo-navy">PAYMENT INSTRUCTION LETTER</h1>
          <p className="mt-0.5 text-[11px] text-cfo-muted">Gum Arabic Processing &amp; Commodity Export · Kano Head Office · Lagos Port Operations</p>
        </header>

        <div className="mt-4 flex items-start justify-between text-[12px]">
          <div>
            <p className="text-cfo-muted">To: <b className="text-cfo-ink">{i.sourceBank?.bankName ?? '—'}</b></p>
            <p className="text-cfo-muted">Branch / Sort code: <b className="text-cfo-ink">{i.sourceBank?.sortCode ?? '—'}</b></p>
            <p className="text-cfo-muted">SWIFT: <b className="text-cfo-ink">{i.sourceBank?.swiftCode ?? '—'}</b></p>
          </div>
          <div className="text-right">
            <p className="font-mono text-[15px] font-bold text-cfo-navy">{i.instructionRef}</p>
            <p className="text-cfo-muted">Date: <b className="text-cfo-ink">{i.createdAt.toLocaleDateString('en-GB')}</b></p>
            <p className="text-cfo-muted">Status: <b className="text-cfo-ink">{i.status.replaceAll('_', ' ')}</b></p>
          </div>
        </div>

        <p className="mt-6 text-[13px] leading-relaxed text-cfo-ink">
          Dear Sir/Madam, please debit the account below and make payment as instructed. This letter constitutes formal,
          irrevocable authority from the Directors of Pluck Agro Allied Limited.
        </p>

        <table className="cfo-table mt-5">
          <tbody>
            <tr><th className="w-52">Debit Account Name</th><td className="font-semibold">{i.sourceBank?.accountName ?? '—'}</td></tr>
            <tr><th>Debit Account Number</th><td className="font-mono font-bold">{i.sourceBank?.accountNumber ?? '—'}</td></tr>
            <tr><th>Instruction Type</th><td>{i.instructionType.replaceAll('_', ' ')}</td></tr>
            <tr><th>Beneficiary Name</th><td className="font-semibold">{i.beneficiaryName}</td></tr>
            <tr><th>Beneficiary Bank</th><td>{i.beneficiaryBank ?? '—'}</td></tr>
            <tr><th>Beneficiary Account</th><td className="font-mono">{i.beneficiaryAccount ?? '—'}</td></tr>
            <tr><th>Amount</th><td className="text-[15px] font-bold">{moneyInCurrency(i.amount, i.currency as 'NGN' | 'USD')}</td></tr>
            {i.currency === 'USD' && <tr><th>FX Rate (NGN/USD)</th><td>₦{Number(i.fxRate?.toString() ?? 0).toLocaleString()}</td></tr>}
            <tr><th>Purpose / Narration</th><td>{i.purpose ?? '—'}</td></tr>
          </tbody>
        </table>

        <p className="mt-5 text-[12px] leading-relaxed text-cfo-ink">
          Kindly debit our account on presentation of this instruction and confirm execution by return.
        </p>

        {/* Dual-director signatures */}
        <section className="mt-12 grid grid-cols-2 gap-10 text-[11px]">
          {[
            { role: 'Director — Authorised Signatory', name: i.createdBy.fullName },
            { role: 'Director / CFO — Authorised Signatory', name: i.approvedBy?.fullName ?? '________________' },
          ].map((sig, idx) => (
            <div key={idx}>
              <div className="h-14 border-b-2 border-cfo-ink" />
              <p className="mt-1.5 font-bold text-cfo-ink">{sig.role}</p>
              <p className="text-cfo-muted">Name: {sig.name}</p>
              <p className="text-cfo-muted">Signature &amp; company seal</p>
            </div>
          ))}
        </section>

        <footer className="mt-10 border-t border-cfo-line pt-3 text-[10px] text-cfo-muted">
          Generated {new Date().toLocaleString('en-GB')} · Pluck Agro Allied Limited ERP · Instruction ref {i.instructionRef}. This document is an internal control instrument; retain a signed copy in the bank file.
        </footer>
      </article>
    </>
  );
}
