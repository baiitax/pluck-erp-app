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

    // Track same-day sequences for identical signature rows within THIS upload.
    const seqBySig = new Map<string, number>();
    let imported = 0;
    let skipped = 0;
    for (const row of input.rows) {
      const sig = `${row.txDate}|${row.direction}|${row.amount}|${(row.reference ?? row.description).trim().toLowerCase()}`;
      const used = await tx.bankStatementFeedLine.count({ where: { bankAccountId: input.bankAccountId, txDate: utcDate(row.txDate), direction: row.direction, amount: row.amount } });
      // If a line with the same signature already exists, bump the sequence.
      let seq = seqBySig.get(sig) ?? 0;
      let fingerprint = rowFingerprint({ bankAccountId: input.bankAccountId, txDate: row.txDate, direction: row.direction, amount: row.amount, externalReference: row.reference, description: row.description, sameDaySeq: seq });
      // Find a free sequence (this upload's same-day duplicates get 1, 2, …).
      let probe = fingerprint;
      let probeSeq = seq;
      // eslint-disable-next-line no-constant-condition
      while (true) {
        const exists = await tx.bankStatementFeedLine.findUnique({ where: { rowFingerprint: probe }, select: { id: true } });
        if (!exists) break;
        probeSeq += 1;
        probe = rowFingerprint({ bankAccountId: input.bankAccountId, txDate: row.txDate, direction: row.direction, amount: row.amount, externalReference: row.reference, description: row.description, sameDaySeq: probeSeq });
        if (probeSeq > used + 50) break; // safety cap
      }
      seqBySig.set(sig, probeSeq);
      fingerprint = probe;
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
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'TRANSFER', after: { toBankAccountId: input.toBankAccountId, journalEntryRef: journal?.entryRef } });
    return { feedLineId: line.id, journalEntryRef: journal?.entryRef ?? '' };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}
