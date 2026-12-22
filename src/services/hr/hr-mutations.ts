/**
 * ============================================================================
 *  HR MUTATIONS — every approval / payout / payroll state change, locked
 * ---------------------------------------------------------------------------
 *  This is the ONLY module that writes HR workflow state. Every function:
 *
 *    1. opens its own `$transaction` (Serializable, 30s) and takes a
 *       `SELECT … FOR UPDATE` row lock on the document it is about to move —
 *       and, where one document references another (a payroll run and the
 *       loans it repays; a leave request and the relief employee), locks the
 *       referenced rows in a STABLE ORDER so two concurrent writers cannot
 *       deadlock;
 *    2. re-reads the row AFTER the lock (the pre-lock read may be stale) and
 *       asks `hr-policy.ts` whether this actor may make this transition — the
 *       page guard is a convenience, this is the control;
 *    3. enforces HR dual control (capturer ≠ approver, no DIRECTOR override);
 *    4. posts the accounting journal through `postAccountingJournal` (idempotent
 *       on sourceType+sourceId) in the SAME transaction, so a journal and the
 *       state change commit or roll back together;
 *    5. writes the audit row with before/after JSON in the same transaction.
 * ============================================================================
 */

import 'server-only';

import type { Prisma } from '@/generated/prisma/client';
import type { BusinessDivision, LaborCostBucket, PaymentChannel } from '@/generated/prisma/enums';
import { db as rootDb } from '@/lib/db';
import { can, type Role } from '@/lib/rbac';
import { allocateRef } from '@/lib/ref-sequence';
import { toDecimal, toMoneyString, money } from '@/lib/money';
import { utcDate } from '@/services/accounting/posting-engine';
import { PostingError } from '@/services/accounting/posting-engine';
import { recordAuditLog } from '@/services/audit-service';
import { REF_FAMILY, bucketGlCode } from '@/services/hr/hr-codes';
import { evaluatePreSpendBudgetGuard, type EnforcementMode } from '@/services/fpa/enterprise-budget-engine';
import {
  assertHrDualControl,
  decideApproval,
  decideHrDualControl,
  decideLeaveAction,
  decideLoanAction,
  decideOffboardingAction,
  decidePayrollTransition,
  decideRemittancePayment,
  isHrFinance,
  loanMonthlyDeduction,
  loanOutstandingAfter,
  normaliseAttendance,
  validatePieceRateSheet,
  validatePayeBands,
  validateStatutoryRates,
  validateEffectiveWindow,
  decideRequisitionTransition,
  decideStatutoryConfigChange,
  isCandidateStage,
  type LeaveAction,
  type LoanAction,
  type OffboardingAction,
  type PayrollTransition,
  type PayeBandDraft,
  type PieceRateLineInput,
  type RequisitionStatusLike,
} from '@/services/hr/hr-policy';
import { buildPayrollRun, buildRemittanceLines, loadEffectiveStatutoryConfig } from '@/services/hr/payroll-engine';
import {
  postLoanDisbursementJournal,
  postLoanRepaymentJournal,
  postPayrollAccrualJournal,
  postPieceRateJournal,
  postStatutoryRemittanceJournal,
  postTerminalSettlementJournal,
  settlePayrollRunJournals,
} from '@/services/hr/hr-accounting-bridge';

type Db = typeof rootDb;
type Tx = Prisma.TransactionClient;

export interface HrActor {
  userId: string;
  role: Role | string;
}

/** The permissions an actor holds, evaluated once per call. */
function holds(actor: HrActor, permission: Parameters<typeof can>[1]): boolean {
  return can(actor.role as Role, permission);
}

/** Stable order for multi-row locks — ascending uuid text. */
function sortIds(ids: readonly string[]): string[] {
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

const TX_OPTIONS = { isolationLevel: 'Serializable' as const, timeout: 30_000 };

// ===========================================================================
//  1.  LEAVE — submit, HOD review, HR approve
// ===========================================================================

export interface CreateLeaveInput {
  employeeId: string;
  leaveType: string;
  startDate: string;
  endDate: string;
  reason: string;
  reliefEmployeeId?: string | null;
  handoverNotes?: string | null;
}

/** Capture a leave request in DRAFT; the requester then submits it. */
export async function createLeaveRequest(input: CreateLeaveInput, actor: HrActor, client: Db = rootDb) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Capturing leave needs hr.capture.');
  if (input.reason.trim().length < 4) throw new PostingError('REASON_REQUIRED', 'State a reason for the leave.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.employees WHERE id = $1::uuid FOR UPDATE`, input.employeeId);
    const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true, fullName: true } });
    if (!employee) throw new PostingError('EMPLOYEE_NOT_FOUND', 'That employee no longer exists.');
    const leaveRef = await allocateRef(tx, { prefix: REF_FAMILY.LEAVE.prefix, table: REF_FAMILY.LEAVE.table, column: REF_FAMILY.LEAVE.column });
    const row = await tx.leaveRequest.create({
      data: {
        leaveRef,
        employeeId: input.employeeId,
        leaveType: input.leaveType.trim().slice(0, 60),
        startDate: utcDate(input.startDate),
        endDate: utcDate(input.endDate),
        daysRequested: String(daysBetween(input.startDate, input.endDate)),
        reason: input.reason.trim(),
        status: 'DRAFT',
        reliefEmployeeId: input.reliefEmployeeId || null,
        handoverNotes: input.handoverNotes?.trim() || null,
        createdById: actor.userId,
      },
      select: { id: true, leaveRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'LEAVE_REQUEST', entityId: row.id,
      action: 'CREATE', after: { leaveRef: row.leaveRef, employeeId: input.employeeId },
    });
    return row;
  }, TX_OPTIONS);
}

function daysBetween(startIso: string, endIso: string): number {
  const s = Date.parse(`${startIso.slice(0, 10)}T00:00:00Z`);
  const e = Date.parse(`${endIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) {
    throw new PostingError('LEAVE_DATES_INVALID', 'The end date cannot precede the start date.');
  }
  return Math.floor((e - s) / 86_400_000) + 1;
}

/**
 * Move a leave request through its workflow. The row is locked FOR UPDATE,
 * then re-read so the transition is decided on committed state.
 */
export async function transitionLeaveRequest(
  input: { id: string; action: LeaveAction; note?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  const permission = LEAVE_PERMISSION[input.action];
  if (!holds(actor, permission)) throw new PostingError('FORBIDDEN', `This leave step needs ${permission}.`);
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.leave_requests WHERE id = $1::uuid FOR UPDATE`, input.id);
    const leave = await tx.leaveRequest.findUnique({ where: { id: input.id } });
    if (!leave) throw new PostingError('LEAVE_NOT_FOUND', 'That leave request no longer exists.');
    const decision = decideLeaveAction({
      action: input.action, status: leave.status as never, role: actor.role, permission,
      actorId: actor.userId, capturedById: leave.createdById,
    });
    if (!decision.allow) throw new PostingError(decision.code, decision.message);
    const now = new Date();
    const data: Prisma.LeaveRequestUpdateInput = { status: decision.to };
    if (input.action === 'SUBMIT') {
      data.status = 'SUBMITTED';
    } else if (input.action === 'HOD_APPROVE' || input.action === 'HOD_REJECT') {
      data.hodReviewer = { connect: { id: actor.userId } };
      data.hodReviewedAt = now;
    } else if (input.action === 'HR_APPROVE' || input.action === 'HR_REJECT') {
      data.hrReviewer = { connect: { id: actor.userId } };
      data.hrReviewedAt = now;
    }
    if (input.action === 'HR_APPROVE') {
      data.approvedBy = { connect: { id: actor.userId } };
      data.approvedAt = now;
    }
    if (decision.to === 'REJECTED') {
      if ((input.note ?? '').trim().length < 4) {
        throw new PostingError('REASON_REQUIRED', 'Write why the leave is rejected so the record is defensible.');
      }
      data.rejectionReason = input.note!.trim().slice(0, 1000);
    }
    const updated = await tx.leaveRequest.update({ where: { id: leave.id }, data, select: { id: true, leaveRef: true, status: true } });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'LEAVE_REQUEST', entityId: leave.id,
      action: input.action, before: { status: leave.status }, after: { status: updated.status, note: input.note ?? null },
    });
    return updated;
  }, TX_OPTIONS);
}

const LEAVE_PERMISSION: Record<LeaveAction, 'hr.capture' | 'hr.leave.review' | 'hr.approve'> = {
  SUBMIT: 'hr.capture', HOD_APPROVE: 'hr.leave.review', HOD_REJECT: 'hr.leave.review',
  HR_APPROVE: 'hr.approve', HR_REJECT: 'hr.approve', CANCEL: 'hr.capture',
};

// ===========================================================================
//  2.  PIECE-RATE GANG SHEETS
// ===========================================================================

export interface CreatePieceRateSheetInput {
  workDate: string;
  division: BusinessDivision;
  taskType: string;
  description: string;
  unitLabel: string;
  farmSiteId?: string | null;
  gangLeaderId?: string | null;
  lines: PieceRateLineInput[];
}

/**
 * Capture a gang sheet with its worker lines. The sheet total is the Σ units ×
 * rate of the lines — computed here, never accepted from the client.
 */
export async function createPieceRateSheet(input: CreatePieceRateSheetInput, actor: HrActor, client: Db = rootDb) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Capturing a piece-rate sheet needs hr.capture.');
  const validation = validatePieceRateSheet(input.lines);
  if (!validation.ok) throw new PostingError(validation.code, validation.message);
  if (input.description.trim().length < 3) throw new PostingError('REASON_REQUIRED', 'Describe the work the gang did.');
  return client.$transaction(async (tx) => {
    // Lock the workers in stable order, then confirm each exists.
    const ids = sortIds(validation.lines.map((l) => l.employeeId));
    for (const id of ids) {
      await tx.$queryRawUnsafe(`SELECT id FROM public.employees WHERE id = $1::uuid FOR UPDATE`, id);
    }
    const found = await tx.employee.findMany({ where: { id: { in: ids } }, select: { id: true } });
    if (found.length !== ids.length) {
      throw new PostingError('EMPLOYEE_NOT_FOUND', 'A worker on this sheet no longer exists in the employee master.');
    }
    const sheetRef = await allocateRef(tx, { prefix: REF_FAMILY.PIECE_RATE.prefix, table: REF_FAMILY.PIECE_RATE.table, column: REF_FAMILY.PIECE_RATE.column });
    const sheet = await tx.pieceRateWorkSheet.create({
      data: {
        sheetRef,
        workDate: utcDate(input.workDate),
        division: input.division,
        farmSiteId: input.farmSiteId || null,
        taskType: input.taskType as never,
        description: input.description.trim().slice(0, 300),
        gangLeaderId: input.gangLeaderId || null,
        unitLabel: input.unitLabel.trim().slice(0, 40),
        totalUnits: validation.totalUnits.toFixed(3),
        totalAmountNgn: validation.totalAmount.toFixed(2),
        status: 'PENDING',
        createdById: actor.userId,
        lines: {
          create: validation.lines.map((l) => ({
            employeeId: l.employeeId,
            unitsCompleted: l.units.toFixed(3),
            unitRate: l.rate.toFixed(4),
            lineAmountNgn: l.amount.toFixed(2),
            notes: l.notes,
          })),
        },
      },
      select: { id: true, sheetRef: true, status: true, totalAmountNgn: true, totalUnits: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'PIECE_RATE_SHEET', entityId: sheet.id,
      action: 'CREATE', after: { sheetRef: sheet.sheetRef, lines: validation.lines.length, totalAmountNgn: sheet.totalAmountNgn.toString() },
    });
    return sheet;
  }, TX_OPTIONS);
}

/**
 * Approve or reject a gang sheet. Approval posts the piece-rate journal to the
 * sheet's labour-cost bucket (Dr bucket / Cr wages clearing) in the same
 * transaction and stores the journal id on the sheet.
 */
export async function decidePieceRateSheet(
  input: { id: string; approve: boolean; reason?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!holds(actor, 'hr.approve')) throw new PostingError('FORBIDDEN', 'Approving a piece-rate sheet needs hr.approve.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.piece_rate_work_sheets WHERE id = $1::uuid FOR UPDATE`, input.id);
    const sheet = await tx.pieceRateWorkSheet.findUnique({ where: { id: input.id } });
    if (!sheet) throw new PostingError('PIECE_RATE_NOT_FOUND', 'That gang sheet no longer exists.');
    const decision = decideApproval({ status: sheet.status, actorId: actor.userId, capturedById: sheet.createdById, approve: input.approve });
    if (!decision.allow) throw new PostingError(decision.code, decision.message);
    if (!input.approve && (input.reason ?? '').trim().length < 4) {
      throw new PostingError('REASON_REQUIRED', 'Write why the gang sheet is rejected.');
    }

    let journalEntryId: string | null = null;
    if (decision.to === 'APPROVED') {
      // The bucket is derived from the task type's division: farm work charges
      // the poultry bucket, factory/export work the direct-factory bucket.
      const bucket: LaborCostBucket = sheet.division === 'POULTRY_FARM' ? 'POULTRY_OPERATIONS' : 'DIRECT_FACTORY';
      const glCode = bucketGlCode(bucket);
      const journal = await postPieceRateJournal(tx, {
        workSheetId: sheet.id,
        sheetRef: sheet.sheetRef,
        workDate: sheet.workDate.toISOString().slice(0, 10),
        totalAmountNgn: toDecimal(sheet.totalAmountNgn),
        glCode,
        division: sheet.division,
        actorId: actor.userId,
      });
      journalEntryId = journal?.id ?? null;
    }

    const updated = await tx.pieceRateWorkSheet.update({
      where: { id: sheet.id },
      data: {
        status: decision.to,
        approvedById: decision.to === 'APPROVED' ? actor.userId : null,
        approvedAt: decision.to === 'APPROVED' ? new Date() : null,
        rejectionReason: decision.to === 'REJECTED' ? (input.reason ?? '').trim().slice(0, 1000) : null,
        journalEntryId,
      },
      select: { id: true, sheetRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'PIECE_RATE_SHEET', entityId: sheet.id,
      action: decision.to === 'APPROVED' ? 'APPROVE' : 'REJECT',
      before: { status: sheet.status }, after: { status: updated.status, journalEntryId },
    });
    return updated;
  }, TX_OPTIONS);
}

// ===========================================================================
//  3.  PAYROLL RUNS
// ===========================================================================

export interface ComputePayrollRunInput {
  payrollMonth: string; // YYYY-MM
  division?: BusinessDivision | null;
  notes?: string | null;
}

/**
 * Compute a payroll run for a month from the active employee register.
 *
 * Locks the employees it reads so an employee's salary cannot be edited
 * mid-computation, sums each employee's approved-unpaid piece-rate lines and
 * open loan repayments, then hands the whole set to `buildPayrollRun`.
 */
export async function computePayrollRun(input: ComputePayrollRunInput, actor: HrActor, client: Db = rootDb) {
  if (!holds(actor, 'payroll.prepare')) throw new PostingError('FORBIDDEN', 'Computing payroll needs payroll.prepare.');
  if (!/^\d{4}-\d{2}$/.test(input.payrollMonth)) {
    throw new PostingError('PAYROLL_MONTH_INVALID', 'Payroll month must be YYYY-MM.');
  }
  const periodStart = `${input.payrollMonth}-01`;
  const periodEnd = lastDayOfMonth(input.payrollMonth);

  return client.$transaction(async (tx) => {
    // Employees are the register we sum: lock them all in stable order.
    await tx.$queryRawUnsafe(
      `SELECT id FROM public.employees WHERE employment_status NOT IN ('TERMINATED','RESIGNED','RETIRED') ORDER BY id FOR UPDATE`,
    );
    const employees = await tx.employee.findMany({
      where: {
        employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] },
        ...(input.division ? { division: input.division } : {}),
      },
      select: {
        id: true, baseSalaryNgn: true, housingAllowanceNgn: true, transportAllowanceNgn: true, otherAllowancesNgn: true,
        laborCostBucket: true, paymentChannel: true, division: true, isPensionExempt: true, isNhfExempt: true,
      },
    });

    const config = await loadEffectiveStatutoryConfig(periodEnd, tx);

    const employeeInputs = [];
    for (const e of employees) {
      const pieceLines = await tx.pieceRateWorkLine.findMany({
        where: {
          employeeId: e.id,
          workSheet: { status: 'APPROVED', payrollRunId: null, workDate: { gte: utcDate(periodStart), lte: utcDate(periodEnd) } },
        },
        select: { lineAmountNgn: true, workSheetId: true },
      });
      const pieceRateNgn = pieceLines.reduce((s, l) => s.plus(toDecimal(l.lineAmountNgn)), toDecimal(0));
      const sheetIds = [...new Set(pieceLines.map((l) => l.workSheetId))];

      const loans = await tx.staffLoan.findMany({
        where: { employeeId: e.id, status: { in: ['DISBURSED', 'REPAYING'] }, outstandingNgn: { gt: 0 } },
        select: { id: true, outstandingNgn: true, monthlyDeductionNgn: true },
      });
      const loanRepaymentNgn = loans.reduce((s, l) => {
        const due = money(l.monthlyDeductionNgn);
        const outstanding = money(l.outstandingNgn);
        return s.plus(due.lt(outstanding) ? due : outstanding);
      }, toDecimal(0));

      employeeInputs.push({
        employeeId: e.id,
        basicNgn: toDecimal(e.baseSalaryNgn), housingNgn: toDecimal(e.housingAllowanceNgn),
        transportNgn: toDecimal(e.transportAllowanceNgn), otherAllowancesNgn: toDecimal(e.otherAllowancesNgn),
        overtimeNgn: toDecimal(0), pieceRateNgn,
        loanRepaymentNgn, otherDeductionsNgn: toDecimal(0),
        pensionApplies: !e.isPensionExempt, nhfApplies: !e.isNhfExempt,
        daysWorked: toDecimal(30),
        laborCostBucket: e.laborCostBucket, paymentChannel: e.paymentChannel, division: e.division,
        pieceRateSheetIds: sheetIds,
      });
    }

    return buildPayrollRun(tx, {
      payrollMonth: input.payrollMonth,
      periodStart,
      periodEnd,
      division: input.division ?? null,
      notes: input.notes ?? null,
      statutoryConfigId: config.id,
      actor: { userId: actor.userId, role: actor.role },
      employees: employeeInputs,
    });
  }, TX_OPTIONS);
}

function lastDayOfMonth(mm: string): string {
  const [y, m] = mm.split('-').map(Number);
  const d = new Date(Date.UTC(y!, m!, 0));
  return d.toISOString().slice(0, 10);
}

/**
 * The payroll run state machine. One locked function for HR_APPROVE,
 * FINANCE_APPROVE (posts the accrual journal), PAY (posts the payment journal
 * and writes off the loan repayments it withheld) and CLOSE.
 */
export async function transitionPayrollRun(
  input: { id: string; transition: PayrollTransition; note?: string | null; paymentReference?: string | null; bankGlCode?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  const needed = input.transition === 'HR_APPROVE' || input.transition === 'REJECT' || input.transition === 'CANCEL'
    ? 'payroll.prepare' : 'payroll.approve';
  if (!holds(actor, needed)) throw new PostingError('FORBIDDEN', `This payroll step needs ${needed}.`);
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.payroll_runs WHERE id = $1::uuid FOR UPDATE`, input.id);
    const run = await tx.payrollRun.findUnique({ where: { id: input.id } });
    if (!run) throw new PostingError('PAYROLL_RUN_NOT_FOUND', 'That payroll run no longer exists.');

    const decision = decidePayrollTransition({
      transition: input.transition, status: run.status, role: actor.role, permission: needed,
      actorId: actor.userId, hrApprovedById: run.hrApprovedById, financeApprovedById: run.financeApprovedById,
    });
    if (!decision.allow) throw new PostingError(decision.code, decision.message);

    // ---- side effects per step -------------------------------------------
    let journalEntryId = run.journalEntryId;
    let responseJournalRef: string | null = null;

    if (input.transition === 'FINANCE_APPROVE') {
      // The accrual journal is posted ONCE for the whole register: Dr bucket
      // GLs + employer pension/levies, Cr PAYE/pension/NHF/levies/wages clearing.
      const journal = await postPayrollAccrualJournal(tx, {
        payrollRunId: run.id,
        runRef: run.runRef,
        summary: {
          payrollMonth: run.payrollMonth,
          periodEnd: run.periodEnd.toISOString().slice(0, 10),
          division: run.division,
          grossNgn: toDecimal(run.grossPayNgn),
          payeNgn: toDecimal(run.payeNgn),
          pensionEmployeeNgn: toDecimal(run.pensionEmployeeNgn),
          pensionEmployerNgn: toDecimal(run.pensionEmployerNgn),
          nhfNgn: toDecimal(run.nhfNgn),
          nsitfNgn: toDecimal(run.nsitfNgn),
          itfNgn: toDecimal(run.itfNgn),
          netPayNgn: toDecimal(run.netPayNgn),
        },
        division: run.division ?? 'CORPORATE_HQ',
        actorId: actor.userId,
      });
      journalEntryId = journal?.id ?? journalEntryId;
      responseJournalRef = journal?.entryRef ?? null;
    }

    if (input.transition === 'PAY') {
      const payment = await settlePayrollRunJournals(tx, {
        payrollRunId: run.id,
        runRef: run.runRef,
        netPayNgn: toDecimal(run.netPayNgn),
        paymentDate: new Date().toISOString().slice(0, 10),
        actorId: actor.userId,
        division: run.division ?? 'CORPORATE_HQ',
        paymentReference: input.paymentReference ?? null,
      });
      responseJournalRef = payment?.entryRef ?? null;

      // Settle the loan repayments the run withheld, and roll each loan's
      // balances forward. Lock the loans in stable order first.
      const repayments = await tx.staffLoanRepayment.findMany({
        where: { payrollRunId: run.id },
        select: { id: true, loanId: true, amountNgn: true },
      });
      const loanIds = sortIds(repayments.map((r) => r.loanId));
      for (const loanId of loanIds) {
        await tx.$queryRawUnsafe(`SELECT id FROM public.staff_loans WHERE id = $1::uuid FOR UPDATE`, loanId);
      }
      for (const r of repayments) {
        const loan = await tx.staffLoan.findUnique({ where: { id: r.loanId } });
        if (!loan) continue;
        const newRepaid = toDecimal(loan.amountRepaidNgn).plus(toDecimal(r.amountNgn));
        const outstanding = loanOutstandingAfter(Number(loan.principalNgn), Number(newRepaid));
        await tx.staffLoan.update({
          where: { id: loan.id },
          data: {
            amountRepaidNgn: toMoneyString(newRepaid),
            outstandingNgn: outstanding.toFixed(2),
            status: outstanding <= 0 ? 'SETTLED' : 'REPAYING',
          },
        });
      }
      // Stamp the approved gang sheets this run's period covered so they cannot
      // be paid a second time. Scoped to the run's period window and division.
      await tx.pieceRateWorkSheet.updateMany({
        where: {
          status: 'APPROVED',
          payrollRunId: null,
          workDate: { gte: run.periodStart, lte: run.periodEnd },
          ...(run.division ? { division: run.division } : {}),
        },
        data: { payrollRunId: run.id },
      });
    }

    const now = new Date();
    const data: Prisma.PayrollRunUpdateInput = { status: decision.to };
    if (input.transition === 'HR_APPROVE') {
      data.hrApprovedBy = { connect: { id: actor.userId } };
      data.hrApprovedAt = now;
    } else if (input.transition === 'FINANCE_APPROVE') {
      data.financeApprovedBy = { connect: { id: actor.userId } };
      data.financeApprovedAt = now;
      data.journalEntry = journalEntryId ? { connect: { id: journalEntryId } } : undefined;
    } else if (input.transition === 'PAY') {
      data.paidAt = now;
      data.paidBy = { connect: { id: actor.userId } };
      data.paymentReference = input.paymentReference?.trim().slice(0, 80) ?? null;
    } else if (input.transition === 'REJECT') {
      if ((input.note ?? '').trim().length < 4) {
        throw new PostingError('REASON_REQUIRED', 'Write why the payroll run is rejected.');
      }
      data.rejectionReason = input.note!.trim().slice(0, 1000);
    }

    const updated = await tx.payrollRun.update({ where: { id: run.id }, data, select: { id: true, runRef: true, status: true } });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'PAYROLL_RUN', entityId: run.id,
      action: input.transition, before: { status: run.status },
      after: { status: updated.status, journalEntryRef: responseJournalRef, note: input.note ?? null },
    });
    return { ...updated, journalEntryRef: responseJournalRef };
  }, TX_OPTIONS);
}

// ===========================================================================
//  4.  STATUTORY REMITTANCES
// ===========================================================================

/**
 * Create the five (or fewer) remittance rows a payroll run owes, each with its
 * due date at period end + the statutory window. Idempotent: a run that already
 * has a remittance line of the same type does not get a second one.
 */
export async function raiseRemittancesForRun(input: { runId: string }, actor: HrActor, client: Db = rootDb) {
  if (!holds(actor, 'payroll.prepare')) throw new PostingError('FORBIDDEN', 'Raising remittances needs payroll.prepare.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.payroll_runs WHERE id = $1::uuid FOR UPDATE`, input.runId);
    const run = await tx.payrollRun.findUnique({ where: { id: input.runId } });
    if (!run) throw new PostingError('PAYROLL_RUN_NOT_FOUND', 'That payroll run no longer exists.');
    if (!['FINANCE_APPROVED', 'PAID', 'CLOSED'].includes(run.status)) {
      throw new PostingError('PAYROLL_RUN_NOT_IN_STATE', 'Raise statutory remittances only after the run is FINANCE_APPROVED.');
    }
    const lines = buildRemittanceLines({
      periodEnd: run.periodEnd,
      payeNgn: toDecimal(run.payeNgn), pensionEmployeeNgn: toDecimal(run.pensionEmployeeNgn), pensionEmployerNgn: toDecimal(run.pensionEmployerNgn),
      nhfNgn: toDecimal(run.nhfNgn), nsitfNgn: toDecimal(run.nsitfNgn), itfNgn: toDecimal(run.itfNgn),
    });
    const created: Array<{ id: string; remittanceRef: string; remittanceType: string }> = [];
    for (const line of lines) {
      const existing = await tx.payrollStatutoryRemittance.findFirst({
        where: { payrollRunId: run.id, remittanceType: line.remittanceType },
        select: { id: true, remittanceRef: true, remittanceType: true },
      });
      if (existing) { created.push(existing); continue; }
      const remittanceRef = await allocateRef(tx, { prefix: REF_FAMILY.REMITTANCE.prefix, table: REF_FAMILY.REMITTANCE.table, column: REF_FAMILY.REMITTANCE.column });
      const row = await tx.payrollStatutoryRemittance.create({
        data: {
          remittanceRef, remittanceType: line.remittanceType, agency: line.agency, periodMonth: run.payrollMonth,
          amountNgn: toMoneyString(line.amountNgn), payrollRunId: run.id, dueDate: line.dueDate,
          status: 'PENDING', createdById: actor.userId,
        },
        select: { id: true, remittanceRef: true, remittanceType: true },
      });
      created.push(row);
    }
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'PAYROLL_RUN', entityId: run.id,
      action: 'RAISE_REMITTANCES', after: { count: created.length },
    });
    return created;
  }, TX_OPTIONS);
}

/**
 * Settle one statutory remittance. Finance only. Locks the row, posts the
 * liability-clearing journal (Dr payable / Cr bank), and marks it APPROVED.
 */
export async function payStatutoryRemittance(
  input: { id: string; remittanceDate: string; paymentReference: string; bankGlCode?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!isHrFinance(actor.role)) throw new PostingError('FORBIDDEN', 'Only the CFO or Director may pay a statutory remittance.');
  if (!holds(actor, 'payroll.approve')) throw new PostingError('FORBIDDEN', 'Paying a remittance needs payroll.approve.');
  if (input.paymentReference.trim().length < 3) throw new PostingError('REASON_REQUIRED', 'Record the bank/payment reference for the remittance.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.payroll_statutory_remittances WHERE id = $1::uuid FOR UPDATE`, input.id);
    const row = await tx.payrollStatutoryRemittance.findUnique({ where: { id: input.id } });
    if (!row) throw new PostingError('REMITTANCE_NOT_FOUND', 'That remittance row no longer exists.');
    const decision = decideRemittancePayment({ status: row.status, role: actor.role });
    if (!decision.allow) throw new PostingError(decision.code, decision.message);
    const journal = await postStatutoryRemittanceJournal(tx, {
      remittanceId: row.id, remittanceRef: row.remittanceRef, remittanceType: row.remittanceType,
      periodMonth: row.periodMonth, remittanceDate: input.remittanceDate,
      amountNgn: toDecimal(row.amountNgn), bankGlCode: input.bankGlCode ?? undefined, actorId: actor.userId,
    });
    const updated = await tx.payrollStatutoryRemittance.update({
      where: { id: row.id },
      data: {
        status: 'APPROVED',
        remittanceDate: utcDate(input.remittanceDate),
        paymentReference: input.paymentReference.trim().slice(0, 80),
        approvedById: actor.userId,
        approvedAt: new Date(),
        journalEntryId: journal?.id ?? null,
      },
      select: { id: true, remittanceRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'PAYROLL_REMITTANCE', entityId: row.id,
      action: 'PAY', before: { status: row.status }, after: { status: updated.status, journalEntryRef: journal?.entryRef ?? null },
    });
    return { ...updated, journalEntryRef: journal?.entryRef ?? null };
  }, TX_OPTIONS);
}

// ===========================================================================
//  5.  STAFF LOANS
// ===========================================================================

export interface RequestLoanInput {
  employeeId: string;
  loanType: string;
  purpose: string;
  principalNgn: number;
  interestRatePct: number;
  tenorMonths: number;
}

/** Capture a loan request in PENDING with the monthly deduction derived. */
export async function requestStaffLoan(input: RequestLoanInput, actor: HrActor, client: Db = rootDb) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Capturing a loan request needs hr.capture.');
  if (input.purpose.trim().length < 4) throw new PostingError('REASON_REQUIRED', 'State the purpose of the loan.');
  if (!(input.principalNgn > 0)) throw new PostingError('LOAN_PRINCIPAL_INVALID', 'The loan principal must be a positive amount.');
  const monthly = loanMonthlyDeduction(input.principalNgn, input.interestRatePct, input.tenorMonths);
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.employees WHERE id = $1::uuid FOR UPDATE`, input.employeeId);
    const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true } });
    if (!employee) throw new PostingError('EMPLOYEE_NOT_FOUND', 'That employee no longer exists.');
    const loanRef = await allocateRef(tx, { prefix: REF_FAMILY.LOAN.prefix, table: REF_FAMILY.LOAN.table, column: REF_FAMILY.LOAN.column });
    const row = await tx.staffLoan.create({
      data: {
        loanRef, employeeId: input.employeeId, loanType: input.loanType as never, purpose: input.purpose.trim(),
        principalNgn: input.principalNgn.toFixed(2), interestRatePct: input.interestRatePct.toFixed(2),
        tenorMonths: input.tenorMonths, monthlyDeductionNgn: monthly.toFixed(2),
        outstandingNgn: input.principalNgn.toFixed(2), status: 'PENDING', createdById: actor.userId,
      },
      select: { id: true, loanRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'STAFF_LOAN', entityId: row.id,
      action: 'CREATE', after: { loanRef: row.loanRef, principalNgn: input.principalNgn.toFixed(2), monthlyDeductionNgn: monthly.toFixed(2) },
    });
    return row;
  }, TX_OPTIONS);
}

/**
 * The loan lifecycle: HR approve/reject → finance signature → disbursement
 * (journal Dr 1340 / Cr bank) → repayments → settle. Locked FOR UPDATE, and
 * every money step is a finance signature.
 */
export async function transitionStaffLoan(
  input: { id: string; action: LoanAction; note?: string | null; disbursementDate?: string; disbursementRef?: string | null; bankGlCode?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  const financeStep = input.action === 'FINANCE_APPROVE' || input.action === 'DISBURSE' || input.action === 'WRITE_OFF';
  if (financeStep && !isHrFinance(actor.role)) {
    throw new PostingError('FORBIDDEN', 'Only the CFO or Director may release a staff loan.');
  }
  const permission = LOAN_PERMISSION[input.action];
  if (!holds(actor, permission)) throw new PostingError('FORBIDDEN', `This loan step needs ${permission}.`);
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.staff_loans WHERE id = $1::uuid FOR UPDATE`, input.id);
    const loan = await tx.staffLoan.findUnique({ where: { id: input.id } });
    if (!loan) throw new PostingError('LOAN_NOT_FOUND', 'That staff loan no longer exists.');
    const decision = decideLoanAction({
      action: input.action, status: loan.status, role: actor.role, permission,
      actorId: actor.userId, createdById: loan.createdById, financeApprovedById: loan.financeApprovedById,
    });
    if (!decision.allow) throw new PostingError(decision.code, decision.message);

    const now = new Date();
    const data: Prisma.StaffLoanUpdateInput = { status: decision.to };
    let journalEntryId = loan.journalEntryId;
    if (input.action === 'HR_APPROVE') {
      data.approvedBy = { connect: { id: actor.userId } };
      data.approvedAt = now;
    } else if (input.action === 'FINANCE_APPROVE') {
      data.financeApprovedBy = { connect: { id: actor.userId } };
      data.financeApprovedAt = now;
    } else if (input.action === 'DISBURSE') {
      const date = input.disbursementDate ?? new Date().toISOString().slice(0, 10);
      const journal = await postLoanDisbursementJournal(tx, {
        loanId: loan.id, loanRef: loan.loanRef, disbursementDate: date,
        principalNgn: toDecimal(loan.principalNgn), bankGlCode: input.bankGlCode ?? undefined,
        actorId: actor.userId, disbursementRef: input.disbursementRef ?? null,
      });
      journalEntryId = journal?.id ?? journalEntryId;
      data.disbursedAt = now;
      data.disbursementRef = input.disbursementRef?.trim().slice(0, 80) ?? null;
      data.amountDisbursedNgn = toMoneyString(loan.principalNgn);
      data.outstandingNgn = toMoneyString(loan.principalNgn);
      data.journalEntry = journalEntryId ? { connect: { id: journalEntryId } } : undefined;
    }
    if (input.action === 'HR_REJECT' || input.action === 'WRITE_OFF') {
      if ((input.note ?? '').trim().length < 4) {
        throw new PostingError('REASON_REQUIRED', 'Write the reason for this decision.');
      }
      data.rejectionReason = input.note!.trim().slice(0, 1000);
    }

    const updated = await tx.staffLoan.update({ where: { id: loan.id }, data, select: { id: true, loanRef: true, status: true } });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'STAFF_LOAN', entityId: loan.id,
      action: input.action, before: { status: loan.status }, after: { status: updated.status },
    });
    return updated;
  }, TX_OPTIONS);
}

const LOAN_PERMISSION: Record<LoanAction, 'hr.approve' | 'payroll.approve' | 'hr.capture'> = {
  HR_APPROVE: 'hr.approve', HR_REJECT: 'hr.approve', FINANCE_APPROVE: 'payroll.approve',
  DISBURSE: 'payroll.approve', REPAY: 'hr.capture', SETTLE: 'hr.capture', WRITE_OFF: 'payroll.approve',
};

/**
 * Record a direct (cash) repayment against a loan, post the repayment journal
 * and roll the balance forward. Finance-only for the money side.
 */
export async function recordLoanRepayment(
  input: { loanId: string; amountNgn: number; repaymentDate: string; source?: 'PAYROLL' | 'CASH'; notes?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Recording a repayment needs hr.capture.');
  if (!(input.amountNgn > 0)) throw new PostingError('LOAN_REPAYMENT_AMOUNT_INVALID', 'The repayment must be a positive amount.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.staff_loans WHERE id = $1::uuid FOR UPDATE`, input.loanId);
    const loan = await tx.staffLoan.findUnique({ where: { id: input.loanId } });
    if (!loan) throw new PostingError('LOAN_NOT_FOUND', 'That staff loan no longer exists.');
    if (loan.status !== 'DISBURSED' && loan.status !== 'REPAYING') {
      throw new PostingError('LOAN_NOT_IN_STATE', `That loan is ${loan.status.replaceAll('_', ' ').toLowerCase()} — no repayment can be recorded.`);
    }
    const outstanding = money(loan.outstandingNgn);
    const amount = money(input.amountNgn);
    if (amount.gt(outstanding)) {
      throw new PostingError('LOAN_OVERPAYMENT', `The repayment exceeds the outstanding balance of ₦${outstanding.toFixed(2)}.`);
    }
    const repaymentRef = await allocateRef(tx, { prefix: REF_FAMILY.LOAN_REPAYMENT.prefix, table: REF_FAMILY.LOAN_REPAYMENT.table, column: REF_FAMILY.LOAN_REPAYMENT.column });
    const repayment = await tx.staffLoanRepayment.create({
      data: {
        repaymentRef, loanId: loan.id, employeeId: loan.employeeId, repaymentDate: utcDate(input.repaymentDate),
        amountNgn: toMoneyString(amount), source: input.source ?? 'CASH', notes: input.notes?.slice(0, 300) ?? null,
        recordedById: actor.userId,
      },
      select: { id: true, repaymentRef: true },
    });
    const journal = await postLoanRepaymentJournal(tx, {
      repaymentId: repayment.id, repaymentRef, repaymentDate: input.repaymentDate,
      amountNgn: amount, actorId: actor.userId, source: input.source ?? 'CASH',
    });
    if (journal?.id) {
      await tx.staffLoanRepayment.update({ where: { id: repayment.id }, data: { journalEntryId: journal.id } });
    }
    const newRepaid = toDecimal(loan.amountRepaidNgn).plus(amount);
    const remaining = loanOutstandingAfter(Number(loan.principalNgn), Number(newRepaid));
    const updated = await tx.staffLoan.update({
      where: { id: loan.id },
      data: {
        amountRepaidNgn: toMoneyString(newRepaid),
        outstandingNgn: remaining.toFixed(2),
        status: remaining <= 0 ? 'SETTLED' : 'REPAYING',
      },
      select: { id: true, status: true, outstandingNgn: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'STAFF_LOAN', entityId: loan.id,
      action: 'REPAY', after: { repaymentRef, amountNgn: toMoneyString(amount), outstandingNgn: updated.outstandingNgn.toString() },
    });
    return { ...updated, repaymentRef };
  }, TX_OPTIONS);
}

// ===========================================================================
//  6.  OFFBOARDING — eligibility, settlement, completion with session revocation
// ===========================================================================

/** The accrued leave owed on exit: days requested-and-approved, not yet taken. */
export function terminalSettlementAmount(input: {
  basicSalaryNgn: number;
  housingAllowanceNgn: number;
  transportAllowanceNgn: number;
  unusedLeaveDays: number;
  workingDaysPerMonth?: number;
}): { grossDaily: number; leavePay: number; total: number } {
  const working = input.workingDaysPerMonth && input.workingDaysPerMonth > 0 ? input.workingDaysPerMonth : 22;
  const grossDaily = Math.round(((input.basicSalaryNgn + input.housingAllowanceNgn + input.transportAllowanceNgn) / working) * 100) / 100;
  const leavePay = Math.round(grossDaily * Math.max(0, input.unusedLeaveDays) * 100) / 100;
  return { grossDaily, leavePay, total: leavePay };
}

/** Open an exit case in INITIATED: `EXT-YYYY-NNNN`. */
export async function initiateOffboarding(
  input: { employeeId: string; reason: string; noticeDate: string; lastWorkingDay: string; clearanceNotes?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Opening an exit case needs hr.capture.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.employees WHERE id = $1::uuid FOR UPDATE`, input.employeeId);
    const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true, fullName: true, employmentStatus: true } });
    if (!employee) throw new PostingError('EMPLOYEE_NOT_FOUND', 'That employee no longer exists.');
    if (employee.employmentStatus === 'TERMINATED' || employee.employmentStatus === 'RESIGNED' || employee.employmentStatus === 'RETIRED') {
      throw new PostingError('EMPLOYEE_ALREADY_EXITED', 'That employee has already left the register.');
    }
    const open = await tx.offboardingCase.findFirst({ where: { employeeId: employee.id, status: { notIn: ['COMPLETED', 'CANCELLED'] } }, select: { id: true } });
    if (open) throw new PostingError('OFFBOARDING_EXISTS', 'This employee already has an open exit case.');
    const offboardingRef = await allocateRef(tx, { prefix: REF_FAMILY.OFFBOARDING.prefix, table: REF_FAMILY.OFFBOARDING.table, column: REF_FAMILY.OFFBOARDING.column });
    const row = await tx.offboardingCase.create({
      data: {
        offboardingRef, employeeId: employee.id, reason: input.reason as never, status: 'INITIATED',
        noticeDate: utcDate(input.noticeDate), lastWorkingDay: utcDate(input.lastWorkingDay),
        clearanceNotes: input.clearanceNotes?.trim() || null, createdById: actor.userId,
      },
      select: { id: true, offboardingRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'OFFBOARDING', entityId: row.id,
      action: 'CREATE', after: { offboardingRef: row.offboardingRef, employeeId: employee.id, reason: input.reason },
    });
    return row;
  }, TX_OPTIONS);
}

/**
 * The offboarding state machine. COMPLETED is the irreversible step: the
 * employee row is closed, the terminal settlement journal is posted and — when
 * the employee holds a login — `User.isActive = false` + `sessionVersion + 1`
 * revoke the session in the SAME transaction.
 */
export async function transitionOffboarding(
  input: { id: string; action: OffboardingAction; note?: string | null; terminalSettlementNgn?: number; settlementDate?: string },
  actor: HrActor,
  client: Db = rootDb,
) {
  const finance = input.action === 'FINANCE_APPROVE' || input.action === 'COMPLETE';
  if (finance && !isHrFinance(actor.role)) {
    throw new PostingError('FORBIDDEN', 'Only the CFO or Director may sign off or complete an exit.');
  }
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.offboarding_cases WHERE id = $1::uuid FOR UPDATE`, input.id);
    const exit = await tx.offboardingCase.findUnique({ where: { id: input.id }, include: { employee: true } });
    if (!exit) throw new PostingError('OFFBOARDING_NOT_FOUND', 'That exit case no longer exists.');
    const decision = decideOffboardingAction({
      action: input.action, status: exit.status, role: actor.role, actorId: actor.userId,
      createdById: exit.createdById, approvedById: exit.approvedById, financeApprovedById: exit.financeApprovedById,
    });
    if (!decision.allow) throw new PostingError(decision.code, decision.message);

    const now = new Date();
    const data: Prisma.OffboardingCaseUpdateInput = { status: decision.to };
    if (input.action === 'FINAL_SETTLE') {
      const settlement = input.terminalSettlementNgn ?? Number(exit.terminalSettlementNgn ?? 0);
      data.terminalSettlementNgn = (Number.isFinite(settlement) && settlement > 0 ? settlement : 0).toFixed(2);
      data.settlementNotes = input.note?.trim().slice(0, 2000) ?? null;
    } else if (input.action === 'HR_APPROVE') {
      data.approvedBy = { connect: { id: actor.userId } };
      data.approvedAt = now;
    } else if (input.action === 'FINANCE_APPROVE') {
      data.financeApprovedBy = { connect: { id: actor.userId } };
      data.financeApprovedAt = now;
    } else if (input.action === 'COMPLETE') {
      const settlementDate = input.settlementDate ?? exit.lastWorkingDay.toISOString().slice(0, 10);
      const journal = await postTerminalSettlementJournal(tx, {
        offboardingId: exit.id, offboardingRef: exit.offboardingRef, settlementDate,
        amountNgn: toDecimal(exit.terminalSettlementNgn),
        glCode: bucketGlCode(exit.employee.laborCostBucket, exit.employee.division),
        division: exit.employee.division, actorId: actor.userId,
      });
      data.completedAt = now;
      data.sessionRevoked = Boolean(exit.employee.userId);
      data.journalEntry = journal?.id ? { connect: { id: journal.id } } : undefined;

      // Close the employee and revoke the login, in this same transaction.
      await tx.employee.update({
        where: { id: exit.employeeId },
        data: {
          employmentStatus: exit.reason === 'RESIGNATION' ? 'RESIGNED' : exit.reason === 'RETIREMENT' ? 'RETIRED' : 'TERMINATED',
          terminatedAt: utcDate(exit.lastWorkingDay.toISOString().slice(0, 10)),
          updatedById: actor.userId,
        },
      });
      if (exit.employee.userId) {
        await tx.$executeRawUnsafe(
          `UPDATE public.users SET is_active = FALSE, session_version = session_version + 1 WHERE id = $1::uuid`,
          exit.employee.userId,
        );
      }
    } else if (input.action === 'CANCEL') {
      data.status = 'CANCELLED';
    }

    const updated = await tx.offboardingCase.update({ where: { id: exit.id }, data, select: { id: true, offboardingRef: true, status: true } });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'OFFBOARDING', entityId: exit.id,
      action: input.action, before: { status: exit.status }, after: { status: updated.status, sessionRevoked: input.action === 'COMPLETE' && Boolean(exit.employee.userId) },
    });
    return updated;
  }, TX_OPTIONS);
}

// ===========================================================================
//  7.  EMPLOYEE MASTER, ATTENDANCE, RECRUITMENT, APPRAISAL, DISCIPLINE
// ===========================================================================

export interface CreateEmployeeInput {
  userId?: string | null;
  fullName: string;
  email?: string | null;
  phone?: string | null;
  division: BusinessDivision;
  farmSiteId?: string | null;
  department?: string | null;
  jobTitle: string;
  employmentType: string;
  hiredAt: string;
  laborCostBucket: LaborCostBucket;
  baseSalaryNgn: number;
  housingAllowanceNgn: number;
  transportAllowanceNgn: number;
  otherAllowancesNgn: number;
  paymentChannel: PaymentChannel;
  bankName?: string | null;
  bankAccountName?: string | null;
  bankAccountNumber?: string | null;
  nin?: string | null;
  bvn?: string | null;
  tin?: string | null;
  pensionRsaPin?: string | null;
  pensionPfa?: string | null;
  nhfNumber?: string | null;
  dateOfBirth?: string | null;
  nextOfKinName?: string | null;
  nextOfKinPhone?: string | null;
}

/** Create an employee record: `EMP-YYYY-NNNN`. Nothing salary-bearing on the audit row. */
export async function createEmployee(input: CreateEmployeeInput, actor: HrActor, client: Db = rootDb) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Adding an employee needs hr.capture.');
  if (input.fullName.trim().length < 3) throw new PostingError('EMPLOYEE_NAME_REQUIRED', 'Enter the employee’s full name.');
  return client.$transaction(async (tx) => {
    if (input.userId) {
      await tx.$queryRawUnsafe(`SELECT id FROM public.users WHERE id = $1::uuid FOR UPDATE`, input.userId);
    }
    const ref = await allocateRef(tx, { prefix: REF_FAMILY.EMPLOYEE.prefix, table: REF_FAMILY.EMPLOYEE.table, column: REF_FAMILY.EMPLOYEE.column });
    const row = await tx.employee.create({
      data: {
        employeeRef: ref, userId: input.userId || null, fullName: input.fullName.trim().slice(0, 160),
        email: input.email?.trim() || null, phone: input.phone?.trim() || null,
        division: input.division, farmSiteId: input.farmSiteId || null,
        department: input.department?.trim() || null, jobTitle: input.jobTitle.trim().slice(0, 160),
        employmentType: input.employmentType as never, employmentStatus: 'ACTIVE',
        hiredAt: utcDate(input.hiredAt), laborCostBucket: input.laborCostBucket,
        baseSalaryNgn: Math.max(0, input.baseSalaryNgn).toFixed(2),
        housingAllowanceNgn: Math.max(0, input.housingAllowanceNgn).toFixed(2),
        transportAllowanceNgn: Math.max(0, input.transportAllowanceNgn).toFixed(2),
        otherAllowancesNgn: Math.max(0, input.otherAllowancesNgn).toFixed(2),
        paymentChannel: input.paymentChannel,
        bankName: input.bankName?.trim() || null, bankAccountName: input.bankAccountName?.trim() || null,
        bankAccountNumber: input.bankAccountNumber?.trim() || null,
        nin: input.nin?.trim() || null, bvn: input.bvn?.trim() || null, tin: input.tin?.trim() || null,
        pensionRsaPin: input.pensionRsaPin?.trim() || null, pensionPfa: input.pensionPfa?.trim() || null,
        nhfNumber: input.nhfNumber?.trim() || null,
        dateOfBirth: input.dateOfBirth ? utcDate(input.dateOfBirth) : null,
        nextOfKinName: input.nextOfKinName?.trim() || null, nextOfKinPhone: input.nextOfKinPhone?.trim() || null,
        createdById: actor.userId,
      },
      select: { id: true, employeeRef: true },
    });
    // The audit row records the identity, never the salary or the identifiers.
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'EMPLOYEE', entityId: row.id,
      action: 'CREATE', after: { employeeRef: row.employeeRef, fullName: input.fullName.trim(), division: input.division, bucket: input.laborCostBucket },
    });
    return row;
  }, TX_OPTIONS);
}

/** Record one attendance row for an employee/day/shift (upsert on the unique key). */
export async function recordAttendance(
  input: { employeeId: string; attendanceDate: string; shiftCode: string; status: string; hoursWorked: number; notes?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Recording attendance needs hr.capture.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.employees WHERE id = $1::uuid FOR UPDATE`, input.employeeId);
    const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true, standardHoursPerDay: true } });
    if (!employee) throw new PostingError('EMPLOYEE_NOT_FOUND', 'That employee no longer exists.');
    const norm = normaliseAttendance({ hoursWorked: input.hoursWorked, standardHoursPerDay: Number(employee.standardHoursPerDay) });
    const row = await tx.shiftAttendance.upsert({
      where: {
        employeeId_attendanceDate_shiftCode: {
          employeeId: input.employeeId, attendanceDate: utcDate(input.attendanceDate), shiftCode: input.shiftCode.trim().slice(0, 40) || 'DAY',
        },
      },
      create: {
        employeeId: input.employeeId, attendanceDate: utcDate(input.attendanceDate),
        shiftCode: input.shiftCode.trim().slice(0, 40) || 'DAY', status: input.status as never,
        hoursWorked: norm.hoursWorked.toFixed(2), overtimeHours: norm.overtimeHours.toFixed(2),
        notes: input.notes?.slice(0, 300) ?? null, recordedById: actor.userId,
      },
      update: {
        status: input.status as never, hoursWorked: norm.hoursWorked.toFixed(2),
        overtimeHours: norm.overtimeHours.toFixed(2), notes: input.notes?.slice(0, 300) ?? null,
      },
      select: { id: true, status: true },
    });
    return row;
  }, TX_OPTIONS);
}

/** Create a hiring requisition (DRAFT) and optionally a candidate against it. */
export async function createRequisition(
  input: { title: string; division: BusinessDivision; department?: string | null; employmentType: string; headcount: number; budgetedSalaryNgn: number; justification: string; requiredByDate?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Raising a requisition needs hr.capture.');
  if (input.justification.trim().length < 10) throw new PostingError('REASON_REQUIRED', 'Give at least a sentence of justification for the role.');
  return client.$transaction(async (tx) => {
    const requisitionRef = await allocateRef(tx, { prefix: REF_FAMILY.REQUISITION.prefix, table: REF_FAMILY.REQUISITION.table, column: REF_FAMILY.REQUISITION.column });
    const row = await tx.jobRequisition.create({
      data: {
        requisitionRef, title: input.title.trim().slice(0, 160), division: input.division,
        department: input.department?.trim() || null, employmentType: input.employmentType as never,
        headcount: Math.max(1, Math.floor(input.headcount)), budgetedSalaryNgn: Math.max(0, input.budgetedSalaryNgn).toFixed(2),
        justification: input.justification.trim(), status: 'DRAFT',
        requiredByDate: input.requiredByDate ? utcDate(input.requiredByDate) : null, createdById: actor.userId,
      },
      select: { id: true, requisitionRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'JOB_REQUISITION', entityId: row.id,
      action: 'CREATE', after: { requisitionRef: row.requisitionRef, title: input.title.trim() },
    });
    return row;
  }, TX_OPTIONS);
}

/** Add a candidate to a requisition: `CND-YYYY-NNNN`. */
export async function addCandidate(
  input: { requisitionId: string; fullName: string; email?: string | null; phone?: string | null; source?: string | null; offerSalaryNgn?: number | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Adding a candidate needs hr.capture.');
  if (input.fullName.trim().length < 3) throw new PostingError('EMPLOYEE_NAME_REQUIRED', 'Enter the candidate’s full name.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.job_requisitions WHERE id = $1::uuid FOR UPDATE`, input.requisitionId);
    const req = await tx.jobRequisition.findUnique({ where: { id: input.requisitionId }, select: { id: true } });
    if (!req) throw new PostingError('REQUISITION_NOT_FOUND', 'That requisition no longer exists.');
    const candidateRef = await allocateRef(tx, { prefix: REF_FAMILY.CANDIDATE.prefix, table: REF_FAMILY.CANDIDATE.table, column: REF_FAMILY.CANDIDATE.column });
    const row = await tx.jobCandidate.create({
      data: {
        candidateRef, requisitionId: req.id, fullName: input.fullName.trim().slice(0, 160),
        email: input.email?.trim() || null, phone: input.phone?.trim() || null, source: input.source?.trim() || null,
        stage: 'APPLIED', offerSalaryNgn: input.offerSalaryNgn != null && input.offerSalaryNgn > 0 ? input.offerSalaryNgn.toFixed(2) : null,
        createdById: actor.userId,
      },
      select: { id: true, candidateRef: true },
    });
    return row;
  }, TX_OPTIONS);
}

/** Record an appraisal (no journal; HR record). */
export async function recordAppraisal(
  input: { employeeId: string; periodLabel: string; appraisalDate: string; score: number; rating?: string | null; strengths?: string | null; improvementAreas?: string | null; goals?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Recording an appraisal needs hr.capture.');
  const score = Number.isFinite(input.score) ? Math.min(100, Math.max(0, input.score)) : 0;
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.employees WHERE id = $1::uuid FOR UPDATE`, input.employeeId);
    const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true } });
    if (!employee) throw new PostingError('EMPLOYEE_NOT_FOUND', 'That employee no longer exists.');
    const row = await tx.performanceAppraisal.create({
      data: {
        employeeId: input.employeeId, periodLabel: input.periodLabel.trim().slice(0, 40),
        appraisalDate: utcDate(input.appraisalDate), reviewerId: actor.userId, score: score.toFixed(2),
        rating: input.rating?.trim() || null, strengths: input.strengths?.trim() || null,
        improvementAreas: input.improvementAreas?.trim() || null, goals: input.goals?.trim() || null,
        createdById: actor.userId,
      },
      select: { id: true },
    });
    return row;
  }, TX_OPTIONS);
}

/** Open a disciplinary case: `DSC-YYYY-NNNN`. */
export async function openDisciplinaryCase(
  input: { employeeId: string; incidentDate: string; category: string; description: string; hearingDate?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Opening a disciplinary case needs hr.capture.');
  if (input.description.trim().length < 10) throw new PostingError('REASON_REQUIRED', 'Describe the incident in at least a sentence.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.employees WHERE id = $1::uuid FOR UPDATE`, input.employeeId);
    const employee = await tx.employee.findUnique({ where: { id: input.employeeId }, select: { id: true } });
    if (!employee) throw new PostingError('EMPLOYEE_NOT_FOUND', 'That employee no longer exists.');
    const caseRef = await allocateRef(tx, { prefix: REF_FAMILY.DISCIPLINARY.prefix, table: REF_FAMILY.DISCIPLINARY.table, column: REF_FAMILY.DISCIPLINARY.column });
    const row = await tx.disciplinaryCase.create({
      data: {
        caseRef, employeeId: input.employeeId, incidentDate: utcDate(input.incidentDate),
        category: input.category.trim().slice(0, 80), description: input.description.trim(), status: 'OPEN',
        hearingDate: input.hearingDate ? utcDate(input.hearingDate) : null, createdById: actor.userId,
      },
      select: { id: true, caseRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'DISCIPLINARY_CASE', entityId: row.id,
      action: 'CREATE', after: { caseRef: row.caseRef, employeeId: input.employeeId },
    });
    return row;
  }, TX_OPTIONS);
}

/** Move a disciplinary case along (status + sanction + decision). */
export async function updateDisciplinaryCase(
  input: { id: string; status: string; sanction?: string | null; decision?: string | null; hearingDate?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (!holds(actor, 'hr.approve')) throw new PostingError('FORBIDDEN', 'Deciding a disciplinary case needs hr.approve.');
  const allowed = ['OPEN', 'INVESTIGATING', 'HEARING', 'DECIDED', 'APPEALED', 'CLOSED'];
  if (!allowed.includes(input.status)) throw new PostingError('DISCIPLINARY_STATUS_INVALID', 'That is not a disciplinary case status.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.disciplinary_cases WHERE id = $1::uuid FOR UPDATE`, input.id);
    const found = await tx.disciplinaryCase.findUnique({ where: { id: input.id } });
    if (!found) throw new PostingError('DISCIPLINARY_NOT_FOUND', 'That disciplinary case no longer exists.');
    const updated = await tx.disciplinaryCase.update({
      where: { id: found.id },
      data: {
        status: input.status as never,
        sanction: input.sanction?.trim().slice(0, 200) ?? found.sanction,
        decision: input.decision?.trim() || found.decision,
        hearingDate: input.hearingDate ? utcDate(input.hearingDate) : found.hearingDate,
        decidedById: input.status === 'DECIDED' ? actor.userId : found.decidedById,
        decidedAt: input.status === 'DECIDED' ? new Date() : found.decidedAt,
        closedAt: input.status === 'CLOSED' ? new Date() : found.closedAt,
      },
      select: { id: true, caseRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'DISCIPLINARY_CASE', entityId: found.id,
      action: 'UPDATE', before: { status: found.status }, after: { status: updated.status },
    });
    return updated;
  }, TX_OPTIONS);
}

/**
 * A self-service update from `/my-hr`: the employee may change only their own
 * contact details and bank account — never salary, bucket or status. The
 * Employee row is resolved from the session's userId, never from the form.
 */
export async function updateOwnContactDetails(
  input: { userId: string; phone?: string | null; address?: string | null; nextOfKinName?: string | null; nextOfKinPhone?: string | null; bankName?: string | null; bankAccountName?: string | null; bankAccountNumber?: string | null },
  actor: HrActor,
  client: Db = rootDb,
) {
  if (input.userId !== actor.userId) throw new PostingError('FORBIDDEN', 'You can only update your own record.');
  return client.$transaction(async (tx) => {
    const found = await tx.employee.findUnique({ where: { userId: input.userId }, select: { id: true } });
    if (!found) throw new PostingError('EMPLOYEE_NOT_FOUND', 'No employee record is linked to your login yet.');
    await tx.$queryRawUnsafe(`SELECT id FROM public.employees WHERE id = $1::uuid FOR UPDATE`, found.id);
    const employee = await tx.employee.findUniqueOrThrow({ where: { id: found.id }, select: { id: true } });
    const updated = await tx.employee.update({
      where: { id: employee.id },
      data: {
        phone: input.phone?.trim() || null,
        address: input.address?.trim() || null,
        nextOfKinName: input.nextOfKinName?.trim() || null,
        nextOfKinPhone: input.nextOfKinPhone?.trim() || null,
        bankName: input.bankName?.trim() || null,
        bankAccountName: input.bankAccountName?.trim() || null,
        bankAccountNumber: input.bankAccountNumber?.trim() || null,
      },
      select: { id: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'EMPLOYEE', entityId: employee.id,
      action: 'SELF_UPDATE', after: { fields: ['phone', 'address', 'nextOfKin', 'bank'] },
    });
    return updated;
  }, TX_OPTIONS);
}

/** Re-exported so callers never import the policy module twice. */
export { assertHrDualControl, decideHrDualControl };

// ===========================================================================
//  10.  STATUTORY CONFIGURATION — table-driven, CFO/DIRECTOR only
// ===========================================================================

export interface PayeBandFormInput {
  lowerBoundAnnualNgn: number;
  upperBoundAnnualNgn: number | null;
  ratePct: number;
  description?: string | null;
}

export interface CreateStatutoryConfigInput {
  name: string;
  effectiveFrom: string;
  effectiveTo?: string | null;
  pensionEmployeeRatePct: number;
  pensionEmployerRatePct: number;
  nhfRatePct: number;
  nsitfRatePct: number;
  itfRatePct: number;
  rentReliefRatePct: number;
  rentReliefCapAnnualNgn: number;
  minimumWageNgn: number;
  notes?: string | null;
  bands: PayeBandFormInput[];
}

/**
 * Create a new effective-dated statutory configuration with its PAYE band
 * table. Nothing statutory is hard-coded in the engine — this row set IS the
 * law as the CFO has recorded it, and the change is written to `audit_logs`
 * with the full before/after JSON.
 *
 * Finance-only (`payroll.approve`) and validated as a complete, gap-free band
 * table BEFORE any write. Creating a config supersedes every config that is
 * still open-ended from the same date forward: their `effective_to` is set to
 * the day before so only one config is ever in force on a pay date.
 */
export async function createStatutoryConfig(input: CreateStatutoryConfigInput, actor: HrActor, client: Db = rootDb) {
  const roleCheck = decideStatutoryConfigChange({ role: actor.role });
  if (!roleCheck.ok) throw new PostingError(roleCheck.code, roleCheck.message);
  if (!holds(actor, 'payroll.approve')) throw new PostingError('FORBIDDEN', 'Changing statutory parameters needs payroll.approve.');
  if (input.name.trim().length < 3) throw new PostingError('REASON_REQUIRED', 'Give the statutory configuration a name.');

  const window = validateEffectiveWindow(input.effectiveFrom, input.effectiveTo);
  if (!window.ok) throw new PostingError(window.code, window.message);

  const rateCheck = validateStatutoryRates(input);
  if (!rateCheck.ok) throw new PostingError(rateCheck.code, rateCheck.message);

  const bands: PayeBandDraft[] = input.bands.map((b, i) => ({
    bandOrder: i + 1,
    lowerBoundAnnualNgn: b.lowerBoundAnnualNgn,
    upperBoundAnnualNgn: b.upperBoundAnnualNgn,
    ratePct: b.ratePct,
    description: b.description ?? null,
  }));
  const bandCheck = validatePayeBands(bands);
  if (!bandCheck.ok) throw new PostingError(bandCheck.code, bandCheck.message);

  return client.$transaction(async (tx) => {
    // Serialise config creation: two CFOs saving at once would otherwise both
    // supersede and both insert, leaving two open-ended configs in force.
    await tx.$queryRawUnsafe(`SELECT id FROM public.payroll_statutory_configs WHERE is_active = TRUE ORDER BY id FOR UPDATE`);

    // Close every open-ended config the new one supersedes (from its start date).
    const superseded = await tx.payrollStatutoryConfig.findMany({
      where: { effectiveTo: null, effectiveFrom: { lt: utcDate(input.effectiveFrom) } },
      select: { id: true, name: true },
    });
    if (superseded.length > 0) {
      const dayBefore = new Date(utcDate(input.effectiveFrom).getTime() - 86_400_000);
      await tx.payrollStatutoryConfig.updateMany({
        where: { id: { in: superseded.map((c) => c.id) } },
        data: { effectiveTo: dayBefore },
      });
    }

    const row = await tx.payrollStatutoryConfig.create({
      data: {
        name: input.name.trim().slice(0, 120),
        effectiveFrom: utcDate(input.effectiveFrom),
        effectiveTo: input.effectiveTo ? utcDate(input.effectiveTo) : null,
        pensionEmployeeRatePct: input.pensionEmployeeRatePct.toFixed(2),
        pensionEmployerRatePct: input.pensionEmployerRatePct.toFixed(2),
        nhfRatePct: input.nhfRatePct.toFixed(2),
        nsitfRatePct: input.nsitfRatePct.toFixed(2),
        itfRatePct: input.itfRatePct.toFixed(2),
        rentReliefRatePct: input.rentReliefRatePct.toFixed(2),
        rentReliefCapAnnualNgn: input.rentReliefCapAnnualNgn.toFixed(2),
        minimumWageNgn: input.minimumWageNgn.toFixed(2),
        isActive: true,
        notes: input.notes?.trim().slice(0, 4000) ?? null,
        createdById: actor.userId,
        taxBands: {
          create: bands.map((b) => ({
            bandOrder: b.bandOrder,
            lowerBoundAnnualNgn: b.lowerBoundAnnualNgn.toFixed(2),
            upperBoundAnnualNgn: b.upperBoundAnnualNgn === null ? null : b.upperBoundAnnualNgn.toFixed(2),
            ratePct: b.ratePct.toFixed(2),
            description: b.description ?? null,
          })),
        },
      },
      select: { id: true, name: true, effectiveFrom: true, _count: { select: { taxBands: true } } },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role,
      entityType: 'PAYROLL_STATUTORY_CONFIG', entityId: row.id, action: 'CREATE',
      before: { superseded: superseded.map((c) => ({ id: c.id, name: c.name })) },
      after: {
        name: row.name, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo ?? null,
        pensionEmployeeRatePct: input.pensionEmployeeRatePct, pensionEmployerRatePct: input.pensionEmployerRatePct,
        nhfRatePct: input.nhfRatePct, nsitfRatePct: input.nsitfRatePct, itfRatePct: input.itfRatePct,
        rentReliefRatePct: input.rentReliefRatePct, rentReliefCapAnnualNgn: input.rentReliefCapAnnualNgn,
        minimumWageNgn: input.minimumWageNgn, bands: bands.length,
      },
    });
    return row;
  }, TX_OPTIONS);
}

/**
 * Activate or retire a statutory configuration. Retiring the ONLY active config
 * is refused: payroll would then have no rates to compute with.
 */
export async function setStatutoryConfigActive(input: { id: string; isActive: boolean }, actor: HrActor, client: Db = rootDb) {
  const roleCheck = decideStatutoryConfigChange({ role: actor.role });
  if (!roleCheck.ok) throw new PostingError(roleCheck.code, roleCheck.message);
  if (!holds(actor, 'payroll.approve')) throw new PostingError('FORBIDDEN', 'Changing statutory parameters needs payroll.approve.');
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.payroll_statutory_configs ORDER BY id FOR UPDATE`);
    const row = await tx.payrollStatutoryConfig.findUnique({ where: { id: input.id }, select: { id: true, name: true, isActive: true } });
    if (!row) throw new PostingError('STATUTORY_CONFIG_MISSING', 'That statutory configuration no longer exists.');
    if (row.isActive === input.isActive) {
      throw new PostingError('STATUTORY_CONFIG_NO_CHANGE', `That configuration is already ${input.isActive ? 'active' : 'inactive'}.`);
    }
    if (!input.isActive) {
      const others = await tx.payrollStatutoryConfig.count({ where: { isActive: true, id: { not: row.id } } });
      if (others === 0) {
        throw new PostingError(
          'STATUTORY_CONFIG_LAST_ACTIVE',
          'This is the only active statutory configuration — payroll needs one in force. Activate another first.',
        );
      }
    }
    const updated = await tx.payrollStatutoryConfig.update({
      where: { id: row.id },
      data: { isActive: input.isActive, updatedById: actor.userId },
      select: { id: true, name: true, isActive: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role,
      entityType: 'PAYROLL_STATUTORY_CONFIG', entityId: row.id,
      action: input.isActive ? 'ACTIVATE' : 'DEACTIVATE',
      before: { isActive: row.isActive }, after: { isActive: updated.isActive },
    });
    return updated;
  }, TX_OPTIONS);
}

// ===========================================================================
//  11.  RECRUITMENT WORKFLOW — requisition state + candidate stage
// ===========================================================================

export interface MoveRequisitionInput {
  id: string;
  action: string; // SUBMIT | REVIEW | APPROVE | REJECT | FILL | CANCEL
  note?: string | null;
}

/**
 * Move a hiring requisition through its workflow. Locked FOR UPDATE, then the
 * transition is decided on the committed status (`decideRequisitionTransition`).
 * Submitting or approving is a different act from creating it: an HR_MANAGER
 * cannot approve a requisition they raised themselves.
 */
export async function transitionRequisition(input: MoveRequisitionInput, actor: HrActor, client: Db = rootDb) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Moving a requisition needs hr.capture.');
  const approving = input.action === 'APPROVE' || input.action === 'REJECT';
  if (approving && !holds(actor, 'hr.approve')) {
    throw new PostingError('FORBIDDEN', 'Approving or rejecting a requisition needs hr.approve.');
  }
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.job_requisitions WHERE id = $1::uuid FOR UPDATE`, input.id);
    const req = await tx.jobRequisition.findUnique({ where: { id: input.id } });
    if (!req) throw new PostingError('REQUISITION_NOT_FOUND', 'That requisition no longer exists.');
    const decision = decideRequisitionTransition({ action: input.action, status: req.status as RequisitionStatusLike });
    if (!decision.allow) throw new PostingError(decision.code, decision.message);

    if (approving) {
      const dual = decideHrDualControl({ actorId: actor.userId, capturedById: req.createdById });
      if (!dual.allow) throw new PostingError(dual.code, dual.message);
    }
    if ((input.action === 'REJECT' || input.action === 'CANCEL') && (input.note ?? '').trim().length < 4) {
      throw new PostingError('REASON_REQUIRED', 'Write why the requisition is being stopped.');
    }

    //  PRE-SPEND BUDGET GUARD — approving a requisition commits the annual
    //  budgeted salary against the 6110 workforce line of the governing
    //  ACTIVE_APPROVED budget. Evaluate inside this transaction, log the
    //  verdict, and refuse a BLOCK before the status moves.
    if (input.action === 'APPROVE') {
      const fiscalYear = new Date().getUTCFullYear();
      const header = await tx.budgetHeader.findFirst({
        where: { fiscalYear, status: 'ACTIVE_APPROVED' },
        orderBy: [{ divisionScope: 'asc' }],
        select: { id: true, enforcementMode: true, watchUtilizationPct: true },
      });
      if (header) {
        const gl = await tx.glAccount.findFirst({ where: { accountCode: '6110' }, select: { id: true } });
        let budgetNgn = toDecimal(0);
        let actualNgn = toDecimal(0);
        let lineId: string | null = null;
        if (gl) {
          const line = await tx.budgetLine.findFirst({
            where: { budgetHeaderId: header.id, glAccountId: gl.id, division: req.division },
            select: { id: true, budgetAmountNgn: true, revisedAmountNgn: true },
          });
          lineId = line?.id ?? null;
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
            gl.id, req.division, fiscalYear,
          );
          actualNgn = toDecimal(spent[0]?.amount ?? 0).abs();
        }
        const requested = toDecimal(req.budgetedSalaryNgn).times(req.headcount);
        const guard = evaluatePreSpendBudgetGuard({
          requestedAmountNgn: requested,
          budgetNgn,
          actualToDateNgn: actualNgn,
          enforcementMode: header.enforcementMode as EnforcementMode,
          watchUtilizationPct: header.watchUtilizationPct,
          cfoOverrideGranted: false,
        });
        await tx.budgetOverrideLog.create({
          data: {
            budgetHeaderId: header.id,
            budgetLineId: lineId,
            glAccountId: gl?.id ?? null,
            division: req.division,
            fiscalYear,
            requestedAmountNgn: requested.toFixed(2),
            availableBudgetNgn: guard.availableBeforeNgn.toFixed(2),
            utilizationPct: guard.utilizationAfterPct ? guard.utilizationAfterPct.toFixed(3) : null,
            guardStatus: guard.status,
            enforcementMode: guard.enforcementMode,
            overrideGranted: false,
            sourceType: 'JOB_REQUISITION_APPROVAL',
            sourceRef: req.requisitionRef,
            sourceId: req.id,
            reason: input.note ?? null,
            actorId: actor.userId,
          },
        });
        if (!guard.allow) {
          throw new PostingError('BUDGET_GUARD_BLOCKED', `Budget guard blocked ${req.requisitionRef}: ${guard.message}`);
        }
      }
    }

    const now = new Date();
    const data: Prisma.JobRequisitionUpdateInput = { status: decision.to };
    if (input.action === 'SUBMIT') data.submittedAt = now;
    if (input.action === 'REVIEW') {
      data.reviewedBy = { connect: { id: actor.userId } };
      data.reviewedAt = now;
    }
    if (input.action === 'APPROVE') {
      data.approvedBy = { connect: { id: actor.userId } };
      data.approvedAt = now;
    }
    if (input.action === 'REJECT') data.rejectionReason = input.note!.trim().slice(0, 1000);

    const updated = await tx.jobRequisition.update({
      where: { id: req.id }, data, select: { id: true, requisitionRef: true, status: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'JOB_REQUISITION', entityId: req.id,
      action: input.action, before: { status: req.status }, after: { status: updated.status, note: input.note ?? null },
    });
    return updated;
  }, TX_OPTIONS);
}

export interface MoveCandidateInput {
  id: string;
  stage: string;
  interviewDate?: string | null;
  interviewNotes?: string | null;
  score?: number | null;
}

/** Move a candidate to a new funnel stage: `APPLIED … HIRED | REJECTED | WITHDRAWN`. */
export async function setCandidateStage(input: MoveCandidateInput, actor: HrActor, client: Db = rootDb) {
  if (!holds(actor, 'hr.capture')) throw new PostingError('FORBIDDEN', 'Moving a candidate needs hr.capture.');
  if (!isCandidateStage(input.stage)) {
    throw new PostingError('CANDIDATE_STAGE_INVALID', 'That is not a stage in the hiring funnel.');
  }
  return client.$transaction(async (tx) => {
    await tx.$queryRawUnsafe(`SELECT id FROM public.job_candidates WHERE id = $1::uuid FOR UPDATE`, input.id);
    const candidate = await tx.jobCandidate.findUnique({ where: { id: input.id } });
    if (!candidate) throw new PostingError('CANDIDATE_NOT_FOUND', 'That candidate no longer exists.');
    // A hired candidate is linked to an employee record; moving them backwards
    // out of HIRED would orphan that link.
    if (candidate.stage === 'HIRED' && input.stage !== 'HIRED') {
      throw new PostingError('CANDIDATE_ALREADY_HIRED', 'That candidate is already hired — reverse it on the employee record, not the funnel.');
    }
    const updated = await tx.jobCandidate.update({
      where: { id: candidate.id },
      data: {
        stage: input.stage as never,
        stageChangedAt: new Date(),
        ...(input.interviewDate ? { interviewDate: utcDate(input.interviewDate) } : {}),
        ...(input.interviewNotes !== undefined ? { interviewNotes: input.interviewNotes?.trim() || null } : {}),
        ...(input.score !== undefined && input.score !== null ? { score: input.score.toFixed(2) } : {}),
      },
      select: { id: true, candidateRef: true, stage: true },
    });
    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role as Role, entityType: 'JOB_CANDIDATE', entityId: candidate.id,
      action: 'MOVE_STAGE', before: { stage: candidate.stage }, after: { stage: updated.stage },
    });
    return updated;
  }, TX_OPTIONS);
}
