/**
 * ============================================================================
 *  SERVER-SIDE SESSION GUARDS
 *  ---------------------------------------------------------------------------
 *  Combines the signed cookie + database user (`auth.ts`) with the RBAC
 *  matrix (`rbac.ts`) and the Phase-3 route policy (`route-access.ts`).
 *
 *  Page guards redirect; Server Action guards throw. The database row is
 *  authoritative for role, `is_active` and `must_change_password`, so the
 *  layout and every page enforce the same policy as the request proxy even
 *  if a stale cookie survives a role change.
 * ============================================================================
 */

import { redirect } from 'next/navigation';

import { getCurrentUser, type CurrentUser } from '@/lib/auth';
import { can, type Permission, type Role } from '@/lib/rbac';
import { ACCOUNTING_ROLES, FARM_ROLES, HR_ROLES, ROLE_LANDING, safeCallbackUrl } from '@/lib/route-access';

export type Session = CurrentUser;

/** Returns the signed-in user or null — never redirects. */
export async function currentSession(): Promise<Session | null> {
  return getCurrentUser();
}

/** Resolve an active database-backed session without enforcing password rotation.
 * Only the shared shell and the password-change profile may use this guard.
 */
export async function requireProfileSessionOrRedirect(): Promise<Session> {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  return user;
}

/**
 * For (dashboard) pages: resolve the database-backed user, redirect to
 * `/login?callbackUrl=…` when absent, and confine accounts flagged
 * `must_change_password` to `/profile` until the password is rotated.
 */
export async function requireUserOrRedirect(callbackUrl?: string): Promise<Session> {
  const user = await getCurrentUser();
  if (!user) {
    const target = callbackUrl ? `/login?callbackUrl=${encodeURIComponent(safeCallbackUrl(callbackUrl))}` : '/login';
    redirect(target);
  }
  if (user.mustChangePassword) redirect('/profile?forcePasswordReset=1');
  return user;
}

/** For (dashboard) pages: require the session (kept for existing pages). */
export async function requireSessionOrRedirect(): Promise<Session> {
  return requireUserOrRedirect();
}

/** Require one of `allowedRoles`; other roles are sent to their landing page. */
export async function requireRoleOrRedirect(allowedRoles: readonly Role[]): Promise<Session> {
  const user = await requireUserOrRedirect();
  if (!allowedRoles.includes(user.role)) redirect(ROLE_LANDING[user.role]);
  return user;
}

/** Financial control pages: DIRECTOR and CFO only. */
export async function requireFinanceOrRedirect(): Promise<Session> {
  return requireRoleOrRedirect(['DIRECTOR', 'CFO']);
}

/**
 * Poultry farm pages: DIRECTOR, CFO and FARM_MANAGER.
 *
 * Deliberately a role guard on top of the `farm.read` permission: the export
 * HOD holds no farm permission today, but a future grant of `farm.read` to a
 * production role must not silently open the farm suite, because the farm is a
 * separate division with its own site-scoped data.
 */
export async function requireFarmOrRedirect(): Promise<Session> {
  return requireRoleOrRedirect(FARM_ROLES);
}

/**
 * The consolidated farm-house financial pack: DIRECTOR and CFO only.
 * The Farm Manager runs the farm; the group's farm-division P&L, the approval
 * centre and the IAS 41 roll-forward are the board's view of it, not the
 * operator's.
 */
export async function requireFarmFinanceOrRedirect(): Promise<Session> {
  return requireRoleOrRedirect(['DIRECTOR', 'CFO']);
}

/**
 * The accounting module pages (`/accounting/*`): DIRECTOR, CFO and ACCOUNTANT.
 * The page guard is a role check on top of `accounting.read` so a future grant
 * of that permission to another role cannot silently open the books.
 */
export async function requireAccountingOrRedirect(): Promise<Session> {
  const user = await requireUserOrRedirect();
  if (!ACCOUNTING_ROLES.includes(user.role)) redirect(ROLE_LANDING[user.role]);
  return user;
}

/** Accounting APPROVER pages may require the checker permission. */
export async function requireAccountingApproveOrRedirect(): Promise<Session> {
  const user = await requireAccountingOrRedirect();
  if (!can(user.role, 'accounting.approve')) redirect('/accounting');
  return user;
}

/**
 * Farm MANAGER appointment / editing: DIRECTOR and CFO only, and gated on the
 * `farm.manage` permission in the page and every Server Action that writes a
 * `FarmManager` row.
 */
export async function requireFarmManageOrRedirect(): Promise<Session> {
  const user = await requireUserOrRedirect();
  if (!can(user.role, 'farm.manage')) redirect(ROLE_LANDING[user.role]);
  return user;
}

/**
 * The HR & payroll suite pages (`/hr/*`): DIRECTOR, CFO and HR_MANAGER.
 * On top of `hr.read` so that a future grant of that permission cannot
 * silently open the people desk to a role that has no business reading
 * salaries. The HOD's one exception — `/hr/leave` — calls
 * `requirePermissionOrRedirect('hr.leave.review')` directly instead.
 */
export async function requireHrOrRedirect(): Promise<Session> {
  const user = await requireUserOrRedirect();
  if (!HR_ROLES.includes(user.role)) redirect(ROLE_LANDING[user.role]);
  return user;
}

/** The HR APPROVER pages (payroll FINANCE_APPROVED etc.) need `payroll.approve`. */
export async function requireHrFinanceOrRedirect(): Promise<Session> {
  const user = await requireHrOrRedirect();
  if (!can(user.role, 'payroll.approve')) redirect('/hr');
  return user;
}

/**
 * `/my-hr` — the employee's own record. Any signed-in user may open it; the
 * page resolves the Employee row from `session.userId` only. A user with no
 * Employee row sees an honest empty state, never another person's data.
 */
export async function requireMyHrOrRedirect(): Promise<Session> {
  return requireUserOrRedirect();
}

/** For (dashboard) pages: redirect to the role's landing page when denied. */
export async function requirePermissionOrRedirect(permission: Permission): Promise<Session> {
  const user = await requireUserOrRedirect();
  if (!can(user.role, permission)) redirect(ROLE_LANDING[user.role]);
  return user;
}

/**
 * For Server Actions: throws instead of redirecting.
 *
 * `must_change_password` accounts are confined to `/profile` by the proxy, the
 * (dashboard) layout and every page guard — and this is the Server Action
 * counterpart, which is the only one an attacker could call directly by
 * POSTing an action id. It must therefore refuse while a rotation is due,
 * especially for the permissioned business writes: an account on a temporary
 * password may rotate it and nothing else.
 *
 * `permission === undefined` is the session-only form used by the actions that
 * ARE the rotation flow (`changePasswordAction`, `updateProfileAction`,
 * `logoutAction`) and by read-only drawers, so it stays callable.
 */
export async function requireActionSession(permission?: Permission): Promise<Session> {
  const user = await getCurrentUser();
  if (!user) throw new Error('UNAUTHENTICATED');
  if (user.mustChangePassword && permission !== undefined) {
    throw new Error('PASSWORD_CHANGE_REQUIRED');
  }
  if (permission && !can(user.role, permission)) throw new Error(`FORBIDDEN: ${permission}`);
  return user;
}

export function sessionCan(session: Session | null, permission: Permission): boolean {
  return can(session?.role ?? null, permission);
}

export type { Role };
