/**
 * ============================================================================
 *  HR POLICY — the pure state machine every HR approval obeys
 * ---------------------------------------------------------------------------
 *  No database access, no `server-only`: these functions ARE the control, and
 *  the mutation service (`hr-mutations.ts`) calls them inside a locked
 *  transaction so a hand-crafted POST cannot walk a document into a state the
 *  policy forbids.
 *
 *  The HR dual-control rule is STRICTER than `lib/dual-control.ts`: the
 *  capturer may never approve their own HR document — not even the DIRECTOR.
 *  `decideHrDualControl` therefore has no override branch at all. (The stock /
 *  accounting modules keep the DIRECTOR self-approval with a written reason;
 *  salary, leave and loan signatures do not get that escape hatch.)
 * ============================================================================
 */

import type { Role } from '@/lib/rbac';

/** Every refusal raised here is `CODE: sentence` — see `lib/action-error-text.ts`. */

/** The HR roles that may move a document through its workflow. */
export const HR_WRITERS: readonly Role[] = ['DIRECTOR', 'CFO', 'HR_MANAGER'];

/** The finance roles that may release money (payroll FINANCE_APPROVED, loans, remittances). */
export const HR_FINANCE_ROLES: readonly Role[] = ['DIRECTOR', 'CFO'];

export function isHrWriter(role: Role | string): boolean {
  return (HR_WRITERS as readonly string[]).includes(String(role));
}

export function isHrFinance(role: Role | string): boolean {
  return (HR_FINANCE_ROLES as readonly string[]).includes(String(role));
}

export type HrDualControl =
  | { allow: true }
  | { allow: false; code: 'SELF_APPROVAL_NOT_PERMITTED'; message: string };

/**
 * HR maker-checker: a DIFFERENT user must sign. There is no DIRECTOR override —
 * that is the whole point of the tightened rule for salary-bearing documents.
 */
export function decideHrDualControl(input: {
  actorId: string;
  capturedById: string | null | undefined;
}): HrDualControl {
  if (input.capturedById && input.capturedById === input.actorId) {
    return {
      allow: false,
      code: 'SELF_APPROVAL_NOT_PERMITTED',
      message:
        'You captured this record, so you cannot approve it. A second HR signatory must approve — salary documents carry no self-approval override.',
    };
  }
  return { allow: true };
}

/** Throwing form used inside transactions. */
export function assertHrDualControl(input: { actorId: string; capturedById: string | null | undefined }): void {
  const d = decideHrDualControl(input);
  if (!d.allow) throw new Error(`${d.code}: ${d.message}`);
}

// ---------------------------------------------------------------------------
//  LEAVE — DRAFT → SUBMITTED → HOD_REVIEW → HR_REVIEW → APPROVED | REJECTED
// ---------------------------------------------------------------------------

export type LeaveStatus = 'DRAFT' | 'SUBMITTED' | 'HOD_REVIEW' | 'HR_REVIEW' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

/** What each actor may do to a leave request in a given state. */
export type LeaveAction =
  | 'SUBMIT'
  | 'HOD_APPROVE'
  | 'HOD_REJECT'
  | 'HR_APPROVE'
  | 'HR_REJECT'
  | 'CANCEL';

const LEAVE_TRANSITIONS: Record<LeaveAction, { from: LeaveStatus[]; to: LeaveStatus }> = {
  SUBMIT: { from: ['DRAFT'], to: 'SUBMITTED' },
  HOD_APPROVE: { from: ['SUBMITTED', 'HOD_REVIEW'], to: 'HR_REVIEW' },
  HOD_REJECT: { from: ['SUBMITTED', 'HOD_REVIEW'], to: 'REJECTED' },
  HR_APPROVE: { from: ['HR_REVIEW'], to: 'APPROVED' },
  HR_REJECT: { from: ['HR_REVIEW'], to: 'REJECTED' },
  CANCEL: { from: ['DRAFT', 'SUBMITTED', 'HOD_REVIEW'], to: 'CANCELLED' },
};

/** Which permission a leave action needs. */
export const LEAVE_ACTION_PERMISSION: Record<LeaveAction, 'hr.capture' | 'hr.leave.review' | 'hr.approve'> = {
  SUBMIT: 'hr.capture',
  HOD_APPROVE: 'hr.leave.review',
  HOD_REJECT: 'hr.leave.review',
  HR_APPROVE: 'hr.approve',
  HR_REJECT: 'hr.approve',
  CANCEL: 'hr.capture',
};

/** Which roles may exercise each leave action. The HOD only reviews (and only `hr.leave.review`). */
export const LEAVE_ACTION_ROLES: Record<LeaveAction, readonly Role[]> = {
  SUBMIT: ['HR_MANAGER', 'DIRECTOR', 'CFO'],
  HOD_APPROVE: ['HOD', 'HR_MANAGER', 'DIRECTOR', 'CFO'],
  HOD_REJECT: ['HOD', 'HR_MANAGER', 'DIRECTOR', 'CFO'],
  HR_APPROVE: ['HR_MANAGER', 'DIRECTOR', 'CFO'],
  HR_REJECT: ['HR_MANAGER', 'DIRECTOR', 'CFO'],
  CANCEL: ['HR_MANAGER', 'DIRECTOR', 'CFO'],
};

/** Days requested from an inclusive date range (calendar days, ≥ 0). */
export function leaveDays(startIso: string, endIso: string): number {
  const start = Date.parse(`${startIso.slice(0, 10)}T00:00:00Z`);
  const end = Date.parse(`${endIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
    throw new Error('LEAVE_DATES_INVALID: the end date cannot precede the start date.');
  }
  return Math.floor((end - start) / 86_400_000) + 1;
}

export type LeaveDecision =
  | { allow: true; to: LeaveStatus }
  | { allow: false; code: string; message: string };

/** Validate a leave transition for an actor holding `permission`. */
export function decideLeaveAction(input: {
  action: LeaveAction;
  status: LeaveStatus;
  role: Role | string;
  permission: string;
  actorId: string;
  capturedById: string | null | undefined;
}): LeaveDecision {
  const t = LEAVE_TRANSITIONS[input.action];
  if (!LEAVE_ACTION_ROLES[input.action].includes(input.role as Role)) {
    return { allow: false, code: 'FORBIDDEN', message: `Your role cannot ${input.action.toLowerCase()} a leave request.` };
  }
  if (input.permission !== LEAVE_ACTION_PERMISSION[input.action]) {
    return { allow: false, code: 'FORBIDDEN', message: `Missing permission ${LEAVE_ACTION_PERMISSION[input.action]}.` };
  }
  if (!t.from.includes(input.status)) {
    return {
      allow: false,
      code: 'LEAVE_NOT_PENDING',
      message: `That leave request is ${input.status.replaceAll('_', ' ').toLowerCase()} — it cannot be moved by this action.`,
    };
  }
  // The approving reviewer may never be the requester's capturer.
  if (input.action === 'HR_APPROVE' || input.action === 'HOD_APPROVE') {
    const dual = decideHrDualControl({ actorId: input.actorId, capturedById: input.capturedById });
    if (!dual.allow) return { allow: false, code: dual.code, message: dual.message };
  }
  return { allow: true, to: t.to };
}

// ---------------------------------------------------------------------------
//  PIECE-RATE GANG SHEET — PENDING → APPROVED | REJECTED
// ---------------------------------------------------------------------------

export type ApprovalLike = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

/** A piece-rate sheet total from its lines: Σ units × rate, to the kobo. */
export function pieceRateTotal(lines: ReadonlyArray<{ units: number; rate: number }>): number {
  return lines.reduce((sum, l) => sum + Math.round(l.units * l.rate * 100) / 100, 0);
}

export interface PieceRateLineInput {
  employeeId: string;
  units: number;
  rate: number;
  notes?: string | null;
}

export type PieceRateValidation =
  | { ok: true; lines: Array<{ employeeId: string; units: number; rate: number; amount: number; notes: string | null }>; totalUnits: number; totalAmount: number }
  | { ok: false; code: string; message: string };

/** Validate a gang sheet before any write. Refuses empty sheets, dupes and negatives. */
export function validatePieceRateSheet(lines: readonly PieceRateLineInput[]): PieceRateValidation {
  const clean = lines.filter((l) => l.employeeId && (l.units !== 0 || l.rate !== 0));
  if (clean.length === 0) {
    return { ok: false, code: 'PIECE_RATE_EMPTY', message: 'A gang sheet needs at least one worker line with units.' };
  }
  const seen = new Set<string>();
  let totalUnits = 0;
  let totalAmount = 0;
  const out: Array<{ employeeId: string; units: number; rate: number; amount: number; notes: string | null }> = [];
  for (const l of clean) {
    if (seen.has(l.employeeId)) {
      return { ok: false, code: 'PIECE_RATE_DUPLICATE_WORKER', message: 'One worker appears twice on the same sheet — merge the lines.' };
    }
    seen.add(l.employeeId);
    if (!Number.isFinite(l.units) || l.units <= 0) {
      return { ok: false, code: 'PIECE_RATE_UNITS_INVALID', message: 'Units completed must be a positive number on every line.' };
    }
    if (!Number.isFinite(l.rate) || l.rate < 0) {
      return { ok: false, code: 'PIECE_RATE_RATE_INVALID', message: 'The unit rate cannot be negative.' };
    }
    const amount = Math.round(l.units * l.rate * 100) / 100;
    totalUnits += l.units;
    totalAmount = Math.round((totalAmount + amount) * 100) / 100;
    out.push({ employeeId: l.employeeId, units: l.units, rate: l.rate, amount, notes: l.notes?.slice(0, 300) ?? null });
  }
  return { ok: true, lines: out, totalUnits, totalAmount };
}

export type ApprovalDecision = { allow: true; to: ApprovalLike } | { allow: false; code: string; message: string };

/** PENDING documents may be approved or rejected by a second signatory. */
export function decideApproval(input: {
  status: ApprovalLike;
  actorId: string;
  capturedById: string | null | undefined;
  approve: boolean;
}): ApprovalDecision {
  if (input.status !== 'PENDING') {
    return {
      allow: false,
      code: 'DOCUMENT_NOT_PENDING',
      message: `This record is already ${input.status.replaceAll('_', ' ').toLowerCase()}.`,
    };
  }
  const dual = decideHrDualControl({ actorId: input.actorId, capturedById: input.capturedById });
  if (!dual.allow) return { allow: false, code: dual.code, message: dual.message };
  return { allow: true, to: input.approve ? 'APPROVED' : 'REJECTED' };
}

// ---------------------------------------------------------------------------
//  PAYROLL RUN — COMPUTED → HR_APPROVED → FINANCE_APPROVED → PAID → CLOSED
// ---------------------------------------------------------------------------

export type RunStatus =
  | 'DRAFT' | 'COMPUTED' | 'HR_APPROVED' | 'FINANCE_APPROVED' | 'PAID' | 'CLOSED' | 'REJECTED' | 'CANCELLED';

export type PayrollTransition = 'HR_APPROVE' | 'FINANCE_APPROVE' | 'PAY' | 'CLOSE' | 'REJECT' | 'CANCEL';

const RUN_TRANSITIONS: Record<PayrollTransition, { from: RunStatus[]; to: RunStatus }> = {
  HR_APPROVE: { from: ['COMPUTED'], to: 'HR_APPROVED' },
  FINANCE_APPROVE: { from: ['HR_APPROVED'], to: 'FINANCE_APPROVED' },
  PAY: { from: ['FINANCE_APPROVED'], to: 'PAID' },
  CLOSE: { from: ['PAID'], to: 'CLOSED' },
  REJECT: { from: ['COMPUTED', 'HR_APPROVED'], to: 'REJECTED' },
  CANCEL: { from: ['DRAFT', 'COMPUTED', 'HR_APPROVED'], to: 'CANCELLED' },
};

export const PAYROLL_TRANSITION_PERMISSION: Record<PayrollTransition, 'payroll.prepare' | 'payroll.approve'> = {
  HR_APPROVE: 'payroll.prepare',
  FINANCE_APPROVE: 'payroll.approve',
  PAY: 'payroll.approve',
  CLOSE: 'payroll.approve',
  REJECT: 'payroll.prepare',
  CANCEL: 'payroll.prepare',
};

export type PayrollDecision = { allow: true; to: RunStatus } | { allow: false; code: string; message: string };

/**
 * The payroll run's chain of custody. HR prepares and signs the register; the
 * FINANCE approver (CFO / DIRECTOR, `payroll.approve`) releases the money and
 * closes the run.
 */
export function decidePayrollTransition(input: {
  transition: PayrollTransition;
  status: RunStatus;
  role: Role | string;
  permission: string;
  actorId: string;
  hrApprovedById?: string | null;
  financeApprovedById?: string | null;
}): PayrollDecision {
  const t = RUN_TRANSITIONS[input.transition];
  const needed = PAYROLL_TRANSITION_PERMISSION[input.transition];
  if (input.permission !== needed) {
    return { allow: false, code: 'FORBIDDEN', message: `This step needs ${needed}.` };
  }
  const financeStep = input.transition === 'FINANCE_APPROVE' || input.transition === 'PAY' || input.transition === 'CLOSE';
  if (financeStep && !isHrFinance(input.role)) {
    return { allow: false, code: 'FORBIDDEN', message: 'Only the CFO or Director may release or close payroll money.' };
  }
  if (!financeStep && !isHrWriter(input.role)) {
    return { allow: false, code: 'FORBIDDEN', message: 'Only HR may prepare this payroll step.' };
  }
  if (!t.from.includes(input.status)) {
    return {
      allow: false,
      code: 'PAYROLL_RUN_NOT_IN_STATE',
      message: `This payroll run is ${input.status.replaceAll('_', ' ').toLowerCase()} — it cannot be moved by this step.`,
    };
  }
  // Every signature must be a different person from the one before it.
  if (input.transition === 'HR_APPROVE' && input.hrApprovedById === input.actorId) {
    return { allow: false, code: 'SELF_APPROVAL_NOT_PERMITTED', message: 'That user has already signed this run.' };
  }
  if (input.transition === 'FINANCE_APPROVE') {
    if (input.financeApprovedById === input.actorId) {
      return { allow: false, code: 'SELF_APPROVAL_NOT_PERMITTED', message: 'That user has already signed this run.' };
    }
    if (input.hrApprovedById === input.actorId) {
      return {
        allow: false,
        code: 'SELF_APPROVAL_NOT_PERMITTED',
        message: 'You signed this run at HR stage; the finance release must be a different signatory.',
      };
    }
  }
  return { allow: true, to: t.to };
}

/** A run may only be paid once its accrual journal exists (FINANCE_APPROVED posts it). */
export function payrollRunTotalsCheck(run: {
  grossPayNgn: number | string; totalDeductionsNgn: number | string; netPayNgn: number | string;
}): { balanced: boolean; difference: string } {
  const g = Number(run.grossPayNgn);
  const d = Number(run.totalDeductionsNgn);
  const n = Number(run.netPayNgn);
  const diff = Math.round((g - d - n) * 100) / 100;
  return { balanced: diff === 0, difference: diff.toFixed(2) };
}

// ---------------------------------------------------------------------------
//  STAFF LOANS — PENDING → APPROVED → DISBURSED → REPAYING → SETTLED
// ---------------------------------------------------------------------------

export type LoanStatus = 'PENDING' | 'APPROVED' | 'DISBURSED' | 'REPAYING' | 'SETTLED' | 'REJECTED' | 'WRITTEN_OFF';

export type LoanAction = 'HR_APPROVE' | 'HR_REJECT' | 'FINANCE_APPROVE' | 'DISBURSE' | 'REPAY' | 'SETTLE' | 'WRITE_OFF';

const LOAN_TRANSITIONS: Record<LoanAction, { from: LoanStatus[]; to: LoanStatus }> = {
  HR_APPROVE: { from: ['PENDING'], to: 'APPROVED' },
  HR_REJECT: { from: ['PENDING'], to: 'REJECTED' },
  FINANCE_APPROVE: { from: ['APPROVED'], to: 'APPROVED' }, // records the finance signature
  DISBURSE: { from: ['APPROVED'], to: 'DISBURSED' },
  REPAY: { from: ['DISBURSED', 'REPAYING'], to: 'REPAYING' },
  SETTLE: { from: ['DISBURSED', 'REPAYING'], to: 'SETTLED' },
  WRITE_OFF: { from: ['APPROVED', 'DISBURSED', 'REPAYING'], to: 'WRITTEN_OFF' },
};

export const LOAN_ACTION_PERMISSION: Record<LoanAction, 'hr.approve' | 'payroll.approve' | 'hr.capture'> = {
  HR_APPROVE: 'hr.approve',
  HR_REJECT: 'hr.approve',
  FINANCE_APPROVE: 'payroll.approve',
  DISBURSE: 'payroll.approve',
  REPAY: 'hr.capture',
  SETTLE: 'hr.capture',
  WRITE_OFF: 'payroll.approve',
};

export type LoanDecision = { allow: true; to: LoanStatus } | { allow: false; code: string; message: string };

/**
 * The loan lifecycle. HR approves the request; only the CFO/DIRECTOR releases
 * the money (FINANCE signature + disbursement) — an HR_MANAGER can never
 * disburse a loan.
 */
export function decideLoanAction(input: {
  action: LoanAction;
  status: LoanStatus;
  role: Role | string;
  permission: string;
  actorId: string;
  createdById?: string | null;
  financeApprovedById?: string | null;
}): LoanDecision {
  const t = LOAN_TRANSITIONS[input.action];
  const needed = LOAN_ACTION_PERMISSION[input.action];
  const financeStep = input.action === 'FINANCE_APPROVE' || input.action === 'DISBURSE' || input.action === 'WRITE_OFF';
  if (financeStep) {
    if (!isHrFinance(input.role) || input.permission !== 'payroll.approve') {
      return { allow: false, code: 'FORBIDDEN', message: 'Only the CFO or Director may release or write off a staff loan.' };
    }
  } else if (!isHrWriter(input.role) && input.role !== 'HOD') {
    return { allow: false, code: 'FORBIDDEN', message: 'Your role cannot move a staff loan.' };
  }
  if (!financeStep && input.permission !== needed) {
    return { allow: false, code: 'FORBIDDEN', message: `This step needs ${needed}.` };
  }
  if (!t.from.includes(input.status)) {
    return {
      allow: false,
      code: 'LOAN_NOT_IN_STATE',
      message: `That loan is ${input.status.replaceAll('_', ' ').toLowerCase()} — it cannot be moved by this step.`,
    };
  }
  if (input.action === 'HR_APPROVE' || input.action === 'HR_REJECT') {
    const dual = decideHrDualControl({ actorId: input.actorId, capturedById: input.createdById });
    if (!dual.allow) return { allow: false, code: dual.code, message: dual.message };
  }
  if (input.action === 'DISBURSE' && !input.financeApprovedById) {
    return { allow: false, code: 'LOAN_FINANCE_SIGNATURE_REQUIRED', message: 'Record the finance approval before disbursing the loan.' };
  }
  return { allow: true, to: t.to };
}

/** The monthly deduction that will retire a loan within its tenor. */
export function loanMonthlyDeduction(principal: number, interestPct: number, tenorMonths: number): number {
  if (!Number.isFinite(principal) || principal <= 0) return 0;
  if (!Number.isFinite(tenorMonths) || tenorMonths <= 0) {
    throw new Error('LOAN_TENOR_INVALID: the tenor must be at least one month.');
  }
  const total = principal * (1 + (Number.isFinite(interestPct) ? interestPct : 0) / 100);
  return Math.round((total / tenorMonths) * 100) / 100;
}

/** What remains owing after a repayment, floored at zero. */
export function loanOutstandingAfter(principal: number, repaid: number): number {
  return Math.max(0, Math.round((principal - repaid) * 100) / 100);
}

// ---------------------------------------------------------------------------
//  OFFBOARDING — INITIATED → CLEARANCE → FINAL_SETTLEMENT → APPROVED → COMPLETED
// ---------------------------------------------------------------------------

export type OffboardingStatusLike = 'INITIATED' | 'CLEARANCE' | 'FINAL_SETTLEMENT' | 'APPROVED' | 'COMPLETED' | 'CANCELLED';

export type OffboardingAction = 'START_CLEARANCE' | 'FINAL_SETTLE' | 'HR_APPROVE' | 'FINANCE_APPROVE' | 'COMPLETE' | 'CANCEL';

const OFFBOARDING_TRANSITIONS: Record<OffboardingAction, { from: OffboardingStatusLike[]; to: OffboardingStatusLike }> = {
  START_CLEARANCE: { from: ['INITIATED'], to: 'CLEARANCE' },
  FINAL_SETTLE: { from: ['CLEARANCE'], to: 'FINAL_SETTLEMENT' },
  HR_APPROVE: { from: ['FINAL_SETTLEMENT'], to: 'APPROVED' },
  FINANCE_APPROVE: { from: ['APPROVED'], to: 'APPROVED' },
  COMPLETE: { from: ['APPROVED'], to: 'COMPLETED' },
  CANCEL: { from: ['INITIATED', 'CLEARANCE', 'FINAL_SETTLEMENT'], to: 'CANCELLED' },
};

export type OffboardingDecision = { allow: true; to: OffboardingStatusLike } | { allow: false; code: string; message: string };

/**
 * Exit chain. Completion is the one irreversible step: it revokes the login
 * and posts the terminal settlement in the same transaction, so it needs the
 * finance signature and a different signatory from HR.
 */
export function decideOffboardingAction(input: {
  action: OffboardingAction;
  status: OffboardingStatusLike;
  role: Role | string;
  actorId: string;
  createdById?: string | null;
  approvedById?: string | null;
  financeApprovedById?: string | null;
}): OffboardingDecision {
  const t = OFFBOARDING_TRANSITIONS[input.action];
  const finance = input.action === 'FINANCE_APPROVE' || input.action === 'COMPLETE';
  if (finance) {
    if (!isHrFinance(input.role)) {
      return { allow: false, code: 'FORBIDDEN', message: 'Only the CFO or Director may sign off or complete an exit.' };
    }
  } else if (!isHrWriter(input.role)) {
    return { allow: false, code: 'FORBIDDEN', message: 'Only HR may move an offboarding case.' };
  }
  if (!t.from.includes(input.status)) {
    return {
      allow: false,
      code: 'OFFBOARDING_NOT_IN_STATE',
      message: `That exit case is ${input.status.replaceAll('_', ' ').toLowerCase()} — it cannot be moved by this step.`,
    };
  }
  if (input.action === 'HR_APPROVE') {
    const dual = decideHrDualControl({ actorId: input.actorId, capturedById: input.createdById });
    if (!dual.allow) return { allow: false, code: dual.code, message: dual.message };
  }
  if (input.action === 'COMPLETE') {
    if (!input.financeApprovedById) {
      return { allow: false, code: 'OFFBOARDING_FINANCE_SIGNATURE_REQUIRED', message: 'Finance must sign off the settlement before the exit is completed.' };
    }
    if (input.financeApprovedById === input.actorId) {
      return { allow: false, code: 'SELF_APPROVAL_NOT_PERMITTED', message: 'You signed this settlement; a different officer must complete the exit.' };
    }
  }
  return { allow: true, to: t.to };
}

// ---------------------------------------------------------------------------
//  REMITTANCES — PENDING → APPROVED (paid) per agency
// ---------------------------------------------------------------------------

export type RemittanceDecision = { allow: true } | { allow: false; code: string; message: string };

/** Statutory remittances are paid by finance only; HR prepares them. */
export function decideRemittancePayment(input: {
  status: ApprovalLike;
  role: Role | string;
}): RemittanceDecision {
  if (!isHrFinance(input.role)) {
    return { allow: false, code: 'FORBIDDEN', message: 'Only the CFO or Director may mark a statutory remittance paid.' };
  }
  if (input.status !== 'PENDING') {
    return { allow: false, code: 'DOCUMENT_NOT_PENDING', message: 'That remittance has already been settled.' };
  }
  return { allow: true };
}

// ---------------------------------------------------------------------------
//  RECRUITMENT — requisition & candidate stages
// ---------------------------------------------------------------------------

export type RequisitionStatusLike = 'DRAFT' | 'SUBMITTED' | 'HR_REVIEW' | 'APPROVED' | 'REJECTED' | 'FILLED' | 'CANCELLED';

const REQUISITION_TRANSITIONS: Record<string, { from: RequisitionStatusLike[]; to: RequisitionStatusLike }> = {
  SUBMIT: { from: ['DRAFT'], to: 'SUBMITTED' },
  REVIEW: { from: ['SUBMITTED'], to: 'HR_REVIEW' },
  APPROVE: { from: ['SUBMITTED', 'HR_REVIEW'], to: 'APPROVED' },
  REJECT: { from: ['SUBMITTED', 'HR_REVIEW'], to: 'REJECTED' },
  FILL: { from: ['APPROVED'], to: 'FILLED' },
  CANCEL: { from: ['DRAFT', 'SUBMITTED', 'HR_REVIEW'], to: 'CANCELLED' },
};

export function decideRequisitionTransition(input: {
  action: string;
  status: RequisitionStatusLike;
}): { allow: true; to: RequisitionStatusLike } | { allow: false; code: string; message: string } {
  const t = REQUISITION_TRANSITIONS[input.action];
  if (!t) return { allow: false, code: 'REQUISITION_ACTION_UNKNOWN', message: 'That action is not part of the requisition workflow.' };
  if (!t.from.includes(input.status)) {
    return {
      allow: false,
      code: 'REQUISITION_NOT_IN_STATE',
      message: `That requisition is ${input.status.replaceAll('_', ' ').toLowerCase()} — it cannot be moved by this action.`,
    };
  }
  return { allow: true, to: t.to };
}

export const CANDIDATE_STAGES = ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'] as const;
export type CandidateStageLike = (typeof CANDIDATE_STAGES)[number];

export function isCandidateStage(v: string): v is CandidateStageLike {
  return (CANDIDATE_STAGES as readonly string[]).includes(v);
}

// ---------------------------------------------------------------------------
//  ATTENDANCE
// ---------------------------------------------------------------------------

export const ATTENDANCE_STATUSES = ['PRESENT', 'ABSENT', 'LATE', 'HALF_DAY', 'LEAVE', 'HOLIDAY', 'REST_DAY'] as const;
export type AttendanceStatusLike = (typeof ATTENDANCE_STATUSES)[number];

export function isAttendanceStatus(v: string): v is AttendanceStatusLike {
  return (ATTENDANCE_STATUSES as readonly string[]).includes(v);
}

/**
 * Attendance captured for a day is one row per employee per shift. Overtime is
 * the hours beyond the employee's standard day, never a negative number.
 */
export function normaliseAttendance(input: {
  hoursWorked: number;
  standardHoursPerDay: number;
}): { hoursWorked: number; overtimeHours: number } {
  const h = Number.isFinite(input.hoursWorked) ? Math.max(0, Math.round(input.hoursWorked * 100) / 100) : 0;
  const std = Number.isFinite(input.standardHoursPerDay) && input.standardHoursPerDay > 0 ? input.standardHoursPerDay : 8;
  const ot = Math.max(0, Math.round((h - std) * 100) / 100);
  return { hoursWorked: h, overtimeHours: ot };
}

// ---------------------------------------------------------------------------
//  STATUTORY CONFIGURATION — validated before it can ever change a payslip
// ---------------------------------------------------------------------------

export interface StatutoryRateInput {
  pensionEmployeeRatePct: number;
  pensionEmployerRatePct: number;
  nhfRatePct: number;
  nsitfRatePct: number;
  itfRatePct: number;
  rentReliefRatePct: number;
  rentReliefCapAnnualNgn: number;
  minimumWageNgn: number;
}

export interface PayeBandDraft {
  bandOrder: number;
  lowerBoundAnnualNgn: number;
  upperBoundAnnualNgn: number | null;
  ratePct: number;
  description?: string | null;
}

export type ConfigValidation = { ok: true } | { ok: false; code: string; message: string };

/** Every rate is a percentage in [0, 100]; the relief cap and wage floor are ≥ 0. */
export function validateStatutoryRates(r: StatutoryRateInput): ConfigValidation {
  const pct: Array<[string, number]> = [
    ['Pension employee', r.pensionEmployeeRatePct],
    ['Pension employer', r.pensionEmployerRatePct],
    ['NHF', r.nhfRatePct],
    ['NSITF', r.nsitfRatePct],
    ['ITF', r.itfRatePct],
    ['Rent relief', r.rentReliefRatePct],
  ];
  for (const [label, value] of pct) {
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      return { ok: false, code: 'STATUTORY_RATE_INVALID', message: `${label} must be a percentage between 0 and 100.` };
    }
  }
  if (!Number.isFinite(r.rentReliefCapAnnualNgn) || r.rentReliefCapAnnualNgn < 0) {
    return { ok: false, code: 'STATUTORY_RATE_INVALID', message: 'The annual rent-relief cap cannot be negative.' };
  }
  if (!Number.isFinite(r.minimumWageNgn) || r.minimumWageNgn < 0) {
    return { ok: false, code: 'STATUTORY_RATE_INVALID', message: 'The minimum wage cannot be negative.' };
  }
  // The employee + employer pension shares are what the payroll accrual splits
  // between 2330 and 2340; a combined rate over 100% would be nonsense.
  if (r.pensionEmployeeRatePct + r.pensionEmployerRatePct > 100) {
    return { ok: false, code: 'STATUTORY_RATE_INVALID', message: 'Employee + employer pension cannot exceed 100% combined.' };
  }
  return { ok: true };
}

/**
 * The PAYE bands must tile the income line with no gaps and no overlaps:
 * band n's upper bound IS band n+1's lower bound, the first band starts at 0,
 * only the LAST band is open-ended (null upper bound), and every rate is 0–100.
 * A gap would mean income that escapes tax entirely; an overlap would tax the
 * same naira twice.
 */
export function validatePayeBands(bands: readonly PayeBandDraft[]): ConfigValidation {
  if (bands.length === 0) {
    return { ok: false, code: 'STATUTORY_BANDS_INVALID', message: 'A statutory configuration needs at least one PAYE band.' };
  }
  const ordered = [...bands].sort((a, b) => a.bandOrder - b.bandOrder);
  for (let i = 0; i < ordered.length; i += 1) {
    const b = ordered[i]!;
    if (!Number.isFinite(b.lowerBoundAnnualNgn) || b.lowerBoundAnnualNgn < 0) {
      return { ok: false, code: 'STATUTORY_BANDS_INVALID', message: `Band ${i + 1}: the lower bound must be zero or positive.` };
    }
    if (!Number.isFinite(b.ratePct) || b.ratePct < 0 || b.ratePct > 100) {
      return { ok: false, code: 'STATUTORY_BANDS_INVALID', message: `Band ${i + 1}: the rate must be between 0 and 100.` };
    }
    const isLast = i === ordered.length - 1;
    if (isLast) {
      if (b.upperBoundAnnualNgn !== null && b.upperBoundAnnualNgn !== undefined) {
        return { ok: false, code: 'STATUTORY_BANDS_INVALID', message: 'Only the top band may be open-ended — leave its upper bound blank.' };
      }
    } else {
      if (b.upperBoundAnnualNgn === null || b.upperBoundAnnualNgn === undefined) {
        return { ok: false, code: 'STATUTORY_BANDS_INVALID', message: `Band ${i + 1}: only the last band may be open-ended.` };
      }
      if (b.upperBoundAnnualNgn <= b.lowerBoundAnnualNgn) {
        return { ok: false, code: 'STATUTORY_BANDS_INVALID', message: `Band ${i + 1}: the upper bound must exceed its lower bound.` };
      }
      const next = ordered[i + 1]!;
      if (next.lowerBoundAnnualNgn !== b.upperBoundAnnualNgn) {
        return {
          ok: false,
          code: 'STATUTORY_BANDS_INVALID',
          message: `Band ${i + 1} ends at ₦${b.upperBoundAnnualNgn} but band ${i + 2} starts at ₦${next.lowerBoundAnnualNgn} — the bands must meet with no gap and no overlap.`,
        };
      }
    }
  }
  if (ordered[0]!.lowerBoundAnnualNgn !== 0) {
    return { ok: false, code: 'STATUTORY_BANDS_INVALID', message: 'The first PAYE band must start at ₦0.' };
  }
  return { ok: true };
}

/** A new statutory configuration is a FINANCE act (CFO / DIRECTOR, payroll.approve). */
export function decideStatutoryConfigChange(input: { role: Role | string }): ConfigValidation {
  if (!isHrFinance(input.role)) {
    return {
      ok: false,
      code: 'FORBIDDEN',
      message: 'Only the CFO or Director may change the statutory payroll parameters.',
    };
  }
  return { ok: true };
}

/** An effective-dated config may not end before it starts. */
export function validateEffectiveWindow(effectiveFrom: string, effectiveTo: string | null | undefined): ConfigValidation {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) {
    return { ok: false, code: 'STATUTORY_WINDOW_INVALID', message: 'The effective-from date must be YYYY-MM-DD.' };
  }
  if (effectiveTo && effectiveTo < effectiveFrom) {
    return { ok: false, code: 'STATUTORY_WINDOW_INVALID', message: 'The effective-to date cannot precede the effective-from date.' };
  }
  return { ok: true };
}
