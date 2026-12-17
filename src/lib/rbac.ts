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

export type Role = 'DIRECTOR' | 'CFO' | 'HOD' | 'OPERATIONS_STAFF';

export const ROLES: readonly Role[] = [
  'DIRECTOR',
  'CFO',
  'HOD',
  'OPERATIONS_STAFF',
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
  | 'users.manage';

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
    // DEVIATION from the blueprint's ✓·· row, deliberate and documented: the
    // blueprint reserves reconciliation to finance, but `reconciliation.capture`
    // is the permission that gates the HOD's own stock-count form
    // (inventory/stock-counts -> createStockCountAction). A physical count IS
    // the HOD's job, and the count now reads its system quantity from the
    // ledger rather than the form, so the gate here is capture-only; approval
    // of the resulting adjustment stays with DIRECTOR/CFO.
    'reconciliation.capture',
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
  HOD: 'Head of Department',
  OPERATIONS_STAFF: 'Operations Staff',
};
