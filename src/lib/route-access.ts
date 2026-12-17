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
  HOD: '/dashboard/stock',
  OPERATIONS_STAFF: '/dashboard/stock',
};

/** Paths that never require authentication. */
const PUBLIC_PREFIXES: readonly string[] = ['/login', '/forgot-password', '/reset-password'];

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
  '/dashboard/liquidity',
  '/reports',
  '/sales/customer-payments',
  '/treasury/investments',
  '/settings/users',
];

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

/** TRUE when `role` may open `pathname` (ignoring the password-rotation flag). */
export function canRoleAccessPath(role: Role, pathname: string): boolean {
  if (isAlwaysAllowedPath(pathname)) return true;
  if (isFinanceOnlyPath(pathname) && !FINANCE_ROLES.includes(role)) return false;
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
