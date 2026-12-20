/**
 * ============================================================================
 *  PLUCK AGRO ALLIED LIMITED — RBAC SCAFFOLDING (PHASE 1)
 *  ---------------------------------------------------------------------------
 *  Role → permission matrix enforced at three layers:
 *    1. Server Components / Server Actions   -> `requirePermission(...)`
 *    2. Route handlers                       -> `hasPermission(role, perm)`
 *    3. UI (sidebar filtering, disabled CTA) -> `can(role, perm)`
 *
 *  This module is intentionally dependency-free and edge/Node compatible so
 *  it can be imported from middleware-adjacent code as well as Server
 *  Components. Session resolution lives in `src/lib/session.ts` (Phase 2),
 *  backed by `users.password_hash` and an HTTP-only signed cookie.
 * ============================================================================
 */

export type Role = 'DIRECTOR' | 'CFO' | 'ACCOUNTANT' | 'HOD' | 'OPERATIONS_STAFF' | 'FARM_MANAGER' | 'HR_MANAGER';

export const ROLES: readonly Role[] = [
  'DIRECTOR',
  'CFO',
  'ACCOUNTANT',
  'HOD',
  'OPERATIONS_STAFF',
  'FARM_MANAGER',
  'HR_MANAGER',
] as const;

export type Permission =
  // ---- Master data ----
  | 'master.read'
  | 'master.write'
  // ---- Procurement ----
  | 'stock.read'
  | 'stock.capture'
  | 'stock.approve'
  | 'advances.read'
  | 'advances.capture'
  | 'advances.approve'
  // ---- Factory ----
  | 'cleaning.read'
  | 'cleaning.capture'
  | 'cleaning.approve'
  | 'transfers.read'
  | 'transfers.capture'
  | 'reconciliation.read'
  | 'reconciliation.capture'
  | 'reconciliation.approve'
  // ---- Sales & export ----
  | 'po.read'
  | 'po.capture'
  | 'po.approve'
  | 'payments.read'
  | 'payments.capture'
  | 'dispatches.read'
  | 'dispatches.capture'
  | 'waste.read'
  | 'waste.capture'
  // ---- Treasury ----
  | 'banks.read'
  | 'banks.write'
  | 'fx.read'
  | 'fx.write'
  | 'instructions.read'
  | 'instructions.create'
  | 'instructions.approve'
  | 'imprest.read'
  | 'imprest.capture'
  | 'payables.read'
  | 'payables.write'
  | 'settlements.capture'
  | 'investments.read'
  | 'investments.write'
  | 'assets.read'
  | 'assets.write'
  | 'expenses.read'
  | 'expenses.capture'
  | 'expenses.approve'
  // ---- Reporting / admin ----
  | 'reports.view'
  | 'reports.export_audit'
  | 'reports.audit_view'
  | 'tickets.create'
  | 'tickets.approve'
  | 'customers.write'
  | 'suppliers.write'
  | 'master.write'
  | 'fx.approve'
  | 'users.manage'
  // ---- Poultry farm division ----
  // `farm.*` gates the eight `/farm/*` operational pages. They are held by
  // DIRECTOR, CFO and the dedicated FARM_MANAGER role only — the export-side
  // HOD and floor staff have no farm visibility at all.
  | 'farm.read'
  | 'farm.capture'
  | 'farm.approve'
  // Appointment / editing of a Farm Manager profile (site scope, expense
  // threshold, mortality alert %). DIRECTOR and CFO only.
  | 'farm.manage'
  // The consolidated farm-house financial pack at `/finance/farm-house`.
  // DIRECTOR and CFO only — the Farm Manager sees the operational pages,
  // never the group's financial statements.
  | 'farm.finance.view'
  // ---- Accounting module (company-wide GL, /accounting/*) ----
  // `accounting.read`  — view the books; every accounting role holds it.
  // `accounting.capture` — the maker: raise journals/bills/invoices/feeds.
  // `accounting.approve` — the checker: approve journals/bills, lock periods.
  | 'accounting.read'
  | 'accounting.capture'
  | 'accounting.approve'
  // ---- HR, piece-rate & statutory payroll (0026) ----
  // `hr.read`       — open the HR suite (employees, attendance, leave, …).
  // `hr.capture`    — the maker: raise requisitions, onboard an employee, log
  //                   attendance, draw a piece-rate gang sheet, file a leave
  //                   request, request a loan.
  // `hr.approve`    — HR sign-off: approve a requisition, sign a leave
  //                   request, HR_APPROVED on a payroll run.
  // `payroll.prepare` — build the monthly payroll register (compute the run).
  // `payroll.approve` — the FINANCE signature: FINANCE_APPROVED on a payroll
  //                   run, a piece-rate payout, a loan disbursement and a
  //                   terminal settlement. Held by CFO and DIRECTOR ONLY —
  //                   an HR_MANAGER can prepare but can never release money.
  // `hr.leave.review` — the HOD's review step on a team member's leave. The
  //                   HOD never sees salary; the leave queue is salary-free.
  | 'hr.read'
  | 'hr.capture'
  | 'hr.approve'
  | 'hr.leave.review'
  | 'payroll.prepare'
  | 'payroll.approve';

/**
 * Permission matrix.
 *
 *  DIRECTOR          — full trust: everything, including equity draws,
 *                      investments and user administration.
 *  CFO               — full financial authority: approves POs, expenses,
 *                      payables, instructions and reconciliations; manages
 *                      the chart of cost buckets. No user administration.
 *  HOD               — departmental data capture + first-level approval of
 *                      operational documents. Cannot touch treasury or
 *                      approve credit/capital documents.
 *  OPERATIONS_STAFF  — capture-only: weighbridge, cleaning logs, transfers,
 *                      dispatches, waste sales. Zero approval authority.
 */
const MATRIX: Record<Role, readonly Permission[]> = {
  DIRECTOR: [
    'master.read',
    'master.write',
    'stock.read',
    'stock.capture',
    'stock.approve',
    'advances.read',
    'advances.capture',
    'advances.approve',
    'cleaning.read',
    'cleaning.capture',
    'cleaning.approve',
    'transfers.read',
    'transfers.capture',
    'reconciliation.read',
    'reconciliation.capture',
    'reconciliation.approve',
    'po.read',
    'po.capture',
    'po.approve',
    'payments.read',
    'payments.capture',
    'dispatches.read',
    'dispatches.capture',
    'waste.read',
    'waste.capture',
    'banks.read',
    'banks.write',
    'fx.read',
    'fx.write',
    'instructions.read',
    'instructions.create',
    'instructions.approve',
    'imprest.read',
    'imprest.capture',
    'payables.read',
    'payables.write',
    'settlements.capture',
    'investments.read',
    'investments.write',
    'assets.read',
    'assets.write',
    'expenses.read',
    'expenses.capture',
    'expenses.approve',
    'reports.view',
    'reports.export_audit',
    'users.manage',
    'reports.audit_view',
    'tickets.create',
    'tickets.approve',
    'customers.write',
    'suppliers.write',
    'fx.approve',
    'farm.read',
    'farm.capture',
    'farm.approve',
    'farm.manage',
    'farm.finance.view',
    'accounting.read',
    'accounting.capture',
    'accounting.approve',
    'hr.read',
    'hr.capture',
    'hr.approve',
    'hr.leave.review',
    'payroll.prepare',
    'payroll.approve',
  ],
  CFO: [
    'master.read',
    'master.write',
    'stock.read',
    'stock.capture',
    'stock.approve',
    'advances.read',
    'advances.capture',
    'advances.approve',
    'cleaning.read',
    'cleaning.capture',
    'cleaning.approve',
    'transfers.read',
    'transfers.capture',
    'reconciliation.read',
    'reconciliation.capture',
    'reconciliation.approve',
    'po.read',
    'po.capture',
    'po.approve',
    'payments.read',
    'payments.capture',
    'dispatches.read',
    'dispatches.capture',
    'waste.read',
    'waste.capture',
    'banks.read',
    'banks.write',
    'fx.read',
    'fx.write',
    'instructions.read',
    'instructions.create',
    'instructions.approve',
    'imprest.read',
    'imprest.capture',
    'payables.read',
    'payables.write',
    'settlements.capture',
    'investments.read',
    'investments.write',
    'assets.read',
    'assets.write',
    'expenses.read',
    'expenses.capture',
    'expenses.approve',
    'reports.view',
    'reports.export_audit',
    'reports.audit_view',
    'tickets.create',
    'tickets.approve',
    'customers.write',
    'suppliers.write',
    'fx.approve',
    'farm.read',
    'farm.capture',
    'farm.approve',
    'farm.manage',
    'farm.finance.view',
    'accounting.read',
    'accounting.capture',
    'accounting.approve',
    'hr.read',
    'hr.capture',
    'hr.approve',
    'hr.leave.review',
    'payroll.prepare',
    'payroll.approve',
  ],
  ACCOUNTANT: [
    // The bookkeeper: the maker on every accounting sub-ledger, but not the
    // approver. `accounting.approve` is deliberately ABSENT — the maker-checker
    // rule forbids an ACCOUNTANT self-approving a manual adjusting journal, a
    // vendor-bill payment release, a credit note or a period lock.
    'accounting.read',
    'accounting.capture',
    'master.read',
    'suppliers.write',
    'customers.write',
    'reports.view',
    'reports.audit_view',
  ],
  HOD: [
    'master.read',
    'stock.read',
    'stock.capture',
    'stock.approve',
    'advances.read',
    'advances.capture',
    'cleaning.read',
    'cleaning.capture',
    'cleaning.approve',
    'transfers.read',
    'transfers.capture',
    'reconciliation.read',
    // `reconciliation.capture` is DELIBERATELY absent: the blueprint's row is
    // `✓··` for the HOD. It used to be granted only because that permission
    // gated the HOD's own stock-count form, but the count belongs to the
    // `stock.*` family (`stock.capture` / `stock.approve`), which is what
    // createStockCountAction and verifyStockCountAction now require. Approval
    // of a resulting adjustment stays with DIRECTOR/CFO.
    'po.read',
    'po.capture',
    'payments.read',
    'dispatches.read',
    'dispatches.capture',
    'waste.read',
    'waste.capture',
    'banks.read',
    'fx.read',
    // instructions.read ONLY. The blueprint grants the HOD a view of treasury
    // instructions, not the ability to raise one: `instructions.create` was
    // granted here in error and let a factory HOD originate a bank payment.
    'instructions.read',
    'imprest.read',
    'imprest.capture',
    'payables.read',
    'investments.read',
    'assets.read',
    'expenses.read',
    'expenses.capture',
    'expenses.approve',
    'reports.view',
    'tickets.create',
    'tickets.approve',
    'customers.write',
    'suppliers.write',
    // The HOD's one HR touchpoint: first-line review of a team member's leave
    // request. The leave queue is salary-free, and every other /hr route is
    // closed to the HOD at the proxy, the page guard and the action.
    'hr.leave.review',
  ],
  OPERATIONS_STAFF: [
    'master.read',
    'stock.read',
    'stock.capture',
    'advances.read',
    'cleaning.read',
    'cleaning.capture',
    'transfers.read',
    'transfers.capture',
    'reconciliation.read',
    'dispatches.read',
    'dispatches.capture',
    'waste.read',
    'waste.capture',
    'imprest.read',
    'imprest.capture',
    'expenses.read',
    'expenses.capture',
    'reports.view',
    'tickets.create',
  ],
  // FARM_MANAGER — the poultry division's own operator. Everything it can do
  // is inside `/farm/*`: pen logs, egg collections, feed & vet store, health
  // schedule, gate sales and the farm's own daily expenses. It carries NO
  // export permission (no `po.*`, `stock.*`, `banks.*`, `payables.*`,
  // `investments.*`), which is what keeps it off the group's treasury and
  // export books at every layer. `farm.approve` is deliberately absent: a
  // Farm Manager cannot sign off its own write-offs or its own DOC cost.
  FARM_MANAGER: [
    'farm.read',
    'farm.capture',
    'expenses.read',
    'expenses.capture',
    'reports.view',
    'tickets.create',
  ],
  // HR_MANAGER — the people desk. It runs the HR lifecycle end to end and
  // prepares the payroll register, but it holds NO accounting permission, no
  // export PO approval, no treasury mandate and — critically — NO
  // `payroll.approve`: every money-release signature (payroll, piece-rate
  // payout, loan disbursement, terminal settlement) stays with CFO/DIRECTOR.
  HR_MANAGER: [
    'hr.read',
    'hr.capture',
    'hr.approve',
    'hr.leave.review',
    'payroll.prepare',
    'master.read',
    'reports.view',
    'tickets.create',
  ],
};

/** Pure predicate — safe on the client (sidebar) and the server. */
export function can(role: Role | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return MATRIX[role].includes(permission);
}

/** True if the role holds ANY of the listed permissions. */
export function canAny(role: Role | null | undefined, permissions: readonly Permission[]): boolean {
  return permissions.some((p) => can(role, p));
}

export class AuthorizationError extends Error {
  readonly status = 403;
  readonly permission: Permission;

  constructor(permission: Permission, role?: Role | null) {
    super(
      `[rbac] Access denied: role "${role ?? 'anonymous'}" lacks permission "${permission}".`,
    );
    this.name = 'AuthorizationError';
    this.permission = permission;
  }
}

/** Server-side guard. Throws AuthorizationError when the role lacks access. */
export function requirePermission(role: Role | null | undefined, permission: Permission): void {
  if (!can(role, permission)) {
    throw new AuthorizationError(permission, role);
  }
}

/** Human-readable label for chrome and audit logs. */
export const ROLE_LABEL: Record<Role, string> = {
  DIRECTOR: 'Director',
  CFO: 'Chief Financial Officer',
  ACCOUNTANT: 'Accountant',
  HOD: 'Head of Department',
  OPERATIONS_STAFF: 'Operations Staff',
  FARM_MANAGER: 'Farm Manager',
  HR_MANAGER: 'HR Manager',
};
