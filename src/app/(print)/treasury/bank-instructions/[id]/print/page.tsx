import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import BankInstructionLetterView from '@/components/documents/BankInstructionLetterView';
import ShareDocumentButton from '@/components/documents/ShareDocumentButton';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PrintToolbar from '@/components/ui/PrintToolbar';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { buildBankInstructionDocument, type BankInstructionRow } from '@/lib/documents/bank-instruction';

export const metadata: Metadata = { title: 'Bank Instruction Letter' };

/**
 * A4 letterhead view of one bank instruction — the official mandate letter as
 * it goes to the bank. The letter is built by the same pure model that feeds
 * the PDF endpoint (`/api/reports/bank-mandate-letter/pdf`) and the share
 * portal, and rendered on the corporate letterhead (`PluckLetterheadWebSheet`).
 */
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

  const model = buildBankInstructionDocument(res.data as unknown as BankInstructionRow);

  return (
    <>
      <PrintToolbar
        backHref="/treasury/bank-instructions"
        backLabel="Instructions"
        title={`Instruction ${res.data.instructionRef}`}
      />
      <div className="doc-no-print mx-auto mb-3 flex max-w-[794px] justify-end">
        <ShareDocumentButton
          kind="bank-instruction"
          sourceId={id}
          title={`Bank instruction ${res.data.instructionRef}`}
        />
      </div>
      <BankInstructionLetterView model={model} />
    </>
  );
}
