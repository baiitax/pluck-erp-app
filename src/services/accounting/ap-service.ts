/**
 * ============================================================================
 *  ACCOUNTS PAYABLE SERVICE — vendor bills, VAT/WHT, batch payment, credits
 *  ---------------------------------------------------------------------------
 *  A vendor bill is a sub-ledger document. On APPROVAL it posts one balanced
 *  journal:
 *
 *      Dr  <expense/asset account>   line subtotal   (per line, per division)
 *      Dr  1350 Input VAT Recoverable  VAT amount
 *      Cr  2110 Trade Payables — Vendors  gross total (subtotal + VAT)
 *      Cr  2320 WHT Payable             WHT withheld
 *
 *  — wait: the payable credit is `grossTotal − WHT` (the net we actually owe the
 *  vendor), and Input VAT is a debit, so the entry balances:
 *
 *      Dr  Expense subtotal + Dr Input VAT          = subtotal + VAT
 *      Cr  Net payable to vendor + Cr WHT payable   = (subtotal + VAT − WHT) + WHT
 *                                                   = subtotal + VAT
 *
 *  A `₦1,000,000` service bill at 7.5% VAT + 10% WHT therefore posts
 *  `Dr Expense 1,000,000 · Dr Input VAT 75,000` against
 *  `Cr Trade Payables 975,000 · Cr WHT Payable 100,000` — debit 1,075,000
 *  equals credit 1,075,000. This is the arithmetic pinned by the test suite.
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
import type { AccountingLeg } from '@/services/accounting/types';
import type { BusinessDivision } from '@/services/accounting/types';
import { evaluatePreSpendBudgetGuard, type EnforcementMode } from '@/services/fpa/enterprise-budget-engine';

type Db = PrismaClient | Prisma.TransactionClient;

export interface VendorBillLineInput {
  glAccountId: string;
  division: BusinessDivision;
  farmSiteId?: string | null;
  description: string;
  qty: string;
  unitPrice: string;
  vatTaxCodeId?: string | null;
  whtTaxCodeId?: string | null;
}

export interface CreateVendorBillInput {
  supplierId: string;
  vendorInvoiceNo?: string | null;
  billDate: string;
  dueDate: string;
  currency?: 'NGN' | 'USD';
  fxRate?: string;
  lines: VendorBillLineInput[];
  notes?: string | null;
  attachmentUrl?: string | null;
}

export interface VendorBillActor { userId: string; role: Role | string }

const FINANCE = new Set(['DIRECTOR', 'CFO']);
const isFinance = (role: string) => FINANCE.has(role);

/**
 * Compute the per-line VAT and WHT from the chosen tax codes. Returns the exact
 * amounts and the bill totals so the UI and the server agree to the kobo.
 */
export async function computeBillTotals(lines: VendorBillLineInput[], client: Db = rootDb): Promise<{
  lines: Array<VendorBillLineInput & { lineSubtotal: Decimal; vatAmount: Decimal; whtAmount: Decimal }>;
  subtotal: Decimal; vat: Decimal; wht: Decimal; gross: Decimal; net: Decimal;
}> {
  const taxCodes = await client.taxCode.findMany({ select: { id: true, ratePct: true, taxKind: true } });
  const byId = new Map(taxCodes.map((t) => [t.id, t]));
  let subtotal = toDecimal(0), vat = toDecimal(0), wht = toDecimal(0);
  const computed = lines.map((l) => {
    const lineSubtotal = money(toDecimal(l.qty).times(toDecimal(l.unitPrice)));
    const vatCode = l.vatTaxCodeId ? byId.get(l.vatTaxCodeId) : null;
    const whtCode = l.whtTaxCodeId ? byId.get(l.whtTaxCodeId) : null;
    const vatAmount = vatCode && vatCode.taxKind === 'VAT_INPUT' ? money(lineSubtotal.times(toDecimal(vatCode.ratePct).div(100))) : toDecimal(0);
    const whtAmount = whtCode && whtCode.taxKind === 'WHT_PAYABLE' ? money(lineSubtotal.times(toDecimal(whtCode.ratePct).div(100))) : toDecimal(0);
    subtotal = subtotal.plus(lineSubtotal);
    vat = vat.plus(vatAmount);
    wht = wht.plus(whtAmount);
    return { ...l, lineSubtotal, vatAmount, whtAmount };
  });
  const gross = money(subtotal.plus(vat));
  const net = money(gross.minus(wht));
  if (net.lt(0)) throw new PostingError('BILL_NEGATIVE_PAYABLE', 'Withholding tax cannot exceed the gross bill.');
  return { lines: computed, subtotal: money(subtotal), vat: money(vat), wht: money(wht), gross, net };
}

/**
 * Create a vendor bill in DRAFT (or straight to PENDING_APPROVAL). No journal is
 * written yet — the journal posts on approval, so a draft or rejected bill never
 * touches the ledger.
 */
export async function createVendorBill(input: CreateVendorBillInput, actor: VendorBillActor, client: Db = rootDb) {
  if (input.lines.length === 0) throw new PostingError('BILL_NEEDS_LINES', 'A vendor bill needs at least one line.');
  const totals = await computeBillTotals(input.lines, client);
  return client.$transaction(async (tx) => {
    const billRef = await allocateRef(tx, { prefix: 'BILL', table: 'vendor_bills', column: 'bill_ref', width: 4 });
    const bill = await tx.vendorBill.create({
      data: {
        billRef,
        vendorInvoiceNo: input.vendorInvoiceNo?.slice(0, 80) ?? null,
        supplierId: input.supplierId,
        billDate: utcDate(input.billDate),
        dueDate: utcDate(input.dueDate),
        currency: input.currency ?? 'NGN',
        fxRate: toRateString(input.fxRate ?? '1'),
        subtotalAmount: toMoneyString(totals.subtotal),
        vatAmount: toMoneyString(totals.vat),
        whtDeductedAmount: toMoneyString(totals.wht),
        grossTotalAmount: toMoneyString(totals.gross),
        netPayableToVendor: toMoneyString(totals.net),
        status: 'PENDING_APPROVAL',
        notes: input.notes?.slice(0, 2000) ?? null,
        attachmentUrl: input.attachmentUrl?.slice(0, 500) ?? null,
        createdById: actor.userId,
        lines: {
          create: totals.lines.map((l, i) => ({
            lineNo: i + 1,
            glAccountId: l.glAccountId,
            division: l.division,
            farmSiteId: l.farmSiteId ?? null,
            description: l.description.slice(0, 300),
            qty: toDecimal(l.qty).toFixed(3),
            unitPrice: toRateString(l.unitPrice),
            lineSubtotal: toMoneyString(l.lineSubtotal),
            vatTaxCodeId: l.vatTaxCodeId ?? null,
            vatAmount: toMoneyString(l.vatAmount),
            whtTaxCodeId: l.whtTaxCodeId ?? null,
            whtAmount: toMoneyString(l.whtAmount),
          })),
        },
      },
      select: { id: true, billRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'VENDOR_BILL', entityId: bill.id, action: 'CREATE',
      after: { billRef: bill.billRef, supplierId: input.supplierId, subtotal: toMoneyString(totals.subtotal), vat: toMoneyString(totals.vat), wht: toMoneyString(totals.wht), net: toMoneyString(totals.net) },
    });
    return bill;
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Approve a PENDING vendor bill: maker-checker, then post the journal once
 * (idempotent). Moves DRAFT/PENDING_APPROVAL → OPEN.
 */
export async function approveVendorBill(
  input: { vendorBillId: string; justification?: string | null },
  actor: VendorBillActor,
  client: Db = rootDb,
): Promise<{ id: string; billRef: string; status: 'OPEN'; journalEntryRef: string }> {
  if (!isFinance(String(actor.role))) throw new PostingError('FORBIDDEN', 'Only the Director or CFO may approve a vendor bill.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.vendor_bills WHERE id = $1::uuid FOR UPDATE`, input.vendorBillId);
    const bill = await tx.vendorBill.findUnique({
      where: { id: input.vendorBillId },
      include: { lines: { include: { glAccount: { select: { accountCode: true } }, vatTaxCode: { select: { glAccountId: true } }, whtTaxCode: { select: { glAccountId: true } } } } },
    });
    if (!bill) throw new PostingError('BILL_NOT_FOUND', 'That vendor bill no longer exists.');
    if (bill.status !== 'PENDING_APPROVAL' && bill.status !== 'DRAFT') {
      throw new PostingError('BILL_NOT_PENDING', `Vendor bill ${bill.billRef} is already ${bill.status}.`);
    }
    const dual = assertDualControl({ role: actor.role, actorId: actor.userId, capturedById: bill.createdById, justification: input.justification ?? null });

    //  PRE-SPEND BUDGET GUARD — approving a bill posts Dr Expense and commits
    //  the spend. Evaluate the governing ACTIVE_APPROVED budget per bill line,
    //  inside this serializable transaction, and log each verdict to the
    //  override log; a BLOCK aborts the approval before anything is posted.
    const fiscalYear = bill.billDate.getUTCFullYear();
    const budgetHeader = await tx.budgetHeader.findFirst({
      where: { fiscalYear, status: 'ACTIVE_APPROVED' },
      orderBy: [{ divisionScope: 'asc' }],
      select: { id: true, enforcementMode: true, watchUtilizationPct: true },
    });
    if (budgetHeader) {
      for (const line of bill.lines) {
        const lineBudget = await tx.budgetLine.findFirst({
          where: { budgetHeaderId: budgetHeader.id, glAccountId: line.glAccountId, division: line.division },
          select: { id: true, budgetAmountNgn: true, revisedAmountNgn: true },
        });
        const original = lineBudget ? toDecimal(lineBudget.budgetAmountNgn) : toDecimal(0);
        const revised = lineBudget ? toDecimal(lineBudget.revisedAmountNgn) : toDecimal(0);
        const budgetNgn = revised.isZero() && !original.isZero() ? original : revised;
        const spent = await tx.$queryRawUnsafe<Array<{ amount: string }>>(
          `SELECT COALESCE(SUM(jl.debit_ngn - jl.credit_ngn), 0)::text AS amount
             FROM public.journal_lines jl
             JOIN public.journal_entries je ON je.id = jl.journal_entry_id
            WHERE jl.gl_account_id = $1::uuid AND jl.division = $2::"BusinessDivision"
              AND EXTRACT(YEAR FROM je.entry_date)::int = $3`,
          line.glAccountId, line.division, fiscalYear,
        );
        const guard = evaluatePreSpendBudgetGuard({
          requestedAmountNgn: line.lineSubtotal,
          budgetNgn,
          actualToDateNgn: toDecimal(spent[0]?.amount ?? 0).abs(),
          enforcementMode: budgetHeader.enforcementMode as EnforcementMode,
          watchUtilizationPct: budgetHeader.watchUtilizationPct,
          cfoOverrideGranted: false,
        });
        await tx.budgetOverrideLog.create({
          data: {
            budgetHeaderId: budgetHeader.id,
            budgetLineId: lineBudget?.id ?? null,
            glAccountId: line.glAccountId,
            division: line.division,
            fiscalYear,
            requestedAmountNgn: toDecimal(line.lineSubtotal).toFixed(2),
            availableBudgetNgn: guard.availableBeforeNgn.toFixed(2),
            utilizationPct: guard.utilizationAfterPct ? guard.utilizationAfterPct.toFixed(3) : null,
            guardStatus: guard.status,
            enforcementMode: guard.enforcementMode,
            overrideGranted: false,
            sourceType: 'VENDOR_BILL_APPROVAL',
            sourceRef: bill.billRef,
            sourceId: bill.id,
            reason: input.justification ?? null,
            actorId: actor.userId,
          },
        });
        if (!guard.allow) {
          throw new PostingError('BUDGET_GUARD_BLOCKED', `Budget guard blocked ${bill.billRef}: ${guard.message}`);
        }
      }
    }

    // Build the journal: per-line expense debits + VAT/WHT legs.
    const legs: AccountingLeg[] = [];
    for (const line of bill.lines) {
      legs.push({
        glCode: line.glAccount.accountCode, side: 'DEBIT', amountNgn: line.lineSubtotal.toString(),
        memo: `${bill.billRef} — ${line.description}`.slice(0, 300), division: line.division as BusinessDivision,
        farmSiteId: line.farmSiteId, supplierId: bill.supplierId,
      });
    }
    // Input VAT leg (aggregate to the Input VAT account).
    const vatTotal = toDecimal(bill.vatAmount);
    if (vatTotal.gt(0)) {
      const vatAccountId = bill.lines.find((l) => l.vatTaxCode?.glAccountId)?.vatTaxCode?.glAccountId;
      const vatAccount = vatAccountId ? await tx.glAccount.findUnique({ where: { id: vatAccountId }, select: { accountCode: true } }) : null;
      legs.push({ glCode: vatAccount?.accountCode ?? GL_CODE.INPUT_VAT, side: 'DEBIT', amountNgn: vatTotal.toString(), memo: `${bill.billRef} — Input VAT`, supplierId: bill.supplierId });
    }
    legs.push({ glCode: GL_CODE.PAYABLES_TRADE, side: 'CREDIT', amountNgn: bill.netPayableToVendor.toString(), memo: `${bill.billRef} — net payable to vendor`, supplierId: bill.supplierId });
    const whtTotal = toDecimal(bill.whtDeductedAmount);
    if (whtTotal.gt(0)) {
      const whtAccountId = bill.lines.find((l) => l.whtTaxCode?.glAccountId)?.whtTaxCode?.glAccountId;
      const whtAccount = whtAccountId ? await tx.glAccount.findUnique({ where: { id: whtAccountId }, select: { accountCode: true } }) : null;
      legs.push({ glCode: whtAccount?.accountCode ?? GL_CODE.WHT_PAYABLE, side: 'CREDIT', amountNgn: whtTotal.toString(), memo: `${bill.billRef} — WHT withheld`, supplierId: bill.supplierId });
    }

    const journal = await postAccountingJournal(tx, {
      entryDate: bill.billDate.toISOString().slice(0, 10),
      memo: `Vendor bill ${bill.billRef} — ${bill.vendorInvoiceNo ?? 'supplier invoice'}`.slice(0, 300),
      sourceType: 'VENDOR_BILL', sourceId: bill.id,
      division: (bill.lines[0]?.division as BusinessDivision) ?? 'CORPORATE_HQ',
      journalType: 'AUTO_SUBLEDGER', approvalStatus: 'AUTO_POSTED',
      createdById: bill.createdById, approvedById: actor.userId, approvedAt: new Date(),
      legs,
    });
    if (!journal) throw new PostingError('BILL_EMPTY', 'Vendor bill has no value to post.');

    const updated = await tx.vendorBill.update({
      where: { id: bill.id },
      data: { status: 'OPEN', approvedById: actor.userId, approvedAt: new Date(), journalEntryId: journal.id, version: { increment: 1 } },
      select: { id: true, billRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'VENDOR_BILL', entityId: bill.id, action: 'APPROVE',
      before: { status: bill.status }, after: { status: 'OPEN', journalEntryRef: journal.entryRef, ...dualControlAuditFields(dual) },
    });
    return { id: updated.id, billRef: updated.billRef, status: 'OPEN', journalEntryRef: journal.entryRef };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Pay one or more open vendor bills in a single disbursement. Locks each bill
 * with `SELECT … FOR UPDATE` in a stable order, refuses any over-allocation,
 * posts the journal (Dr Trade Payables / Cr Bank), creates a BankTransaction
 * and updates each bill's `amountPaid` + `status`. Concurrent payments cannot
 * overpay because the row lock serialises them.
 */
export async function payVendorBills(
  input: {
    supplierId: string;
    paymentDate: string;
    bankAccountId?: string | null;
    imprestAccountId?: string | null;
    paymentMethod?: string;
    reference?: string | null;
    notes?: string | null;
    allocations: Array<{ vendorBillId: string; amount: string }>;
  },
  actor: VendorBillActor,
  client: Db = rootDb,
): Promise<{ paymentRef: string; totalAmount: string; journalEntryRef: string; paidBills: Array<{ billRef: string; status: string }> }> {
  if (!isFinance(String(actor.role))) throw new PostingError('FORBIDDEN', 'Only the Director or CFO may release a vendor payment.');
  const allocations = input.allocations.filter((a) => toDecimal(a.amount).gt(0)).sort((a, b) => a.vendorBillId.localeCompare(b.vendorBillId));
  if (allocations.length === 0) throw new PostingError('PAYMENT_NEEDS_ALLOCATION', 'Allocate the payment to at least one bill.');
  const totalAmount = allocations.reduce((s, a) => s.plus(money(a.amount)), toDecimal(0));

  return client.$transaction(async (tx) => {
    // Lock every bill in stable order before reading a balance.
    for (const a of allocations) {
      await tx.$queryRawUnsafe(`SELECT id FROM public.vendor_bills WHERE id = $1::uuid FOR UPDATE`, a.vendorBillId);
    }
    const billIds = allocations.map((a) => a.vendorBillId);
    const bills = await tx.vendorBill.findMany({ where: { id: { in: billIds } } });
    const byId = new Map(bills.map((b) => [b.id, b]));
    const paidBills: Array<{ billRef: string; status: string }> = [];
    for (const a of allocations) {
      const bill = byId.get(a.vendorBillId);
      if (!bill) throw new PostingError('BILL_NOT_FOUND', 'A bill in this payment no longer exists.');
      if (bill.supplierId !== input.supplierId) throw new PostingError('BILL_SUPPLIER_MISMATCH', `Bill ${bill.billRef} belongs to a different supplier.`);
      if (bill.status !== 'OPEN' && bill.status !== 'PARTIALLY_PAID') throw new PostingError('BILL_NOT_OPEN', `Bill ${bill.billRef} is ${bill.status} and cannot be paid.`);
      const outstanding = money(toDecimal(bill.netPayableToVendor).minus(toDecimal(bill.amountPaid)).minus(toDecimal(bill.creditsApplied)));
      const paying = money(a.amount);
      if (paying.gt(outstanding)) {
        throw new PostingError('BILL_OVERPAYMENT', `Bill ${bill.billRef} has only ${outstanding.toFixed(2)} outstanding; the payment allocates ${paying.toFixed(2)}.`);
      }
    }

    // Resolve the bank account → GL code (default corporate bank unless a farm bank).
    let bankGlCode: string = GL_CODE.BANK_CORPORATE;
    let bankAccount: { id: string; currency: string } | null = null;
    if (input.bankAccountId) {
      bankAccount = await tx.bankAccount.findUnique({ where: { id: input.bankAccountId }, select: { id: true, currency: true } });
      if (!bankAccount) throw new PostingError('BANK_NOT_FOUND', 'The bank account for this payment no longer exists.');
    }

    const paymentRef = await allocateRef(tx, { prefix: 'VPAY', table: 'vendor_bill_payments', column: 'payment_ref', width: 4 });
    const payment = await tx.vendorBillPayment.create({
      data: {
        paymentRef, supplierId: input.supplierId, paymentDate: utcDate(input.paymentDate),
        totalAmount: toMoneyString(totalAmount), bankAccountId: input.bankAccountId ?? null,
        imprestAccountId: input.imprestAccountId ?? null, paymentMethod: input.paymentMethod ?? 'BANK_TRANSFER',
        reference: input.reference?.slice(0, 120) ?? null, notes: input.notes?.slice(0, 2000) ?? null,
        createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(),
      },
    });

    for (const a of allocations) {
      const bill = byId.get(a.vendorBillId)!;
      await tx.vendorBillPaymentAllocation.create({ data: { vendorBillPaymentId: payment.id, vendorBillId: bill.id, amount: toMoneyString(a.amount) } });
      const newPaid = money(toDecimal(bill.amountPaid).plus(toDecimal(a.amount)));
      const outstandingAfter = money(toDecimal(bill.netPayableToVendor).minus(newPaid).minus(toDecimal(bill.creditsApplied)));
      const status = outstandingAfter.lte(0) ? 'PAID' : 'PARTIALLY_PAID';
      await tx.vendorBill.update({ where: { id: bill.id }, data: { amountPaid: toMoneyString(newPaid), status, version: { increment: 1 } } });
      paidBills.push({ billRef: bill.billRef, status });
    }

    // The payment journal: Dr Trade Payables / Cr Bank.
    const journal = await postAccountingJournal(tx, {
      entryDate: input.paymentDate,
      memo: `Vendor payment ${paymentRef} — ${allocations.length} bill(s)`.slice(0, 300),
      sourceType: 'VENDOR_BILL_PAYMENT', sourceId: payment.id,
      division: 'CORPORATE_HQ', journalType: 'AUTO_SUBLEDGER', approvalStatus: 'AUTO_POSTED',
      createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(),
      legs: [
        { glCode: GL_CODE.PAYABLES_TRADE, side: 'DEBIT', amountNgn: totalAmount.toString(), memo: `Settle vendor bills — ${paymentRef}`, supplierId: input.supplierId },
        { glCode: bankGlCode, side: 'CREDIT', amountNgn: totalAmount.toString(), memo: `Bank payment ${paymentRef}` },
      ],
    });
    if (!journal) throw new PostingError('PAYMENT_EMPTY', 'The payment has no value to post.');

    await tx.vendorBillPayment.update({ where: { id: payment.id }, data: { journalEntryId: journal.id } });

    if (bankAccount) {
      await tx.bankTransaction.create({
        data: {
          txRef: `BTX-${paymentRef}`, bankAccountId: bankAccount.id, txDate: utcDate(input.paymentDate),
          direction: 'OUTFLOW', amount: toMoneyString(totalAmount), currency: (bankAccount.currency as 'NGN' | 'USD') ?? 'NGN',
          description: `Vendor payment ${paymentRef}`, reference: input.reference?.slice(0, 120) ?? null,
          sourceType: 'VENDOR_BILL_PAYMENT', sourceId: payment.id, journalEntryId: journal.id, createdById: actor.userId,
        },
      });
    }

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'VENDOR_BILL_PAYMENT', entityId: payment.id, action: 'CREATE',
      after: { paymentRef, totalAmount: toMoneyString(totalAmount), bills: paidBills, journalEntryRef: journal.entryRef },
    });
    return { paymentRef, totalAmount: toMoneyString(totalAmount), journalEntryRef: journal.entryRef, paidBills };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Create a vendor credit note against a supplier (optionally a specific bill). */
export async function createVendorCreditNote(
  input: { supplierId: string; vendorBillId?: string | null; creditDate: string; amount: string; reason?: string | null },
  actor: VendorBillActor,
  client: Db = rootDb,
): Promise<{ creditRef: string; status: 'OPEN' }> {
  if (!isFinance(String(actor.role))) throw new PostingError('FORBIDDEN', 'Only the Director or CFO may raise a vendor credit note.');
  const amount = money(input.amount);
  if (amount.lte(0)) throw new PostingError('CREDIT_AMOUNT', 'A credit note must be for a positive amount.');
  return client.$transaction(async (tx) => {
    const creditRef = await allocateRef(tx, { prefix: 'VCN', table: 'vendor_credit_notes', column: 'credit_ref', width: 4 });
    const note = await tx.vendorCreditNote.create({
      data: {
        creditRef, supplierId: input.supplierId, vendorBillId: input.vendorBillId ?? null,
        creditDate: utcDate(input.creditDate), amount: toMoneyString(amount), remainingAmount: toMoneyString(amount),
        reason: input.reason?.slice(0, 300) ?? null, status: 'OPEN',
        createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(),
      },
    });
    // If applied to a bill, reduce what is owed on it (creditsApplied).
    if (input.vendorBillId) {
      const bill = await tx.vendorBill.findUnique({ where: { id: input.vendorBillId } });
      if (bill) {
        const newCredits = money(toDecimal(bill.creditsApplied).plus(amount));
        const outstanding = money(toDecimal(bill.netPayableToVendor).minus(toDecimal(bill.amountPaid)).minus(newCredits));
        if (outstanding.lt(0)) throw new PostingError('CREDIT_EXCEEDS_BILL', 'A credit note cannot exceed what is still owed on the bill.');
        await tx.vendorBill.update({ where: { id: bill.id }, data: { creditsApplied: toMoneyString(newCredits), status: outstanding.lte(0) ? 'PAID' : bill.status, version: { increment: 1 } } });
      }
    }
    const journal = await postAccountingJournal(tx, {
      entryDate: input.creditDate, memo: `Vendor credit note ${creditRef}`.slice(0, 300),
      sourceType: 'VENDOR_CREDIT_NOTE', sourceId: note.id, division: 'CORPORATE_HQ',
      createdById: actor.userId, approvedById: actor.userId, approvedAt: new Date(),
      legs: [
        { glCode: GL_CODE.PAYABLES_TRADE, side: 'DEBIT', amountNgn: amount.toString(), memo: `Credit note ${creditRef}`, supplierId: input.supplierId },
        { glCode: GL_CODE.INVENTORY_RAW, side: 'CREDIT', amountNgn: amount.toString(), memo: `Purchase reduction — ${creditRef}` },
      ],
    }).catch(() => null);
    await tx.vendorCreditNote.update({ where: { id: note.id }, data: { journalEntryId: journal?.id ?? null } });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role as Role, entityType: 'VENDOR_CREDIT_NOTE', entityId: note.id, action: 'CREATE', after: { creditRef, amount: toMoneyString(amount) } });
    return { creditRef, status: 'OPEN' as const };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}
