'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { requireActionSession } from '@/lib/session';
import { assertDualControl, dualControlAuditFields, readJustification, selfApprovalReasonSuffix } from '@/lib/dual-control';
import { toMoneyString, toDecimal } from '@/lib/money';
import { batchExpenseSchema, ticketSchema, userSchema } from '@/schemas';
import { allocateRef } from '@/lib/ref-sequence';
import { COST_BUCKET_TO_GL_CODE } from '@/services/fpa/pre-spend';
import { evaluatePreSpendBudgetGuard, type EnforcementMode } from '@/services/fpa/enterprise-budget-engine';

export interface ActionState { error?: string; ok?: boolean; message?: string }

/** Batch daily factory expense sheet — rapid multi-row entry in one transaction. */
export async function createBatchExpensesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('expenses.capture'); } catch (e) { return { error: (e as Error).message }; }

  const expenseDate = String(formData.get('expenseDate') ?? '');
  const rowsJson = String(formData.get('rows') ?? '[]');
  let rowsRaw: unknown;
  try { rowsRaw = JSON.parse(rowsJson); } catch { return { error: 'Malformed batch rows.' }; }

  const parsed = batchExpenseSchema.safeParse({ expenseDate, rows: rowsRaw });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid batch' };
  const d = parsed.data;

  const catIds = [...new Set(d.rows.map((r) => r.categoryId))];
  const cats = await db.expenseCategory.findMany({ where: { id: { in: catIds } } });
  const catMap = new Map(cats.map((c) => [c.id, c]));
  if (cats.length !== catIds.length) return { error: 'One or more expense categories are invalid.' };

  try {
    await db.$transaction(async (tx) => {
      for (const r of d.rows) {
        const cat = catMap.get(r.categoryId)!;
        // Each row draws its own number under the family lock, inside the
        // transaction that inserts it — `count() + 1` read once before the
        // transaction let two sheets open at the same time hand out the same
        // references and fail the whole batch on the unique index.
        const expenseRef = await allocateRef(tx, { prefix: 'EXP', table: 'expenses', column: 'expense_ref' });
        const e = await tx.expense.create({
          data: { expenseRef, categoryId: r.categoryId, costBucket: cat.costBucket, description: r.description, amountNgn: toMoneyString(r.amountNgn), expenseDate: new Date(d.expenseDate), vendorName: r.vendorName || null, status: 'PENDING', expenseById: session.userId },
        });
        await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'EXPENSE', entityId: e.id, action: 'CREATE_BATCH', after: { expenseRef, amountNgn: toMoneyString(r.amountNgn), costBucket: cat.costBucket } });
      }
    });
  } catch (err) {
    return { error: `Batch failed: ${(err as Error).message.slice(0, 200)}` };
  }
  revalidatePath('/finance/expenses');
  return { ok: true, message: `${d.rows.length} expense row(s) submitted for approval.` };
}

export async function decideExpenseAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('expenses.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'APPROVED');
  if (!id) return;
  const justification = readJustification(formData);
  //  A CFO or Director may grant the budget override for a soft block; anyone
  //  else's checkbox is ignored. A strict hard cap cannot be overridden.
  const cfoOverrideRequested = String(formData.get('budgetOverride') ?? '').toUpperCase() === 'YES';
  const cfoOverrideGranted = cfoOverrideRequested && (session.role === 'CFO' || session.role === 'DIRECTOR');
  await db.$transaction(async (tx) => {
    // FOR UPDATE: two approvers clicking at the same moment both read PENDING
    // without the lock, both wrote APPROVED, and the audit trail showed two
    // approvals for one document — or, worse, an approve and a reject where the
    // later write silently overwrote the earlier decision with no trace that
    // the document had already been decided.
    const locked = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM public.expenses WHERE id = $1::uuid FOR UPDATE`, id,
    );
    if (locked.length === 0) throw new Error('That expense no longer exists.');
    const e = await tx.expense.findUniqueOrThrow({ where: { id } });
    if (e.status !== 'PENDING') return;
    // DUAL CONTROL — the capturer may not also sign off an approval.
    const dual = decision === 'APPROVED'
      ? assertDualControl({ role: session.role, actorId: session.userId, capturedById: e.expenseById, justification })
      : { selfApproval: false, reason: null };
    //  PRE-SPEND BUDGET GUARD — approving an expense is the moment the spend
    //  becomes committed. Resolve the governing ACTIVE_APPROVED budget for the
    //  expense's fiscal year, map its cost bucket onto the GL account the budget
    //  guards, and evaluate the guard INSIDE this transaction so the row lock we
    //  already hold on the expense is the same serialisation point.
    if (decision === 'APPROVED') {
      const fiscalYear = e.expenseDate.getUTCFullYear();
      const header = await tx.budgetHeader.findFirst({
        where: { fiscalYear, status: 'ACTIVE_APPROVED' },
        orderBy: [{ divisionScope: 'asc' }],
        select: { id: true, enforcementMode: true, watchUtilizationPct: true },
      });
      if (header) {
        const glCode = COST_BUCKET_TO_GL_CODE[e.costBucket] ?? null;
        const gl = glCode
          ? await tx.glAccount.findFirst({ where: { accountCode: glCode }, select: { id: true } })
          : null;
        let budgetNgn = toDecimal(0);
        let actualNgn = toDecimal(0);
        if (gl) {
          const line = await tx.budgetLine.findFirst({
            where: { budgetHeaderId: header.id, glAccountId: gl.id, division: e.division },
            select: { id: true, budgetAmountNgn: true, revisedAmountNgn: true },
          });
          if (line) {
            const original = toDecimal(line.budgetAmountNgn);
            const revised = toDecimal(line.revisedAmountNgn);
            budgetNgn = revised.isZero() && !original.isZero() ? original : revised;
          }
          const spent = await tx.$queryRawUnsafe<Array<{ amount: string }>>(
            `SELECT COALESCE(SUM(jl.debit_ngn - jl.credit_ngn), 0)::text AS amount
               FROM public.journal_lines jl
               JOIN public.journal_entries je ON je.id = jl.journal_entry_id
              WHERE jl.gl_account_id = $1::uuid AND jl.division = $2::"BusinessDivision"
                AND EXTRACT(YEAR FROM je.entry_date)::int = $3`,
            gl.id, e.division, fiscalYear,
          );
          actualNgn = toDecimal(spent[0]?.amount ?? 0).abs();
        }
        const guard = evaluatePreSpendBudgetGuard({
          requestedAmountNgn: e.amountNgn,
          budgetNgn,
          actualToDateNgn: actualNgn,
          enforcementMode: header.enforcementMode as EnforcementMode,
          watchUtilizationPct: header.watchUtilizationPct,
          cfoOverrideGranted,
        });
        //  Persist the verdict: an allowed WATCH/WARN is still evidence an
        //  approver saw the overrun; a BLOCK is a refused spend the audit trail
        //  must show even though nothing was written to the expense.
        await tx.budgetOverrideLog.create({
          data: {
            budgetHeaderId: header.id,
            glAccountId: gl?.id ?? null,
            division: e.division,
            fiscalYear,
            requestedAmountNgn: toDecimal(e.amountNgn).toFixed(2),
            availableBudgetNgn: guard.availableBeforeNgn.toFixed(2),
            utilizationPct: guard.utilizationAfterPct ? guard.utilizationAfterPct.toFixed(3) : null,
            guardStatus: guard.status,
            enforcementMode: guard.enforcementMode,
            overrideGranted: guard.allow && guard.requiresCfoOverride && cfoOverrideGranted,
            sourceType: 'EXPENSE_APPROVAL',
            sourceRef: e.expenseRef,
            sourceId: e.id,
            reason: justification || (cfoOverrideRequested ? 'CFO budget override granted at approval.' : null),
            actorId: session.userId,
          },
        });
        if (!guard.allow) {
          throw new Error(`Budget guard blocked this approval: ${guard.message}`);
        }
      }
    }
    await tx.expense.update({ where: { id }, data: { status: decision === 'APPROVED' ? 'APPROVED' : 'REJECTED', approvedById: session.userId, approvedAt: new Date() } });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'EXPENSE', entityId: id, action: decision === 'APPROVED' ? 'APPROVE' : 'REJECT', before: { status: e.status }, after: { status: decision, ...dualControlAuditFields(dual) } });
  });
  revalidatePath('/finance/expenses');
}

export async function createTicketAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  let session;
  try { session = await requireActionSession('tickets.create'); } catch (e) { return { error: (e as Error).message }; }
  const parsed = ticketSchema.safeParse(Object.fromEntries(formData.entries()));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
  const d = parsed.data;
  if (!d.amountNgn && !d.amountUsd) return { error: 'Enter an amount in NGN or USD.' };
  // Allocated inside the transaction, under the family lock — two tickets
  // raised in the same second used to be handed the same reference.
  const ticketRef = await db.$transaction(async (tx) => {
    const ref = await allocateRef(tx, { prefix: 'TKT', table: 'approval_tickets', column: 'ticket_ref' });
    const t = await tx.approvalTicket.create({
      data: { ticketRef: ref, ticketType: d.ticketType, title: d.title, description: d.description || null, amountNgn: d.amountNgn ? toMoneyString(d.amountNgn) : null, amountUsd: d.amountUsd ? toMoneyString(d.amountUsd) : null, requestedById: session.userId, status: 'PENDING' },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'APPROVAL_TICKET', entityId: t.id, action: 'CREATE', after: { ticketRef: ref, title: d.title } });
    return ref;
  });
  revalidatePath('/governance/tickets');
  return { ok: true, message: `Ticket ${ticketRef} submitted for approval.` };
}

export async function decideTicketAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('tickets.approve');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'APPROVED');
  const note = String(formData.get('decisionNote') ?? '').trim();
  const justification = readJustification(formData);
  if (!id) return;
  await db.$transaction(async (tx) => {
    // FOR UPDATE — see `decideExpenseAction`. Without the row lock, two
    // deciders race on the same ticket and the second decision overwrites the
    // first with no record that the ticket was already settled.
    const locked = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM public.approval_tickets WHERE id = $1::uuid FOR UPDATE`, id,
    );
    if (locked.length === 0) throw new Error('That ticket no longer exists.');
    const t = await tx.approvalTicket.findUniqueOrThrow({ where: { id } });
    if (t.status !== 'PENDING') return;
    // DUAL CONTROL — the requester may not also approve the request.
    const dual = decision === 'APPROVED'
      ? assertDualControl({ role: session.role, actorId: session.userId, capturedById: t.requestedById, justification })
      : { selfApproval: false, reason: null };
    const suffix = selfApprovalReasonSuffix(dual);
    await tx.approvalTicket.update({
      where: { id },
      data: {
        status: decision === 'APPROVED' ? 'APPROVED' : 'REJECTED',
        decidedById: session.userId,
        decisionNote: [note, suffix].filter(Boolean).join(' | ') || null,
        decidedAt: new Date(),
      },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'APPROVAL_TICKET', entityId: id, action: decision === 'APPROVED' ? 'APPROVE' : 'REJECT', before: { status: 'PENDING' }, after: { status: decision, note: note || null, ...dualControlAuditFields(dual) } });
  });
  revalidatePath('/governance/tickets');
}
