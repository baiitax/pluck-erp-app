/**
 * ============================================================================
 *  BANK INSTRUCTION LETTER — one document model, three renderers
 *  ---------------------------------------------------------------------------
 *  The formal letter to a bank is the most forgeable paper the company issues,
 *  so it is derived from ONE pure function of the database row. The drawer,
 *  the /print page, the PDF endpoint and the /share portal all call
 *  `buildBankInstructionDocument()` and lay out the same model on
 *  `PluckLetterheadWebSheet` or `PluckLetterheadPdfPage`.
 *
 *  The four instruction families the letter has a subject line for:
 *    TRANSFER          — bank-to-bank payment of a supplier or beneficiary
 *    FX_SALE           — conversion / FX sale instruction
 *    INTERNAL_TRANSFER — own-account transfer between the company's accounts
 *    CASH_WITHDRAWAL   — counter withdrawal for imprest funding or petty cash
 *
 *  A draft or unapproved instruction prints with a diagonal
 *  "DRAFT / PENDING APPROVAL — DO NOT EXECUTE" watermark; a cancelled one
 *  prints "VOID / CANCELLED". Only APPROVED / SENT / COMPLETED instructions
 *  carry the verification stamp box. The watermark is a property of the
 *  status, never a caller-supplied flag.
 * ============================================================================
 */

import { amountInWords } from '@/lib/amount-in-words';
import { Decimal, moneyInCurrency, toDecimal } from '@/lib/money';
import { DEFAULT_SIGNATORY } from '@/lib/brand';

export type BankInstructionLetterType = 'TRANSFER' | 'FX_SALE' | 'INTERNAL_TRANSFER' | 'CASH_WITHDRAWAL';

export interface BankInstructionStatusLike {
  status: string;
}

/** Map the treasury `InstructionType` enum to the four letter families. */
export function letterTypeFor(instructionType: string): BankInstructionLetterType {
  switch (instructionType) {
    case 'FX_PURCHASE':
    case 'FX_SALE':
      return 'FX_SALE';
    case 'INTERNAL_TRANSFER':
      return 'INTERNAL_TRANSFER';
    case 'CASH_WITHDRAWAL':
      return 'CASH_WITHDRAWAL';
    case 'SUPPLIER_PAYMENT':
    case 'CUSTOMER_REFUND':
    case 'PAYABLE_SETTLEMENT':
    case 'IMPREST_FUNDING':
    default:
      return 'TRANSFER';
  }
}

/** The per-family subject line of the letter. */
export function subjectFor(type: BankInstructionLetterType): string {
  switch (type) {
    case 'TRANSFER':
      return 'INSTRUCTION TO TRANSFER FUNDS BY ELECTRONIC WIRE';
    case 'FX_SALE':
      return 'INSTRUCTION TO SELL FOREIGN EXCHANGE / RELEASE COUNTERVALUE';
    case 'INTERNAL_TRANSFER':
      return 'INSTRUCTION TO EFFECT AN INTERNAL TRANSFER BETWEEN OUR ACCOUNTS';
    case 'CASH_WITHDRAWAL':
      return 'INSTRUCTION TO RELEASE CASH AT THE COUNTER';
  }
}

/**
 * The watermark that must print on the letter for a given status, if any.
 * Only APPROVED / SENT / COMPLETED instructions are executable and therefore
 * carry the verification stamp instead of a watermark.
 */
export function watermarkFor(status: string): string | null {
  if (status === 'APPROVED' || status === 'SENT' || status === 'COMPLETED' || status === 'PROCESSED') return null;
  if (status === 'CANCELLED' || status === 'REJECTED') return 'VOID / CANCELLED';
  return 'DRAFT / PENDING APPROVAL — DO NOT EXECUTE';
}

/** TRUE when the instruction is in an executable state (stamp box prints). */
export function isExecutableStatus(status: string): boolean {
  return status === 'APPROVED' || status === 'SENT' || status === 'PROCESSED' || status === 'COMPLETED';
}

/**
 * TRUE when an instruction in this state may NOT be shared as a document.
 * DRAFT / PENDING approval for a mandate is a control document that has not
 * left the building; a cancelled one is dead paper.
 */
export function isShareBlockedStatus(status: string): boolean {
  return status === 'PENDING' || status === 'REJECTED' || status === 'CANCELLED' || status === 'DRAFT';
}

export interface BankInstructionRow {
  instructionRef: string;
  instructionType: string;
  beneficiaryName: string;
  beneficiaryAccount: string | null;
  beneficiaryBank: string | null;
  amount: unknown;
  currency: string;
  fxRate: unknown;
  purpose: string | null;
  status: string;
  createdAt: Date;
  processedAt: Date | null;
  sourceBank: {
    bankName: string;
    accountName: string;
    accountNumber: string;
    swiftCode: string | null;
    sortCode: string | null;
  } | null;
  createdBy: { fullName: string; role: string };
  approvedBy: { fullName: string; role: string } | null;
}

export interface BankInstructionDocumentModel {
  /** Header badge text. */
  docType: string;
  /** Header reference. */
  reference: string;
  /** Header date (dd/mm/yyyy). */
  date: string;
  /** Letter family. */
  letterType: BankInstructionLetterType;
  /** Short human family label for the pill. */
  letterTypeLabel: string;
  /** Subject line. */
  subject: string;
  /** Addressee blockheading. */
  addresseeHeading: string;
  /** Addressee lines. */
  addresseeLines: string[];
  salutation: string;
  /** Formal opening paragraph. */
  opening: string;
  /** 2-column coordinate rows (label, value). */
  coordinates: Array<{ label: string; value: string }>;
  /** "Amount in figures" — e.g. "NGN 25,000,000.00". */
  figures: string;
  /** "Amount in words" — e.g. "TWENTY-FIVE MILLION NAIRA ONLY". */
  words: string;
  /** FX rate line (only when the currency is USD and a rate is on file). */
  fxLine: string | null;
  /** Closing paragraph. */
  closing: string;
  /** Dual-director signature grid (always two entries). */
  signatories: Array<{ role: string; name: string; caption: string }>;
  /** Verification stamp text when APPROVED / SENT / COMPLETED; else null. */
  stamp: string | null;
  /** Diagonal watermark text when not executable; else null. */
  watermark: string | null;
  /** Instruction status for the pill. */
  status: string;
  /** Provenance line. */
  provenance: string;
}

const dmy = (d: Date) => d.toLocaleDateString('en-GB');

function letterTypeLabel(t: BankInstructionLetterType): string {
  switch (t) {
    case 'TRANSFER': return 'PAYMENT TRANSFER';
    case 'FX_SALE': return 'FX SALE';
    case 'INTERNAL_TRANSFER': return 'INTERNAL TRANSFER';
    case 'CASH_WITHDRAWAL': return 'CASH WITHDRAWAL';
  }
}

function moneyFigure(amount: unknown, currency: string): string {
  const code = (currency === 'USD' ? 'USD' : 'NGN') as 'NGN' | 'USD';
  return moneyInCurrency(amount as never, code);
}

/**
 * Build the letter model from a loaded `BankInstruction` row (the fields the
 * print page, PDF route and share portal all select).
 */
export function buildBankInstructionDocument(row: BankInstructionRow): BankInstructionDocumentModel {
  const letterType = letterTypeFor(row.instructionType);
  const subject = subjectFor(letterType);
  const label = letterTypeLabel(letterType);
  const source = row.sourceBank;
  const currency = row.currency === 'USD' ? 'USD' : 'NGN';
  const figures = moneyFigure(row.amount, row.currency);
  const amountDecimal = toDecimal(row.amount as never);
  const words = amountInWords(amountDecimal, currency as 'NGN' | 'USD');
  const fxRate = row.fxRate === null || row.fxRate === undefined ? null : toDecimal(row.fxRate as never);
  const fxLine = currency === 'USD' && fxRate && fxRate.greaterThan(0)
    ? `At the contracted rate of ₦${fxRate.toFixed(2)} per USD 1.00 (NGN • USD)`
    : null;

  // The addressee: the branch manager of the source bank, if the account
  // carries one, otherwise the corporate desk of the company's bank.
  const addresseeLines: string[] = [];
  if (source?.bankName) addresseeLines.push(source.bankName);
  if (source?.sortCode) addresseeLines.push(`Branch / Sort code: ${source.sortCode}`);
  if (source?.swiftCode) addresseeLines.push(`SWIFT: ${source.swiftCode}`);

  const coordinates: Array<{ label: string; value: string }> = [
    { label: 'Debit account name', value: source?.accountName ?? '—' },
    { label: 'Debit account number', value: source?.accountNumber ?? '—' },
    { label: 'Instruction type', value: label },
    { label: 'Beneficiary name', value: row.beneficiaryName },
    { label: 'Beneficiary bank', value: row.beneficiaryBank ?? '—' },
    { label: 'Beneficiary account', value: row.beneficiaryAccount ?? '—' },
    { label: 'Amount (figures)', value: figures },
  ];
  if (currency === 'USD' && fxRate) coordinates.push({ label: 'FX rate (NGN/USD)', value: `₦${fxRate.toFixed(2)}` });
  coordinates.push({ label: 'Purpose / narration', value: row.purpose ?? '—' });

  const signatories = [
    { role: 'Director — Authorised Signatory', name: row.createdBy.fullName, caption: 'Signature & company seal' },
    { role: 'Director / CFO — Authorised Signatory', name: row.approvedBy?.fullName ?? DEFAULT_SIGNATORY.name, caption: 'Signature & company seal' },
  ];

  return {
    docType: `OFFICIAL BANK MANDATE · ${label}`,
    reference: row.instructionRef,
    date: dmy(row.createdAt),
    letterType,
    letterTypeLabel: label,
    subject,
    addresseeHeading: 'THE BRANCH MANAGER',
    addresseeLines,
    salutation: 'Dear Sir / Madam,',
    opening:
      'Please debit the account below and make payment strictly as instructed. This letter constitutes formal, irrevocable authority from the directors of Pluck Agro Allied Limited.',
    coordinates,
    figures,
    words,
    fxLine,
    closing:
      'Kindly execute this instruction on presentation and confirm execution to the undersigned by return. No officer of the company may vary this instruction except in writing signed by two directors.',
    signatories,
    stamp: isExecutableStatus(row.status) ? `EXECUTED / VERIFIED · ${row.status.replaceAll('_', ' ')} · ${dmy(row.processedAt ?? row.createdAt)}` : null,
    watermark: watermarkFor(row.status),
    status: row.status,
    provenance: `bank_instructions · bank_accounts · instruction_ref ${row.instructionRef} · status ${row.status}`,
  };
}

/** Decimal-typed helper for callers that want to reason about the amount. */
export function instructionAmount(row: BankInstructionRow): Decimal {
  return toDecimal(row.amount as never);
}
