'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { writeAudit } from '@/lib/audit';
import { requireActionSession } from '@/lib/session';
import { assertDualControl, dualControlAuditFields, readJustification, selfApprovalReasonSuffix } from '@/lib/dual-control';
import { toMoneyString, toDecimal } from '@/lib/money';
import { batchExpenseSchema, ticketSchema, userSchema } from '@/schemas';

export interface ActionState { error?: string; ok?: boolean; message?: string }

async function refOf(prefix: string, count: number): Promise<string> {
  return `${prefix}-${new Date().getUTCFullYear()}-${String(count + 1).padStart(4, '0')}`;
}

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

  let baseCount = await db.expense.count();
  try {
    await db.$transaction(async (tx) => {
      for (const r of d.rows) {
        const cat = catMap.get(r.categoryId)!;
        const expenseRef = `EXP-${new Date().getUTCFullYear()}-${String(++baseCount).padStart(4, '0')}`;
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
  await db.$transaction(async (tx) => {
    const e = await tx.expense.findUniqueOrThrow({ where: { id } });
    if (e.status !== 'PENDING') return;
    // DUAL CONTROL — the capturer may not also sign off an approval.
    const dual = decision === 'APPROVED'
      ? assertDualControl({ role: session.role, actorId: session.userId, capturedById: e.expenseById, justification })
      : { selfApproval: false, reason: null };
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
  const ticketRef = await refOf('TKT', await db.approvalTicket.count());
  await db.$transaction(async (tx) => {
    const t = await tx.approvalTicket.create({
      data: { ticketRef, ticketType: d.ticketType, title: d.title, description: d.description || null, amountNgn: d.amountNgn ? toMoneyString(d.amountNgn) : null, amountUsd: d.amountUsd ? toMoneyString(d.amountUsd) : null, requestedById: session.userId, status: 'PENDING' },
    });
    await writeAudit(tx, { actorId: session.userId, actorRole: session.role, entityType: 'APPROVAL_TICKET', entityId: t.id, action: 'CREATE', after: { ticketRef, title: d.title } });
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
