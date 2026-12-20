'use server';

/**
 * ============================================================================
 *  HR & PAYROLL — SERVER ACTIONS
 *  ---------------------------------------------------------------------------
 *  Every action re-checks the session and permission on the server (the page
 *  guard is a convenience, not the control) and delegates the state change to
 *  `services/hr/hr-mutations.ts`, which locks the row `FOR UPDATE`, enforces
 *  the HR state machine + the stricter HR dual-control rule, posts the journal
 *  and writes the audit row in ONE transaction.
 *
 *    HR_MANAGER      maker + HR signatory — capture, HR_APPROVED payroll,
 *                    leave, piece-rate sheets, loans (approval only), exits.
 *                    Never a finance signatory: `payroll.approve` is not held.
 *    CFO / DIRECTOR  checker — FINANCE_APPROVED, payment, remittances, loan
 *                    disbursement, exit completion.
 *    HOD             `/hr/leave` only — the HOD review step.
 * ============================================================================
 */

import { revalidatePath } from 'next/cache';

import { describeActionError } from '@/lib/action-error-text';
import type { Role } from '@/lib/rbac';
import { requireActionSession } from '@/lib/session';
import {
  addCandidate,
  computePayrollRun,
  createStatutoryConfig,
  setCandidateStage,
  setStatutoryConfigActive,
  transitionRequisition,
  createEmployee,
  createLeaveRequest,
  createPieceRateSheet,
  createRequisition,
  decidePieceRateSheet,
  initiateOffboarding,
  openDisciplinaryCase,
  payStatutoryRemittance,
  raiseRemittancesForRun,
  recordAppraisal,
  recordAttendance,
  recordLoanRepayment,
  requestStaffLoan,
  transitionLeaveRequest,
  transitionOffboarding,
  transitionPayrollRun,
  transitionStaffLoan,
  updateDisciplinaryCase,
  updateOwnContactDetails,
} from '@/services/hr/hr-mutations';
import type { LeaveAction, LoanAction, OffboardingAction, PayrollTransition } from '@/services/hr/hr-policy';
import type { BusinessDivision, LaborCostBucket, PaymentChannel } from '@/generated/prisma/enums';

// ---------------------------------------------------------------------------
//  Shared helpers
// ---------------------------------------------------------------------------

export interface HrActionState {
  error?: string;
  ok?: boolean;
  message?: string;
  /** Optional document reference the UI can show in the toast. */
  ref?: string;
}

const HR_ROLES: Role[] = ['DIRECTOR', 'CFO', 'HR_MANAGER'];

type HrPermission =
  | 'hr.read' | 'hr.capture' | 'hr.approve' | 'hr.leave.review'
  | 'payroll.prepare' | 'payroll.approve';

/**
 * Resolve the acting session and assert it holds the permission. The HOD is
 * admitted for `hr.leave.review` only; every other HR action needs one of
 * DIRECTOR / CFO / HR_MANAGER.
 */
async function actingSession(permission: HrPermission) {
  const session = await requireActionSession(permission);
  if (permission === 'hr.leave.review') {
    if (!HR_ROLES.includes(session.role) && session.role !== 'HOD') throw new Error('FORBIDDEN: hr.leave.review');
    return session;
  }
  if (!HR_ROLES.includes(session.role)) throw new Error('FORBIDDEN: hr');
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

function divisionOf(form: FormData, key = 'division', fallback: BusinessDivision = 'CORPORATE_HQ'): BusinessDivision {
  const v = num(form, key);
  return v === 'AGRO_EXPORT' || v === 'POULTRY_FARM' || v === 'CORPORATE_HQ' ? v : fallback;
}

function bucketOf(form: FormData, key = 'laborCostBucket', fallback: LaborCostBucket = 'ADMINISTRATIVE'): LaborCostBucket {
  const allowed: LaborCostBucket[] = ['DIRECT_FACTORY', 'EXPORT_LOGISTICS', 'POULTRY_OPERATIONS', 'BIOLOGICAL_ASSET', 'ADMINISTRATIVE', 'SELLING_DISTRIBUTION'];
  const v = num(form, key) as LaborCostBucket;
  return allowed.includes(v) ? v : fallback;
}

function channelOf(form: FormData, key = 'paymentChannel', fallback: PaymentChannel = 'BANK_TRANSFER'): PaymentChannel {
  const allowed: PaymentChannel[] = ['BANK_TRANSFER', 'CASH', 'CHEQUE', 'MOBILE_MONEY'];
  const v = num(form, key) as PaymentChannel;
  return allowed.includes(v) ? v : fallback;
}

function revalidateHr(): void {
  revalidatePath('/hr');
  revalidatePath('/hr/recruitment');
  revalidatePath('/hr/employees');
  revalidatePath('/hr/attendance');
  revalidatePath('/hr/piece-rate');
  revalidatePath('/hr/leave');
  revalidatePath('/hr/loans-advances');
  revalidatePath('/hr/payroll');
  revalidatePath('/hr/performance');
  revalidatePath('/hr/relations');
  revalidatePath('/hr/offboarding');
  revalidatePath('/my-hr');
}

/** Parse repeated `lineEmployeeId` / `lineUnits` / `lineRate` fields. */
function pieceRateLinesFrom(form: FormData) {
  const ids = form.getAll('lineEmployeeId').map((v) => String(v).trim());
  const units = form.getAll('lineUnits').map((v) => Number(String(v)));
  const rates = form.getAll('lineRate').map((v) => Number(String(v)));
  const length = Math.max(ids.length, units.length, rates.length);
  const lines: Array<{ employeeId: string; units: number; rate: number }> = [];
  for (let i = 0; i < length; i += 1) {
    const employeeId = ids[i] ?? '';
    if (!employeeId) continue;
    lines.push({ employeeId, units: units[i] ?? 0, rate: rates[i] ?? 0 });
  }
  return lines;
}

// ===========================================================================
//  1.  EMPLOYEES
// ===========================================================================

export async function createEmployeeAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await createEmployee({
      fullName: num(form, 'fullName'),
      email: num(form, 'email') || null,
      phone: num(form, 'phone') || null,
      division: divisionOf(form),
      department: num(form, 'department') || null,
      jobTitle: num(form, 'jobTitle'),
      employmentType: num(form, 'employmentType') || 'FULL_TIME',
      hiredAt: num(form, 'hiredAt'),
      laborCostBucket: bucketOf(form),
      baseSalaryNgn: optNum(form, 'baseSalaryNgn') ?? 0,
      housingAllowanceNgn: optNum(form, 'housingAllowanceNgn') ?? 0,
      transportAllowanceNgn: optNum(form, 'transportAllowanceNgn') ?? 0,
      otherAllowancesNgn: optNum(form, 'otherAllowancesNgn') ?? 0,
      paymentChannel: channelOf(form),
      bankName: num(form, 'bankName') || null,
      bankAccountName: num(form, 'bankAccountName') || null,
      bankAccountNumber: num(form, 'bankAccountNumber') || null,
      nin: num(form, 'nin') || null,
      bvn: num(form, 'bvn') || null,
      tin: num(form, 'tin') || null,
      pensionRsaPin: num(form, 'pensionRsaPin') || null,
      pensionPfa: num(form, 'pensionPfa') || null,
      nhfNumber: num(form, 'nhfNumber') || null,
      dateOfBirth: num(form, 'dateOfBirth') || null,
      nextOfKinName: num(form, 'nextOfKinName') || null,
      nextOfKinPhone: num(form, 'nextOfKinPhone') || null,
      userId: num(form, 'userId') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.employeeRef, message: `Employee ${row.employeeRef} added to the register.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  2.  ATTENDANCE
// ===========================================================================

export async function recordAttendanceAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    await recordAttendance({
      employeeId: num(form, 'employeeId'),
      attendanceDate: num(form, 'attendanceDate'),
      shiftCode: num(form, 'shiftCode') || 'DAY',
      status: num(form, 'status') || 'PRESENT',
      hoursWorked: optNum(form, 'hoursWorked') ?? 0,
      notes: num(form, 'notes') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, message: 'Attendance recorded.' };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  3.  RECRUITMENT
// ===========================================================================

export async function createRequisitionAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await createRequisition({
      title: num(form, 'title'),
      division: divisionOf(form),
      department: num(form, 'department') || null,
      employmentType: num(form, 'employmentType') || 'FULL_TIME',
      headcount: optNum(form, 'headcount') ?? 1,
      budgetedSalaryNgn: optNum(form, 'budgetedSalaryNgn') ?? 0,
      justification: num(form, 'justification'),
      requiredByDate: num(form, 'requiredByDate') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.requisitionRef, message: `Requisition ${row.requisitionRef} created.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

export async function addCandidateAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await addCandidate({
      requisitionId: num(form, 'requisitionId'),
      fullName: num(form, 'fullName'),
      email: num(form, 'email') || null,
      phone: num(form, 'phone') || null,
      source: num(form, 'source') || null,
      offerSalaryNgn: optNum(form, 'offerSalaryNgn'),
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.candidateRef, message: `Candidate ${row.candidateRef} added.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  4.  PIECE-RATE GANG SHEETS
// ===========================================================================

export async function createPieceRateSheetAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await createPieceRateSheet({
      workDate: num(form, 'workDate'),
      division: divisionOf(form),
      taskType: num(form, 'taskType') || 'OTHER',
      description: num(form, 'description'),
      unitLabel: num(form, 'unitLabel') || 'BAG',
      farmSiteId: num(form, 'farmSiteId') || null,
      gangLeaderId: num(form, 'gangLeaderId') || null,
      lines: pieceRateLinesFrom(form),
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.sheetRef, message: `Gang sheet ${row.sheetRef} captured — pending approval.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Void action for `DecisionForm` on the piece-rate queue. */
export async function decidePieceRateAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('hr.approve');
  if (!HR_ROLES.includes(session.role)) throw new Error('FORBIDDEN: hr');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'APPROVED');
  if (!id) return;
  await decidePieceRateSheet(
    { id, approve: decision === 'APPROVED', reason: String(formData.get('decisionNote') ?? '') || null },
    { userId: session.userId, role: session.role },
  );
  revalidateHr();
}

// ===========================================================================
//  5.  LEAVE
// ===========================================================================

export async function createLeaveRequestAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await createLeaveRequest({
      employeeId: num(form, 'employeeId'),
      leaveType: num(form, 'leaveType') || 'ANNUAL',
      startDate: num(form, 'startDate'),
      endDate: num(form, 'endDate'),
      reason: num(form, 'reason'),
      reliefEmployeeId: num(form, 'reliefEmployeeId') || null,
      handoverNotes: num(form, 'handoverNotes') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.leaveRef, message: `Leave ${row.leaveRef} captured as a draft.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Void action for `DecisionForm` — the HOD occupies the `HOD_REVIEW` step. */
export async function decideLeaveAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('hr.leave.review');
  if (!HR_ROLES.includes(session.role) && session.role !== 'HOD') throw new Error('FORBIDDEN: hr.leave.review');
  const id = String(formData.get('id') ?? '');
  const raw = String(formData.get('decision') ?? '');
  const note = String(formData.get('decisionNote') ?? '') || null;
  if (!id) return;

  // One control, three steps: the HOD reviews, HR then decides, and a maker
  // may still cancel a draft. The service re-checks the state machine.
  let action: LeaveAction;
  if (raw === 'CANCEL') action = 'CANCEL';
  else if (raw === 'HR_APPROVED' || raw === 'HR_REJECTED') action = raw === 'HR_APPROVED' ? 'HR_APPROVE' : 'HR_REJECT';
  else if (session.role === 'HOD') action = raw === 'REJECTED' ? 'HOD_REJECT' : 'HOD_APPROVE';
  else action = raw === 'REJECTED' ? 'HOD_REJECT' : 'HOD_APPROVE';
  await transitionLeaveRequest({ id, action, note }, { userId: session.userId, role: session.role });
  revalidateHr();
}

/** Void action: move a draft leave request into the queue. */
export async function submitLeaveAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('hr.capture');
  if (!HR_ROLES.includes(session.role)) throw new Error('FORBIDDEN: hr');
  const id = String(formData.get('id') ?? '');
  if (!id) return;
  await transitionLeaveRequest({ id, action: 'SUBMIT' }, { userId: session.userId, role: session.role });
  revalidateHr();
}

/** Void action: HR signs an HOD-reviewed request (the second signature). */
export async function hrApproveLeaveAction(formData: FormData): Promise<void> {
  const session = await requireActionSession('hr.approve');
  if (!HR_ROLES.includes(session.role)) throw new Error('FORBIDDEN: hr');
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? 'APPROVED');
  if (!id) return;
  await transitionLeaveRequest(
    { id, action: decision === 'APPROVED' ? 'HR_APPROVE' : 'HR_REJECT', note: String(formData.get('decisionNote') ?? '') || null },
    { userId: session.userId, role: session.role },
  );
  revalidateHr();
}

// ===========================================================================
//  6.  PAYROLL
// ===========================================================================

export async function computePayrollRunAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('payroll.prepare');
    const result = await computePayrollRun({
      payrollMonth: num(form, 'payrollMonth'),
      division: num(form, 'division') ? divisionOf(form) : null,
      notes: num(form, 'notes') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return {
      ok: true,
      ref: result.runRef,
      message: `Payroll ${result.runRef} computed for ${result.totals.employeeCount} employee(s) — net pay ₦${result.totals.netPayNgn}.`,
    };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Void action for `DecisionForm` on the payroll run: HR_APPROVED / FINANCE_APPROVED / PAID / CLOSED. */
export async function decidePayrollRunAction(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '');
  const raw = String(formData.get('decision') ?? '');
  if (!id) return;
  const map: Record<string, { transition: PayrollTransition; permission: HrPermission }> = {
    HR_APPROVED: { transition: 'HR_APPROVE', permission: 'payroll.prepare' },
    HR_REJECTED: { transition: 'REJECT', permission: 'payroll.prepare' },
    FINANCE_APPROVED: { transition: 'FINANCE_APPROVE', permission: 'payroll.approve' },
    PAID: { transition: 'PAY', permission: 'payroll.approve' },
    CLOSED: { transition: 'CLOSE', permission: 'payroll.approve' },
    CANCELLED: { transition: 'CANCEL', permission: 'payroll.prepare' },
  };
  const step = map[raw];
  if (!step) throw new Error('PAYROLL_RUN_NOT_IN_STATE: unrecognised payroll step.');
  const session = await requireActionSession(step.permission);
  if (!HR_ROLES.includes(session.role)) throw new Error('FORBIDDEN: hr');
  await transitionPayrollRun(
    {
      id,
      transition: step.transition,
      note: String(formData.get('decisionNote') ?? '') || null,
      paymentReference: String(formData.get('paymentReference') ?? '') || null,
    },
    { userId: session.userId, role: session.role },
  );
  revalidateHr();
}

export async function raiseRemittancesAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('payroll.prepare');
    const runId = num(form, 'runId');
    if (!runId) return { error: 'Choose a payroll run.' };
    const rows = await raiseRemittancesForRun({ runId }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, message: `${rows.length} statutory remittance row(s) raised.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

export async function payRemittanceAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('payroll.approve');
    const row = await payStatutoryRemittance({
      id: num(form, 'id'),
      remittanceDate: num(form, 'remittanceDate'),
      paymentReference: num(form, 'paymentReference'),
      bankGlCode: num(form, 'bankGlCode') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.remittanceRef, message: `Remittance ${row.remittanceRef} settled.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  7.  LOANS & ADVANCES
// ===========================================================================

export async function requestLoanAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await requestStaffLoan({
      employeeId: num(form, 'employeeId'),
      loanType: num(form, 'loanType') || 'SALARY_ADVANCE',
      purpose: num(form, 'purpose'),
      principalNgn: optNum(form, 'principalNgn') ?? 0,
      interestRatePct: optNum(form, 'interestRatePct') ?? 0,
      tenorMonths: optNum(form, 'tenorMonths') ?? 1,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.loanRef, message: `Loan ${row.loanRef} captured — pending approval.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Void action for `DecisionForm` on the loan queue. */
export async function decideLoanAction(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '');
  const raw = String(formData.get('decision') ?? '');
  if (!id) return;
  const map: Record<string, { action: LoanAction; permission: HrPermission }> = {
    HR_APPROVED: { action: 'HR_APPROVE', permission: 'hr.approve' },
    HR_REJECTED: { action: 'HR_REJECT', permission: 'hr.approve' },
    FINANCE_APPROVED: { action: 'FINANCE_APPROVE', permission: 'payroll.approve' },
    DISBURSED: { action: 'DISBURSE', permission: 'payroll.approve' },
    SETTLED: { action: 'SETTLE', permission: 'hr.capture' },
    WRITTEN_OFF: { action: 'WRITE_OFF', permission: 'payroll.approve' },
  };
  const step = map[raw];
  if (!step) throw new Error('LOAN_NOT_IN_STATE: unrecognised loan step.');
  const session = await requireActionSession(step.permission);
  if (!HR_ROLES.includes(session.role)) throw new Error('FORBIDDEN: hr');
  await transitionStaffLoan(
    {
      id,
      action: step.action,
      note: String(formData.get('decisionNote') ?? '') || null,
      disbursementRef: String(formData.get('paymentReference') ?? '') || null,
      disbursementDate: new Date().toISOString().slice(0, 10),
    },
    { userId: session.userId, role: session.role },
  );
  revalidateHr();
}

export async function recordLoanRepaymentAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await recordLoanRepayment({
      loanId: num(form, 'loanId'),
      amountNgn: optNum(form, 'amountNgn') ?? 0,
      repaymentDate: num(form, 'repaymentDate'),
      source: num(form, 'source') === 'PAYROLL' ? 'PAYROLL' : 'CASH',
      notes: num(form, 'notes') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.repaymentRef, message: `Repayment ${row.repaymentRef} recorded. Outstanding ₦${row.outstandingNgn.toString()}.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  8.  PERFORMANCE, RELATIONS, OFFBOARDING
// ===========================================================================

export async function recordAppraisalAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    await recordAppraisal({
      employeeId: num(form, 'employeeId'),
      periodLabel: num(form, 'periodLabel'),
      appraisalDate: num(form, 'appraisalDate'),
      score: optNum(form, 'score') ?? 0,
      rating: num(form, 'rating') || null,
      strengths: num(form, 'strengths') || null,
      improvementAreas: num(form, 'improvementAreas') || null,
      goals: num(form, 'goals') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, message: 'Appraisal recorded.' };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

export async function openDisciplinaryCaseAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await openDisciplinaryCase({
      employeeId: num(form, 'employeeId'),
      incidentDate: num(form, 'incidentDate'),
      category: num(form, 'category') || 'CONDUCT',
      description: num(form, 'description'),
      hearingDate: num(form, 'hearingDate') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.caseRef, message: `Disciplinary case ${row.caseRef} opened.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

export async function updateDisciplinaryCaseAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.approve');
    const row = await updateDisciplinaryCase({
      id: num(form, 'id'),
      status: num(form, 'status') || 'OPEN',
      sanction: num(form, 'sanction') || null,
      decision: num(form, 'decision') || null,
      hearingDate: num(form, 'hearingDate') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.caseRef, message: `Case ${row.caseRef} moved to ${row.status.replaceAll('_', ' ').toLowerCase()}.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

export async function initiateOffboardingAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await initiateOffboarding({
      employeeId: num(form, 'employeeId'),
      reason: num(form, 'reason') || 'RESIGNATION',
      noticeDate: num(form, 'noticeDate'),
      lastWorkingDay: num(form, 'lastWorkingDay'),
      clearanceNotes: num(form, 'clearanceNotes') || null,
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.offboardingRef, message: `Exit case ${row.offboardingRef} opened.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/** Void action for `DecisionForm` on the offboarding queue. */
export async function decideOffboardingAction(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '');
  const raw = String(formData.get('decision') ?? '');
  if (!id) return;
  const map: Record<string, { action: OffboardingAction; permission: HrPermission }> = {
    CLEARANCE: { action: 'START_CLEARANCE', permission: 'hr.capture' },
    FINAL_SETTLEMENT: { action: 'FINAL_SETTLE', permission: 'hr.capture' },
    APPROVED: { action: 'HR_APPROVE', permission: 'hr.approve' },
    FINANCE_APPROVED: { action: 'FINANCE_APPROVE', permission: 'payroll.approve' },
    COMPLETED: { action: 'COMPLETE', permission: 'payroll.approve' },
    CANCELLED: { action: 'CANCEL', permission: 'hr.capture' },
  };
  const step = map[raw];
  if (!step) throw new Error('OFFBOARDING_NOT_IN_STATE: unrecognised exit step.');
  const session = await requireActionSession(step.permission);
  if (!HR_ROLES.includes(session.role)) throw new Error('FORBIDDEN: hr');
  await transitionOffboarding(
    {
      id,
      action: step.action,
      note: String(formData.get('decisionNote') ?? '') || null,
      terminalSettlementNgn: Number(formData.get('terminalSettlementNgn') ?? '') || undefined,
    },
    { userId: session.userId, role: session.role },
  );
  revalidateHr();
}

// ===========================================================================
//  9.  MY-HR (self-service)
// ===========================================================================

export async function updateMyHrAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await requireActionSession();
    if (session.mustChangePassword) throw new Error('PASSWORD_CHANGE_REQUIRED');
    await updateOwnContactDetails({
      userId: session.userId,
      phone: num(form, 'phone') || null,
      address: num(form, 'address') || null,
      nextOfKinName: num(form, 'nextOfKinName') || null,
      nextOfKinPhone: num(form, 'nextOfKinPhone') || null,
      bankName: num(form, 'bankName') || null,
      bankAccountName: num(form, 'bankAccountName') || null,
      bankAccountNumber: num(form, 'bankAccountNumber') || null,
    }, { userId: session.userId, role: session.role });
    revalidatePath('/my-hr');
    return { ok: true, message: 'Your contact and bank details were updated.' };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  10.  STATUTORY CONFIGURATION — CFO / DIRECTOR only
// ===========================================================================

/** Parse the repeated PAYE band fields (lower[], upper[], rate[]) from the form. */
function payeBandsFrom(form: FormData) {
  const lowers = form.getAll('bandLower').map((v) => Number(String(v)));
  const uppers = form.getAll('bandUpper').map((v) => String(v).trim());
  const rates = form.getAll('bandRate').map((v) => Number(String(v)));
  const length = Math.max(lowers.length, uppers.length, rates.length);
  const bands: Array<{ lowerBoundAnnualNgn: number; upperBoundAnnualNgn: number | null; ratePct: number }> = [];
  for (let i = 0; i < length; i += 1) {
    const lower = lowers[i];
    const rate = rates[i];
    if (!Number.isFinite(lower) && !Number.isFinite(rate)) continue;
    const upperRaw = uppers[i] ?? '';
    bands.push({
      lowerBoundAnnualNgn: Number.isFinite(lower) ? Number(lower) : 0,
      upperBoundAnnualNgn: upperRaw === '' ? null : Number(upperRaw),
      ratePct: Number.isFinite(rate) ? Number(rate) : 0,
    });
  }
  return bands;
}

export async function createStatutoryConfigAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('payroll.approve');
    const row = await createStatutoryConfig({
      name: num(form, 'name'),
      effectiveFrom: num(form, 'effectiveFrom'),
      effectiveTo: num(form, 'effectiveTo') || null,
      pensionEmployeeRatePct: optNum(form, 'pensionEmployeeRatePct') ?? 0,
      pensionEmployerRatePct: optNum(form, 'pensionEmployerRatePct') ?? 0,
      nhfRatePct: optNum(form, 'nhfRatePct') ?? 0,
      nsitfRatePct: optNum(form, 'nsitfRatePct') ?? 0,
      itfRatePct: optNum(form, 'itfRatePct') ?? 0,
      rentReliefRatePct: optNum(form, 'rentReliefRatePct') ?? 0,
      rentReliefCapAnnualNgn: optNum(form, 'rentReliefCapAnnualNgn') ?? 0,
      minimumWageNgn: optNum(form, 'minimumWageNgn') ?? 0,
      notes: num(form, 'notes') || null,
      bands: payeBandsFrom(form),
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.name, message: `Statutory configuration "${row.name}" saved with ${row._count.taxBands} PAYE band(s).` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

export async function setStatutoryConfigActiveAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('payroll.approve');
    const id = num(form, 'id');
    const isActive = num(form, 'isActive') === 'true';
    if (!id) return { error: 'Choose a configuration.' };
    const row = await setStatutoryConfigActive({ id, isActive }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.name, message: `"${row.name}" is now ${row.isActive ? 'active' : 'retired'}.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ===========================================================================
//  11.  RECRUITMENT WORKFLOW
// ===========================================================================

/** Void action for `DecisionForm` on the requisition queue. */
export async function decideRequisitionAction(formData: FormData): Promise<void> {
  const id = String(formData.get('id') ?? '');
  const decision = String(formData.get('decision') ?? '');
  if (!id) return;
  const step = {
    SUBMIT: { action: 'SUBMIT', permission: 'hr.capture' as HrPermission },
    REVIEW: { action: 'REVIEW', permission: 'hr.capture' as HrPermission },
    APPROVED: { action: 'APPROVE', permission: 'hr.approve' as HrPermission },
    REJECTED: { action: 'REJECT', permission: 'hr.approve' as HrPermission },
    FILLED: { action: 'FILL', permission: 'hr.capture' as HrPermission },
    CANCELLED: { action: 'CANCEL', permission: 'hr.capture' as HrPermission },
  }[decision];
  if (!step) throw new Error('REQUISITION_ACTION_UNKNOWN: unrecognised requisition step.');
  const session = await requireActionSession(step.permission);
  if (!HR_ROLES.includes(session.role)) throw new Error('FORBIDDEN: hr');
  await transitionRequisition(
    { id, action: step.action, note: String(formData.get('decisionNote') ?? '') || null },
    { userId: session.userId, role: session.role },
  );
  revalidateHr();
}

export async function setCandidateStageAction(_prev: HrActionState, form: FormData): Promise<HrActionState> {
  try {
    const session = await actingSession('hr.capture');
    const row = await setCandidateStage({
      id: num(form, 'id'),
      stage: num(form, 'stage'),
      interviewDate: num(form, 'interviewDate') || null,
      interviewNotes: num(form, 'interviewNotes') || null,
      score: optNum(form, 'score'),
    }, { userId: session.userId, role: session.role });
    revalidateHr();
    return { ok: true, ref: row.candidateRef, message: `${row.candidateRef} moved to ${row.stage.replaceAll('_', ' ').toLowerCase()}.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}
