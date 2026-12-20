import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { can } from '@/lib/rbac';
import { registerPdfFonts } from '@/lib/pdf/fonts';
import BankMandateLetterPdf from '@/lib/pdf/bank-mandate-letter';
import { buildBankInstructionDocument, type BankInstructionRow } from '@/lib/documents/bank-instruction';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/reports/bank-mandate-letter/pdf?id=<bankInstructionId>
 *
 * Streams a bank instruction letter as a real PDF on Pluck Agro letterhead.
 * Permission: `instructions.read` — the same gate `/treasury/bank-instructions`
 * enforces, so a role that cannot open the register cannot export a mandate
 * from it either.
 *
 * `?id=` is the `bank_instructions.id` UUID. A missing or unknown id is a 404;
 * a render fault is a 500 with `PDF_RENDER_FAILED` — never a blank PDF.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  if (!can(user.role, 'instructions.read')) {
    return NextResponse.json({ ok: false, error: 'FORBIDDEN: instructions.read' }, { status: 403 });
  }

  const id = new URL(request.url).searchParams.get('id')?.trim();
  if (!id) return NextResponse.json({ ok: false, error: 'MISSING_INSTRUCTION_ID' }, { status: 400 });
  // A malformed id can never match a UUID row: 400 rather than a Prisma cast error.
  if (!UUID_RE.test(id)) return NextResponse.json({ ok: false, error: 'INVALID_INSTRUCTION_ID' }, { status: 400 });

  try {
    const row = await db.bankInstruction.findUnique({
      where: { id },
      select: {
        instructionRef: true, instructionType: true, beneficiaryName: true, beneficiaryAccount: true, beneficiaryBank: true,
        amount: true, currency: true, fxRate: true, purpose: true, status: true, createdAt: true, processedAt: true,
        sourceBank: { select: { bankName: true, accountName: true, accountNumber: true, swiftCode: true, sortCode: true } },
        createdBy: { select: { fullName: true, role: true } },
        approvedBy: { select: { fullName: true, role: true } },
      },
    });
    if (!row) return NextResponse.json({ ok: false, error: 'INSTRUCTION_NOT_FOUND' }, { status: 404 });

    const model = buildBankInstructionDocument(row as unknown as BankInstructionRow);
    registerPdfFonts();
    const { renderToBuffer } = await import('@react-pdf/renderer');
    const buffer = await renderToBuffer(<BankMandateLetterPdf model={model} />);
    const filename = `${model.reference.replace(/[^A-Za-z0-9._-]+/g, '-')}.pdf`;

    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('[reports/bank-mandate-letter/pdf] render failed', error);
    return NextResponse.json({ ok: false, error: 'PDF_RENDER_FAILED' }, { status: 500 });
  }
}
