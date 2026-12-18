/**
 * ============================================================================
 *  STATEMENT IMPORT — statement-centric (0024 lineage)
 *  ---------------------------------------------------------------------------
 *  Writes an uploaded statement batch with FULL provenance:
 *
 *    BankStatementImport
 *      · fileSha256          — the exact bytes, so a re-upload is recognised
 *      · fileFormat          — XLSX | CSV | PASTE
 *      · sheetName           — the worksheet the rows came from
 *      · detectedHeaderRow   — 1-based Excel row the header sat on
 *      · dateFormatUsed      — DD/MM/YYYY etc, what the file was read with
 *      · opening / closing balance, total debits / credits
 *      · balanceContinuityPassed + continuityWarningNotes
 *      · columnMappingSnapshot (JSON) — the exact mapping used, so the file can
 *        be re-read identically months later
 *
 *    BankStatementFeedLine (one per accepted row)
 *      · traceCode `STM-YYMM-<bank4>-<importSeq>-<rowSeq>` (immutable, unique)
 *      · excelRowNumber, rawDateText, rawNarration
 *      · debitAmount / creditAmount (both non-negative, CHECK-enforced)
 *      · balanceCheckDelta (actual − expected running balance)
 *      · rowFingerprint (SHA-256) so overlapping re-uploads never double-count
 *
 *    BankAccount
 *      · lastStatementBalance / lastStatementDate — the closing anchor that
 *        the next upload's opening-balance continuity check compares against
 *
 *  All within one `$transaction`, under `SELECT … FOR UPDATE` on the bank
 *  account row so two concurrent uploads for the same account serialise.
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { money, toDecimal } from '@/lib/money';
import { allocateRef } from '@/lib/ref-sequence';
import { recordAuditLog } from '@/services/audit-service';
import type { Role } from '@/lib/rbac';
import { utcDate, PostingError } from '@/services/accounting/posting-engine';
import { rowFingerprint } from '@/services/accounting/bank-feed-engine';

type Db = PrismaClient | Prisma.TransactionClient;

export interface StatementImportRow {
  /** 1-based Excel row the line came from. */
  excelRowNumber: number;
  txDate: string; // ISO yyyy-mm-dd
  valueDate?: string | null;
  description: string;
  reference?: string | null;
  direction: 'INFLOW' | 'OUTFLOW';
  /** Non-negative; exactly one of debit/credit is > 0. */
  debitAmount: string;
  creditAmount: string;
  amount: string;
  runningBalance?: string | null;
  rawDateText?: string | null;
  rawNarration?: string | null;
  balanceCheckDelta?: string | null;
  /** Deterministic sequence within the file for identical signatures. */
  intraDaySeq?: number;
}

export interface ImportStatementBatchInput {
  bankAccountId: string;
  fileName: string;
  fileSha256?: string;
  fileFormat?: 'XLSX' | 'CSV' | 'PASTE';
  sheetName?: string | null;
  detectedHeaderRow?: number;
  dateFormatUsed?: string;
  openingBalance?: string | null;
  closingBalance?: string | null;
  totalDebits?: string | null;
  totalCredits?: string | null;
  balanceContinuityPassed?: boolean;
  continuityWarningNotes?: string | null;
  columnMappingSnapshot?: unknown;
  /** Statement period — derived from the rows when not supplied. */
  fromDate?: string;
  toDate?: string;
  rows: StatementImportRow[];
}

export interface ImportStatementBatchResult {
  importId: string;
  importRef: string;
  imported: number;
  skipped: number;
  /** Trace codes of the rows that were created (first 50), for the toast. */
  traceCodes: string[];
  /** First trace code, for the \"your lines are STM-…\" message. */
  firstTraceCode: string | null;
  closingBalance: string | null;
}

/** `STM-YYMM-<bank4>-<importSeq>-<rowSeq>` — immutable, human-readable, unique. */
export function buildTraceCode(input: { txDate: string; bankAccountNumber: string; importSeq: string; excelRowNumber: number }): string {
  const [y, m] = input.txDate.split('-');
  const yymm = `${(y ?? '0000').slice(2)}${(m ?? '01').padStart(2, '0')}`;
  const bank4 = input.bankAccountNumber.replace(/\D/g, '').slice(-4).padStart(4, '0');
  const importSeq = input.importSeq.replace(/\D/g, '').padStart(4, '0').slice(-4);
  return `STM-${yymm}-${bank4}-${importSeq}-${String(input.excelRowNumber).padStart(5, '0')}`;
}

/**
 * Import a canonical statement batch. Every row gets a trace code; every
 * duplicate (same fingerprint) is skipped, not re-created.
 */
export async function importStatementBatch(
  input: ImportStatementBatchInput,
  actor: { userId: string; role: Role | string },
  client: Db = rootDb,
): Promise<ImportStatementBatchResult> {
  if (!input.rows.length) {
    throw new PostingError('IMPORT_NO_ROWS', 'There are no statement rows to import.');
  }
  return client.$transaction(async (tx) => {
    // Serialise imports for one bank account: without this, two accountants
    // uploading the same statement at once could both pass the duplicate check.
    await tx.$queryRawUnsafe(`SELECT id FROM public.bank_accounts WHERE id = $1::uuid FOR UPDATE`, input.bankAccountId);
    const bank = await tx.bankAccount.findUnique({
      where: { id: input.bankAccountId },
      select: { id: true, bankName: true, accountNumber: true, lastStatementBalance: true, lastStatementDate: true },
    });
    if (!bank) throw new PostingError('BANK_NOT_FOUND', 'That bank account no longer exists.');
    if (!bank.accountNumber) throw new PostingError('BANK_NO_ACCOUNT_NUMBER', 'The bank account has no account number, so a statement cannot be traced to it.');

    const importRef = await allocateRef(tx, { prefix: 'BSI', table: 'bank_statement_imports', column: 'import_ref', width: 4 });
    const importSeq = importRef.split('-').pop() ?? '0000';

    // Statement period: from the rows themselves when not passed in.
    const dates = input.rows.map((r) => r.txDate).sort();
    const fromDate = input.fromDate ?? dates[0]!;
    const toDate = input.toDate ?? dates[dates.length - 1]!;

    const batch = await tx.bankStatementImport.create({
      data: {
        importRef,
        bankAccountId: input.bankAccountId,
        fileName: input.fileName.slice(0, 240),
        statementFromDate: utcDate(fromDate),
        statementToDate: utcDate(toDate),
        importedById: actor.userId,
        fileSha256: (input.fileSha256 ?? '').slice(0, 64),
        fileFormat: (input.fileFormat ?? 'XLSX').slice(0, 12),
        sheetName: input.sheetName ? input.sheetName.slice(0, 120) : null,
        detectedHeaderRow: Math.max(1, input.detectedHeaderRow ?? 1),
        dateFormatUsed: (input.dateFormatUsed ?? 'DD/MM/YYYY').slice(0, 20),
        openingStatementBalance: input.openingBalance ? money(input.openingBalance).toFixed(2) : null,
        closingStatementBalance: input.closingBalance ? money(input.closingBalance).toFixed(2) : null,
        totalDebitsImported: money(input.totalDebits ?? '0').toFixed(2),
        totalCreditsImported: money(input.totalCredits ?? '0').toFixed(2),
        balanceContinuityPassed: input.balanceContinuityPassed !== false,
        continuityWarningNotes: input.continuityWarningNotes ? input.continuityWarningNotes.slice(0, 4000) : null,
        columnMappingSnapshot: (input.columnMappingSnapshot ?? {}) as Prisma.InputJsonValue,
      },
    });

    let imported = 0;
    let skipped = 0;
    const traceCodes: string[] = [];

    // The same-day sequence is a property of the FILE: occurrence 0,1,2… of an
    // identical signature inside this upload. Re-uploading the same file
    // reproduces the same fingerprints and every row is skipped.
    const occurrences = new Map<string, number>();
    for (const row of input.rows) {
      const sigKey = `${row.txDate}|${row.direction}|${row.amount}|${(row.reference ?? row.description).trim().toLowerCase().slice(0, 120)}`;
      const seq = row.intraDaySeq ?? occurrences.get(sigKey) ?? 0;
      occurrences.set(sigKey, Math.max(occurrences.get(sigKey) ?? 0, seq) + 1);

      const fingerprint = rowFingerprint({
        bankAccountId: input.bankAccountId,
        txDate: row.txDate,
        direction: row.direction,
        amount: money(row.amount).toFixed(2),
        externalReference: row.reference,
        description: row.description,
        sameDaySeq: seq,
      });
      const exists = await tx.bankStatementFeedLine.findUnique({ where: { rowFingerprint: fingerprint }, select: { id: true } });
      if (exists) { skipped += 1; continue; }

      // Trace code: unique by construction (import seq + Excel row), but guard
      // against a same-import re-row by suffixing if it ever collides.
      let traceCode = buildTraceCode({
        txDate: row.txDate, bankAccountNumber: bank.accountNumber, importSeq, excelRowNumber: row.excelRowNumber,
      });
      const clash = await tx.bankStatementFeedLine.findUnique({ where: { traceCode }, select: { id: true } });
      if (clash) traceCode = `${traceCode}-${imported + 1}`;
      const clash2 = await tx.bankStatementFeedLine.findUnique({ where: { traceCode }, select: { id: true } });
      if (clash2) traceCode = `${traceCode}-${Date.now().toString(36).slice(-4)}`;

      const debit = toDecimal(row.debitAmount ?? (row.direction === 'OUTFLOW' ? row.amount : '0')).toFixed(2);
      const credit = toDecimal(row.creditAmount ?? (row.direction === 'INFLOW' ? row.amount : '0')).toFixed(2);

      await tx.bankStatementFeedLine.create({
        data: {
          importId: batch.id,
          bankAccountId: input.bankAccountId,
          rowFingerprint: fingerprint,
          txDate: utcDate(row.txDate),
          valueDate: row.valueDate ? utcDate(row.valueDate) : null,
          description: row.description.slice(0, 400),
          rawNarration: (row.rawNarration ?? row.description).slice(0, 4000),
          externalReference: row.reference ? row.reference.slice(0, 120) : null,
          direction: row.direction,
          amount: money(row.amount).toFixed(2),
          runningStatementBalance: row.runningBalance ? money(row.runningBalance).toFixed(2) : null,
          status: 'FOR_REVIEW',
          traceCode,
          excelRowNumber: Math.max(0, row.excelRowNumber ?? 0),
          rawDateText: row.rawDateText ? row.rawDateText.slice(0, 40) : null,
          debitAmount: debit,
          creditAmount: credit,
          balanceCheckDelta: money(row.balanceCheckDelta ?? '0').toFixed(2),
        },
      });
      traceCodes.push(traceCode);
      imported += 1;
    }

    // The anchor for the NEXT upload's continuity check.
    if (input.closingBalance) {
      await tx.bankAccount.update({
        where: { id: input.bankAccountId },
        data: { lastStatementBalance: money(input.closingBalance).toFixed(2), lastStatementDate: utcDate(toDate) },
      });
    }

    await tx.bankStatementImport.update({
      where: { id: batch.id },
      data: { totalRowsImported: imported, duplicateRowsSkipped: skipped },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role,
      entityType: 'BANK_STATEMENT_IMPORT', entityId: batch.id, action: 'IMPORT',
      after: {
        importRef, bankAccountId: input.bankAccountId, imported, skipped,
        fileSha256: input.fileSha256 ?? null, fileFormat: input.fileFormat ?? 'XLSX',
        sheetName: input.sheetName ?? null, detectedHeaderRow: input.detectedHeaderRow ?? 1,
        balanceContinuityPassed: input.balanceContinuityPassed !== false,
        firstTraceCode: traceCodes[0] ?? null,
        closingBalance: input.closingBalance ?? null,
      },
    });

    return {
      importId: batch.id, importRef, imported, skipped,
      traceCodes: traceCodes.slice(0, 50), firstTraceCode: traceCodes[0] ?? null,
      closingBalance: input.closingBalance ?? null,
    };
  }, { isolationLevel: 'Serializable', timeout: 60_000 });
}
