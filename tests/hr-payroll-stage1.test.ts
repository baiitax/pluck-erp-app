/**
 * ============================================================================
 *  HR / PIECE-RATE / STATUTORY PAYROLL — STAGE 1 GATES
 *  ---------------------------------------------------------------------------
 *  Pins the foundation the rest of the HR portal is built on:
 *
 *    1. THE SCHEMA — 0026 exists, is additive-only, carries the CHECK
 *       constraints the spec names, and attaches the open-fiscal-period
 *       trigger to payroll_runs / piece_rate_work_sheets /
 *       staff_loan_repayments / payroll_statutory_remittances.
 *    2. THE ROLE — HR_MANAGER is in the Role enum, holds the HR permissions
 *       and CANNOT hold payroll.approve / accounting.* / po.approve /
 *       instructions.*.
 *    3. THE ROUTE POLICY — /hr/* is DIRECTOR/CFO/HR_MANAGER (+ HOD on
 *       /hr/leave), /my-hr is reachable by every signed-in role.
 *    4. THE GOLDEN ARITHMETIC — PAYE bands, pension, NHF, NSITF/ITF, rent
 *       relief, net pay and employer cost to the kobo.
 *    5. THE BRIDGE — the bucket→GL map is closed and the bridge never writes
 *       to `expenses`.
 *    6. THE MIGRATION SQL — statement-split safe for `apply-migration.ts`.
 * ============================================================================
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ROLES, can, ROLE_LABEL, type Permission, type Role } from '@/lib/rbac';
import { canRoleAccessPath, ROLE_LANDING, HR_ROLES } from '@/lib/route-access';
import { NAV_SECTIONS, visibleNavigation } from '@/lib/nav';
import { computePayeAnnual, computePayeMonthly, computePayslip, type StatutoryConfigInput } from '@/services/hr/payroll-calculator';
import { BUCKET_GL_CODE, bucketGlCode, HR_GL, REF_FAMILY } from '@/services/hr/hr-codes';
import { splitSqlStatements } from '../scripts/split-sql';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const migration = read('prisma/migrations/0026_hr_payroll_portal/migration.sql');
const schema = read('prisma/schema.prisma');

// ----------------------------------------------------------------------------
//  The statutory config the migration seeds — mirrored here so the golden
//  figures test the SAME numbers the database will hold.
// ----------------------------------------------------------------------------
const SEEDED_CONFIG: StatutoryConfigInput = {
  id: 'golden',
  name: 'Nigeria Tax Act 2025 — effective 01 Jan 2026',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  pensionEmployeeRatePct: 8,
  pensionEmployerRatePct: 10,
  nhfRatePct: 2.5,
  nsitfRatePct: 1,
  itfRatePct: 1,
  rentReliefRatePct: 20,
  rentReliefCapAnnualNgn: 500000,
  minimumWageNgn: 70000,
  bands: [
    { bandOrder: 1, lowerBoundAnnualNgn: 0, upperBoundAnnualNgn: 800000, ratePct: 0 },
    { bandOrder: 2, lowerBoundAnnualNgn: 800000, upperBoundAnnualNgn: 3000000, ratePct: 15 },
    { bandOrder: 3, lowerBoundAnnualNgn: 3000000, upperBoundAnnualNgn: 12000000, ratePct: 18 },
    { bandOrder: 4, lowerBoundAnnualNgn: 12000000, upperBoundAnnualNgn: 25000000, ratePct: 21 },
    { bandOrder: 5, lowerBoundAnnualNgn: 25000000, upperBoundAnnualNgn: 50000000, ratePct: 23 },
    { bandOrder: 6, lowerBoundAnnualNgn: 50000000, upperBoundAnnualNgn: null, ratePct: 25 },
  ],
};

describe('0026 migration — additive integrity for the HR payroll portal', () => {
  it('exists, is additive-only and never drops an existing object', () => {
    expect(migration.length).toBeGreaterThan(4000);
    expect(migration).toMatch(/ADDITIVE ONLY/i);
    // No destructive DDL.
    expect(migration).not.toMatch(/\bDROP TABLE\b/i);
    expect(migration).not.toMatch(/\bDROP COLUMN\b/i);
    expect(migration).not.toMatch(/\bTRUNCATE\b/i);
    expect(migration).not.toMatch(/\bDELETE FROM\b/i);
  });

  it('adds HR_MANAGER to the Role enum the same way FARM_MANAGER and ACCOUNTANT were added', () => {
    expect(migration).toMatch(/ALTER TYPE "Role" ADD VALUE 'HR_MANAGER'/);
    expect(migration).toContain('pg_enum');
    expect(schema).toMatch(/enum Role \{[^}]*HR_MANAGER[^}]*\}/s);
  });

  it('creates every enum the spec names', () => {
    for (const e of [
      'EmploymentType', 'EmploymentStatus', 'LaborCostBucket', 'RequisitionStatus',
      'CandidateStage', 'AttendanceStatus', 'PieceRateTaskType', 'LeaveRequestStatus',
      'LoanOrAdvanceType', 'StaffLoanStatus', 'PayrollRunStatus', 'PaymentChannel',
      'DisciplinaryStatus', 'OffboardingReason', 'OffboardingStatus', 'StatutoryRemittanceType',
    ]) {
      expect(migration, `enum ${e}`).toContain(`CREATE TYPE "${e}" AS ENUM`);
      expect(schema, `schema enum ${e}`).toContain(`enum ${e} {`);
    }
  });

  it('makes Employee.userId nullable — casual workers have no login', () => {
    // In the SQL, user_id has no NOT NULL.
    expect(migration).toMatch(/CREATE TABLE IF NOT EXISTS public\.employees \(\s*\n\s*id uuid NOT NULL[^;]*user_id uuid,/s);
    expect(migration).not.toMatch(/user_id uuid NOT NULL/);
    expect(schema).toMatch(/userId\s+String\?\s+@unique @map\("user_id"\)/);
  });

  it('attaches the three CHECK-constrained money tables the spec names', () => {
    // payslips — gross = sum of earnings; deductions = sum; net = gross − deductions
    expect(migration).toMatch(/chk_payslip_gross CHECK \(\s*gross_ngn = basic_ngn \+ housing_ngn \+ transport_ngn \+ other_allowances_ngn \+ overtime_ngn \+ piece_rate_ngn\s*\)/s);
    expect(migration).toMatch(/chk_payslip_deductions CHECK \(\s*total_deductions_ngn = paye_ngn \+ pension_employee_ngn \+ nhf_ngn \+ loan_repayment_ngn \+ other_deductions_ngn\s*\)/s);
    expect(migration).toMatch(/chk_payslip_net CHECK \(net_pay_ngn = gross_ngn - total_deductions_ngn\)/);
    // staff_loans — principal > 0, outstanding ≤ principal
    expect(migration).toMatch(/chk_staff_loan_principal CHECK \(principal_ngn > 0\)/);
    expect(migration).toMatch(/chk_staff_loan_outstanding CHECK \(outstanding_ngn <= principal_ngn\)/);
    expect(migration).toMatch(/chk_staff_loan_repaid_le_principal CHECK \(amount_repaid_ngn <= principal_ngn\)/);
    // piece_rate_work_sheets — non-negative and approver present when APPROVED
    expect(migration).toMatch(/chk_piece_rate_sheet_nonneg CHECK \(total_units >= 0 AND total_amount_ngn >= 0\)/);
    expect(migration).toMatch(/chk_piece_rate_sheet_approver CHECK/);
    expect(migration).toMatch(/chk_piece_rate_sheet_maker_checker CHECK/);
  });

  it('enforces maker-checker at the database layer for the money signatures', () => {
    expect(migration).toMatch(/chk_payroll_run_maker_checker CHECK \(\s*\(finance_approved_by_id IS NULL OR finance_approved_by_id <> created_by_id\)\s*AND \(finance_approved_by_id IS NULL OR hr_approved_by_id IS NULL OR finance_approved_by_id <> hr_approved_by_id\)\s*\)/s);
    expect(migration).toMatch(/chk_staff_loan_maker_checker CHECK \(\s*\(finance_approved_by_id IS NULL OR finance_approved_by_id <> created_by_id\)\s*AND \(finance_approved_by_id IS NULL OR approved_by_id IS NULL OR finance_approved_by_id <> approved_by_id\)\s*\)/s);
    expect(migration).toMatch(/chk_offboarding_maker_checker CHECK \(\s*finance_approved_by_id IS NULL OR finance_approved_by_id <> created_by_id\s*\)/s);
  });

  it('attaches the existing open-fiscal-period trigger to the four dated HR tables', () => {
    for (const [table, col] of [
      ['payroll_runs', 'period_start'],
      ['piece_rate_work_sheets', 'work_date'],
      ['staff_loan_repayments', 'repayment_date'],
      ['payroll_statutory_remittances', 'due_date'],
    ] as const) {
      expect(migration, `${table} trigger`).toContain(`trg_${table}_open_period`);
      expect(migration, `${table} args`).toContain(`EXECUTE FUNCTION public.enforce_open_fiscal_period('${col}', 'ANY')`);
    }
    // It must reuse 0021's function, not define a second one.
    expect(migration).not.toContain('CREATE OR REPLACE FUNCTION public.enforce_open_fiscal_period');
  });

  it('seeds the HR GL block (1340/2330/2340/2350/2360/6110/6230)', () => {
    for (const code of ['1340', '2330', '2340', '2350', '2360', '6110', '6230']) {
      expect(migration, `GL ${code}`).toContain(`'${code}',`);
    }
    // Control accounts are marked and locked like the rest of the chart.
    expect(migration).toMatch(/UPDATE public\.gl_accounts SET is_control_account = TRUE, is_system_locked = TRUE\s+WHERE account_code = '1340'/);
  });

  it('seeds the current-law PAYE bands once, guarded by a no-op when a config exists', () => {
    expect(migration).toMatch(/IF EXISTS \(SELECT 1 FROM public\.payroll_statutory_configs\) THEN\s+RETURN;/);
    expect(migration).toContain('Nigeria Tax Act 2025');
    // First ₦800,000 exempt; top band 25% above ₦50,000,000.
    expect(migration).toMatch(/1, 0\.00,\s+800000\.00,\s+0\.00/);
    expect(migration).toMatch(/6, 50000000\.00,\s+NULL,\s+25\.00/);
    expect(migration).toContain('pension_employee_rate_pct');
    expect(migration).toContain('8.00, 10.00');
    expect(migration).toContain('2.50, 1.00, 1.00');
  });

  it('turns on RLS for every salary-bearing table and revokes anon', () => {
    for (const t of ['employees', 'payslips', 'payroll_runs', 'staff_loans', 'payroll_statutory_configs', 'offboarding_cases']) {
      expect(migration, `RLS ${t}`).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);
    }
    expect(migration).toMatch(/REVOKE ALL ON public\.%I FROM anon, authenticated/);
  });

  it('splits into statements the applier can execute one at a time', () => {
    const statements = splitSqlStatements(migration);
    expect(statements.length).toBeGreaterThan(40);
    // $$-quoted PL/pgSQL bodies must stay whole (a naive split(';') would break them).
    const withBody = statements.filter((s) => /\$\$/.test(s));
    expect(withBody.length).toBeGreaterThan(0);
    for (const s of withBody) expect(s.trim().length).toBeGreaterThan(20);
    // No empty statements.
    expect(statements.filter((s) => s.trim().length === 0)).toHaveLength(0);
  });

  it('keeps the Naira precision rules (money 2dp, rates 4dp, zero float)', () => {
    // No float/double anywhere in the HR schema block.
    const hrBlock = schema.slice(schema.indexOf('model Employee {'));
    expect(hrBlock).not.toMatch(/\bFloat\b/);
    expect(hrBlock).not.toMatch(/\bDouble\b/);
  });
});

describe('HR role — HR_MANAGER is the people desk, never a money signatory', () => {
  it('is in the Role union, the ROLES array and ROLE_LABEL', () => {
    expect(ROLES).toContain('HR_MANAGER');
    expect(ROLE_LABEL.HR_MANAGER).toBe('HR Manager');
    expect(ROLE_LANDING.HR_MANAGER).toBe('/hr');
  });

  it('holds hr.read / hr.capture / hr.approve / hr.leave.review / payroll.prepare', () => {
    for (const p of ['hr.read', 'hr.capture', 'hr.approve', 'hr.leave.review', 'payroll.prepare'] as const) {
      expect(can('HR_MANAGER', p), p).toBe(true);
    }
  });

  it('CANNOT hold payroll.approve — only CFO and DIRECTOR can release money', () => {
    expect(can('HR_MANAGER', 'payroll.approve')).toBe(false);
    for (const role of ['CFO', 'DIRECTOR'] as const) expect(can(role, 'payroll.approve')).toBe(true);
    for (const role of ['ACCOUNTANT', 'HOD', 'OPERATIONS_STAFF', 'FARM_MANAGER'] as const) {
      expect(can(role, 'payroll.approve'), role).toBe(false);
    }
  });

  it('is barred from the accounting suite, export PO approvals and treasury mandates', () => {
    for (const p of ['accounting.read', 'accounting.capture', 'accounting.approve', 'po.approve', 'instructions.create', 'instructions.approve', 'banks.write', 'payments.capture'] as const) {
      expect(can('HR_MANAGER', p), p).toBe(false);
    }
  });

  it('the spec is the only list of every role that can see a payroll slip', () => {
    // `hr.read` is held by DIRECTOR, CFO, HR_MANAGER — nobody else.
    const holders = ROLES.filter((r) => can(r, 'hr.read'));
    expect(holders.sort()).toEqual(['CFO', 'DIRECTOR', 'HR_MANAGER']);
  });
});

describe('/hr/* route policy and /my-hr; HOD reaches the leave queue only', () => {
  it('opens the HR suite to DIRECTOR, CFO and HR_MANAGER', () => {
    for (const role of ['DIRECTOR', 'CFO', 'HR_MANAGER'] as const) {
      expect(HR_ROLES).toContain(role);
      for (const path of ['/hr', '/hr/employees', '/hr/payroll', '/hr/payroll/abc', '/hr/loans-advances', '/hr/offboarding']) {
        expect(canRoleAccessPath(role, path), `${role} ${path}`).toBe(true);
      }
    }
  });

  it('gives the HOD the leave queue and nothing else under /hr', () => {
    expect(canRoleAccessPath('HOD', '/hr/leave')).toBe(true);
    expect(canRoleAccessPath('HOD', '/hr/leave/LVE-2026-0001')).toBe(true);
    for (const path of ['/hr', '/hr/employees', '/hr/payroll', '/hr/loans-advances', '/hr/piece-rate', '/hr/offboarding']) {
      expect(canRoleAccessPath('HOD', path), `HOD ${path}`).toBe(false);
    }
  });

  it('closes /hr/* to floor staff, farm managers and accountants', () => {
    for (const role of ['OPERATIONS_STAFF', 'FARM_MANAGER', 'ACCOUNTANT'] as const) {
      expect(canRoleAccessPath(role, '/hr'), role).toBe(false);
      expect(canRoleAccessPath(role, '/hr/payroll'), role).toBe(false);
    }
  });

  it('makes /my-hr reachable by every signed-in role (self-service only)', () => {
    for (const role of ROLES) {
      expect(canRoleAccessPath(role, '/my-hr'), role).toBe(true);
    }
  });

  it('the HR rail section exists with every page the spec lists', () => {
    const hr = NAV_SECTIONS.find((s) => s.id === 'hr');
    expect(hr, 'hr nav section').toBeTruthy();
    const hrefs = hr!.items.map((i) => i.href);
    for (const href of [
      '/hr', '/hr/recruitment', '/hr/employees', '/hr/attendance', '/hr/piece-rate',
      '/hr/leave', '/hr/loans-advances', '/hr/payroll', '/hr/performance', '/hr/relations', '/hr/offboarding', '/my-hr',
    ]) {
      expect(hrefs, `nav ${href}`).toContain(href);
    }
  });

  it('the HR_MANAGER sidebar is the HR section alone, as the ACCOUNTANT is accounting-alone', () => {
    expect(visibleNavigation('HR_MANAGER').map((s) => s.id)).toEqual(['hr']);
    expect(visibleNavigation('ACCOUNTANT').map((s) => s.id)).toEqual(['accounting']);
    // FARM_MANAGER still sees only the farm section (unchanged by 0026)
    expect(visibleNavigation('FARM_MANAGER').map((s) => s.id)).toEqual(['farm']);
  });

  it('every nav link for HR_MANAGER passes the route policy', () => {
    for (const item of visibleNavigation('HR_MANAGER').flatMap((s) => s.items)) {
      expect(canRoleAccessPath('HR_MANAGER', item.href.split('#')[0]!), item.href).toBe(true);
    }
  });
});

describe('golden payroll arithmetic — Nigeria Tax Act 2025 (seeded config)', () => {
  it('the first ₦800,000 per annum is exempt', () => {
    expect(computePayeAnnual(800000, SEEDED_CONFIG.bands).payeAnnual.toFixed(2)).toBe('0.00');
    expect(computePayeAnnual(400000, SEEDED_CONFIG.bands).payeAnnual.toFixed(2)).toBe('0.00');
  });

  it('applies the 15% band on the next ₦2.2m', () => {
    // ₦1,200,000 taxable − ₦800,000 exempt = ₦400,000 @ 15% = ₦60,000
    expect(computePayeAnnual(1200000, SEEDED_CONFIG.bands).payeAnnual.toFixed(2)).toBe('60000.00');
  });

  it('applies the 18% band above ₦3m', () => {
    // 2.2m @ 15% = 330,000 + 2.0m @ 18% = 360,000 → 690,000
    expect(computePayeAnnual(5000000, SEEDED_CONFIG.bands).payeAnnual.toFixed(2)).toBe('690000.00');
  });

  it('applies the 25% top band above ₦50m', () => {
    // 2.2m@15=330,000 + 9m@18=1,620,000 + 13m@21=2,730,000 + 25m@23=5,750,000 + 10m@25=2,500,000
    // = 12,930,000
    expect(computePayeAnnual(60000000, SEEDED_CONFIG.bands).payeAnnual.toFixed(2)).toBe('12930000.00');
  });

  it('monthly PAYE annualises the monthly figure, taxes it, then divides back by 12', () => {
    // ₦500,000/month → ₦6,000,000/year:
    //   2.2m @ 15% = 330,000 + 3.0m @ 18% = 540,000 → 870,000/year → 72,500/month
    const m = computePayeMonthly(500000, SEEDED_CONFIG.bands);
    expect(m.payeAnnual.toFixed(2)).toBe('870000.00');
    expect(m.payeMonthly.toFixed(2)).toBe('72500.00');
  });

  it('the full payslip for a ₦570,000 gross salary lands on the pinned figures', () => {
    const c = computePayslip({
      basicNgn: 400000, housingNgn: 100000, transportNgn: 50000, otherAllowancesNgn: 20000,
      overtimeNgn: 0, pieceRateNgn: 0, loanRepaymentNgn: 30000, otherDeductionsNgn: 5000,
      pensionApplies: true, nhfApplies: true,
    }, SEEDED_CONFIG);

    expect(c.gross.toFixed(2)).toBe('570000.00');
    expect(c.qualifyingEmolument.toFixed(2)).toBe('550000.00');
    // pension 8% / 10% on (basic+housing+transport) = 550,000
    expect(c.pensionEmployee.toFixed(2)).toBe('44000.00');
    expect(c.pensionEmployer.toFixed(2)).toBe('55000.00');
    // NHF 2.5% of basic = 400,000
    expect(c.nhf.toFixed(2)).toBe('10000.00');
    // NSITF / ITF 1% of gross
    expect(c.nsitf.toFixed(2)).toBe('5700.00');
    expect(c.itf.toFixed(2)).toBe('5700.00');
    // rent relief: min(20% × 4.8m = 960,000, cap 500,000) = 500,000
    expect(c.rentReliefAnnual.toFixed(2)).toBe('500000.00');
    // monthly taxable = 570,000 − 44,000 − 10,000 = 516,000
    expect(c.taxableMonthly.toFixed(2)).toBe('516000.00');
    // annual taxable after relief = 516,000×12 − 500,000 = 5,692,000
    //   2.2m@15 = 330,000 + (5,692,000−3m=2,692,000)@18 = 484,560 → 814,560 p.a. → 67,880 p.m.
    expect(c.paye.toFixed(2)).toBe('67880.00');
    expect(c.payeAnnual.toFixed(2)).toBe('814560.00');
    // total deductions = 67,880 + 44,000 + 10,000 + 30,000 + 5,000 = 156,880
    expect(c.totalDeductions.toFixed(2)).toBe('156880.00');
    expect(c.netPay.toFixed(2)).toBe('413120.00');
    // employer cost = 570,000 + 55,000 + 5,700 + 5,700 = 636,400
    expect(c.employerCost.toFixed(2)).toBe('636400.00');
  });

  it('satisfies the payslip CHECK invariants for every computed slip', () => {
    const c = computePayslip({
      basicNgn: 250000, housingNgn: 60000, transportNgn: 30000, otherAllowancesNgn: 10000,
      overtimeNgn: 12500, pieceRateNgn: 18500, loanRepaymentNgn: 15000, otherDeductionsNgn: 0,
      pensionApplies: true, nhfApplies: true,
    }, SEEDED_CONFIG);
    // chk_payslip_gross
    expect(c.gross.eq(c.basic.plus(c.housing).plus(c.transport).plus(c.otherAllowances).plus(c.overtime).plus(c.pieceRate))).toBe(true);
    // chk_payslip_deductions
    expect(c.totalDeductions.eq(c.paye.plus(c.pensionEmployee).plus(c.nhf).plus(c.loanRepayment).plus(c.otherDeductions))).toBe(true);
    // chk_payslip_net
    expect(c.netPay.eq(c.gross.minus(c.totalDeductions))).toBe(true);
    // chk_payslip_taxable_le_gross
    expect(c.taxableMonthly.lte(c.gross)).toBe(true);
    // chk_payslip_employer_cost
    expect(c.employerCost.eq(c.gross.plus(c.pensionEmployer))).toBe(false); // employer cost also carries NSITF+ITF → >gross+pension
    // but the bridge still balances: employer cost = gross + employer pension + employer levies
    expect(c.employerCost.eq(c.gross.plus(c.pensionEmployer).plus(c.nsitf).plus(c.itf))).toBe(true);
  });

  it('exempts pension and NHF when the employee carries an exemption', () => {
    const c = computePayslip({
      basicNgn: 300000, housingNgn: 0, transportNgn: 0, otherAllowancesNgn: 0, overtimeNgn: 0, pieceRateNgn: 0,
      loanRepaymentNgn: 0, otherDeductionsNgn: 0, pensionApplies: false, nhfApplies: false,
    }, SEEDED_CONFIG);
    expect(c.pensionEmployee.toFixed(2)).toBe('0.00');
    expect(c.pensionEmployer.toFixed(2)).toBe('0.00');
    expect(c.nhf.toFixed(2)).toBe('0.00');
    expect(c.taxableMonthly.toFixed(2)).toBe('300000.00');
  });
});

describe('HR chart-of-accounts map is closed and the bridge never double-counts', () => {
  it('every LaborCostBucket has exactly one GL account, and the buckets cover the enum', () => {
    expect(Object.keys(BUCKET_GL_CODE).sort()).toEqual([
      'ADMINISTRATIVE', 'BIOLOGICAL_ASSET', 'DIRECT_FACTORY', 'EXPORT_LOGISTICS',
      'POULTRY_OPERATIONS', 'SELLING_DISTRIBUTION',
    ]);
    for (const code of Object.values(BUCKET_GL_CODE)) {
      expect(code).toMatch(/^\d{4}$/);
    }
  });

  it('resolves each bucket to the spec GL code', () => {
    expect(bucketGlCode('DIRECT_FACTORY')).toBe('5210');
    expect(bucketGlCode('EXPORT_LOGISTICS')).toBe('5120');
    expect(bucketGlCode('POULTRY_OPERATIONS')).toBe('5130');
    expect(bucketGlCode('BIOLOGICAL_ASSET')).toBe('5130');
    expect(bucketGlCode('ADMINISTRATIVE')).toBe('6110');
    expect(bucketGlCode('SELLING_DISTRIBUTION')).toBe('6230');
  });

  it('the statutory liability accounts and the loan receivable are the seeded codes', () => {
    expect(HR_GL.STAFF_LOANS_RECEIVABLE).toBe('1340');
    expect(HR_GL.PAYE_PAYABLE).toBe('2330');
    expect(HR_GL.PENSION_PAYABLE).toBe('2340');
    expect(HR_GL.NHF_PAYABLE).toBe('2350');
    expect(HR_GL.NSITF_ITF_PAYABLE).toBe('2360');
    expect(HR_GL.WAGES_CLEARING).toBe('2410');
  });

  it('the bridge module never touches the `expenses` table (labour cost posts once)', () => {
    const bridge = read('src/services/hr/hr-accounting-bridge.ts');
    expect(bridge).not.toMatch(/tx\.expense\b/);
    expect(bridge).not.toMatch(/from\(['"]expenses['"]\)/);
    // It posts through the one engine, keyed on a source type.
    expect(bridge).toMatch(/postAccountingJournal/);
    expect(bridge).toMatch(/sourceType: 'PAYROLL_RUN'/);
    expect(bridge).toMatch(/sourceType: 'PIECE_RATE_SHEET'/);
    expect(bridge).toMatch(/sourceType: 'STAFF_LOAN'/);
    expect(bridge).toMatch(/sourceType: 'STATUTORY_REMITTANCE'/);
  });

  it('ref families cover every HR document prefix the spec lists', () => {
    expect(REF_FAMILY.EMPLOYEE.prefix).toBe('EMP');
    expect(REF_FAMILY.REQUISITION.prefix).toBe('REQ');
    expect(REF_FAMILY.LEAVE.prefix).toBe('LVE');
    expect(REF_FAMILY.LOAN.prefix).toBe('LON');
    expect(REF_FAMILY.PIECE_RATE.prefix).toBe('PRC');
    expect(REF_FAMILY.PAYROLL.prefix).toBe('PAY');
    expect(REF_FAMILY.OFFBOARDING.prefix).toBe('EXT');
    // And the reference columns match the schema's @map names.
    for (const family of Object.values(REF_FAMILY)) {
      expect(schema).toContain(`@map("${family.column}")`);
      expect(schema).toContain(`@map("${family.table}")`);
    }
  });
});
