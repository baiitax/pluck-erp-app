/**
 * ============================================================================
 *  ACCOUNTS RECEIVABLE SERVICE — accounting invoices, receipts, credit notes
 *  ---------------------------------------------------------------------------
 *  A general/service invoice (non-PO billing: processing fees, storage/
 *  logistics charges, claims, rebates) posts on approval:
 *
 *      Dr  12xx Trade Receivables     gross total (subtotal + VAT)
 *      Cr  41xx Revenue account        line subtotal (per line, per division)
 *      Cr  2310 Output VAT Payable     VAT amount
 *      Dr  1360 WHT Credit Receivable  WHT a customer withheld from our invoice
 *
 *  Net receivable to the company = gross total − WHT withheld; the payment that
 *  settles the invoice clears Receivables against the bank with a cash leg.
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { Decimal, money, toDecimal, toMoneyString, toRateString } from '@/lib/money';
import { recordAuditLog } from '@/services/audit-service';
import { assertDualControl, dualControlAuditFields } from '@/lib/dual-control';
import { allocateRef } from '@/lib/ref-sequence';
import type { Role } from '@/lib/rbac';
import { postAccountingJournal, utcDate, PostingError } from '@/services/accounting/posting-engine';
import { GL_CODE } from '@/services/accounting/types';
import type { AccountingLeg, BusinessDivision } from '@/services/accounting/types';

type Db = PrismaClient | Prisma.TransactionClient;

export interface InvoiceLineInput {
  glAccountId: string;
  division: BusinessDivision;
  farmSiteId?: string | null;
  description: string;
  qty: string;
  unitPrice: string;
  vatTaxCodeId?: string | null;
  whtTaxCodeId?: string | null;
}

export interface CreateInvoiceInput {
  customerId: string;
  invoiceDate: string;
  dueDate: string;
  currency?: 'NGN' | 'USD';
  fxRate?: string;
  lines: InvoiceLineInput[];
  notes?: string | null;
  attachmentUrl?: string | null;
}

export interface ArActor { userId: string; role: Role | string }

const FINANCE = new Set(['DIRECTOR', 'CFO']);
const isFinance = (role: string) => FINANCE.has(role);

export async function computeInvoiceTotals(lines: InvoiceLineInput[], client: Db = rootDb): Promise<{
  lines: Array<InvoiceLineInput & { lineSubtotal: Decimal; vatAmount: Decimal; whtAmount: Decimal }>;
  subtotal: Decimal; vat: Decimal; wht: Decimal; gross: Decimal; net: Decimal;
}> {
  const taxCodes = await client.taxCode.findMany({ select: { id: true, ratePct: true, taxKind: true } });
  const byId = new Map(taxCodes.map((t) => [t.id, t]));
  let subtotal = toDecimal(0), vat = toDecimal(0), wht = toDecimal(0);
  const computed = lines.map((l) => {
    const lineSubtotal = money(toDecimal(l.qty).times(toDecimal(l.unitPrice)));
    const vatCode = l.vatTaxCodeId ? byId.get(l.vatTaxCodeId) : null;
    const whtCode = l.whtTaxCodeId ? byId.get(l.whtTaxCodeId) : null;
    const vatAmount = vatCode && (vatCode.taxKind === 'VAT_OUTPUT' || vatCode.taxKind === 'VAT_INPUT') ? money(lineSubtotal.times(toDecimal(vatCode.ratePct).div(100))) : toDecimal(0);
    const whtAmount = whtCode && whtCode.taxKind === 'WHT_RECEIVABLE' ? money(lineSubtotal.times(toDecimal(whtCode.ratePct).div(100))) : toDecimal(0);
    subtotal = subtotal.plus(lineSubtotal);
    vat = vat.plus(vatAmount);
    wht = wht.plus(whtAmount);
    return { ...l, lineSubtotal, vatAmount, whtAmount };
  });
  const gross = money(subtotal.plus(vat));
  const net = money(gross.minus(wht));
  if (net.lt(0)) throw new PostingError('INVOICE_NEGATIVE_RECEIVABLE', 'Withholding tax cannot exceed the gross invoice.');
  return { lines: computed, subtotal: money(subtotal), vat: money(vat), wht: money(wht), gross, net };
}

export async function createAccountingInvoice(input: CreateInvoiceInput, actor: ArActor, client: Db = rootDb) {
  if (input.lines.length === 0) throw new PostingError('INVOICE_NEEDS_LINES', 'An invoice needs at least one line.');
  const totals = await computeInvoiceTotals(input.lines, client);
  return client.$transaction(async (tx) => {
    const invoiceRef = await allocateRef(tx, { prefix: 'INV', table: 'accounting_invoices', column: 'invoice_ref', width: 4 });
    const invoice = await tx.accountingInvoice.create({
      data: {
        invoiceRef, customerId: input.customerId,
        invoiceDate: utcDate(input.invoiceDate), dueDate: utcDate(input.dueDate),
        currency: input.currency ?? 'NGN', fxRate: toRateString(input.fxRate ?? '1'),
        subtotalAmount: toMoneyString(totals.subtotal), vatAmount: toMoneyString(totals.vat),
        whtReceivableAmount: toMoneyString(totals.wht), grossTotalAmount: toMoneyString(totals.gross),
        netReceivableToCompany: toMoneyString(totals.net),
        status: 'PENDING_APPROVAL', notes: input.notes?.slice(0, 2000) ?? null,
        attachmentUrl: input.attachmentUrl?.slice(0, 500) ?? null, createdById: actor.userId,
        lines: {
          create: totals.lines.map((l, i) => ({
            lineNo: i + 1, glAccountId: l.glAccountId, division: l.division, farmSiteId: l.farmSiteId ?? null,
            description: l.description.slice(0, 300), qty: toDecimal(l.qty).toFixed(3), unitPrice: toRateString(l.unitPrice),
            lineSubtotal: toMoneyString(l.lineSubtotal), vatTaxCodeId: l.vatTaxCodeId ?? null, vatAmount: toMoneyString(l.vatAmount),
            whtTaxCodeId: l.whtTaxCodeId ?? null, whtAmount: toMoneyString(l.whtAmount),
          })),
        },
      },
      select: { id: true, invoiceRef: true, status: true },
    });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'ACCOUNTING_INVOICE', entityId: invoice.id, action: 'CREATE', after: { invoiceRef: invoice.invoiceRef, customerId: input.customerId, gross: toMoneyString(totals.gross) } });
    return invoice;
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

export async function approveAccountingInvoice(
  input: { accountingInvoiceId: string; justification?: string | null },
  actor: ArActor,
  client: Db = rootDb,
): Promise<{ id: string; invoiceRef: string; status: 'OPEN'; journalEntryRef: string }> {
  if (!isFinance(String(actor.role))) throw new PostingError('FORBIDDEN', 'Only the Director or CFO may approve an accounting invoice.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.accounting_invoices WHERE id = $1::uuid FOR UPDATE`, input.accountingInvoiceId);
    const invoice = await tx.accountingInvoice.findUnique({
      where: { id: input.accountingInvoiceId },
      include: { lines: { include: { glAccount: { select: { accountCode: true } }, vatTaxCode: { select: { glAccountId: true } }, whtTaxCode: { select: { glAccountId: true } } } } },
    });
    if (!invoice) throw new PostingError('INVOICE_NOT_FOUND', 'That invoice no longer exists.');
    if (invoice.status !== 'PENDING_APPROVAL' && invoice.status !== 'DRAFT') throw new PostingError('INVOICE_NOT_PENDING', `Invoice ${invoice.invoiceRef} is already ${invoice.status}.`);
    const dual = assertDualControl({ role: actor.role, actorId: actor.userId, capturedById: invoice.createdById, justification: input.justification ?? null });

    const legs: AccountingLeg[] = [];
    legs.push({ glCode: GL_CODE.RECEIVABLES_DOMESTIC, side: 'DEBIT', amountNgn: invoice.grossTotalAmount.toString(), memo: `${invoice.invoiceRef} — receivable`, customerId: invoice.customerId });
    for (const line of invoice.lines) {
      legs.push({ glCode: line.glAccount.accountCode, side: 'CREDIT', amountNgn: line.lineSubtotal.toString(), memo: `${invoice.invoiceRef} — ${line.description}`.slice(0, 300), division: line.division as BusinessDivision, farmSiteId: line.farmSiteId, customerId: invoice.customerId });
    }
    const vatTotal = toDecimal(invoice.vatAmount);
    if (vatTotal.gt(0)) {
      const vatAccountId = invoice.lines.find((l) => l.vatTaxCode?.glAccountId)?.vatTaxCode?.glAccountId;
      const vatAccount = vatAccountId ? await tx.glAccount.findUnique({ where: { id: vatAccountId }, select: { accountCode: true } }) : null;
      legs.push({ glCode: vatAccount?.accountCode ?? GL_CODE.VAT_OUTPUT, side: 'CREDIT', amountNgn: vatTotal.toString(), memo: `${invoice.invoiceRef} — Output VAT`, customerId: invoice.customerId });
    }
    const whtTotal = toDecimal(invoice.whtReceivableAmount);
    if (whtTotal.gt(0)) {
      const whtAccountId = invoice.lines.find((l) => l.whtTaxCode?.glAccountId)?.whtTaxCode?.glAccountId;
      const whtAccount = whtAccountId ? await tx.glAccount.findUnique({ where: { id: whtAccountId }, select: { accountCode: true } }) : null;
      legs.push({ glCode: whtAccount?.accountCode ?? GL_CODE.WHT_RECEIVABLE, side: 'DEBIT', amountNgn: whtTotal.toString(), memo: `${invoice.invoiceRef} — WHT credit receivable`, customerId: invoice.customerId });
      // The receivable debited the FULL gross; WHT is a separate debit against
      // Receivables so the customer's account nets to gross − WHT:
      legs.push({ glCode: GL_CODE.RECEIVABLES_DOMESTIC, side: 'CREDIT', amountNgn: whtTotal.toString(), memo: `${invoice.invoiceRef} — WHT withheld, customer receivable reduced`, customerId: invoice.customerId });
    }

    const journal = await postAccountingJournal(tx, {
      entryDate: invoice.invoiceDate.toISOString().slice(0, 10),
      memo: `Accounting invoice ${invoice.invoiceRef}`.slice(0, 300),
      sourceType: 'ACCOUNTING_INVOICE', sourceId: invoice.id,
      division: (invoice.lines[0]?.division as BusinessDivision) ?? 'CORPORATE_HQ',
      journalType: 'AUTO_SUBLEDGER', approvalStatus: 'AUTO_POSTED',
      createdById: invoice.createdById, approvedById: actor.userId, approvedAt: new Date(), legs,
    });
    if (!journal) throw new PostingError('INVOICE_EMPTY', 'Invoice has no value to post.');

    const updated = await tx.accountingInvoice.update({
      where: { id: invoice.id },
      data: { status: 'OPEN', approvedById: actor.userId, approvedAt: new Date(), journalEntryId: journal.id, version: { increment: 1 } },
      select: { id: true, invoiceRef: true, status: true },
    });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'ACCOUNTING_INVOICE', entityId: invoice.id, action: 'APPROVE', before: { status: invoice.status }, after: { status: 'OPEN', journalEntryRef: journal.entryRef, ...dualControlAuditFields(dual) } });
    return { id: updated.id, invoiceRef: updated.invoiceRef, status: 'OPEN', journalEntryRef: journal.entryRef };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Record a customer receipt against an accounting invoice (clears Receivables). */
export async function recordInvoiceReceipt(
  input: { accountingInvoiceId: string; receiptDate: string; amount: string; bankAccountId?: string | null; bankReference?: string | null },
  actor: ArActor,
  client: Db = rootDb,
): Promise<{ receiptRef: string; status: string; journalEntryRef: string }> {
  const amount = money(input.amount);
  if (amount.lte(0)) throw new PostingError('RECEIPT_AMOUNT', 'A receipt must be for a positive amount.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.accounting_invoices WHERE id = $1::uuid FOR UPDATE`, input.accountingInvoiceId);
    const invoice = await tx.accountingInvoice.findUnique({ where: { id: input.accountingInvoiceId } });
    if (!invoice) throw new PostingError('INVOICE_NOT_FOUND', 'That invoice no longer exists.');
    if (invoice.status !== 'OPEN' && invoice.status !== 'PARTIALLY_PAID') throw new PostingError('INVOICE_NOT_OPEN', `Invoice ${invoice.invoiceRef} is ${invoice.status} and cannot receive a payment.`);
    const outstanding = money(toDecimal(invoice.netReceivableToCompany).minus(toDecimal(invoice.amountReceived)).minus(toDecimal(invoice.creditsApplied)));
    if (amount.gt(outstanding)) throw new PostingError('INVOICE_OVERPAYMENT', `Invoice ${invoice.invoiceRef} has only ${outstanding.toFixed(2)} outstanding.`);

    const receiptRef = await allocateRef(tx, { prefix: 'ARCPT', table: 'accounting_invoice_receipts', column: 'receipt_ref', width: 4 });
    const receipt = await tx.accountingInvoiceReceipt.create({
      data: { receiptRef, accountingInvoiceId: invoice.id, amount: toMoneyString(amount), receiptDate: utcDate(input.receiptDate), bankAccountId: input.bankAccountId ?? null, bankReference: input.bankReference?.slice(0, 120) ?? null, createdById: actor.userId },
    });
    const newReceived = money(toDecimal(invoice.amountReceived).plus(amount));
    const outstandingAfter = money(toDecimal(invoice.netReceivableToCompany).minus(newReceived).minus(toDecimal(invoice.creditsApplied)));
    const status = outstandingAfter.lte(0) ? 'PAID' : 'PARTIALLY_PAID';
    await tx.accountingInvoice.update({ where: { id: invoice.id }, data: { amountReceived: toMoneyString(newReceived), status, version: { increment: 1 } } });

    const journal = await postAccountingJournal(tx, {
      entryDate: input.receiptDate, memo: `Receipt ${receiptRef} — ${invoice.invoiceRef}`.slice(0, 300),
      sourceType: 'ACCOUNTING_INVOICE_RECEIPT', sourceId: receipt.id, division: 'CORPORATE_HQ',
      createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(),
      legs: [
        { glCode: GL_CODE.BANK_CORPORATE, side: 'DEBIT', amountNgn: amount.toString(), memo: `Bank receipt ${receiptRef}` },
        { glCode: GL_CODE.RECEIVABLES_DOMESTIC, side: 'CREDIT', amountNgn: amount.toString(), memo: `Settle ${invoice.invoiceRef}`, customerId: invoice.customerId },
      ],
    });
    if (journal) await tx.accountingInvoiceReceipt.update({ where: { id: receipt.id }, data: { journalEntryId: journal.id } });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'ACCOUNTING_INVOICE', entityId: invoice.id, action: 'RECEIPT', after: { receiptRef, amount: toMoneyString(amount), status } });
    return { receiptRef, status, journalEntryRef: journal?.entryRef ?? '' };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Create a customer credit note (credit memo) against an invoice or customer. */
export async function createCustomerCreditNote(
  input: { customerId: string; accountingInvoiceId?: string | null; creditDate: string; amount: string; reason?: string | null },
  actor: ArActor,
  client: Db = rootDb,
): Promise<{ creditRef: string; status: 'OPEN' }> {
  const amount = money(input.amount);
  if (amount.lte(0)) throw new PostingError('CREDIT_AMOUNT', 'A credit note must be for a positive amount.');
  return client.$transaction(async (tx) => {
    const creditRef = await allocateRef(tx, { prefix: 'CCN', table: 'customer_credit_notes', column: 'credit_ref', width: 4 });
    const note = await tx.customerCreditNote.create({
      data: { creditRef, customerId: input.customerId, accountingInvoiceId: input.accountingInvoiceId ?? null, creditDate: utcDate(input.creditDate), amount: toMoneyString(amount), remainingAmount: toMoneyString(amount), reason: input.reason?.slice(0, 300) ?? null, status: 'OPEN', createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date() },
    });
    if (input.accountingInvoiceId) {
      const invoice = await tx.accountingInvoice.findUnique({ where: { id: input.accountingInvoiceId } });
      if (invoice) {
        const newCredits = money(toDecimal(invoice.creditsApplied).plus(amount));
        const outstanding = money(toDecimal(invoice.netReceivableToCompany).minus(toDecimal(invoice.amountReceived)).minus(newCredits));
        if (outstanding.lt(0)) throw new PostingError('CREDIT_EXCEEDS_INVOICE', 'A credit note cannot exceed what is still owed on the invoice.');
        await tx.accountingInvoice.update({ where: { id: invoice.id }, data: { creditsApplied: toMoneyString(newCredits), status: outstanding.lte(0) ? 'PAID' : invoice.status, version: { increment: 1 } } });
      }
    }
    const journal = await postAccountingJournal(tx, {
      entryDate: input.creditDate, memo: `Customer credit note ${creditRef}`.slice(0, 300),
      sourceType: 'CUSTOMER_CREDIT_NOTE', sourceId: note.id, division: 'CORPORATE_HQ',
      createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(),
      legs: [
        { glCode: GL_CODE.LOCAL_SALES, side: 'DEBIT', amountNgn: amount.toString(), memo: `Credit memo ${creditRef}` },
        { glCode: GL_CODE.RECEIVABLES_DOMESTIC, side: 'CREDIT', amountNgn: amount.toString(), memo: `Reduce receivable — ${creditRef}`, customerId: input.customerId },
      ],
    }).catch(() => null);
    await tx.customerCreditNote.update({ where: { id: note.id }, data: { journalEntryId: journal?.id ?? null } });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'CUSTOMER_CREDIT_NOTE', entityId: note.id, action: 'CREATE', after: { creditRef, amount: toMoneyString(amount) } });
    return { creditRef, status: 'OPEN' as const };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}
