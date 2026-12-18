'use server';

/**
 * ============================================================================
 *  ACCOUNTING MODULE — SERVER ACTIONS
 *  ---------------------------------------------------------------------------
 *  Every action re-checks the role on the server (the page guard is a
 *  convenience, not the control):
 *
 *    ACCOUNTANT  (maker)  — draft journals, import & categorise bank feeds,
 *                           draft bills / invoices, budgets, statements.
 *                           May NOT approve/post adjusting journals, override a
 *                           control account, release vendor payments, issue
 *                           credit notes or lock a fiscal period.
 *    CFO/DIRECTOR (checker) — approve & post journals, release bill payments,
 *                           issue credit notes, lock/unlock fiscal periods,
 *                           override control accounts (with a reason).
 *
 *  maker-checker writes go through `assertDualControl` inside the services so a
 *  hand-crafted POST cannot bypass them. Every write is audit-logged.
 * ============================================================================
 */

import { revalidatePath } from 'next/cache';

import { describeActionError } from '@/lib/action-error-text';
import { can, type Role } from '@/lib/rbac';
import { requireActionSession } from '@/lib/session';
import {
  approveManualJournal,
  createManualJournal,
  createRecurringTemplate,
  rejectManualJournal,
  reversePostedJournal,
  runDueAutoReversals,
  runDueRecurringTemplates,
} from '@/services/accounting/journal-service';
import {
  approveVendorBill,
  createVendorBill,
  createVendorCreditNote,
  payVendorBills,
} from '@/services/accounting/ap-service';
import {
  approveAccountingInvoice,
  createAccountingInvoice,
  createCustomerCreditNote,
  recordInvoiceReceipt,
} from '@/services/accounting/ar-service';
import {
  categorizeFeedLine,
  excludeFeedLine,
  importStatement,
  matchFeedLine,
  parseStatementCsv,
  recordBankTransfer,
  refreshLineSuggestions,
  type ParsedStatementRow,
  undoCategorizeFeedLine,
  type CsvColumnMap,
} from '@/services/accounting/bank-feed-engine';
import { db as rootDb } from '@/lib/db';
import { utcDate } from '@/services/accounting/posting-engine';
import { allocateRef } from '@/lib/ref-sequence';
import { recordAuditLog } from '@/services/audit-service';
import type { BusinessDivision } from '@/services/accounting/types';

// ---------------------------------------------------------------------------
//  Shared helpers
// ---------------------------------------------------------------------------

export interface AccountingActionState {
  error?: string;
  ok?: boolean;
  message?: string;
  /** Optional document reference the UI can show in the toast. */
  ref?: string;
}

const ACCOUNTING_ROLES: Role[] = ['DIRECTOR', 'CFO', 'ACCOUNTANT'];

/**
 * Resolve the acting session and assert it holds one of the given permissions.
 * Used as the first line of every action — the page guard is not enough.
 */
async function actingSession(permission: 'accounting.read' | 'accounting.capture' | 'accounting.approve') {
  const session = await requireActionSession(permission);
  if (!ACCOUNTING_ROLES.includes(session.role)) {
    throw new Error('FORBIDDEN: accounting');
  }
  return session;
}

function num(form: FormData, key: string): string {
  return String(form.get(key) ?? '').trim();
}

function optNum(form: FormData, key: string): number | null {
  const v = num(form, key);
  if (v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function division(form: FormData, key = 'division', fallback: BusinessDivision = 'CORPORATE_HQ'): BusinessDivision {
  const v = num(form, key);
  return v === 'AGRO_EXPORT' || v === 'POULTRY_FARM' || v === 'CORPORATE_HQ' ? v : fallback;
}

function revalidateAccounting(): void {
  revalidatePath('/accounting');
  revalidatePath('/accounting/journals');
  revalidatePath('/accounting/payables');
  revalidatePath('/accounting/receivables');
  revalidatePath('/accounting/bank-feeds');
  revalidatePath('/accounting/reconciliation');
  revalidatePath('/accounting/reports');
  revalidatePath('/accounting/period-close');
}

// ===========================================================================
//  1. MANUAL JOURNALS
// ===========================================================================

/**
 * Create a manual journal. A maker submits it into PENDING_APPROVAL; the CFO
 * or Director may post it directly (the service records the approver and runs
 * the dual-control check).
 */
export async function createManualJournalAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const entryDate = num(form, 'entryDate');
    const memo = num(form, 'memo');
    if (!entryDate) return { error: 'Choose a posting date.' };
    if (memo.length < 4) return { error: 'Give the journal a short memo so the audit trail is readable.' };

    // Lines arrive as repeated `glAccountId[]`, `debit[]`, `credit[]`, `division[]`.
    const accountIds = form.getAll('glAccountId').map((v) => String(v));
    const debits = form.getAll('debit').map((v) => String(v));
    const credits = form.getAll('credit').map((v) => String(v));
    const divisions = form.getAll('lineDivision').map((v) => String(v));
    const lineMemos = form.getAll('lineMemo').map((v) => String(v));

    const lines = accountIds.map((id, i) => ({
      glAccountId: id,
      debitNgn: debits[i] || '0',
      creditNgn: credits[i] || '0',
      division: (divisions[i] as BusinessDivision) ?? 'CORPORATE_HQ',
      memo: lineMemos[i] || null,
    })).filter((l) => l.glAccountId && (Number(l.debitNgn) > 0 || Number(l.creditNgn) > 0));
    if (lines.length < 2) return { error: 'A journal needs at least two lines (a debit and a credit).' };

    const wantsDirectPost = can(session.role, 'accounting.approve') && form.get('postImmediately') === 'on';
    const result = await createManualJournal({
      entryDate, memo, division: division(form), journalType: (num(form, 'journalType') || 'MANUAL_GENERAL') as never,
      referenceNo: num(form, 'referenceNo') || null,
      isAutoReversing: form.get('isAutoReversing') === 'on',
      autoReverseDate: num(form, 'autoReverseDate') || null,
      allowControlAccountOverride: can(session.role, 'accounting.approve') && form.get('allowControlAccountOverride') === 'on',
      overrideReason: num(form, 'overrideReason') || null,
      submitForApproval: !wantsDirectPost,
      lines: lines.map((l) => ({
        glAccountId: l.glAccountId, division: l.division,
        debitNgn: Number(l.debitNgn) > 0 ? l.debitNgn : '0',
        creditNgn: Number(l.creditNgn) > 0 ? l.creditNgn : '0',
        memo: l.memo,
      })),
    }, { userId: session.userId, role: session.role });

    revalidateAccounting();
    return { ok: true, message: result.approvalStatus === 'APPROVED_POSTED' ? `Journal ${result.entryRef} posted.` : `Journal ${result.entryRef} submitted for approval.`, ref: result.entryRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR approve a pending manual journal. */
export async function approveManualJournalAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const journalEntryId = num(form, 'journalEntryId');
    if (!journalEntryId) return { error: 'Choose a journal to approve.' };
    const result = await approveManualJournal({ journalEntryId }, { userId: session.userId, role: session.role });
    revalidateAccounting();
    return { ok: true, message: `Journal ${result.entryRef} approved and posted.`, ref: result.entryRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR reject a pending manual journal with a reason. */
export async function rejectManualJournalAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const journalEntryId = num(form, 'journalEntryId');
    const reason = num(form, 'reason');
    if (!journalEntryId) return { error: 'Choose a journal to reject.' };
    if (reason.length < 4) return { error: 'Give a short reason for rejecting the journal.' };
    await rejectManualJournal({ journalEntryId, reason }, { userId: session.userId, role: session.role });
    revalidateAccounting();
    return { ok: true, message: 'Journal rejected.' };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR reverse a posted journal. */
export async function reversePostedJournalAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const journalEntryId = num(form, 'journalEntryId');
    const reason = num(form, 'reason');
    const reversalDate = num(form, 'reversalDate');
    if (!journalEntryId) return { error: 'Choose a journal to reverse.' };
    if (reason.length < 4) return { error: 'Give a short reason for reversing the journal.' };
    const result = await reversePostedJournal({ journalEntryId, reason, reversalDate: reversalDate || new Date().toISOString().slice(0, 10) }, { userId: session.userId, role: session.role });
    revalidateAccounting();
    return { ok: true, message: `Reversal journal ${result.reversalEntryRef} posted.`, ref: result.reversalEntryRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR run the due auto-reversals (idempotent). */
export async function runAutoReversalsAction(_prev: AccountingActionState): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const asOf = new Date().toISOString().slice(0, 10);
    const result = await runDueAutoReversals(asOf, { userId: session.userId, role: session.role });
    revalidateAccounting();
    return { ok: true, message: result.reversed === 0 ? 'No auto-reversals are due.' : `${result.reversed} auto-reversal(s) posted.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Create a recurring journal template (maker). */
export async function createRecurringTemplateAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const templateName = num(form, 'templateName');
    const memo = num(form, 'memo');
    const frequency = num(form, 'frequency') as 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'ANNUALLY';
    const startDate = num(form, 'startDate');
    if (templateName.length < 4) return { error: 'Give the template a name.' };
    if (!startDate) return { error: 'Choose the first run date.' };
    const debitAccountId = num(form, 'debitAccountId');
    const creditAccountId = num(form, 'creditAccountId');
    const amount = num(form, 'amount');
    if (!debitAccountId || !creditAccountId) return { error: 'Choose the debit and credit accounts.' };
    if (!(Number(amount) > 0)) return { error: 'Enter a positive amount.' };
    const result = await createRecurringTemplate({
      templateName, memo, frequency, startDate,
      endDate: num(form, 'endDate') || null,
      lines: [
        { glAccountId: debitAccountId, division: division(form), debitNgn: amount, creditNgn: '0' },
        { glAccountId: creditAccountId, division: division(form), debitNgn: '0', creditNgn: amount },
      ],
    }, { userId: session.userId, role: session.role });
    revalidateAccounting();
    return { ok: true, message: `Recurring template ${result.templateRef} created.`, ref: result.templateRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR generate the journals due from recurring templates. */
export async function runRecurringTemplatesAction(_prev: AccountingActionState): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const asOf = new Date().toISOString().slice(0, 10);
    const result = await runDueRecurringTemplates(asOf, { userId: session.userId, role: session.role });
    revalidateAccounting();
    return { ok: true, message: result.generated === 0 ? 'No recurring journals are due.' : `${result.generated} recurring journal(s) generated.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  2. BANK FEED
// ===========================================================================

/** Parse an uploaded CSV server-side, then import the rows into the bank account. */
export async function importBankStatementAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const bankAccountId = num(form, 'bankAccountId');
    const fileName = num(form, 'fileName') || 'statement.csv';
    const csvText = num(form, 'csvText');
    const rowsJson = num(form, 'rowsJson');
    const columnMapRaw = num(form, 'columnMap');
    if (!bankAccountId) return { error: 'Choose the bank account this statement belongs to.' };

    // Preferred path: the reviewed rows the upload drawer showed the accountant.
    // They were already parsed, de-duplicated and validated from the .xlsx or
    // CSV by `/api/accounting/bank-feeds/parse`; importing them verbatim means
    // the ledger receives exactly the rows that were previewed.
    let rows: ParsedStatementRow[] = [];
    if (rowsJson) {
      let parsedRows: unknown;
      try { parsedRows = JSON.parse(rowsJson); } catch { return { error: 'The reviewed statement rows could not be read. Re-open the import drawer.' }; }
      if (!Array.isArray(parsedRows) || parsedRows.length === 0) return { error: 'There are no reviewed rows to import. Upload the statement again.' };
      if (parsedRows.length > 20_000) return { error: 'Too many rows in one import — split the statement by month.' };
      rows = parsedRows
        .map((r) => {
          const o = r as Partial<ParsedStatementRow>;
          const txDate = String(o.txDate ?? '');
          const direction = o.direction === 'INFLOW' ? 'INFLOW' : o.direction === 'OUTFLOW' ? 'OUTFLOW' : null;
          const amount = Number(o.amount);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(txDate) || !direction || !Number.isFinite(amount) || amount <= 0) return null;
          return {
            txDate,
            description: String(o.description ?? '').slice(0, 400) || '(no description)',
            reference: o.reference ? String(o.reference).slice(0, 120) : null,
            direction,
            amount: amount.toFixed(2),
            runningBalance: o.runningBalance ? Number(o.runningBalance).toFixed(2) : null,
          } as ParsedStatementRow;
        })
        .filter((r): r is ParsedStatementRow => r !== null);
      if (rows.length === 0) return { error: 'None of the reviewed rows are valid — upload the statement again.' };
    } else {
      // Legacy path: a pasted CSV with an explicit column map.
      if (!csvText) return { error: 'Paste or upload the statement CSV first.' };
      let columnMap: CsvColumnMap;
      try { columnMap = JSON.parse(columnMapRaw) as CsvColumnMap; } catch { return { error: 'The column map is not valid JSON.' }; }
      if (!columnMap.date || !columnMap.description) return { error: 'The column map must name at least the date and description columns.' };
      rows = parseStatementCsv(csvText, columnMap);
      if (rows.length === 0) return { error: 'No statement rows could be read — check the header names in the column map.' };
    }

    const dates = rows.map((r) => r.txDate).sort();
    const result = await importStatement({ bankAccountId, fileName, fromDate: dates[0]!, toDate: dates[dates.length - 1]!, rows }, { userId: session.userId, role: session.role });
    // Score the new lines straight away so the review queue opens with a
    // suggestion on every row that has a plausible ERP counterpart.
    const scored = await refreshLineSuggestions({ bankAccountId, rescore: true, limit: 500 });
    revalidatePath('/accounting/bank-feeds');
    const suggestionNote = scored.withSuggestion > 0 ? ` ${scored.withSuggestion} line(s) have a suggested match (${scored.highConfidence} at ≥90%).` : '';
    return { ok: true, message: `${result.imported} statement line(s) imported (${result.skipped} duplicate(s) skipped).${suggestionNote}`, ref: result.importRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** 1-click match: link a feed line to an ERP bank transaction. */
export async function matchFeedLineAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const feedLineId = num(form, 'feedLineId');
    const bankTransactionId = num(form, 'bankTransactionId');
    if (!feedLineId || !bankTransactionId) return { error: 'Pick a statement line and a matching transaction.' };
    await matchFeedLine({ feedLineId, bankTransactionId }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/bank-feeds');
    revalidatePath('/accounting/reconciliation');
    return { ok: true, message: 'Statement line matched.' };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Categorise a feed line — single account or a multi-line split with VAT. */
export async function categorizeFeedLineAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const feedLineId = num(form, 'feedLineId');
    if (!feedLineId) return { error: 'Choose a statement line to categorise.' };
    const accountIds = form.getAll('glAccountId').map((v) => String(v));
    const amounts = form.getAll('amount').map((v) => String(v));
    const divisions = form.getAll('lineDivision').map((v) => String(v));
    const memos = form.getAll('lineMemo').map((v) => String(v));
    const legs = accountIds.map((id, i) => ({ glAccountId: id, division: (divisions[i] as BusinessDivision) ?? 'CORPORATE_HQ', amount: amounts[i] || '0', memo: memos[i] || null })).filter((l) => l.glAccountId && Number(l.amount) > 0);
    if (legs.length === 0) return { error: 'Pick at least one account and amount.' };
    const result = await categorizeFeedLine({ feedLineId, legs, vatAmount: num(form, 'vatAmount') || undefined, vatTaxCodeId: num(form, 'vatTaxCodeId') || null }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/bank-feeds');
    return { ok: true, message: `Categorised — journal ${result.journalEntryRef} posted.`, ref: result.journalEntryRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Exclude a feed line with a reason. */
export async function excludeFeedLineAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const feedLineId = num(form, 'feedLineId');
    const reason = num(form, 'reason');
    if (!feedLineId) return { error: 'Choose a statement line.' };
    await excludeFeedLine({ feedLineId, reason }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/bank-feeds');
    return { ok: true, message: 'Line excluded.' };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Undo a categorisation (voids the journal, returns the line to review). */
export async function undoCategorizeFeedLineAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const feedLineId = num(form, 'feedLineId');
    if (!feedLineId) return { error: 'Choose a statement line.' };
    await undoCategorizeFeedLine({ feedLineId }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/bank-feeds');
    return { ok: true, message: 'Categorisation undone.' };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Record an inter-bank transfer from a feed line. */
export async function recordBankTransferAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const fromFeedLineId = num(form, 'fromFeedLineId');
    const toBankAccountId = num(form, 'toBankAccountId');
    if (!fromFeedLineId || !toBankAccountId) return { error: 'Choose the statement line and the destination bank account.' };
    const result = await recordBankTransfer({ fromFeedLineId, toBankAccountId }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/bank-feeds');
    return { ok: true, message: `Transfer recorded — journal ${result.journalEntryRef}.`, ref: result.journalEntryRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/**
 * Batch accept: 1-click match every FOR_REVIEW line that has a high-confidence
 * suggestion (≥ 90%). Anything uncertain is left for a human.
 */
export async function batchAcceptSuggestedMatchesAction(_prev: AccountingActionState): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    // Re-score first: a statement imported before the suggestion columns were
    // populated would otherwise show "No high-confidence matches" forever.
    await refreshLineSuggestions({ rescore: true, limit: 500 });
    const candidates = await rootDb.bankStatementFeedLine.findMany({
      where: { status: 'FOR_REVIEW', matchConfidencePct: { gte: 90 }, suggestedBankTxId: { not: null } },
      select: { id: true, suggestedBankTxId: true },
      take: 500,
    });
    let matched = 0;
    for (const c of candidates) {
      if (!c.suggestedBankTxId) continue;
      try {
        await matchFeedLine({ feedLineId: c.id, bankTransactionId: c.suggestedBankTxId }, { userId: session.userId, role: session.role });
        matched += 1;
      } catch {
        // A line that fails (already matched elsewhere) is simply skipped.
      }
    }
    revalidatePath('/accounting/bank-feeds');
    return { ok: true, message: matched === 0 ? 'No high-confidence matches to accept.' : `${matched} statement line(s) matched.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Re-scan every open statement line for an ERP match and persist the scores. */
export async function rescanBankFeedSuggestionsAction(_prev: AccountingActionState): Promise<AccountingActionState> {
  try {
    await actingSession('accounting.capture');
    const r = await refreshLineSuggestions({ rescore: true, limit: 1000 });
    revalidatePath('/accounting/bank-feeds');
    if (r.scored === 0) return { ok: true, message: 'No open lines to scan.' };
    return {
      ok: true,
      message: `Scanned ${r.scored} open line(s) — ${r.withSuggestion} have a suggested match, ${r.highConfidence} at ≥90%.`,
    };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Save a matching rule (maker). */
export async function createBankFeedRuleAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const ruleName = num(form, 'ruleName');
    const matchPattern = num(form, 'matchPattern');
    if (ruleName.length < 3) return { error: 'Give the rule a name.' };
    if (matchPattern.length < 2) return { error: 'Enter the text or pattern the rule should match.' };
    const rule = await rootDb.$transaction(async (tx) => {
      const ruleRef = await allocateRef(tx, { prefix: 'BFR', table: 'bank_feed_rules', column: 'rule_name', width: 3 });
      void ruleRef;
      return tx.bankFeedRule.create({
        data: {
          ruleName: ruleName.slice(0, 150),
          priority: optNum(form, 'priority') ?? 100,
          bankAccountId: num(form, 'bankAccountId') || null,
          direction: (num(form, 'direction') || null) as never,
          matchField: num(form, 'matchField') || 'DESCRIPTION',
          matchMode: (num(form, 'matchMode') || 'CONTAINS') as never,
          matchPattern: matchPattern.slice(0, 200),
          actionType: (num(form, 'actionType') || 'CATEGORIZE') as never,
          targetAccountId: num(form, 'targetAccountId') || null,
          targetDivision: division(form, 'targetDivision'),
          taxCodeId: num(form, 'taxCodeId') || null,
        },
      });
    });
    await recordAuditLog(rootDb, { actorId: session.userId, actorRole: session.role, entityType: 'BANK_FEED_RULE', entityId: rule.id, action: 'CREATE', after: { ruleName, matchPattern } });
    revalidatePath('/accounting/bank-feeds');
    return { ok: true, message: `Rule "${ruleName}" saved.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  3. RECONCILIATION
// ===========================================================================

/** Start (or update) a draft bank reconciliation — computes cleared balance and difference. */
export async function saveBankReconciliationAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const bankAccountId = num(form, 'bankAccountId');
    const statementStartDate = num(form, 'statementStartDate');
    const statementEndDate = num(form, 'statementEndDate');
    const statementEndingBalance = num(form, 'statementEndingBalance');
    if (!bankAccountId) return { error: 'Choose the bank account.' };
    if (!statementStartDate || !statementEndDate) return { error: 'Enter the statement start and end dates.' };
    if (statementEndingBalance === '') return { error: 'Enter the statement ending balance from the bank statement.' };

    const { Decimal, toDecimal } = await import('@/lib/money');
    const start = utcDate(statementStartDate);
    const end = utcDate(statementEndDate);

    const result = await rootDb.$transaction(async (tx) => {
      // Opening cleared balance = net movement on this account's bank transactions
      // dated before the statement window (CLEARED or RECONCILED).
      const beforeTxs = await tx.bankTransaction.findMany({ where: { bankAccountId, txDate: { lt: start }, reconcileStatus: { in: ['CLEARED', 'RECONCILED'] } }, select: { direction: true, amount: true } });
      let opening = toDecimal(0);
      for (const t of beforeTxs) opening = t.direction === 'INFLOW' ? opening.plus(toDecimal(t.amount)) : opening.minus(toDecimal(t.amount));

      // Cleared movement inside the window (including txns just ticked in this draft).
      const clearedIds = form.getAll('clearedTxId').map((v) => String(v)).filter(Boolean);
      if (clearedIds.length > 0) {
        await tx.bankTransaction.updateMany({ where: { id: { in: clearedIds }, bankAccountId, reconcileStatus: 'UNRECONCILED' }, data: { reconcileStatus: 'CLEARED' } });
      }
      const windowTxs = await tx.bankTransaction.findMany({ where: { bankAccountId, txDate: { gte: start, lte: end }, reconcileStatus: { in: ['CLEARED', 'RECONCILED'] } }, select: { direction: true, amount: true } });
      let movement = toDecimal(0);
      for (const t of windowTxs) movement = t.direction === 'INFLOW' ? movement.plus(toDecimal(t.amount)) : movement.minus(toDecimal(t.amount));
      const clearedBalance = opening.plus(movement);
      const difference = toDecimal(statementEndingBalance).minus(clearedBalance);

      const existing = await tx.bankReconciliation.findFirst({ where: { bankAccountId, statementEndDate: end, status: 'DRAFT' }, select: { id: true, reconciliationRef: true } });
      if (existing) {
        const updated = await tx.bankReconciliation.update({ where: { id: existing.id }, data: { statementStartDate: start, statementEndingBalance: toDecimal(statementEndingBalance), openingClearedBalance: opening, clearedBalance, difference } });
        return { id: updated.id, ref: updated.reconciliationRef, clearedBalance, difference };
      }
      const reconciliationRef = await allocateRef(tx, { prefix: 'BREC', table: 'bank_reconciliations', column: 'reconciliation_ref', width: 4 });
      const created = await tx.bankReconciliation.create({
        data: { reconciliationRef, bankAccountId, statementStartDate: start, statementEndDate: end, statementEndingBalance: toDecimal(statementEndingBalance), openingClearedBalance: opening, clearedBalance, difference, status: 'DRAFT', createdById: session.userId },
      });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'BANK_RECONCILIATION', entityId: created.id, action: 'CREATE', after: { reconciliationRef, statementEndingBalance, clearedBalance: clearedBalance.toFixed(2), difference: difference.toFixed(2) } });
      return { id: created.id, ref: reconciliationRef, clearedBalance, difference };
    }, { isolationLevel: 'Serializable', timeout: 30_000 });

    revalidatePath('/accounting/reconciliation');
    return { ok: true, message: `Draft ${result.ref} saved — difference ₦${result.difference.toFixed(2)}.`, ref: result.ref };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/**
 * Complete (lock) a reconciliation. Refuses unless Difference = ₦0.00 — the
 * accountant must clear every item before the certificate is issued.
 */
export async function completeBankReconciliationAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const reconciliationId = num(form, 'reconciliationId');
    if (!reconciliationId) return { error: 'Choose a reconciliation.' };
    const { toDecimal } = await import('@/lib/money');
    const rec = await rootDb.bankReconciliation.findUnique({ where: { id: reconciliationId } });
    if (!rec) return { error: 'That reconciliation no longer exists.' };
    if (rec.status !== 'DRAFT') return { error: `Reconciliation ${rec.reconciliationRef} is already ${rec.status}.` };
    if (!toDecimal(rec.difference).isZero()) {
      return { error: `Reconciliation cannot be completed while the difference is ₦${toDecimal(rec.difference).toFixed(2)} — clear every item first.` };
    }
    await rootDb.$transaction(async (tx) => {
      await tx.bankTransaction.updateMany({ where: { bankAccountId: rec.bankAccountId, txDate: { gte: rec.statementStartDate, lte: rec.statementEndDate }, reconcileStatus: 'CLEARED' }, data: { reconcileStatus: 'RECONCILED', bankReconciliationId: rec.id } });
      await tx.bankReconciliation.update({ where: { id: rec.id }, data: { status: 'COMPLETED', completedById: session.userId, completedAt: new Date() } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'BANK_RECONCILIATION', entityId: rec.id, action: 'COMPLETE', after: { reconciliationRef: rec.reconciliationRef, clearedBalance: toDecimal(rec.clearedBalance).toFixed(2) } });
    });
    revalidatePath('/accounting/reconciliation');
    return { ok: true, message: `Reconciliation ${rec.reconciliationRef} completed.`, ref: rec.reconciliationRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  4. PAYABLES (vendor bills)
// ===========================================================================

/** Draft a vendor bill (maker). */
export async function createVendorBillAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const supplierId = num(form, 'supplierId');
    const billDate = num(form, 'billDate');
    const dueDate = num(form, 'dueDate');
    if (!supplierId) return { error: 'Choose a vendor.' };
    if (!billDate || !dueDate) return { error: 'Enter the bill date and due date.' };
    const accountIds = form.getAll('glAccountId').map((v) => String(v));
    const descriptions = form.getAll('description').map((v) => String(v));
    const qtys = form.getAll('qty').map((v) => String(v));
    const prices = form.getAll('unitPrice').map((v) => String(v));
    const divisions = form.getAll('lineDivision').map((v) => String(v));
    const vatCodes = form.getAll('vatTaxCodeId').map((v) => String(v));
    const whtCodes = form.getAll('whtTaxCodeId').map((v) => String(v));

    const lines = accountIds.map((id, i) => ({
      glAccountId: id,
      description: descriptions[i] || 'Vendor charge',
      qty: qtys[i] || '1',
      unitPrice: prices[i] || '0',
      division: (divisions[i] as BusinessDivision) ?? 'CORPORATE_HQ',
      vatTaxCodeId: vatCodes[i] || null,
      whtTaxCodeId: whtCodes[i] || null,
    })).filter((l) => l.glAccountId && Number(l.unitPrice) > 0);
    if (lines.length === 0) return { error: 'Add at least one bill line with an amount.' };

    const result = await createVendorBill({
      supplierId, billDate, dueDate, vendorInvoiceNo: num(form, 'vendorInvoiceNo') || null,
      currency: 'NGN', fxRate: num(form, 'fxRate') || '1', notes: num(form, 'notes') || null,
      attachmentUrl: num(form, 'attachmentUrl') || null, lines,
    }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/payables');
    return { ok: true, message: `Vendor bill ${result.billRef} drafted.`, ref: result.billRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR approve a vendor bill (posts the GL journal). */
export async function approveVendorBillAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const vendorBillId = num(form, 'vendorBillId');
    if (!vendorBillId) return { error: 'Choose a bill to approve.' };
    const result = await approveVendorBill({ vendorBillId }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/payables');
    return { ok: true, message: `Bill ${result.billRef} approved and posted.`, ref: result.billRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR release a payment against one or more vendor bills. */
export async function payVendorBillsAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const supplierId = num(form, 'supplierId');
    const paymentDate = num(form, 'paymentDate');
    const bankAccountId = num(form, 'bankAccountId') || null;
    const reference = num(form, 'reference') || null;
    if (!supplierId) return { error: 'Choose the vendor being paid.' };
    if (!paymentDate) return { error: 'Enter the payment date.' };

    const billIds = form.getAll('billId').map((v) => String(v));
    const amounts = form.getAll('billAmount').map((v) => String(v));
    const releases = billIds.map((id, i) => ({ vendorBillId: id, amount: amounts[i] || '0' })).filter((r) => r.vendorBillId && Number(r.amount) > 0);
    if (releases.length === 0) return { error: 'Enter an amount against at least one bill.' };

    const result = await payVendorBills({ supplierId, paymentDate, bankAccountId, reference, allocations: releases }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/payables');
    revalidatePath('/accounting/bank-feeds');
    return { ok: true, message: `Payment ${result.paymentRef} released.`, ref: result.paymentRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR issue a vendor credit note. */
export async function createVendorCreditNoteAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const vendorBillId = num(form, 'vendorBillId');
    const amount = num(form, 'amount');
    const reason = num(form, 'reason');
    const creditDate = num(form, 'creditDate');
    if (!vendorBillId) return { error: 'Choose the bill the credit note relates to.' };
    if (!(Number(amount) > 0)) return { error: 'Enter the credit amount.' };
    if (reason.length < 4) return { error: 'Give a short reason for the credit note.' };
    const bill = await rootDb.vendorBill.findUnique({ where: { id: vendorBillId }, select: { supplierId: true } });
    if (!bill) return { error: 'That vendor bill no longer exists.' };
    const result = await createVendorCreditNote({ supplierId: bill.supplierId, vendorBillId, amount, reason, creditDate: creditDate || new Date().toISOString().slice(0, 10) }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/payables');
    return { ok: true, message: `Credit note ${result.creditRef} issued.`, ref: result.creditRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  5. RECEIVABLES (accounting invoices)
// ===========================================================================

/** Draft an accounting invoice (maker). */
export async function createAccountingInvoiceAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const customerId = num(form, 'customerId');
    const invoiceDate = num(form, 'invoiceDate');
    const dueDate = num(form, 'dueDate');
    if (!customerId) return { error: 'Choose a customer.' };
    if (!invoiceDate || !dueDate) return { error: 'Enter the invoice date and due date.' };

    const accountIds = form.getAll('glAccountId').map((v) => String(v));
    const descriptions = form.getAll('description').map((v) => String(v));
    const qtys = form.getAll('qty').map((v) => String(v));
    const prices = form.getAll('unitPrice').map((v) => String(v));
    const divisions = form.getAll('lineDivision').map((v) => String(v));
    const vatCodes = form.getAll('vatTaxCodeId').map((v) => String(v));
    const whtCodes = form.getAll('whtTaxCodeId').map((v) => String(v));

    const lines = accountIds.map((id, i) => ({
      glAccountId: id,
      description: descriptions[i] || 'Sale of goods',
      qty: qtys[i] || '1',
      unitPrice: prices[i] || '0',
      division: (divisions[i] as BusinessDivision) ?? 'CORPORATE_HQ',
      vatTaxCodeId: vatCodes[i] || null,
      whtTaxCodeId: whtCodes[i] || null,
    })).filter((l) => l.glAccountId && Number(l.unitPrice) > 0);
    if (lines.length === 0) return { error: 'Add at least one invoice line with an amount.' };

    const result = await createAccountingInvoice({
      customerId, invoiceDate, dueDate, notes: num(form, 'notes') || null,
      attachmentUrl: num(form, 'attachmentUrl') || null, currency: 'NGN', fxRate: num(form, 'fxRate') || '1', lines,
    }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/receivables');
    return { ok: true, message: `Invoice ${result.invoiceRef} drafted.`, ref: result.invoiceRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR approve an accounting invoice. */
export async function approveAccountingInvoiceAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const accountingInvoiceId = num(form, 'accountingInvoiceId');
    if (!accountingInvoiceId) return { error: 'Choose an invoice to approve.' };
    const result = await approveAccountingInvoice({ accountingInvoiceId }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/receivables');
    return { ok: true, message: `Invoice ${result.invoiceRef} approved and posted.`, ref: result.invoiceRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Record a customer receipt against an invoice. */
export async function recordInvoiceReceiptAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const accountingInvoiceId = num(form, 'accountingInvoiceId');
    const amount = num(form, 'amount');
    const receivedDate = num(form, 'receivedDate');
    if (!accountingInvoiceId) return { error: 'Choose an invoice.' };
    if (!(Number(amount) > 0)) return { error: 'Enter the amount received.' };
    if (!receivedDate) return { error: 'Enter the date the money arrived.' };
    const result = await recordInvoiceReceipt({ accountingInvoiceId, amount, receiptDate: receivedDate, bankAccountId: num(form, 'bankAccountId') || null, bankReference: num(form, 'reference') || null }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/receivables');
    return { ok: true, message: `Receipt ${result.receiptRef} recorded.`, ref: result.receiptRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR issue a customer credit note. */
export async function createCustomerCreditNoteAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const accountingInvoiceId = num(form, 'accountingInvoiceId');
    const amount = num(form, 'amount');
    const reason = num(form, 'reason');
    const creditDate = num(form, 'creditDate');
    if (!accountingInvoiceId) return { error: 'Choose the invoice the credit note relates to.' };
    if (!(Number(amount) > 0)) return { error: 'Enter the credit amount.' };
    if (reason.length < 4) return { error: 'Give a short reason for the credit note.' };
    const inv = await rootDb.accountingInvoice.findUnique({ where: { id: accountingInvoiceId }, select: { customerId: true } });
    if (!inv) return { error: 'That invoice no longer exists.' };
    const result = await createCustomerCreditNote({ customerId: inv.customerId, accountingInvoiceId, amount, reason, creditDate: creditDate || new Date().toISOString().slice(0, 10) }, { userId: session.userId, role: session.role });
    revalidatePath('/accounting/receivables');
    return { ok: true, message: `Credit note ${result.creditRef} issued.`, ref: result.creditRef };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  6. CHART OF ACCOUNTS
// ===========================================================================

/** Add a new GL account (maker; the code/type of a system-locked account cannot change). */
export async function createGlAccountAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const accountCode = num(form, 'accountCode');
    const name = num(form, 'name');
    const accountType = num(form, 'accountType');
    if (!/^[0-9]{4}$/.test(accountCode)) return { error: 'Account code must be exactly 4 digits.' };
    if (name.length < 3) return { error: 'Give the account a name.' };
    if (!['ASSET', 'CONTRA_ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE'].includes(accountType)) return { error: 'Choose an account type.' };
    const normalBalance = accountType === 'ASSET' || accountType === 'EXPENSE' || accountType === 'CONTRA_ASSET' ? 'DEBIT' : 'CREDIT';
    await rootDb.$transaction(async (tx) => {
      const existing = await tx.glAccount.findUnique({ where: { accountCode }, select: { id: true } });
      if (existing) throw new Error('ACCOUNT_CODE_EXISTS: That account code is already in use.');
      const created = await tx.glAccount.create({
        data: {
          accountCode, name: name.slice(0, 190), accountType,
          division: division(form), normalBalance: normalBalance as never,
          detailType: num(form, 'detailType') || 'General',
          description: num(form, 'description') || null,
          isControlAccount: false, isSystemLocked: false,
        },
      });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'GL_ACCOUNT', entityId: created.id, action: 'CREATE', after: { accountCode, name, accountType } });
    });
    revalidatePath('/accounting/chart-of-accounts');
    return { ok: true, message: `Account ${accountCode} added.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Toggle an account's active flag (never a system-locked seeded account). */
export async function toggleGlAccountActiveAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const glAccountId = num(form, 'glAccountId');
    if (!glAccountId) return { error: 'Choose an account.' };
    const acc = await rootDb.glAccount.findUnique({ where: { id: glAccountId }, select: { id: true, isSystemLocked: true, accountCode: true, isActive: true } });
    if (!acc) return { error: 'That account no longer exists.' };
    if (acc.isSystemLocked) return { error: `Account ${acc.accountCode} is a seeded system account and cannot be deactivated.` };
    await rootDb.$transaction(async (tx) => {
      await tx.glAccount.update({ where: { id: acc.id }, data: { isActive: !acc.isActive } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'GL_ACCOUNT', entityId: acc.id, action: acc.isActive ? 'DEACTIVATE' : 'ACTIVATE', after: { accountCode: acc.accountCode } });
    });
    revalidatePath('/accounting/chart-of-accounts');
    return { ok: true, message: `Account ${acc.accountCode} ${acc.isActive ? 'deactivated' : 'activated'}.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  7. BUDGETS
// ===========================================================================

/** Create a budget header with lines (maker). */
export async function createBudgetAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.capture');
    const name = num(form, 'name');
    const fiscalYear = optNum(form, 'fiscalYear');
    if (name.length < 3) return { error: 'Give the budget a name.' };
    if (!fiscalYear) return { error: 'Choose the fiscal year.' };
    const accountIds = form.getAll('glAccountId').map((v) => String(v));
    const periods = form.getAll('fiscalPeriodId').map((v) => String(v));
    const amounts = form.getAll('budgetAmountNgn').map((v) => String(v));
    const divisions = form.getAll('lineDivision').map((v) => String(v));
    const lines = accountIds.map((id, i) => ({ glAccountId: id, fiscalPeriodId: periods[i] ?? '', budgetAmountNgn: amounts[i] || '0', division: (divisions[i] as BusinessDivision) ?? 'CORPORATE_HQ' })).filter((l) => l.glAccountId && l.fiscalPeriodId && Number(l.budgetAmountNgn) >= 0);
    if (lines.length === 0) return { error: 'Add at least one budget line.' };

    const result = await rootDb.$transaction(async (tx) => {
      const budgetCode = await allocateRef(tx, { prefix: 'BUD', table: 'budget_headers', column: 'budget_code', width: 4 });
      const header = await tx.budgetHeader.create({ data: { budgetCode, name: name.slice(0, 150), fiscalYear, divisionScope: num(form, 'divisionScope') ? division(form, 'divisionScope') : null, status: 'DRAFT', notes: num(form, 'notes') || null, createdById: session.userId } });
      for (const l of lines) {
        await tx.budgetLine.create({ data: { budgetHeaderId: header.id, glAccountId: l.glAccountId, fiscalPeriodId: l.fiscalPeriodId, division: l.division, budgetAmountNgn: l.budgetAmountNgn } });
      }
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'BUDGET_HEADER', entityId: header.id, action: 'CREATE', after: { budgetCode, name, fiscalYear, lines: lines.length } });
      return { budgetCode };
    });
    revalidatePath('/accounting/budgets');
    return { ok: true, message: `Budget ${result.budgetCode} drafted.`, ref: result.budgetCode };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** CFO/DIRECTOR approve a budget. */
export async function approveBudgetAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    const session = await actingSession('accounting.approve');
    const budgetHeaderId = num(form, 'budgetHeaderId');
    if (!budgetHeaderId) return { error: 'Choose a budget to approve.' };
    await rootDb.$transaction(async (tx) => {
      const header = await tx.budgetHeader.findUnique({ where: { id: budgetHeaderId }, select: { id: true, budgetCode: true, status: true, createdById: true } });
      if (!header) throw new Error('BUDGET_NOT_FOUND: That budget no longer exists.');
      if (header.status !== 'DRAFT') throw new Error(`BUDGET_NOT_DRAFT: Budget ${header.budgetCode} is already ${header.status}.`);
      if (header.createdById === session.userId) throw new Error('DUAL_CONTROL: The budget must be approved by a different user than the one who created it.');
      await tx.budgetHeader.update({ where: { id: header.id }, data: { status: 'ACTIVE_APPROVED', approvedById: session.userId } });
      await recordAuditLog(tx, { actorId: session.userId, actorRole: session.role, entityType: 'BUDGET_HEADER', entityId: header.id, action: 'APPROVE', after: { budgetCode: header.budgetCode } });
    });
    revalidatePath('/accounting/budgets');
    return { ok: true, message: 'Budget approved.' };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  8. PERIOD CLOSE (accounting-side view of the close register)
// ===========================================================================

/** Re-run the 8-point books review for a period (read-only, any accounting role). */
export async function runBooksReviewAction(_prev: AccountingActionState, form: FormData): Promise<AccountingActionState> {
  try {
    await actingSession('accounting.read');
    const periodCode = num(form, 'periodCode');
    const startDate = num(form, 'startDate');
    const endDate = num(form, 'endDate');
    if (!periodCode || !startDate || !endDate) return { error: 'Choose a fiscal period.' };
    const { runBooksReview } = await import('@/services/accounting/books-review-engine');
    const report = await runBooksReview({ periodCode, startDate, endDate });
    revalidatePath('/accounting/period-close');
    const fails = report.points.filter((p) => p.severity === 'FAIL').length;
    return { ok: true, message: report.readyToClose ? `Books review ${periodCode}: ${report.points.length} checks — ready to close.` : `Books review ${periodCode}: ${fails} blocking issue(s) — see the list.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  9. SUB-LEDGER SYNC (read-only report of unposted approved documents)
// ===========================================================================

/** Report any approved sub-ledger document without a GL journal (never writes). */
export async function runSubledgerSyncCheckAction(_prev: AccountingActionState): Promise<AccountingActionState> {
  try {
    await actingSession('accounting.read');
    const { syncUnpostedApprovedSubledgersToGl } = await import('@/services/accounting/posting-engine');
    const result = await syncUnpostedApprovedSubledgersToGl(rootDb);
    revalidatePath('/accounting');
    return { ok: true, message: result.gaps.length === 0 ? `Sub-ledger sync clean — ${result.checked} approved document(s) all posted.` : `${result.gaps.length} approved document(s) have no journal entry.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}
