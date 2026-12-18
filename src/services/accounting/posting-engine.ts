/**
 * ============================================================================
 *  ACCOUNTING POSTING ENGINE — the single sub-ledger-to-GL bridge
 *  ---------------------------------------------------------------------------
 *  Every accounting document (manual journal, vendor bill, vendor-bill payment,
 *  accounting invoice, credit note, bank-feed categorization, bank transfer,
 *  and every operational approval that used to post through the poultry
 *  journal) writes its balanced `JournalEntry` through this one factory.
 *
 *  Guarantees enforced here, once:
 *    • balanced to the kobo — SUM(debit) === SUM(credit) before a row is written;
 *    • every GL code resolves to a real `gl_accounts` row (a clean error, not a
 *      foreign-key violation deep in a transaction);
 *    • idempotent by (sourceType, sourceId) — an approved record cannot post
 *      twice, so re-approving cannot double the ledger;
 *    • every line carries its divisional tag, counterparty link and tax code;
 *    • the journal type + approval state are recorded so manual journals can sit
 *      in a maker-checker queue and sub-ledger journals post as AUTO_POSTED.
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { Decimal, money, toDecimal, toMoneyString } from '@/lib/money';
import { recordAuditLog } from '@/services/audit-service';
import type { Role } from '@/lib/rbac';
import { allocateRef } from '@/lib/ref-sequence';
import type {
  AccountingLeg,
  BusinessDivision,
  JournalDraft,
  JournalEntryType,
  JournalApprovalStatus,
  PostedJournalResult,
} from '@/services/accounting/types';

type Db = PrismaClient | Prisma.TransactionClient;

/** `new Date('YYYY-MM-DD')` in UTC so a DATE column never shifts a day. */
export function utcDate(v: string | Date): Date {
  if (v instanceof Date) return new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  return new Date(`${String(v).slice(0, 10)}T00:00:00Z`);
}

export class PostingError extends Error {
  constructor(code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'PostingError';
  }
}

/**
 * Assert that a set of legs balances. Throws a readable PostingError naming the
 * out-of-balance amount, which is what the journal-studio footer displays.
 */
export function assertBalancedLegs(legs: readonly AccountingLeg[]): { debitNgn: Decimal; creditNgn: Decimal } {
  let debit = toDecimal(0);
  let credit = toDecimal(0);
  for (const leg of legs) {
    const amount = money(leg.amountNgn);
    if (amount.lt(0)) {
      throw new PostingError('UNBALANCED_JOURNAL', `A journal leg cannot carry a negative amount (${amount.toFixed(2)}).`);
    }
    if (amount.isZero()) continue;
    if (leg.side === 'DEBIT') debit = debit.plus(amount);
    else credit = credit.plus(amount);
  }
  if (!debit.eq(credit)) {
    throw new PostingError(
      'UNBALANCED_JOURNAL',
      `Journal does not balance: debits ${debit.toFixed(2)} vs credits ${credit.toFixed(2)} (out by ${debit.minus(credit).toFixed(2)}).`,
    );
  }
  return { debitNgn: debit, creditNgn: credit };
}

/**
 * Write one balanced journal entry inside the caller's transaction.
 *
 * Returns `null` when the journal has no movement (all legs zero) — a zero
 * event is not a posting. Returns the existing entry when `(sourceType,
 * sourceId)` is supplied and already posted, so retries are idempotent.
 */
export async function postAccountingJournal(
  tx: Db,
  draft: JournalDraft,
  opts?: { allowExisting?: boolean },
): Promise<PostedJournalResult | null> {
  const legs = draft.legs.filter((leg) => money(leg.amountNgn).gt(0));
  if (legs.length === 0) return null;

  const { debitNgn, creditNgn } = assertBalancedLegs(legs);

  // Idempotency: a sub-ledger journal keyed on its source entity posts once.
  const sourceId = draft.sourceId ? String(draft.sourceId).slice(0, 80) : null;
  if (sourceId && !opts?.allowExisting) {
    const existing = await tx.journalEntry.findFirst({
      where: { sourceType: draft.sourceType.slice(0, 60), sourceId },
      select: { id: true, entryRef: true, entryDate: true },
    });
    if (existing) {
      return {
        id: existing.id,
        entryRef: existing.entryRef,
        entryDate: existing.entryDate.toISOString().slice(0, 10),
        debitNgn: toMoneyString(debitNgn),
        creditNgn: toMoneyString(creditNgn),
        journalType: draft.journalType ?? 'AUTO_SUBLEDGER',
        approvalStatus: draft.approvalStatus ?? 'AUTO_POSTED',
      };
    }
  }

  // Resolve every GL code to its account up front, with a named error.
  const codes = [...new Set(legs.map((l) => l.glCode))];
  const accounts = await tx.glAccount.findMany({ where: { accountCode: { in: codes } } });
  const byCode = new Map(accounts.map((a) => [a.accountCode, a]));
  for (const code of codes) {
    if (!byCode.has(code)) {
      throw new PostingError(
        'GL_ACCOUNT_MISSING',
        `GL account ${code} is not in the chart of accounts. Seed it before posting.`,
      );
    }
  }

  // The entry reference: `JE-YYYY-NNNNNN`, allocated under an advisory lock.
  const entryRef = await allocateRef(tx, {
    prefix: 'JE',
    table: 'journal_entries',
    column: 'entry_ref',
    width: 6,
  });

  const entryDivision: BusinessDivision = draft.division ?? legs[0]?.division ?? 'CORPORATE_HQ';
  const journalType: JournalEntryType = draft.journalType ?? 'AUTO_SUBLEDGER';
  const approvalStatus: JournalApprovalStatus = draft.approvalStatus ?? 'AUTO_POSTED';

  const entry = await tx.journalEntry.create({
    data: {
      entryRef,
      entryDate: utcDate(draft.entryDate),
      division: entryDivision,
      sourceType: draft.sourceType.slice(0, 60),
      sourceId,
      memo: draft.memo.slice(0, 300),
      postedById: draft.createdById ?? draft.approvedById ?? null,
      journalType,
      approvalStatus,
      referenceNo: draft.referenceNo?.slice(0, 80) ?? null,
      attachmentUrl: draft.attachmentUrl?.slice(0, 500) ?? null,
      isAutoReversing: draft.isAutoReversing ?? false,
      autoReverseDate: draft.autoReverseDate ? utcDate(draft.autoReverseDate) : null,
      recurringTemplateId: draft.recurringTemplateId ?? null,
      createdById: draft.createdById ?? null,
      approvedById: draft.approvedById ?? null,
      approvedAt: draft.approvedAt ?? (approvalStatus === 'APPROVED_POSTED' ? new Date() : null),
      controlOverrideReason: draft.controlOverrideReason ?? null,
    },
    select: { id: true, entryRef: true },
  });

  let lineNo = 0;
  for (const leg of legs) {
    lineNo += 1;
    const account = byCode.get(leg.glCode)!;
    await tx.journalLine.create({
      data: {
        journalEntryId: entry.id,
        glAccountId: account.id,
        lineNo,
        division: leg.division ?? account.division ?? entryDivision,
        farmSiteId: leg.farmSiteId ?? null,
        customerId: leg.customerId ?? null,
        supplierId: leg.supplierId ?? null,
        taxCodeId: leg.taxCodeId ?? null,
        debitNgn: leg.side === 'DEBIT' ? toMoneyString(leg.amountNgn) : '0.00',
        creditNgn: leg.side === 'CREDIT' ? toMoneyString(leg.amountNgn) : '0.00',
        memo: leg.memo ? leg.memo.slice(0, 300) : null,
      },
    });
  }

  return {
    id: entry.id,
    entryRef: entry.entryRef,
    entryDate: draft.entryDate.slice(0, 10),
    debitNgn: toMoneyString(debitNgn),
    creditNgn: toMoneyString(creditNgn),
    journalType,
    approvalStatus,
  };
}

/**
 * Reverse a posted journal by writing its exact mirror. The original is marked
 * `REVERSED`, the mirror posts as `APPROVED_POSTED` and keyed to the original so
 * a reversal cannot itself be reversed twice.
 */
export async function reverseJournalEntry(
  tx: Db,
  input: { journalEntryId: string; reversalDate: string; reason: string; actorId: string; actorRole: Role | string },
): Promise<PostedJournalResult> {
  const original = await tx.journalEntry.findUnique({
    where: { id: input.journalEntryId },
    include: { lines: { include: { glAccount: { select: { accountCode: true } } } } },
  });
  if (!original) throw new PostingError('JOURNAL_NOT_FOUND', 'That journal entry no longer exists.');
  if (original.approvalStatus === 'REVERSED') {
    throw new PostingError('JOURNAL_ALREADY_REVERSED', `Journal ${original.entryRef} is already reversed.`);
  }

  const mirroredLegs: AccountingLeg[] = original.lines.map((line) => ({
    glCode: line.glAccount.accountCode,
    side: toDecimal(line.debitNgn).gt(0) ? 'CREDIT' : 'DEBIT',
    amountNgn: toDecimal(line.debitNgn).gt(0) ? line.debitNgn.toString() : line.creditNgn.toString(),
    memo: line.memo ? `Reversal — ${line.memo}` : `Reversal of ${original.entryRef}`,
    division: line.division as BusinessDivision,
    farmSiteId: line.farmSiteId,
    customerId: line.customerId,
    supplierId: line.supplierId,
    taxCodeId: line.taxCodeId,
  }));

  const mirror = await postAccountingJournal(tx, {
    entryDate: input.reversalDate,
    memo: `Reversal of ${original.entryRef} — ${input.reason}`.slice(0, 300),
    sourceType: 'JOURNAL_REVERSAL',
    sourceId: original.id,
    division: original.division as BusinessDivision,
    journalType: 'REVERSING',
    approvalStatus: 'APPROVED_POSTED',
    referenceNo: original.referenceNo,
    createdById: input.actorId,
    approvedById: input.actorId,
    approvedAt: new Date(),
    legs: mirroredLegs,
  });
  if (!mirror) throw new PostingError('REVERSAL_EMPTY', `Journal ${original.entryRef} has no lines to reverse.`);

  await tx.journalEntry.update({
    where: { id: original.id },
    data: { approvalStatus: 'REVERSED', rejectionReason: input.reason.slice(0, 300) },
  });

  await recordAuditLog(tx, {
    actorId: input.actorId,
    actorRole: input.actorRole as Role,
    entityType: 'JOURNAL_ENTRY',
    entityId: original.id,
    action: 'REVERSE',
    before: { approvalStatus: original.approvalStatus, entryRef: original.entryRef },
    after: { approvalStatus: 'REVERSED', reversalEntryRef: mirror.entryRef, reason: input.reason },
  });

  return mirror;
}

/**
 * Idempotent backfill: for every approved sub-ledger document that has no
 * journal entry yet, we cannot invent numbers — this is a REPORT, not a writer.
 * The CFO runs `syncUnpostedApprovedSubledgersToGl()` to see which approved
 * records are missing a GL journal (an operational approval that was approved
 * before the accounting module existed). It returns the gap list; posting the
 * gap is a deliberate per-document re-approval so no amount is fabricated.
 */
export interface UnpostedGap {
  sourceType: string;
  sourceId: string;
  reference: string;
  approvedAt: string | null;
  amountNgn: string;
}

export async function syncUnpostedApprovedSubledgersToGl(client: Db = rootDb): Promise<{
  checked: number;
  gaps: UnpostedGap[];
}> {
  const gaps: UnpostedGap[] = [];
  const journaled = new Set<string>();
  const existing = await client.journalEntry.findMany({
    where: { sourceId: { not: null } },
    select: { sourceType: true, sourceId: true },
  });
  for (const row of existing) journaled.add(`${row.sourceType}:${row.sourceId}`);

  // Vendor bills approved with no journal.
  const bills = await client.vendorBill.findMany({
    where: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PAID'] }, journalEntryId: null },
    select: { id: true, billRef: true, approvedAt: true, netPayableToVendor: true },
    take: 200,
  });
  for (const b of bills) {
    if (journaled.has(`VENDOR_BILL:${b.id}`)) continue;
    gaps.push({ sourceType: 'VENDOR_BILL', sourceId: b.id, reference: b.billRef, approvedAt: b.approvedAt?.toISOString() ?? null, amountNgn: toMoneyString(b.netPayableToVendor) });
  }
  // Accounting invoices approved with no journal.
  const invoices = await client.accountingInvoice.findMany({
    where: { status: { in: ['OPEN', 'PARTIALLY_PAID', 'PAID'] }, journalEntryId: null },
    select: { id: true, invoiceRef: true, approvedAt: true, netReceivableToCompany: true },
    take: 200,
  });
  for (const inv of invoices) {
    if (journaled.has(`ACCOUNTING_INVOICE:${inv.id}`)) continue;
    gaps.push({ sourceType: 'ACCOUNTING_INVOICE', sourceId: inv.id, reference: inv.invoiceRef, approvedAt: inv.approvedAt?.toISOString() ?? null, amountNgn: toMoneyString(inv.netReceivableToCompany) });
  }
  return { checked: bills.length + invoices.length, gaps };
}
