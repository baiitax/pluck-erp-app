/**
 * ============================================================================
 *  HR CODES — the payroll chart-of-accounts map and document prefixes
 *  ---------------------------------------------------------------------------
 *  One place for every GL code the HR / payroll engines touch and for the
 *  reference family each HR document draws its number from (`EMP-`, `REQ-`,
 *  `LVE-`, `LON-`, `PRC-`, `PAY-`, `EXT-`, `PSL-`, `REM-`, `LNR-`, `DSC-`).
 *
 *  `BUCKET_GL_CODE` is the single source of the IFRS labour-cost rule: every
 *  employee's cost is charged to EXACTLY ONE bucket account and never also
 *  recorded as a general `expenses` row, so payroll cannot double-count.
 * ============================================================================
 */

import type { BusinessDivision, LaborCostBucket } from '@/generated/prisma/enums';

/** The payroll chart-of-accounts block (0022 seed + 0026 migration). */
export const HR_GL = {
  /** 1340 — Staff Loans & Advances Receivable (asset, control account). */
  STAFF_LOANS_RECEIVABLE: '1340',
  /** 5120 — Freight & Export Logistics (existing, 0022). */
  EXPORT_LOGISTICS: '5120',
  /** 5130 — Poultry Feed / Vet / Amortization COGS (existing, 0016). */
  POULTRY_OPERATIONS: '5130',
  /** 5210 — Salaries & Wages (existing, 0022). */
  SALARIES_WAGES: '5210',
  /** 5310 — Depreciation Expense (existing, 0022; kept for the seed test). */
  DEPRECIATION: '5310',
  /** 6110 — Administrative Staff Costs (new, 0026). */
  ADMIN_STAFF_COSTS: '6110',
  /** 2330 — PAYE & Pension Payable (existing, 0022). */
  PAYE_PAYABLE: '2330',
  /** 2340 — Pension Payable — PFA (new, 0026). */
  PENSION_PAYABLE: '2340',
  /** 2350 — NHF Payable. */
  NHF_PAYABLE: '2350',
  /** 2360 — NSITF & ITF Payable. */
  NSITF_ITF_PAYABLE: '2360',
  /** 2410 — Accrued Expenses — the wages clearing account. */
  WAGES_CLEARING: '2410',
  /** 6230 — Selling, Distribution & Staff Welfare. */
  SELLING_WELFARE: '6230',
} as const;

/**
 * The six labour-cost buckets → one GL account each.
 *
 *   DIRECT_FACTORY       → 5210 Salaries & Wages
 *   EXPORT_LOGISTICS     → 5120 Freight & Export Logistics
 *   POULTRY_OPERATIONS   → 5130 Poultry Feed / Vet / Amortization COGS
 *   BIOLOGICAL_ASSET     → 5130 Poultry Feed / Vet / Amortization COGS
 *   ADMINISTRATIVE       → 6110 Administrative Staff Costs
 *   SELLING_DISTRIBUTION → 6230 Selling, Distribution & Staff Welfare
 *
 *  CLOSED map: `satisfies Record<LaborCostBucket, string>` forces the compiler
 *  to refuse any new bucket that has no account, so a future enum value can
 *  never fall through to a guess.
 */
export const BUCKET_GL_CODE = {
  DIRECT_FACTORY: HR_GL.SALARIES_WAGES,
  EXPORT_LOGISTICS: HR_GL.EXPORT_LOGISTICS,
  POULTRY_OPERATIONS: HR_GL.POULTRY_OPERATIONS,
  BIOLOGICAL_ASSET: HR_GL.POULTRY_OPERATIONS,
  ADMINISTRATIVE: HR_GL.ADMIN_STAFF_COSTS,
  SELLING_DISTRIBUTION: HR_GL.SELLING_WELFARE,
} as const satisfies Record<LaborCostBucket, string>;

/** Resolve a bucket to its single GL account. Throws on an unknown bucket. */
export function bucketGlCode(bucket: LaborCostBucket, _division?: BusinessDivision): string {
  const code = BUCKET_GL_CODE[bucket];
  if (!code) {
    throw new Error(`HR_BUCKET_UNKNOWN: labour cost bucket ${String(bucket)} has no GL account mapped.`);
  }
  return code;
}

/** Reference family metadata used by `allocateRef`. */
export const REF_FAMILY = {
  EMPLOYEE: { prefix: 'EMP', table: 'employees', column: 'employee_ref' },
  REQUISITION: { prefix: 'REQ', table: 'job_requisitions', column: 'requisition_ref' },
  CANDIDATE: { prefix: 'CND', table: 'job_candidates', column: 'candidate_ref' },
  LEAVE: { prefix: 'LVE', table: 'leave_requests', column: 'leave_ref' },
  LOAN: { prefix: 'LON', table: 'staff_loans', column: 'loan_ref' },
  LOAN_REPAYMENT: { prefix: 'LNR', table: 'staff_loan_repayments', column: 'repayment_ref' },
  PIECE_RATE: { prefix: 'PRC', table: 'piece_rate_work_sheets', column: 'sheet_ref' },
  PAYROLL: { prefix: 'PAY', table: 'payroll_runs', column: 'run_ref' },
  PAYSLIP: { prefix: 'PSL', table: 'payslips', column: 'payslip_ref' },
  REMITTANCE: { prefix: 'REM', table: 'payroll_statutory_remittances', column: 'remittance_ref' },
  OFFBOARDING: { prefix: 'EXT', table: 'offboarding_cases', column: 'offboarding_ref' },
  DISCIPLINARY: { prefix: 'DSC', table: 'disciplinary_cases', column: 'case_ref' },
} as const;

/** Timings in days — never hard-coded inline. */
export const HR_WINDOWS = {
  /** A payroll run's statutory remittances fall due this many days after period end. */
  REMITTANCE_DUE_DAYS: 10,
  /** How far back the statutory config lookup will search for an effective config. */
  STATUTORY_LOOKBACK_DAYS: 3650,
} as const;
