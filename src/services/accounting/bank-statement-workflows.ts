/**
 * ============================================================================
 *  STATEMENT-CENTRIC WORKFLOWS — Pluck Agro audit-tracing engine
 *  ---------------------------------------------------------------------------
 *  Every statement row (`BankStatementFeedLine`) is the SPINE of its money:
 *  a categorisation, a sub-ledger settlement or a transfer is never a detached
 *  journal — it hangs off the line, and the line hangs off the import batch,
 *  the bank account and the exact Excel row it was read from.
 *
 *  The workflows below are the four ways an accountant resolves a line plus the
 *  undo that puts it back. Each one:
 *    · takes `SELECT … FOR UPDATE` on the feed line FIRST, inside the same
 *      `$transaction`, so two accountants cannot resolve one line twice;
 *    · re-reads the line after the lock and refuses a line that is no longer
 *      FOR_REVIEW (a stale tab must never double-post);
 *    · writes a balanced journal through `postAccountingJournal` (Decimal.js,
 *      ROUND_HALF_UP) and links the journal + the allocation rows to the line;
 *    · records an audit log entry with the trace code, journal ref and — for a
 *      split — every leg, so the trail is one audit-log query away.
 *
 *    A. Categorize  (single account, or a 2–N leg split)
 *    B. Match       (settle a Vendor Bill / Corporate Payable / Invoice /
 *                    Purchase Order / Imprest account; optional inline bank-fee)
 *    C. Transfer    (inter-bank, FX, or imprest funding — pairs the mirror line)
 *    D. Undo        (reverse the journal, clear the allocations, reopen the line)
 *
 *  All money maths is Decimal.js. No parseFloat anywhere on a value.
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { type Decimal, money, toDecimal } from '@/lib/money';
import { recordAuditLog } from '@/services/audit-service';
import type { Role } from '@/lib/rbac';
import { allocateRef } from '@/lib/ref-sequence';
import { postAccountingJournal, reverseJournalEntry, utcDate, PostingError } from '@/services/accounting/posting-engine';
import { GL_CODE } from '@/services/accounting/types';
import type { AccountingLeg, BusinessDivision } from '@/services/accounting/types';

type Db = PrismaClient | Prisma.TransactionClient;

/** What the statement row is resolved AS (stored on the line for the trail). */
export type ResolutionMode =
  | 'DIRECT_CATEGORIZE'
  | 'SPLIT_CATEGORIZE'
  | 'SUBLEDGER_MATCH'
  | 'INTERBANK_TRANSFER'
  | 'IMPREST_TRANSFER'
  | 'RULE_AUTO';

export interface Actor { userId: string; role: Role | string }

export interface AllocationInput {
  /** GL account the non-bank side of this leg lands in. */
  accountId: string;
  /** 0-based sequence within the line (1..N). */
  lineNo: number;
  division: BusinessDivision;
  /** NGN amount of this leg — must be > 0. */
  amountNgn: string;
  /** The amount as it appeared in the source currency (defaults to amountNgn). */
  amountNative?: string;
  /** NGN per unit of the source currency (defaults to 1). */
  fxRate?: string;
  /** Tax to carve out of this leg (NGN), never on top of it. */
  taxAmountNgn?: string;
  taxCodeId?: string | null;
  supplierId?: string | null;
  customerId?: string | null;
  farmSiteId?: string | null;
  linkedEntityType?: string | null;
  linkedEntityId?: string | null;
  memo?: string | null;
}

/** Where the bank side of a statement line posts on the GL. */
const BANK_GL_BY_CURRENCY: Record<string, string> = {
  NGN: GL_CODE.BANK_CORPORATE,
  USD: GL_CODE.BANK_CORPORATE,
  GBP: GL_CODE.BANK_CORPORATE,
  EUR: GL_CODE.BANK_CORPORATE,
};

async function lockFeedLine(tx: Prisma.TransactionClient, feedLineId: string): Promise<void> {
  // The lock is the concurrency guard: a second accountant waits here and then
  // sees the line already resolved instead of posting a second journal.
  await tx.$queryRawUnsafe(
    `SELECT id FROM public.bank_statement_feed_lines WHERE id = $1::uuid FOR UPDATE`,
    feedLineId,
  );
}

async function loadLineOrThrow(tx: Prisma.TransactionClient, feedLineId: string) {
  const line = await tx.bankStatementFeedLine.findUnique({
    where: { id: feedLineId },
    include: {
      bankAccount: { select: { id: true, bankName: true, accountName: true, accountNumber: true, currency: true } },
      importBatch: { select: { importRef: true, fileName: true } },
    },
  });
  if (!line) throw new PostingError('FEED_LINE_NOT_FOUND', 'That bank statement line no longer exists.');
  return line;
}

function assertOpen(line: { status: string; traceCode: string | null }): void {
  if (line.status !== 'FOR_REVIEW') {
    throw new PostingError(
      'FEED_LINE_ALREADY_PROCESSED',
      `Statement line ${line.traceCode ?? ''} is already ${line.status.replaceAll('_', ' ').toLowerCase()} — refresh the page before resolving it again.`,
    );
  }
}

/** Resolve a list of GL account ids to their codes, failing loudly when one is missing. */
async function codesFor(tx: Prisma.TransactionClient, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  const accounts = await tx.glAccount.findMany({ where: { id: { in: unique } }, select: { id: true, accountCode: true, name: true } });
  const map = new Map(accounts.map((a) => [a.id, a.accountCode]));
  for (const id of unique) {
    if (!map.has(id)) throw new PostingError('GL_ACCOUNT_MISSING', 'One of the selected GL accounts no longer exists.');
  }
  return map;
}

// ---------------------------------------------------------------------------
//  Shared: write the journal for a resolved line, then link everything
// ---------------------------------------------------------------------------

interface PostResolvedInput {
  tx: Prisma.TransactionClient;
  line: Awaited<ReturnType<typeof loadLineOrThrow>>;
  actor: Actor;
  mode: ResolutionMode;
  allocations: AllocationInput[];
  /** Extra bank-side posting (for a fee swept out of the line, or an FX gain/loss). */
  extraLegs?: AccountingLeg[];
  memo: string;
  /** Gross amount of the line (NGN). Legs must reconcile to this, ± the bank fee. */
  bankFeeNgn?: Decimal;
  /** Bank-fee tax to split off the fee (NGN). */
  bankFeeTaxNgn?: Decimal;
  bankFeeTaxCodeId?: string | null;
  /** A bank charge receipt already recorded — link instead of posting a new one. */
  existingJournalId?: string | null;
}

async function postAndLink(input: PostResolvedInput) {
  const { tx, line, actor, mode, allocations } = input;
  const lineAmount = money(line.amount);
  const bankFee = money(input.bankFeeNgn ?? 0);
  const bankFeeTax = money(input.bankFeeTaxNgn ?? 0);
  if (bankFeeTax.gt(bankFee)) {
    throw new PostingError('BANK_FEE_TAX_EXCEEDS_FEE', `The tax on the bank fee (${bankFeeTax.toFixed(2)}) cannot be more than the fee itself (${bankFee.toFixed(2)}).`);
  }

  const isInflowLeg = line.direction === 'INFLOW';
  if (bankFee.gt(0) && isInflowLeg) {
    throw new PostingError('BANK_FEE_ON_INFLOW', 'A bank fee can only be carved out of an outflow payment. On an inflow the fee is a separate statement line — categorize it on that line.');
  }
  const legTotal = allocations.reduce((s, a) => s.plus(toDecimal(a.amountNgn)), toDecimal(0));
  // The allocations + any fee must equal the statement amount to the kobo.
  const expected = legTotal.plus(bankFee);
  if (!expected.eq(lineAmount)) {
    throw new PostingError(
      'ALLOCATION_MISMATCH',
      `The allocation${allocations.length === 1 ? '' : 's'} total ₦${legTotal.toFixed(2)}${bankFee.gt(0) ? ` plus the bank fee ₦${bankFee.toFixed(2)}` : ''} = ₦${expected.toFixed(2)}, but the statement line is ₦${lineAmount.toFixed(2)} (out by ₦${expected.minus(lineAmount).abs().toFixed(2)}).`,
    );
  }
  for (const a of allocations) {
    if (!toDecimal(a.amountNgn).gt(0)) {
      throw new PostingError('ALLOCATION_NOT_POSITIVE', 'Every allocation leg must be greater than zero — remove the empty leg instead of leaving it at 0.');
    }
  }

  const codes = await codesFor(tx, allocations.map((a) => a.accountId));
  const bankGl = BANK_GL_BY_CURRENCY[line.bankAccount.currency] ?? GL_CODE.BANK_CORPORATE;
  const isInflow = line.direction === 'INFLOW';

  // ---- build the legs -----------------------------------------------------
  const journalLegs: AccountingLeg[] = [];
  const legMeta: Array<AllocationInput & { glCode: string }> = [];

  // Bank side first: the statement line proves the money moved.
  journalLegs.push({
    glCode: bankGl,
    side: isInflow ? 'DEBIT' : 'CREDIT',
    amountNgn: lineAmount.toString(),
    memo: `Statement ${line.traceCode ?? ''} — ${line.description}`.slice(0, 300),
    division: allocations[0]?.division ?? 'CORPORATE_HQ',
  });

  for (const a of allocations) {
    const glCode = codes.get(a.accountId)!;
    const tax = money(a.taxAmountNgn ?? 0);
    const gross = toDecimal(a.amountNgn);
    const net = gross.minus(tax);
    if (tax.lt(0) || tax.gt(gross)) {
      throw new PostingError('TAX_EXCEEDS_ALLOCATION', `The tax on leg ${a.lineNo} (₦${tax.toFixed(2)}) cannot exceed the leg amount (₦${gross.toFixed(2)}).`);
    }
    journalLegs.push({
      glCode,
      side: isInflow ? 'CREDIT' : 'DEBIT',
      amountNgn: net.toString(),
      memo: (a.memo ?? `${line.description}`).slice(0, 300),
      division: a.division,
    });
    legMeta.push({ ...a, glCode });
    if (tax.gt(0)) {
      let taxGl: string = isInflow ? GL_CODE.VAT_OUTPUT : GL_CODE.INPUT_VAT;
      if (a.taxCodeId) {
        const tc = await tx.taxCode.findUnique({ where: { id: a.taxCodeId }, select: { glAccountId: true } });
        if (!tc) throw new PostingError('TAX_CODE_MISSING', 'The chosen tax code no longer exists.');
        const gl = await tx.glAccount.findUnique({ where: { id: tc.glAccountId }, select: { accountCode: true } });
        if (gl) taxGl = gl.accountCode;
      }
      journalLegs.push({
        glCode: taxGl,
        side: isInflow ? 'CREDIT' : 'DEBIT',
        amountNgn: tax.toString(),
        memo: `Tax on leg ${a.lineNo} — ${line.description}`.slice(0, 300),
        division: a.division,
      });
    }
  }

  // Bank fee: the fee leaves the bank as a charge. On an OUTFLOW the fee reduces
  // what the counterparty receives; on an INFLOW it reduces what we banked.
  if (bankFee.gt(0)) {
    const netFee = bankFee.minus(bankFeeTax);
    journalLegs.push({
      glCode: GL_CODE.BANK_CHARGES,
      side: 'DEBIT',
      amountNgn: netFee.toString(),
      memo: `Bank fee on ${line.traceCode ?? 'statement line'}`.slice(0, 300),
      division: allocations[0]?.division ?? 'CORPORATE_HQ',
    });
    if (bankFeeTax.gt(0)) {
      let feeTaxGl: string = GL_CODE.INPUT_VAT;
      if (input.bankFeeTaxCodeId) {
        const tc = await tx.taxCode.findUnique({ where: { id: input.bankFeeTaxCodeId }, select: { glAccountId: true } });
        if (tc) {
          const gl = await tx.glAccount.findUnique({ where: { id: tc.glAccountId }, select: { accountCode: true } });
          if (gl) feeTaxGl = gl.accountCode;
        }
      }
      journalLegs.push({
        glCode: feeTaxGl,
        side: 'DEBIT',
        amountNgn: bankFeeTax.toString(),
        memo: `Tax on bank fee — ${line.traceCode ?? 'statement line'}`.slice(0, 300),
        division: allocations[0]?.division ?? 'CORPORATE_HQ',
      });
    }
  }

  if (input.extraLegs?.length) journalLegs.push(...input.extraLegs);

  const entryDate = line.txDate.toISOString().slice(0, 10);
  const journal = input.existingJournalId
    ? null
    : await postAccountingJournal(tx, {
        entryDate,
        memo: input.memo.slice(0, 300),
        sourceType: 'BANK_FEED_LINE',
        sourceId: line.id,
        division: allocations[0]?.division ?? 'CORPORATE_HQ',
        journalType: 'AUTO_SUBLEDGER',
        approvalStatus: 'AUTO_POSTED',
        createdById: actor.userId,
        approvedById: actor.userId,
        approvedAt: new Date(),
        legs: journalLegs,
      });
  if (!input.existingJournalId && !journal) {
    throw new PostingError('JOURNAL_EMPTY', 'The resolution produced no journal entry.');
  }
  const journalId = input.existingJournalId ?? journal!.id;
  const journalRef = journal?.entryRef ?? (await tx.journalEntry.findUnique({ where: { id: journalId }, select: { entryRef: true } }))?.entryRef ?? '';

  // ---- record the allocations, linking each to its journal line ------------
  const createdLines = await tx.journalLine.findMany({
    where: { journalEntryId: journalId },
    orderBy: [{ debitNgn: 'desc' }, { id: 'asc' }],
    select: { id: true, glAccountId: true, debitNgn: true, creditNgn: true },
  });
  let allocLineNo = 0;
  for (const a of legMeta) {
    allocLineNo += 1;
    const legLineNo = Number.isFinite(a.lineNo) && a.lineNo > 0 ? a.lineNo : allocLineNo;
    // Match this allocation to the journal line on the same GL account + amount.
    const wanted = toDecimal(a.amountNgn);
    const match = createdLines.find((jl) => {
      const side = isInflow ? jl.creditNgn : jl.debitNgn;
      return jl.glAccountId === a.accountId && Math.abs(Number(side) - Number(wanted)) < 0.005;
    });
    await tx.bankFeedAllocation.create({
      data: {
        feedLineId: line.id,
        lineNo: legLineNo,
        accountId: a.accountId,
        division: a.division,
        farmSiteId: a.farmSiteId ?? null,
        taxCodeId: a.taxCodeId ?? null,
        taxAmountNgn: money(a.taxAmountNgn ?? 0).toFixed(2),
        supplierId: a.supplierId ?? null,
        customerId: a.customerId ?? null,
        linkedEntityType: a.linkedEntityType ?? null,
        linkedEntityId: a.linkedEntityId ?? null,
        amountNative: toDecimal(a.amountNative ?? a.amountNgn).toFixed(2),
        fxRate: toDecimal(a.fxRate ?? '1').toFixed(4),
        amountNgn: toDecimal(a.amountNgn).toFixed(2),
        memo: a.memo ? String(a.memo).slice(0, 255) : null,
        journalLineId: match?.id ?? null,
      },
    });
  }

  // ---- close the line + link the journal ----------------------------------
  const changed = await tx.bankStatementFeedLine.updateMany({
    where: { id: line.id, status: 'FOR_REVIEW' },
    data: {
      status: 'CATEGORIZED',
      postedJournalEntryId: journalId,
      resolutionMode: mode,
      processedById: actor.userId,
      processedAt: new Date(),
    },
  });
  if (changed.count !== 1) {
    throw new PostingError('FEED_LINE_ALREADY_PROCESSED', 'That statement line was resolved by someone else a moment ago — refresh and try again.');
  }
  // Every journal the resolution produced is stamped with the line too, so the
  // ledger can be read from either end (statement → ledger, ledger → statement).
  await tx.journalEntry.updateMany({ where: { sourceType: 'BANK_FEED_LINE', sourceId: line.id, statementFeedLineId: null }, data: { statementFeedLineId: line.id } });

  return { journalId, journalRef };
}

// ---------------------------------------------------------------------------
//  A. CATEGORIZE — single account or a 2–N leg split
// ---------------------------------------------------------------------------

export interface CategorizeInput {
  feedLineId: string;
  allocations: AllocationInput[];
  /** Optional bank fee swept out of this statement line (reduces the legs). */
  bankFeeNgn?: string;
  bankFeeTaxNgn?: string;
  bankFeeTaxCodeId?: string | null;
  applyRuleId?: string | null;
}

export async function categorizeLineWorkflow(input: CategorizeInput, actor: Actor, client: Db = rootDb) {
  if (!input.allocations?.length) {
    throw new PostingError('CATEGORIZE_NEEDS_LEGS', 'Choose at least one GL account to categorize this line.');
  }
  return client.$transaction(async (tx) => {
    await lockFeedLine(tx, input.feedLineId);
    const line = await loadLineOrThrow(tx, input.feedLineId);
    assertOpen(line);

    const mode: ResolutionMode = input.allocations.length > 1 ? 'SPLIT_CATEGORIZE' : 'DIRECT_CATEGORIZE';
    const { journalId, journalRef } = await postAndLink({
      tx, line, actor, mode,
      allocations: input.allocations.map((a, i) => ({ ...a, lineNo: i + 1 })),
      bankFeeNgn: input.bankFeeNgn ? money(input.bankFeeNgn) : undefined,
      bankFeeTaxNgn: input.bankFeeTaxNgn ? money(input.bankFeeTaxNgn) : undefined,
      bankFeeTaxCodeId: input.bankFeeTaxCodeId,
      memo: `${mode === 'SPLIT_CATEGORIZE' ? `Split categorised (${input.allocations.length} legs)` : 'Categorised'} — ${line.description}`,
    });

    if (input.applyRuleId) {
      await tx.bankStatementFeedLine.update({ where: { id: line.id }, data: { appliedRuleId: input.applyRuleId } });
    }
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role,
      entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'CATEGORIZE',
      after: {
        traceCode: line.traceCode, journalEntryRef: journalRef, mode,
        legs: input.allocations.length,
        total: money(line.amount).toFixed(2),
        bankFee: money(input.bankFeeNgn ?? 0).toFixed(2),
      },
    });
    return { feedLineId: line.id, traceCode: line.traceCode, journalId, journalRef, status: 'CATEGORIZED' as const, mode };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ---------------------------------------------------------------------------
//  B. MATCH TO A SUB-LEDGER VOUCHER — vendor bill, payable, invoice, PO, imprest
// ---------------------------------------------------------------------------

export type SubLedgerEntity = 'VENDOR_BILL' | 'VENDOR_BILL_PAYMENT' | 'CORPORATE_PAYABLE' | 'ACCOUNTING_INVOICE' | 'PURCHASE_ORDER' | 'IMPREST_ACCOUNT' | 'EXPENSE';

export interface MatchSubLedgerInput {
  feedLineId: string;
  entityType: SubLedgerEntity;
  entityId: string;
  /** Optional bank fee collected on this line (e.g. a NIP fee on a payment). */
  bankFeeNgn?: string;
  bankFeeTaxNgn?: string;
  bankFeeTaxCodeId?: string | null;
  memo?: string | null;
}

export async function matchToSubLedgerWorkflow(input: MatchSubLedgerInput, actor: Actor, client: Db = rootDb) {
  return client.$transaction(async (tx) => {
    await lockFeedLine(tx, input.feedLineId);
    const line = await loadLineOrThrow(tx, input.feedLineId);
    assertOpen(line);

    const lineAmount = money(line.amount);
    const fee = money(input.bankFeeNgn ?? 0);
    const net = lineAmount.minus(fee);
    if (net.lte(0)) throw new PostingError('BANK_FEE_EXCEEDS_LINE', 'The bank fee cannot be the whole line amount — categorize the fee on its own line instead.');

    const isInflow = line.direction === 'INFLOW';
    let allocation: AllocationInput;
    let linkedLabel = '';
    let settlementNote = '';

    if (isInflow) {
      // ---- inflow: settle a customer invoice or a purchase-order receivable ----
      if (input.entityType === 'ACCOUNTING_INVOICE') {
        const invoice = await tx.accountingInvoice.findUnique({
          where: { id: input.entityId },
          include: { customer: { select: { id: true, buyerName: true } }, receipts: { select: { amount: true } } },
        });
        if (!invoice) throw new PostingError('INVOICE_NOT_FOUND', 'That customer invoice no longer exists.');
        const already = invoice.receipts.reduce((s, r) => s.plus(r.amount), toDecimal(0));
        const open = money(invoice.netReceivableToCompany).minus(already);
        if (net.gt(open)) {
          throw new PostingError('INVOICE_OVERPAYMENT', `The invoice ${invoice.invoiceRef} only has ₦${open.toFixed(2)} outstanding; this line (net of the fee) is ₦${net.toFixed(2)}. Categorize the excess separately.`);
        }
        const receipt = await tx.accountingInvoiceReceipt.create({
          data: {
            receiptRef: await receiptRef(tx),
            accountingInvoiceId: invoice.id,
            amount: net.toFixed(2),
            receiptDate: utcDate(line.txDate.toISOString().slice(0, 10)),
            bankAccountId: line.bankAccountId,
            bankReference: line.externalReference?.slice(0, 120) ?? null,
            notes: `Statement ${line.traceCode ?? ''} · ${line.description}`.slice(0, 400),
            createdById: actor.userId,
          },
        });
        await tx.accountingInvoice.update({
          where: { id: invoice.id },
          data: { amountReceived: already.plus(net).toFixed(2), status: already.plus(net).gte(money(invoice.netReceivableToCompany)) ? 'PAID' : invoice.status },
        });
        allocation = {
          accountId: await glIdByCode(tx, GL_CODE.RECEIVABLES_EXPORT),
          lineNo: 1, division: 'AGRO_EXPORT', amountNgn: net.toFixed(2),
          customerId: invoice.customer.id, linkedEntityType: 'ACCOUNTING_INVOICE', linkedEntityId: invoice.id,
          memo: `Receipt on ${invoice.invoiceRef} — ${invoice.customer.buyerName}`.slice(0, 250),
        };
        linkedLabel = `receipt ${receipt.receiptRef} on invoice ${invoice.invoiceRef}`;
        settlementNote = `Invoice settled to ${already.plus(net).toFixed(2)} of ${money(invoice.netReceivableToCompany).toFixed(2)}`;
      } else if (input.entityType === 'PURCHASE_ORDER') {
        const po = await tx.purchaseOrder.findUnique({ where: { id: input.entityId }, select: { id: true, poNumber: true, customerId: true, status: true } });
        if (!po) throw new PostingError('PO_NOT_FOUND', 'That purchase order no longer exists.');
        allocation = {
          accountId: await glIdByCode(tx, GL_CODE.RECEIVABLES_EXPORT),
          lineNo: 1, division: 'AGRO_EXPORT', amountNgn: net.toFixed(2),
          customerId: po.customerId, linkedEntityType: 'PURCHASE_ORDER', linkedEntityId: po.id,
          memo: `Receipt against ${po.poNumber}`.slice(0, 250),
        };
        linkedLabel = `purchase order ${po.poNumber}`;
      } else {
        throw new PostingError('ENTITY_TYPE_NOT_FOR_INFLOW', `A ${input.entityType.replaceAll('_', ' ').toLowerCase()} cannot be settled by an inflow — pick an invoice or a purchase order.`);
      }
    } else {
      // ---- outflow: settle a vendor bill, a corporate payable, or fund imprest ----
      if (input.entityType === 'VENDOR_BILL') {
        const bill = await tx.vendorBill.findUnique({
          where: { id: input.entityId },
          include: { supplier: { select: { id: true, name: true } } },
        });
        if (!bill) throw new PostingError('BILL_NOT_FOUND', 'That vendor bill no longer exists.');
        const open = money(bill.netPayableToVendor).minus(money(bill.amountPaid)).minus(money(bill.creditsApplied));
        if (net.gt(open)) {
          throw new PostingError('BILL_OVERPAYMENT', `Vendor bill ${bill.billRef} only has ₦${open.toFixed(2)} outstanding; this line (net of the fee) is ₦${net.toFixed(2)}. Categorize the excess separately.`);
        }
        // Create the payment + its allocation, then post the settlement journal
        // through the same `postAccountingJournal` path the ledger uses.
        const payment = await tx.vendorBillPayment.create({
          data: {
            paymentRef: await paymentRef(tx),
            supplierId: bill.supplierId,
            paymentDate: utcDate(line.txDate.toISOString().slice(0, 10)),
            totalAmount: net.toFixed(2),
            bankAccountId: line.bankAccountId,
            paymentMethod: 'BANK_TRANSFER',
            reference: line.externalReference?.slice(0, 120) ?? null,
            notes: `Statement ${line.traceCode ?? ''} · ${line.description}`.slice(0, 400),
            createdById: actor.userId,
            approvedById: actor.userId,
            approvedAt: new Date(),
          },
        });
        await tx.vendorBillPaymentAllocation.create({
          data: { vendorBillPaymentId: payment.id, vendorBillId: bill.id, amount: net.toFixed(2) },
        });
        await tx.vendorBill.update({
          where: { id: bill.id },
          data: {
            amountPaid: money(bill.amountPaid).plus(net).toFixed(2),
            status: money(bill.amountPaid).plus(net).gte(money(bill.netPayableToVendor).minus(money(bill.creditsApplied))) ? 'PAID' : bill.status,
          },
        });
        allocation = {
          accountId: await glIdByCode(tx, GL_CODE.PAYABLES_TRADE),
          lineNo: 1, division: 'AGRO_EXPORT', amountNgn: net.toFixed(2),
          supplierId: bill.supplierId, linkedEntityType: 'VENDOR_BILL', linkedEntityId: bill.id,
          memo: `Payment on ${bill.billRef} — ${bill.supplier.name}`.slice(0, 250),
        };
        linkedLabel = `payment ${payment.paymentRef} on bill ${bill.billRef}`;
        settlementNote = `Bill settled to ${money(bill.amountPaid).plus(net).toFixed(2)} of ${money(bill.netPayableToVendor).toFixed(2)}`;
      } else if (input.entityType === 'CORPORATE_PAYABLE') {
        const payable = await tx.corporatePayable.findUnique({ where: { id: input.entityId }, include: { settlements: { select: { amountNgn: true } } } });
        if (!payable) throw new PostingError('PAYABLE_NOT_FOUND', 'That corporate payable no longer exists.');
        const settled = payable.settlements.reduce((s, x) => s.plus(x.amountNgn), toDecimal(0));
        const open = money(payable.principalNgn).plus(money(payable.markupNgn)).minus(settled);
        if (net.gt(open)) {
          throw new PostingError('PAYABLE_OVERPAYMENT', `Payable ${payable.payableRef} only has ₦${open.toFixed(2)} outstanding; this line (net of the fee) is ₦${net.toFixed(2)}.`);
        }
        const settlement = await tx.payableSettlement.create({
          data: {
            settlementRef: await settlementRef(tx),
            corporatePayableId: payable.id,
            bankAccountId: line.bankAccountId,
            amountNgn: net.toFixed(2),
            settlementDate: utcDate(line.txDate.toISOString().slice(0, 10)),
            notes: `Statement ${line.traceCode ?? ''} · ${line.description}`.slice(0, 400),
            recordedById: actor.userId,
          },
        });
        await tx.corporatePayable.update({
          where: { id: payable.id },
          data: { status: settled.plus(net).gte(money(payable.principalNgn).plus(money(payable.markupNgn))) ? 'SETTLED' : payable.status, settledAt: settled.plus(net).gte(money(payable.principalNgn).plus(money(payable.markupNgn))) ? new Date() : payable.settledAt },
        });
        allocation = {
          accountId: await glIdByCode(tx, GL_CODE.PAYABLES_CORPORATE),
          lineNo: 1, division: 'CORPORATE_HQ', amountNgn: net.toFixed(2),
          linkedEntityType: 'CORPORATE_PAYABLE', linkedEntityId: payable.id,
          memo: `Settlement on ${payable.payableRef} — ${payable.creditorName}`.slice(0, 250),
        };
        linkedLabel = `settlement ${settlement.settlementRef} on payable ${payable.payableRef}`;
        settlementNote = `Payable settled to ${settled.plus(net).toFixed(2)} of ${money(payable.principalNgn).plus(money(payable.markupNgn)).toFixed(2)}`;
      } else if (input.entityType === 'IMPREST_ACCOUNT') {
        const imprest = await tx.imprestAccount.findUnique({ where: { id: input.entityId }, select: { id: true, accountCode: true, custodianName: true, location: true } });
        if (!imprest) throw new PostingError('IMPREST_NOT_FOUND', 'That imprest account no longer exists.');
        const txRef = await imprestRef(tx);
        await tx.imprestTransaction.create({
          data: {
            transactionRef: txRef,
            entryType: 'FUNDING',
            amountNgn: net.toFixed(2),
            transactionDate: utcDate(line.txDate.toISOString().slice(0, 10)),
            bankAccountId: line.bankAccountId,
            imprestAccountId: imprest.id,
            division: 'CORPORATE_HQ',
            description: `Statement ${line.traceCode ?? ''} · ${line.description}`.slice(0, 400),
            recordedById: actor.userId,
          },
        });
        allocation = {
          accountId: await glIdByCode(tx, GL_CODE.CASH_ON_HAND),
          lineNo: 1, division: 'CORPORATE_HQ', amountNgn: net.toFixed(2),
          linkedEntityType: 'IMPREST_ACCOUNT', linkedEntityId: imprest.id,
          memo: `Imprest funding ${imprest.accountCode} — ${imprest.location}`.slice(0, 250),
        };
        linkedLabel = `imprest transaction ${txRef} on ${imprest.accountCode}`;
      } else {
        throw new PostingError('ENTITY_TYPE_NOT_FOR_OUTFLOW', `A ${input.entityType.replaceAll('_', ' ').toLowerCase()} cannot be settled by an outflow — pick a vendor bill, corporate payable or imprest account.`);
      }
    }

    const { journalId, journalRef } = await postAndLink({
      tx, line, actor, mode: 'SUBLEDGER_MATCH', allocations: [allocation],
      bankFeeNgn: fee.gt(0) ? fee : undefined,
      bankFeeTaxNgn: input.bankFeeTaxNgn ? money(input.bankFeeTaxNgn) : undefined,
      bankFeeTaxCodeId: input.bankFeeTaxCodeId,
      memo: `Sub-ledger match (${input.entityType.replaceAll('_', ' ').toLowerCase()}) — ${line.description}`,
    });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role,
      entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'MATCH_SUBLEDGER',
      after: {
        traceCode: line.traceCode, journalEntryRef: journalRef, mode: 'SUBLEDGER_MATCH',
        entityType: input.entityType, entityId: input.entityId, linkedLabel, settlementNote,
        bankFee: fee.toFixed(2),
      },
    });
    return { feedLineId: line.id, traceCode: line.traceCode, journalId, journalRef, status: 'CATEGORIZED' as const, linkedLabel, settlementNote };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ---------------------------------------------------------------------------
//  C. TRANSFER — inter-bank, FX, or imprest funding
// ---------------------------------------------------------------------------

export interface TransferInput {
  feedLineId: string;
  /** INTERBANK | FX | IMPREST */
  transferKind: 'INTERBANK' | 'FX' | 'IMPREST';
  /** Destination bank account for INTERBANK / FX. */
  toBankAccountId?: string | null;
  /** Imprest account for IMPREST. */
  imprestAccountId?: string | null;
  /** FX: the destination amount in its own currency and the rate used. */
  toAmountNative?: string | null;
  fxRate?: string | null;
  /** FX: the counterpart GL the converted amount lands in (defaults to bank GL). */
  toGlAccountId?: string | null;
  memo?: string | null;
  /** When the sister statement line is known, pair it so resolving one closes both. */
  pairedFeedLineId?: string | null;
}

export async function recordTransferWorkflow(input: TransferInput, actor: Actor, client: Db = rootDb) {
  return client.$transaction(async (tx) => {
    await lockFeedLine(tx, input.feedLineId);
    const line = await loadLineOrThrow(tx, input.feedLineId);
    assertOpen(line);

    const mode: ResolutionMode = input.transferKind === 'IMPREST' ? 'IMPREST_TRANSFER' : 'INTERBANK_TRANSFER';
    const amount = money(line.amount);

    // ---- the destination side -------------------------------------------------
    let destinationGlId: string;
    let destinationLabel: string;
    let linkedEntityType: string | null = null;
    let linkedEntityId: string | null = null;
    let fxRate = toDecimal(input.fxRate ?? '1');
    let amountNgnOut = amount;
    let destinationAmountNative = amount;

    if (input.transferKind === 'IMPREST') {
      if (!input.imprestAccountId) throw new PostingError('IMPREST_REQUIRED', 'Choose the imprest account this money is funding.');
      const imprest = await tx.imprestAccount.findUnique({ where: { id: input.imprestAccountId }, select: { id: true, accountCode: true, location: true, custodianName: true } });
      if (!imprest) throw new PostingError('IMPREST_NOT_FOUND', 'That imprest account no longer exists.');
      destinationGlId = await glIdByCode(tx, GL_CODE.FARM_CASH);
      destinationLabel = `imprest ${imprest.accountCode} · ${imprest.location}`;
      linkedEntityType = 'IMPREST_ACCOUNT';
      linkedEntityId = imprest.id;

      const txRef = await imprestRef(tx);
      await tx.imprestTransaction.create({
        data: {
          transactionRef: txRef,
          entryType: line.direction === 'OUTFLOW' ? 'FUNDING' : 'REPAYMENT_TO_OFFICE',
          amountNgn: amount.toFixed(2),
          transactionDate: utcDate(line.txDate.toISOString().slice(0, 10)),
          bankAccountId: line.bankAccountId,
          imprestAccountId: imprest.id,
          division: 'CORPORATE_HQ',
          description: `Statement ${line.traceCode ?? ''} · ${line.description}`.slice(0, 400),
          recordedById: actor.userId,
        },
      });
      destinationLabel = `${destinationLabel} · ${txRef}`;
    } else {
      if (!input.toBankAccountId) throw new PostingError('DESTINATION_BANK_REQUIRED', 'Choose the bank account this transfer went to.');
      if (input.toBankAccountId === line.bankAccountId) throw new PostingError('SAME_BANK_ACCOUNT', 'The source and destination bank accounts are the same. Choose the other bank.');
      const dest = await tx.bankAccount.findUnique({ where: { id: input.toBankAccountId }, select: { id: true, bankName: true, accountNumber: true, currency: true } });
      if (!dest) throw new PostingError('BANK_NOT_FOUND', 'The destination bank account does not exist.');
      destinationLabel = `${dest.bankName} · ${dest.accountNumber}`;
      destinationGlId = input.toGlAccountId ?? await glIdByCode(tx, BANK_GL_BY_CURRENCY[dest.currency] ?? GL_CODE.BANK_CORPORATE);
      linkedEntityType = 'BANK_ACCOUNT';
      linkedEntityId = dest.id;

      if (input.transferKind === 'FX') {
        if (!input.fxRate || !input.toAmountNative) {
          throw new PostingError('FX_RATE_REQUIRED', 'An FX transfer needs both the rate used and the destination amount in its own currency.');
        }
        fxRate = toDecimal(input.fxRate);
        if (fxRate.lte(0)) throw new PostingError('FX_RATE_INVALID', 'The FX rate must be greater than zero.');
        destinationAmountNative = toDecimal(input.toAmountNative);
        if (destinationAmountNative.lte(0)) throw new PostingError('FX_AMOUNT_INVALID', 'The destination amount must be greater than zero.');
        amountNgnOut = destinationAmountNative.times(fxRate);
      }
    }

    // ---- the bank side + destination side ------------------------------------
    const isOutflow = line.direction === 'OUTFLOW';
    const sourceBankGl = await glIdByCode(tx, BANK_GL_BY_CURRENCY[line.bankAccount.currency] ?? GL_CODE.BANK_CORPORATE);
    const srcCode = (await tx.glAccount.findUnique({ where: { id: sourceBankGl }, select: { accountCode: true } }))!.accountCode;
    const dstCode = (await tx.glAccount.findUnique({ where: { id: destinationGlId }, select: { accountCode: true } }))!.accountCode;

    const journalLegs: AccountingLeg[] = [];
    // Source bank moves by the statement amount.
    journalLegs.push({
      glCode: srcCode,
      side: isOutflow ? 'CREDIT' : 'DEBIT',
      amountNgn: amount.toString(),
      memo: `Transfer ${isOutflow ? 'out' : 'in'} — ${destinationLabel}`.slice(0, 300),
      division: 'CORPORATE_HQ',
    });
    // Destination moves by the NGN value it received.
    journalLegs.push({
      glCode: dstCode,
      side: isOutflow ? 'DEBIT' : 'CREDIT',
      amountNgn: amountNgnOut.toString(),
      memo: `Transfer ${isOutflow ? 'to' : 'from'} ${destinationLabel}`.slice(0, 300),
      division: 'CORPORATE_HQ',
    });

    // An FX transfer's two NGN values differ by the gain/loss — book it, don't
    // bury it: the difference is real P&L and must appear on 7110.
    const fxDiff = amountNgnOut.minus(amount);
    if (input.transferKind === 'FX' && !fxDiff.isZero()) {
      if (fxDiff.gt(0)) {
        journalLegs.push({ glCode: GL_CODE.FX_GAIN_LOSS, side: 'DEBIT', amountNgn: fxDiff.toString(), memo: `FX loss on transfer — ${line.description}`.slice(0, 300), division: 'CORPORATE_HQ' });
      } else {
        journalLegs.push({ glCode: GL_CODE.FX_GAIN_LOSS, side: 'CREDIT', amountNgn: fxDiff.abs().toString(), memo: `FX gain on transfer — ${line.description}`.slice(0, 300), division: 'CORPORATE_HQ' });
      }
    }

    const journal = await postAccountingJournal(tx, {
      entryDate: line.txDate.toISOString().slice(0, 10),
      memo: `${input.transferKind === 'IMPREST' ? 'Imprest funding' : input.transferKind === 'FX' ? 'FX transfer' : 'Inter-bank transfer'} — ${destinationLabel}`.slice(0, 300),
      sourceType: input.transferKind === 'IMPREST' ? 'IMPREST_TRANSFER' : 'BANK_TRANSFER',
      sourceId: line.id,
      division: 'CORPORATE_HQ',
      journalType: 'AUTO_SUBLEDGER',
      approvalStatus: 'AUTO_POSTED',
      createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(),
      legs: journalLegs,
    });
    if (!journal) throw new PostingError('JOURNAL_EMPTY', 'The transfer produced no journal entry.');

    await tx.bankFeedAllocation.create({
      data: {
        feedLineId: line.id,
        lineNo: 1,
        accountId: destinationGlId,
        division: 'CORPORATE_HQ',
        linkedEntityType,
        linkedEntityId,
        amountNative: destinationAmountNative.toFixed(2),
        fxRate: fxRate.toFixed(4),
        amountNgn: amountNgnOut.toFixed(2),
        memo: input.memo ? String(input.memo).slice(0, 255) : `Transfer destination — ${destinationLabel}`.slice(0, 255),
      },
    });

    await tx.bankStatementFeedLine.updateMany({
      where: { id: line.id, status: 'FOR_REVIEW' },
      data: { status: 'CATEGORIZED', postedJournalEntryId: journal.id, resolutionMode: mode, processedById: actor.userId, processedAt: new Date() },
    });
    await tx.journalEntry.updateMany({ where: { sourceType: { in: ['BANK_TRANSFER', 'IMPREST_TRANSFER'] }, sourceId: line.id, statementFeedLineId: null }, data: { statementFeedLineId: line.id } });

    // ---- pair the mirror statement line --------------------------------------
    let pairedId: string | null = null;
    if (input.pairedFeedLineId) {
      await lockFeedLine(tx, input.pairedFeedLineId);
      const sister = await tx.bankStatementFeedLine.findUnique({ where: { id: input.pairedFeedLineId } });
      if (sister && sister.id !== line.id) {
        if (sister.status !== 'FOR_REVIEW' && sister.status !== 'MATCHED') {
          throw new PostingError('PAIRED_LINE_ALREADY_RESOLVED', `The paired statement line ${sister.traceCode ?? ''} is already ${sister.status.replaceAll('_', ' ').toLowerCase()}.`);
        }
        pairedId = sister.id;
        await tx.bankStatementFeedLine.update({
          where: { id: sister.id },
          data: { status: 'CATEGORIZED', postedJournalEntryId: journal.id, resolutionMode: mode, pairedTransferFeedLineId: line.id, processedById: actor.userId, processedAt: new Date() },
        });
        await tx.bankStatementFeedLine.update({ where: { id: line.id }, data: { pairedTransferFeedLineId: sister.id } });
      }
    } else {
      // Auto-pair: the exact mirror (opposite direction, same amount) on a
      // different bank account inside ±5 days, still open.
      const mirror = await tx.bankStatementFeedLine.findFirst({
        where: {
          id: { not: line.id },
          status: 'FOR_REVIEW',
          bankAccountId: input.toBankAccountId ? input.toBankAccountId : { not: line.bankAccountId },
          direction: line.direction === 'OUTFLOW' ? 'INFLOW' : 'OUTFLOW',
          amount: amount.toFixed(2),
          txDate: { gte: new Date(line.txDate.getTime() - 5 * 86_400_000), lte: new Date(line.txDate.getTime() + 5 * 86_400_000) },
          pairedTransferFeedLineId: null,
        },
        orderBy: { txDate: 'asc' },
      });
      if (mirror) {
        pairedId = mirror.id;
        await tx.bankStatementFeedLine.update({
          where: { id: mirror.id },
          data: { status: 'CATEGORIZED', postedJournalEntryId: journal.id, resolutionMode: mode, pairedTransferFeedLineId: line.id, processedById: actor.userId, processedAt: new Date() },
        });
        await tx.bankStatementFeedLine.update({ where: { id: line.id }, data: { pairedTransferFeedLineId: mirror.id } });
      }
    }

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role,
      entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'TRANSFER',
      after: {
        traceCode: line.traceCode, journalEntryRef: journal.entryRef, mode,
        transferKind: input.transferKind, destination: destinationLabel,
        amountNgn: amount.toFixed(2), amountNgnDestination: amountNgnOut.toFixed(2),
        fxRate: fxRate.toFixed(4), pairedFeedLineId: pairedId,
      },
    });

    return {
      feedLineId: line.id, traceCode: line.traceCode, journalId: journal.id, journalRef: journal.entryRef,
      status: 'CATEGORIZED' as const, mode, destinationLabel, pairedFeedLineId: pairedId,
    };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ---------------------------------------------------------------------------
//  D. UNDO — reverse the journal, clear the allocations, reopen the line
// ---------------------------------------------------------------------------

export async function undoResolutionWorkflow(input: { feedLineId: string; reason?: string }, actor: Actor, client: Db = rootDb) {
  return client.$transaction(async (tx) => {
    await lockFeedLine(tx, input.feedLineId);
    const line = await loadLineOrThrow(tx, input.feedLineId);
    if (line.status === 'FOR_REVIEW') throw new PostingError('FEED_LINE_OPEN', 'That statement line is already open — there is nothing to undo.');
    if (line.status === 'EXCLUDED') throw new PostingError('FEED_LINE_EXCLUDED', 'An excluded line has no journal to reverse — re-open it instead.');

    const allocationCount = await tx.bankFeedAllocation.count({ where: { feedLineId: line.id } });
    const journalIds = new Set<string>();
    if (line.postedJournalEntryId) journalIds.add(line.postedJournalEntryId);
    // A transfer journals from its own source key too, and the sister line may
    // point at the same journal — reverse it once, from wherever we find it.
    const related = await tx.journalEntry.findMany({
      where: { OR: [{ id: line.postedJournalEntryId ?? undefined }, { sourceType: 'BANK_FEED_LINE', sourceId: line.id }, { sourceType: { in: ['BANK_TRANSFER', 'IMPREST_TRANSFER'] }, sourceId: line.id }] },
      select: { id: true, entryRef: true, approvalStatus: true, sourceType: true, sourceId: true },
    });
    for (const j of related) journalIds.add(j.id);

    let reversedRefs: string[] = [];
    for (const id of journalIds) {
      const j = related.find((x) => x.id === id) ?? await tx.journalEntry.findUnique({ where: { id }, select: { id: true, entryRef: true, approvalStatus: true, sourceType: true, sourceId: true } });
      if (!j) continue;
      if (j.approvalStatus === 'REVERSED') continue;
      const reversal = await reverseJournalEntry(tx, {
        journalEntryId: j.id,
        reversalDate: new Date().toISOString().slice(0, 10),
        reason: input.reason?.trim() || `Undo statement resolution for ${line.traceCode ?? line.id}`,
        actorId: actor.userId,
        actorRole: actor.role,
      });
      reversedRefs.push(reversal.entryRef);
    }

    // Allocations are children of the resolution — delete them with it.
    await tx.bankFeedAllocation.deleteMany({ where: { feedLineId: line.id } });

    // Reopen the line and its transfer sister, if any.
    const sisterId = line.pairedTransferFeedLineId;
    await tx.bankStatementFeedLine.update({
      where: { id: line.id },
      data: { status: 'FOR_REVIEW', postedJournalEntryId: null, resolutionMode: null, matchedBankTransactionId: null, processedById: null, processedAt: null, pairedTransferFeedLineId: null },
    });
    if (sisterId) {
      await tx.bankStatementFeedLine.updateMany({
        where: { id: sisterId, postedJournalEntryId: line.postedJournalEntryId ?? undefined },
        data: { status: 'FOR_REVIEW', postedJournalEntryId: null, resolutionMode: null, processedById: null, processedAt: null, pairedTransferFeedLineId: null },
      });
    }

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role,
      entityType: 'BANK_STATEMENT_FEED_LINE', entityId: line.id, action: 'UNDO_CATEGORIZE',
      after: { traceCode: line.traceCode, reversedJournals: reversedRefs, allocationsRemoved: allocationCount, reason: input.reason ?? null, sisterFeedLineId: sisterId },
    });

    return { feedLineId: line.id, traceCode: line.traceCode, reversedJournals: reversedRefs, allocationsRemoved: allocationCount, status: 'FOR_REVIEW' as const };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ---------------------------------------------------------------------------
//  Reference allocators (same advisory-lock pattern as every other ref)
// ---------------------------------------------------------------------------


async function receiptRef(tx: Prisma.TransactionClient): Promise<string> {
  return allocateRef(tx, { prefix: 'RCP', table: 'accounting_invoice_receipts', column: 'receipt_ref', width: 4 });
}
async function paymentRef(tx: Prisma.TransactionClient): Promise<string> {
  return allocateRef(tx, { prefix: 'VBP', table: 'vendor_bill_payments', column: 'payment_ref', width: 4 });
}
async function settlementRef(tx: Prisma.TransactionClient): Promise<string> {
  return allocateRef(tx, { prefix: 'PSL', table: 'payable_settlements', column: 'settlement_ref', width: 4 });
}
async function imprestRef(tx: Prisma.TransactionClient): Promise<string> {
  return allocateRef(tx, { prefix: 'IMPR', table: 'imprest_transactions', column: 'transaction_ref', width: 4 });
}

async function glIdByCode(tx: Prisma.TransactionClient, code: string): Promise<string> {
  const gl = await tx.glAccount.findUnique({ where: { accountCode: code }, select: { id: true } });
  if (!gl) throw new PostingError('GL_ACCOUNT_MISSING', `GL account ${code} is not in the chart of accounts. Seed it before posting.`);
  return gl.id;
}

