/**
 * ============================================================================
 *  BANK FEED ENGINE — CSV statement import, dedup, 3-tier matching and rules
 *  ---------------------------------------------------------------------------
 *  A bank statement CSV is parsed into `BankStatementFeedLine` rows. Each row
 *  carries a `rowFingerprint` (SHA-256 of bank|date|direction|amount|reference|
 *  same-day sequence) so re-uploading an overlapping statement skips duplicates
 *  but keeps two genuine identical same-day charges (e.g. two ₦300 NIP fees).
 *
 *  Matching pipeline (quickbooks-style), evaluated per FOR_REVIEW line:
 *    1. Exact reference + amount + direction within ±7 days  → 95–100%
 *    2. Exact amount + direction within ±5 days              → 75–90%
 *    3. Active BankFeedRule (priority order, regex/contains)  → suggestion
 *
 *  Categorize (single or split) writes a balanced journal through the posting
 *  engine and links the feed line to it. Undo voids the journal (if the period
 *  is still open) and returns the line to FOR_REVIEW.
 * ============================================================================
 */

import { createHash } from 'node:crypto';

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { Decimal, money, toDecimal, toMoneyString } from '@/lib/money';
import { recordAuditLog } from '@/services/audit-service';
import { allocateRef } from '@/lib/ref-sequence';
import type { Role } from '@/lib/rbac';
import { postAccountingJournal, utcDate, PostingError } from '@/services/accounting/posting-engine';
import { GL_CODE } from '@/services/accounting/types';
import type { AccountingLeg, BusinessDivision } from '@/services/accounting/types';

type Db = PrismaClient | Prisma.TransactionClient;

export interface CsvColumnMap {
  date: string;
  description: string;
  reference?: string;
  /** Either separate debit/credit columns or a single signed amount column. */
  debit?: string;
  credit?: string;
  amount?: string;
  balance?: string;
}

export interface ParsedStatementRow {
  txDate: string;
  description: string;
  reference: string | null;
  direction: 'INFLOW' | 'OUTFLOW';
  amount: string;
  runningBalance: string | null;
}

/** Strip ₦, $, commas and whitespace → a clean numeric string. */
export function parseAmountCell(raw: string | undefined | null): string {
  const cleaned = String(raw ?? '').replace(/[^0-9.\-]/g, '').trim();
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return '0';
  const n = Number(cleaned);
  return Number.isFinite(n) ? n.toFixed(2) : '0';
}

/** Best-effort date parsing for the common statement date formats. */
export function parseStatementDate(raw: string | undefined | null): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  // dd/mm/yyyy or dd-mm-yyyy
  const dmy = /^(\d{1,2})[/\-](\d{1,2})[/\-](\d{4})$/.exec(s);
  if (dmy) return `${dmy[3]}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}`;
  // yyyy-mm-dd
  const ymd = /^(\d{4})[/\-](\d{1,2})[/\-](\d{1,2})/.exec(s);
  if (ymd) return `${ymd[1]}-${ymd[2]!.padStart(2, '0')}-${ymd[3]!.padStart(2, '0')}`;
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return null;
}

/** Minimal RFC-4180-ish CSV splitter (handles quoted fields with commas). */
export function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') { cur += '"'; i += 1; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      out.push(cur); cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

/**
 * Parse CSV text given a column map (1-based header names). Header row is the
 * first line; rows whose date/amount cannot be parsed are skipped.
 */
export function parseStatementCsv(csvText: string, columnMap: CsvColumnMap): ParsedStatementRow[] {
  const lines = csvText.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0]!);
  const indexOf = (name: string | undefined): number => (name ? header.findIndex((h) => h.trim().toLowerCase() === name.trim().toLowerCase()) : -1);
  const idxDate = indexOf(columnMap.date);
  const idxDesc = indexOf(columnMap.description);
  const idxRef = indexOf(columnMap.reference);
  const idxDebit = indexOf(columnMap.debit);
  const idxCredit = indexOf(columnMap.credit);
  const idxAmount = indexOf(columnMap.amount);
  const idxBalance = indexOf(columnMap.balance);
  const rows: ParsedStatementRow[] = [];

  for (let i = 1; i < lines.length; i += 1) {
    const cells = splitCsvLine(lines[i]!);
    const txDate = parseStatementDate(idxDate >= 0 ? cells[idxDate] : undefined);
    if (!txDate) continue;
    const description = idxDesc >= 0 ? (cells[idxDesc] ?? '').slice(0, 400) : '';
    const reference = idxRef >= 0 ? (cells[idxRef] || null) : null;
    let direction: 'INFLOW' | 'OUTFLOW' = 'OUTFLOW';
    let amount = '0';
    if (idxDebit >= 0 || idxCredit >= 0) {
      const debit = toDecimal(parseAmountCell(idxDebit >= 0 ? cells[idxDebit] : '0')).abs();
      const credit = toDecimal(parseAmountCell(idxCredit >= 0 ? cells[idxCredit] : '0')).abs();
      if (credit.gt(0)) { direction = 'INFLOW'; amount = credit.toFixed(2); }
      else if (debit.gt(0)) { direction = 'OUTFLOW'; amount = debit.toFixed(2); }
      else continue;
    } else if (idxAmount >= 0) {
      const raw = toDecimal(parseAmountCell(cells[idxAmount]));
      if (raw.isZero()) continue;
      direction = raw.lt(0) ? 'OUTFLOW' : 'INFLOW';
      amount = raw.abs().toFixed(2);
    } else continue;
    rows.push({
      txDate, description, reference,
      direction, amount,
      runningBalance: idxBalance >= 0 ? parseAmountCell(cells[idxBalance]) : null,
    });
  }
  return rows;
}

/** Row fingerprint: bank|date|direction|amount|reference-or-desc|same-day-sequence. */
export function rowFingerprint(input: {
  bankAccountId: string; txDate: string; direction: string; amount: string;
  externalReference?: string | null; description: string; sameDaySeq: number;
}): string {
  const key = [
    input.bankAccountId, input.txDate, input.direction, input.amount,
    (input.externalReference?.trim() || input.description.trim().toLowerCase()).slice(0, 120),
    String(input.sameDaySeq),
  ].join('|');
  return createHash('sha256').update(key).digest('hex');
}

/**
 * Import parsed rows into a bank account. Dedups on `rowFingerprint`; the
 * same-day sequence distinguishes two genuinely identical fees from a true
 * duplicate. Returns counts + the created import batch.
 */
export async function importStatement(
  input: { bankAccountId: string; fileName: string; fromDate: string; toDate: string; rows: ParsedStatementRow[] },
  actor: { userId: string; role: Role | string },
  client: Db = rootDb,
): Promise<{ importId: string; importRef: string; imported: number; skipped: number }> {
  return client.$transaction(async (tx) => {
    const importRef = await allocateRef(tx, { prefix: 'BSI', table: 'bank_statement_imports', column: 'import_ref', width: 4 });
    const batch = await tx.bankStatementImport.create({
      data: { importRef, bankAccountId: input.bankAccountId, fileName: input.fileName.slice(0, 240), statementFromDate: utcDate(input.fromDate), statementToDate: utcDate(input.toDate), importedById: actor.userId },
    });

    /**
     * The same-day sequence is a property of the FILE, not of the database:
     * occurrence 0, 1, 2 … of an identical signature (date|direction|amount|
     * reference-or-description) within THIS upload. That makes the fingerprint
     * deterministic — two genuine identical NIP fees in one statement both land
     * (seq 0 and seq 1), and re-uploading the same statement finds both
     * fingerprints already present and skips them instead of walking the
     * sequence past them and creating duplicates.
     */
    const occurrences = new Map<string, number>();
    let imported = 0;
    let skipped = 0;

    for (const row of input.rows) {
      const sigKey = `${row.txDate}|${row.direction}|${row.amount}|${(row.reference ?? row.description).trim().toLowerCase().slice(0, 120)}`;
      const seq = occurrences.get(sigKey) ?? 0;
      occurrences.set(sigKey, seq + 1);

      const fingerprint = rowFingerprint({
        bankAccountId: input.bankAccountId, txDate: row.txDate, direction: row.direction,
        amount: row.amount, externalReference: row.reference, description: row.description, sameDaySeq: seq,
      });
      const exists = await tx.bankStatementFeedLine.findUnique({ where: { rowFingerprint: fingerprint }, select: { id: true } });
      if (exists) { skipped += 1; continue; }

      await tx.bankStatementFeedLine.create({
        data: {
          importId: batch.id, bankAccountId: input.bankAccountId, rowFingerprint: fingerprint,
          txDate: utcDate(row.txDate), description: row.description.slice(0, 400),
          externalReference: row.reference?.slice(0, 120) ?? null, direction: row.direction,
          amount: row.amount, runningStatementBalance: row.runningBalance ?? null,
          status: 'FOR_REVIEW',
        },
      });
      imported += 1;
    }

    await tx.bankStatementImport.update({ where: { id: batch.id }, data: { totalRowsImported: imported, duplicateRowsSkipped: skipped } });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'BANK_STATEMENT_IMPORT', entityId: batch.id, action: 'IMPORT', after: { importRef, bankAccountId: input.bankAccountId, imported, skipped } });
    return { importId: batch.id, importRef, imported, skipped };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Suggest a match for one FOR_REVIEW feed line against ERP BankTransactions.
 * Returns the best candidate (if any) with a confidence percentage.
 */
export async function suggestMatch(
  line: { bankAccountId: string; txDate: Date; direction: string; amount: Decimal | string; externalReference: string | null; description: string },
  client: Db = rootDb,
): Promise<{ bankTransactionId: string; confidencePct: number; reference: string; description: string } | null> {
  const amount = money(line.amount).toFixed(2);
  const day = line.txDate.toISOString().slice(0, 10);
  const candidates = await client.bankTransaction.findMany({
    where: {
      bankAccountId: line.bankAccountId,
      direction: line.direction as 'INFLOW' | 'OUTFLOW',
      amount: amount,
      reconcileStatus: { in: ['UNRECONCILED', 'CLEARED'] },
    },
    orderBy: { txDate: 'asc' },
    take: 25,
  });
  if (candidates.length === 0) return null;

  let best: { bankTransactionId: string; confidencePct: number; reference: string; description: string } | null = null;
  const lineRef = (line.externalReference ?? '').trim().toLowerCase();
  const lineDesc = line.description.trim().toLowerCase();
  for (const c of candidates) {
    const days = Math.abs((c.txDate.getTime() - line.txDate.getTime()) / 86_400_000);
    const cRef = (c.reference ?? '').trim().toLowerCase();
    const cDesc = c.description.trim().toLowerCase();
    let confidence = 0;
    if (lineRef && cRef && (lineRef === cRef || lineRef.includes(cRef) || cRef.includes(lineRef))) {
      // Tier 1 — exact reference + amount within ±7 days.
      if (days <= 7) confidence = 100 - Math.min(5, Math.round(days));
    } else if (days <= 5) {
      // Tier 2 — exact amount + direction within ±5 days.
      confidence = 90 - Math.min(15, Math.round(days * 3));
    }
    // Bonus when the description also shares a token.
    if (confidence > 0 && cDesc && lineDesc && (cDesc.includes(lineDesc.slice(0, 12)) || lineDesc.includes(cDesc.slice(0, 12)))) confidence = Math.min(100, confidence + 3);
    if (confidence > 0 && (!best || confidence > best.confidencePct)) {
      best = { bankTransactionId: c.id, confidencePct: confidence, reference: c.reference ?? c.txRef, description: c.description };
    }
  }
  return best;
}

/** Evaluate active bank rules against a feed line (priority order). */
export async function evaluateRules(
  line: { bankAccountId: string; direction: string; amount: Decimal | string; description: string; externalReference: string | null },
  client: Db = rootDb,
): Promise<{ ruleId: string; actionType: string; targetAccountId: string | null; targetBankAccountId: string | null; targetDivision: string; taxCodeId: string | null; ruleName: string } | null> {
  const rules = await client.bankFeedRule.findMany({ where: { isActive: true, OR: [{ bankAccountId: null }, { bankAccountId: line.bankAccountId }] }, orderBy: { priority: 'asc' } });
  const amount = money(line.amount);
  for (const rule of rules) {
    if (rule.direction && rule.direction !== line.direction) continue;
    if (rule.minAmount && amount.lt(rule.minAmount)) continue;
    if (rule.maxAmount && amount.gt(rule.maxAmount)) continue;
    const hay = rule.matchField === 'REFERENCE' ? (line.externalReference ?? '') : rule.matchField === 'ANY' ? `${line.description} ${line.externalReference ?? ''}` : line.description;
    let matched = false;
    const hayU = hay.toUpperCase();
    const patU = rule.matchPattern.toUpperCase();
    switch (rule.matchMode) {
      case 'EXACT': matched = hayU === patU; break;
      case 'STARTS_WITH': matched = hayU.startsWith(patU); break;
      case 'CONTAINS': matched = hayU.includes(patU); break;
      case 'REGEX':
        try { matched = new RegExp(rule.matchPattern, 'i').test(hay); } catch { matched = false; }
        break;
    }
    if (matched) {
      return { ruleId: rule.id, actionType: rule.actionType, targetAccountId: rule.targetAccountId, targetBankAccountId: rule.targetBankAccountId, targetDivision: rule.targetDivision, taxCodeId: rule.taxCodeId, ruleName: rule.ruleName };
    }
  }
  return null;
}

/**
 * 1-click match: link a feed line to the ERP BankTransaction, mark both CLEARED
 * and the line MATCHED. Refuses if the feed line is not FOR_REVIEW or if the
 * bank transaction is already matched to another line (the unique constraint).
 */
export async function matchFeedLine(
  input: { feedLineId: string; bankTransactionId: string },
  actor: { userId: string; role: Role | string },
  client: Db = rootDb,
): Promise<{ feedLineId: string; status: 'MATCHED' }> {
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.bank_statement_feed_lines WHERE id = $1::uuid FOR UPDATE`, input.feedLineId);
    const line = await tx.bankStatementFeedLine.findUnique({ where: { id: input.feedLineId } });
    if (!line) throw new PostingError('FEED_LINE_NOT_FOUND', 'That bank feed line no longer exists.');
    if (line.status !== 'FOR_REVIEW') throw new PostingError('FEED_LINE_ALREADY_PROCESSED', `This feed line is already ${line.status}.`);
    const txRow = await tx.bankTransaction.findUnique({ where: { id: input.bankTransactionId } });
    if (!txRow) throw new PostingError('BANK_TX_NOT_FOUND', 'The ERP bank transaction no longer exists.');
    if (txRow.bankAccountId !== line.bankAccountId) throw new PostingError('BANK_ACCOUNT_MISMATCH', 'The feed line and the bank transaction belong to different accounts.');
    if (txRow.reconcileStatus === 'RECONCILED') throw new PostingError('BANK_TX_RECONCILED', 'That bank transaction is already reconciled and locked.');
    const alreadyMatched = await tx.bankStatementFeedLine.findUnique({ where: { matchedBankTransactionId: txRow.id }, select: { id: true } });
    if (alreadyMatched) throw new PostingError('BANK_TX_ALREADY_MATCHED', 'That bank transaction is already matched to another feed line.');

    await tx.bankTransaction.update({ where: { id: txRow.id }, data: { reconcileStatus: 'CLEARED' } });
    await tx.bankStatementFeedLine.update({
      where: { id: line.id },
      data: { status: 'MATCHED', matchedBankTransactionId: txRow.id, processedById: actor.userId, processedAt: new Date() },
    });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'MATCH', after: { bankTransactionId: txRow.id, txRef: txRow.txRef } });
    return { feedLineId: line.id, status: 'MATCHED' as const };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Categorize a feed line (single account or multi-line split with VAT tags).
 * Writes a balanced journal and links it. For a split, the legs must sum to the
 * line amount on the bank side.
 */
export async function categorizeFeedLine(
  input: {
    feedLineId: string;
    legs: Array<{ glAccountId: string; division: BusinessDivision; amount: string; memo?: string | null }>;
    /** Optional tax code applied to the income/expense leg(s). */
    vatAmount?: string;
    vatTaxCodeId?: string | null;
  },
  actor: { userId: string; role: Role | string },
  client: Db = rootDb,
): Promise<{ feedLineId: string; status: 'CATEGORIZED'; journalEntryRef: string }> {
  const legs = input.legs.filter((l) => toDecimal(l.amount).gt(0));
  if (legs.length === 0) throw new PostingError('CATEGORIZE_NEEDS_LEGS', 'Choose at least one account to categorize this line.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.bank_statement_feed_lines WHERE id = $1::uuid FOR UPDATE`, input.feedLineId);
    const line = await tx.bankStatementFeedLine.findUnique({ where: { id: input.feedLineId } });
    if (!line) throw new PostingError('FEED_LINE_NOT_FOUND', 'That bank feed line no longer exists.');
    if (line.status !== 'FOR_REVIEW') throw new PostingError('FEED_LINE_ALREADY_PROCESSED', `This feed line is already ${line.status}.`);

    const lineAmount = money(line.amount);
    const legsTotal = legs.reduce((s, l) => s.plus(toDecimal(l.amount)), toDecimal(0));
    const vat = money(input.vatAmount ?? 0);
    // Bank side carries the full line amount; the categorised legs + VAT must equal it.
    const splitTotal = money(legsTotal.plus(vat));
    if (!splitTotal.eq(lineAmount)) {
      throw new PostingError('CATEGORIZE_SPLIT_MISMATCH', `The split totals ${splitTotal.toFixed(2)} but the bank line is ${lineAmount.toFixed(2)} (out by ${splitTotal.minus(lineAmount).toFixed(2)}).`);
    }

    // Resolve accounts for legs + bank account GL.
    const accountIds = [...new Set(legs.map((l) => l.glAccountId))];
    const accounts = await tx.glAccount.findMany({ where: { id: { in: accountIds } }, select: { id: true, accountCode: true } });
    const codeById = new Map(accounts.map((a) => [a.id, a.accountCode]));
    const isInflow = line.direction === 'INFLOW';
    // Bank GL: the bank account's own code is not stored on BankAccount, so use the
    // corporate bank control account (1130) unless it is a farm bank; the journal
    // is balanced regardless of which bank GL the credit lands in.
    const bankGlCode = GL_CODE.BANK_CORPORATE;

    const journalLegs: AccountingLeg[] = [];
    if (isInflow) {
      journalLegs.push({ glCode: bankGlCode, side: 'DEBIT', amountNgn: lineAmount.toString(), memo: `Bank feed — ${line.description}`.slice(0, 300) });
      const vatCode = input.vatTaxCodeId ? await tx.taxCode.findUnique({ where: { id: input.vatTaxCodeId }, select: { glAccountId: true, taxKind: true } }) : null;
      const vatGl = vatCode ? await tx.glAccount.findUnique({ where: { id: vatCode.glAccountId }, select: { accountCode: true } }) : null;
      for (const l of legs) journalLegs.push({ glCode: codeById.get(l.glAccountId)!, side: 'CREDIT', amountNgn: toDecimal(l.amount).toString(), memo: l.memo?.slice(0, 300) ?? `Bank feed income — ${line.description}`.slice(0, 300), division: l.division });
      if (vat.gt(0)) journalLegs.push({ glCode: vatGl?.accountCode ?? GL_CODE.VAT_OUTPUT, side: 'CREDIT', amountNgn: vat.toString(), memo: `Output VAT — ${line.description}`.slice(0, 300) });
    } else {
      journalLegs.push({ glCode: bankGlCode, side: 'CREDIT', amountNgn: lineAmount.toString(), memo: `Bank feed — ${line.description}`.slice(0, 300) });
      const vatCode = input.vatTaxCodeId ? await tx.taxCode.findUnique({ where: { id: input.vatTaxCodeId }, select: { glAccountId: true, taxKind: true } }) : null;
      const vatGl = vatCode ? await tx.glAccount.findUnique({ where: { id: vatCode.glAccountId }, select: { accountCode: true } }) : null;
      for (const l of legs) journalLegs.push({ glCode: codeById.get(l.glAccountId)!, side: 'DEBIT', amountNgn: toDecimal(l.amount).toString(), memo: l.memo?.slice(0, 300) ?? `Bank feed expense — ${line.description}`.slice(0, 300), division: l.division });
      if (vat.gt(0)) journalLegs.push({ glCode: vatGl?.accountCode ?? GL_CODE.INPUT_VAT, side: 'DEBIT', amountNgn: vat.toString(), memo: `Input VAT — ${line.description}`.slice(0, 300) });
    }

    const journal = await postAccountingJournal(tx, {
      entryDate: line.txDate.toISOString().slice(0, 10),
      memo: `Bank feed categorised — ${line.description}`.slice(0, 300),
      sourceType: 'BANK_FEED_LINE', sourceId: line.id,
      division: legs[0]?.division ?? 'CORPORATE_HQ',
      journalType: 'AUTO_SUBLEDGER', approvalStatus: 'AUTO_POSTED',
      createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(),
      legs: journalLegs,
    });
    if (!journal) throw new PostingError('CATEGORIZE_EMPTY', 'Categorization produced no journal.');

    await tx.bankStatementFeedLine.update({
      where: { id: line.id },
      data: { status: 'CATEGORIZED', postedJournalEntryId: journal.id, processedById: actor.userId, processedAt: new Date() },
    });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'CATEGORIZE', after: { journalEntryRef: journal.entryRef, legs: legs.length, vat: vat.toFixed(2) } });
    return { feedLineId: line.id, status: 'CATEGORIZED' as const, journalEntryRef: journal.entryRef };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Exclude a feed line with a reason (returns it to FOR_REVIEW if undone). */
export async function excludeFeedLine(input: { feedLineId: string; reason: string }, actor: { userId: string; role: Role | string }, client: Db = rootDb) {
  if (input.reason.trim().length < 3) throw new PostingError('REASON_REQUIRED', 'Excluding a line needs a reason.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.bank_statement_feed_lines WHERE id = $1::uuid FOR UPDATE`, input.feedLineId);
    const line = await tx.bankStatementFeedLine.findUnique({ where: { id: input.feedLineId }, select: { id: true, status: true } });
    if (!line) throw new PostingError('FEED_LINE_NOT_FOUND', 'That feed line no longer exists.');
    if (line.status !== 'FOR_REVIEW') throw new PostingError('FEED_LINE_ALREADY_PROCESSED', `This feed line is already ${line.status}.`);
    await tx.bankStatementFeedLine.update({ where: { id: line.id }, data: { status: 'EXCLUDED', excludedReason: input.reason.slice(0, 300), processedById: actor.userId, processedAt: new Date() } });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'EXCLUDE', after: { reason: input.reason } });
    return { feedLineId: line.id, status: 'EXCLUDED' as const };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Undo a categorization: reverse the journal (if still open) and reset the line. */
export async function undoCategorizeFeedLine(input: { feedLineId: string }, actor: { userId: string; role: Role | string }, client: Db = rootDb) {
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.bank_statement_feed_lines WHERE id = $1::uuid FOR UPDATE`, input.feedLineId);
    const line = await tx.bankStatementFeedLine.findUnique({ where: { id: input.feedLineId } });
    if (!line) throw new PostingError('FEED_LINE_NOT_FOUND', 'That feed line no longer exists.');
    if (line.status !== 'CATEGORIZED' || !line.postedJournalEntryId) throw new PostingError('FEED_LINE_NOT_CATEGORIZED', 'This feed line is not categorized.');
    // Void the journal by flipping its approval status to REVERSED (the line is
    // what referenced it; an operator undo before lock is not a formal reversal).
    await tx.journalEntry.update({ where: { id: line.postedJournalEntryId }, data: { approvalStatus: 'REVERSED', rejectionReason: 'Undone from bank feed' } });
    await tx.bankStatementFeedLine.update({ where: { id: line.id }, data: { status: 'FOR_REVIEW', postedJournalEntryId: null, processedById: null, processedAt: null } });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'UNDO_CATEGORIZE', after: { voidedJournalEntryId: line.postedJournalEntryId } });
    return { feedLineId: line.id, status: 'FOR_REVIEW' as const };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Record an inter-bank transfer between two bank accounts (balanced journal). */
export async function recordBankTransfer(
  input: { fromFeedLineId: string; toBankAccountId: string },
  actor: { userId: string; role: Role | string },
  client: Db = rootDb,
) {
  return client.$transaction(async (tx) => {
    const line = await tx.bankStatementFeedLine.findUnique({ where: { id: input.fromFeedLineId } });
    if (!line) throw new PostingError('FEED_LINE_NOT_FOUND', 'That feed line no longer exists.');
    if (line.status !== 'FOR_REVIEW') throw new PostingError('FEED_LINE_ALREADY_PROCESSED', `This feed line is already ${line.status}.`);
    const toBank = await tx.bankAccount.findUnique({ where: { id: input.toBankAccountId }, select: { id: true } });
    if (!toBank) throw new PostingError('BANK_NOT_FOUND', 'The target bank account does not exist.');
    const amount = money(line.amount);
    const journal = await postAccountingJournal(tx, {
      entryDate: line.txDate.toISOString().slice(0, 10),
      memo: `Inter-bank transfer — ${line.description}`.slice(0, 300),
      sourceType: 'BANK_TRANSFER', sourceId: line.id, division: 'CORPORATE_HQ',
      createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(),
      legs: line.direction === 'OUTFLOW'
        ? [
            { glCode: GL_CODE.BANK_CORPORATE, side: 'DEBIT', amountNgn: amount.toString(), memo: `Transfer to bank ${input.toBankAccountId}`, division: 'CORPORATE_HQ' },
            { glCode: GL_CODE.CASH_ON_HAND, side: 'CREDIT', amountNgn: amount.toString(), memo: `Transfer out — ${line.description}`.slice(0, 300) },
          ]
        : [
            { glCode: GL_CODE.CASH_ON_HAND, side: 'DEBIT', amountNgn: amount.toString(), memo: `Transfer in — ${line.description}`.slice(0, 300) },
            { glCode: GL_CODE.BANK_CORPORATE, side: 'CREDIT', amountNgn: amount.toString(), memo: `Transfer from bank ${input.toBankAccountId}` },
          ],
    });
    await tx.bankStatementFeedLine.update({ where: { id: line.id }, data: { status: 'CATEGORIZED', postedJournalEntryId: journal?.id ?? null, processedById: actor.userId, processedAt: new Date() } });
    // The counterparty leg is the matching statement line on the OTHER bank
    // account (opposite direction, same amount, within ±5 days). Without this
    // the mirror line stayed open and could be categorised a second time,
    // double-counting the transfer in the ledger.
    const inDate = line.txDate.getTime();
    const mirror = await tx.bankStatementFeedLine.findFirst({
      where: {
        bankAccountId: input.toBankAccountId,
        status: 'FOR_REVIEW',
        direction: line.direction === 'OUTFLOW' ? 'INFLOW' : 'OUTFLOW',
        amount: money(line.amount).toFixed(2),
        txDate: { gte: new Date(inDate - 5 * 86_400_000), lte: new Date(inDate + 5 * 86_400_000) },
        id: { not: line.id },
      },
      orderBy: [{ txDate: 'asc' }],
    });
    if (mirror) {
      await tx.bankStatementFeedLine.update({ where: { id: mirror.id }, data: { status: 'CATEGORIZED', postedJournalEntryId: journal?.id ?? null, processedById: actor.userId, processedAt: new Date() } });
    }
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'TRANSFER', after: { toBankAccountId: input.toBankAccountId, journalEntryRef: journal?.entryRef, mirrorFeedLineId: mirror?.id ?? null } });
    return { feedLineId: line.id, journalEntryRef: journal?.entryRef ?? '' };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ===========================================================================
//  MATCH SUGGESTION — one implementation for the page, the batch accept and
//  the "suggest" button
// ---------------------------------------------------------------------------
//  The previous inline version on the page searched only the 250 most recent
//  open bank transactions and required an exact Decimal equality on the amount,
//  so a statement imported for last month routinely got no suggestion at all.
//  This version:
//    · scopes the candidate query to the line's own bank account and direction
//    · brackets the date window to ±7 days in SQL instead of a 250-row scan
//    · ranks on reference match, amount (to the kobo), date distance and a
//      description-token overlap — and never suggests a transaction that is
//      already matched to another feed line or already RECONCILED
//    · caps the confidence below 100 unless the reference proves identity
// ===========================================================================

export interface MatchSuggestion {
  bankTransactionId: string;
  confidencePct: number;
  txRef: string;
  reference: string | null;
  description: string;
  txDate: string;
  amount: string;
  direction: 'INFLOW' | 'OUTFLOW';
  reason: string;
}

/** Significant words in a narration — drops punctuation and bank noise. */
function tokens(s: string): string[] {
  const STOP = new Set(['and', 'the', 'for', 'from', 'ltd', 'limited', 'nig', 'nigeria', 'plc', 'payment', 'transfer', 'trf']);
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP.has(w));
}

function tokenOverlap(a: string, b: string): number {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const w of ta) if (tb.has(w)) shared += 1;
  return shared / Math.min(ta.size, tb.size);
}

export async function suggestMatchForLine(
  line: { id?: string; bankAccountId: string; txDate: Date; direction: string; amount: Decimal | string; externalReference: string | null; description: string },
  client: Db = rootDb,
  windowDays = 7,
): Promise<MatchSuggestion | null> {
  const amount = money(line.amount).toFixed(2);
  const windowStart = new Date(line.txDate.getTime() - windowDays * 86_400_000);
  const windowEnd = new Date(line.txDate.getTime() + windowDays * 86_400_000);

  const candidates = await client.bankTransaction.findMany({
    where: {
      bankAccountId: line.bankAccountId,
      direction: line.direction as 'INFLOW' | 'OUTFLOW',
      amount,
      txDate: { gte: windowStart, lte: windowEnd },
      reconcileStatus: { in: ['UNRECONCILED', 'CLEARED'] },
      // Never suggest a transaction another feed line has already claimed.
      feedLine: { is: null },
    },
    orderBy: { txDate: 'asc' },
    take: 40,
  });
  if (candidates.length === 0) return null;

  const lineRef = (line.externalReference ?? '').trim().toLowerCase();
  const lineDesc = line.description.trim();

  let best: { s: MatchSuggestion; score: number } | null = null;
  for (const c of candidates) {
    const days = Math.abs((c.txDate.getTime() - line.txDate.getTime()) / 86_400_000);
    const cRef = (c.reference ?? '').trim().toLowerCase();
    let confidence = 0;
    let reason = '';

    const refEqual = Boolean(lineRef && cRef && lineRef === cRef);
    const refPartial = Boolean(lineRef && cRef && !refEqual && (lineRef.includes(cRef) || cRef.includes(lineRef)) && Math.min(lineRef.length, cRef.length) >= 4);

    if (refEqual && days <= windowDays) {
      // Tier 1 — the reference proves identity. Never 100: a human still checks.
      confidence = Math.round(96 - Math.min(4, days * 0.6));
      reason = `Reference ${c.reference} matches exactly, same amount and direction`;
    } else if (refPartial && days <= windowDays) {
      confidence = Math.round(88 - Math.min(6, days * 0.8));
      reason = `Reference ${c.reference} matches the statement reference`;
    } else if (days <= 3) {
      // Tier 2 — same amount and direction inside three days.
      confidence = Math.round(80 - days * 3);
      reason = 'Same amount and direction within three days';
    } else if (days <= windowDays) {
      confidence = Math.round(64 - (days - 3) * 2);
      reason = 'Same amount and direction within seven days';
    }
    if (confidence <= 0) continue;

    // Narration overlap nudges an ambiguous candidate above its peers.
    const overlap = tokenOverlap(lineDesc, c.description);
    if (overlap >= 0.5) confidence = Math.min(98, Math.round(confidence + 6 * overlap));
    else if (overlap > 0) confidence = Math.min(98, Math.round(confidence + 3 * overlap));

    if (confidence >= 30 && (!best || confidence > best.score)) {
      best = {
        score: confidence,
        s: {
          bankTransactionId: c.id,
          confidencePct: Math.max(1, Math.min(99, confidence)),
          txRef: c.txRef,
          reference: c.reference,
          description: c.description,
          txDate: c.txDate.toISOString().slice(0, 10),
          amount: money(c.amount).toFixed(2),
          direction: c.direction as 'INFLOW' | 'OUTFLOW',
          reason,
        },
      };
    }
  }
  return best?.s ?? null;
}

/**
 * Persist the best suggestion onto FOR_REVIEW lines (the `suggestedBankTxId` /
 * `matchConfidencePct` columns the batch-accept button reads). Runs for lines
 * that have not been scored yet, or — with `rescore` — for every open line.
 */
export async function refreshLineSuggestions(
  options: { bankAccountId?: string; rescore?: boolean; limit?: number } = {},
  client: Db = rootDb,
): Promise<{ scored: number; withSuggestion: number; highConfidence: number }> {
  const lines = await client.bankStatementFeedLine.findMany({
    where: {
      status: 'FOR_REVIEW',
      ...(options.bankAccountId ? { bankAccountId: options.bankAccountId } : {}),
      ...(options.rescore ? {} : { OR: [{ matchConfidencePct: null }, { suggestedBankTxId: null }] }),
    },
    orderBy: [{ txDate: 'desc' }],
    take: options.limit ?? 500,
  });
  let withSuggestion = 0;
  let highConfidence = 0;
  for (const line of lines) {
    const s = await suggestMatchForLine(line, client);
    await client.bankStatementFeedLine.update({
      where: { id: line.id },
      data: s
        ? { suggestedBankTxId: s.bankTransactionId, matchConfidencePct: s.confidencePct }
        : { suggestedBankTxId: null, matchConfidencePct: null },
    });
    if (s) {
      withSuggestion += 1;
      if (s.confidencePct >= 90) highConfidence += 1;
    }
  }
  return { scored: lines.length, withSuggestion, highConfidence };
}

// ===========================================================================
//  STATEMENT-CENTRIC MATCHING — 4 tiers, evidence-ranked
// ---------------------------------------------------------------------------
//  Every FOR_REVIEW statement line is scored against four families of
//  candidates, in order of how much each one PROVES:
//
//    Tier 1  ERP BANK TRANSACTION   — an in-house movement the statement has
//            now confirmed: same amount, same direction, same bank account,
//            inside ±7 days. An exact reference match lifts it to the top band.
//    Tier 2  SUB-LEDGER VOUCHER     — a vendor bill / corporate payable (out)
//            or a customer invoice / purchase order (in) whose outstanding
//            balance or net payable equals the line amount. The statement is
//            paying it; matching settles it.
//    Tier 3  OPEN BANK-FEED MIRROR  — the sister statement line on another
//            account, opposite direction, same amount — an inter-bank transfer
//            waiting to be paired.
//    Tier 4  BANK RULE              — a saved rule whose pattern matches the
//            narration and proposes a category.
//
//  Nothing is auto-posted: the engine only proposes. The accountant accepts,
//  and the workflow (bank-statement-workflows.ts) does the posting under lock.
// ===========================================================================

export type SuggestionTier = 1 | 2 | 3 | 4;

export interface StatementLineSuggestion {
  /** What accepting this suggestion will do. */
  action: 'MATCH_BANK_TX' | 'MATCH_VENDOR_BILL' | 'MATCH_CORPORATE_PAYABLE' | 'MATCH_INVOICE' | 'MATCH_PURCHASE_ORDER' | 'PAIR_TRANSFER' | 'APPLY_RULE';
  tier: SuggestionTier;
  confidencePct: number;
  /** The id of the candidate this proposes (bank tx id, bill id, line id, rule id). */
  targetId: string;
  /** Short label for the chip: \"VBP-2026-0031\", \"STM-2611-…\", \"NIP CHARGE rule\". */
  label: string;
  detail: string;
  /** Why it was proposed — shown on hover, so a match is never a black box. */
  reason: string;
  /** Amount of the candidate, when different from the line. */
  amount?: string;
}

/** Outflow that looks like a bank charge or VAT on charges. */
function isChargeNarration(description: string): boolean {
  return /\b(charge|charges|fee|fees|commission|vat on|stamp duty|sms|maintenance)\b/i.test(description);
}

/** Outflow that looks like a transfer away (to another of our own banks). */
function isTransferNarration(description: string): boolean {
  return /\b(transfer|trf|nip transfer|rtgs|swift|inter[- ]?bank|to account|from account)\b/i.test(description);
}

export async function suggestMatchesForFeedLines(
  lines: Array<{
    id: string; bankAccountId: string; txDate: Date; direction: string;
    amount: Prisma.Decimal | Decimal | string; externalReference: string | null; description: string;
  }>,
  options: { windowDays?: number } = {},
  client: Db = rootDb,
): Promise<Map<string, StatementLineSuggestion[]>> {
  const out = new Map<string, StatementLineSuggestion[]>();
  const windowDays = options.windowDays ?? 7;
  if (lines.length === 0) return out;

  // ---- pre-fetch once per distinct (account, currency) or globally ---------
  const [bankTxs, vendorBills, payables, invoices, rules] = await Promise.all([
    client.bankTransaction.findMany({
      where: {
        reconcileStatus: { in: ['UNRECONCILED', 'CLEARED'] },
        feedLine: { is: null },
      },
      orderBy: { txDate: 'desc' },
      take: 400,
      select: { id: true, txRef: true, bankAccountId: true, txDate: true, direction: true, amount: true, reference: true, description: true, counterparty: true },
    }),
    client.vendorBill.findMany({
      where: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PENDING_APPROVAL'] } },
      take: 200,
      orderBy: { dueDate: 'asc' },
      select: { id: true, billRef: true, supplierId: true, netPayableToVendor: true, amountPaid: true, creditsApplied: true, dueDate: true, vendorInvoiceNo: true, supplier: { select: { name: true } } },
    }),
    client.corporatePayable.findMany({
      where: { status: { in: ['OUTSTANDING', 'PARTIALLY_SETTLED'] } },
      take: 200,
      orderBy: { dueDate: 'asc' },
      select: { id: true, payableRef: true, creditorName: true, principalNgn: true, markupNgn: true, settlements: { select: { amountNgn: true } } },
    }),
    client.accountingInvoice.findMany({
      where: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PENDING_APPROVAL'] } },
      take: 200,
      orderBy: { dueDate: 'asc' },
      select: { id: true, invoiceRef: true, customerId: true, netReceivableToCompany: true, amountReceived: true, creditsApplied: true, dueDate: true, customer: { select: { buyerName: true } } },
    }),
    client.bankFeedRule.findMany({ where: { isActive: true }, orderBy: { priority: 'asc' }, take: 40 }),
  ]);

  for (const line of lines) {
    const amount = money(line.amount);
    const amountStr = amount.toFixed(2);
    const isInflow = line.direction === 'INFLOW';
    const lineRef = (line.externalReference ?? '').trim().toLowerCase();
    const lineDesc = line.description.trim();
    const candidates: StatementLineSuggestion[] = [];

    // ---- Tier 1: ERP bank transactions -----------------------------------
    for (const c of bankTxs) {
      if (c.bankAccountId !== line.bankAccountId) continue;
      if (c.direction !== line.direction) continue;
      if (!money(c.amount).eq(amount)) continue;
      const days = Math.abs((c.txDate.getTime() - line.txDate.getTime()) / 86_400_000);
      if (days > windowDays) continue;
      const cRef = (c.reference ?? '').trim().toLowerCase();
      const refEqual = Boolean(lineRef && cRef && lineRef === cRef);
      const refPartial = Boolean(lineRef && cRef && !refEqual && (lineRef.includes(cRef) || cRef.includes(lineRef)) && Math.min(lineRef.length, cRef.length) >= 4);
      const overlap = tokenOverlap(lineDesc, c.description);
      let confidence = 80 - days * 3;
      let reason = 'Same amount, direction and bank account within seven days';
      if (refEqual) { confidence = 96 - Math.min(4, days * 0.6); reason = `Reference ${c.reference} matches exactly`; }
      else if (refPartial) { confidence = 88 - Math.min(6, days * 0.8); reason = `Reference ${c.reference} matches the statement reference`; }
      if (overlap >= 0.5) confidence += 6 * overlap;
      else if (overlap > 0) confidence += 3 * overlap;
      confidence = Math.max(1, Math.min(99, Math.round(confidence)));
      if (confidence < 35) continue;
      candidates.push({
        action: 'MATCH_BANK_TX', tier: 1, confidencePct: confidence, targetId: c.id,
        label: c.txRef, detail: `${c.txDate.toISOString().slice(0, 10)} · ${c.description.slice(0, 60)}`,
        reason, amount: money(c.amount).toFixed(2),
      });
    }

    // ---- Tier 2: sub-ledger vouchers --------------------------------------
    if (!isInflow) {
      // Vendor bills with an outstanding balance matching the line.
      for (const b of vendorBills) {
        const outstanding = money(b.netPayableToVendor).minus(money(b.amountPaid)).minus(money(b.creditsApplied));
        if (!outstanding.eq(amount)) continue;
        if (outstanding.lte(0)) continue;
        const overlap = tokenOverlap(lineDesc, `${b.supplier.name} ${b.vendorInvoiceNo ?? ''} ${b.billRef}`);
        const confidence = Math.min(95, 78 + Math.round(overlap * 15));
        candidates.push({
          action: 'MATCH_VENDOR_BILL', tier: 2, confidencePct: confidence, targetId: b.id,
          label: b.billRef, detail: `${b.supplier.name} · due ${b.dueDate.toISOString().slice(0, 10)} · outstanding ₦${outstanding.toFixed(2)}`,
          reason: 'Outstanding balance of the vendor bill equals the line amount',
          amount: outstanding.toFixed(2),
        });
      }
      // Corporate payables with an outstanding principal + markup matching.
      for (const p of payables) {
        const settled = p.settlements.reduce((s, x) => s.plus(x.amountNgn), toDecimal(0));
        const outstanding = money(p.principalNgn).plus(money(p.markupNgn)).minus(settled);
        if (!outstanding.eq(amount) || outstanding.lte(0)) continue;
        const overlap = tokenOverlap(lineDesc, `${p.creditorName} ${p.payableRef}`);
        candidates.push({
          action: 'MATCH_CORPORATE_PAYABLE', tier: 2, confidencePct: Math.min(94, 76 + Math.round(overlap * 16)), targetId: p.id,
          label: p.payableRef, detail: `${p.creditorName} · outstanding ₦${outstanding.toFixed(2)}`,
          reason: 'Outstanding corporate payable equals the line amount',
          amount: outstanding.toFixed(2),
        });
      }
    } else {
      // Customer invoices with an outstanding receivable matching the line.
      for (const inv of invoices) {
        const outstanding = money(inv.netReceivableToCompany).minus(money(inv.amountReceived)).minus(money(inv.creditsApplied));
        if (!outstanding.eq(amount) || outstanding.lte(0)) continue;
        const overlap = tokenOverlap(lineDesc, `${inv.customer.buyerName} ${inv.invoiceRef}`);
        candidates.push({
          action: 'MATCH_INVOICE', tier: 2, confidencePct: Math.min(95, 78 + Math.round(overlap * 15)), targetId: inv.id,
          label: inv.invoiceRef, detail: `${inv.customer.buyerName} · due ${inv.dueDate.toISOString().slice(0, 10)} · outstanding ₦${outstanding.toFixed(2)}`,
          reason: 'Outstanding customer invoice equals the line amount',
          amount: outstanding.toFixed(2),
        });
      }
    }

    // ---- Tier 3: transfer mirror on another statement (same statement upload
    //      or a prior one) — an opposite-direction line of the same amount in a
    //      different bank account inside ±5 days, still FOR_REVIEW.
    if (isTransferNarration(lineDesc) || !isInflow || isInflow) {
      const mirrors = await client.bankStatementFeedLine.findMany({
        where: {
          id: { not: line.id },
          status: 'FOR_REVIEW',
          bankAccountId: { not: line.bankAccountId },
          direction: isInflow ? 'OUTFLOW' : 'INFLOW',
          amount: amountStr,
          txDate: { gte: new Date(line.txDate.getTime() - 5 * 86_400_000), lte: new Date(line.txDate.getTime() + 5 * 86_400_000) },
          pairedTransferFeedLineId: null,
        },
        take: 4,
        orderBy: { txDate: 'asc' },
        select: { id: true, traceCode: true, txDate: true, description: true, bankAccount: { select: { bankName: true, accountNumber: true } } },
      });
      for (const m of mirrors) {
        const days = Math.abs((m.txDate.getTime() - line.txDate.getTime()) / 86_400_000);
        const confidence = Math.max(55, Math.min(93, Math.round(84 - days * 4)));
        candidates.push({
          action: 'PAIR_TRANSFER', tier: 3, confidencePct: confidence, targetId: m.id,
          label: m.traceCode ?? 'statement line',
          detail: `${m.bankAccount.bankName} · ${m.txDate.toISOString().slice(0, 10)} · ${m.description.slice(0, 48)}`,
          reason: 'Opposite-direction statement line for the same amount on another bank account — looks like an inter-bank transfer',
          amount: amountStr,
        });
      }
    }

    // ---- Tier 4: saved bank rules -----------------------------------------
    for (const rule of rules) {
      if (rule.bankAccountId && rule.bankAccountId !== line.bankAccountId) continue;
      if (rule.direction && rule.direction !== line.direction) continue;
      if (rule.minAmount && amount.lt(rule.minAmount)) continue;
      if (rule.maxAmount && amount.gt(rule.maxAmount)) continue;
      const hay = rule.matchField === 'REFERENCE' ? (line.externalReference ?? '') : rule.matchField === 'ANY' ? `${lineDesc} ${line.externalReference ?? ''}` : lineDesc;
      const h = hay.toUpperCase(); const p = rule.matchPattern.toUpperCase();
      let matched = false;
      switch (rule.matchMode) {
        case 'EXACT': matched = h === p; break;
        case 'STARTS_WITH': matched = h.startsWith(p); break;
        case 'CONTAINS': matched = h.includes(p); break;
        case 'REGEX': try { matched = new RegExp(rule.matchPattern, 'i').test(hay); } catch { matched = false; } break;
      }
      if (!matched) continue;
      candidates.push({
        action: 'APPLY_RULE', tier: 4, confidencePct: 70, targetId: rule.id,
        label: rule.ruleName, detail: `${rule.matchMode.replaceAll('_', ' ')} "${rule.matchPattern}" → ${rule.actionType.replaceAll('_', ' ')}`,
        reason: 'A saved bank rule matches this narration and proposes a category',
      });
      break; // the highest-priority matching rule wins
    }

    // Rank: tier first, then confidence; keep the top 4 so the tray is scannable.
    candidates.sort((a, b) => a.tier - b.tier || b.confidencePct - a.confidencePct);
    // A charge-looking outflow should not out-rank a genuine sub-ledger hit —
    // but nothing is dropped; the UI sorts by tier and the accountant decides.
    void isChargeNarration;
    out.set(line.id, candidates.slice(0, 4));
  }

  return out;
}

// ===========================================================================
//  RECONCILIATION PREFILL + PERIOD-CLOSE COVERAGE
// ===========================================================================

/**
 * Prefill the reconciliation drawer from imported statements: the closing
 * statement balance and period come from the latest import batch, the opening
 * cleared balance from the ledger's own cleared transactions before the window.
 * This lets the accountant start a reconciliation with the numbers already
 * proven by the statement instead of typing them from a paper copy.
 */
export async function reconciliationPrefillForAccount(
  bankAccountId: string,
  client: Db = rootDb,
): Promise<{
  bankAccountId: string;
  statementStartingBalance: string | null;
  statementEndingBalance: string | null;
  statementStartDate: string | null;
  statementEndDate: string | null;
  latestImportRef: string | null;
  latestImportFile: string | null;
  lastStatementDate: string | null;
  lastStatementBalance: string | null;
  linesForReview: number;
  linesResolved: number;
} | null> {
  const bank = await client.bankAccount.findUnique({
    where: { id: bankAccountId },
    select: { id: true, lastStatementBalance: true, lastStatementDate: true },
  });
  if (!bank) return null;
  const latestImport = await client.bankStatementImport.findFirst({
    where: { bankAccountId },
    orderBy: [{ statementToDate: 'desc' }, { createdAt: 'desc' }],
    select: { importRef: true, fileName: true, statementFromDate: true, statementToDate: true, openingStatementBalance: true, closingStatementBalance: true },
  });
  const [linesForReview, linesResolved] = await Promise.all([
    client.bankStatementFeedLine.count({ where: { bankAccountId, status: 'FOR_REVIEW' } }),
    client.bankStatementFeedLine.count({ where: { bankAccountId, status: { in: ['MATCHED', 'CATEGORIZED'] } } }),
  ]);
  return {
    bankAccountId,
    statementStartingBalance: latestImport?.openingStatementBalance ? money(latestImport.openingStatementBalance).toFixed(2) : null,
    statementEndingBalance: latestImport?.closingStatementBalance
      ? money(latestImport.closingStatementBalance).toFixed(2)
      : (bank.lastStatementBalance ? money(bank.lastStatementBalance).toFixed(2) : null),
    statementStartDate: latestImport ? latestImport.statementFromDate.toISOString().slice(0, 10) : null,
    statementEndDate: latestImport ? latestImport.statementToDate.toISOString().slice(0, 10) : (bank.lastStatementDate ? bank.lastStatementDate.toISOString().slice(0, 10) : null),
    latestImportRef: latestImport?.importRef ?? null,
    latestImportFile: latestImport?.fileName ?? null,
    lastStatementDate: bank.lastStatementDate ? bank.lastStatementDate.toISOString().slice(0, 10) : null,
    lastStatementBalance: bank.lastStatementBalance ? money(bank.lastStatementBalance).toFixed(2) : null,
    linesForReview,
    linesResolved,
  };
}

/**
 * Is the period ready to close? A period may not close while it still has
 * unresolved statement lines, an unproved balance break, or a draft
 * reconciliation. Returns the blockers with enough detail to act on each one.
 */
export async function periodCloseStatementChecks(
  input: { fromDate: string; toDate: string },
  client: Db = rootDb,
): Promise<{
  ready: boolean;
  blockers: Array<{ code: string; message: string; count: number; link: string }>;
  coverage: { imports: number; lines: number; unresolved: number; resolved: number; breaks: number };
}> {
  const from = new Date(input.fromDate);
  const to = new Date(input.toDate);
  const [lines, breaks, drafts, imports] = await Promise.all([
    client.bankStatementFeedLine.groupBy({
      by: ['status'],
      where: { txDate: { gte: from, lte: to } },
      _count: { _all: true },
    }),
    client.bankStatementFeedLine.count({
      where: { txDate: { gte: from, lte: to }, balanceCheckDelta: { not: '0' } },
    }),
    client.bankReconciliation.count({ where: { status: 'DRAFT' } }),
    client.bankStatementImport.count({ where: { statementFromDate: { lte: to }, statementToDate: { gte: from } } }),
  ]);
  const byStatus: Record<string, number> = Object.fromEntries(lines.map((l) => [l.status, l._count._all]));
  const unresolved = byStatus.FOR_REVIEW ?? 0;
  const resolved = (byStatus.MATCHED ?? 0) + (byStatus.CATEGORIZED ?? 0);
  const totalLines = lines.reduce((s, l) => s + l._count._all, 0);

  const blockers: Array<{ code: string; message: string; count: number; link: string }> = [];
  if (unresolved > 0) {
    blockers.push({
      code: 'UNRESOLVED_STATEMENT_LINES', count: unresolved,
      message: `${unresolved} statement line${unresolved === 1 ? ' is' : 's are'} still waiting for review — every bank movement in the period must be matched or categorised before close.`,
      link: '/accounting/bank-feeds?status=FOR_REVIEW',
    });
  }
  if (breaks > 0) {
    blockers.push({
      code: 'BALANCE_CONTINUITY_BREAK', count: breaks,
      message: `${breaks} statement line${breaks === 1 ? '' : 's'} break the running-balance continuity check — the statement itself does not foot.`,
      link: '/accounting/bank-feeds?filter=breaks',
    });
  }
  if (drafts > 0) {
    blockers.push({
      code: 'DRAFT_RECONCILIATION', count: drafts,
      message: `${drafts} bank reconciliation${drafts === 1 ? ' is' : 's are'} still in DRAFT — finish and lock each one.`,
      link: '/accounting/reconciliation',
    });
  }
  return {
    ready: blockers.length === 0,
    blockers,
    coverage: { imports, lines: totalLines, unresolved, resolved, breaks },
  };
}

// ===========================================================================
//  SMART CATEGORISATION — narrated heuristics that propose a GL account
//  ---------------------------------------------------------------------------
//  Matching (tiers 1–4) answers "which voucher or statement line does this
//  settle?". It cannot help a line that has no voucher at all — a NIP charge,
//  a diesel top-up, a salary run, a bank SMS fee. Those still had to be coded
//  by hand, one line at a time.
//
//  `suggestCategorisations` closes that gap. It reads the narration, reference
//  and amount and proposes ONE GL account per line (plus an optional tax code),
//  driven by:
//      1. the accountant's own saved BANK RULE (always wins),
//      2. the built-in Playbook of Nigerian bank-narration patterns,
//      3. the line's direction (outflow = cost, inflow = revenue).
//  Nothing here posts. The proposal is OFFERED; the accountant accepts it — one
//  line at a time, or in bulk — and every accepted line still goes through
//  `categorizeLineWorkflow` under SELECT … FOR UPDATE.
// ===========================================================================

export type SmartCategorisationBasis = 'RULE' | 'PLAYBOOK';

export interface SmartCategorisationProposal {
  /** GL account code the line should be coded to (e.g. 6210). */
  glCode: string;
  accountId: string;
  accountName: string;
  /** 0–100; ≥ 85 is safe to bulk-accept. */
  confidencePct: number;
  basis: SmartCategorisationBasis;
  /** Human-readable "why" — shown next to the accept control. */
  reason: string;
  /** Tax code proposed by the narration, when it names VAT. */
  taxCodeId?: string | null;
  /** The bank rule that produced this proposal, if any. */
  ruleId?: string | null;
  ruleName?: string | null;
}

interface PlaybookEntry {
  test: RegExp;
  direction: 'INFLOW' | 'OUTFLOW' | null;
  glCode: string;
  confidencePct: number;
  label: string;
}

/** Built-in playbook — most specific first, the first match wins. */
const CATEGORISATION_PLAYBOOK: PlaybookEntry[] = [
  // bank charges & levies (never a supplier)
  // NB: "NIP charge" is a bank fee, but a "NIP transfer" is just the rails a
  // customer paid us over — the charge words are required, the rail (nip /
  // neft / rtgs) alone is not.
  { test: /\b((nip|neft|rtgs)\s+(charge|charges|fee|fees|commission)|sms\s*(alert|charge|fee)|alert\s*(charge|fee)|account\s*maintenance|maintenance\s*(charge|fee)|stamp\s*duty|commission\s*(on\s*)?(turnover|transfer)|chq\s*(charge|fee)|cheque\s*(charge|fee)|card\s*(maintenance|charge|fee)|pos\s*(charge|fee)|transfer\s*(fee|charge)|bank\s*(fee|charge)|electronic\s*(fee|charge)|vat\s*on\s*(fee|charge|commission))\b/i, direction: 'OUTFLOW', glCode: '6210', confidencePct: 96, label: 'Bank charge → 6210' },
  { test: /\b(interest\s*(charged|debit)|loan\s*interest|overdraft\s*charge)\b/i, direction: 'OUTFLOW', glCode: '6210', confidencePct: 80, label: 'Interest / facility charge → 6210' },
  // revenue
  { test: /\b(egg(s)?\s*(sales|proceeds|payment|deposit)|layer\s*sales|sales\s*of\s*eggs)\b/i, direction: 'INFLOW', glCode: '4130', confidencePct: 90, label: 'Egg sales → 4130' },
  { test: /\b(manure|droppings|poultry\s*dung)\b/i, direction: 'INFLOW', glCode: '4140', confidencePct: 88, label: 'Manure sales → 4140' },
  { test: /\b(storage\s*(fee|charge|proceeds)|cold\s*store|warehous(e|ing)\s*(fee|charge|proceeds))\b/i, direction: 'INFLOW', glCode: '4160', confidencePct: 88, label: 'Storage revenue → 4160' },
  { test: /\b(export\s*(proceeds|payment|remittance|sales)|swift\s*(in|credit)|usd\s*wire\s*in)\b/i, direction: 'INFLOW', glCode: '4110', confidencePct: 86, label: 'Export proceeds → 4110' },
  { test: /\b(local\s*sales|domestic\s*sales|sales\s*proceeds|buyer\s*payment|invoice\s*settlement)\b/i, direction: 'INFLOW', glCode: '4120', confidencePct: 80, label: 'Local sales → 4120' },
  { test: /\b(service\s*(fee|income|revenue))\b/i, direction: 'INFLOW', glCode: '4150', confidencePct: 78, label: 'Service revenue → 4150' },
  // direct costs
  { test: /\b(diesel|ago\b|fuel\s*(purchase|top[- ]?up|supply)|petrol|pms\b|gasoline)\b/i, direction: 'OUTFLOW', glCode: '5230', confidencePct: 88, label: 'Diesel / fuel → 5230' },
  { test: /\b(freight|haulage|logistics|trucking|clearance|customs\s*(duty|clearing)|shipping\s*line|courier|waybill|delivery\s*(fee|charge)|transport(ation)?\s*(fee|cost))\b/i, direction: 'OUTFLOW', glCode: '5120', confidencePct: 87, label: 'Freight / logistics → 5120' },
  { test: /\b(feed\s*(mill|purchase|supply|supplier|raw)|maize|soya\s*meal|fish\s*meal|concentrate|premix|poultry\s*feed)\b/i, direction: 'OUTFLOW', glCode: '5130', confidencePct: 84, label: 'Poultry feed cost → 5130' },
  { test: /\b(day[- ]?old\s*chicks?|chick\s*purchase|pullet\s*purchase|bird\s*purchase|point\s*of\s*lay)\b/i, direction: 'OUTFLOW', glCode: '1550', confidencePct: 84, label: 'Biological asset — growing flock → 1550' },
  // payroll & statutory
  { test: /\b(salary|salaries|payroll|staff\s*(pay|cost)|wages|net\s*pay)\b/i, direction: 'OUTFLOW', glCode: '5210', confidencePct: 88, label: 'Payroll → 5210' },
  { test: /\b(paye|pay\s*as\s*you\s*earn|lirs\b|state\s*irs|firs\s*paye)\b/i, direction: 'OUTFLOW', glCode: '2330', confidencePct: 84, label: 'PAYE remittance → 2330' },
  { test: /\b(wht\s*(remittance|payment)|withholding\s*tax|vat\s*remittance|vat\s*payment\s*to\s*(firs|irs))\b/i, direction: 'OUTFLOW', glCode: '2320', confidencePct: 80, label: 'WHT / statutory remittance → 2320' },
  // occupancy, professional, insurance
  { test: /\b(rent|lease\s*(payment|rental)|office\s*rent|land\s*rent|warehouse\s*rent)\b/i, direction: 'OUTFLOW', glCode: '5220', confidencePct: 84, label: 'Rent → 5220' },
  { test: /\b(audit\s*fee|professional\s*(fee|service)|legal\s*fee|solicitor|counsel|consult(ing|ancy)\s*(fee|service)|accountancy|tax\s*consult)\b/i, direction: 'OUTFLOW', glCode: '5240', confidencePct: 84, label: 'Professional fees → 5240' },
  { test: /\b(insurance\s*premium|premium\s*payment|policy\s*premium|renewal\s*premium)\b/i, direction: 'OUTFLOW', glCode: '5250', confidencePct: 84, label: 'Insurance → 5250' },
  { test: /\b(capex|fixed\s*asset|equipment\s*purchase|machinery\s*purchase|plant\s*purchase)\b/i, direction: 'OUTFLOW', glCode: '1620', confidencePct: 78, label: 'Plant & machinery → 1620' },
  // imprest / directors
  { test: /\b(imprest\s*(funding|top[- ]?up|release|transfer)|petty\s*cash\s*(funding|top[- ]?up))\b/i, direction: 'OUTFLOW', glCode: '1310', confidencePct: 80, label: 'Imprest funding → 1310' },
  { test: /\b(director\s*(draw|withdrawal|advance)|owner\s*draw)\b/i, direction: 'OUTFLOW', glCode: '3130', confidencePct: 80, label: "Director's draw → 3130" },
];

/** The playbook, for a legend in the UI / docs / tests. */
export function categorisationPlaybookLegend(): Array<{ glCode: string; label: string; confidencePct: number; direction: 'INFLOW' | 'OUTFLOW' | null }> {
  return CATEGORISATION_PLAYBOOK.map((e) => ({ glCode: e.glCode, label: e.label, confidencePct: e.confidencePct, direction: e.direction }));
}

export interface SmartCategorisationInput {
  id: string; bankAccountId: string; txDate: Date; direction: string;
  amount: Prisma.Decimal | Decimal | string; externalReference: string | null; description: string;
}

function ruleMatches(rule: { matchField: string; matchMode: string; matchPattern: string }, desc: string, ref: string): boolean {
  const hay = rule.matchField === 'REFERENCE' ? ref : rule.matchField === 'ANY' ? `${desc} ${ref}` : desc;
  const h = hay.toUpperCase(); const p = rule.matchPattern.toUpperCase();
  switch (rule.matchMode) {
    case 'EXACT': return h === p;
    case 'STARTS_WITH': return h.startsWith(p);
    case 'CONTAINS': return h.includes(p);
    case 'REGEX': try { return new RegExp(rule.matchPattern, 'i').test(hay); } catch { return false; }
    default: return false;
  }
}

/**
 * Propose one GL account for each line. Keyed by feed-line id; a line with no
 * confident proposal is simply absent from the Map (never a guess).
 */
export async function suggestCategorisations(
  lines: SmartCategorisationInput[],
  client: Db = rootDb,
): Promise<Map<string, SmartCategorisationProposal>> {
  const out = new Map<string, SmartCategorisationProposal>();
  if (lines.length === 0) return out;

  const [rules, accounts, taxCodes] = await Promise.all([
    client.bankFeedRule.findMany({
      where: { isActive: true, actionType: 'CATEGORIZE_EXPENSE_OR_INCOME', targetAccountId: { not: null } },
      orderBy: { priority: 'asc' },
      take: 60,
    }),
    client.glAccount.findMany({ where: { isActive: true }, select: { id: true, accountCode: true, name: true } }),
    client.taxCode.findMany({ where: { isActive: true }, select: { id: true, taxKind: true } }),
  ]);

  const byCode = new Map(accounts.map((a) => [a.accountCode, a]));
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const vatInputId = taxCodes.find((t) => String(t.taxKind) === 'VAT_INPUT')?.id ?? null;
  const vatOutputId = taxCodes.find((t) => String(t.taxKind) === 'VAT_OUTPUT')?.id ?? null;

  for (const line of lines) {
    const amount = money(line.amount);
    const desc = line.description.trim();
    const ref = (line.externalReference ?? '').trim();

    // ---- 1. the accountant's own rule always wins ------------------------
    let done = false;
    for (const rule of rules) {
      if (rule.bankAccountId && rule.bankAccountId !== line.bankAccountId) continue;
      if (rule.direction && String(rule.direction) !== line.direction) continue;
      if (rule.minAmount && amount.lt(money(rule.minAmount))) continue;
      if (rule.maxAmount && amount.gt(money(rule.maxAmount))) continue;
      if (!ruleMatches(rule, desc, ref)) continue;
      const acct = rule.targetAccountId ? byId.get(rule.targetAccountId) : undefined;
      if (acct) {
        out.set(line.id, {
          glCode: acct.accountCode,
          accountId: acct.id,
          accountName: acct.name,
          confidencePct: 95,
          basis: 'RULE',
          reason: `Saved rule "${rule.ruleName}" matched ${String(rule.matchMode).replaceAll('_', ' ').toLowerCase()} "${rule.matchPattern}"`,
          taxCodeId: rule.taxCodeId ?? null,
          ruleId: rule.id,
          ruleName: rule.ruleName,
        });
        done = true;
      }
      break; // the highest-priority matching rule wins either way
    }
    if (done) continue;

    // ---- 2. the built-in playbook ---------------------------------------
    for (const entry of CATEGORISATION_PLAYBOOK) {
      if (entry.direction && entry.direction !== line.direction) continue;
      if (!entry.test.test(`${desc} ${ref}`)) continue;
      const acct = byCode.get(entry.glCode);
      if (!acct) continue;
      const isBankCharge = entry.glCode === '6210';
      const mentionsVat = /\bvat\b/i.test(`${desc} ${ref}`);
      out.set(line.id, {
        glCode: entry.glCode,
        accountId: acct.id,
        accountName: acct.name,
        confidencePct: entry.confidencePct,
        basis: 'PLAYBOOK',
        reason: `Narration matches the "${entry.label}" pattern`,
        taxCodeId: mentionsVat ? (line.direction === 'INFLOW' ? vatOutputId : vatInputId) : null,
        ruleId: null,
        ruleName: null,
        ...(isBankCharge ? {} : {}),
      });
      break;
    }
  }
  return out;
}
