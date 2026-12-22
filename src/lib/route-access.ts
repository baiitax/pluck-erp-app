/**
 * ============================================================================
 *  ROUTE ACCESS POLICY — one source of truth for proxy + layouts + actions
 *  ---------------------------------------------------------------------------
 *  Module A of Phase 3 defines exactly which roles may reach which routes:
 *
 *    • Financial control routes — DIRECTOR and CFO only:
 *        `/`, `/dashboard/liquidity`, `/reports/*`
 *    • Operations landing — HOD and OPERATIONS_STAFF are redirected from `/`
 *      to `/dashboard/stock` (physical inventory & milling operations).
 *    • Accounts flagged `must_change_password` are confined to `/profile`
 *      (and the sign-out action) until the password is rotated.
 *
 *  Pure functions, no I/O — imported by `src/proxy.ts` (request edge) and by
 *  the `(dashboard)` layout guard (rendered edge).
 * ============================================================================
 */

import type { Role } from '@/lib/rbac';

/** Roles permitted to view the CFO Control Center and financial reports. */
export const FINANCE_ROLES: readonly Role[] = ['DIRECTOR', 'CFO'];

/** Where each role lands after sign-in. */
export const ROLE_LANDING: Record<Role, string> = {
  DIRECTOR: '/',
  CFO: '/',
  ACCOUNTANT: '/accounting',
  HOD: '/dashboard/stock',
  OPERATIONS_STAFF: '/dashboard/stock',
  FARM_MANAGER: '/farm',
  HR_MANAGER: '/hr',
};

/**
 * Paths that never require authentication.
 *
 * `/share/*` is the recipient portal: a tokenised, read-only branded link the
 * holder opens WITHOUT a session. The token itself is the credential (32 bytes
 * of randomness, hashed at rest, optionally PIN-gated) — the portal resolves
 * the link server-side and never widens an in-app permission. It is public on
 * purpose, like the R2 snapshot it replaces.
 */
const PUBLIC_PREFIXES: readonly string[] = ['/login', '/forgot-password', '/reset-password', '/share'];

/** Prefixes that are always reachable for an authenticated user. */
const ALWAYS_ALLOWED_PREFIXES: readonly string[] = ['/profile'];

/**
 * Financial control routes restricted to FINANCE_ROLES.
 *
 * Every entry here must match a page that actually calls
 * `requireFinanceOrRedirect()` — the proxy and the page guard must agree, or a
 * role is bounced off a route the policy said it could open.
 *
 * `/inventory/reconciliation` is deliberately NOT here: the blueprint grants
 * `reconciliation.read` to all four roles, so the page opens read-only to HOD
 * and floor staff (capture and approval stay gated on their own permissions,
 * and the page withholds balances while a blind count is open).
 */
const FINANCE_ONLY_PREFIXES: readonly string[] = [
  '/',
  '/dashboard/executive',
  // The executive target-setting workbench (0028) — DIRECTOR and CFO only.
  // An ACCOUNTANT has FP&A preparation via the server actions and a read-only
  // view of the accounting budget workbench, but the target-setting surface is
  // an executive governance page, not a bookkeeping page.
  '/dashboard/executive/targets',
  '/dashboard/liquidity',
  '/reports',
  '/sales/customer-payments',
  '/treasury/investments',
  '/settings/users',
  '/finance/farm-house',
  // The close register (IAS 1 cutoff) — DIRECTOR and CFO only.
  '/finance/periods',
];

/**
 * Farm operations surface. `/farm` and everything under it belongs to the
 * poultry division: the FARM_MANAGER runs it day to day, and DIRECTOR/CFO
 * open it to review and approve. The export-side roles (HOD, OPERATIONS_STAFF)
 * have no farm visibility at all, in the sidebar or on the wire.
 */
const FARM_PREFIXES: readonly string[] = ['/farm'];

/** Roles permitted anywhere under `/farm`. */
export const FARM_ROLES: readonly Role[] = ['DIRECTOR', 'CFO', 'FARM_MANAGER'];

/**
 * The accounting module surface (`/accounting/*`). DIRECTOR, CFO and the
 * dedicated ACCOUNTANT role may open it; every other role is refused at the
 * proxy, the page guard and the Server Action.
 */
const ACCOUNTING_PREFIXES: readonly string[] = ['/accounting'];

/** Roles permitted anywhere under `/accounting`. */
export const ACCOUNTING_ROLES: readonly Role[] = ['DIRECTOR', 'CFO', 'ACCOUNTANT'];

/**
 * The HR & payroll suite (`/hr/*` and `/my-hr`). DIRECTOR, CFO and the
 * dedicated HR_MANAGER may open it; the HOD reaches exactly one page in it
 * (the leave queue, on `hr.leave.review`) and every other role is refused.
 * `payroll.approve` is CFO/DIRECTOR-only, so an HR_MANAGER can prepare a run
 * but never release the money.
 */
export const HR_ROLES: readonly Role[] = ['DIRECTOR', 'CFO', 'HR_MANAGER'];

/** `/my-hr` — the employee's own record. Every signed-in user with an Employee row. */
const MY_HR_PREFIXES: readonly string[] = ['/my-hr'];

/**
 * The Farm Manager's own allow-list. A FARM_MANAGER is confined to the farm
 * suite plus the account page and the internal ticket desk — it is refused
 * `/`, `/dashboard/*`, `/finance/*`, `/treasury/*`, `/sales/*`, `/procurement/*`,
 * `/inventory/*`, `/logistics/*`, `/reports/*`, `/settings/*`, `/documents` and
 * every export-facing page. This is an allow-list on purpose: a new export
 * page added tomorrow is closed to the farm role by default rather than open
 * until somebody remembers to close it.
 */
const HR_PREFIXES: readonly string[] = ['/hr'];

const FARM_MANAGER_PREFIXES: readonly string[] = ['/farm', '/governance/tickets', '/my-hr'];

/** Fetch/Action/asset paths the proxy must never intercept. */
const BYPASS_PREFIXES: readonly string[] = ['/_next', '/api', '/favicon', '/robots.txt', '/sitemap.xml'];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function isBypassPath(pathname: string): boolean {
  return BYPASS_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`)) || /\.[a-z0-9]+$/i.test(pathname);
}

export function isFinanceOnlyPath(pathname: string): boolean {
  return FINANCE_ONLY_PREFIXES.some((p) => (p === '/' ? pathname === '/' : pathname === p || pathname.startsWith(`${p}/`)));
}

export function isAlwaysAllowedPath(pathname: string): boolean {
  return ALWAYS_ALLOWED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** TRUE when the path is inside the poultry farm operations surface. */
export function isFarmPath(pathname: string): boolean {
  return FARM_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** TRUE when the path is inside the accounting module surface. */
export function isAccountingPath(pathname: string): boolean {
  return ACCOUNTING_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** TRUE when the path is inside the HR & payroll suite. */
export function isHrPath(pathname: string): boolean {
  return HR_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** TRUE when the path is the employee's own self-service record. */
export function isMyHrPath(pathname: string): boolean {
  return MY_HR_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** TRUE when the path is inside the Farm Manager's own allow-list. */
function isFarmManagerAllowedPath(pathname: string): boolean {
  return FARM_MANAGER_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** TRUE when `role` may open `pathname` (ignoring the password-rotation flag). */
export function canRoleAccessPath(role: Role, pathname: string): boolean {
  if (isAlwaysAllowedPath(pathname)) return true;

  // `/my-hr` is self-service: every signed-in role may reach its OWN record.
  // The page itself resolves the Employee row from `session.userId` and never
  // accepts an employee id from the URL.
  if (isMyHrPath(pathname)) return true;

  // The Farm Manager is an allow-listed role: the farm suite, the account
  // page (above) and the internal ticket desk — nothing else. Every
  // export-side surface (`/`, `/dashboard/*`, `/finance/*`, `/treasury/*`,
  // `/sales/*`, `/procurement/*`, `/inventory/*`, `/logistics/*`, `/reports/*`,
  // `/settings/*`, `/documents`) is refused here, in the same policy that
  // backs the sidebar and the proxy.
  if (role === 'FARM_MANAGER') return isFarmManagerAllowedPath(pathname);

  // The executive target-setting workbench is an executive governance page,
  // but an ACCOUNTANT opens it READ-ONLY to review the governing plan and the
  // budget-derived figures (FP&A preparation happens through the server
  // actions, which gate every write on accounting.approve anyway).
  if (pathname === '/dashboard/executive/targets' && role === 'ACCOUNTANT') return true;
  if (isFinanceOnlyPath(pathname) && !FINANCE_ROLES.includes(role)) return false;
  // The farm suite is closed to the export-side roles.
  if (isFarmPath(pathname) && !FARM_ROLES.includes(role)) return false;
  // The accounting suite is for DIRECTOR, CFO and ACCOUNTANT only.
  if (isAccountingPath(pathname) && !ACCOUNTING_ROLES.includes(role)) return false;
  // The HR & payroll suite: DIRECTOR, CFO and HR_MANAGER — plus the HOD, but
  // only on the leave-approval queue page (they hold `hr.leave.review` and no
  // other HR permission). Everything else under /hr is closed to the HOD.
  if (isHrPath(pathname)) {
    if (HR_ROLES.includes(role)) return true;
    if (role === 'HOD') return pathname === '/hr/leave' || pathname.startsWith('/hr/leave/');
    return false;
  }
  // An ACCOUNTANT works in `/accounting/*` and the account page only — every
  // export-side and farm surface is closed to the bookkeeper role.
  if (role === 'ACCOUNTANT' && !isAccountingPath(pathname)) return false;
  return true;
}

export interface RouteDecision {
  /** What the proxy should do with an authenticated request for this path. */
  action: 'ALLOW' | 'REDIRECT';
  /** Redirect target (relative path with query string) when action = REDIRECT. */
  to?: string;
}

/**
 * Decide whether an authenticated session may render `pathname`.
 *
 * Order of precedence:
 *   1. Password rotation — a flagged account may only reach `/profile`.
 *   2. Role landing — HOD / OPERATIONS_STAFF on `/` go to `/dashboard/stock`.
 *   3. Finance-only routes — other roles go to their landing page.
 */
export function decideAuthenticatedRoute(
  session: { role: Role; mustChangePassword?: boolean },
  pathname: string,
): RouteDecision {
  if (isAlwaysAllowedPath(pathname)) return { action: 'ALLOW' };

  if (session.mustChangePassword === true) {
    return { action: 'REDIRECT', to: `/profile?forcePasswordReset=1` };
  }

  if (!canRoleAccessPath(session.role, pathname)) {
    return { action: 'REDIRECT', to: ROLE_LANDING[session.role] };
  }

  return { action: 'ALLOW' };
}

/** Build the `/login?callbackUrl=…` target, preserving the original path. */
export function loginRedirectFor(pathname: string, search: string): string {
  const callbackUrl = `${pathname}${search}`;
  return `/login?callbackUrl=${encodeURIComponent(callbackUrl)}`;
}

/** Sanitise a `callbackUrl` value: only same-origin absolute paths are honoured. */
export function safeCallbackUrl(raw: string | null | undefined, fallback = '/'): string {
  if (!raw) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return fallback;
  try {
    const base = 'https://callback.invalid';
    const parsed = new URL(raw, base);
    return parsed.origin === base ? `${parsed.pathname}${parsed.search}${parsed.hash}` : fallback;
  } catch { return fallback; }
}
