/**
 * ============================================================================
 *  ACCOUNTING JOURNAL SERVICE — manual journals, maker-checker, auto-reverse
 *  ---------------------------------------------------------------------------
 *  The journal studio distinguishes three actors:
 *
 *    ACCOUNTANT  may draft a manual/adjusting journal and submit it for
 *                approval. It may NOT approve its own journal, may NOT post a
 *                line to a control account, and may NOT bypass the balance
 *                check.
 *    CFO         may approve/submit and post a journal (maker-checker enforced
 *                via assertDualControl), including a control-account line with
 *                an explicit override reason recorded to audit_logs.
 *    DIRECTOR    as CFO, plus may self-approve with a justification.
 *
 *  Auto-reverse: a journal flagged `isAutoReversing` with an `autoReverseDate`
 *  writes its exact mirror on that date when `runDueAutoReversals()` is called
 *  (the period-close wizard's month-end step).
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { Decimal, money, toDecimal, toMoneyString } from '@/lib/money';
import { recordAuditLog } from '@/services/audit-service';
import { assertDualControl, dualControlAuditFields, MIN_SELF_APPROVAL_REASON } from '@/lib/dual-control';
import { allocateRef } from '@/lib/ref-sequence';
import type { Role } from '@/lib/rbac';
import { postAccountingJournal, reverseJournalEntry, utcDate, PostingError } from '@/services/accounting/posting-engine';
import type { BusinessDivision, JournalEntryType } from '@/services/accounting/types';

type Db = PrismaClient | Prisma.TransactionClient;

export interface JournalLineInput {
  glAccountId: string;
  division: BusinessDivision;
  farmSiteId?: string | null;
  customerId?: string | null;
  supplierId?: string | null;
  debitNgn: string;
  creditNgn: string;
  memo?: string | null;
}

export interface CreateJournalInput {
  entryDate: string;
  memo: string;
  journalType: Exclude<JournalEntryType, 'AUTO_SUBLEDGER'>;
  referenceNo?: string | null;
  division?: BusinessDivision;
  lines: JournalLineInput[];
  isAutoReversing?: boolean;
  autoReverseDate?: string | null;
  /** True when a CFO/DIRECTOR explicitly overrides the control-account guard. */
  allowControlAccountOverride?: boolean;
  overrideReason?: string | null;
  submitForApproval?: boolean;
}

export interface JournalActor {
  userId: string;
  role: Role | string;
}

const FINANCE = new Set(['DIRECTOR', 'CFO']);

function isFinance(role: string): boolean {
  return FINANCE.has(role);
}

/** Control-account codes: a manual journal line may not post to these without an override. */
async function controlAccountIds(client: Db): Promise<Map<string, { code: string; name: string }>> {
  const rows = await client.glAccount.findMany({
    where: { isControlAccount: true },
    select: { id: true, accountCode: true, name: true },
  });
  return new Map(rows.map((r) => [r.id, { code: r.accountCode, name: r.name }]));
}

/**
 * Create a manual journal. Validates balance, control-account policy and
 * maker-checker. If `submitForApproval` (or the actor cannot post directly),
 * the journal lands PENDING_APPROVAL; a CFO/DIRECTOR posting their own may post
 * it straight through (with the control-account override recorded if used).
 */
export async function createManualJournal(
  input: CreateJournalInput,
  actor: JournalActor,
  client: Db = rootDb,
): Promise<{
  id: string;
  entryRef: string;
  approvalStatus: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED_POSTED';
  debitNgn: string;
  controlOverride: boolean;
}> {
  const lines = input.lines.filter((l) => toDecimal(l.debitNgn).gt(0) || toDecimal(l.creditNgn).gt(0));
  if (lines.length < 2) throw new PostingError('JOURNAL_NEEDS_LINES', 'A journal needs at least two lines.');
  if (!input.memo.trim()) throw new PostingError('JOURNAL_NEEDS_MEMO', 'A journal needs a memo.');

  // Balance check (debits === credits).
  let debit = toDecimal(0);
  let credit = toDecimal(0);
  for (const l of lines) {
    if (toDecimal(l.debitNgn).gt(0) && toDecimal(l.creditNgn).gt(0)) {
      throw new PostingError('JOURNAL_LINE_TWO_SIDED', 'A journal line cannot carry both a debit and a credit.');
    }
    debit = debit.plus(toDecimal(l.debitNgn));
    credit = credit.plus(toDecimal(l.creditNgn));
  }
  if (!debit.eq(credit)) {
    throw new PostingError('UNBALANCED_JOURNAL', `Journal does not balance: debits ${debit.toFixed(2)} vs credits ${credit.toFixed(2)}.`);
  }

  // Control-account guard.
  const controls = await controlAccountIds(client);
  const controlLines = lines.filter((l) => controls.has(l.glAccountId));
  const attemptedControl = controlLines.length > 0;
  if (attemptedControl && !input.allowControlAccountOverride) {
    const codes = controlLines.map((l) => controls.get(l.glAccountId)!.code).join(', ');
    throw new PostingError(
      'CONTROL_ACCOUNT_REQUIRES_OVERRIDE',
      `Line(s) post to a control account (${codes}). A manual journal needs an explicit CFO/DIRECTOR override and reason to touch a control account.`,
    );
  }
  if (attemptedControl && input.allowControlAccountOverride && !isFinance(String(actor.role))) {
    throw new PostingError('FORBIDDEN', 'Only the Director or CFO may override a control account.');
  }
  if (attemptedControl && input.allowControlAccountOverride && !(input.overrideReason ?? '').trim()) {
    throw new PostingError('OVERRIDE_REASON_REQUIRED', 'A control-account override needs a written reason.');
  }

  // Maker-checker: an ACCOUNTANT cannot post or approve their own journal.
  const canApprove = isFinance(String(actor.role));
  const wantsDirectPost = canApprove && !input.submitForApproval;
  const approvalStatus = wantsDirectPost ? 'APPROVED_POSTED' : 'PENDING_APPROVAL';

  return client.$transaction(async (tx) => {
    const entryRef = await allocateRef(tx, { prefix: 'JE', table: 'journal_entries', column: 'entry_ref', width: 6 });
    const entry = await tx.journalEntry.create({
      data: {
        entryRef,
        entryDate: utcDate(input.entryDate),
        division: input.division ?? lines[0]!.division ?? 'CORPORATE_HQ',
        sourceType: 'MANUAL_JOURNAL',
        sourceId: null,
        memo: input.memo.slice(0, 300),
        journalType: input.journalType,
        approvalStatus,
        referenceNo: input.referenceNo?.slice(0, 80) ?? null,
        isAutoReversing: input.isAutoReversing ?? false,
        autoReverseDate: input.autoReverseDate ? utcDate(input.autoReverseDate) : null,
        createdById: actor.userId,
        approvedById: wantsDirectPost ? actor.userId : null,
        approvedAt: wantsDirectPost ? new Date() : null,
        controlOverrideReason: attemptedControl ? (input.overrideReason ?? '').slice(0, 300) : null,
      },
      select: { id: true, entryRef: true },
    });

    // Load account codes for the legs (needed only for direct posting / later approve).
    let lineNo = 0;
    for (const l of lines) {
      lineNo += 1;
      await tx.journalLine.create({
        data: {
          journalEntryId: entry.id,
          glAccountId: l.glAccountId,
          lineNo,
          division: l.division,
          farmSiteId: l.farmSiteId ?? null,
          customerId: l.customerId ?? null,
          supplierId: l.supplierId ?? null,
          debitNgn: toMoneyString(l.debitNgn),
          creditNgn: toMoneyString(l.creditNgn),
          memo: l.memo?.slice(0, 300) ?? null,
        },
      });
    }

    await recordAuditLog(tx, {
      actorId: actor.userId,
      actorRole: actor.role as Role,
      entityType: 'JOURNAL_ENTRY',
      entityId: entry.id,
      action: approvalStatus === 'APPROVED_POSTED' ? 'CREATE_AND_POST' : 'CREATE',
      after: {
        entryRef: entry.entryRef,
        journalType: input.journalType,
        approvalStatus,
        debitNgn: toMoneyString(debit),
        controlOverride: attemptedControl,
        overrideReason: attemptedControl ? input.overrideReason : null,
      },
    });
    if (attemptedControl) {
      await recordAuditLog(tx, {
        actorId: actor.userId,
        actorRole: actor.role as Role,
        entityType: 'JOURNAL_ENTRY',
        entityId: entry.id,
        action: 'CONTROL_OVERRIDE',
        after: { controlCodes: controlLines.map((l) => controls.get(l.glAccountId)!.code), reason: input.overrideReason },
      });
    }

    return {
      id: entry.id,
      entryRef: entry.entryRef,
      approvalStatus,
      debitNgn: toMoneyString(debit),
      controlOverride: attemptedControl,
    };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Approve a PENDING manual journal. Enforces maker-checker: the approver may not
 * be the creator unless they are a DIRECTOR with a justification. Moves the
 * journal to APPROVED_POSTED.
 */
export async function approveManualJournal(
  input: { journalEntryId: string; justification?: string | null },
  actor: JournalActor,
  client: Db = rootDb,
): Promise<{ id: string; entryRef: string; approvalStatus: 'APPROVED_POSTED' }> {
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.journal_entries WHERE id = $1::uuid FOR UPDATE`, input.journalEntryId);
    const entry = await tx.journalEntry.findUnique({
      where: { id: input.journalEntryId },
      include: { lines: { include: { glAccount: { select: { isControlAccount: true, accountCode: true } } } } },
    });
    if (!entry) throw new PostingError('JOURNAL_NOT_FOUND', 'That journal entry no longer exists.');
    if (entry.approvalStatus !== 'PENDING_APPROVAL') {
      throw new PostingError('JOURNAL_NOT_PENDING', `Journal ${entry.entryRef} is ${entry.approvalStatus}, not awaiting approval.`);
    }
    if (!isFinance(String(actor.role))) {
      throw new PostingError('FORBIDDEN', 'Only the Director or CFO may approve a manual journal.');
    }
    const dual = assertDualControl({
      role: actor.role,
      actorId: actor.userId,
      capturedById: entry.createdById,
      justification: input.justification ?? null,
    });

    // A journal with a control-account line needs a recorded override reason.
    const touchesControl = entry.lines.some((l) => l.glAccount.isControlAccount);
    if (touchesControl && !(entry.controlOverrideReason ?? '').trim()) {
      throw new PostingError('CONTROL_ACCOUNT_REQUIRES_OVERRIDE', 'This journal posts to a control account and has no recorded override reason.');
    }

    const updated = await tx.journalEntry.update({
      where: { id: entry.id },
      data: {
        approvalStatus: 'APPROVED_POSTED',
        approvedById: actor.userId,
        approvedAt: new Date(),
      },
      select: { id: true, entryRef: true },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId,
      actorRole: actor.role as Role,
      entityType: 'JOURNAL_ENTRY',
      entityId: entry.id,
      action: 'APPROVE',
      before: { approvalStatus: 'PENDING_APPROVAL' },
      after: { approvalStatus: 'APPROVED_POSTED', ...dualControlAuditFields(dual) },
    });
    return { id: updated.id, entryRef: updated.entryRef, approvalStatus: 'APPROVED_POSTED' };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Reject a PENDING manual journal with a reason. */
export async function rejectManualJournal(
  input: { journalEntryId: string; reason: string },
  actor: JournalActor,
  client: Db = rootDb,
): Promise<{ id: string; approvalStatus: 'REJECTED' }> {
  const reason = input.reason.trim();
  if (reason.length < 3) throw new PostingError('REASON_REQUIRED', 'A rejection needs a reason of at least 3 characters.');
  if (!isFinance(String(actor.role))) throw new PostingError('FORBIDDEN', 'Only the Director or CFO may reject a manual journal.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.journal_entries WHERE id = $1::uuid FOR UPDATE`, input.journalEntryId);
    const entry = await tx.journalEntry.findUnique({ where: { id: input.journalEntryId }, select: { id: true, entryRef: true, approvalStatus: true } });
    if (!entry) throw new PostingError('JOURNAL_NOT_FOUND', 'That journal entry no longer exists.');
    if (entry.approvalStatus !== 'PENDING_APPROVAL') throw new PostingError('JOURNAL_NOT_PENDING', `Journal ${entry.entryRef} is ${entry.approvalStatus}.`);
    await tx.journalEntry.update({ where: { id: entry.id }, data: { approvalStatus: 'REJECTED', rejectionReason: reason.slice(0, 300) } });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'JOURNAL_ENTRY', entityId: entry.id, action: 'REJECT',
      before: { approvalStatus: 'PENDING_APPROVAL' }, after: { approvalStatus: 'REJECTED', reason },
    });
    return { id: entry.id, approvalStatus: 'REJECTED' };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Reverse an APPROVED_POSTED or AUTO_POSTED journal (CFO/DIRECTOR only). */
export async function reversePostedJournal(
  input: { journalEntryId: string; reversalDate: string; reason: string },
  actor: JournalActor,
  client: Db = rootDb,
): Promise<{ reversalEntryRef: string }> {
  if (!isFinance(String(actor.role))) throw new PostingError('FORBIDDEN', 'Only the Director or CFO may reverse a posted journal.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.journal_entries WHERE id = $1::uuid FOR UPDATE`, input.journalEntryId);
    const mirror = await reverseJournalEntry(tx, {
      journalEntryId: input.journalEntryId,
      reversalDate: input.reversalDate,
      reason: input.reason,
      actorId: actor.userId,
      actorRole: actor.role as Role,
    });
    return { reversalEntryRef: mirror.entryRef };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Run every auto-reverse journal whose `autoReverseDate` is on or before
 * `asOf` and that has not yet been reversed. Idempotent — a reversed journal is
 * skipped on the next run. Called by the period-close wizard.
 */
export async function runDueAutoReversals(
  asOf: string,
  actor: JournalActor,
  client: Db = rootDb,
): Promise<{ reversed: number; refs: string[] }> {
  const due = await client.journalEntry.findMany({
    where: {
      isAutoReversing: true,
      autoReverseDate: { lte: utcDate(asOf) },
      approvalStatus: { in: ['APPROVED_POSTED', 'AUTO_POSTED'] },
    },
    select: { id: true, entryRef: true, autoReverseDate: true },
    take: 200,
  });
  const refs: string[] = [];
  for (const entry of due) {
    // Skip if a reversal already exists for this original.
    const already = await client.journalEntry.findFirst({ where: { sourceType: 'JOURNAL_REVERSAL', sourceId: entry.id }, select: { id: true } });
    if (already) continue;
    await reversePostedJournal(
      { journalEntryId: entry.id, reversalDate: (entry.autoReverseDate ?? utcDate(asOf)).toISOString().slice(0, 10), reason: 'Auto-reversal of accrual' },
      actor,
      client,
    );
    refs.push(entry.entryRef);
  }
  return { reversed: refs.length, refs };
}

// ---------------------------------------------------------------------------
//  Recurring journal templates
// ---------------------------------------------------------------------------

export interface RecurringTemplateLineInput {
  glAccountId: string;
  division: BusinessDivision;
  debitNgn: string;
  creditNgn: string;
  memo?: string | null;
}

export interface CreateRecurringTemplateInput {
  templateName: string;
  frequency: 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'ANNUALLY';
  startDate: string;
  endDate?: string | null;
  memo?: string | null;
  lines: RecurringTemplateLineInput[];
}

function addFrequency(date: Date, frequency: 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'ANNUALLY'): Date {
  const d = new Date(date.getTime());
  if (frequency === 'WEEKLY') d.setUTCDate(d.getUTCDate() + 7);
  else if (frequency === 'MONTHLY') d.setUTCMonth(d.getUTCMonth() + 1);
  else if (frequency === 'QUARTERLY') d.setUTCMonth(d.getUTCMonth() + 3);
  else d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d;
}

export async function createRecurringTemplate(input: CreateRecurringTemplateInput, actor: JournalActor, client: Db = rootDb) {
  const lines = input.lines.filter((l) => toDecimal(l.debitNgn).gt(0) || toDecimal(l.creditNgn).gt(0));
  if (lines.length < 2) throw new PostingError('TEMPLATE_NEEDS_LINES', 'A recurring template needs at least two lines.');
  const debit = lines.reduce((s, l) => s.plus(toDecimal(l.debitNgn)), toDecimal(0));
  const credit = lines.reduce((s, l) => s.plus(toDecimal(l.creditNgn)), toDecimal(0));
  if (!debit.eq(credit)) throw new PostingError('UNBALANCED_JOURNAL', `Template does not balance: debits ${debit.toFixed(2)} vs credits ${credit.toFixed(2)}.`);
  return client.$transaction(async (tx) => {
    const templateRef = await allocateRef(tx, { prefix: 'RJT', table: 'recurring_journal_templates', column: 'template_ref', width: 4 });
    const header = await tx.recurringJournalTemplate.create({
      data: {
        templateRef,
        templateName: input.templateName.slice(0, 160),
        frequency: input.frequency,
        startDate: utcDate(input.startDate),
        nextRunDate: utcDate(input.startDate),
        endDate: input.endDate ? utcDate(input.endDate) : null,
        memo: input.memo?.slice(0, 300) ?? null,
        createdById: actor.userId,
      },
    });
    let no = 0;
    for (const l of lines) {
      no += 1;
      await tx.recurringJournalTemplateLine.create({
        data: {
          templateId: header.id, lineNo: no, glAccountId: l.glAccountId, division: l.division,
          debitNgn: toMoneyString(l.debitNgn), creditNgn: toMoneyString(l.creditNgn), memo: l.memo?.slice(0, 300) ?? null,
        },
      });
    }
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'RECURRING_JOURNAL_TEMPLATE', entityId: header.id, action: 'CREATE', after: { templateRef, frequency: input.frequency, debitNgn: toMoneyString(debit) } });
    return { id: header.id, templateRef };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Generate a PENDING journal from every template whose nextRunDate is due. */
export async function runDueRecurringTemplates(asOf: string, actor: JournalActor, client: Db = rootDb): Promise<{ generated: number; templateRefs: string[] }> {
  const templates = await client.recurringJournalTemplate.findMany({
    where: { isActive: true, nextRunDate: { lte: utcDate(asOf) }, OR: [{ endDate: null }, { endDate: { gte: utcDate(asOf) } }] },
    include: { lines: true },
    take: 100,
  });
  const templateRefs: string[] = [];
  for (const t of templates) {
    const periodKey = t.nextRunDate.toISOString().slice(0, 10);
    const entryRef = await allocateRef(client, { prefix: 'JE', table: 'journal_entries', column: 'entry_ref', width: 6 });
    await client.journalEntry.create({
      data: {
        entryRef,
        entryDate: t.nextRunDate,
        division: t.lines[0]?.division ?? 'CORPORATE_HQ',
        sourceType: 'RECURRING_JOURNAL',
        sourceId: `${t.id}:${periodKey}`.slice(0, 80),
        memo: `${t.templateName} (recurring)`.slice(0, 300),
        journalType: 'RECURRING',
        approvalStatus: 'PENDING_APPROVAL',
        recurringTemplateId: t.id,
        createdById: actor.userId,
        lines: {
          create: t.lines.map((l) => ({
            glAccountId: l.glAccountId, lineNo: l.lineNo, division: l.division, farmSiteId: l.farmSiteId,
            debitNgn: l.debitNgn, creditNgn: l.creditNgn, memo: l.memo,
          })),
        },
      },
    });
    await client.recurringJournalTemplate.update({ where: { id: t.id }, data: { nextRunDate: addFrequency(t.nextRunDate, t.frequency) } });
    templateRefs.push(t.templateRef);
  }
  return { generated: templateRefs.length, templateRefs };
}
