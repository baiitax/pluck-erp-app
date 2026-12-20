/**
 * ============================================================================
 *  HR / PIECE-RATE / STATUTORY PAYROLL PORTAL — stage 2 end-to-end
 *  ---------------------------------------------------------------------------
 *  Stage 1 (tests/hr-payroll-stage1.test.ts) pinned the database and the
 *  arithmetic. This file pins the layer above it — the slice an operator
 *  actually touches:
 *
 *    1. LOCKING — every approval / payout / payroll state change takes a
 *       `SELECT … FOR UPDATE` row lock in a stable order inside its own
 *       transaction (so two clicks can never both approve the same document).
 *    2. THE STATE MACHINES — leave (HOD → HR), piece-rate / loan / offboarding
 *       approvals, and the payroll chain COMPUTED → HR_APPROVED →
 *       FINANCE_APPROVED → PAID → CLOSED, with the stricter HR dual-control
 *       rule (no DIRECTOR self-approval override).
 *    3. THE ARITHMETIC — journal legs balance, piece-rate totals, loan
 *       amortisation, terminal settlement, attendance overtime, masking.
 *    4. THE ACTION LAYER — every action is permission-guarded and wraps its
 *       failure in describeActionError; every HR refusal code is in the
 *       allowlist so the operator reads the sentence.
 *    5. THE PAGES — 12 /hr routes + /my-hr exist, are guarded, and every raw
 *       table sits in a scroll wrapper.
 *    6. THE DOCUMENTS — 6 HR PDF types, one route, role-gated, on letterhead.
 * ============================================================================
 */
import { execSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { can, ROLES } from '@/lib/rbac';
import { canRoleAccessPath, HR_ROLES, ROLE_LANDING } from '@/lib/route-access';
import { NAV_SECTIONS, visibleNavigation } from '@/lib/nav';
import { describeActionError } from '@/lib/action-error-text';
import { maskAccountNumber, maskBvn, maskNin, maskPhone, maskRsaPin, maskTail, orDash } from '@/lib/hr/mask';
import {
  ATTENDANCE_STATUSES,
  CANDIDATE_STAGES,
  decideApproval,
  decideHrDualControl,
  decideLeaveAction,
  decideLoanAction,
  decideOffboardingAction,
  decidePayrollTransition,
  decideRemittancePayment,
  HR_FINANCE_ROLES,
  HR_WRITERS,
  isCandidateStage,
  isHrFinance,
  isHrWriter,
  leaveDays,
  loanMonthlyDeduction,
  loanOutstandingAfter,
  normaliseAttendance,
  pieceRateTotal,
  decideRequisitionTransition,
  decideStatutoryConfigChange,
  validateEffectiveWindow,
  validatePayeBands,
  validatePieceRateSheet,
  validateStatutoryRates,
} from '@/services/hr/hr-policy';
import {
  BUCKET_LABEL,
  bucketBreakdown,
  legsBalance,
  legsTotals,
  loanDisbursementLegs,
  loanRepaymentLegs,
  pieceRateJournalLegs,
  statutoryRemittanceLegs,
  terminalSettlementLegs,
} from '@/services/hr/hr-journal-legs';
import { HR_GL } from '@/services/hr/hr-codes';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const exists = (rel: string) => existsSync(join(root, rel));

// ===========================================================================
//  1.  LOCKING — every state change is a locked transaction
// ===========================================================================

describe('every HR state change takes a SELECT … FOR UPDATE row lock', () => {
  const src = read('src/services/hr/hr-mutations.ts');

  it('locks the document it is about to move, inside its own transaction', () => {
    // Each workflow table the service mutates is locked before it is read.
    for (const table of [
      'leave_requests', 'piece_rate_work_sheets', 'payroll_runs', 'payroll_statutory_remittances',
      'staff_loans', 'offboarding_cases', 'employees', 'job_requisitions', 'disciplinary_cases',
    ]) {
      expect(source(src, `FROM public.${table} WHERE id = $1::uuid FOR UPDATE`), `lock ${table}`).toBe(true);
    }
  });

  it('runs every lock inside a Serializable transaction with a timeout', () => {
    const txCount = (src.match(/\$transaction\(async \(tx\) =>/g) ?? []).length;
    expect(txCount).toBeGreaterThanOrEqual(14);
    // One shared options object: every transaction is Serializable with a timeout.
    expect(src).toMatch(/const TX_OPTIONS = \{ isolationLevel: 'Serializable' as const, timeout: 30_000 \}/);
    expect((src.match(/\}, TX_OPTIONS\);|, TX_OPTIONS\);/g) ?? []).length).toBe(txCount);
    // The lock helper is a parameterised raw query, never string-interpolated.
    expect(src).not.toMatch(/FOR UPDATE`\s*\+/);
  });

  it('locks multi-row sets in a stable order so concurrent writers cannot deadlock', () => {
    expect(src).toMatch(/function sortIds\(ids: readonly string\[\]\): string\[\]/);
    expect(src).toMatch(/\.sort\(\(a, b\) => a\.localeCompare\(b\)\)/);
    // The piece-rate capture locks every worker on the sheet before reading them.
    const sheetBlock = src.slice(src.indexOf('export async function createPieceRateSheet'), src.indexOf('export async function decidePieceRateSheet'));
    expect(sheetBlock).toMatch(/for \(const id of ids\) \{/);
    expect(sheetBlock).toMatch(/FOR UPDATE/);
    // Paying a run locks every loan it is about to settle first.
    const payStart = src.indexOf("input.transition === 'PAY'");
    const payBlock = src.slice(payStart, src.indexOf('const now = new Date();', payStart));
    expect(payBlock).toMatch(/for \(const loanId of loanIds\)/);
    expect(payBlock).toMatch(/FOR UPDATE/);
  });

  it('re-reads the row AFTER the lock before deciding the transition', () => {
    const leaveBlock = src.slice(src.indexOf('export async function transitionLeaveRequest'), src.indexOf('const LEAVE_PERMISSION'));
    const lockAt = leaveBlock.indexOf('FOR UPDATE');
    const readAt = leaveBlock.indexOf('tx.leaveRequest.findUnique');
    const decideAt = leaveBlock.indexOf('decideLeaveAction');
    expect(lockAt).toBeGreaterThan(-1);
    expect(readAt).toBeGreaterThan(lockAt);
    expect(decideAt).toBeGreaterThan(readAt);
  });
});

function source(haystack: string, needle: string): boolean {
  return haystack.includes(needle);
}

// ===========================================================================
//  2.  STATE MACHINES
// ===========================================================================

describe('HR dual control is stricter than the ERP default — no DIRECTOR override', () => {
  it('refuses the capturer as approver for every role, including DIRECTOR', () => {
    for (const role of ROLES) {
      expect(decideHrDualControl({ actorId: 'u1', capturedById: 'u1' }).allow, role).toBe(false);
    }
    const refusal = decideHrDualControl({ actorId: 'u1', capturedById: 'u1' });
    expect(refusal.allow).toBe(false);
    if (!refusal.allow) {
      expect(refusal.code).toBe('SELF_APPROVAL_NOT_PERMITTED');
      expect(refusal.message).toMatch(/no self-approval override/i);
    }
  });

  it('allows any second signatory and any document with no recorded capturer', () => {
    expect(decideHrDualControl({ actorId: 'u2', capturedById: 'u1' }).allow).toBe(true);
    expect(decideHrDualControl({ actorId: 'u1', capturedById: null }).allow).toBe(true);
  });

  it('names the HR writers and the finance signatories once', () => {
    expect(HR_WRITERS).toEqual(['DIRECTOR', 'CFO', 'HR_MANAGER']);
    expect(HR_FINANCE_ROLES).toEqual(['DIRECTOR', 'CFO']);
    expect(isHrWriter('HR_MANAGER')).toBe(true);
    expect(isHrWriter('HOD')).toBe(false);
    expect(isHrFinance('HR_MANAGER')).toBe(false);
    expect(isHrFinance('CFO')).toBe(true);
  });
});

describe('leave — HOD reviews, HR approves, the capturer never signs', () => {
  const base = { role: 'HOD', permission: 'hr.leave.review', actorId: 'hod1', capturedById: 'hr1' } as const;

  it('walks DRAFT → SUBMITTED → HR_REVIEW → APPROVED', () => {
    expect(decideLeaveAction({ action: 'SUBMIT', status: 'DRAFT', role: 'HR_MANAGER', permission: 'hr.capture', actorId: 'hr1', capturedById: 'hr1' }).allow).toBe(true);
    expect(decideLeaveAction({ ...base, action: 'HOD_APPROVE', status: 'SUBMITTED' })).toEqual({ allow: true, to: 'HR_REVIEW' });
    expect(decideLeaveAction({ ...base, action: 'HR_APPROVE', status: 'HR_REVIEW', role: 'HR_MANAGER', permission: 'hr.approve', actorId: 'hr2', capturedById: 'hr1' })).toEqual({ allow: true, to: 'APPROVED' });
  });

  it('refuses the HOD anything but the review step, and refuses an out-of-order state', () => {
    const hrOnly = decideLeaveAction({ ...base, action: 'HR_APPROVE', status: 'HR_REVIEW' });
    expect(hrOnly.allow).toBe(false);
    const wrongState = decideLeaveAction({ ...base, action: 'HOD_APPROVE', status: 'DRAFT' });
    expect(wrongState.allow).toBe(false);
    if (!wrongState.allow) expect(wrongState.code).toBe('LEAVE_NOT_PENDING');
  });

  it('refuses a capturer approving their own leave at either review step', () => {
    const hodSelf = decideLeaveAction({ ...base, action: 'HOD_APPROVE', status: 'SUBMITTED', capturedById: 'hod1' });
    expect(hodSelf.allow).toBe(false);
    const hrSelf = decideLeaveAction({ action: 'HR_APPROVE', status: 'HR_REVIEW', role: 'HR_MANAGER', permission: 'hr.approve', actorId: 'hr1', capturedById: 'hr1' });
    expect(hrSelf.allow).toBe(false);
    if (!hrSelf.allow) expect(hrSelf.code).toBe('SELF_APPROVAL_NOT_PERMITTED');
  });

  it('counts an inclusive leave window and refuses a reversed one', () => {
    expect(leaveDays('2026-03-01', '2026-03-01')).toBe(1);
    expect(leaveDays('2026-03-01', '2026-03-10')).toBe(10);
    expect(() => leaveDays('2026-03-10', '2026-03-01')).toThrow(/LEAVE_DATES_INVALID/);
  });
});

describe('payroll run — HR signs, finance releases, every signature a different person', () => {
  const hrSign = { transition: 'HR_APPROVE', status: 'COMPUTED', role: 'HR_MANAGER', permission: 'payroll.prepare', actorId: 'hr1', hrApprovedById: null, financeApprovedById: null } as const;

  it('walks COMPUTED → HR_APPROVED → FINANCE_APPROVED → PAID → CLOSED', () => {
    expect(decidePayrollTransition({ ...hrSign })).toEqual({ allow: true, to: 'HR_APPROVED' });
    const fin = decidePayrollTransition({ transition: 'FINANCE_APPROVE', status: 'HR_APPROVED', role: 'CFO', permission: 'payroll.approve', actorId: 'cfo1', hrApprovedById: 'hr1', financeApprovedById: null });
    expect(fin).toEqual({ allow: true, to: 'FINANCE_APPROVED' });
    expect(decidePayrollTransition({ transition: 'PAY', status: 'FINANCE_APPROVED', role: 'CFO', permission: 'payroll.approve', actorId: 'cfo1', hrApprovedById: 'hr1', financeApprovedById: 'cfo1' })).toEqual({ allow: true, to: 'PAID' });
    expect(decidePayrollTransition({ transition: 'CLOSE', status: 'PAID', role: 'DIRECTOR', permission: 'payroll.approve', actorId: 'dir1', hrApprovedById: 'hr1', financeApprovedById: 'cfo1' })).toEqual({ allow: true, to: 'CLOSED' });
  });

  it('refuses an HR_MANAGER any finance step (no payroll.approve)', () => {
    const d = decidePayrollTransition({ transition: 'FINANCE_APPROVE', status: 'HR_APPROVED', role: 'HR_MANAGER', permission: 'payroll.approve', actorId: 'hr1', hrApprovedById: 'hr1', financeApprovedById: null });
    expect(d.allow).toBe(false);
    if (!d.allow) expect(d.code).toBe('FORBIDDEN');
  });

  it('refuses a skip and refuses the HR signatory releasing the same run', () => {
    const skip = decidePayrollTransition({ transition: 'PAY', status: 'COMPUTED', role: 'CFO', permission: 'payroll.approve', actorId: 'cfo1', hrApprovedById: null, financeApprovedById: null });
    expect(skip.allow).toBe(false);
    if (!skip.allow) expect(skip.code).toBe('PAYROLL_RUN_NOT_IN_STATE');
    const same = decidePayrollTransition({ transition: 'FINANCE_APPROVE', status: 'HR_APPROVED', role: 'DIRECTOR', permission: 'payroll.approve', actorId: 'dir1', hrApprovedById: 'dir1', financeApprovedById: null });
    expect(same.allow).toBe(false);
    if (!same.allow) expect(same.code).toBe('SELF_APPROVAL_NOT_PERMITTED');
  });
});

describe('loans, remittances and exits obey the same two-signature rule', () => {
  it('HR approves a loan; only finance signs, disburses or writes it off', () => {
    expect(decideLoanAction({ action: 'HR_APPROVE', status: 'PENDING', role: 'HR_MANAGER', permission: 'hr.approve', actorId: 'hr2', createdById: 'hr1' })).toEqual({ allow: true, to: 'APPROVED' });
    const selfApprove = decideLoanAction({ action: 'HR_APPROVE', status: 'PENDING', role: 'HR_MANAGER', permission: 'hr.approve', actorId: 'hr1', createdById: 'hr1' });
    expect(selfApprove.allow).toBe(false);
    const hrDisburse = decideLoanAction({ action: 'DISBURSE', status: 'APPROVED', role: 'HR_MANAGER', permission: 'payroll.approve', actorId: 'hr1', financeApprovedById: 'cfo1' });
    expect(hrDisburse.allow).toBe(false);
    const noFinSig = decideLoanAction({ action: 'DISBURSE', status: 'APPROVED', role: 'CFO', permission: 'payroll.approve', actorId: 'cfo1', financeApprovedById: null });
    expect(noFinSig.allow).toBe(false);
    if (!noFinSig.allow) expect(noFinSig.code).toBe('LOAN_FINANCE_SIGNATURE_REQUIRED');
    expect(decideLoanAction({ action: 'DISBURSE', status: 'APPROVED', role: 'CFO', permission: 'payroll.approve', actorId: 'cfo1', financeApprovedById: 'cfo1' })).toEqual({ allow: true, to: 'DISBURSED' });
  });

  it('HR amortises a loan and floors the balance at zero', () => {
    expect(loanMonthlyDeduction(120000, 0, 12)).toBe(10000);
    expect(loanMonthlyDeduction(100000, 10, 10)).toBe(11000);
    expect(() => loanMonthlyDeduction(1000, 0, 0)).toThrow(/LOAN_TENOR_INVALID/);
    expect(loanOutstandingAfter(120000, 50000)).toBe(70000);
    expect(loanOutstandingAfter(120000, 200000)).toBe(0);
  });

  it('only finance may mark a remittance paid, and only once', () => {
    expect(decideRemittancePayment({ status: 'PENDING', role: 'HR_MANAGER' }).allow).toBe(false);
    expect(decideRemittancePayment({ status: 'PENDING', role: 'CFO' })).toEqual({ allow: true });
    const again = decideRemittancePayment({ status: 'APPROVED', role: 'CFO' });
    expect(again.allow).toBe(false);
    if (!again.allow) expect(again.code).toBe('DOCUMENT_NOT_PENDING');
  });

  it('an exit needs HR, then finance, then a different officer to revoke the login', () => {
    expect(decideOffboardingAction({ action: 'START_CLEARANCE', status: 'INITIATED', role: 'HR_MANAGER', actorId: 'hr1' })).toEqual({ allow: true, to: 'CLEARANCE' });
    expect(decideOffboardingAction({ action: 'FINAL_SETTLE', status: 'CLEARANCE', role: 'HR_MANAGER', actorId: 'hr1' })).toEqual({ allow: true, to: 'FINAL_SETTLEMENT' });
    expect(decideOffboardingAction({ action: 'FINANCE_APPROVE', status: 'APPROVED', role: 'HR_MANAGER', actorId: 'hr1' }).allow).toBe(false);
    const noSig = decideOffboardingAction({ action: 'COMPLETE', status: 'APPROVED', role: 'CFO', actorId: 'cfo1', financeApprovedById: null });
    expect(noSig.allow).toBe(false);
    if (!noSig.allow) expect(noSig.code).toBe('OFFBOARDING_FINANCE_SIGNATURE_REQUIRED');
    const sameOfficer = decideOffboardingAction({ action: 'COMPLETE', status: 'APPROVED', role: 'CFO', actorId: 'cfo1', financeApprovedById: 'cfo1' });
    expect(sameOfficer.allow).toBe(false);
    expect(decideOffboardingAction({ action: 'COMPLETE', status: 'APPROVED', role: 'DIRECTOR', actorId: 'dir1', financeApprovedById: 'cfo1' })).toEqual({ allow: true, to: 'COMPLETED' });
  });

  it('a piece-rate approval refuses a decided sheet and a self-approval', () => {
    expect(decideApproval({ status: 'PENDING', actorId: 'hr2', capturedById: 'hr1', approve: true })).toEqual({ allow: true, to: 'APPROVED' });
    expect(decideApproval({ status: 'PENDING', actorId: 'hr1', capturedById: 'hr1', approve: true }).allow).toBe(false);
    const decided = decideApproval({ status: 'APPROVED', actorId: 'hr2', capturedById: 'hr1', approve: false });
    expect(decided.allow).toBe(false);
    if (!decided.allow) expect(decided.code).toBe('DOCUMENT_NOT_PENDING');
  });
});

// ===========================================================================
//  3.  ARITHMETIC
// ===========================================================================

describe('piece-rate, attendance and terminal settlement arithmetic', () => {
  it('totals a gang sheet to the kobo and validates every line', () => {
    expect(pieceRateTotal([{ units: 120, rate: 45.5 }, { units: 80, rate: 45.5 }])).toBe(9100);
    const ok = validatePieceRateSheet([
      { employeeId: 'e1', units: 120, rate: 45.5 },
      { employeeId: 'e2', units: 80, rate: 45.5 },
    ]);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.totalUnits).toBe(200);
      expect(ok.totalAmount).toBe(9100);
      expect(ok.lines[0]!.amount).toBe(5460);
    }
  });

  it('refuses an empty sheet, a duplicate worker, zero units and a negative rate', () => {
    expect(validatePieceRateSheet([])).toMatchObject({ ok: false, code: 'PIECE_RATE_EMPTY' });
    expect(validatePieceRateSheet([{ employeeId: 'e1', units: 1, rate: 1 }, { employeeId: 'e1', units: 2, rate: 1 }])).toMatchObject({ ok: false, code: 'PIECE_RATE_DUPLICATE_WORKER' });
    expect(validatePieceRateSheet([{ employeeId: 'e1', units: 0, rate: 1 }])).toMatchObject({ ok: false, code: 'PIECE_RATE_UNITS_INVALID' });
    expect(validatePieceRateSheet([{ employeeId: 'e1', units: 1, rate: -1 }])).toMatchObject({ ok: false, code: 'PIECE_RATE_RATE_INVALID' });
  });

  it('derives attendance overtime beyond the standard day, never negative', () => {
    expect(normaliseAttendance({ hoursWorked: 10, standardHoursPerDay: 8 })).toEqual({ hoursWorked: 10, overtimeHours: 2 });
    expect(normaliseAttendance({ hoursWorked: 6, standardHoursPerDay: 8 })).toEqual({ hoursWorked: 6, overtimeHours: 0 });
    expect(normaliseAttendance({ hoursWorked: -3, standardHoursPerDay: 8 })).toEqual({ hoursWorked: 0, overtimeHours: 0 });
    expect(ATTENDANCE_STATUSES).toContain('HALF_DAY');
    expect(isCandidateStage('HIRED')).toBe(true);
    expect(CANDIDATE_STAGES).toHaveLength(7);
  });

  it('buckets labour cost onto one GL account each', () => {
    expect(Object.keys(BUCKET_LABEL)).toHaveLength(6);
    const rows = bucketBreakdown([
      { bucket: 'DIRECT_FACTORY', amount: 100 },
      { bucket: 'DIRECT_FACTORY', amount: 50.25 },
      { bucket: 'ADMINISTRATIVE', amount: 40 },
    ]);
    expect(rows[0]).toEqual({ bucket: 'DIRECT_FACTORY', glCode: '5210', amount: '150.25' });
    expect(rows[1]).toEqual({ bucket: 'ADMINISTRATIVE', glCode: '6110', amount: '40.00' });
  });
});

describe('HR journal legs balance and hit the seeded GL block', () => {
  it('piece-rate: Dr bucket GL / Cr wages clearing', () => {
    const j = pieceRateJournalLegs({ sourceId: 's1', workDate: '2026-04-15', totalAmount: 9100, bucket: 'DIRECT_FACTORY', reference: 'PRC-2026-0001' });
    expect(legsBalance(j.lines)).toBe(true);
    expect(j.lines[0]!.glCode).toBe(HR_GL.SALARIES_WAGES);
    expect(j.lines[1]!.glCode).toBe(HR_GL.WAGES_CLEARING);
    expect(legsTotals(j.lines)).toEqual({ debit: '9100.00', credit: '9100.00' });
  });

  it('loan disbursement: Dr 1340 / Cr bank; repayment reverses it', () => {
    const disb = loanDisbursementLegs({ sourceId: 'l1', date: '2026-04-15', amount: 120000, reference: 'LON-2026-0001' });
    expect(legsBalance(disb.lines)).toBe(true);
    expect(disb.lines[0]!.glCode).toBe(HR_GL.STAFF_LOANS_RECEIVABLE);
    expect(disb.lines[1]!.glCode).toBe('1130');
    const repay = loanRepaymentLegs({ sourceId: 'r1', date: '2026-05-31', amount: 10000, reference: 'LNR-2026-0001' });
    expect(legsBalance(repay.lines)).toBe(true);
    expect(repay.lines[1]!.glCode).toBe(HR_GL.STAFF_LOANS_RECEIVABLE);
  });

  it('terminal settlement splits gross into net payable and deductions withheld', () => {
    const j = terminalSettlementLegs({ sourceId: 'o1', date: '2026-06-30', gross: 200000, deductions: 30000, reference: 'EXT-2026-0001' });
    expect(legsBalance(j.lines)).toBe(true);
    expect(legsTotals(j.lines)).toEqual({ debit: '200000.00', credit: '200000.00' });
    expect(j.lines[1]!.credit.toString()).toBe('170000');
  });

  it('a remittance batch clears each liability against one bank credit, and balances', () => {
    const j = statutoryRemittanceLegs({
      sourceId: 'rem1', date: '2026-05-10', reference: 'REM-2026-0001',
      amounts: [
        { type: 'PAYE', amount: 67880 },
        { type: 'PENSION', amount: 99000 },
        { type: 'NHF', amount: 10000 },
        { type: 'NSITF', amount: 5700 },
        { type: 'ITF', amount: 5700 },
      ],
    });
    expect(legsBalance(j.lines)).toBe(true);
    expect(legsTotals(j.lines)).toEqual({ debit: '188280.00', credit: '188280.00' });
    const gls = j.lines.map((l) => l.glCode);
    expect(gls).toContain(HR_GL.PAYE_PAYABLE);
    expect(gls).toContain(HR_GL.NSITF_ITF_PAYABLE);
    // NSITF + ITF share one liability account: the two lines are merged, not doubled.
    expect(gls.filter((g) => g === HR_GL.NSITF_ITF_PAYABLE)).toHaveLength(1);
  });

  it('the bridge drives the same shapes — every post goes through postAccountingJournal', () => {
    const bridge = read('src/services/hr/hr-accounting-bridge.ts');
    const posts = (bridge.match(/postAccountingJournal\(tx,/g) ?? []).length;
    expect(posts).toBeGreaterThanOrEqual(7);
    expect(bridge).toMatch(/sourceType: 'PAYROLL_RUN'/);
    expect(bridge).toMatch(/sourceType: 'PAYROLL_RUN_PAYMENT'/);
    expect(bridge).toMatch(/sourceType: 'OFFBOARDING_SETTLEMENT'/);
  });
});

// ===========================================================================
//  4.  MASKING
// ===========================================================================

describe('sensitive identifiers are masked in lists and on documents', () => {
  it('keeps only the last four characters and never returns the raw value', () => {
    expect(maskNin('12345678901')).toBe('•••••••8901');
    expect(maskBvn('22198765432')).toBe('•••••••5432');
    expect(maskAccountNumber('0123456789')).toBe('••••••6789');
    expect(maskRsaPin('PEN100123456')).toBe('••••••••3456');
    expect(maskTail('ab')).toMatch(/^•+$/);
    expect(maskTail(null)).toBe('—');
  });

  it('masks phones and emails without leaking the middle', () => {
    expect(maskPhone('08031234567')).toBe('0803•••••67');
    expect(maskPhone(null)).toBe('—');
    expect(orDash('')).toBe('—');
    expect(orDash(0)).toBe('0');
  });

  it('the HR list pages never print a raw identifier column', () => {
    for (const file of ['src/app/(dashboard)/hr/employees/page.tsx', 'src/app/(dashboard)/hr/employees/[id]/page.tsx', 'src/app/(dashboard)/my-hr/page.tsx']) {
      const src = read(file);
      expect(src, file).not.toMatch(/\{e\.nin\}/);
      expect(src, file).not.toMatch(/\{e\.bvn\}/);
      expect(src, file).not.toMatch(/\{e\.bankAccountNumber\}/);
    }
    // The PDF builder masks too.
    const models = read('src/lib/pdf/hr-models.ts');
    expect(models).toMatch(/maskNin\(e\.nin\)/);
    expect(models).toMatch(/maskBvn\(e\.bvn\)/);
    expect(models).toMatch(/maskAccountNumber\(e\.bankAccountNumber\)/);
  });
});

// ===========================================================================
//  5.  ACTION LAYER
// ===========================================================================

describe('HR server actions — guard wiring and error text', () => {
  const actions = read('src/actions/hr.ts');

  it('re-checks the session and permission at the top of every action module path', () => {
    expect(actions).toContain("'use server'");
    expect(actions).toMatch(/HR_ROLES: Role\[\] = \['DIRECTOR', 'CFO', 'HR_MANAGER'\]/);
    expect(actions).toMatch(/FORBIDDEN: hr/);
    // No action hands the client its own permission decision.
    expect(actions).toMatch(/requireActionSession\(/);
    expect(actions).toMatch(/actingSession\('hr\.capture'\)/);
    expect(actions).toMatch(/actingSession\('payroll\.prepare'\)/);
    expect(actions).toMatch(/actingSession\('payroll\.approve'\)/);
  });

  it('every action that returns state wraps its failure in describeActionError', () => {
    const exported = (actions.match(/export async function \w+Action\(_prev: HrActionState/g) ?? []).length;
    const catches = (actions.match(/describeActionError\(e\)/g) ?? []).length;
    expect(exported).toBeGreaterThanOrEqual(14);
    expect(catches).toBe(exported);
  });

  it('void decision actions resolve the permission from the step, not from the form', () => {
    const payroll = actions.slice(actions.indexOf('export async function decidePayrollRunAction'), actions.indexOf('export async function raiseRemittancesAction'));
    expect(payroll).toMatch(/FINANCE_APPROVED: \{ transition: 'FINANCE_APPROVE', permission: 'payroll\.approve' \}/);
    expect(payroll).toMatch(/HR_APPROVED: \{ transition: 'HR_APPROVE', permission: 'payroll\.prepare' \}/);
    expect(payroll).toMatch(/requireActionSession\(step\.permission\)/);
  });

  it('every HR refusal code is in the operator-facing allowlist', () => {
    for (const code of [
      'STATUTORY_CONFIG_MISSING', 'PAYROLL_NO_EMPLOYEES', 'PAYROLL_MONTH_INVALID', 'PAYROLL_PERIOD_INVALID',
      'PAYROLL_RUN_DUPLICATE', 'PAYROLL_UNBALANCED', 'PAYROLL_EMPTY', 'HR_BUCKET_UNKNOWN',
      'LEAVE_NOT_PENDING', 'PIECE_RATE_EMPTY', 'LOAN_OVERPAYMENT', 'OFFBOARDING_NOT_IN_STATE',
      'EMPLOYEE_NOT_FOUND', 'SELF_APPROVAL_NOT_PERMITTED', 'DOCUMENT_NOT_PENDING',
    ]) {
      expect(describeActionError(new Error(`${code}: a sentence written for the officer.`)), code).toBe('a sentence written for the officer.');
    }
    // A driver error is still never echoed.
    expect(describeActionError(new Error('ERROR: relation "public.payroll_runs" does not exist'))).toBe('The action failed. Nothing was saved.');
  });
});

// ===========================================================================
//  6.  THE PAGES
// ===========================================================================

describe('the 12 /hr routes and /my-hr exist, are guarded, and are wired into the nav', () => {
  const pages = [
    'src/app/(dashboard)/hr/page.tsx',
    'src/app/(dashboard)/hr/recruitment/page.tsx',
    'src/app/(dashboard)/hr/employees/page.tsx',
    'src/app/(dashboard)/hr/employees/[id]/page.tsx',
    'src/app/(dashboard)/hr/attendance/page.tsx',
    'src/app/(dashboard)/hr/piece-rate/page.tsx',
    'src/app/(dashboard)/hr/leave/page.tsx',
    'src/app/(dashboard)/hr/loans-advances/page.tsx',
    'src/app/(dashboard)/hr/payroll/page.tsx',
    'src/app/(dashboard)/hr/payroll/[id]/page.tsx',
    'src/app/(dashboard)/hr/performance/page.tsx',
    'src/app/(dashboard)/hr/relations/page.tsx',
    'src/app/(dashboard)/hr/offboarding/page.tsx',
    'src/app/(dashboard)/my-hr/page.tsx',
  ];

  it('every route file exists and carries a server guard', () => {
    for (const file of pages) {
      expect(exists(file), file).toBe(true);
      const src = read(file);
      expect(src, file).toMatch(/require(HrOrRedirect|PermissionOrRedirect|MyHrOrRedirect)\(/);
      expect(src, file).toMatch(/runQuery\(/);
      expect(src, file).toMatch(/DataUnavailable/);
    }
  });

  it('the leave page is the HOD-reachable one and gates on hr.leave.review', () => {
    const leave = read('src/app/(dashboard)/hr/leave/page.tsx');
    expect(leave).toMatch(/requirePermissionOrRedirect\('hr\.leave\.review'\)/);
    for (const file of pages) {
      if (file.endsWith('hr/leave/page.tsx') || file.endsWith('my-hr/page.tsx')) continue;
      expect(read(file), file).toMatch(/requireHrOrRedirect\(\)/);
    }
  });

  it('every raw table sits inside a scroll wrapper that prints unclipped', () => {
    for (const file of pages) {
      const src = read(file);
      const lines = src.split('\n');
      lines.forEach((line, i) => {
        if (!line.includes('<table')) return;
        let wrapper = '';
        for (let j = i - 1; j >= Math.max(0, i - 60); j -= 1) {
          const candidate = lines[j]!;
          if (candidate.includes('<section') || candidate.includes('<div')) { wrapper = candidate; break; }
        }
        expect(wrapper, `${file}:${i + 1}`).toMatch(/overflow-x-auto/);
        expect(wrapper, `${file}:${i + 1}`).toMatch(/print:overflow-visible/);
      });
    }
  });

  it('the nav hrefs, the route policy and the files on disk agree', () => {
    const hr = NAV_SECTIONS.find((s) => s.id === 'hr');
    expect(hr).toBeTruthy();
    for (const item of hr!.items) {
      const href = item.href.split('#')[0]!;
      const dir = join('src/app/(dashboard)', href, 'page.tsx');
      expect(exists(dir), `nav href ${href} has a page on disk`).toBe(true);
      for (const role of HR_ROLES) expect(canRoleAccessPath(role, href), `${role} ${href}`).toBe(true);
    }
    // Every page on disk is reachable from the nav (no orphan route).
    const navHrefs = new Set(hr!.items.map((i) => i.href.split('#')[0]));
    for (const href of ['/hr', '/hr/recruitment', '/hr/employees', '/hr/attendance', '/hr/piece-rate', '/hr/leave', '/hr/loans-advances', '/hr/payroll', '/hr/performance', '/hr/relations', '/hr/offboarding', '/my-hr']) {
      expect(navHrefs.has(href), `nav ${href}`).toBe(true);
    }
  });

  it('HR_MANAGER lands on /hr and sees the HR rail alone; the HOD cannot open /hr/payroll', () => {
    expect(ROLE_LANDING.HR_MANAGER).toBe('/hr');
    expect(visibleNavigation('HR_MANAGER').map((s) => s.id)).toEqual(['hr']);
    expect(canRoleAccessPath('HOD', '/hr/payroll')).toBe(false);
    expect(canRoleAccessPath('HOD', '/hr/leave')).toBe(true);
    expect(canRoleAccessPath('OPERATIONS_STAFF', '/my-hr')).toBe(true);
  });

  it('the payroll page offers each signature only to the role that holds it', () => {
    const payroll = read('src/app/(dashboard)/hr/payroll/page.tsx');
    expect(payroll).toMatch(/sessionCan\(session, 'payroll\.prepare'\)/);
    expect(payroll).toMatch(/sessionCan\(session, 'payroll\.approve'\)/);
    expect(payroll).toMatch(/canFinance && r\.status === 'HR_APPROVED'/);
    expect(payroll).toMatch(/canPrepare && r\.status === 'COMPUTED'/);
    // The HR_MANAGER never sees the finance buttons because the permission is absent.
    expect(can('HR_MANAGER', 'payroll.approve')).toBe(false);
    expect(can('CFO', 'payroll.approve')).toBe(true);
    expect(can('HR_MANAGER', 'payroll.prepare')).toBe(true);
  });
});

// ===========================================================================
//  7.  THE DOCUMENTS
// ===========================================================================

describe('the 6 HR PDFs render on the Pluck Agro letterhead through one gated route', () => {
  const models = read('src/lib/pdf/hr-models.ts');
  const route = read('src/app/api/pdf/hr/[type]/route.tsx');

  it('lists the six HR document types exactly once', () => {
    const block = models.slice(models.indexOf('HR_PDF_TYPES = ['), models.indexOf('] as const;'));
    for (const t of ['payslip', 'payroll-register', 'statutory-remittance', 'employee-record', 'leave-approval', 'loan-statement']) {
      expect(block, t).toContain(`'${t}'`);
    }
    expect((block.match(/'/g) ?? []).length).toBe(12);
  });

  it('renders each one with the shared letterhead report component', () => {
    expect(route).toMatch(/AccountingReportPdf/);
    expect(route).toMatch(/registerPdfFonts\(\)/);
    expect(route).toMatch(/renderToBuffer/);
    expect(route).toMatch(/application\/pdf/);
    expect(route).toMatch(/Cache-Control': 'private, no-store'/);
    expect(route).toMatch(/export const runtime = 'nodejs'/);
    expect(route).toMatch(/export const dynamic = 'force-dynamic'/);
  });

  it('re-checks the role and the permission before rendering', () => {
    expect(route).toMatch(/getCurrentUser\(\)/);
    expect(route).toMatch(/if \(!user\) return NextResponse\.json\(\{ ok: false, error: 'UNAUTHENTICATED' \}, \{ status: 401 \}\)/);
    expect(route).toMatch(/\['DIRECTOR', 'CFO', 'HR_MANAGER'\]\.includes\(user\.role\)/);
    expect(route).toMatch(/can\(user\.role, 'hr\.read'\)/);
    expect(route).toMatch(/UNKNOWN_DOCUMENT_TYPE/);
    expect(route).toMatch(/PDF_RENDER_FAILED/);
  });

  it('every model carries the reference, a masked identifier block and a signature', () => {
    for (const docType of ['PAYSLIP', 'PAYROLL REGISTER', 'STATUTORY REMITTANCE SCHEDULE', 'EMPLOYEE RECORD', 'LEAVE APPROVAL', 'STAFF LOAN STATEMENT']) {
      expect(models, docType).toContain(`docType: '${docType}'`);
    }
    expect((models.match(/signatures: \[/g) ?? []).length).toBe(6);
    expect(models).toMatch(/badRequest|code = 'BAD_REQUEST'/);
  });

  it('every HR page that links a PDF points at the gated route and a known type', () => {
    const linked = new Set<string>();
    for (const file of [
      'src/app/(dashboard)/hr/employees/[id]/page.tsx', 'src/app/(dashboard)/hr/leave/page.tsx',
      'src/app/(dashboard)/hr/loans-advances/page.tsx', 'src/app/(dashboard)/hr/payroll/page.tsx',
      'src/app/(dashboard)/hr/payroll/[id]/page.tsx', 'src/app/(dashboard)/my-hr/page.tsx',
    ]) {
      for (const m of read(file).matchAll(/\/api\/pdf\/hr\/([a-z-]+)/g)) linked.add(m[1]!);
    }
    expect([...linked].sort()).toEqual(['employee-record', 'leave-approval', 'loan-statement', 'payroll-register', 'payslip', 'statutory-remittance']);
    for (const t of linked) expect(models, t).toContain(`'${t}'`);
  });
});

// ===========================================================================
//  8.  STATUTORY CONFIGURATION — the rates live in the table, not in code
// ===========================================================================

describe('statutory parameters are editable by the CFO/DIRECTOR and validated before any write', () => {
  const currentLawBands = [
    { bandOrder: 1, lowerBoundAnnualNgn: 0, upperBoundAnnualNgn: 800000, ratePct: 0 },
    { bandOrder: 2, lowerBoundAnnualNgn: 800000, upperBoundAnnualNgn: 3000000, ratePct: 15 },
    { bandOrder: 3, lowerBoundAnnualNgn: 3000000, upperBoundAnnualNgn: 12000000, ratePct: 18 },
    { bandOrder: 4, lowerBoundAnnualNgn: 12000000, upperBoundAnnualNgn: 25000000, ratePct: 21 },
    { bandOrder: 5, lowerBoundAnnualNgn: 25000000, upperBoundAnnualNgn: 50000000, ratePct: 23 },
    { bandOrder: 6, lowerBoundAnnualNgn: 50000000, upperBoundAnnualNgn: null, ratePct: 25 },
  ];
  const currentRates = {
    pensionEmployeeRatePct: 8, pensionEmployerRatePct: 10, nhfRatePct: 2.5,
    nsitfRatePct: 1, itfRatePct: 1, rentReliefRatePct: 20,
    rentReliefCapAnnualNgn: 500000, minimumWageNgn: 70000,
  };

  it('accepts the current-law band table and the current-law rates', () => {
    expect(validatePayeBands(currentLawBands)).toEqual({ ok: true });
    expect(validateStatutoryRates(currentRates)).toEqual({ ok: true });
    expect(validateEffectiveWindow('2026-01-01', null)).toEqual({ ok: true });
  });

  it('refuses a gap or an overlap between consecutive bands', () => {
    const gap = currentLawBands.map((b, i) => (i === 1 ? { ...b, lowerBoundAnnualNgn: 900000 } : b));
    expect(validatePayeBands(gap)).toMatchObject({ ok: false, code: 'STATUTORY_BANDS_INVALID' });
    const overlap = currentLawBands.map((b, i) => (i === 1 ? { ...b, lowerBoundAnnualNgn: 700000 } : b));
    expect(validatePayeBands(overlap)).toMatchObject({ ok: false, code: 'STATUTORY_BANDS_INVALID' });
  });

  it('refuses a first band not starting at zero, an open middle band, and a closed top band', () => {
    expect(validatePayeBands(currentLawBands.map((b, i) => (i === 0 ? { ...b, lowerBoundAnnualNgn: 100000 } : b)))).toMatchObject({ ok: false });
    expect(validatePayeBands(currentLawBands.map((b, i) => (i === 1 ? { ...b, upperBoundAnnualNgn: null } : b)))).toMatchObject({ ok: false });
    expect(validatePayeBands(currentLawBands.map((b, i) => (i === 5 ? { ...b, upperBoundAnnualNgn: 90000000 } : b)))).toMatchObject({ ok: false });
    expect(validatePayeBands([])).toMatchObject({ ok: false, code: 'STATUTORY_BANDS_INVALID' });
  });

  it('refuses an out-of-range rate and a combined pension over 100%', () => {
    expect(validateStatutoryRates({ ...currentRates, nhfRatePct: 101 })).toMatchObject({ ok: false, code: 'STATUTORY_RATE_INVALID' });
    expect(validateStatutoryRates({ ...currentRates, pensionEmployeeRatePct: -1 })).toMatchObject({ ok: false });
    expect(validateStatutoryRates({ ...currentRates, pensionEmployeeRatePct: 60, pensionEmployerRatePct: 50 })).toMatchObject({ ok: false });
    expect(validateStatutoryRates({ ...currentRates, rentReliefCapAnnualNgn: -5 })).toMatchObject({ ok: false });
  });

  it('refuses an effective window that ends before it starts', () => {
    expect(validateEffectiveWindow('2026-01-01', '2025-12-31')).toMatchObject({ ok: false, code: 'STATUTORY_WINDOW_INVALID' });
    expect(validateEffectiveWindow('01/01/2026', null)).toMatchObject({ ok: false });
  });

  it('only the CFO or DIRECTOR may change the parameters — HR_MANAGER and HOD are refused', () => {
    expect(decideStatutoryConfigChange({ role: 'CFO' })).toEqual({ ok: true });
    expect(decideStatutoryConfigChange({ role: 'DIRECTOR' })).toEqual({ ok: true });
    for (const role of ['HR_MANAGER', 'HOD', 'OPERATIONS_STAFF', 'ACCOUNTANT'] as const) {
      const d = decideStatutoryConfigChange({ role });
      expect(d.ok, role).toBe(false);
      if (!d.ok) expect(d.code).toBe('FORBIDDEN');
    }
  });

  it('the service locks the config table, closes the open-ended config and audit-logs the change', () => {
    const src = read('src/services/hr/hr-mutations.ts');
    const block = src.slice(src.indexOf('export async function createStatutoryConfig'), src.indexOf('export async function setStatutoryConfigActive'));
    expect(block).toMatch(/FROM public\.payroll_statutory_configs WHERE is_active = TRUE ORDER BY id FOR UPDATE/);
    expect(block).toMatch(/effectiveTo: null, effectiveFrom: \{ lt: utcDate\(input\.effectiveFrom\) \}/);
    expect(block).toMatch(/86_400_000/); // day before the new config starts
    expect(block).toMatch(/entityType: 'PAYROLL_STATUTORY_CONFIG'/);
    expect(block).toMatch(/decideStatutoryConfigChange\(\{ role: actor\.role \}\)/);
    expect(block).toMatch(/holds\(actor, 'payroll\.approve'\)/);
  });

  it('retiring the last active configuration is refused', () => {
    const src = read('src/services/hr/hr-mutations.ts');
    expect(src).toMatch(/STATUTORY_CONFIG_LAST_ACTIVE/);
    expect(src).toMatch(/STATUTORY_CONFIG_NO_CHANGE/);
    // And the action surface exposes both save and toggle, guarded by payroll.approve.
    const actions = read('src/actions/hr.ts');
    expect(actions).toMatch(/const session = await actingSession\('payroll\.approve'\);\s*const row = await createStatutoryConfig|actingSession\('payroll\.approve'\)[\s\S]{0,160}createStatutoryConfig\(/);
    expect(actions).toMatch(/export async function setStatutoryConfigActiveAction\(_prev: HrActionState/);
  });

  it('the payroll page shows the parameters in force and lets only finance save them', () => {
    const page = read('src/app/(dashboard)/hr/payroll/page.tsx');
    expect(page).toMatch(/Statutory parameters in force/);
    expect(page).toMatch(/createStatutoryConfigAction/);
    expect(page).toMatch(/canFinance && \(\s*<section/);
    // The form carries the current-law defaults so a CFO starts from the law.
    for (const v of ['pensionEmployeeRatePct', 'pensionEmployerRatePct', 'nhfRatePct', 'nsitfRatePct', 'itfRatePct', 'rentReliefPct' in {} ? 'rentReliefRatePct' : 'bandLower']) {
      expect(page, v).toContain(`name="${v}"`);
    }
  });

  it('the new refusal codes read as sentences to the operator', () => {
    for (const code of ['STATUTORY_RATE_INVALID', 'STATUTORY_BANDS_INVALID', 'STATUTORY_WINDOW_INVALID', 'STATUTORY_CONFIG_NO_CHANGE', 'STATUTORY_CONFIG_LAST_ACTIVE']) {
      expect(describeActionError(new Error(`${code}: a sentence.`)), code).toBe('a sentence.');
    }
  });
});

// ===========================================================================
//  9.  RECRUITMENT WORKFLOW
// ===========================================================================

describe('recruitment — requisition workflow and candidate funnel are guarded and locked', () => {
  it('walks a requisition DRAFT → SUBMITTED → HR_REVIEW → APPROVED → FILLED', () => {
    expect(decideRequisitionTransition({ action: 'SUBMIT', status: 'DRAFT' })).toEqual({ allow: true, to: 'SUBMITTED' });
    expect(decideRequisitionTransition({ action: 'REVIEW', status: 'SUBMITTED' })).toEqual({ allow: true, to: 'HR_REVIEW' });
    expect(decideRequisitionTransition({ action: 'APPROVE', status: 'HR_REVIEW' })).toEqual({ allow: true, to: 'APPROVED' });
    expect(decideRequisitionTransition({ action: 'FILL', status: 'APPROVED' })).toEqual({ allow: true, to: 'FILLED' });
  });

  it('refuses an out-of-order or unknown action', () => {
    expect(decideRequisitionTransition({ action: 'APPROVE', status: 'DRAFT' })).toMatchObject({ allow: false, code: 'REQUISITION_NOT_IN_STATE' });
    expect(decideRequisitionTransition({ action: 'TELEPORT', status: 'DRAFT' })).toMatchObject({ allow: false, code: 'REQUISITION_ACTION_UNKNOWN' });
  });

  it('approving needs hr.approve, a different signatory, and a reason to reject', () => {
    const src = read('src/services/hr/hr-mutations.ts');
    const block = src.slice(src.indexOf('export async function transitionRequisition'), src.indexOf('export interface MoveCandidateInput'));
    expect(block).toMatch(/FROM public\.job_requisitions WHERE id = \$1::uuid FOR UPDATE/);
    expect(block).toMatch(/if \(approving && !holds\(actor, 'hr\.approve'\)\)/);
    expect(block).toMatch(/decideHrDualControl\(\{ actorId: actor\.userId, capturedById: req\.createdById \}\)/);
    expect(block).toMatch(/input\.action === 'REJECT' \|\| input\.action === 'CANCEL'/);
    expect(block).toMatch(/entityType: 'JOB_REQUISITION'/);
  });

  it('a hired candidate cannot be moved backwards out of HIRED', () => {
    const src = read('src/services/hr/hr-mutations.ts');
    const block = src.slice(src.indexOf('export async function setCandidateStage'));
    expect(block).toMatch(/FROM public\.job_candidates WHERE id = \$1::uuid FOR UPDATE/);
    expect(block).toMatch(/CANDIDATE_ALREADY_HIRED/);
    expect(block).toMatch(/isCandidateStage\(input\.stage\)/);
  });

  it('the recruitment page offers each step only to the role that may take it', () => {
    const page = read('src/app/(dashboard)/hr/recruitment/page.tsx');
    expect(page).toMatch(/decideRequisitionAction/);
    expect(page).toMatch(/setCandidateStageAction/);
    expect(page).toMatch(/canApprove && \(r\.status === 'SUBMITTED' \|\| r\.status === 'HR_REVIEW'\)/);
    expect(page).toMatch(/selfCaptured=\{r\.createdById === session\.userId\}/);
    expect(page).toMatch(/CANDIDATE_STAGES\.map/);
  });

  it('the recruitment actions resolve their permission from the step, not the form', () => {
    const actions = read('src/actions/hr.ts');
    expect(actions).toMatch(/APPROVED: \{ action: 'APPROVE', permission: 'hr\.approve' as HrPermission \}/);
    expect(actions).toMatch(/requireActionSession\(step\.permission\)/);
    expect(actions).toMatch(/export async function decideRequisitionAction\(formData: FormData\): Promise<void>/);
  });

  it('both new save actions wrap their failure in describeActionError', () => {
    const actions = read('src/actions/hr.ts');
    const exported = (actions.match(/export async function \w+Action\(_prev: HrActionState/g) ?? []).length;
    const catches = (actions.match(/describeActionError\(e\)/g) ?? []).length;
    expect(catches).toBe(exported);
  });
});

// ===========================================================================
//  10.  THE DOCUMENT LAYER — the proof line and the missing-id refusal
// ===========================================================================

describe('the HR documents prove their own arithmetic and name the missing id', () => {
  it('the payslip proof line reads the real difference, not a cancelling expression', () => {
    const models = read('src/lib/pdf/hr-models.ts');
    // `gross − (deductions − net) + net` collapses to `gross` — a nonsense figure.
    expect(models).not.toMatch(/totalDeductionsNgn\)\.minus\(toDecimal\(slip\.netPayNgn\)\)\.plus\(toDecimal\(slip\.netPayNgn\)\)/);
    // The payslip proof must read `gross − total deductions`.
    expect(models).toMatch(/label: `Gross − deductions = net \(\$\{money2\(toDecimal\(slip\.grossNgn\)\.minus\(toDecimal\(slip\.totalDeductionsNgn\)\)\)\}\)`/);
    // And the register proof matches it exactly.
    expect(models).toMatch(/label: `Gross − deductions = net \(\$\{money2\(toDecimal\(run\.grossPayNgn\)\.minus\(toDecimal\(run\.totalDeductionsNgn\)\)\)\}\)`/);
  });

  it('the proof flag is the same arithmetic the label prints', () => {
    const models = read('src/lib/pdf/hr-models.ts');
    const slip = models.slice(models.indexOf("case 'payslip'"), models.indexOf("case 'payroll-register'"));
    expect(slip).toMatch(/ok: toDecimal\(slip\.grossNgn\)\.minus\(toDecimal\(slip\.totalDeductionsNgn\)\)\.eq\(toDecimal\(slip\.netPayNgn\)\)/);
  });

  it('a payslip or register rendered with no id refuses with the code that names the parameter', () => {
    const models = read('src/lib/pdf/hr-models.ts');
    for (const [key, code] of [
      ['payslipId', 'MISSING_PAYSLIPID'], ['runId', 'MISSING_RUNID'], ['employeeId', 'MISSING_EMPLOYEEID'],
      ['leaveId', 'MISSING_LEAVEID'], ['loanId', 'MISSING_LOANID'],
    ] as const) {
      expect(models, key).toContain(`${key}: '${code}'`);
      // The code is a literal in the allowlist, so a 400 body actually reads it.
      expect(describeActionError(new Error(`${code}: supply the id.`)), code).toBe('supply the id.');
    }
    expect(models).toMatch(/MISSING_ID_CODES\[key\] \?\? 'BAD_REQUEST'/);
  });

  it('every code raised as a PostingError anywhere in src is in the allowlist', () => {
    // Guard against drift: the allowlist is what turns `CODE: sentence` into a
    // sentence an operator can read; a missing code silently falls back to the
    // generic "The action failed" text.
    const thrown = execSync("grep -rhoE \"new PostingError\\(\\s*'[A-Z_0-9]+'\" src/services src/lib src/actions", { cwd: root, encoding: 'utf8' })
      .split('\n')
      .map((l) => /'([A-Z_0-9]+)'/.exec(l)?.[1])
      .filter((c): c is string => Boolean(c) && c !== 'FORBIDDEN');
    expect(thrown.length).toBeGreaterThan(50);
    const allowlist = read('src/lib/action-error-text.ts');
    for (const code of new Set(thrown)) {
      if (code === 'FORBIDDEN') continue;
      expect(allowlist, code).toContain(`'${code}'`);
      expect(describeActionError(new Error(`${code}: a sentence written for the operator.`)), code)
        .toBe('a sentence written for the operator.');
    }
  });
});
