# PHASE 3 — COMPLETE SOURCE DUMP
Every Phase 3 file, complete, with its exact path header.

---

## `src/proxy.ts`

```tsx
/**
 * ============================================================================
 *  REQUEST PROXY (Next.js 16 `proxy.ts` — the middleware successor)
 *  ---------------------------------------------------------------------------
 *  Runs on the Node.js runtime for every request that is not a static asset.
 *
 *  Responsibilities (Module A edge guard):
 *    1. Unauthenticated request to a protected route
 *         → 302 /login?callbackUrl=<original path + query>
 *    2. `must_change_password` account anywhere outside /profile
 *         → 302 /profile?forcePasswordReset=1
 *    3. HOD / OPERATIONS_STAFF requesting `/` or another finance-only route
 *         → 302 /dashboard/stock   (their operational landing page)
 *    4. Authenticated user opening /login (or another auth page)
 *         → 302 their role landing page
 *
 *  The proxy only verifies the SIGNED cookie (HMAC, no DB round-trip). The
 *  (dashboard) layout re-checks the database row on every render via
 *  `requireUserOrRedirect`, so a deactivated or re-roled user loses access
 *  immediately even while an old cookie is still valid.
 * ============================================================================
 */

import { NextResponse, type NextRequest } from 'next/server';

import { verifySessionToken } from '@/lib/session-token';
import {
  ROLE_LANDING,
  decideAuthenticatedRoute,
  isBypassPath,
  isPublicPath,
  loginRedirectFor,
} from '@/lib/route-access';

export function proxy(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;

  if (isBypassPath(pathname)) return NextResponse.next();

  const token = request.cookies.get('pluck_session')?.value;
  const session = verifySessionToken(token);

  // ---- 1. Public auth pages -------------------------------------------------
  if (isPublicPath(pathname)) {
    if (session && pathname === '/login') {
      const target = session.mustChangePassword === true
        ? '/profile?forcePasswordReset=1'
        : ROLE_LANDING[session.role];
      return NextResponse.redirect(new URL(target, request.url));
    }
    return NextResponse.next();
  }

  // ---- 2. Everything else requires a session --------------------------------
  if (!session) {
    const res = NextResponse.redirect(new URL(loginRedirectFor(pathname, search), request.url));
    res.headers.set('x-pluck-auth', 'unauthenticated');
    return res;
  }

  // ---- 3. Role & password-rotation policy -----------------------------------
  const decision = decideAuthenticatedRoute(
    { role: session.role, mustChangePassword: session.mustChangePassword === true },
    pathname,
  );
  if (decision.action === 'REDIRECT' && decision.to) {
    const res = NextResponse.redirect(new URL(decision.to, request.url));
    res.headers.set('x-pluck-auth', 'redirected');
    return res;
  }

  return NextResponse.next();
}

export const config = {
  // Run on everything except Next internals and static files.
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
```

## `src/lib/session-token.ts`

```tsx
/**
 * ============================================================================
 *  SESSION TOKEN — pure signed-cookie primitives (NO next/headers import)
 *  ---------------------------------------------------------------------------
 *  Kept free of Next.js request-scoped APIs so it can be imported by:
 *    - `src/lib/auth.ts`          (Server Components / Actions)
 *    - `src/proxy.ts`             (the Next.js 16 request proxy, Node runtime)
 *    - `src/lib/route-access.ts`  (shared role / route predicates)
 *
 *  Token format: `base64url(payload).base64url(HMAC-SHA256(payload, secret))`
 *  Verification uses `timingSafeEqual`; expired or malformed tokens are null.
 * ============================================================================
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

import type { Role } from '@/lib/rbac';

export const SESSION_COOKIE = 'pluck_session';

export interface SessionPayload {
  userId: string;
  email: string;
  fullName: string;
  role: Role;
  staffCode: string;
  /** Signed mirror of `users.must_change_password` at the time of sign-in. */
  mustChangePassword?: boolean;
  iat: number;
  exp: number;
}

function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 16) {
    throw new Error(
      '[auth] AUTH_SECRET must be set (>=16 chars). Generate with `openssl rand -base64 48`.',
    );
  }
  return s;
}

function b64url(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

function sign(payloadB64: string): string {
  return createHmac('sha256', secret()).update(payloadB64).digest('base64url');
}

export function createSessionToken(
  payload: Omit<SessionPayload, 'iat' | 'exp'>,
  ttlSeconds = Number(process.env.SESSION_TTL_SECONDS ?? 28800),
): string {
  const now = Math.floor(Date.now() / 1000);
  const body: SessionPayload = { ...payload, iat: now, exp: now + ttlSeconds };
  const payloadB64 = b64url(JSON.stringify(body));
  return `${payloadB64}.${sign(payloadB64)}`;
}

export function verifySessionToken(token: string | undefined | null): SessionPayload | null {
  if (!token) return null;
  const [payloadB64, sig] = token.split('.');
  if (!payloadB64 || !sig) return null;

  let expected: string;
  try {
    expected = sign(payloadB64);
  } catch {
    return null;
  }
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as SessionPayload;
    if (!payload?.userId || !payload?.role) return null;
    if (payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

/** TRUE when the account must rotate its password before using the ERP. */
export function sessionMustChangePassword(payload: SessionPayload | null | undefined): boolean {
  return payload?.mustChangePassword === true;
}
```

## `src/lib/route-access.ts`

```tsx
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

/** Financial control routes restricted to FINANCE_ROLES. */
const FINANCE_ONLY_PREFIXES: readonly string[] = ['/', '/dashboard/liquidity', '/reports'];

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
  if (!raw.startsWith('/') || raw.startsWith('//')) return fallback;
  return raw;
}
```

## `src/lib/auth.ts`

```tsx
/**
 * ============================================================================
 *  AUTH & SESSION — signed HTTP-only cookie, Node runtime
 *  ---------------------------------------------------------------------------
 *  The token primitives live in `src/lib/session-token.ts` (shared with the
 *  request proxy); this module adds the Next.js request-scoped pieces:
 *  cookie read/write, database-backed user resolution and credential checks.
 *
 *  Security properties:
 *    - Cookie is httpOnly + sameSite=lax + secure in production.
 *    - Signature verified with timingSafeEqual on every read.
 *    - Expiry checked on every read; expired cookies are treated as absent.
 *    - The database row (not the cookie) is authoritative for role,
 *      `is_active` and `must_change_password`.
 * ============================================================================
 */

import { cookies } from 'next/headers';

import { db } from '@/lib/db';
import { hashPassword, isPlaceholderHash, upgradeHashIfLegacy, verifyPassword } from '@/lib/password';
import type { Role } from '@/lib/rbac';
import {
  SESSION_COOKIE,
  createSessionToken,
  verifySessionToken,
  type SessionPayload,
} from '@/lib/session-token';

export { SESSION_COOKIE, createSessionToken, verifySessionToken };
export type { SessionPayload };

const COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: 'lax' as const,
  path: '/',
};

/** Read the current session inside a Server Component / Action. */
export async function getSession(): Promise<SessionPayload | null> {
  const store = await cookies();
  return verifySessionToken(store.get(SESSION_COOKIE)?.value);
}

export interface CurrentUser extends SessionPayload {
  phone: string | null;
  mustChangePassword: boolean;
}

/**
 * Resolve the signed-in user against the database. The session cookie proves
 * identity; the database row is the authority on role, activation and the
 * force-password-change flag, so a deactivated or re-roled account loses
 * access immediately rather than at token expiry.
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const session = await getSession();
  if (!session) return null;

  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: {
      id: true, email: true, fullName: true, role: true, staffCode: true,
      phone: true, isActive: true, mustChangePassword: true,
    },
  });
  if (!user || !user.isActive) return null;

  return {
    ...session,
    email: user.email,
    fullName: user.fullName,
    role: user.role as Role,
    staffCode: user.staffCode,
    phone: user.phone,
    mustChangePassword: user.mustChangePassword,
  };
}

/** Throw for Server Components / Actions when unauthenticated. */
export async function requireAuth(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) throw new Error('UNAUTHENTICATED');
  return user;
}

/** Throw unless the signed-in user holds one of the allowed roles. */
export async function requireRole(allowedRoles: readonly Role[]): Promise<CurrentUser> {
  const user = await requireAuth();
  if (!allowedRoles.includes(user.role)) {
    throw new Error(`FORBIDDEN: requires one of ${allowedRoles.join(', ')}`);
  }
  return user;
}

export interface CredentialCheck {
  user: { id: string; email: string; fullName: string; role: Role; staffCode: string };
  /** TRUE when the password was verified against a legacy bcrypt hash. */
  upgradedFromLegacy: boolean;
  mustChangePassword: boolean;
}

/**
 * Validate an identifier (email or staff code) and password against `users`.
 * Returns `null` for any failure — callers surface a single constant message,
 * never revealing which field was wrong. A successful bcrypt verification is
 * transparently re-hashed with the native scrypt format.
 */
export async function authenticateUser(identifier: string, password: string): Promise<CredentialCheck | null> {
  const trimmed = identifier.trim();
  if (!trimmed || !password) return null;

  // Accept: full staff code (PLK-EMP-0001), bare digits (0001) or email.
  // The bare-digits form is resolved against the canonical `PLK-EMP-%04d`
  // staff-code shape so operators can type `0001` on a shared terminal.
  const staffCandidates = [trimmed];
  if (/^\d{3,6}$/.test(trimmed)) {
    staffCandidates.push(`PLK-EMP-${trimmed.padStart(4, '0')}`);
  }

  const user = await db.user.findFirst({
    where: {
      OR: [
        { email: trimmed.toLowerCase() },
        { staffCode: { in: staffCandidates } },
      ],
    },
  });
  if (!user || !user.isActive) return null;
  if (isPlaceholderHash(user.passwordHash)) return null;

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) return null;

  let upgradedFromLegacy = false;
  let mustChangePassword = user.mustChangePassword;

  const upgraded = await upgradeHashIfLegacy(password, user.passwordHash);
  if (upgraded) {
    upgradedFromLegacy = true;
    await db.user.update({ where: { id: user.id }, data: { passwordHash: upgraded, mustChangePassword } });
  }

  // Defensive: a bcrypt hash means the account came from the legacy system and
  // must be rotated even if the flag was not carried across.
  if (upgradedFromLegacy && !mustChangePassword) {
    mustChangePassword = true;
    await db.user.update({ where: { id: user.id }, data: { mustChangePassword: true } });
  }

  return {
    user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role as Role, staffCode: user.staffCode },
    upgradedFromLegacy,
    mustChangePassword,
  };
}

/** Set a brand-new password and clear the force-change flag (atomic). */
export async function setUserPassword(userId: string, newPassword: string): Promise<void> {
  const passwordHash = await hashPassword(newPassword);
  await db.user.update({ where: { id: userId }, data: { passwordHash, mustChangePassword: false } });
}

export async function requireSession(): Promise<SessionPayload> {
  const s = await getSession();
  if (!s) throw new Error('UNAUTHENTICATED');
  return s;
}

/**
 * Set the session cookie. Only callable from a Server Action or Route Handler
 * (Next.js forbids cookie writes during a Server Component render).
 */
export async function setSessionCookie(token: string): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    ...COOKIE_OPTIONS,
    secure: process.env.NODE_ENV === 'production',
    maxAge: Number(process.env.SESSION_TTL_SECONDS ?? 28800),
  });
}

export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  store.set(SESSION_COOKIE, '', {
    ...COOKIE_OPTIONS,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 0,
  });
}
```

## `src/lib/session.ts`

```tsx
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
import { ROLE_LANDING, safeCallbackUrl } from '@/lib/route-access';

export type Session = CurrentUser;

/** Returns the signed-in user or null — never redirects. */
export async function currentSession(): Promise<Session | null> {
  return getCurrentUser();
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

/** For (dashboard) pages: redirect to the role's landing page when denied. */
export async function requirePermissionOrRedirect(permission: Permission): Promise<Session> {
  const user = await requireUserOrRedirect();
  if (!can(user.role, permission)) redirect(ROLE_LANDING[user.role]);
  return user;
}

/** For Server Actions: throws instead of redirecting. */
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
```

## `src/lib/serializers.ts`

```tsx
/**
 * ============================================================================
 *  RSC → CLIENT DTO SERIALIZERS
 *  ---------------------------------------------------------------------------
 *  React Server Components can only pass plain, structured-cloneable values
 *  to `'use client'` components. A `Decimal.js` instance is a class object
 *  with internal fields — crossing that boundary either throws or silently
 *  degrades to `{}` depending on the bundler, and a raw JS `number` would
 *  reintroduce binary floating-point error on money.
 *
 *  Every client component in Phase 3 therefore receives these DTOs:
 *    - `value`   exact decimal string  ("14523000.50") — for charts & maths
 *    - `display` pre-formatted string   ("NGN 14.52M")  — for labels
 *    - optional `raw` full-precision string ("NGN 14,523,000.50")
 *
 *  All formatting routes through `@/lib/money` so the money tests cover the
 *  entire UI surface.
 * ============================================================================
 */

import {
  Decimal,
  kgFormat,
  moneyCompact,
  moneyNGN,
  moneyUSD,
  pct,
  toDecimal,
  type DecimalInput,
} from '@/lib/money';

/** Generic money DTO — exact string + pre-formatted display strings. */
export interface MoneyDto {
  /** Exact decimal string, 2dp (NGN) — safe for recharts `dataKey`. */
  value: string;
  /** Compact executive string, e.g. `NGN 14.52M`. */
  display: string;
  /** Full-precision string, e.g. `NGN 14,523,000.50`. */
  full: string;
}

/** Generic mass DTO (canonical KG). */
export interface MassDto {
  /** Exact decimal string, 3dp. */
  value: string;
  /** e.g. `12,500.000 kg`. */
  display: string;
  /** e.g. `12.500 MT`. */
  mt: string;
}

export function moneyDto(input: DecimalInput, currency: 'NGN' | 'USD' = 'NGN'): MoneyDto {
  const d = toDecimal(input);
  return {
    value: d.toFixed(2),
    display: moneyCompact(d, currency),
    full: currency === 'USD' ? moneyUSD(d) : moneyNGN(d),
  };
}

export function massDto(input: DecimalInput): MassDto {
  const d = toDecimal(input);
  return {
    value: d.toFixed(3),
    display: kgFormat(d),
    mt: toDecimal(d).div(1000).toFixed(3),
  };
}

/** Percentage DTO — string only, never a float. */
export interface PctDto {
  /** e.g. `78.42%`. */
  display: string;
  /** Numeric value for chart axes only (display still uses `display`). */
  axisValue: number;
}

export function pctDto(part: DecimalInput, whole: DecimalInput, decimals = 2): PctDto {
  const w = toDecimal(whole);
  const ratio = w.isZero() ? toDecimal(0) : toDecimal(part).div(w).times(100);
  return {
    display: pct(part, whole, decimals),
    axisValue: ratio.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
  };
}

// ---------------------------------------------------------------------------
//  Chart DTOs — plain arrays of primitives for `recharts`
// ---------------------------------------------------------------------------

export interface ProfitTrendPoint {
  month: string;
  revenue: number;
  cogs: number;
  grossProfit: number;
  revenueLabel: string;
  cogsLabel: string;
  grossProfitLabel: string;
}

export interface ProfitTrendSourceRow {
  month: string;
  label: string;
  revenueNgn: string;
  cogsNgn: string;
  grossProfitNgn: string;
}

/**
 * Convert the valuation engine's monthly rows into recharts-safe points.
 * `number` is used ONLY as a chart coordinate (recharts requires numeric
 * axes) — every label shown to the user is generated from the exact
 * `Decimal` before conversion, and money arithmetic never happens in the
 * client: the server already computed the values.
 */
export function toProfitTrendDto(rows: readonly ProfitTrendSourceRow[]): ProfitTrendPoint[] {
  return rows.map((r) => ({
    month: r.label,
    revenue: Number(toDecimal(r.revenueNgn).toFixed(2)),
    cogs: Number(toDecimal(r.cogsNgn).toFixed(2)),
    grossProfit: Number(toDecimal(r.grossProfitNgn).toFixed(2)),
    revenueLabel: moneyCompact(r.revenueNgn, 'NGN'),
    cogsLabel: moneyCompact(r.cogsNgn, 'NGN'),
    grossProfitLabel: moneyCompact(r.grossProfitNgn, 'NGN'),
  }));
}

export interface DonutSlice {
  name: string;
  value: number;
  display: string;
}

export interface CompositionSourceRow {
  name: string;
  amountNgn: string;
}

export function toDonutDto(rows: readonly CompositionSourceRow[]): DonutSlice[] {
  return rows
    .map((r) => ({
      name: r.name,
      value: Number(toDecimal(r.amountNgn).toFixed(2)),
      display: moneyCompact(r.amountNgn, 'NGN'),
    }))
    .filter((r) => r.value > 0);
}

export interface MillingEfficiencyPoint {
  product: string;
  cleanYieldPct: number;
  recoverableWastePct: number;
  unseenLossPct: number;
  cleanYieldLabel: string;
  wasteLabel: string;
  unseenLabel: string;
}

export interface MillingEfficiencySourceRow {
  product: string;
  rawUsedKg: string;
  cleanOutputKg: string;
  wasteKg: string;
  unseenKg: string;
}

export function toMillingEfficiencyDto(rows: readonly MillingEfficiencySourceRow[]): MillingEfficiencyPoint[] {
  return rows.map((r) => {
    const raw = toDecimal(r.rawUsedKg);
    const clean = toDecimal(r.cleanOutputKg);
    const waste = toDecimal(r.wasteKg);
    const unseen = toDecimal(r.unseenKg);
    const pctOf = (part: typeof clean) => (raw.gt(0) ? part.div(raw).times(100).toDecimalPlaces(2).toNumber() : 0);
    return {
      product: r.product,
      cleanYieldPct: pctOf(clean),
      recoverableWastePct: pctOf(waste),
      unseenLossPct: pctOf(unseen),
      cleanYieldLabel: pct(clean, raw, 2),
      wasteLabel: pct(waste, raw, 2),
      unseenLabel: pct(unseen, raw, 2),
    };
  });
}

// ---------------------------------------------------------------------------
//  Table DTOs (expandable inventory ledger + audit drawer)
// ---------------------------------------------------------------------------

export interface InventoryLedgerStageRow {
  /** Stable React key: `${productId}:${stage}`. */
  key: string;
  productId: string;
  productName: string;
  legacyCode: string;
  stage: 'RAW' | 'CLEAN' | 'WASTE';
  openingKg: string;
  openingDisplay: string;
  inflowKg: string;
  inflowDisplay: string;
  inflowCaption: string;
  outflowKg: string;
  outflowDisplay: string;
  outflowCaption: string;
  closingKg: string;
  closingDisplay: string;
  unitCostNgnPerKg: string;
  unitCostDisplay: string;
  carryingValueNgn: string;
  carryingValueDisplay: string;
  controlStatus: string;
  controlTone: 'ok' | 'warn' | 'danger';
}

export interface InventoryLedgerProduct {
  productId: string;
  legacyCode: string;
  productName: string;
  yieldPct: string;
  wastePct: string;
  unaccountedPct: string;
  stages: InventoryLedgerStageRow[];
  hasException: boolean;
}

export interface AuditDrawerTabRow {
  cells: string[];
  tone?: 'default' | 'danger' | 'muted';
  mono?: boolean;
}

export interface AuditDrawerPayload {
  productId: string;
  productName: string;
  tabs: Array<{
    id: 'purchases' | 'cleaning' | 'transfers' | 'dispatches' | 'wasteSales';
    label: string;
    columns: string[];
    rows: AuditDrawerTabRow[];
    emptyMessage: string;
  }>;
}
```

## `src/lib/period.ts`

```tsx
/**
 * ============================================================================
 *  FISCAL PERIOD RESOLUTION (Phase 3 canonical windows)
 *  ---------------------------------------------------------------------------
 *  The reporting period is selected by YEAR + SEASON where `year` is the
 *  CALENDAR year in which the period CLOSES:
 *
 *    MAIN_SEASON : 1 November [Year-1] → 30 June [Year]   (8 months)
 *    OFF_SEASON  : 1 July     [Year]   → 31 October [Year] (4 months)
 *    FULL_YEAR   : 1 January  [Year]   → 31 December [Year]
 *
 *  All bounds are UTC-midnight Dates so they bind cleanly to PostgreSQL DATE
 *  columns (`>= $1::date AND < $2::date`). `end` is EXCLUSIVE; `lastDay` is
 *  the inclusive final day (used for display and as the reporting date).
 * ============================================================================
 */

export type Season = 'MAIN_SEASON' | 'OFF_SEASON' | 'FULL_YEAR';

export interface PeriodBounds {
  season: Season;
  /** Calendar year in which the period ENDS. */
  year: number;
  start: Date;
  end: Date; // exclusive
  /** Inclusive final day of the period. */
  lastDay: Date;
  reportingDate: Date;
  label: string;
}

const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

export function resolvePeriod(season: Season, year: number, today = new Date()): PeriodBounds {
  const todayUtc = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));

  if (season === 'MAIN_SEASON') {
    const start = utc(year - 1, 11, 1);
    const end = utc(year, 7, 1);
    return {
      season,
      year,
      start,
      end,
      lastDay: utc(year, 6, 30),
      reportingDate: clampToPeriod(todayUtc, start, end),
      label: `Main Season ${year - 1}/${String(year).slice(-2)}`,
    };
  }

  if (season === 'OFF_SEASON') {
    const start = utc(year, 7, 1);
    const end = utc(year, 11, 1);
    return {
      season,
      year,
      start,
      end,
      lastDay: utc(year, 10, 31),
      reportingDate: clampToPeriod(todayUtc, start, end),
      label: `Off Season ${year}`,
    };
  }

  const start = utc(year, 1, 1);
  const end = utc(year + 1, 1, 1);
  return {
    season: 'FULL_YEAR',
    year,
    start,
    end,
    lastDay: utc(year, 12, 31),
    reportingDate: clampToPeriod(todayUtc, start, end),
    label: `Full Year ${year}`,
  };
}

function clampToPeriod(today: Date, start: Date, endExclusive: Date): Date {
  const lastInclusive = new Date(endExclusive.getTime() - 86400_000);
  if (today < start) return start;
  if (today > lastInclusive) return lastInclusive;
  return today;
}

export function parseSeason(raw: string | undefined): Season {
  if (raw === 'OFF_SEASON' || raw === 'FULL_YEAR' || raw === 'MAIN_SEASON') return raw;
  return 'FULL_YEAR';
}

export function parseYear(raw: string | undefined, fallback = new Date().getUTCFullYear()): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 2015 || n > 2100) return fallback;
  return n;
}

/** Inclusive list of years offered by the period selector. */
export function yearOptions(current: number, from = 2023): number[] {
  const years: number[] = [];
  for (let y = Math.max(from, current - 3); y <= current; y += 1) years.push(y);
  return years;
}

/** Month buckets across [start, end) for trend charts and monthly packs. */
export function monthsBetween(start: Date, end: Date): Array<{ key: string; label: string; start: Date; end: Date }> {
  const out: Array<{ key: string; label: string; start: Date; end: Date }> = [];
  let cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  while (cursor < end) {
    const next = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
    out.push({
      key: `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`,
      label: cursor.toLocaleString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }),
      start: cursor,
      end: next,
    });
    cursor = next;
  }
  return out;
}

/** `dd/mm/yyyy` for consistent statement headers (UTC, deterministic SSR). */
export function formatDay(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}
```

## `src/lib/queries/control-center.ts`

```tsx
/**
 * ============================================================================
 *  CFO CONTROL CENTER — data assembly (Phase 3, Module B)
 *  ---------------------------------------------------------------------------
 *  Composes the Phase 2 engines into one typed payload for the Control Center.
 *  Every figure is produced by a pure engine or a grouped SQL aggregate — no
 *  per-row loops, no hardcoded demo values, no float arithmetic.
 *
 *  Sub-engines called in parallel:
 *    valuation-engine             → statement, EV bridge, bridge check, monthly
 *    inventory-engine             → physical position (single CTE)
 *    costing-engine               → IAS 2 unit costs per product
 *    receivables-payables-engine  → customer A/R (+ pipeline), corporate payables
 *    supplier-ledger-engine       → advances (asset) vs trade creditors (liab.)
 *    fx-engine                    → closing / average rate (throws if missing)
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import { resolvePeriod, type PeriodBounds, type Season } from '@/lib/period';
import { getValuationPayload } from '@/services/valuation-engine';
import {
  getInventoryPosition,
  type InventoryPosition,
  type ProductStagePosition,
} from '@/services/inventory-engine';
import { getPeriodCosting, type PeriodCosting, type PeriodCostingProductRow } from '@/services/costing-engine';
import {
  getReceivables,
  getCorporatePayablesPosition,
  type ReceivablesResult,
} from '@/services/receivables-payables-engine';
import { getSupplierPositions } from '@/services/supplier-ledger-engine';
import { getClosingFxRate } from '@/services/fx-engine';
import type { InventoryLedgerProduct, InventoryLedgerStageRow } from '@/lib/serializers';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s2 = (v: Decimal | string | number) => money(v).toFixed(2);
const s3 = (v: Decimal | string | number) => toDecimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);

function toDay(v: Date | string): Date {
  if (v instanceof Date) return utcDay(v);
  const [y, m, d] = v.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

// ---------------------------------------------------------------------------
//  Shape
// ---------------------------------------------------------------------------

export interface ControlCenterException {
  code: string;
  severity: 'DANGER' | 'WARNING' | 'INFO';
  rawSeverity: string;
  message: string;
  href: string;
  entity?: string;
}

export interface ControlCenterData {
  period: { season: Season; year: number; label: string; start: string; lastDay: string; reportingDate: string };
  fx: { closing: string; average: string; closingDate: string };

  ribbon: {
    periodLabel: string;
    windowLabel: string;
    closingFxLabel: string;
    bridgeTies: boolean;
    bridgeResidual: string;
    openPoPipelineCount: number;
    bridgeLabel: string;
  };

  chain: {
    rawOpeningKg: string;
    cleanOpeningKg: string;
    wasteOpeningKg: string;
    rawClosingKg: string;
    cleanClosingKg: string;
    wasteClosingKg: string;
    rawPurchasedKg: string;
    rawProcessedKg: string;
    cleanGeneratedKg: string;
    wasteGeneratedKg: string;
    cleanDispatchedKg: string;
    wasteSoldKg: string;
    unaccountedKg: string;
    cleanPlusWasteExceedsRaw: boolean;
    yieldPct: string;
    wastePct: string;
    unaccountedPct: string;
  };

  balanceSheet: {
    cashNgn: string;
    tradeReceivablesNgn: string;
    totalInventoriesNgn: string;
    totalPayablesNgn: string;
    fixedAssetsNgn: string;
    supplierCreditNgn: string;
    corporatePayablesNgn: string;
    tradeCreditorsNgn: string;
    investmentsNgn: string;
    totalAssetsNgn: string;
    netWorkingCapitalNgn: string;
    rawKg: string;
    cleanKg: string;
    wasteKg: string;
  };

  pnl: {
    netExportRevenueNgn: string;
    cogsNgn: string;
    grossProfitNgn: string;
    grossMarginPct: string;
    operatingExpensesNgn: string;
    operatingProfitNgn: string;
    operatingMarginPct: string;
    netProfitNgn: string;
    netMarginPct: string;
  };

  valuation: {
    enterpriseValueNgn: string;
    totalAssetsNgn: string;
    totalLiabilitiesNgn: string;
    residualNgn: string;
    ties: boolean;
  };

  bridge: Array<{
    label: string;
    source: string;
    kind: 'ADD' | 'SUBTRACT';
    amountNgn: string;
    runningNgn: string;
  }>;

  incomeStatement: {
    revenueNgn: string;
    wasteRevenueNgn: string;
    netExportRevenueNgn: string;
    cogsRawNgn: string;
    cogsConversionNgn: string;
    cogsWasteNrvCreditNgn: string;
    cogsNgn: string;
    grossProfitNgn: string;
    exportLogisticsNgn: string;
    adminOverheadNgn: string;
    operatingProfitNgn: string;
    directorDrawNgn: string;
    netProfitNgn: string;
  };

  monthly: Array<{ month: string; label: string; revenueNgn: string; cogsNgn: string; grossProfitNgn: string }>;
  composition: Array<{ name: string; amountNgn: string }>;
  inventoryCompositionByProduct: Array<{ name: string; amountNgn: string }>;

  ledger: InventoryLedgerProduct[];

  customers: Array<{
    customerName: string;
    legacyCode: string;
    currency: 'NGN' | 'USD';
    invoiced: string;
    paid: string;
    outstanding: string;
    outstandingNgn: string;
    oldestPoDate: string;
    openPoCount: number;
  }>;

  pipeline: Array<{
    poNumber: string;
    poDate: string;
    customerName: string;
    currency: 'NGN' | 'USD';
    totalAmount: string;
    totalAmountNgn: string;
  }>;
  pipelineTotalNgn: string;

  suppliers: Array<{
    name: string;
    legacyCode: string;
    cashFundedNgn: string;
    stockDeliveredNgn: string;
    refundsNgn: string;
    netAdvanceNgn: string;
    tradeCreditorNgn: string;
    deliveredKg: string;
  }>;

  payables: Array<{
    kind: 'CORPORATE' | 'TRADE';
    ref: string;
    creditor: string;
    obligationNgn: string;
    settledNgn: string;
    outstandingNgn: string;
    dueDate: string | null;
    daysPastDue: number | null;
    overdue: boolean;
  }>;
  payableTotals: { corporateNgn: string; tradeCreditorNgn: string; totalNgn: string; overdueNgn: string };

  banks: Array<{
    bankName: string;
    accountNumber: string;
    currency: 'NGN' | 'USD';
    closingBalance: string;
    weekEnding: string | null;
    closingNgn: string;
  }>;
  bankTotals: { ngnAccountNgn: string; usdAccountUsd: string; totalNgn: string };

  exceptions: ControlCenterException[];
}

// ---------------------------------------------------------------------------
//  Exception routing table
// ---------------------------------------------------------------------------

const EXCEPTION_ROUTES: Array<{ match: RegExp; href: string }> = [
  { match: /NEGATIVE_STOCK|NEGATIVE_WASTE|RECONCILIATION|MASS_BALANCE/i, href: '/inventory/reconciliation' },
  { match: /DISPATCH/i, href: '/logistics/dispatches' },
  { match: /OVER_PAYMENT/i, href: '/sales/customer-payments' },
  { match: /PAYABLE|MATURITY/i, href: '/finance/payables' },
  { match: /FX/i, href: '/treasury/fx-rates' },
  { match: /WORKING_CAPITAL|LIQUIDITY/i, href: '/dashboard/liquidity' },
];

export function exceptionHref(code: string): string {
  const hit = EXCEPTION_ROUTES.find((r) => r.match.test(code));
  return hit?.href ?? '/';
}

export function severityBand(raw: string): 'DANGER' | 'WARNING' | 'INFO' {
  if (raw === 'CRITICAL' || raw === 'HIGH') return 'DANGER';
  if (raw === 'MEDIUM') return 'WARNING';
  return 'INFO';
}

// ---------------------------------------------------------------------------
//  Ledger builder (pure: position + costing → DTO rows)
// ---------------------------------------------------------------------------

function stageRow(
  product: ProductStagePosition,
  stage: 'RAW' | 'CLEAN' | 'WASTE',
  openingKg: Decimal,
  inflowKg: Decimal,
  outflowKg: Decimal,
  closingKg: Decimal,
  unitCost: Decimal,
  carryingValue: Decimal,
  inflowCaption: string,
  outflowCaption: string,
): InventoryLedgerStageRow {
  const deficit = closingKg.lt(0);
  const controlStatus = deficit
    ? 'Deficit Exception'
    : stage === 'WASTE'
      ? 'NRV Basis'
      : product.exceptions.some((e) => e.severity === 'HIGH' || e.severity === 'CRITICAL') && stage === 'RAW'
        ? 'Control Review'
        : 'Reconciled';

  return {
    key: `${product.productId}:${stage}`,
    productId: product.productId,
    productName: product.name,
    legacyCode: product.legacyCode,
    stage,
    openingKg: s3(openingKg),
    openingDisplay: kgDisplay(openingKg),
    inflowKg: s3(inflowKg),
    inflowDisplay: kgDisplay(inflowKg),
    inflowCaption,
    outflowKg: s3(outflowKg),
    outflowDisplay: kgDisplay(outflowKg),
    outflowCaption,
    closingKg: s3(closingKg),
    closingDisplay: kgDisplay(closingKg),
    unitCostNgnPerKg: unitCost.toFixed(4),
    unitCostDisplay: unitCost.toFixed(2),
    carryingValueNgn: s2(carryingValue),
    carryingValueDisplay: moneyDisplay(carryingValue),
    controlStatus,
    controlTone: deficit ? 'danger' : stage === 'WASTE' ? 'ok' : 'ok',
  };
}

function kgDisplay(v: Decimal): string {
  const rounded = v.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
  const neg = rounded.isNegative();
  const [int, frac] = rounded.abs().toFixed(3).split('.');
  const grouped = (int ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${grouped}.${frac ?? '000'}`;
}

function moneyDisplay(v: Decimal): string {
  const rounded = money(v);
  const neg = rounded.isNegative();
  const [int, frac] = rounded.abs().toFixed(2).split('.');
  const grouped = (int ?? '0').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}₦${grouped}.${frac ?? '00'}`;
}

export function buildInventoryLedger(
  position: InventoryPosition,
  costing: PeriodCosting,
): InventoryLedgerProduct[] {
  const costingBy = new Map<string, PeriodCostingProductRow>(costing.products.map((p) => [p.productId, p]));

  return position.products.map((p) => {
    const c = costingBy.get(p.productId);

    // Signed reconciliation adjustments are split into the inflow/outflow legs
    // by sign — the closing balance is never clamped.
    const positive = (v: Decimal) => (v.gt(0) ? v : new Decimal(0));
    const negative = (v: Decimal) => (v.lt(0) ? v.negated() : new Decimal(0));

    // RAW
    const rawIn = p.rawPurchasedKg.plus(positive(p.rawAdjustmentKg));
    const rawOut = p.rawUsedKg.plus(negative(p.rawAdjustmentKg));
    const rawRow = stageRow(
      p, 'RAW',
      p.rawOpeningKg, rawIn, rawOut, p.rawClosingKg,
      c?.rawAvcoPerKg ?? new Decimal(0),
      c?.closingRawValueNgn ?? new Decimal(0),
      'Purchased (stock_purchases)',
      'Processed (daily_cleaning_logs)',
    );

    // CLEAN — transfers and adjustments fold into the in/out legs so the row ties exactly
    const transferIn = positive(p.cleanTransferNetKg);
    const transferOut = negative(p.cleanTransferNetKg);
    const cleanIn = p.cleanGeneratedKg.plus(transferIn).plus(positive(p.cleanAdjustmentKg));
    const cleanOut = p.cleanDispatchedKg.plus(transferOut).plus(negative(p.cleanAdjustmentKg));
    const cleanRow = stageRow(
      p, 'CLEAN',
      p.cleanOpeningKg, cleanIn, cleanOut, p.cleanClosingKg,
      c?.cleanUnitCostPerKg ?? new Decimal(0),
      c?.closingCleanValueNgn ?? new Decimal(0),
      `Generated${transferIn.gt(0) ? ' + transfers in' : ''}${p.cleanAdjustmentKg.gt(0) ? ' + adjustment' : ''}`,
      `Dispatched${transferOut.gt(0) ? ' + transfers out' : ''}${p.cleanAdjustmentKg.lt(0) ? ' + adjustment' : ''}`,
    );

    // WASTE
    const wasteIn = p.wasteGeneratedKg.plus(positive(p.wasteAdjustmentKg));
    const wasteOut = p.wasteSoldKg.plus(negative(p.wasteAdjustmentKg));
    const wasteRow = stageRow(
      p, 'WASTE',
      p.wasteOpeningKg, wasteIn, wasteOut, p.wasteClosingKg,
      c?.wasteNrvPerKg ?? new Decimal(0),
      c?.closingWasteValueNgn ?? new Decimal(0),
      'Generated by-products (8 grades)',
      'Sold (waste_sales)',
    );

    return {
      productId: p.productId,
      legacyCode: p.legacyCode,
      productName: p.name,
      yieldPct: p.yieldPct,
      wastePct: p.wastePct,
      unaccountedPct: p.unaccountedPct,
      stages: [rawRow, cleanRow, wasteRow],
      hasException: p.exceptions.some((e) => e.severity === 'CRITICAL' || e.severity === 'HIGH'),
    };
  });
}

// ---------------------------------------------------------------------------
//  Main loader
// ---------------------------------------------------------------------------

interface CustomerLookupRow {
  id: string;
  company_name: string | null;
  buyer_name: string;
  legacy_customer_code: string | null;
}

interface BankRow {
  bank_name: string;
  account_number: string;
  currency: 'NGN' | 'USD';
  closing_balance: string | null;
  week_ending: Date | string | null;
}

export async function getControlCenterData(
  season: Season,
  year: number,
  now = new Date(),
): Promise<ControlCenterData> {
  const period: PeriodBounds = resolvePeriod(season, year, now);
  const start = utcDay(period.start);
  const end = utcDay(period.end);
  const reportingDate = utcDay(period.reportingDate);
  const lastDay = utcDay(period.lastDay);

  const closingFxRow = await getClosingFxRate(reportingDate);
  const closingFx = toDecimal(closingFxRow.rateNgnPerUsd);

  const [
    payload,
    position,
    costing,
    receivables,
    payablesPosition,
    supplierOverview,
    bankRows,
    payableTxnRows,
  ] = await Promise.all([
    getValuationPayload(start, end, reportingDate, { season, label: period.label }),
    getInventoryPosition(start, end),
    getPeriodCosting(start, end),
    getReceivables(reportingDate, closingFx, { onOrBefore: reportingDate }),
    getCorporatePayablesPosition(reportingDate),
    getSupplierPositions(lastDay),
    // Latest weekly closing balance per active account, as of period end.
    db.$queryRawUnsafe<BankRow[]>(
      `SELECT b.bank_name, b.account_number, b.currency::text AS currency,
              cb.closing_balance::text AS closing_balance, cb.week_ending
       FROM bank_accounts b
       LEFT JOIN LATERAL (
         SELECT x.closing_balance, x.week_ending
         FROM bank_closing_balances x
         WHERE x.bank_account_id = b.id AND x.week_ending <= $1::date
         ORDER BY x.week_ending DESC
         LIMIT 1
       ) cb ON TRUE
       WHERE b.is_active = TRUE
       ORDER BY b.currency, b.bank_name`,
      lastDay,
    ),
    // Cash funded vs refunded per supplier — one grouped query.
    db.$queryRawUnsafe<Array<{ supplier_id: string; disbursed: string; refunded: string }>>(
      `SELECT supplier_id,
              COALESCE(SUM(CASE WHEN entry_type = 'DISBURSEMENT' THEN amount_ngn ELSE 0 END), 0)::text AS disbursed,
              COALESCE(SUM(CASE WHEN entry_type = 'REFUND' THEN ABS(amount_ngn) ELSE 0 END), 0)::text AS refunded
       FROM supplier_advances
       WHERE transaction_date <= $1::date
       GROUP BY supplier_id`,
      lastDay,
    ),
  ]);

  const customerLookup = await loadCustomerLookup(receivables);

  // ---------------- Physical movement chain ----------------
  const tot = {
    rawPurchased: position.products.reduce((a, p) => a.plus(p.rawPurchasedKg), new Decimal(0)),
    rawUsed: position.products.reduce((a, p) => a.plus(p.rawUsedKg), new Decimal(0)),
    cleanGen: position.products.reduce((a, p) => a.plus(p.cleanGeneratedKg), new Decimal(0)),
    wasteGen: position.products.reduce((a, p) => a.plus(p.wasteGeneratedKg), new Decimal(0)),
    cleanDisp: position.products.reduce((a, p) => a.plus(p.cleanDispatchedKg), new Decimal(0)),
    wasteSold: position.products.reduce((a, p) => a.plus(p.wasteSoldKg), new Decimal(0)),
    unaccounted: position.products.reduce((a, p) => a.plus(p.unaccountedKg), new Decimal(0)),
  };

  const yieldPct = tot.rawUsed.gt(0) ? tot.cleanGen.div(tot.rawUsed).times(100) : new Decimal(0);
  const wastePct = tot.rawUsed.gt(0) ? tot.wasteGen.div(tot.rawUsed).times(100) : new Decimal(0);
  const unaccountedPct = tot.rawUsed.gt(0)
    ? new Decimal(100).minus(yieldPct).minus(wastePct)
    : new Decimal(0);
  const overExplained = tot.cleanGen.plus(tot.wasteGen).gt(tot.rawUsed);

  // ---------------- Ledger ----------------
  const ledger = buildInventoryLedger(position, costing);

  // ---------------- Inventory composition by product (value) ----------------
  const inventoryCompositionByProduct = costing.products
    .map((p) => ({
      name: `${p.legacyCode} · ${p.name}`,
      amountNgn: s2(
        p.closingRawValueNgn.plus(p.closingCleanValueNgn).plus(p.closingWasteValueNgn),
      ),
    }))
    .filter((r) => toDecimal(r.amountNgn).gt(0));

  const composition = [
    { name: 'Raw (AVCO)', amountNgn: s2(payload.balanceSheet.inventories.rawValueNgn) },
    { name: 'Clean (IAS 2 cost)', amountNgn: s2(payload.balanceSheet.inventories.cleanValueNgn) },
    { name: 'Waste (NRV)', amountNgn: s2(payload.balanceSheet.inventories.wasteValueNgn) },
  ].filter((r) => toDecimal(r.amountNgn).gt(0));

  // ---------------- Customer receivables (grouped from engine positions) ----------------
  interface CustAcc {
    customerName: string;
    legacyCode: string;
    currency: 'NGN' | 'USD';
    invoiced: Decimal;
    paid: Decimal;
    outstanding: Decimal;
    outstandingNgn: Decimal;
    oldestPoDate: Date;
    openPoCount: number;
  }
  const custAcc = new Map<string, CustAcc>();
  for (const po of receivables.openReceivables) {
    const info = customerLookup.get(po.id);
    const key = `${info?.customerId ?? po.id}::${po.currency}`;
    const prev = custAcc.get(key);
    if (prev) {
      prev.invoiced = prev.invoiced.plus(po.totalAmount);
      prev.paid = prev.paid.plus(po.receivedInPoCurrency);
      prev.outstanding = prev.outstanding.plus(po.outstandingInPoCurrency);
      prev.outstandingNgn = prev.outstandingNgn.plus(po.outstandingNgn);
      prev.openPoCount += 1;
      if (po.poDate < prev.oldestPoDate) prev.oldestPoDate = po.poDate;
    } else {
      custAcc.set(key, {
        customerName: info?.name ?? 'Unknown customer',
        legacyCode: info?.code ?? '—',
        currency: po.currency,
        invoiced: po.totalAmount,
        paid: po.receivedInPoCurrency,
        outstanding: po.outstandingInPoCurrency,
        outstandingNgn: po.outstandingNgn,
        oldestPoDate: po.poDate,
        openPoCount: 1,
      });
    }
  }
  const customers = [...custAcc.values()]
    .sort((a, b) => b.outstandingNgn.comparedTo(a.outstandingNgn))
    .map((c) => ({
      customerName: c.customerName,
      legacyCode: c.legacyCode,
      currency: c.currency,
      invoiced: s2(c.invoiced),
      paid: s2(c.paid),
      outstanding: s2(c.outstanding),
      outstandingNgn: s2(c.outstandingNgn),
      oldestPoDate: c.oldestPoDate.toISOString().slice(0, 10),
      openPoCount: c.openPoCount,
    }));

  const pipeline = receivables.poPipeline
    .map((p) => {
      const info = customerLookup.get(p.id);
      return {
        poNumber: p.poNumber,
        poDate: p.poDate.toISOString().slice(0, 10),
        customerName: info?.name ?? 'Unknown customer',
        currency: p.currency,
        totalAmount: s2(p.totalAmount),
        totalAmountNgn: s2(p.totalAmountNgn),
      };
    })
    .sort((a, b) => toDecimal(b.totalAmountNgn).comparedTo(toDecimal(a.totalAmountNgn)));

  // ---------------- Suppliers ----------------
  const txnBy = new Map<string, { disbursed: Decimal; refunded: Decimal }>();
  for (const r of payableTxnRows as unknown as Array<{ supplier_id: string; disbursed: string; refunded: string }>) {
    txnBy.set(r.supplier_id, { disbursed: toDecimal(r.disbursed), refunded: toDecimal(r.refunded) });
  }
  const suppliers = supplierOverview.suppliers
    .filter((s) => !s.totalAdvancesNetNgn.isZero() || !s.totalDeliveredNgn.isZero())
    .sort((a, b) =>
      b.prepaidAdvanceNgn.plus(b.totalDeliveredNgn).comparedTo(a.prepaidAdvanceNgn.plus(a.totalDeliveredNgn)),
    )
    .map((s) => {
      const txn = txnBy.get(s.supplierId);
      return {
        name: s.name,
        legacyCode: s.legacyCode ?? '—',
        cashFundedNgn: s2(txn?.disbursed ?? new Decimal(0)),
        stockDeliveredNgn: s2(s.totalDeliveredNgn),
        refundsNgn: s2(txn?.refunded ?? new Decimal(0)),
        netAdvanceNgn: s2(s.prepaidAdvanceNgn),
        tradeCreditorNgn: s2(s.tradeCreditorNgn),
        deliveredKg: s3(s.totalDeliveredKg),
      };
    });

  // ---------------- Liability schedule ----------------
  const payableRows: ControlCenterData['payables'] = payablesPosition.positions.map((p) => ({
    kind: 'CORPORATE' as const,
    ref: p.payableRef,
    creditor: p.creditorName,
    obligationNgn: s2(p.totalObligationNgn),
    settledNgn: s2(p.settledNgn),
    outstandingNgn: s2(p.outstandingNgn),
    dueDate: p.dueDate ? p.dueDate.toISOString().slice(0, 10) : null,
    daysPastDue: p.dueDate ? p.daysPastDue : null,
    overdue: p.overdue,
  }));

  const tradeRows: ControlCenterData['payables'] = supplierOverview.suppliers
    .filter((s) => s.tradeCreditorNgn.gt(0))
    .sort((a, b) => b.tradeCreditorNgn.comparedTo(a.tradeCreditorNgn))
    .map((s) => ({
      kind: 'TRADE' as const,
      ref: s.legacyCode ?? s.supplierId.slice(0, 8),
      creditor: s.name,
      obligationNgn: s2(s.totalDeliveredNgn),
      settledNgn: s2(s.totalAdvancesNetNgn),
      outstandingNgn: s2(s.tradeCreditorNgn),
      dueDate: null,
      daysPastDue: null,
      overdue: false,
    }));

  const payables = [...payableRows.sort((a, b) => toDecimal(b.outstandingNgn).comparedTo(toDecimal(a.outstandingNgn))), ...tradeRows];

  // ---------------- Banks ----------------
  let ngnAccountNgn = new Decimal(0);
  let usdAccountUsd = new Decimal(0);
  const banks = bankRows.map((b) => {
    const bal = toDecimal(b.closing_balance ?? '0');
    if (b.currency === 'USD') usdAccountUsd = usdAccountUsd.plus(bal);
    else ngnAccountNgn = ngnAccountNgn.plus(bal);
    const closingNgn = b.currency === 'USD' ? usdToNgn(bal, closingFx) : bal;
    return {
      bankName: b.bank_name,
      accountNumber: b.account_number,
      currency: b.currency,
      closingBalance: s2(bal),
      weekEnding: b.week_ending ? toDay(b.week_ending).toISOString().slice(0, 10) : null,
      closingNgn: s2(closingNgn),
    };
  });
  const bankTotalNgn = ngnAccountNgn.plus(usdToNgn(usdAccountUsd, closingFx));

  // ---------------- Exceptions ----------------
  const exceptions: ControlCenterException[] = payload.exceptions.map((e) => ({
    code: e.code,
    severity: severityBand(e.severity),
    rawSeverity: e.severity,
    message: e.message,
    href: exceptionHref(e.code),
  }));
  if (payload.balanceSheet.netWorkingCapitalNgn.lt(0)) {
    exceptions.push({
      code: 'WORKING_CAPITAL_SHORTFALL',
      severity: 'WARNING',
      rawSeverity: 'MEDIUM',
      message:
        `Net working capital is negative (${payload.balanceSheet.netWorkingCapitalNgn.toFixed(2)} NGN): ` +
        'current payables and trade creditors exceed cash, receivables, advances and inventories.',
      href: '/dashboard/liquidity',
    });
  }
  if (!payload.bridgeCheck.ties) {
    exceptions.push({
      code: 'VALUATION_BRIDGE_VARIANCE',
      severity: 'DANGER',
      rawSeverity: 'CRITICAL',
      message: `Asset-backed valuation bridge does not tie: residual ${payload.bridgeCheck.residualNgn.toFixed(2)} NGN.`,
      href: '/',
    });
  }

  // ---------------- Bridge with source labels ----------------
  const bridgeSources: Record<string, string> = {
    'Fixed Assets (NBV)': 'fixed_assets.net_book_value_ngn',
    'Inventories': 'stock_purchases · daily_cleaning_logs · waste_sales (IAS 2)',
    'Supplier Credit (Advances)': 'supplier_advances − stock_purchases (prepaid)',
    'Bank Balances': 'bank_closing_balances (latest weekly) @ closing FX',
    'Trade Receivables': 'purchase_orders − customer_payments (approved)',
    'Investments': 'investments.current_value @ closing FX',
    'Corporate Payables': 'corporate_payables − payable_settlements',
    'Trade Creditors': 'suppliers: deliveries in excess of advances',
  };

  const is = payload.incomeStatement;
  const opex = is.exportLogisticsNgn.plus(is.adminOverheadNgn);
  const grossMargin = is.netExportRevenueNgn.gt(0) ? is.grossProfitNgn.div(is.netExportRevenueNgn).times(100) : new Decimal(0);
  const opMargin = is.netExportRevenueNgn.gt(0) ? is.operatingProfitNgn.div(is.netExportRevenueNgn).times(100) : new Decimal(0);
  const netMargin = is.netExportRevenueNgn.gt(0) ? is.netProfitNgn.div(is.netExportRevenueNgn).times(100) : new Decimal(0);
  const pctStr = (v: Decimal) => `${v.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)}%`;

  const fmtDay = (d: Date) => d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });

  return {
    period: {
      season,
      year,
      label: period.label,
      start: start.toISOString().slice(0, 10),
      lastDay: lastDay.toISOString().slice(0, 10),
      reportingDate: reportingDate.toISOString().slice(0, 10),
    },
    fx: {
      closing: closingFx.toFixed(4),
      average: payload.fx.average.toFixed(4),
      closingDate: closingFxRow.effectiveDate.toISOString().slice(0, 10),
    },
    ribbon: {
      periodLabel: period.label,
      windowLabel: `${fmtDay(start)} — ${fmtDay(lastDay)}`,
      closingFxLabel: `₦${closingFx.toFixed(2)} / USD`,
      bridgeTies: payload.bridgeCheck.ties,
      bridgeResidual: payload.bridgeCheck.residualNgn.toFixed(2),
      openPoPipelineCount: receivables.poPipeline.length,
      bridgeLabel: payload.bridgeCheck.ties ? 'Balanced' : 'Variance Detected',
    },
    chain: {
      rawOpeningKg: s3(position.totals.rawOpeningKg),
      cleanOpeningKg: s3(position.totals.cleanOpeningKg),
      wasteOpeningKg: s3(position.totals.wasteOpeningKg),
      rawClosingKg: s3(position.totals.rawClosingKg),
      cleanClosingKg: s3(position.totals.cleanClosingKg),
      wasteClosingKg: s3(position.totals.wasteClosingKg),
      rawPurchasedKg: s3(tot.rawPurchased),
      rawProcessedKg: s3(tot.rawUsed),
      cleanGeneratedKg: s3(tot.cleanGen),
      wasteGeneratedKg: s3(tot.wasteGen),
      cleanDispatchedKg: s3(tot.cleanDisp),
      wasteSoldKg: s3(tot.wasteSold),
      unaccountedKg: s3(tot.unaccounted),
      cleanPlusWasteExceedsRaw: overExplained,
      yieldPct: pctStr(yieldPct),
      wastePct: pctStr(wastePct),
      unaccountedPct: pctStr(unaccountedPct),
    },
    balanceSheet: {
      cashNgn: s2(payload.balanceSheet.bankBalancesNgn),
      tradeReceivablesNgn: s2(payload.balanceSheet.tradeReceivablesNgn),
      totalInventoriesNgn: s2(payload.balanceSheet.inventories.totalNgn),
      totalPayablesNgn: s2(payload.balanceSheet.totalPayablesNgn),
      fixedAssetsNgn: s2(payload.balanceSheet.fixedAssetsNgn),
      supplierCreditNgn: s2(payload.balanceSheet.supplierAdvancesNgn),
      corporatePayablesNgn: s2(payload.balanceSheet.corporatePayablesNgn),
      tradeCreditorsNgn: s2(payload.balanceSheet.tradeCreditorsNgn),
      investmentsNgn: s2(payload.balanceSheet.investmentsNgn),
      totalAssetsNgn: s2(payload.balanceSheet.totalAssetsNgn),
      netWorkingCapitalNgn: s2(payload.balanceSheet.netWorkingCapitalNgn),
      rawKg: s3(payload.balanceSheet.inventories.rawKg),
      cleanKg: s3(payload.balanceSheet.inventories.cleanKg),
      wasteKg: s3(payload.balanceSheet.inventories.wasteKg),
    },
    pnl: {
      netExportRevenueNgn: s2(is.netExportRevenueNgn),
      cogsNgn: s2(is.cogsNgn),
      grossProfitNgn: s2(is.grossProfitNgn),
      grossMarginPct: pctStr(grossMargin),
      operatingExpensesNgn: s2(opex),
      operatingProfitNgn: s2(is.operatingProfitNgn),
      operatingMarginPct: pctStr(opMargin),
      netProfitNgn: s2(is.netProfitNgn),
      netMarginPct: pctStr(netMargin),
    },
    valuation: {
      enterpriseValueNgn: s2(payload.valuation.enterpriseValueNgn),
      totalAssetsNgn: s2(payload.valuation.totalAssetsNgn),
      totalLiabilitiesNgn: s2(payload.valuation.totalLiabilitiesNgn),
      residualNgn: payload.bridgeCheck.residualNgn.toFixed(2),
      ties: payload.bridgeCheck.ties,
    },
    bridge: payload.bridge.map((s) => ({
      label: s.label,
      source: bridgeSources[s.label] ?? 'ledger',
      kind: s.kind,
      amountNgn: s2(s.amountNgn),
      runningNgn: s2(s.runningNgn),
    })),
    incomeStatement: {
      revenueNgn: s2(is.revenueNgn),
      wasteRevenueNgn: s2(is.wasteRevenueNgn),
      netExportRevenueNgn: s2(is.netExportRevenueNgn),
      cogsRawNgn: s2(is.cogsRawNgn),
      cogsConversionNgn: s2(is.cogsConversionNgn),
      cogsWasteNrvCreditNgn: s2(is.cogsWasteNrvCreditNgn),
      cogsNgn: s2(is.cogsNgn),
      grossProfitNgn: s2(is.grossProfitNgn),
      exportLogisticsNgn: s2(is.exportLogisticsNgn),
      adminOverheadNgn: s2(is.adminOverheadNgn),
      operatingProfitNgn: s2(is.operatingProfitNgn),
      directorDrawNgn: s2(is.directorDrawNgn),
      netProfitNgn: s2(is.netProfitNgn),
    },
    monthly: payload.monthly.map((m) => ({
      month: m.month,
      label: m.label,
      revenueNgn: s2(m.revenueNgn),
      cogsNgn: s2(m.cogsNgn),
      grossProfitNgn: s2(m.grossProfitNgn),
    })),
    composition,
    inventoryCompositionByProduct,
    ledger,
    customers,
    pipeline,
    pipelineTotalNgn: s2(receivables.pipelineTotalNgn),
    suppliers,
    payables,
    payableTotals: {
      corporateNgn: s2(payablesPosition.totalOutstandingNgn),
      tradeCreditorNgn: s2(supplierOverview.totals.tradeCreditorNgn),
      totalNgn: s2(payablesPosition.totalOutstandingNgn.plus(supplierOverview.totals.tradeCreditorNgn)),
      overdueNgn: s2(payablesPosition.overduePayablesNgn),
    },
    banks,
    bankTotals: {
      ngnAccountNgn: s2(ngnAccountNgn),
      usdAccountUsd: s2(usdAccountUsd),
      totalNgn: s2(bankTotalNgn),
    },
    exceptions,
  };
}

async function loadCustomerLookup(
  receivables: ReceivablesResult,
): Promise<Map<string, { customerId: string; name: string; code: string }>> {
  const ids = [...new Set([...receivables.openReceivables.map((p) => p.id), ...receivables.poPipeline.map((p) => p.id)])];
  if (ids.length === 0) return new Map();

  const rows = await db.$queryRawUnsafe<Array<CustomerLookupRow & { po_id: string }>>(
    `SELECT po.id AS po_id, c.id, c.company_name, c.buyer_name, c.legacy_customer_code
     FROM purchase_orders po
     JOIN customers c ON c.id = po.customer_id
     WHERE po.id = ANY($1::uuid[])`,
    ids,
  );

  const map = new Map<string, { customerId: string; name: string; code: string }>();
  for (const r of rows) {
    map.set(r.po_id, {
      customerId: r.id,
      name: r.company_name ?? r.buyer_name,
      code: r.legacy_customer_code ?? '—',
    });
  }
  return map;
}

/** Re-exported for the Stock dashboard: waste-grade matrix + milling efficiency. */
export interface WasteMatrixRow {
  grade: string;
  label: string;
  openingKg: string;
  generatedKg: string;
  soldKg: string;
  adjustmentKg: string;
  closingKg: string;
}

export const WASTE_GRADE_LABELS: Record<string, string> = {
  RED_GUM: 'Red Gum',
  DANGER: 'Danger',
  STONE_GUM: 'Stone Gum',
  TSAKI: 'Tsaki',
  DUST: 'Dust',
  GRADE_3: 'Grade 3',
  POWDER: 'Powder',
  GRADE_2_SPECIAL: 'Grade 2 Special',
};

export function buildWasteMatrix(position: InventoryPosition): WasteMatrixRow[] {
  const order = Object.keys(WASTE_GRADE_LABELS);
  const acc = new Map<string, { opening: Decimal; generated: Decimal; sold: Decimal; adjustment: Decimal; closing: Decimal }>();

  for (const p of position.products) {
    for (const g of p.wasteByGrade) {
      const grade = String(g.wasteGrade);
      const prev = acc.get(grade) ?? {
        opening: new Decimal(0), generated: new Decimal(0), sold: new Decimal(0),
        adjustment: new Decimal(0), closing: new Decimal(0),
      };
      prev.opening = prev.opening.plus(g.openingKg);
      prev.generated = prev.generated.plus(g.generatedKg);
      prev.sold = prev.sold.plus(g.soldKg);
      prev.adjustment = prev.adjustment.plus(g.adjustmentKg);
      prev.closing = prev.closing.plus(g.closingKg);
      acc.set(grade, prev);
    }
  }

  const grades = [...new Set([...order.filter((g) => acc.has(g)), ...acc.keys()])];
  return grades.map((grade) => {
    const a = acc.get(grade) ?? {
      opening: new Decimal(0), generated: new Decimal(0), sold: new Decimal(0),
      adjustment: new Decimal(0), closing: new Decimal(0),
    };
    return {
      grade,
      label: WASTE_GRADE_LABELS[grade] ?? grade.replaceAll('_', ' '),
      openingKg: s3(a.opening),
      generatedKg: s3(a.generated),
      soldKg: s3(a.sold),
      adjustmentKg: s3(a.adjustment),
      closingKg: s3(a.closing),
    };
  });
}

export async function getClosingFxFor(day: Date): Promise<Decimal> {
  const row = await getClosingFxRate(utcDay(day));
  return toDecimal(row.rateNgnPerUsd);
}
```

## `src/lib/queries/stock-dashboard.ts`

```tsx
/**
 * ============================================================================
 *  STOCK & MILLING DASHBOARD — data assembly (Phase 3, Module B)
 *  ---------------------------------------------------------------------------
 *  Accessible to ALL authenticated roles (DIRECTOR, CFO, HOD, OPERATIONS).
 *
 *  Two grouped queries + the single inventory-position CTE:
 *    1. `getInventoryPosition` — RAW / CLEAN / WASTE physical balances
 *       including the full 8-grade by-product matrix.
 *    2. Daily cleaning logs grouped by product — raw used, clean output,
 *       per-grade waste columns and unseen loss → milling efficiency.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';
import { getInventoryPosition, type InventoryPosition } from '@/services/inventory-engine';
import { buildWasteMatrix, type WasteMatrixRow } from '@/lib/queries/control-center';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s3 = (v: Decimal | string) => toDecimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);

function pctStr(part: Decimal, whole: Decimal): string {
  if (whole.lte(0)) return '0.00%';
  return `${part.div(whole).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}%`;
}

export interface MillingRow {
  productId: string;
  legacyCode: string;
  productName: string;
  rawUsedKg: string;
  cleanGeneratedKg: string;
  wasteGeneratedKg: string;
  unseenKg: string;
  cleanYieldPct: string;
  wastePct: string;
  unseenPct: string;
  cleanYieldAxis: number;
  wasteAxis: number;
  unseenAxis: number;
}

export interface StockDashboardData {
  warehouses: {
    raw: { openingKg: string; closingKg: string; closingMt: string; deficit: boolean };
    clean: { openingKg: string; closingKg: string; closingMt: string; deficit: boolean };
    waste: { openingKg: string; closingKg: string; closingMt: string; deficit: boolean };
  };
  wasteMatrix: WasteMatrixRow[];
  wasteTotals: { generatedKg: string; soldKg: string; closingKg: string };
  milling: MillingRow[];
  millingTotals: {
    rawUsedKg: string;
    cleanGeneratedKg: string;
    wasteGeneratedKg: string;
    unseenKg: string;
    cleanYieldPct: string;
    wastePct: string;
    unseenPct: string;
  };
  exceptions: Array<{ code: string; severity: string; message: string }>;
}

interface MillingDbRow {
  product_id: string;
  legacy_code: string;
  name: string;
  raw_used_kg: string;
  clean_output_kg: string;
  waste_kg: string;
  unseen_kg: string;
}

export async function getStockDashboardData(periodStart: Date, periodEnd: Date): Promise<StockDashboardData> {
  const start = utcDay(periodStart);
  const end = utcDay(periodEnd);

  const [position, millingRows] = await Promise.all([
    getInventoryPosition(start, end),
    db.$queryRawUnsafe<MillingDbRow[]>(
      `SELECT l.product_id, p.legacy_code, p.name,
              COALESCE(SUM(l.raw_used_kg), 0)::text AS raw_used_kg,
              COALESCE(SUM(l.clean_output_kg), 0)::text AS clean_output_kg,
              COALESCE(SUM(l.red_gum_kg + l.danger_kg + l.stone_gum_kg + l.tsaki_kg
                         + l.dust_kg + l.grade_3_kg + l.powder_kg + l.grade_2_special_kg), 0)::text AS waste_kg,
              COALESCE(SUM(l.unseen_loss_kg), 0)::text AS unseen_kg
       FROM daily_cleaning_logs l
       JOIN products p ON p.id = l.product_id
       WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
         AND l.production_date >= $1::date AND l.production_date < $2::date
       GROUP BY l.product_id, p.legacy_code, p.name
       ORDER BY p.legacy_code`,
      start, end,
    ),
  ]);

  const pos = position as InventoryPosition;

  const rawTotal = pos.products.reduce(
    (acc, p) => ({
      opening: acc.opening.plus(p.rawOpeningKg),
      closing: acc.closing.plus(p.rawClosingKg),
    }),
    { opening: new Decimal(0), closing: new Decimal(0) },
  );
  const cleanTotal = pos.products.reduce(
    (acc, p) => ({
      opening: acc.opening.plus(p.cleanOpeningKg),
      closing: acc.closing.plus(p.cleanClosingKg),
    }),
    { opening: new Decimal(0), closing: new Decimal(0) },
  );
  const wasteTotal = pos.products.reduce(
    (acc, p) => ({
      opening: acc.opening.plus(p.wasteOpeningKg),
      closing: acc.closing.plus(p.wasteClosingKg),
    }),
    { opening: new Decimal(0), closing: new Decimal(0) },
  );

  const wasteMatrix = buildWasteMatrix(pos);
  const wasteTotals = wasteMatrix.reduce(
    (acc, r) => ({
      generated: acc.generated.plus(toDecimal(r.generatedKg)),
      sold: acc.sold.plus(toDecimal(r.soldKg)),
      closing: acc.closing.plus(toDecimal(r.closingKg)),
    }),
    { generated: new Decimal(0), sold: new Decimal(0), closing: new Decimal(0) },
  );

  let rawUsed = new Decimal(0);
  let cleanGen = new Decimal(0);
  let wasteGen = new Decimal(0);
  let unseen = new Decimal(0);

  const milling: MillingRow[] = millingRows.map((r) => {
    const raw = toDecimal(r.raw_used_kg);
    const clean = toDecimal(r.clean_output_kg);
    const waste = toDecimal(r.waste_kg);
    const unseenKg = toDecimal(r.unseen_kg);
    rawUsed = rawUsed.plus(raw);
    cleanGen = cleanGen.plus(clean);
    wasteGen = wasteGen.plus(waste);
    unseen = unseen.plus(unseenKg);
    return {
      productId: r.product_id,
      legacyCode: r.legacy_code,
      productName: r.name,
      rawUsedKg: s3(raw),
      cleanGeneratedKg: s3(clean),
      wasteGeneratedKg: s3(waste),
      unseenKg: s3(unseenKg),
      cleanYieldPct: pctStr(clean, raw),
      wastePct: pctStr(waste, raw),
      unseenPct: pctStr(unseenKg, raw),
      cleanYieldAxis: raw.gt(0) ? clean.div(raw).times(100).toDecimalPlaces(2).toNumber() : 0,
      wasteAxis: raw.gt(0) ? waste.div(raw).times(100).toDecimalPlaces(2).toNumber() : 0,
      unseenAxis: raw.gt(0) ? unseenKg.div(raw).times(100).toDecimalPlaces(2).toNumber() : 0,
    };
  });

  return {
    warehouses: {
      raw: {
        openingKg: s3(rawTotal.opening),
        closingKg: s3(rawTotal.closing),
        closingMt: s3(rawTotal.closing.div(1000)),
        deficit: rawTotal.closing.lt(0),
      },
      clean: {
        openingKg: s3(cleanTotal.opening),
        closingKg: s3(cleanTotal.closing),
        closingMt: s3(cleanTotal.closing.div(1000)),
        deficit: cleanTotal.closing.lt(0),
      },
      waste: {
        openingKg: s3(wasteTotal.opening),
        closingKg: s3(wasteTotal.closing),
        closingMt: s3(wasteTotal.closing.div(1000)),
        deficit: wasteTotal.closing.lt(0),
      },
    },
    wasteMatrix,
    wasteTotals: {
      generatedKg: s3(wasteTotals.generated),
      soldKg: s3(wasteTotals.sold),
      closingKg: s3(wasteTotals.closing),
    },
    milling,
    millingTotals: {
      rawUsedKg: s3(rawUsed),
      cleanGeneratedKg: s3(cleanGen),
      wasteGeneratedKg: s3(wasteGen),
      unseenKg: s3(unseen),
      cleanYieldPct: pctStr(cleanGen, rawUsed),
      wastePct: pctStr(wasteGen, rawUsed),
      unseenPct: pctStr(unseen, rawUsed),
    },
    exceptions: pos.exceptions.map((e) => ({ code: e.code, severity: e.severity, message: e.message })),
  };
}
```

## `src/lib/queries/liquidity.ts`

```tsx
/**
 * ============================================================================
 *  LIQUIDITY & WORKING CAPITAL — data assembly (Phase 3, Module B)
 *  ---------------------------------------------------------------------------
 *  DIRECTOR / CFO only. Everything is computed with `Decimal`; ratios are
 *  returned as exact 2dp strings. No float arithmetic on money.
 *
 *  Inputs (all grouped queries / engines, never per-row loops):
 *    • bank_accounts + latest bank_closing_balances (≤ reporting date)
 *    • receivables-payables-engine  → A/R aging + corporate payable maturity
 *    • supplier-ledger-engine       → trade creditors
 *    • inventory-engine             → inventory carrying value at cost/NRV
 *    • expenses                     → monthly OpEx burn (trailing 6 calendar months)
 *    • imprest_transactions         → petty-cash float inflows vs repayments
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import { getClosingFxRate } from '@/services/fx-engine';
import { getReceivables, getCorporatePayablesPosition } from '@/services/receivables-payables-engine';
import { getSupplierPositions } from '@/services/supplier-ledger-engine';
import { getPeriodCosting } from '@/services/costing-engine';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s2 = (v: Decimal | string | number) => money(v).toFixed(2);
const ratioStr = (num: Decimal, den: Decimal): string => {
  if (den.lte(0)) return '—';
  return `${num.div(den).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}×`;
};

export interface LiquidityData {
  asOf: string;
  fx: { closing: string; closingDate: string };

  cash: {
    ngnCash: string;
    usdCash: string;
    usdCashNgn: string;
    totalNgn: string;
  };

  burn: {
    avgMonthlyOpexNgn: string;
    monthsObserved: number;
    runwayMonths: string;
    runwayStatus: 'healthy' | 'watch' | 'critical' | 'no-burn';
  };

  workingCapital: {
    cashNgn: string;
    receivablesNgn: string;
    inventoryNgn: string;
    currentAssetsNgn: string;
    corporatePayablesNgn: string;
    tradeCreditorsNgn: string;
    currentLiabilitiesNgn: string;
    netWorkingCapitalNgn: string;
  };

  ratios: {
    current: string;
    quick: string;
    cash: string;
  };

  ladder: Array<{
    window: '0–30 days' | '31–60 days' | '61–90 days' | '90+ days';
    payablesNgn: string;
    receivablesNgn: string;
    netNgn: string;
  }>;

  payables: Array<{
    ref: string;
    creditor: string;
    outstandingNgn: string;
    dueDate: string | null;
    daysToDue: number | null;
    overdue: boolean;
    window: '0–30 days' | '31–60 days' | '61–90 days' | '90+ days' | 'CURRENT';
  }>;

  receivables: Array<{
    poNumber: string;
    customerName: string;
    poDate: string;
    currency: 'NGN' | 'USD';
    outstanding: string;
    outstandingNgn: string;
    ageDays: number;
    bucket: string;
  }>;

  imprest: {
    accounts: Array<{ code: string; custodian: string; floatCeilingNgn: string; fundedNgn: string; repaidNgn: string; balanceNgn: string }>;
    fundingNgn: string;
    repaymentsNgn: string;
    netFloatNgn: string;
  };

  exceptions: Array<{ code: string; severity: 'DANGER' | 'WARNING' | 'INFO'; message: string; href: string }>;
}

interface BankRow {
  bank_name: string;
  currency: 'NGN' | 'USD';
  closing_balance: string | null;
}

interface ImprestRow {
  account_code: string;
  custodian_name: string;
  float_ceiling_ngn: string;
  funding_ngn: string;
  repaid_ngn: string;
}

type LadderWindow = LiquidityData['ladder'][number]['window'];

function windowOf(daysToDue: number | null): LadderWindow {
  if (daysToDue === null) return '90+ days';
  if (daysToDue > 0) return '0–30 days'; // overdue obligations are due immediately
  const ahead = -daysToDue;
  if (ahead <= 30) return '0–30 days';
  if (ahead <= 60) return '31–60 days';
  if (ahead <= 90) return '61–90 days';
  return '90+ days';
}

const AGING_TO_WINDOW: Record<string, LadderWindow> = {
  CURRENT: '0–30 days',
  DAYS_1_30: '0–30 days',
  DAYS_31_60: '31–60 days',
  DAYS_61_90: '61–90 days',
  DAYS_90_PLUS: '90+ days',
};

export async function getLiquidityData(asOfInput = new Date()): Promise<LiquidityData> {
  const asOf = utcDay(asOfInput);
  const fxRow = await getClosingFxRate(asOf);
  const closingFx = toDecimal(fxRow.rateNgnPerUsd);

  const trailingStart = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - 5, 1));

  const [bankRows, receivables, payablePos, supplierOverview, costing, burnRows, imprestRows] = await Promise.all([
    db.$queryRawUnsafe<BankRow[]>(
      `SELECT b.bank_name, b.currency::text AS currency,
              cb.closing_balance::text AS closing_balance
       FROM bank_accounts b
       LEFT JOIN LATERAL (
         SELECT x.closing_balance
         FROM bank_closing_balances x
         WHERE x.bank_account_id = b.id AND x.week_ending <= $1::date
         ORDER BY x.week_ending DESC
         LIMIT 1
       ) cb ON TRUE
       WHERE b.is_active = TRUE`,
      asOf,
    ),
    getReceivables(asOf, closingFx, { onOrBefore: asOf }),
    getCorporatePayablesPosition(asOf),
    getSupplierPositions(asOf),
    getPeriodCosting(new Date(Date.UTC(asOf.getUTCFullYear(), 0, 1)), new Date(asOf.getTime() + 86_400_000)),
    db.$queryRawUnsafe<Array<{ month: string; total: string }>>(
      `SELECT to_char(date_trunc('month', expense_date), 'YYYY-MM') AS month,
              COALESCE(SUM(amount_ngn), 0)::text AS total
       FROM expenses
       WHERE status IN ('APPROVED','PAID')
         AND cost_bucket::text IN ('DIRECT_FACTORY','EXPORT_LOGISTICS','ADMIN_OVERHEAD')
         AND expense_date >= $1::date AND expense_date <= $2::date
       GROUP BY 1 ORDER BY 1`,
      trailingStart, asOf,
    ),
    db.$queryRawUnsafe<ImprestRow[]>(
      `SELECT ia.account_code, ia.custodian_name, ia.float_ceiling_ngn::text AS float_ceiling_ngn,
              COALESCE(SUM(CASE WHEN t.entry_type::text = 'FUNDING' THEN t.amount_ngn ELSE 0 END), 0)::text AS funding_ngn,
              COALESCE(SUM(CASE WHEN t.entry_type::text IN ('WASTE_SALE_REPAYMENT','REPAYMENT_TO_OFFICE') THEN t.amount_ngn ELSE 0 END), 0)::text AS repaid_ngn
       FROM imprest_accounts ia
       LEFT JOIN imprest_transactions t ON t.imprest_account_id = ia.id AND t.transaction_date <= $1::date
       GROUP BY ia.account_code, ia.custodian_name, ia.float_ceiling_ngn
       ORDER BY ia.account_code`,
      asOf,
    ),
  ]);

  // ---------------- Cash ----------------
  let ngnCash = new Decimal(0);
  let usdCash = new Decimal(0);
  for (const b of bankRows) {
    const bal = toDecimal(b.closing_balance ?? '0');
    if (b.currency === 'USD') usdCash = usdCash.plus(bal);
    else ngnCash = ngnCash.plus(bal);
  }
  const usdCashNgn = usdToNgn(usdCash, closingFx);
  const totalCashNgn = ngnCash.plus(usdCashNgn);

  // ---------------- Inventory at IAS 2 carrying value ----------------
  const inventoryNgn = costing.products.reduce(
    (acc, p) => acc.plus(p.closingRawValueNgn).plus(p.closingCleanValueNgn).plus(p.closingWasteValueNgn),
    new Decimal(0),
  );

  // ---------------- Receivables & payables ----------------
  const receivablesNgn = receivables.totalNgn;
  const corporatePayablesNgn = payablePos.totalOutstandingNgn;
  const tradeCreditorsNgn = supplierOverview.totals.tradeCreditorNgn;

  // Current liabilities: obligations due within 90 days plus unpaid trade creditors
  // (supplier deliveries are short-dated obligations with no contractual due date).
  const dueWithin90 = payablePos.positions
    .filter((p) => {
      if (!p.dueDate) return false;
      const daysToDue = Math.round((toUtcDay(p.dueDate).getTime() - asOf.getTime()) / 86_400_000);
      return daysToDue <= 90;
    })
    .reduce((acc, p) => acc.plus(p.outstandingNgn), new Decimal(0));
  const currentLiabilities = dueWithin90.plus(tradeCreditorsNgn);

  const currentAssets = totalCashNgn.plus(receivablesNgn).plus(inventoryNgn);
  const quickAssets = totalCashNgn.plus(receivablesNgn);
  const nwc = currentAssets.minus(currentLiabilities);

  // ---------------- Burn & runway ----------------
  const monthsObserved = burnRows.length;
  const burnTotal = burnRows.reduce((acc, r) => acc.plus(toDecimal(r.total)), new Decimal(0));
  const avgMonthlyOpex = monthsObserved > 0 ? burnTotal.div(monthsObserved) : new Decimal(0);
  const runway = avgMonthlyOpex.gt(0) ? totalCashNgn.div(avgMonthlyOpex) : new Decimal(0);
  const runwayMonths = runway.toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1);
  const runwayStatus: LiquidityData['burn']['runwayStatus'] =
    avgMonthlyOpex.lte(0) ? 'no-burn' : runway.lt(3) ? 'critical' : runway.lt(6) ? 'watch' : 'healthy';

  // ---------------- Maturity ladder ----------------
  const ladder: LiquidityData['ladder'] = [
    { window: '0–30 days', payablesNgn: '0.00', receivablesNgn: '0.00', netNgn: '0.00' },
    { window: '31–60 days', payablesNgn: '0.00', receivablesNgn: '0.00', netNgn: '0.00' },
    { window: '61–90 days', payablesNgn: '0.00', receivablesNgn: '0.00', netNgn: '0.00' },
    { window: '90+ days', payablesNgn: '0.00', receivablesNgn: '0.00', netNgn: '0.00' },
  ];
  const ladderAcc = new Map<LadderWindow, { pay: Decimal; rec: Decimal }>(
    ladder.map((l) => [l.window, { pay: new Decimal(0), rec: new Decimal(0) }]),
  );

  const payables: LiquidityData['payables'] = payablePos.positions.map((p) => {
    const daysToDue = p.dueDate ? Math.round((toUtcDay(p.dueDate).getTime() - asOf.getTime()) / 86_400_000) : null;
    const w = windowOf(daysToDue);
    ladderAcc.get(w)!.pay = ladderAcc.get(w)!.pay.plus(p.outstandingNgn);
    return {
      ref: p.payableRef,
      creditor: p.creditorName,
      outstandingNgn: s2(p.outstandingNgn),
      dueDate: p.dueDate ? p.dueDate.toISOString().slice(0, 10) : null,
      daysToDue,
      overdue: p.overdue,
      window: w,
    };
  });
  // Trade creditors are short-dated: placed in the 0–30 day ladder bucket.
  if (tradeCreditorsNgn.gt(0)) {
    ladderAcc.get('0–30 days')!.pay = ladderAcc.get('0–30 days')!.pay.plus(tradeCreditorsNgn);
  }

  // Receivable aging buckets → ladder windows.
  const agingByBucket = new Map<string, Decimal>(receivables.aging.map((a) => [a.bucket, a.amountNgn]));
  for (const [bucket, window] of Object.entries(AGING_TO_WINDOW)) {
    const amount = agingByBucket.get(bucket) ?? new Decimal(0);
    ladderAcc.get(window)!.rec = ladderAcc.get(window)!.rec.plus(amount);
  }

  for (const l of ladder) {
    const acc = ladderAcc.get(l.window)!;
    l.payablesNgn = s2(acc.pay);
    l.receivablesNgn = s2(acc.rec);
    l.netNgn = s2(acc.rec.minus(acc.pay));
  }

  // ---------------- Receivables detail (aging) ----------------
  const customerNames =
    receivables.openReceivables.length > 0
      ? await loadPoCustomers(receivables.openReceivables.map((p) => p.id))
      : new Map<string, string>();
  const receivablesRows = receivables.openReceivables
    .map((p) => ({
      poNumber: p.poNumber,
      customerName: customerNames.get(p.id) ?? '—',
      poDate: p.poDate.toISOString().slice(0, 10),
      currency: p.currency,
      outstanding: s2(p.outstandingInPoCurrency),
      outstandingNgn: s2(p.outstandingNgn),
      ageDays: p.ageDays,
      bucket: p.bucket,
    }))
    .sort((a, b) => b.ageDays - a.ageDays);

  // ---------------- Imprest / petty cash ----------------
  let funding = new Decimal(0);
  let repaid = new Decimal(0);
  const imprestAccounts = imprestRows.map((r) => {
    const f = toDecimal(r.funding_ngn);
    const rp = toDecimal(r.repaid_ngn);
    funding = funding.plus(f);
    repaid = repaid.plus(rp);
    return {
      code: r.account_code,
      custodian: r.custodian_name,
      floatCeilingNgn: s2(toDecimal(r.float_ceiling_ngn)),
      fundedNgn: s2(f),
      repaidNgn: s2(rp),
      balanceNgn: s2(f.minus(rp)),
    };
  });

  // ---------------- Exceptions ----------------
  const exceptions: LiquidityData['exceptions'] = [];
  if (nwc.lt(0)) {
    exceptions.push({
      code: 'WORKING_CAPITAL_SHORTFALL',
      severity: 'DANGER',
      message:
        `Net working capital is negative (${money(nwc).toFixed(2)} NGN): current liabilities of ` +
        `${money(currentLiabilities).toFixed(2)} NGN exceed cash, receivables and inventory of ` +
        `${money(currentAssets).toFixed(2)} NGN.`,
      href: '/finance/payables',
    });
  }
  if (payablePos.overduePayablesNgn.gt(0)) {
    exceptions.push({
      code: 'PAYABLES_OVERDUE',
      severity: 'WARNING',
      message: `${payablePos.positions.filter((p) => p.overdue).length} corporate payable(s) totaling ` +
        `${money(payablePos.overduePayablesNgn).toFixed(2)} NGN are past their due date.`,
      href: '/finance/payables',
    });
  }
  for (const e of payablePos.exceptions) {
    exceptions.push({ code: e.code, severity: 'WARNING', message: e.message, href: '/finance/payables' });
  }
  for (const e of receivables.exceptions) {
    exceptions.push({ code: e.code, severity: 'WARNING', message: e.message, href: '/sales/receivables' });
  }
  if (runwayStatus === 'critical') {
    exceptions.push({
      code: 'RUNWAY_CRITICAL',
      severity: 'DANGER',
      message: `Cash runway is ${runwayMonths} months at the trailing average monthly OpEx burn of ` +
        `${money(avgMonthlyOpex).toFixed(2)} NGN.`,
      href: '/dashboard/liquidity',
    });
  }

  return {
    asOf: asOf.toISOString().slice(0, 10),
    fx: { closing: closingFx.toFixed(4), closingDate: fxRow.effectiveDate.toISOString().slice(0, 10) },
    cash: { ngnCash: s2(ngnCash), usdCash: s2(usdCash), usdCashNgn: s2(usdCashNgn), totalNgn: s2(totalCashNgn) },
    burn: {
      avgMonthlyOpexNgn: s2(avgMonthlyOpex),
      monthsObserved,
      runwayMonths,
      runwayStatus,
    },
    workingCapital: {
      cashNgn: s2(totalCashNgn),
      receivablesNgn: s2(receivablesNgn),
      inventoryNgn: s2(inventoryNgn),
      currentAssetsNgn: s2(currentAssets),
      corporatePayablesNgn: s2(corporatePayablesNgn),
      tradeCreditorsNgn: s2(tradeCreditorsNgn),
      currentLiabilitiesNgn: s2(currentLiabilities),
      netWorkingCapitalNgn: s2(nwc),
    },
    ratios: {
      current: ratioStr(currentAssets, currentLiabilities),
      quick: ratioStr(quickAssets, currentLiabilities),
      cash: ratioStr(totalCashNgn, currentLiabilities),
    },
    ladder,
    payables,
    receivables: receivablesRows,
    imprest: {
      accounts: imprestAccounts,
      fundingNgn: s2(funding),
      repaymentsNgn: s2(repaid),
      netFloatNgn: s2(funding.minus(repaid)),
    },
    exceptions,
  };
}

function toUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

async function loadPoCustomers(poIds: string[]): Promise<Map<string, string>> {
  const rows = await db.$queryRawUnsafe<Array<{ id: string; name: string }>>(
    `SELECT po.id, COALESCE(c.company_name, c.buyer_name) AS name
     FROM purchase_orders po
     JOIN customers c ON c.id = po.customer_id
     WHERE po.id = ANY($1::uuid[])`,
    poIds,
  );
  return new Map(rows.map((r) => [r.id, r.name]));
}
```

## `src/lib/queries/management-report.ts`

```tsx
/**
 * ============================================================================
 *  MANAGEMENT PACK — multi-column monthly comparative data (Phase 3)
 *  ---------------------------------------------------------------------------
 *  DIRECTOR / CFO only. A4 landscape printable pack:
 *
 *    §1  IAS 2 Income Statement by calendar month across the period, with
 *        a % of Revenue column per line — revenue, cost of sales, gross
 *        profit, export logistics, admin overhead, operating profit,
 *        director draw, net profit.
 *    §2  Unit economics: per-product raw AVCO, clean unit cost, waste NRV,
 *        kg dispatched, COGS, revenue allocation and realised margin per kg.
 *    §3  OpEx by CostBucket and by expense category, monthly.
 *
 *  All aggregation happens in grouped SQL (one query per concern) and inside
 *  `Decimal`; the months come from `monthsBetween(start, end)`.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import { monthsBetween, type PeriodBounds } from '@/lib/period';
import { getValuationPayload } from '@/services/valuation-engine';
import { getPeriodCosting, type PeriodCosting } from '@/services/costing-engine';
import { getInventoryPosition, type InventoryPosition } from '@/services/inventory-engine';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s2 = (v: Decimal | string | number) => money(v).toFixed(2);

/** `part / whole × 100`, 1dp, `"—"` when whole is zero. */
function pctOf(part: Decimal, whole: Decimal): string {
  if (whole.lte(0)) return '—';
  return `${part.div(whole).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)}%`;
}

export interface MonthlyColumn {
  month: string;
  label: string;
}

export interface MonthlyIasRow {
  key: 'revenue' | 'cogs' | 'grossProfit' | 'exportLogistics' | 'adminOverhead' | 'operatingProfit' | 'directorDraw' | 'netProfit';
  label: string;
  kind: 'PLUS' | 'MINUS' | 'SUBTOTAL' | 'RESULT';
  /** One value per monthly column, in column order. */
  values: Array<{ amountNgn: string; pctOfRevenue: string }>;
  totalNgn: string;
  totalPctOfRevenue: string;
}

export interface UnitEconomicsRow {
  productId: string;
  legacyCode: string;
  productName: string;
  rawAvcoPerKg: string;
  cleanUnitCostPerKg: string;
  wasteNrvPerKg: string;
  cleanGeneratedKg: string;
  dispatchedKg: string;
  cogsNgn: string;
  closingCleanValueNgn: string;
}

export interface OpexBucketRow {
  bucket: string;
  label: string;
  months: Array<{ month: string; amountNgn: string }>;
  totalNgn: string;
  shareOfOpex: string;
}

export interface OpexCategoryRow {
  categoryId: string;
  name: string;
  bucketLabel: string;
  totalNgn: string;
  shareOfOpex: string;
}

export interface ManagementReportData {
  period: { label: string; start: string; end: string; reportingDate: string };
  fx: { closing: string; average: string; closingDate: string };
  months: MonthlyColumn[];
  isRows: MonthlyIasRow[];
  totals: {
    revenueNgn: string;
    cogsNgn: string;
    grossProfitNgn: string;
    grossMarginPct: string;
    operatingProfitNgn: string;
    netProfitNgn: string;
    netMarginPct: string;
  };
  unitEconomics: UnitEconomicsRow[];
  unitTotals: {
    dispatchedKg: string;
    cogsNgn: string;
    cogsPerKg: string;
  };
  opexBuckets: OpexBucketRow[];
  opexCategories: OpexCategoryRow[];
  opexTotalNgn: string;
  inventory: {
    closingRawKg: string;
    closingCleanKg: string;
    closingWasteKg: string;
    closingInventoryNgn: string;
  };
  exceptions: Array<{ code: string; severity: string; message: string }>;
}

interface MonthRevenueRow {
  month: string;
  ngn: string;
  usd: string;
  waste: string;
}
interface MonthExpenseRow {
  month: string;
  bucket: string;
  total: string;
}
interface MonthDispatchRow {
  month: string;
  kg: string;
}
interface BucketCategoryRow {
  category_id: string;
  name: string;
  bucket: string;
  total: string;
}

const BUCKET_LABELS: Record<string, string> = {
  DIRECT_FACTORY: 'Direct Factory (capitalised into inventory)',
  EXPORT_LOGISTICS: 'Export & Logistics',
  ADMIN_OVERHEAD: 'Admin Overhead',
  DIRECTOR_DRAW: 'Director Draw',
  OTHER_REVENUE_OFFSET: 'Other Revenue Offset',
};

/**
 * Full management pack for the resolved period.
 */
export async function getManagementReportData(period: PeriodBounds): Promise<ManagementReportData> {
  const start = utcDay(period.start);
  const end = utcDay(period.end);
  const reportDate = utcDay(period.reportingDate);

  const [valuation, costing, position, revRows, expRows, dispRows, catRows] = await Promise.all([
    getValuationPayload(start, end, reportDate, { season: period.season, label: period.label }),
    getPeriodCosting(start, end),
    getInventoryPosition(start, end),
    db.$queryRawUnsafe<MonthRevenueRow[]>(
      `SELECT to_char(date_trunc('month', po.po_date), 'YYYY-MM') AS month,
              COALESCE(SUM(po.total_amount) FILTER (WHERE po.currency = 'NGN'), 0)::text AS ngn,
              COALESCE(SUM(po.total_amount) FILTER (WHERE po.currency = 'USD'), 0)::text AS usd,
              '0'::text AS waste
       FROM purchase_orders po
       WHERE po.status IN ('APPROVED','COMPLETED') AND po.po_date >= $1::date AND po.po_date < $2::date
       GROUP BY 1 ORDER BY 1`,
      start, end,
    ),
    db.$queryRawUnsafe<MonthExpenseRow[]>(
      `SELECT to_char(date_trunc('month', expense_date), 'YYYY-MM') AS month,
              cost_bucket::text AS bucket,
              COALESCE(SUM(amount_ngn), 0)::text AS total
       FROM expenses
       WHERE status IN ('APPROVED','PAID') AND expense_date >= $1::date AND expense_date < $2::date
       GROUP BY 1, 2 ORDER BY 1, 2`,
      start, end,
    ),
    db.$queryRawUnsafe<MonthDispatchRow[]>(
      `SELECT to_char(date_trunc('month', dispatch_date), 'YYYY-MM') AS month,
              COALESCE(SUM(qty_kg), 0)::text AS kg
       FROM dispatches
       WHERE status <> 'CANCELLED' AND dispatch_date >= $1::date AND dispatch_date < $2::date
       GROUP BY 1 ORDER BY 1`,
      start, end,
    ),
    db.$queryRawUnsafe<BucketCategoryRow[]>(
      `SELECT e.category_id, c.name, e.cost_bucket::text AS bucket,
              COALESCE(SUM(e.amount_ngn), 0)::text AS total
       FROM expenses e
       JOIN expense_categories c ON c.id = e.category_id
       WHERE e.status IN ('APPROVED','PAID') AND e.expense_date >= $1::date AND e.expense_date < $2::date
       GROUP BY e.category_id, c.name, e.cost_bucket
       ORDER BY total DESC`,
      start, end,
    ),
  ]);

  const wasteRows = await db.$queryRawUnsafe<Array<{ month: string; total: string }>>(
    `SELECT to_char(date_trunc('month', sale_date), 'YYYY-MM') AS month,
            COALESCE(SUM(total_amount_ngn), 0)::text AS total
     FROM waste_sales
     WHERE sale_date >= $1::date AND sale_date < $2::date
     GROUP BY 1 ORDER BY 1`,
    start, end,
  );

  const monthDefs = monthsBetween(start, end);
  const months: MonthlyColumn[] = monthDefs.map((m) => ({ month: m.key, label: m.label }));
  const monthIndex = new Map(months.map((m, i) => [m.month, i]));
  const zeroRow = () => months.map(() => new Decimal(0));

  const avgFx = valuation.fx.average;

  // ---------------- §1 Monthly IAS 2 Income Statement ----------------
  const revenueByMonth = zeroRow();
  const directFactoryByMonth = zeroRow();
  const logisticsByMonth = zeroRow();
  const adminByMonth = zeroRow();
  const drawByMonth = zeroRow();

  for (const r of revRows) {
    const i = monthIndex.get(r.month);
    if (i === undefined) continue;
    revenueByMonth[i] = revenueByMonth[i]!.plus(toDecimal(r.ngn)).plus(usdToNgn(toDecimal(r.usd), avgFx));
  }
  for (const w of wasteRows) {
    const i = monthIndex.get(w.month);
    if (i === undefined) continue;
    revenueByMonth[i] = revenueByMonth[i]!.plus(toDecimal(w.total));
  }
  for (const e of expRows) {
    const i = monthIndex.get(e.month);
    if (i === undefined) continue;
    const amt = toDecimal(e.total);
    if (e.bucket === 'DIRECT_FACTORY') directFactoryByMonth[i] = directFactoryByMonth[i]!.plus(amt);
    else if (e.bucket === 'EXPORT_LOGISTICS') logisticsByMonth[i] = logisticsByMonth[i]!.plus(amt);
    else if (e.bucket === 'ADMIN_OVERHEAD') adminByMonth[i] = adminByMonth[i]!.plus(amt);
    else if (e.bucket === 'DIRECTOR_DRAW') drawByMonth[i] = drawByMonth[i]!.plus(amt);
  }

  // Monthly COGS: dispatched kg × period-wide weighted clean unit cost
  // (the same allocation basis the valuation engine uses, so the pack ties
  // to the Control Center to the kobo).
  const totalCleanGen = costing.products.reduce((a, p) => a.plus(p.cleanGeneratedKg), new Decimal(0));
  const totalDispatched = costing.products.reduce((a, p) => a.plus(p.dispatchedKg), new Decimal(0));
  const dispatchShare = totalCleanGen.gt(0) ? Decimal.min(1, totalDispatched.div(totalCleanGen)) : new Decimal(0);
  const rawCostAllocated = costing.products.reduce((a, p) => a.plus(p.rawCostNgn.times(dispatchShare)), new Decimal(0));
  const convAllocated = costing.products.reduce((a, p) => a.plus(p.conversionAllocatedNgn.times(dispatchShare)), new Decimal(0));
  const nrvAllocated = costing.products.reduce((a, p) => a.plus(p.wasteNrvCreditNgn.times(dispatchShare)), new Decimal(0));
  const periodCogs = rawCostAllocated.plus(convAllocated).minus(nrvAllocated);
  const avgCogsPerKg = totalDispatched.gt(0) ? periodCogs.div(totalDispatched) : new Decimal(0);

  const cogsByMonth = zeroRow();
  for (const d of dispRows) {
    const i = monthIndex.get(d.month);
    if (i === undefined) continue;
    cogsByMonth[i] = toDecimal(d.kg).times(avgCogsPerKg).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  const gpByMonth = revenueByMonth.map((r, i) => r.minus(cogsByMonth[i]!));
  const opByMonth = gpByMonth.map((g, i) => g.minus(logisticsByMonth[i]!).minus(adminByMonth[i]!));
  const netByMonth = opByMonth.map((o, i) => o.minus(drawByMonth[i]!));

  const totalRevenue = revenueByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalCogs = cogsByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalGp = gpByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalLog = logisticsByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalAdmin = adminByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalOp = opByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalDraw = drawByMonth.reduce((a, v) => a.plus(v), new Decimal(0));
  const totalNet = netByMonth.reduce((a, v) => a.plus(v), new Decimal(0));

  const row = (
    key: MonthlyIasRow['key'],
    label: string,
    kind: MonthlyIasRow['kind'],
    series: Decimal[],
    total: Decimal,
  ): MonthlyIasRow => ({
    key,
    label,
    kind,
    values: series.map((v, i) => ({ amountNgn: s2(v), pctOfRevenue: pctOf(revenueByMonth[i]!, revenueByMonth[i]!) === '—' ? '—' : pctOf(v, revenueByMonth[i]!) })),
    totalNgn: s2(total),
    totalPctOfRevenue: pctOf(total, totalRevenue),
  });

  const isRows: MonthlyIasRow[] = [
    row('revenue', 'Net Export Revenue (POs + waste sales)', 'PLUS', revenueByMonth, totalRevenue),
    row('cogs', 'Cost of Sales (raw + conversion − waste NRV)', 'MINUS', cogsByMonth, totalCogs),
    row('grossProfit', 'Gross Profit', 'SUBTOTAL', gpByMonth, totalGp),
    row('exportLogistics', 'Export & Logistics Expenses', 'MINUS', logisticsByMonth, totalLog),
    row('adminOverhead', 'Admin Overhead', 'MINUS', adminByMonth, totalAdmin),
    row('operatingProfit', 'Operating Profit', 'SUBTOTAL', opByMonth, totalOp),
    row('directorDraw', 'Director Draw', 'MINUS', drawByMonth, totalDraw),
    row('netProfit', 'Net Profit', 'RESULT', netByMonth, totalNet),
  ];

  // ---------------- §2 Unit economics ----------------
  const unitEconomics: UnitEconomicsRow[] = costing.products.map((p) => ({
    productId: p.productId,
    legacyCode: p.legacyCode,
    productName: p.name,
    rawAvcoPerKg: s2(p.rawAvcoPerKg),
    cleanUnitCostPerKg: s2(p.cleanUnitCostPerKg),
    wasteNrvPerKg: s2(p.wasteNrvPerKg),
    cleanGeneratedKg: toDecimal(p.cleanGeneratedKg).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
    dispatchedKg: toDecimal(p.dispatchedKg).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
    cogsNgn: s2(p.cogsNgn),
    closingCleanValueNgn: s2(p.closingCleanValueNgn),
  }));

  const unitDispatched = costing.products.reduce((a, p) => a.plus(p.dispatchedKg), new Decimal(0));
  const unitCogs = costing.products.reduce((a, p) => a.plus(p.cogsNgn), new Decimal(0));

  // ---------------- §3 OpEx by bucket / category ----------------
  const opexBucketKeys = ['DIRECT_FACTORY', 'EXPORT_LOGISTICS', 'ADMIN_OVERHEAD', 'DIRECTOR_DRAW', 'OTHER_REVENUE_OFFSET'];
  const bucketMonthMap = new Map<string, Decimal[]>();
  for (const b of opexBucketKeys) bucketMonthMap.set(b, zeroRow());
  let opexTotal = new Decimal(0);
  for (const e of expRows) {
    const i = monthIndex.get(e.month);
    if (i === undefined) continue;
    const series = bucketMonthMap.get(e.bucket);
    if (!series) continue;
    const amt = toDecimal(e.total);
    series[i] = series[i]!.plus(amt);
    opexTotal = opexTotal.plus(amt);
  }
  const opexBuckets: OpexBucketRow[] = opexBucketKeys
    .map((bucket) => {
      const series = bucketMonthMap.get(bucket)!;
      const total = series.reduce((a, v) => a.plus(v), new Decimal(0));
      return {
        bucket,
        label: BUCKET_LABELS[bucket] ?? bucket.replaceAll('_', ' '),
        months: months.map((m, i) => ({ month: m.month, amountNgn: s2(series[i]!) })),
        totalNgn: s2(total),
        shareOfOpex: pctOf(total, opexTotal),
      };
    })
    .filter((b) => !toDecimal(b.totalNgn).isZero() || b.bucket !== 'OTHER_REVENUE_OFFSET');

  const opexCategories: OpexCategoryRow[] = catRows.map((c) => ({
    categoryId: c.category_id,
    name: c.name,
    bucketLabel: BUCKET_LABELS[c.bucket] ?? c.bucket.replaceAll('_', ' '),
    totalNgn: s2(toDecimal(c.total)),
    shareOfOpex: pctOf(toDecimal(c.total), opexTotal),
  }));

  // ---------------- Closing inventory ----------------
  const closingRawKg = position.products.reduce((a, p) => a.plus(p.rawClosingKg), new Decimal(0));
  const closingCleanKg = position.products.reduce((a, p) => a.plus(p.cleanClosingKg), new Decimal(0));
  const closingWasteKg = position.products.reduce((a, p) => a.plus(p.wasteClosingKg), new Decimal(0));
  const closingInventoryNgn = valuation.balanceSheet.inventories.totalNgn;

  const exceptions = [
    ...valuation.exceptions,
    ...position.exceptions.map((e) => ({ code: String(e.code), severity: String(e.severity), message: e.message })),
  ];
  // De-duplicate by code + message (the engines can surface the same control
  // item through two paths).
  const seen = new Set<string>();
  const deduped = exceptions.filter((e) => {
    const k = `${e.code}::${e.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return {
    period: {
      label: period.label,
      start: start.toISOString().slice(0, 10),
      end: end.toISOString().slice(0, 10),
      reportingDate: reportDate.toISOString().slice(0, 10),
    },
    fx: {
      closing: toDecimal(valuation.fx.closing).toFixed(4),
      average: toDecimal(valuation.fx.average).toFixed(4),
      closingDate: valuation.fx.closingDate,
    },
    months,
    isRows,
    totals: {
      revenueNgn: s2(totalRevenue),
      cogsNgn: s2(totalCogs),
      grossProfitNgn: s2(totalGp),
      grossMarginPct: pctOf(totalGp, totalRevenue),
      operatingProfitNgn: s2(totalOp),
      netProfitNgn: s2(totalNet),
      netMarginPct: pctOf(totalNet, totalRevenue),
    },
    unitEconomics,
    unitTotals: {
      dispatchedKg: unitDispatched.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
      cogsNgn: s2(unitCogs),
      cogsPerKg: unitDispatched.gt(0) ? s2(unitCogs.div(unitDispatched)) : '—',
    },
    opexBuckets,
    opexCategories,
    opexTotalNgn: s2(opexTotal),
    inventory: {
      closingRawKg: closingRawKg.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
      closingCleanKg: closingCleanKg.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
      closingWasteKg: closingWasteKg.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3),
      closingInventoryNgn: s2(closingInventoryNgn),
    },
    exceptions: deduped,
  };
}

/** Exposed for the closing-year pack: re-exported costing handle. */
export type { PeriodCosting, InventoryPosition };
```

## `src/lib/queries/closing-year.ts`

```tsx
/**
 * ============================================================================
 *  CLOSING-YEAR PACK — annual financial statements data (Phase 3)
 *  ---------------------------------------------------------------------------
 *  DIRECTOR / CFO only. A4 portrait, four sections:
 *
 *    §1  Annual Executive Summary — the full-year asset-backed Enterprise
 *        Value opening vs closing, with the movement by component.
 *    §2  Inventory & IAS 2 Roll-Forward — RAW / CLEAN / WASTE opening kg,
 *        movements and closing kg per product, plus closing carrying values
 *        and the period COGS build-up (raw + conversion − waste NRV credit).
 *    §3  PPE Schedule — every fixed asset with cost, accumulated
 *        depreciation, impairment, net book value, useful life and status.
 *    §4  Year-end schedules — corporate payables, trade creditors and the
 *        closing balance sheet summary, followed by the Dual-Director and
 *        CFO sign-off blocks.
 *
 *  Measurement basis for the opening column
 *  -----------------------------------------
 *  Every opening balance is measured from data dated strictly BEFORE 1
 *  January of the year and translated at the CLOSING rate of the reporting
 *  date (a like-for-like comparison; the FX movement is disclosed on the
 *  face of §1 rather than being silently embedded in a per-date rate that
 *  may not exist in the registry). No rate is ever assumed to be 1: the
 *  closing FX comes from `getValuationPayload`, which throws a typed
 *  `DataUnavailableException` if no rate is registered.
 *
 *  Opening inventory is valued with the same costing engine
 *  (`getPeriodCosting`) over a zero-length window ending 1 January, so the
 *  opening carrying value obeys the identical IAS 2 rules as the closing.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal, usdToNgn } from '@/lib/money';
import type { PeriodBounds } from '@/lib/period';
import { getValuationPayload } from '@/services/valuation-engine';
import { getPeriodCosting } from '@/services/costing-engine';
import { getInventoryPosition } from '@/services/inventory-engine';
import { getCorporatePayablesPosition } from '@/services/receivables-payables-engine';
import { getSupplierPositions } from '@/services/supplier-ledger-engine';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s2 = (v: Decimal | string | number) => money(v).toFixed(2);
const s3 = (v: Decimal | string | number) => toDecimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);

export interface ClosingYearComponent {
  label: string;
  openingNgn: string;
  closingNgn: string;
  /** closing − opening (assets) or increase in obligation (liabilities). */
  movementNgn: string;
  kind: 'ASSET' | 'LIABILITY';
}

export interface ClosingYearData {
  year: number;
  period: { label: string; start: string; end: string; reportingDate: string };
  fx: { closing: string; average: string; closingDate: string; openingDate: string };

  executive: {
    openingEvNgn: string;
    closingEvNgn: string;
    movementNgn: string;
    openingTotalAssetsNgn: string;
    closingTotalAssetsNgn: string;
    openingTotalLiabilitiesNgn: string;
    closingTotalLiabilitiesNgn: string;
    components: ClosingYearComponent[];
    bridgeTies: boolean;
    bridgeResidualNgn: string;
    revenueNgn: string;
    grossProfitNgn: string;
    operatingProfitNgn: string;
    netProfitNgn: string;
  };

  inventory: {
    rows: Array<{
      productId: string;
      legacyCode: string;
      productName: string;
      rawOpeningKg: string;
      rawPurchasedKg: string;
      rawUsedKg: string;
      rawAdjustmentKg: string;
      rawClosingKg: string;
      cleanOpeningKg: string;
      cleanGeneratedKg: string;
      cleanDispatchedKg: string;
      cleanTransferNetKg: string;
      cleanAdjustmentKg: string;
      cleanClosingKg: string;
      wasteOpeningKg: string;
      wasteGeneratedKg: string;
      wasteSoldKg: string;
      wasteAdjustmentKg: string;
      wasteClosingKg: string;
      rawClosingValueNgn: string;
      cleanClosingValueNgn: string;
      wasteClosingValueNgn: string;
      closingValueNgn: string;
    }>;
    totals: {
      rawOpeningKg: string;
      rawClosingKg: string;
      cleanOpeningKg: string;
      cleanClosingKg: string;
      wasteOpeningKg: string;
      wasteClosingKg: string;
      rawClosingValueNgn: string;
      cleanClosingValueNgn: string;
      wasteClosingValueNgn: string;
      closingValueNgn: string;
    };
    cogsBuild: {
      rawCostNgn: string;
      conversionNgn: string;
      wasteNrvCreditNgn: string;
      cogsNgn: string;
      dispatchedKg: string;
      avgUnitCostPerKg: string;
    };
  };

  ppe: {
    rows: Array<{
      assetCode: string;
      assetName: string;
      category: string;
      purchaseDate: string;
      acquisitionCostNgn: string;
      accumulatedDepreciationNgn: string;
      impairmentNgn: string;
      netBookValueNgn: string;
      usefulLifeMonths: number | null;
      status: string;
    }>;
    totals: {
      acquisitionCostNgn: string;
      accumulatedDepreciationNgn: string;
      impairmentNgn: string;
      netBookValueNgn: string;
      count: number;
    };
  };

  schedules: {
    corporatePayables: Array<{
      payableRef: string;
      creditorName: string;
      principalNgn: string;
      markupNgn: string;
      totalObligationNgn: string;
      settledNgn: string;
      outstandingNgn: string;
      dueDate: string | null;
      daysPastDue: number;
      overdue: boolean;
    }>;
    corporatePayablesTotalNgn: string;
    corporatePayablesOverdueNgn: string;
    tradeCreditors: Array<{
      supplierId: string;
      legacyCode: string;
      name: string;
      tradeCreditorNgn: string;
      prepaidAdvanceNgn: string;
      totalDeliveredNgn: string;
    }>;
    tradeCreditorsTotalNgn: string;
    supplierAdvancesTotalNgn: string;
    balanceSheet: Array<{ label: string; amountNgn: string; kind: 'ASSET' | 'LIABILITY' | 'SUBTOTAL' }>;
  };

  exceptions: Array<{ code: string; severity: string; message: string }>;
}

interface PpeDbRow {
  asset_code: string;
  asset_name: string;
  category: string | null;
  purchase_date: Date | string;
  acquisition_cost_ngn: string;
  accumulated_depreciation_ngn: string;
  impairment_ngn: string;
  net_book_value_ngn: string;
  useful_life_months: number | null;
  status: string;
}

export async function getClosingYearData(year: number, period: PeriodBounds): Promise<ClosingYearData> {
  const start = utcDay(period.start);
  const end = utcDay(period.end);
  const reportDate = utcDay(period.reportingDate);
  const openingDay = new Date(Date.UTC(year, 0, 1));

  const [closingVal, closingCosting, closingPosition, closingPayables, supplierOverview, ppeRows] = await Promise.all([
    getValuationPayload(start, end, reportDate, { season: period.season, label: period.label }),
    getPeriodCosting(start, end),
    getInventoryPosition(start, end),
    getCorporatePayablesPosition(reportDate),
    getSupplierPositions(reportDate),
    db.$queryRawUnsafe<PpeDbRow[]>(
      `SELECT asset_code, asset_name, category, purchase_date,
              acquisition_cost_ngn::text AS acquisition_cost_ngn,
              accumulated_depreciation_ngn::text AS accumulated_depreciation_ngn,
              impairment_ngn::text AS impairment_ngn,
              net_book_value_ngn::text AS net_book_value_ngn,
              useful_life_months, status::text AS status
       FROM fixed_assets
       WHERE status IN ('ACTIVE','IMPAIRED','FULLY_DEPRECIATED','DISPOSED')
         AND purchase_date <= $1::date
       ORDER BY category NULLS LAST, asset_code`,
      reportDate,
    ),
  ]);

  const closingFx = toDecimal(closingVal.fx.closing);
  const opening = await loadOpeningBalanceSheet(openingDay, closingFx);

  const closingBs = closingVal.balanceSheet;

  // ---------------- §1 Executive summary ----------------
  const components: ClosingYearComponent[] = [
    comp('Fixed Assets (NBV)', opening.fixedAssetsNgn, closingBs.fixedAssetsNgn, 'ASSET'),
    comp('Inventories (RAW + CLEAN + WASTE)', opening.inventoriesNgn, closingBs.inventories.totalNgn, 'ASSET'),
    comp('Supplier Credit (Prepaid Advances)', opening.supplierAdvancesNgn, closingBs.supplierAdvancesNgn, 'ASSET'),
    comp('Bank Balances (NGN + USD @ closing FX)', opening.bankBalancesNgn, closingBs.bankBalancesNgn, 'ASSET'),
    comp('Trade Receivables', opening.tradeReceivablesNgn, closingBs.tradeReceivablesNgn, 'ASSET'),
    comp('Investments (current value)', opening.investmentsNgn, closingBs.investmentsNgn, 'ASSET'),
    comp('Corporate Payables', opening.corporatePayablesNgn, closingBs.corporatePayablesNgn, 'LIABILITY'),
    comp('Trade Creditors', opening.tradeCreditorsNgn, closingBs.tradeCreditorsNgn, 'LIABILITY'),
  ];

  const closingEv = closingVal.valuation.enterpriseValueNgn;

  // ---------------- §2 Inventory & IAS 2 roll-forward ----------------
  const costingByProduct = new Map(closingCosting.products.map((p) => [p.productId, p]));
  const invRows: ClosingYearData['inventory']['rows'] = closingPosition.products.map((p) => {
    const c = costingByProduct.get(p.productId);
    const rawV = c?.closingRawValueNgn ?? new Decimal(0);
    const cleanV = c?.closingCleanValueNgn ?? new Decimal(0);
    const wasteV = c?.closingWasteValueNgn ?? new Decimal(0);
    return {
      productId: p.productId,
      legacyCode: p.legacyCode,
      productName: p.name,
      rawOpeningKg: s3(p.rawOpeningKg),
      rawPurchasedKg: s3(p.rawPurchasedKg),
      rawUsedKg: s3(p.rawUsedKg),
      rawAdjustmentKg: s3(p.rawAdjustmentKg),
      rawClosingKg: s3(p.rawClosingKg),
      cleanOpeningKg: s3(p.cleanOpeningKg),
      cleanGeneratedKg: s3(p.cleanGeneratedKg),
      cleanDispatchedKg: s3(p.cleanDispatchedKg),
      cleanTransferNetKg: s3(p.cleanTransferNetKg),
      cleanAdjustmentKg: s3(p.cleanAdjustmentKg),
      cleanClosingKg: s3(p.cleanClosingKg),
      wasteOpeningKg: s3(p.wasteOpeningKg),
      wasteGeneratedKg: s3(p.wasteGeneratedKg),
      wasteSoldKg: s3(p.wasteSoldKg),
      wasteAdjustmentKg: s3(p.wasteAdjustmentKg),
      wasteClosingKg: s3(p.wasteClosingKg),
      rawClosingValueNgn: s2(rawV),
      cleanClosingValueNgn: s2(cleanV),
      wasteClosingValueNgn: s2(wasteV),
      closingValueNgn: s2(rawV.plus(cleanV).plus(wasteV)),
    };
  });

  const t = closingPosition.totals;
  const totalRawValue = closingCosting.products.reduce((a, p) => a.plus(p.closingRawValueNgn), new Decimal(0));
  const totalCleanValue = closingCosting.products.reduce((a, p) => a.plus(p.closingCleanValueNgn), new Decimal(0));
  const totalWasteValue = closingCosting.products.reduce((a, p) => a.plus(p.closingWasteValueNgn), new Decimal(0));

  const totalCleanGen = closingCosting.products.reduce((a, p) => a.plus(p.cleanGeneratedKg), new Decimal(0));
  const totalDispatched = closingCosting.totalDispatchedKg;
  const dispatchShare = totalCleanGen.gt(0) ? Decimal.min(1, totalDispatched.div(totalCleanGen)) : new Decimal(0);
  const rawCogs = closingCosting.products.reduce((a, p) => a.plus(p.rawCostNgn.times(dispatchShare)), new Decimal(0));
  const convCogs = closingCosting.products.reduce((a, p) => a.plus(p.conversionAllocatedNgn.times(dispatchShare)), new Decimal(0));
  const nrvCogs = closingCosting.products.reduce((a, p) => a.plus(p.wasteNrvCreditNgn.times(dispatchShare)), new Decimal(0));
  const cogs = rawCogs.plus(convCogs).minus(nrvCogs);

  // ---------------- §3 PPE schedule ----------------
  const ppe: ClosingYearData['ppe']['rows'] = ppeRows.map((r) => ({
    assetCode: r.asset_code,
    assetName: r.asset_name,
    category: r.category ?? 'Uncategorised',
    purchaseDate: dayStr(r.purchase_date),
    acquisitionCostNgn: s2(r.acquisition_cost_ngn),
    accumulatedDepreciationNgn: s2(r.accumulated_depreciation_ngn),
    impairmentNgn: s2(r.impairment_ngn),
    netBookValueNgn: s2(r.net_book_value_ngn),
    usefulLifeMonths: r.useful_life_months,
    status: r.status,
  }));
  const ppeActive = ppe.filter((a) => a.status !== 'DISPOSED');
  const ppeTotals = {
    acquisitionCostNgn: s2(ppeActive.reduce((a, r) => a.plus(toDecimal(r.acquisitionCostNgn)), new Decimal(0))),
    accumulatedDepreciationNgn: s2(ppeActive.reduce((a, r) => a.plus(toDecimal(r.accumulatedDepreciationNgn)), new Decimal(0))),
    impairmentNgn: s2(ppeActive.reduce((a, r) => a.plus(toDecimal(r.impairmentNgn)), new Decimal(0))),
    netBookValueNgn: s2(ppeActive.reduce((a, r) => a.plus(toDecimal(r.netBookValueNgn)), new Decimal(0))),
    count: ppeActive.length,
  };

  // ---------------- §4 Year-end schedules ----------------
  const corporatePayables = closingPayables.positions.map((p) => ({
    payableRef: p.payableRef,
    creditorName: p.creditorName,
    principalNgn: s2(p.principalNgn),
    markupNgn: s2(p.markupNgn),
    totalObligationNgn: s2(p.totalObligationNgn),
    settledNgn: s2(p.settledNgn),
    outstandingNgn: s2(p.outstandingNgn),
    dueDate: p.dueDate ? utcDay(p.dueDate).toISOString().slice(0, 10) : null,
    daysPastDue: p.daysPastDue,
    overdue: p.overdue,
  }));

  const balanceSheet: ClosingYearData['schedules']['balanceSheet'] = [
    { label: 'Fixed Assets (NBV)', amountNgn: s2(closingBs.fixedAssetsNgn), kind: 'ASSET' },
    { label: 'Inventories (IAS 2 carrying value)', amountNgn: s2(closingBs.inventories.totalNgn), kind: 'ASSET' },
    { label: 'Supplier Credit (Prepaid Advances)', amountNgn: s2(closingBs.supplierAdvancesNgn), kind: 'ASSET' },
    { label: 'Bank Balances (NGN + USD @ closing FX)', amountNgn: s2(closingBs.bankBalancesNgn), kind: 'ASSET' },
    { label: 'Trade Receivables', amountNgn: s2(closingBs.tradeReceivablesNgn), kind: 'ASSET' },
    { label: 'Investments (current value)', amountNgn: s2(closingBs.investmentsNgn), kind: 'ASSET' },
    { label: 'Total Assets', amountNgn: s2(closingBs.totalAssetsNgn), kind: 'SUBTOTAL' },
    { label: 'Corporate Payables', amountNgn: s2(closingBs.corporatePayablesNgn), kind: 'LIABILITY' },
    { label: 'Trade Creditors', amountNgn: s2(closingBs.tradeCreditorsNgn), kind: 'LIABILITY' },
    { label: 'Total Payables', amountNgn: s2(closingBs.totalPayablesNgn), kind: 'SUBTOTAL' },
    { label: 'Net Asset-Backed Enterprise Value', amountNgn: s2(closingVal.valuation.enterpriseValueNgn), kind: 'SUBTOTAL' },
  ];

  const exceptions = [
    ...closingVal.exceptions,
    ...closingPosition.exceptions.map((e) => ({ code: String(e.code), severity: String(e.severity), message: e.message })),
  ];
  const seen = new Set<string>();
  const deduped = exceptions.filter((e) => {
    const k = `${e.code}::${e.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  return {
    year,
    period: {
      label: period.label,
      start: start.toISOString().slice(0, 10),
      end: end.toISOString().slice(0, 10),
      reportingDate: reportDate.toISOString().slice(0, 10),
    },
    fx: {
      closing: toDecimal(closingVal.fx.closing).toFixed(4),
      average: toDecimal(closingVal.fx.average).toFixed(4),
      closingDate: closingVal.fx.closingDate,
      openingDate: openingDay.toISOString().slice(0, 10),
    },
    executive: {
      openingEvNgn: s2(opening.enterpriseValueNgn),
      closingEvNgn: s2(closingEv),
      movementNgn: s2(closingEv.minus(opening.enterpriseValueNgn)),
      openingTotalAssetsNgn: s2(opening.totalAssetsNgn),
      closingTotalAssetsNgn: s2(closingBs.totalAssetsNgn),
      openingTotalLiabilitiesNgn: s2(opening.totalLiabilitiesNgn),
      closingTotalLiabilitiesNgn: s2(closingBs.totalPayablesNgn),
      components,
      bridgeTies: closingVal.bridgeCheck.ties,
      bridgeResidualNgn: s2(closingVal.bridgeCheck.residualNgn),
      revenueNgn: s2(closingVal.incomeStatement.netExportRevenueNgn),
      grossProfitNgn: s2(closingVal.incomeStatement.grossProfitNgn),
      operatingProfitNgn: s2(closingVal.incomeStatement.operatingProfitNgn),
      netProfitNgn: s2(closingVal.incomeStatement.netProfitNgn),
    },
    inventory: {
      rows: invRows,
      totals: {
        rawOpeningKg: s3(t.rawOpeningKg),
        rawClosingKg: s3(t.rawClosingKg),
        cleanOpeningKg: s3(t.cleanOpeningKg),
        cleanClosingKg: s3(t.cleanClosingKg),
        wasteOpeningKg: s3(t.wasteOpeningKg),
        wasteClosingKg: s3(t.wasteClosingKg),
        rawClosingValueNgn: s2(totalRawValue),
        cleanClosingValueNgn: s2(totalCleanValue),
        wasteClosingValueNgn: s2(totalWasteValue),
        closingValueNgn: s2(totalRawValue.plus(totalCleanValue).plus(totalWasteValue)),
      },
      cogsBuild: {
        rawCostNgn: s2(rawCogs),
        conversionNgn: s2(convCogs),
        wasteNrvCreditNgn: s2(nrvCogs),
        cogsNgn: s2(cogs),
        dispatchedKg: s3(totalDispatched),
        avgUnitCostPerKg: totalDispatched.gt(0) ? s2(cogs.div(totalDispatched)) : '—',
      },
    },
    ppe: { rows: ppe, totals: ppeTotals },
    schedules: {
      corporatePayables,
      corporatePayablesTotalNgn: s2(closingPayables.totalOutstandingNgn),
      corporatePayablesOverdueNgn: s2(closingPayables.overduePayablesNgn),
      tradeCreditors: supplierOverview.suppliers.map((s) => ({
        supplierId: s.supplierId,
        legacyCode: s.legacyCode ?? '—',
        name: s.name,
        tradeCreditorNgn: s2(s.tradeCreditorNgn),
        prepaidAdvanceNgn: s2(s.prepaidAdvanceNgn),
        totalDeliveredNgn: s2(s.totalDeliveredNgn),
      })),
      tradeCreditorsTotalNgn: s2(supplierOverview.totals.tradeCreditorNgn),
      supplierAdvancesTotalNgn: s2(supplierOverview.totals.prepaidAdvanceNgn),
      balanceSheet,
    },
    exceptions: deduped,
  };
}

// ---------------------------------------------------------------------------
//  Opening balance sheet at 1 January — pre-date data only, closing FX basis
// ---------------------------------------------------------------------------

interface OpeningBalanceSheet {
  fixedAssetsNgn: Decimal;
  inventoriesNgn: Decimal;
  supplierAdvancesNgn: Decimal;
  bankBalancesNgn: Decimal;
  tradeReceivablesNgn: Decimal;
  investmentsNgn: Decimal;
  corporatePayablesNgn: Decimal;
  tradeCreditorsNgn: Decimal;
  totalAssetsNgn: Decimal;
  totalLiabilitiesNgn: Decimal;
  enterpriseValueNgn: Decimal;
}

async function loadOpeningBalanceSheet(openingDay: Date, closingFx: Decimal): Promise<OpeningBalanceSheet> {
  const [ppeRow, investmentRows, bankRows, receivables, payables, suppliers, openingCosting] = await Promise.all([
    db.$queryRawUnsafe<Array<{ nbv: string }>>(
      `SELECT COALESCE(SUM(net_book_value_ngn), 0)::text AS nbv
       FROM fixed_assets
       WHERE status IN ('ACTIVE','IMPAIRED','FULLY_DEPRECIATED')
         AND purchase_date < $1::date`,
      openingDay,
    ),
    db.$queryRawUnsafe<Array<{ currency: string; value: string }>>(
      `SELECT currency::text AS currency, COALESCE(SUM(current_value), 0)::text AS value
       FROM investments
       WHERE status = 'ACTIVE' AND purchase_date < $1::date
       GROUP BY 1`,
      openingDay,
    ),
    db.$queryRawUnsafe<Array<{ currency: string; closing_balance: string | null }>>(
      `SELECT b.currency::text AS currency, cb.closing_balance::text AS closing_balance
       FROM bank_accounts b
       LEFT JOIN LATERAL (
         SELECT x.closing_balance FROM bank_closing_balances x
         WHERE x.bank_account_id = b.id AND x.week_ending < $1::date
         ORDER BY x.week_ending DESC LIMIT 1
       ) cb ON TRUE
       WHERE b.is_active = TRUE`,
      openingDay,
    ),
    // Opening receivables: unpaid portion of POs dated before 1 January,
    // receipts up to that date offset. Translated at the closing FX.
    db.$queryRawUnsafe<Array<{ ngn: string; usd: string }>>(
      `WITH po AS (
         SELECT po.id, po.currency::text AS currency, po.total_amount
         FROM purchase_orders po
         WHERE po.status IN ('PENDING','APPROVED','COMPLETED') AND po.po_date < $1::date
       ),
       paid AS (
         SELECT purchase_order_id,
                COALESCE(SUM(CASE WHEN currency = 'NGN' THEN amount ELSE 0 END), 0) AS paid_ngn,
                COALESCE(SUM(CASE WHEN currency = 'USD' THEN amount ELSE 0 END), 0) AS paid_usd
         FROM customer_payments
         WHERE receipt_date < $1::date
         GROUP BY purchase_order_id
       )
       SELECT COALESCE(SUM(GREATEST(po.total_amount - COALESCE(paid.paid_ngn, 0), 0)) FILTER (WHERE po.currency = 'NGN'), 0)::text AS ngn,
              COALESCE(SUM(GREATEST(po.total_amount - COALESCE(paid.paid_usd, 0), 0)) FILTER (WHERE po.currency = 'USD'), 0)::text AS usd
       FROM po LEFT JOIN paid ON paid.purchase_order_id = po.id`,
      openingDay,
    ),
    getCorporatePayablesPosition(openingDay),
    getSupplierPositions(openingDay),
    // Opening inventory carrying value: the costing engine over a zero-length
    // window ending 1 January applies the identical IAS 2 rules.
    getPeriodCosting(openingDay, openingDay),
  ]);

  const fixedAssetsNgn = money(ppeRow[0]?.nbv ?? '0');
  const investmentsNgn = investmentRows.reduce(
    (a, i) => a.plus(i.currency === 'USD' ? usdToNgn(toDecimal(i.value), closingFx) : toDecimal(i.value)),
    new Decimal(0),
  );
  const bankBalancesNgn = bankRows.reduce(
    (a, b) =>
      a.plus(
        b.currency === 'USD'
          ? usdToNgn(toDecimal(b.closing_balance ?? '0'), closingFx)
          : toDecimal(b.closing_balance ?? '0'),
      ),
    new Decimal(0),
  );
  const tradeReceivablesNgn = toDecimal(receivables[0]?.ngn ?? '0').plus(
    usdToNgn(toDecimal(receivables[0]?.usd ?? '0'), closingFx),
  );
  const inventoriesNgn = openingCosting.products.reduce(
    (a, p) => a.plus(p.closingRawValueNgn).plus(p.closingCleanValueNgn).plus(p.closingWasteValueNgn),
    new Decimal(0),
  );
  const supplierAdvancesNgn = suppliers.totals.prepaidAdvanceNgn;
  const tradeCreditorsNgn = suppliers.totals.tradeCreditorNgn;
  const corporatePayablesNgn = payables.totalOutstandingNgn;

  const totalAssetsNgn = fixedAssetsNgn
    .plus(inventoriesNgn)
    .plus(supplierAdvancesNgn)
    .plus(bankBalancesNgn)
    .plus(tradeReceivablesNgn)
    .plus(investmentsNgn);
  const totalLiabilitiesNgn = corporatePayablesNgn.plus(tradeCreditorsNgn);

  return {
    fixedAssetsNgn: money(fixedAssetsNgn),
    inventoriesNgn: money(inventoriesNgn),
    supplierAdvancesNgn: money(supplierAdvancesNgn),
    bankBalancesNgn: money(bankBalancesNgn),
    tradeReceivablesNgn: money(tradeReceivablesNgn),
    investmentsNgn: money(investmentsNgn),
    corporatePayablesNgn: money(corporatePayablesNgn),
    tradeCreditorsNgn: money(tradeCreditorsNgn),
    totalAssetsNgn: money(totalAssetsNgn),
    totalLiabilitiesNgn: money(totalLiabilitiesNgn),
    enterpriseValueNgn: money(totalAssetsNgn.minus(totalLiabilitiesNgn)),
  };
}

function comp(
  label: string,
  opening: Decimal,
  closing: Decimal,
  kind: 'ASSET' | 'LIABILITY',
): ClosingYearComponent {
  return {
    label,
    openingNgn: s2(opening),
    closingNgn: s2(closing),
    movementNgn: s2(toDecimal(closing).minus(toDecimal(opening))),
    kind,
  };
}

function dayStr(v: Date | string): string {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return v.slice(0, 10);
}
```

## `src/actions/auth-actions.ts`

```tsx
'use server';

/**
 * ============================================================================
 *  MODULE A — AUTHENTICATION SERVER ACTIONS
 *  ---------------------------------------------------------------------------
 *  Every action:
 *    - validates with zod (`@/schemas`),
 *    - performs its mutation inside `prisma.$transaction` with an appended
 *      `audit_logs` row written in the SAME transaction (`recordAuditLog`),
 *    - returns a constant-shape `ActionState` — never revealing whether an
 *      email, staff code or password was the failing field.
 *
 *  Exports:
 *    loginAction(prev, formData)             corporate sign-in (email OR staff code)
 *    logoutAction()                          clear cookie + USER_LOGOUT audit
 *    requestPasswordResetAction(prev, fd)    issue a time-limited SHA-256 hashed token
 *    resetPasswordAction(prev, fd)           consume token, set password, clear flag
 *    updateProfileAction(prev, fd)           update phone (and optionally password)
 *    changePasswordAction(prev, fd)          validate current password + policy, rotate
 * ============================================================================
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import {
  authenticateUser,
  clearSessionCookie,
  createSessionToken,
  setSessionCookie,
} from '@/lib/auth';
import { hashPassword, verifyPassword } from '@/lib/password';
import { requireActionSession } from '@/lib/session';
import { ROLE_LANDING, safeCallbackUrl } from '@/lib/route-access';
import { ROLE_LABEL } from '@/lib/rbac';
import { recordAuditLog } from '@/services/audit-service';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  profileSchema,
  resetPasswordSchema,
} from '@/schemas';

export interface ActionState {
  error?: string;
  ok?: boolean;
  message?: string;
  /** The issued reset token (demo transport only — production emails it). */
  token?: string;
}

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

// ---------------------------------------------------------------------------
//  SIGN-IN / SIGN-OUT
// ---------------------------------------------------------------------------

/**
 * Corporate sign-in. Accepts a staff email OR staff code (`PLK-EMP-0001`,
 * or the bare legacy digits `0001`). Blocks inactive accounts, creates the
 * signed HTTP-only cookie, writes `USER_LOGIN` to the audit trail and
 * redirects by role:
 *
 *   DIRECTOR / CFO          → `/` (CFO Financial Control Center)
 *   HOD / OPERATIONS_STAFF  → `/dashboard/stock`
 *   must_change_password    → `/profile?forcePasswordReset=1`
 */
export async function loginAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = loginSchema.safeParse({
    identifier: formData.get('identifier'),
    password: formData.get('password'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };

  const { identifier, password } = parsed.data;

  // `authenticateUser` resolves email, full staff code or the bare numeric
  // suffix (`0001` → `PLK-EMP-0001`), rejects inactive users and placeholder
  // hashes, and transparently upgrades legacy bcrypt hashes to scrypt.
  const check = await authenticateUser(identifier, password);
  if (!check) return { error: 'Invalid credentials or inactive account.' };
  const { user } = check;

  const token = createSessionToken({
    userId: user.id,
    email: user.email,
    fullName: user.fullName,
    role: user.role,
    staffCode: user.staffCode,
    mustChangePassword: check.mustChangePassword,
  });
  await setSessionCookie(token);

  await recordAuditLog(db, {
    actorId: user.id,
    actorRole: user.role,
    entityType: 'USER',
    entityId: user.id,
    action: 'USER_LOGIN',
    after: {
      identifier: identifier.trim(),
      upgradedFromLegacy: check.upgradedFromLegacy,
      mustChangePassword: check.mustChangePassword,
      role: user.role,
    },
  });

  if (check.mustChangePassword) redirect('/profile?forcePasswordReset=1');

  const callbackUrl = safeCallbackUrl(formData.get('callbackUrl')?.toString(), ROLE_LANDING[user.role]);
  // Role landing wins over an arbitrary callback when the role cannot access it.
  const landing = ROLE_LANDING[user.role];
  const target = user.role === 'HOD' || user.role === 'OPERATIONS_STAFF' ? landing : callbackUrl;
  redirect(target);
}

/** Clear the session cookie, append `USER_LOGOUT`, and return to /login. */
export async function logoutAction(): Promise<void> {
  const session = await requireActionSession().catch(() => null);
  await clearSessionCookie();
  if (session) {
    await recordAuditLog(db, {
      actorId: session.userId,
      actorRole: session.role,
      entityType: 'USER',
      entityId: session.userId,
      action: 'USER_LOGOUT',
    }).catch(() => undefined);
  }
  redirect('/login');
}

// ---------------------------------------------------------------------------
//  PASSWORD RECOVERY (self-service, unauthenticated)
// ---------------------------------------------------------------------------

/**
 * Issue a single-use reset token. Only the SHA-256 hash is persisted; the raw
 * token is returned to the caller for the demo transport (production would
 * e-mail it and return the generic message only).
 */
export async function requestPasswordResetAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = forgotPasswordSchema.safeParse({ email: formData.get('email') });
  if (!parsed.success) return { error: 'Enter a valid staff email address.' };

  const email = parsed.data.email.toLowerCase();
  const user = await db.user.findUnique({ where: { email }, select: { id: true, isActive: true, role: true } });

  // Constant-shape response: never reveal whether the account exists.
  if (!user || !user.isActive) {
    return { ok: true, message: 'If that account exists, a single-use reset token has been issued.' };
  }

  const raw = randomBytes(32).toString('hex');
  const tokenHash = createHash('sha256').update(raw).digest('hex');

  await db.$transaction(async (tx) => {
    await tx.passwordResetToken.create({
      data: { userId: user.id, tokenHash, expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS) },
    });
    await recordAuditLog(tx, {
      actorId: user.id,
      actorRole: null,
      entityType: 'USER',
      entityId: user.id,
      action: 'PASSWORD_RESET_REQUESTED',
      after: { expiresInMinutes: RESET_TOKEN_TTL_MS / 60_000 },
    });
  });

  return {
    ok: true,
    token: raw,
    message: 'Single-use token issued. It expires in 60 minutes and can be used once.',
  };
}

/**
 * Consume a reset token and set the new password. Validates the password
 * policy, marks the token used, clears `must_change_password` and writes the
 * audit row — all in one transaction.
 */
export async function resetPasswordAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const parsed = resetPasswordSchema.safeParse({
    token: formData.get('token'),
    password: formData.get('password'),
    confirmPassword: formData.get('confirmPassword'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };

  const tokenHash = createHash('sha256').update(parsed.data.token.trim()).digest('hex');
  const rec = await db.passwordResetToken.findUnique({
    where: { tokenHash },
    select: { id: true, userId: true, usedAt: true, expiresAt: true },
  });
  if (!rec || rec.usedAt || rec.expiresAt < new Date()) {
    return { error: 'Token is invalid, expired or already used.' };
  }

  const passwordHash = await hashPassword(parsed.data.password);

  await db.$transaction(async (tx) => {
    const user = await tx.user.findUniqueOrThrow({ where: { id: rec.userId }, select: { role: true } });
    await tx.user.update({
      where: { id: rec.userId },
      data: { passwordHash, mustChangePassword: false },
    });
    await tx.passwordResetToken.update({ where: { id: rec.id }, data: { usedAt: new Date() } });
    await recordAuditLog(tx, {
      actorId: rec.userId,
      actorRole: user.role,
      entityType: 'USER',
      entityId: rec.userId,
      action: 'PASSWORD_RESET_COMPLETED',
    });
  });

  redirect('/login?reset=1');
}

// ---------------------------------------------------------------------------
//  PROFILE (authenticated)
// ---------------------------------------------------------------------------

/** Update contact details; optionally rotate the password in the same call. */
export async function updateProfileAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireActionSession();
  const parsed = profileSchema.safeParse({
    phone: formData.get('phone') ?? '',
    currentPassword: formData.get('currentPassword') ?? '',
    newPassword: formData.get('newPassword') ?? '',
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };

  const user = await db.user.findUniqueOrThrow({ where: { id: session.userId } });

  let passwordHash: string | null = null;
  if (parsed.data.newPassword) {
    if (!parsed.data.currentPassword) return { error: 'Enter your current password to set a new one.' };
    const ok = await verifyPassword(parsed.data.currentPassword, user.passwordHash);
    if (!ok) return { error: 'Current password is incorrect.' };
    const policy = changePasswordSchema.safeParse({
      currentPassword: parsed.data.currentPassword,
      newPassword: parsed.data.newPassword,
      confirmPassword: parsed.data.newPassword,
    });
    if (!policy.success) return { error: policy.error.issues[0]?.message ?? 'Password does not meet policy.' };
    passwordHash = await hashPassword(parsed.data.newPassword);
  }

  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        phone: parsed.data.phone || null,
        ...(passwordHash ? { passwordHash, mustChangePassword: false } : {}),
      },
    });
    await recordAuditLog(tx, {
      actorId: user.id,
      actorRole: user.role,
      entityType: 'USER',
      entityId: user.id,
      action: passwordHash ? 'PASSWORD_CHANGED' : 'PROFILE_UPDATED',
      before: { phone: user.phone },
      after: { phone: parsed.data.phone || null },
    });
  });

  if (passwordHash) {
    // Refresh the signed cookie so the cleared flag is reflected immediately.
    const token = createSessionToken({
      userId: user.id, email: user.email, fullName: user.fullName,
      role: user.role, staffCode: user.staffCode, mustChangePassword: false,
    });
    await setSessionCookie(token);
  }

  revalidatePath('/profile');
  return { ok: true, message: passwordHash ? 'Password updated. Your account is fully secured.' : 'Profile updated.' };
}

/**
 * Dedicated password rotation. Validates the current password, enforces the
 * strong policy (min 8 chars, upper, lower, number/symbol), persists the new
 * scrypt hash, clears `must_change_password` and records the audit row.
 */
export async function changePasswordAction(prev: ActionState, formData: FormData): Promise<ActionState> {
  const session = await requireActionSession();
  const parsed = changePasswordSchema.safeParse({
    currentPassword: formData.get('currentPassword'),
    newPassword: formData.get('newPassword'),
    confirmPassword: formData.get('confirmPassword'),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };

  if (parsed.data.newPassword === parsed.data.currentPassword) {
    return { error: 'The new password must be different from the current password.' };
  }

  const user = await db.user.findUniqueOrThrow({ where: { id: session.userId } });
  const ok = await verifyPassword(parsed.data.currentPassword, user.passwordHash);
  if (!ok) return { error: 'Current password is incorrect.' };

  const passwordHash = await hashPassword(parsed.data.newPassword);

  await db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false },
    });
    await recordAuditLog(tx, {
      actorId: user.id,
      actorRole: user.role,
      entityType: 'USER',
      entityId: user.id,
      action: 'PASSWORD_CHANGED',
      after: { role: ROLE_LABEL[user.role], forcedRotation: user.mustChangePassword },
    });
  });

  const token = createSessionToken({
    userId: user.id, email: user.email, fullName: user.fullName,
    role: user.role, staffCode: user.staffCode, mustChangePassword: false,
  });
  await setSessionCookie(token);

  revalidatePath('/profile');
  return { ok: true, message: 'Password changed. You can now return to the workspace.' };
}
```

## `src/actions/inventory-audit-actions.ts`

```tsx
'use server';

/**
 * ============================================================================
 *  INVENTORY AUDIT TRAIL — Server Action for the expandable ledger drawer
 *  ---------------------------------------------------------------------------
 *  `getProductAuditTrailAction({ productId, season, year })`
 *
 *  Returns the five source-transaction tabs for one product over the selected
 *  period, each built from a single grouped SQL query:
 *
 *    a) Raw Purchases      stock_purchases (+ supplier name)
 *    b) Daily Cleaning     daily_cleaning_logs (yield % computed in Decimal)
 *    c) Inter-Grade        clean_product_transfers (from → to grade)
 *    d) Dispatches         dispatches (+ customer, truck, waybill, status)
 *    e) Waste Sales        waste_sales (+ buyer, grade, price, total)
 *
 *  Auth: any authenticated, non-flagged session (operational read).
 *  The payload is a plain DTO (`AuditDrawerPayload`) — Decimal values are
 *  serialised to exact strings before crossing the RSC boundary.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, pct, toDecimal } from '@/lib/money';
import { parseSeason, parseYear, resolvePeriod } from '@/lib/period';
import { requireActionSession } from '@/lib/session';
import type { AuditDrawerPayload, AuditDrawerTabRow } from '@/lib/serializers';
import { WASTE_GRADE_LABELS } from '@/lib/queries/control-center';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

function day(v: Date | string): string {
  if (v instanceof Date) return utcDay(v).toISOString().slice(0, 10);
  return v.slice(0, 10);
}

function ngn2(v: string | number | Decimal): string {
  return money(v).toFixed(2);
}

function kg3(v: string | number | Decimal): string {
  return toDecimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);
}

export interface AuditTrailActionInput {
  productId: string;
  season?: string;
  year?: string;
}

export interface AuditTrailActionResult {
  ok: boolean;
  error?: string;
  payload?: AuditDrawerPayload;
}

export async function getProductAuditTrailAction(input: AuditTrailActionInput): Promise<AuditTrailActionResult> {
  await requireActionSession();

  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!input?.productId || !uuidRe.test(input.productId)) {
    return { ok: false, error: 'A valid product id is required.' };
  }

  const season = parseSeason(input.season);
  const year = parseYear(input.year);
  const period = resolvePeriod(season, year);
  const start = utcDay(period.start);
  const end = utcDay(period.end);

  try {
    const product = await db.product.findUnique({
      where: { id: input.productId },
      select: { id: true, legacyCode: true, name: true },
    });
    if (!product) return { ok: false, error: 'Product not found.' };

    const [purchases, cleaning, transfersOut, transfersIn, dispatches, wasteSales] = await Promise.all([
      db.$queryRawUnsafe<
        Array<{ purchase_date: Date; stock_ref: string; supplier: string | null; bags_count: number | null; qty_kg: string; unit_cost_ngn: string; total_ngn: string }>
      >(
        `SELECT sp.purchase_date, sp.stock_ref, s.name AS supplier, sp.bags_count,
                sp.qty_kg::text AS qty_kg, sp.unit_cost_ngn::text AS unit_cost_ngn,
                sp.total_ngn::text AS total_ngn
         FROM stock_purchases sp
         LEFT JOIN suppliers s ON s.id = sp.supplier_id
         WHERE sp.status = 'APPROVED' AND sp.product_id = $1::uuid
           AND sp.purchase_date >= $2::date AND sp.purchase_date < $3::date
         ORDER BY sp.purchase_date, sp.stock_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<
        Array<{
          production_date: Date; log_ref: string; raw_used_kg: string; clean_output_kg: string;
          red_gum_kg: string; danger_kg: string; stone_gum_kg: string; tsaki_kg: string;
          dust_kg: string; grade_3_kg: string; powder_kg: string; grade_2_special_kg: string;
        }>
      >(
        `SELECT l.production_date, l.log_ref, l.raw_used_kg::text AS raw_used_kg,
                l.clean_output_kg::text AS clean_output_kg, l.red_gum_kg::text AS red_gum_kg,
                l.danger_kg::text AS danger_kg, l.stone_gum_kg::text AS stone_gum_kg,
                l.tsaki_kg::text AS tsaki_kg, l.dust_kg::text AS dust_kg,
                l.grade_3_kg::text AS grade_3_kg, l.powder_kg::text AS powder_kg,
                l.grade_2_special_kg::text AS grade_2_special_kg
         FROM daily_cleaning_logs l
         WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
           AND l.product_id = $1::uuid
           AND l.production_date >= $2::date AND l.production_date < $3::date
         ORDER BY l.production_date, l.log_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<Array<{ transfer_date: Date; transfer_ref: string; from_code: string; to_code: string; qty_kg: string; reason: string | null }>>(
        `SELECT t.transfer_date, t.transfer_ref, fp.legacy_code AS from_code,
                tp.legacy_code AS to_code, t.qty_kg::text AS qty_kg, t.reason
         FROM clean_product_transfers t
         JOIN products fp ON fp.id = t.from_product_id
         JOIN products tp ON tp.id = t.to_product_id
         WHERE t.from_product_id = $1::uuid
           AND t.transfer_date >= $2::date AND t.transfer_date < $3::date
         ORDER BY t.transfer_date, t.transfer_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<Array<{ transfer_date: Date; transfer_ref: string; from_code: string; to_code: string; qty_kg: string; reason: string | null }>>(
        `SELECT t.transfer_date, t.transfer_ref, fp.legacy_code AS from_code,
                tp.legacy_code AS to_code, t.qty_kg::text AS qty_kg, t.reason
         FROM clean_product_transfers t
         JOIN products fp ON fp.id = t.from_product_id
         JOIN products tp ON tp.id = t.to_product_id
         WHERE t.to_product_id = $1::uuid
           AND t.transfer_date >= $2::date AND t.transfer_date < $3::date
         ORDER BY t.transfer_date, t.transfer_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<
        Array<{ dispatch_date: Date; tracking_ref: string; waybill_no: string; customer: string; truck_no: string; qty_kg: string; status: string }>
      >(
        `SELECT d.dispatch_date, d.tracking_ref, d.waybill_no,
                COALESCE(c.company_name, c.buyer_name) AS customer, d.truck_no,
                d.qty_kg::text AS qty_kg, d.status::text AS status
         FROM dispatches d
         JOIN customers c ON c.id = d.customer_id
         WHERE d.status <> 'CANCELLED' AND d.product_id = $1::uuid
           AND d.dispatch_date >= $2::date AND d.dispatch_date < $3::date
         ORDER BY d.dispatch_date, d.tracking_ref`,
        product.id, start, end,
      ),
      db.$queryRawUnsafe<
        Array<{ sale_date: Date; sales_ref: string; waste_grade: string; customer_name: string; qty_kg: string; unit_price_ngn: string; total_amount_ngn: string }>
      >(
        `SELECT w.sale_date, w.sales_ref, w.waste_grade::text AS waste_grade, w.customer_name,
                w.qty_kg::text AS qty_kg, w.unit_price_ngn::text AS unit_price_ngn,
                w.total_amount_ngn::text AS total_amount_ngn
         FROM waste_sales w
         WHERE w.product_id = $1::uuid
           AND w.sale_date >= $2::date AND w.sale_date < $3::date
         ORDER BY w.sale_date, w.sales_ref`,
        product.id, start, end,
      ),
    ]);

    // ---- a) Raw purchases ----
    const purchaseRows: AuditDrawerTabRow[] = purchases.map((r) => ({
      cells: [
        day(r.purchase_date),
        r.stock_ref,
        r.supplier ?? '—',
        r.bags_count?.toString() ?? '—',
        kg3(r.qty_kg),
        ngn2(r.unit_cost_ngn),
        ngn2(r.total_ngn),
      ],
      mono: false,
    }));

    // ---- b) Daily cleaning logs ----
    const cleaningRows: AuditDrawerTabRow[] = cleaning.map((r) => {
      const raw = toDecimal(r.raw_used_kg);
      const clean = toDecimal(r.clean_output_kg);
      const waste = toDecimal(r.red_gum_kg)
        .plus(r.danger_kg).plus(r.stone_gum_kg).plus(r.tsaki_kg)
        .plus(r.dust_kg).plus(r.grade_3_kg).plus(r.powder_kg).plus(r.grade_2_special_kg);
      return {
        cells: [
          day(r.production_date),
          r.log_ref,
          kg3(raw),
          kg3(clean),
          kg3(waste),
          pct(clean, raw, 2),
        ],
      };
    });

    // ---- c) Inter-grade transfers (out + in, chronological) ----
    const transferEvents = [
      ...transfersOut.map((t) => ({ ...t, direction: 'OUT' as const })),
      ...transfersIn.map((t) => ({ ...t, direction: 'IN' as const })),
    ].sort((a, b) => day(a.transfer_date).localeCompare(day(b.transfer_date)) || a.transfer_ref.localeCompare(b.transfer_ref));

    const transferRows: AuditDrawerTabRow[] = transferEvents.map((t) => ({
      cells: [
        day(t.transfer_date),
        t.transfer_ref,
        t.from_code,
        t.to_code,
        kg3(t.qty_kg),
        t.direction === 'OUT' ? 'Transfer out' : 'Transfer in',
      ],
      tone: t.direction === 'OUT' ? 'muted' : 'default',
    }));

    // ---- d) Dispatches ----
    const dispatchRows: AuditDrawerTabRow[] = dispatches.map((r) => ({
      cells: [
        day(r.dispatch_date),
        r.tracking_ref,
        r.waybill_no,
        r.customer,
        r.truck_no,
        kg3(r.qty_kg),
        r.status.replaceAll('_', ' '),
      ],
    }));

    // ---- e) Waste sales ----
    const wasteRows: AuditDrawerTabRow[] = wasteSales.map((r) => ({
      cells: [
        day(r.sale_date),
        r.sales_ref,
        WASTE_GRADE_LABELS[r.waste_grade] ?? r.waste_grade.replaceAll('_', ' '),
        r.customer_name,
        kg3(r.qty_kg),
        ngn2(r.unit_price_ngn),
        ngn2(r.total_amount_ngn),
      ],
    }));

    const payload: AuditDrawerPayload = {
      productId: product.id,
      productName: `${product.legacyCode} · ${product.name}`,
      tabs: [
        {
          id: 'purchases',
          label: 'Raw Purchases',
          columns: ['Date', 'Stock Ref', 'Supplier', 'Bags', 'KG', 'Unit Cost (₦)', 'Total (₦)'],
          rows: purchaseRows,
          emptyMessage: 'No approved raw purchases for this product in the period.',
        },
        {
          id: 'cleaning',
          label: 'Daily Cleaning Logs',
          columns: ['Date', 'Log Ref', 'Raw Used (KG)', 'Clean Out (KG)', 'Waste Out (KG)', 'Yield %'],
          rows: cleaningRows,
          emptyMessage: 'No approved cleaning runs for this product in the period.',
        },
        {
          id: 'transfers',
          label: 'Inter-Grade Transfers',
          columns: ['Date', 'Transfer Ref', 'From Grade', 'To Grade', 'KG', 'Direction'],
          rows: transferRows,
          emptyMessage: 'No inter-grade transfers involving this product in the period.',
        },
        {
          id: 'dispatches',
          label: 'Dispatches',
          columns: ['Date', 'Tracking Ref', 'Waybill', 'Customer', 'Truck', 'KG', 'Status'],
          rows: dispatchRows,
          emptyMessage: 'No dispatches of this product in the period.',
        },
        {
          id: 'wasteSales',
          label: 'Waste Sales',
          columns: ['Date', 'Sales Ref', 'Waste Grade', 'Buyer', 'KG', 'Price (₦/KG)', 'Total (₦)'],
          rows: wasteRows,
          emptyMessage: 'No by-product sales recorded for this product in the period.',
        },
      ],
    };

    return { ok: true, payload };
  } catch (err) {
    console.error('[getProductAuditTrailAction]', err instanceof Error ? err.message : err);
    return { ok: false, error: 'The audit trail could not be loaded. No figures are shown rather than misleading zeros.' };
  }
}
```

## `src/app/(auth)/layout.tsx`

```tsx
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { BsShieldCheck, BsBoxSeam, BsGlobe2, BsGraphUpArrow } from 'react-icons/bs';

export const metadata: Metadata = {
  title: { default: 'Pluck Agro Allied Limited — Secure Access', template: '%s · Pluck Agro ERP' },
};

/**
 * Executive split-screen authentication shell.
 *   Left  — dark navy brand panel: company identity, commodity-export tagline,
 *           three control pillars and a security notice.
 *   Right — form column on the CFO surface background.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-screen grid-cols-1 lg:grid-cols-[1.05fr_1fr]">
      {/* ---------------- Brand panel ---------------- */}
      <aside
        className="relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex"
        style={{ background: 'linear-gradient(135deg, #0b1220, #152238)' }}
      >
        {/* subtle grid texture */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'linear-gradient(#ffffff 1px, transparent 1px), linear-gradient(90deg, #ffffff 1px, transparent 1px)',
            backgroundSize: '44px 44px',
          }}
        />

        <div className="relative flex items-center gap-3">
          <span className="grid h-11 w-11 place-items-center rounded-xl bg-cfo-green text-sm font-black tracking-tight text-white shadow-cfo-inset">
            PA
          </span>
          <div className="leading-tight">
            <p className="text-[15px] font-bold tracking-wide">PLUCK AGRO</p>
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-400">Allied Limited</p>
          </div>
        </div>

        <div className="relative max-w-lg">
          <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-300">
            <BsGlobe2 size={11} aria-hidden /> Gum Arabic · GR-I · GR-II · PP · Export
          </p>
          <h1 className="text-[34px] font-bold leading-[1.15] tracking-tight">
            Every kilogram.
            <br />
            Every container.
            <br />
            <span className="text-cfo-green">Every kobo accounted for.</span>
          </h1>
          <p className="mt-5 max-w-md text-[13px] leading-relaxed text-slate-300">
            Audit-grade ERP for procurement, milling, export logistics, treasury and IAS 2 costing —
            the financial control center for Nigeria&apos;s Gum Arabic trade.
          </p>

          <ul className="mt-7 grid grid-cols-1 gap-3 text-[12px] text-slate-300 sm:grid-cols-3">
            <li className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <BsBoxSeam size={15} className="mb-1.5 text-cfo-green" aria-hidden />
              <p className="font-bold text-white">Mass balance</p>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                Raw → Clean + Waste reconciled to the gram; deficits surface, never clamp.
              </p>
            </li>
            <li className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <BsGraphUpArrow size={15} className="mb-1.5 text-cfo-green" aria-hidden />
              <p className="font-bold text-white">IAS 2 costing</p>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                AVCO raw cost, factory conversion pool and by-product NRV credits per clean KG.
              </p>
            </li>
            <li className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <BsShieldCheck size={15} className="mb-1.5 text-cfo-green" aria-hidden />
              <p className="font-bold text-white">Asset-backed EV</p>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                Enterprise value is the accounting identity — assets less liabilities, to the kobo.
              </p>
            </li>
          </ul>
        </div>

        <div className="relative rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Security notice</p>
          <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-slate-400">
            Access is restricted to authorised Pluck Agro staff. Every sign-in, approval and ledger change is
            written to an append-only audit trail. Never share credentials — accounts migrated from the legacy
            system must set a new password at first sign-in.
          </p>
        </div>
      </aside>

      {/* ---------------- Form column ---------------- */}
      <main className="flex items-center justify-center bg-cfo-bg p-6 sm:p-10">
        <div className="w-full max-w-[400px]">
          {/* Compact brand header for mobile (brand panel hidden below lg) */}
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-cfo-navy text-sm font-black tracking-tight text-white">PA</span>
            <div className="leading-tight">
              <p className="text-[13px] font-bold tracking-wide text-cfo-ink">PLUCK AGRO</p>
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cfo-muted">Allied Limited</p>
            </div>
          </div>
          {children}
          <p className="mt-8 text-center text-[10.5px] text-cfo-muted">
            © {new Date().getFullYear()} Pluck Agro Allied Limited · Executive ERP
          </p>
        </div>
      </main>
    </div>
  );
}
```

## `src/app/(auth)/login/page.tsx`

```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowRight, BsShieldCheck } from 'react-icons/bs';

import LoginForm from './LoginForm';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reset?: string; callbackUrl?: string; denied?: string }>;
}) {
  const sp = await searchParams;

  return (
    <div className="cfo-card cfo-card-pad">
      <div className="mb-6">
        <span className="mb-4 inline-grid h-11 w-11 place-items-center rounded-xl bg-cfo-navy text-white">
          <BsShieldCheck size={18} aria-hidden />
        </span>
        <h1 className="text-[22px] font-bold tracking-tight text-cfo-ink">Corporate Sign-In</h1>
        <p className="mt-1 text-[13px] leading-relaxed text-cfo-muted">
          Enter your staff email or staff code and your password.
        </p>
      </div>

      {sp.reset && (
        <p
          role="status"
          className="mb-4 rounded-xl border border-cfo-green/30 bg-cfo-green-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-green"
        >
          Password updated. Sign in with your new password.
        </p>
      )}

      {sp.denied && (
        <p
          role="alert"
          className="mb-4 rounded-xl border border-cfo-orange/40 bg-cfo-orange-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-orange"
        >
          Your role does not have access to that page. Sign in with an authorised account.
        </p>
      )}

      <LoginForm callbackUrl={sp.callbackUrl} />

      <div className="mt-5 flex items-center justify-between text-[12px]">
        <Link href="/forgot-password" className="font-semibold text-cfo-blue hover:underline">
          Forgot password?
        </Link>
        <span className="inline-flex items-center gap-1 text-[11px] text-cfo-muted">
          <BsArrowRight size={11} aria-hidden /> Role-based landing
        </span>
      </div>

      <div className="mt-6 rounded-xl border border-cfo-line bg-cfo-surface-2 px-4 py-3 text-[11px] leading-relaxed text-cfo-muted">
        <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-ink">Demo accounts</p>
        <div className="grid grid-cols-1 gap-0.5 font-mono text-[10.5px]">
          <p>director@pluckagro.ng / Director@2026</p>
          <p>cfo@pluckagro.ng / Cfo@2026</p>
          <p>hod@pluckagro.ng / Hod@2026</p>
          <p>ops@pluckagro.ng / Ops@2026</p>
        </div>
      </div>
    </div>
  );
}
```

## `src/app/(auth)/login/LoginForm.tsx`

```tsx
'use client';

import { useActionState, useState } from 'react';
import { BsExclamationTriangle, BsEye, BsEyeSlash, BsShieldLock } from 'react-icons/bs';

import { loginAction, type ActionState } from '@/actions/auth-actions';

const INITIAL: ActionState = {};

const inputCls =
  'h-11 w-full rounded-xl border border-cfo-line bg-white px-3 text-[13px] text-cfo-ink placeholder:text-cfo-muted/60 focus:border-cfo-blue focus:outline-none focus:ring-2 focus:ring-cfo-blue/20';

/**
 * Corporate sign-in form.
 *   - accepts a staff EMAIL or STAFF CODE (`PLK-EMP-0001` or `0001`)
 *   - password visibility toggle (BsEye / BsEyeSlash)
 *   - React 19 `useActionState` error banner + pending state
 */
export default function LoginForm({ callbackUrl }: { callbackUrl?: string }) {
  const [state, formAction, pending] = useActionState(loginAction, INITIAL);
  const [showPassword, setShowPassword] = useState(false);

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {callbackUrl && <input type="hidden" name="callbackUrl" value={callbackUrl} />}

      {state.error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-cfo-red/30 bg-cfo-red-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-red"
        >
          <BsExclamationTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          <span>{state.error}</span>
        </div>
      )}

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          Email or staff code
        </span>
        <input
          name="identifier"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          placeholder="cfo@pluckagro.ng · PLK-EMP-0002 · 0002"
          className={inputCls}
          aria-invalid={state.error ? true : undefined}
        />
      </label>

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          Password
        </span>
        <span className="relative block">
          <input
            name="password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            required
            placeholder="••••••••••"
            className={`${inputCls} pr-11`}
            aria-invalid={state.error ? true : undefined}
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            aria-pressed={showPassword}
            className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-cfo-muted hover:bg-cfo-surface-2 hover:text-cfo-ink"
          >
            {showPassword ? <BsEyeSlash size={15} aria-hidden /> : <BsEye size={15} aria-hidden />}
          </button>
        </span>
      </label>

      <button
        type="submit"
        disabled={pending}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[13px] font-bold text-white transition-opacity disabled:opacity-60"
      >
        {pending ? (
          <>
            <span
              aria-hidden
              className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white"
            />
            Verifying credentials…
          </>
        ) : (
          <>
            <BsShieldLock size={13} aria-hidden /> Sign in securely
          </>
        )}
      </button>

      <p className="text-center text-[11px] leading-relaxed text-cfo-muted">
        By signing in you accept that all activity is recorded in the audit trail.
      </p>
    </form>
  );
}
```

## `src/app/(auth)/forgot-password/page.tsx`

```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowLeft, BsKeyFill } from 'react-icons/bs';

import ForgotForm from './ForgotForm';

export const metadata: Metadata = { title: 'Password recovery' };

export default function ForgotPasswordPage() {
  return (
    <div className="cfo-card cfo-card-pad">
      <div className="mb-6">
        <span className="mb-4 inline-grid h-11 w-11 place-items-center rounded-xl bg-cfo-navy text-white">
          <BsKeyFill size={17} aria-hidden />
        </span>
        <h1 className="text-[22px] font-bold tracking-tight text-cfo-ink">Password Recovery</h1>
        <p className="mt-1 text-[13px] leading-relaxed text-cfo-muted">
          Request a single-use token for your staff email, then set a strong new password.
        </p>
      </div>

      <ForgotForm />

      <Link
        href="/login"
        className="mt-6 inline-flex items-center gap-1.5 text-[12px] font-semibold text-cfo-blue hover:underline"
      >
        <BsArrowLeft size={11} aria-hidden /> Back to sign in
      </Link>
    </div>
  );
}
```

## `src/app/(auth)/forgot-password/ForgotForm.tsx`

```tsx
'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { BsCheckCircle, BsExclamationTriangle, BsKey, BsSearch } from 'react-icons/bs';

import {
  requestPasswordResetAction,
  resetPasswordAction,
  type ActionState,
} from '@/actions/auth-actions';

const INITIAL: ActionState = {};

const inputCls =
  'h-11 w-full rounded-xl border border-cfo-line bg-white px-3 text-[13px] text-cfo-ink placeholder:text-cfo-muted/60 focus:border-cfo-blue focus:outline-none focus:ring-2 focus:ring-cfo-blue/20';

/**
 * Two-step password recovery:
 *   Step 1 — request: enter staff email → a single-use SHA-256 hashed token is
 *            issued (expires in 60 minutes).
 *   Step 2 — reset:   paste the token, choose a new password satisfying the
 *            strong policy, confirm. Success redirects to `/login?reset=1`.
 */
export default function ForgotForm() {
  const [step, setStep] = useState<1 | 2>(1);

  const [reqState, reqAction, reqPending] = useActionState(requestPasswordResetAction, INITIAL);
  const [resetState, resetAction, resetPending] = useActionState(resetPasswordAction, INITIAL);

  return (
    <div className="space-y-5">
      {/* Step indicator */}
      <ol className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.12em]">
        <li className={step === 1 ? 'text-cfo-ink' : 'text-cfo-green'}>1 · Request</li>
        <li aria-hidden className="h-px flex-1 bg-cfo-line" />
        <li className={step === 2 ? 'text-cfo-ink' : 'text-cfo-muted'}>2 · Reset</li>
      </ol>

      {/* ---------------- STEP 1 ---------------- */}
      {step === 1 && (
        <form action={reqAction} className="space-y-4" noValidate>
          {reqState.error && (
            <p role="alert" className="flex items-start gap-2 rounded-xl border border-cfo-red/30 bg-cfo-red-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-red">
              <BsExclamationTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /> {reqState.error}
            </p>
          )}

          {reqState.ok && (
            <div
              role="status"
              className="rounded-xl border border-cfo-green/30 bg-cfo-green-soft px-3 py-2.5 text-[12px] text-cfo-green"
            >
              <p className="flex items-center gap-1.5 font-semibold">
                <BsCheckCircle size={13} aria-hidden /> {reqState.message}
              </p>
              {reqState.token && (
                <>
                  <p className="mt-2 text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-green/80">
                    Reset token (demo transport)
                  </p>
                  <code className="mt-1 block break-all rounded-lg border border-cfo-green/20 bg-white px-2.5 py-2 font-mono text-[10.5px] text-cfo-ink">
                    {reqState.token}
                  </code>
                  <p className="mt-1.5 text-[10.5px] text-cfo-muted">
                    In production this token is emailed. Copy it and continue to step 2.
                  </p>
                </>
              )}
              <button
                type="button"
                onClick={() => setStep(2)}
                className="mt-3 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[12.5px] font-bold text-white"
              >
                <BsKey size={13} aria-hidden /> Continue to set a new password
              </button>
            </div>
          )}

          <label className="block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
              Staff email
            </span>
            <input name="email" type="email" autoComplete="email" required placeholder="you@pluckagro.ng" className={inputCls} />
          </label>

          <button
            type="submit"
            disabled={reqPending}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-blue text-[13px] font-bold text-white disabled:opacity-60"
          >
            {reqPending ? (
              <>
                <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                Issuing token…
              </>
            ) : (
              <>
                <BsSearch size={13} aria-hidden /> Request reset token
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setStep(2)}
            className="w-full text-center text-[11.5px] font-semibold text-cfo-blue hover:underline"
          >
            I already have a reset token →
          </button>
        </form>
      )}

      {/* ---------------- STEP 2 ---------------- */}
      {step === 2 && (
        <form action={resetAction} className="space-y-4" noValidate>
          {resetState.error && (
            <p role="alert" className="flex items-start gap-2 rounded-xl border border-cfo-red/30 bg-cfo-red-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-red">
              <BsExclamationTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /> {resetState.error}
            </p>
          )}

          <label className="block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
              Single-use reset token
            </span>
            <textarea
              name="token"
              required
              rows={2}
              placeholder="Paste the 64-character token"
              className="w-full rounded-xl border border-cfo-line bg-white px-3 py-2 font-mono text-[11px] text-cfo-ink focus:border-cfo-blue focus:outline-none focus:ring-2 focus:ring-cfo-blue/20"
            />
          </label>

          <label className="block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
              New password
            </span>
            <input
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              placeholder="At least 8 characters"
              className={inputCls}
            />
            <span className="mt-1 block text-[10.5px] leading-snug text-cfo-muted">
              Minimum 8 characters with an uppercase letter, a lowercase letter, and a number or symbol.
            </span>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
              Confirm new password
            </span>
            <input
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              className={inputCls}
            />
          </label>

          <button
            type="submit"
            disabled={resetPending}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[13px] font-bold text-white disabled:opacity-60"
          >
            {resetPending ? (
              <>
                <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                Updating password…
              </>
            ) : (
              <>
                <BsKey size={13} aria-hidden /> Set new password
              </>
            )}
          </button>

          <div className="flex items-center justify-between text-[11.5px]">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="font-semibold text-cfo-blue hover:underline"
            >
              ← Back to step 1
            </button>
            <Link href="/login" className="font-semibold text-cfo-muted hover:text-cfo-ink hover:underline">
              Sign in
            </Link>
          </div>
        </form>
      )}
    </div>
  );
}
```

## `src/app/(auth)/reset-password/page.tsx`

```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowLeft, BsShieldCheck } from 'react-icons/bs';

import ResetForm from './ResetForm';

export const metadata: Metadata = { title: 'Reset password' };

/**
 * Direct deep-link reset page (`/reset-password?token=…`). The two-step flow
 * on `/forgot-password` is the primary path; this page supports a token
 * delivered by email or an operator.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const sp = await searchParams;

  return (
    <div className="cfo-card cfo-card-pad">
      <div className="mb-6">
        <span className="mb-4 inline-grid h-11 w-11 place-items-center rounded-xl bg-cfo-navy text-white">
          <BsShieldCheck size={18} aria-hidden />
        </span>
        <h1 className="text-[22px] font-bold tracking-tight text-cfo-ink">Set a new password</h1>
        <p className="mt-1 text-[13px] leading-relaxed text-cfo-muted">
          Paste your single-use reset token and choose a strong new password.
        </p>
      </div>

      <ResetForm defaultToken={sp.token ?? ''} />

      <Link
        href="/login"
        className="mt-6 inline-flex items-center gap-1.5 text-[12px] font-semibold text-cfo-blue hover:underline"
      >
        <BsArrowLeft size={11} aria-hidden /> Back to sign in
      </Link>
    </div>
  );
}
```

## `src/app/(auth)/reset-password/ResetForm.tsx`

```tsx
'use client';

import { useActionState } from 'react';
import { BsExclamationTriangle } from 'react-icons/bs';

import { resetPasswordAction, type ActionState } from '@/actions/auth-actions';

const INITIAL: ActionState = {};

const inputCls =
  'h-11 w-full rounded-xl border border-cfo-line bg-white px-3 text-[13px] text-cfo-ink placeholder:text-cfo-muted/60 focus:border-cfo-blue focus:outline-none focus:ring-2 focus:ring-cfo-blue/20';

export default function ResetForm({ defaultToken }: { defaultToken: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, INITIAL);

  return (
    <form action={action} className="space-y-4" noValidate>
      {state.error && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-cfo-red/30 bg-cfo-red-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-red"
        >
          <BsExclamationTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /> {state.error}
        </p>
      )}

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          Reset token
        </span>
        <textarea
          name="token"
          required
          rows={2}
          defaultValue={defaultToken}
          placeholder="Paste the 64-character token"
          className="w-full rounded-xl border border-cfo-line bg-white px-3 py-2 font-mono text-[11px] text-cfo-ink focus:border-cfo-blue focus:outline-none focus:ring-2 focus:ring-cfo-blue/20"
        />
      </label>

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          New password
        </span>
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          placeholder="At least 8 characters"
          className={inputCls}
        />
        <span className="mt-1 block text-[10.5px] leading-snug text-cfo-muted">
          Minimum 8 characters with an uppercase letter, a lowercase letter, and a number or symbol.
        </span>
      </label>

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          Confirm new password
        </span>
        <input
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          className={inputCls}
        />
      </label>

      <button
        type="submit"
        disabled={pending}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[13px] font-bold text-white disabled:opacity-60"
      >
        {pending ? (
          <>
            <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            Updating password…
          </>
        ) : (
          'Update password'
        )}
      </button>
    </form>
  );
}
```

## `src/components/cfo/PeriodFilterBar.tsx`

```tsx
'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTransition } from 'react';
import { BsArrowRepeat, BsPrinter } from 'react-icons/bs';

/**
 * Period selector for every executive screen.
 *
 *   Year     — 2023 … current year
 *   Season   — Main Season  (01 Nov [Year-1] — 30 Jun [Year])
 *              Off Season   (01 Jul [Year]     — 31 Oct [Year])
 *              Full Year    (01 Jan [Year]     — 31 Dec [Year])
 *
 * Updates the URL search params with `router.push` inside `useTransition`
 * so the server components re-render without a full page reload and the
 * loading skeleton shows during the transition. The Print button triggers
 * `window.print()` — the `@media print` stylesheet strips all chrome.
 */
export interface PeriodFilterBarProps {
  year: number;
  season: 'MAIN_SEASON' | 'OFF_SEASON' | 'FULL_YEAR';
  years: number[];
  /** Extra query params to preserve across period changes. */
  preserve?: Record<string, string | undefined>;
}

const SEASONS: Array<{ value: PeriodFilterBarProps['season']; label: string; hint: string }> = [
  { value: 'MAIN_SEASON', label: 'Main Season', hint: '01 Nov (prev. year) — 30 Jun' },
  { value: 'OFF_SEASON', label: 'Off Season', hint: '01 Jul — 31 Oct' },
  { value: 'FULL_YEAR', label: 'Full Year', hint: '01 Jan — 31 Dec' },
];

export default function PeriodFilterBar({ year, season, years, preserve }: PeriodFilterBarProps) {
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  const update = (key: 'year' | 'season', value: string) => {
    const next = new URLSearchParams(searchParams?.toString() ?? '');
    next.set(key, value);
    for (const [k, v] of Object.entries(preserve ?? {})) {
      if (v === undefined) next.delete(k);
      else next.set(k, v);
    }
    startTransition(() => {
      router.push(`${pathname}?${next.toString()}`, { scroll: false });
    });
  };

  const activeSeason = SEASONS.find((s) => s.value === season) ?? SEASONS[2]!;

  return (
    <div className="cfo-filters flex flex-wrap items-center gap-2" data-cfo-print="hide">
      <label className="sr-only" htmlFor="cfo-period-season">Reporting period</label>
      <select
        id="cfo-period-season"
        value={season}
        onChange={(e) => update('season', e.target.value)}
        className="h-9 rounded-lg border border-cfo-line bg-white px-2.5 text-[12px] font-semibold text-cfo-ink"
        title={activeSeason.hint}
      >
        {SEASONS.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label} — {s.hint}
          </option>
        ))}
      </select>

      <label className="sr-only" htmlFor="cfo-period-year">Reporting year</label>
      <select
        id="cfo-period-year"
        value={String(year)}
        onChange={(e) => update('year', e.target.value)}
        className="h-9 rounded-lg border border-cfo-line bg-white px-2.5 text-[12px] font-semibold text-cfo-ink tabular"
      >
        {years.map((y) => (
          <option key={y} value={String(y)}>
            {y}
          </option>
        ))}
      </select>

      {pending && (
        <span
          role="status"
          aria-live="polite"
          className="inline-flex items-center gap-1.5 rounded-lg bg-cfo-blue-soft px-2.5 py-1.5 text-[11px] font-semibold text-cfo-blue"
        >
          <BsArrowRepeat size={11} className="animate-spin" aria-hidden />
          Updating period…
        </span>
      )}

      <button
        type="button"
        onClick={() => window.print()}
        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-cfo-navy px-3 text-[12px] font-semibold text-white hover:bg-cfo-navy-2"
        title="Print or save this report as A4 PDF"
      >
        <BsPrinter size={13} aria-hidden />
        Print Report
      </button>
    </div>
  );
}
```

## `src/components/cfo/ControlStatusRibbon.tsx`

```tsx
import Link from 'next/link';
import {
  BsCalendar3,
  BsCheckCircle,
  BsCurrencyExchange,
  BsExclamationTriangle,
  BsLink45Deg,
} from 'react-icons/bs';

export interface ControlStatusRibbonProps {
  periodLabel: string;
  windowLabel: string;
  closingFxLabel: string;
  closingFxDate: string;
  bridgeNumber: string;
  bridgeTies: boolean;
  bridgeResidual: string;
  openPoPipelineCount: number;
}

/**
 * Four-card control status bar across the top of the Control Center:
 *
 *   1. Accounting Period      — the exact date window being reported
 *   2. Closing FX Rate        — from `fx_rates` (never a fallback rate)
 *   3. Asset-Backed Bridge    — `Balanced` vs `Variance Detected`, computed
 *                               dynamically from the valuation residual
 *   4. Open PO Pipeline       — PENDING purchase orders (NOT automatic A/R)
 */
export default function ControlStatusRibbon({
  periodLabel,
  windowLabel,
  closingFxLabel,
  closingFxDate,
  bridgeNumber,
  bridgeTies,
  bridgeResidual,
  openPoPipelineCount,
}: ControlStatusRibbonProps) {
  return (
    <section
      aria-label="Control status"
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 print:grid-cols-4 print:gap-2"
    >
      {/* 1 — Accounting period */}
      <article className="cfo-card cfo-card-pad print-avoid-break">
        <div className="flex items-start justify-between gap-3">
          <p className="cfo-kpi-label">Accounting Period</p>
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-blue-soft text-cfo-blue">
            <BsCalendar3 size={13} aria-hidden />
          </span>
        </div>
        <p className="mt-2 text-[15px] font-bold tracking-tight text-cfo-ink">{periodLabel}</p>
        <p className="mt-1 text-[11.5px] tabular text-cfo-muted">{windowLabel}</p>
      </article>

      {/* 2 — Closing FX */}
      <article className="cfo-card cfo-card-pad print-avoid-break">
        <div className="flex items-start justify-between gap-3">
          <p className="cfo-kpi-label">Closing FX Rate</p>
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-green-soft text-cfo-green">
            <BsCurrencyExchange size={13} aria-hidden />
          </span>
        </div>
        <p className="mt-2 text-[15px] font-bold tabular tracking-tight text-cfo-ink">{closingFxLabel}</p>
        <p className="mt-1 text-[11.5px] text-cfo-muted">
          fx_rates effective {closingFxDate}
        </p>
      </article>

      {/* 3 — Asset-backed bridge control (dynamic) */}
      <article
        className={`cfo-card cfo-card-pad print-avoid-break ${
          bridgeTies ? 'border-cfo-green/40' : 'border-cfo-red/40 bg-cfo-red-soft'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="cfo-kpi-label">Asset-Backed Bridge Control</p>
          <span
            className={`grid h-7 w-7 place-items-center rounded-lg ${
              bridgeTies ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red text-white'
            }`}
          >
            {bridgeTies ? <BsCheckCircle size={13} aria-hidden /> : <BsExclamationTriangle size={13} aria-hidden />}
          </span>
        </div>
        <p
          className={`mt-2 text-[15px] font-bold tracking-tight ${
            bridgeTies ? 'text-cfo-green' : 'text-cfo-red'
          }`}
        >
          {bridgeTies ? 'Balanced' : 'Variance Detected'}
        </p>
        <p className="mt-1 text-[11.5px] tabular text-cfo-muted">
          Residual {bridgeResidual} NGN · EV {bridgeNumber}
        </p>
      </article>

      {/* 4 — Open PO pipeline */}
      <article className="cfo-card cfo-card-pad print-avoid-break">
        <div className="flex items-start justify-between gap-3">
          <p className="cfo-kpi-label">Open PO Pipeline</p>
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-orange-soft text-cfo-orange">
            <BsLink45Deg size={14} aria-hidden />
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <p className="text-[15px] font-bold tabular tracking-tight text-cfo-ink">{openPoPipelineCount}</p>
          <span className="text-[11px] font-semibold uppercase tracking-wide text-cfo-muted">
            pending PO{openPoPipelineCount === 1 ? '' : 's'}
          </span>
        </div>
        <Link
          href="/sales/purchase-orders"
          className="mt-1 inline-block text-[11.5px] font-semibold text-cfo-blue hover:underline"
        >
          Not automatic A/R — view pipeline →
        </Link>
      </article>
    </section>
  );
}
```

## `src/components/cfo/PhysicalMovementChain.tsx`

```tsx
import { BsArrowRight, BsExclamationTriangle } from 'react-icons/bs';

export interface PhysicalMovementChainProps {
  rawPurchasedKg: string;
  rawProcessedKg: string;
  cleanGeneratedKg: string;
  wasteGeneratedKg: string;
  cleanDispatchedKg: string;
  wasteSoldKg: string;
  unaccountedKg: string;
  cleanPlusWasteExceedsRaw: boolean;
  yieldPct: string;
  wastePct: string;
  unaccountedPct: string;
}

/** Format an exact KG decimal string for display (no float math on weights). */
function kgGrouped(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '000'] = unsigned.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}.${frac.slice(0, 3).padEnd(3, '0')}`;
}

function Node({
  step,
  title,
  value,
  caption,
  tone = 'default',
}: {
  step: string;
  title: string;
  value: string;
  caption: string;
  tone?: 'default' | 'green' | 'orange' | 'red';
}) {
  const ring = {
    default: 'border-cfo-line bg-cfo-surface-2',
    green: 'border-cfo-green/35 bg-cfo-green-soft',
    orange: 'border-cfo-orange/35 bg-cfo-orange-soft',
    red: 'border-cfo-red/40 bg-cfo-red-soft',
  }[tone];
  const titleTone = {
    default: 'text-cfo-muted',
    green: 'text-cfo-green',
    orange: 'text-cfo-orange',
    red: 'text-cfo-red',
  }[tone];

  return (
    <div className={`flex-1 rounded-xl border ${ring} px-3 py-2.5 print:px-2 print:py-1.5`}>
      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">{step}</p>
      <p className={`text-[11.5px] font-bold ${titleTone}`}>{title}</p>
      <p className="mt-1 text-[15px] font-bold tabular tracking-tight text-cfo-ink print:text-[12px]">
        {value}
        <span className="ml-1 text-[10px] font-semibold text-cfo-muted">KG</span>
      </p>
      <p className="mt-0.5 text-[10.5px] leading-snug text-cfo-muted">{caption}</p>
    </div>
  );
}

function Connector({ label }: { label?: string }) {
  return (
    <div className="flex shrink-0 flex-col items-center justify-center px-1 print:px-0.5" aria-hidden>
      <BsArrowRight size={16} className="text-cfo-muted/60" />
      {label && <span className="mt-0.5 text-[9.5px] font-bold tabular text-cfo-muted">{label}</span>}
    </div>
  );
}

/**
 * Compact horizontal mass-balance flow for the reporting period:
 *
 *  1. Raw Purchases ─▶ 2. Raw Processed ─┬▶ 3A. Clean Generated ─▶ 4A. Clean Dispatched
 *                                        └▶ 3B. Waste Generated ─▶ 4B. Waste Sold
 *  + Unaccounted / Unseen loss badge (highlighted red when Clean + Waste > Raw).
 */
export default function PhysicalMovementChain(props: PhysicalMovementChainProps) {
  const {
    rawPurchasedKg, rawProcessedKg, cleanGeneratedKg, wasteGeneratedKg,
    cleanDispatchedKg, wasteSoldKg, unaccountedKg,
    cleanPlusWasteExceedsRaw, yieldPct, wastePct, unaccountedPct,
  } = props;

  return (
    <section className="cfo-card cfo-card-pad print-avoid-break">
      <header className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Physical Movement Chain</h3>
          <p className="mt-0.5 text-[11.5px] text-cfo-muted">
            Total period mass balance across all products · canonical unit KG · stock_purchases → daily_cleaning_logs → dispatches / waste_sales
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="cfo-pill cfo-pill-green">Yield {yieldPct}</span>
          <span className="cfo-pill cfo-pill-orange">Waste {wastePct}</span>
          <span
            className={`cfo-pill inline-flex items-center gap-1 ${
              cleanPlusWasteExceedsRaw ? 'cfo-pill-red' : 'cfo-pill-slate'
            }`}
            title="Unaccounted / unseen loss = raw processed − clean generated − waste generated"
          >
            {cleanPlusWasteExceedsRaw && <BsExclamationTriangle size={10} aria-hidden />}
            Unaccounted {unaccountedPct}
          </span>
        </div>
      </header>

      {/* Row 1: purchases → processed → clean chain */}
      <div className="flex flex-col gap-2 lg:flex-row lg:items-stretch">
        <Node
          step="1 · Raw Purchases"
          title="stock_purchases"
          value={kgGrouped(rawPurchasedKg)}
          caption="Approved raw intake in the period"
        />
        <Connector />
        <Node
          step="2 · Raw Processed"
          title="daily_cleaning_logs"
          value={kgGrouped(rawProcessedKg)}
          caption="Raw consumed by approved cleaning runs"
        />
        <Connector label={yieldPct} />
        <Node
          step="3A · Clean Generated"
          title="CLEAN output"
          value={kgGrouped(cleanGeneratedKg)}
          caption="Saleable finished grades (GR-I · GR-II · GR-II Special · PP)"
          tone="green"
        />
        <Connector />
        <Node
          step="4A · Clean Dispatched"
          title="dispatches"
          value={kgGrouped(cleanDispatchedKg)}
          caption="Physical movement to port / customer"
        />
      </div>

      {/* Row 2: waste chain + unaccounted badge */}
      <div className="mt-2 flex flex-col gap-2 lg:flex-row lg:items-stretch">
        <div className="hidden flex-1 lg:block" aria-hidden />
        <div className="hidden w-[32px] shrink-0 lg:block" aria-hidden />
        <Node
          step="3B · Waste Generated"
          title="8 by-product grades"
          value={kgGrouped(wasteGeneratedKg)}
          caption="Red Gum · Danger · Stone Gum · Tsaki · Dust · Grade 3 · Powder · Grade 2 Special"
          tone="orange"
        />
        <Connector />
        <Node
          step="4B · Waste Sold"
          title="waste_sales"
          value={kgGrouped(wasteSoldKg)}
          caption="Monetised by-product outflows"
        />
        <Connector />
        <Node
          step="Control"
          title="Unaccounted / Unseen Loss"
          value={kgGrouped(unaccountedKg)}
          caption={
            cleanPlusWasteExceedsRaw
              ? 'Clean + waste generated exceeds raw processed — investigate source weights'
              : 'Raw processed minus clean and waste generated (moisture, dust, handling loss)'
          }
          tone={cleanPlusWasteExceedsRaw ? 'red' : 'default'}
        />
      </div>
    </section>
  );
}
```

## `src/components/cfo/ValuationBridgeCard.tsx`

```tsx
export interface ValuationBridgeStepDto {
  label: string;
  source: string;
  kind: 'ADD' | 'SUBTRACT';
  amountNgn: string;
  runningNgn: string;
}

export interface ValuationBridgeCardProps {
  enterpriseValueNgn: string;
  enterpriseValueDisplay: string;
  asOfLabel: string;
  totalAssetsDisplay: string;
  totalLiabilitiesDisplay: string;
  residualDisplay: string;
  ties: boolean;
  steps: ValuationBridgeStepDto[];
}

/** `14523000.50` → `₦14,523,000.50` (no float arithmetic). */
function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}₦${grouped}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

/**
 * 100% Asset-Backed Enterprise Valuation card.
 *
 *   Left  — dark navy hero: the intrinsic EV, the as-of date, and the exact
 *           formula string (assets added, liabilities deducted).
 *   Right — line-by-line bridge with each line's database source label,
 *           running cumulative total and the dynamic tie-out residual.
 *
 * No EBITDA, no multiples, no sensitivity tables — the valuation is the
 * accounting identity, not an opinion.
 */
export default function ValuationBridgeCard({
  enterpriseValueNgn,
  enterpriseValueDisplay,
  asOfLabel,
  totalAssetsDisplay,
  totalLiabilitiesDisplay,
  residualDisplay,
  ties,
  steps,
}: ValuationBridgeCardProps) {
  return (
    <section className="grid grid-cols-1 gap-5 xl:grid-cols-3 print:grid-cols-3 print:gap-2">
      {/* ---------------- Hero ---------------- */}
      <article
        className="flex flex-col justify-between rounded-[18px] p-6 text-white shadow-cfo-card print:rounded-none print:border print:border-gray-900 print:p-3 print:shadow-none"
        style={{ background: 'linear-gradient(135deg, #0b1220, #152238)' }}
      >
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400">
            Asset-Backed Enterprise Value
          </p>
          <p className="mt-3 text-[13px] font-semibold text-slate-300">Net Enterprise Value (NGN)</p>
          <p className="mt-1 text-[20px] font-bold tabular leading-tight tracking-tight print:text-[16px]">
            {ngn(enterpriseValueNgn)}
          </p>
          <p className="mt-1 text-[11.5px] text-slate-400">{enterpriseValueDisplay}</p>
          <p className="mt-2 text-[11px] text-slate-400">As of {asOfLabel}</p>
        </div>

        <div className="mt-6 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 print:border-gray-600 print:bg-transparent">
          <p className="text-[9.5px] font-bold uppercase tracking-[0.14em] text-slate-400">Formula</p>
          <p className="mt-1 text-[10.5px] leading-relaxed text-slate-300">
            EV = Fixed Assets + Total Inventories + Supplier Credit (Advances) + Bank Balances +
            Receivables (Unpaid Approved Sales POs) + Investments − Total Payables
            (Corporate Payables + Trade Creditors)
          </p>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-3 text-[11.5px]">
          <div>
            <dt className="text-slate-400">Total assets</dt>
            <dd className="font-bold tabular text-white">{totalAssetsDisplay}</dd>
          </div>
          <div>
            <dt className="text-slate-400">Total payables</dt>
            <dd className="font-bold tabular text-white">{totalLiabilitiesDisplay}</dd>
          </div>
        </dl>
      </article>

      {/* ---------------- Bridge ---------------- */}
      <article className="cfo-card cfo-card-pad xl:col-span-2 print:col-span-2 print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Asset-Backed EV Bridge</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Each line shows the ledger it is computed from; the running total lands on Enterprise Value.
            </p>
          </div>
          <span
            className={`cfo-pill ${
              ties ? 'cfo-pill-green' : 'cfo-pill-red'
            }`}
            title="Dynamic check: total assets − total payables − EV must equal zero"
          >
            {ties ? 'Bridge balanced · residual ₦0.00' : `Variance detected · residual ${ngn(residualDisplay)}`}
          </span>
        </header>

        <ol className="space-y-1.5">
          {steps.map((s) => (
            <li
              key={s.label}
              className="flex items-center justify-between gap-3 border-b border-cfo-line pb-1.5 text-[12px] last:border-0 print:pb-0.5 print:text-[10px]"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className={`grid h-5 w-5 shrink-0 place-items-center rounded text-[10px] font-black ${
                    s.kind === 'ADD' ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red-soft text-cfo-red'
                  }`}
                  aria-hidden
                >
                  {s.kind === 'ADD' ? '+' : '−'}
                </span>
                <span className="min-w-0">
                  <span className="block font-semibold text-cfo-ink">{s.label}</span>
                  <span className="mt-0.5 block truncate font-mono text-[9.5px] text-cfo-muted" title={s.source}>
                    {s.source}
                  </span>
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-4 tabular">
                <span className="font-semibold text-cfo-ink">{ngn(s.amountNgn)}</span>
                <span className="w-[122px] text-right font-bold text-cfo-muted print:w-[90px]">
                  {ngn(s.runningNgn)}
                </span>
              </span>
            </li>
          ))}
          <li className="mt-1 flex items-center justify-between gap-3 rounded-lg bg-cfo-navy px-3 py-2 text-[12.5px] font-bold text-white print:rounded-none print:bg-transparent print:text-black">
            <span>Net Enterprise Value (Assets − Payables)</span>
            <span className="tabular">{ngn(enterpriseValueNgn)}</span>
          </li>
        </ol>
      </article>
    </section>
  );
}
```

## `src/components/cfo/ExpandableInventoryLedger.tsx`

```tsx
'use client';

import { useCallback, useState, useTransition } from 'react';
import { BsArrowRepeat, BsChevronDown, BsChevronRight, BsExclamationTriangle } from 'react-icons/bs';

import { getProductAuditTrailAction } from '@/actions/inventory-audit-actions';
import type { AuditDrawerPayload, InventoryLedgerProduct, InventoryLedgerStageRow } from '@/lib/serializers';

export interface ExpandableInventoryLedgerProps {
  products: InventoryLedgerProduct[];
  season: string;
  year: number;
}

const TONE_PILL: Record<InventoryLedgerStageRow['controlTone'], string> = {
  ok: 'cfo-pill-green',
  warn: 'cfo-pill-orange',
  danger: 'cfo-pill-red',
};

function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}₦${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

function kg(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '000'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 3).padEnd(3, '000')}`;
}

const STAGE_STYLE: Record<InventoryLedgerStageRow['stage'], string> = {
  RAW: 'cfo-pill-blue',
  CLEAN: 'cfo-pill-green',
  WASTE: 'cfo-pill-slate',
};

/**
 * Product × stage physical inventory ledger.
 *
 * Columns: Product (yield % & waste %) | Stage | Opening | Inflow | Outflow |
 *          Closing | Unit Cost (₦/KG) | Carrying Value (₦) | Control Status.
 *
 * Clicking a product row expands an inline audit drawer that lazy-loads the
 * five source-transaction tabs through `getProductAuditTrailAction` — one
 * grouped query per tab on the server, cached per product for the session.
 */
export default function ExpandableInventoryLedger({ products, season, year }: ExpandableInventoryLedgerProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [trail, setTrail] = useState<Record<string, AuditDrawerPayload>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const loadTrail = useCallback(
    (productId: string) => {
      if (trail[productId] || loadingId === productId) return;
      setLoadingId(productId);
      startTransition(async () => {
        const res = await getProductAuditTrailAction({ productId, season, year: String(year) });
        startTransition(() => {
          setLoadingId(null);
          if (res.ok && res.payload) {
            setTrail((prev) => ({ ...prev, [productId]: res.payload as AuditDrawerPayload }));
          } else {
            setErrors((prev) => ({ ...prev, [productId]: res.error ?? 'Audit trail unavailable.' }));
          }
        });
      });
    },
    [loadingId, season, trail, year],
  );

  const toggle = (productId: string) => {
    const next = !expanded[productId];
    setExpanded((prev) => ({ ...prev, [productId]: next }));
    if (next) loadTrail(productId);
  };

  return (
    <section className="cfo-card overflow-hidden print:rounded-none print:border print:border-gray-900 print:shadow-none">
      <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
        <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
          Physical Inventory Ledger — Product × Stage (IAS 2)
        </h3>
        <p className="mt-0.5 max-w-3xl text-[11.5px] leading-relaxed text-cfo-muted">
          Opening + Inflow − Outflow = Closing for every product across RAW, CLEAN and WASTE. Click any product to
          open its inline audit drawer of source transactions.
        </p>
      </header>

      <div className="overflow-x-auto">
        <table className="cfo-table">
          <thead>
            <tr>
              <th className="text-left">Product (Yield % · Waste %)</th>
              <th className="text-left">Stage</th>
              <th className="text-right">Opening Qty (KG)</th>
              <th className="text-right">Inflow</th>
              <th className="text-right">Outflow</th>
              <th className="text-right">Closing Qty (KG)</th>
              <th className="text-right">Unit Cost (₦/KG)</th>
              <th className="text-right">Carrying Value (₦)</th>
              <th className="text-left">Control Status</th>
            </tr>
          </thead>
          <tbody>
            {products.length === 0 && (
              <tr>
                <td colSpan={9} className="py-8 text-center text-[12px] text-cfo-muted">
                  No products on the master register.
                </td>
              </tr>
            )}

            {products.flatMap((product) => {
              const isOpen = expanded[product.productId] === true;
              const rows: React.ReactNode[] = [];

              rows.push(
                <tr
                  key={`${product.productId}-head`}
                  className="cursor-pointer bg-cfo-surface-2/60 hover:bg-cfo-blue-soft/40"
                  onClick={() => toggle(product.productId)}
                  aria-expanded={isOpen}
                >
                  <td className="font-semibold text-cfo-ink">
                    <span className="inline-flex items-center gap-1.5">
                      {isOpen ? <BsChevronDown size={12} aria-hidden /> : <BsChevronRight size={12} aria-hidden />}
                      <span>{product.legacyCode}</span>
                      <span className="font-normal text-cfo-muted">· {product.productName}</span>
                      {product.hasException && (
                        <BsExclamationTriangle size={12} className="text-cfo-red" aria-label="Control exception" />
                      )}
                    </span>
                    <span className="mt-0.5 block pl-5 text-[10.5px] text-cfo-muted">
                      Yield {product.yieldPct} · Waste {product.wastePct} · Unaccounted {product.unaccountedPct}
                    </span>
                  </td>
                  <td colSpan={8} className="text-[11px] text-cfo-muted">
                    {isOpen ? 'Hide source transactions' : 'Click to expand source transactions'}
                  </td>
                </tr>,
              );

              for (const stage of product.stages) {
                rows.push(
                  <tr key={stage.key} className={isOpen ? 'bg-white' : 'bg-white'}>
                    <td className="pl-6 text-[11.5px] text-cfo-muted">
                      {stage.stage === 'WASTE' ? 'By-products (8 grades)' : stage.stage === 'CLEAN' ? 'Finished grades' : 'Unprocessed raw'}
                    </td>
                    <td>
                      <span className={`cfo-pill ${STAGE_STYLE[stage.stage]}`}>{stage.stage}</span>
                    </td>
                    <td className="cfo-num">{kg(stage.openingKg)}</td>
                    <td className="cfo-num">
                      <span className="font-semibold">+{kg(stage.inflowKg)}</span>
                      <span className="mt-0.5 block text-[10px] font-normal text-cfo-muted">{stage.inflowCaption}</span>
                    </td>
                    <td className="cfo-num">
                      <span className="font-semibold">−{kg(stage.outflowKg)}</span>
                      <span className="mt-0.5 block text-[10px] font-normal text-cfo-muted">{stage.outflowCaption}</span>
                    </td>
                    <td className={`cfo-num font-bold ${stage.closingKg.startsWith('-') ? 'text-cfo-red' : 'text-cfo-ink'}`}>
                      {kg(stage.closingKg)}
                    </td>
                    <td className="cfo-num">{ngn(stage.unitCostNgnPerKg).replace('₦', '')}</td>
                    <td className="cfo-num font-semibold">{ngn(stage.carryingValueNgn)}</td>
                    <td>
                      <span className={`cfo-pill ${TONE_PILL[stage.controlTone]}`}>{stage.controlStatus}</span>
                    </td>
                  </tr>,
                );
              }

              if (isOpen) {
                rows.push(
                  <tr key={`${product.productId}-drawer`} className="bg-cfo-surface-2/40">
                    <td colSpan={9} className="p-0">
                      <AuditDrawer
                        productId={product.productId}
                        loading={loadingId === product.productId && !trail[product.productId]}
                        payload={trail[product.productId]}
                        error={errors[product.productId]}
                        onRetry={() => {
                          setTrail((prev) => {
                            const next = { ...prev };
                            delete next[product.productId];
                            return next;
                          });
                          setErrors((prev) => {
                            const next = { ...prev };
                            delete next[product.productId];
                            return next;
                          });
                          setLoadingId(null);
                          loadTrail(product.productId);
                        }}
                      />
                    </td>
                  </tr>,
                );
              }

              return rows;
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
//  Audit drawer — 5 tabs
// ---------------------------------------------------------------------------

function AuditDrawer({
  productId,
  loading,
  payload,
  error,
  onRetry,
}: {
  productId: string;
  loading: boolean;
  payload?: AuditDrawerPayload;
  error?: string;
  onRetry: () => void;
}) {
  const [tabId, setTabId] = useState<AuditDrawerPayload['tabs'][number]['id']>('purchases');

  if (loading) {
    return (
      <div className="flex items-center gap-2 px-5 py-5 text-[12px] text-cfo-muted" role="status">
        <BsArrowRepeat size={13} className="animate-spin" aria-hidden />
        Loading source transactions for product {productId.slice(0, 8)}…
      </div>
    );
  }

  if (error || !payload) {
    return (
      <div className="flex items-center justify-between gap-3 px-5 py-4">
        <p className="flex items-center gap-2 text-[12px] font-semibold text-cfo-red">
          <BsExclamationTriangle size={13} aria-hidden />
          DATA UNAVAILABLE — {error ?? 'Audit trail could not be loaded.'}
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11px] font-semibold text-cfo-ink hover:bg-cfo-surface-2"
        >
          Retry
        </button>
      </div>
    );
  }

  const activeTab = payload.tabs.find((t) => t.id === tabId) ?? payload.tabs[0];

  return (
    <div className="border-l-4 border-cfo-blue/40 bg-white px-4 py-3 print:hidden">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] font-bold uppercase tracking-[0.12em] text-cfo-muted">
          Audit Drawer · {payload.productName}
        </p>
        <span className="text-[10.5px] text-cfo-muted">Lazy-loaded source transactions</span>
      </div>

      <div role="tablist" aria-label="Source transaction tabs" className="mb-2 flex flex-wrap gap-1.5">
        {payload.tabs.map((tab) => {
          const active = tab.id === activeTab?.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTabId(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                active
                  ? 'bg-cfo-navy text-white'
                  : 'border border-cfo-line bg-white text-cfo-muted hover:bg-cfo-surface-2 hover:text-cfo-ink'
              }`}
            >
              {tab.label}
              <span
                className={`rounded px-1 text-[10px] tabular ${
                  active ? 'bg-white/15 text-white' : 'bg-cfo-surface-2 text-cfo-muted'
                }`}
              >
                {tab.rows.length}
              </span>
            </button>
          );
        })}
      </div>

      {!activeTab || activeTab.rows.length === 0 ? (
        <p className="rounded-lg bg-cfo-surface-2 px-3 py-2.5 text-[11.5px] text-cfo-muted">
          {activeTab?.emptyMessage ?? 'No records.'}
        </p>
      ) : (
        <div className="max-h-[320px] overflow-auto rounded-lg border border-cfo-line">
          <table className="cfo-table">
            <thead>
              <tr>
                {activeTab.columns.map((c, i) => (
                  <th key={c} className={i === 0 ? 'text-left' : i < 2 ? 'text-left' : 'text-right'}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {activeTab.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.cells.map((cell, ci) => (
                    <td
                      key={ci}
                      className={
                        ci >= 2 && /^[-₦0-9.,]+$/.test(cell.replaceAll(' ', '')) ? 'cfo-num' : ci === 1 ? 'font-mono text-[10.5px]' : ''
                      }
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
```

## `src/components/cfo/FinancialCharts.tsx`

```tsx
'use client';

import {
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import type { DonutSlice, ProfitTrendPoint } from '@/lib/serializers';

// ---------------------------------------------------------------------------
//  Shared formatters — compact NGN ticks (₦10.5M, ₦1.2B) without float drift
// ---------------------------------------------------------------------------

const TICK_UNITS: Array<{ threshold: number; suffix: string; divisor: number }> = [
  { threshold: 1_000_000_000, suffix: 'B', divisor: 1_000_000_000 },
  { threshold: 1_000_000, suffix: 'M', divisor: 1_000_000 },
  { threshold: 1_000, suffix: 'K', divisor: 1_000 },
];

/**
 * Format an axis tick (the only place a JS number is used is the chart
 * coordinate itself; the label is produced by string scaling, not financial
 * arithmetic — every authoritative figure is sent as an exact decimal string).
 */
export function compactNgnTick(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  for (const u of TICK_UNITS) {
    if (abs >= u.threshold) {
      return `${sign}₦${(abs / u.divisor).toFixed(1)}${u.suffix}`;
    }
  }
  return `${sign}₦${abs.toFixed(0)}`;
}

export function fullNgnLabel(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  const [intPart = '0', frac = '00'] = abs.toFixed(2).split('.');
  return `${sign}₦${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`;
}

// ---------------------------------------------------------------------------
//  ProfitTrendChart — monthly Net Export Revenue / COGS / Gross Profit
// ---------------------------------------------------------------------------

export interface ProfitTrendChartProps {
  data: ProfitTrendPoint[];
  height?: number;
}

export function ProfitTrendChart({ data, height = 280 }: ProfitTrendChartProps) {
  if (data.length === 0) {
    return (
      <div className="grid h-full place-items-center rounded-xl bg-cfo-surface-2 text-[12px] text-cfo-muted">
        No monthly activity in the selected period.
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
          <XAxis
            dataKey="month"
            tick={{ fontSize: 11, fill: '#64748b' }}
            axisLine={false}
            tickLine={false}
            minTickGap={12}
          />
          <YAxis
            tickFormatter={(v: number) => compactNgnTick(v)}
            tick={{ fontSize: 11, fill: '#64748b' }}
            axisLine={false}
            tickLine={false}
            width={64}
          />
          <Tooltip
            formatter={(value, name) => [fullNgnLabel(Number(value ?? 0)), String(name)]}
            contentStyle={{ borderRadius: 10, border: '1px solid #e5e7eb', fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Line
            type="monotone"
            dataKey="revenue"
            name="Net Export Revenue"
            stroke="#2563eb"
            strokeWidth={2.5}
            dot={{ r: 2.5 }}
            activeDot={{ r: 4 }}
          />
          <Line
            type="monotone"
            dataKey="cogs"
            name="COGS"
            stroke="#94a3b8"
            strokeWidth={2}
            strokeDasharray="4 3"
            dot={false}
          />
          <Line
            type="monotone"
            dataKey="grossProfit"
            name="Gross Profit"
            stroke="#059669"
            strokeWidth={2.5}
            dot={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

// ---------------------------------------------------------------------------
//  InventoryCompositionChart — doughnut by product category / stage
// ---------------------------------------------------------------------------

const DONUT_COLORS = ['#0b1220', '#2563eb', '#059669', '#d97706', '#7c3aed', '#dc2626', '#0891b2', '#64748b'];

export interface InventoryCompositionChartProps {
  data: DonutSlice[];
  height?: number;
  centerLabel?: string;
  centerValue?: string;
}

export function InventoryCompositionChart({
  data,
  height = 280,
  centerLabel,
  centerValue,
}: InventoryCompositionChartProps) {
  if (data.length === 0) {
    return (
      <div className="grid h-full place-items-center rounded-xl bg-cfo-surface-2 text-[12px] text-cfo-muted">
        No inventory carrying value to display.
      </div>
    );
  }

  return (
    <div className="relative" style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie
            data={data}
            dataKey="value"
            nameKey="name"
            innerRadius="58%"
            outerRadius="84%"
            paddingAngle={2}
            stroke="#fff"
            strokeWidth={2}
          >
            {data.map((_, i) => (
              <Cell key={i} fill={DONUT_COLORS[i % DONUT_COLORS.length]} />
            ))}
          </Pie>
          <Tooltip
            formatter={(value, name) => [fullNgnLabel(Number(value ?? 0)), String(name)]}
            contentStyle={{ borderRadius: 10, border: '1px solid #e5e7eb', fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
        </PieChart>
      </ResponsiveContainer>
      {centerValue && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-8">
          <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">{centerLabel}</span>
          <span className="mt-0.5 text-[15px] font-bold tabular text-cfo-ink">{centerValue}</span>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Factories for server components (keeps chart internals client-only)
// ---------------------------------------------------------------------------

export default function FinancialCharts() {
  return null;
}
```

## `src/components/cfo/MillingEfficiencyChart.tsx`

```tsx
'use client';

import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

export interface MillingPoint {
  product: string;
  cleanYieldPct: number;
  recoverableWastePct: number;
  unseenLossPct: number;
  cleanYieldLabel: string;
  wasteLabel: string;
  unseenLabel: string;
}

/**
 * Stacked bar comparing Clean Yield %, Recoverable Waste % and Unseen /
 * Moisture Loss % per product category. The three series should sum to 100%
 * for a mass-balanced period — the stacked bar makes any gap visible.
 */
export default function MillingEfficiencyChart({ data }: { data: MillingPoint[] }) {
  if (data.length === 0) {
    return (
      <div className="grid h-full place-items-center rounded-xl bg-cfo-surface-2 text-[12px] text-cfo-muted">
        No approved cleaning runs in the selected period.
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height: '100%' }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 4 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" vertical={false} />
          <XAxis dataKey="product" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
          <YAxis
            domain={[0, 100]}
            tickFormatter={(v: number) => `${v}%`}
            tick={{ fontSize: 11, fill: '#64748b' }}
            axisLine={false}
            tickLine={false}
            width={42}
          />
          <Tooltip
            formatter={(value, name) => [`${Number(value ?? 0).toFixed(2)}%`, String(name)]}
            contentStyle={{ borderRadius: 10, border: '1px solid #e5e7eb', fontSize: 12 }}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <Bar dataKey="cleanYieldPct" name="Clean Yield %" stackId="a" fill="#059669" radius={[0, 0, 0, 0]} maxBarSize={54} />
          <Bar dataKey="recoverableWastePct" name="Recoverable Waste %" stackId="a" fill="#d97706" maxBarSize={54} />
          <Bar dataKey="unseenLossPct" name="Unseen / Moisture Loss %" stackId="a" fill="#dc2626" radius={[4, 4, 0, 0]} maxBarSize={54} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
```

## `src/components/cfo/AccountingExceptionsGrid.tsx`

```tsx
import Link from 'next/link';
import { BsArrowRight, BsExclamationOctagon, BsExclamationTriangle, BsInfoCircle } from 'react-icons/bs';

import type { ControlCenterException } from '@/lib/queries/control-center';

const SEVERITY_STYLE: Record<
  ControlCenterException['severity'],
  { card: string; badge: string; icon: typeof BsExclamationTriangle; label: string }
> = {
  DANGER: {
    card: 'border-cfo-red/35 bg-cfo-red-soft',
    badge: 'bg-cfo-red text-white',
    icon: BsExclamationOctagon,
    label: 'Danger',
  },
  WARNING: {
    card: 'border-cfo-orange/40 bg-cfo-orange-soft',
    badge: 'bg-cfo-orange text-white',
    icon: BsExclamationTriangle,
    label: 'Warning',
  },
  INFO: {
    card: 'border-cfo-blue/30 bg-cfo-blue-soft',
    badge: 'bg-cfo-blue text-white',
    icon: BsInfoCircle,
    label: 'Info',
  },
};

/**
 * Grid of every active `AccountingException` emitted by the Phase 2 engines:
 * negative physical stock, impossible production yields, dispatch-vs-PO
 * mismatches, over-payments, overdue corporate payables, negative working
 * capital and any valuation-bridge variance.
 *
 * Each card drills straight through to the module that owns the control.
 */
export default function AccountingExceptionsGrid({
  exceptions,
  dense = false,
}: {
  exceptions: ControlCenterException[];
  dense?: boolean;
}) {
  return (
    <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
        <div className="flex items-center gap-2">
          <BsExclamationTriangle size={13} className="text-cfo-orange" aria-hidden />
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Accounting Exceptions &amp; Control Alerts</h3>
          <span className="rounded bg-cfo-surface-2 px-1.5 py-0.5 text-[10.5px] font-bold tabular text-cfo-muted">
            {exceptions.length}
          </span>
        </div>
        <p className="text-[11px] text-cfo-muted">Emitted by the inventory, costing, receivables, payables and valuation engines.</p>
      </header>

      <div className="p-4 print:p-2">
        {exceptions.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-cfo-green/30 bg-cfo-green-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-green">
            <BsInfoCircle size={13} aria-hidden />
            No physical deficits, impossible yields, dispatch mismatches or bridge variances in this period.
          </div>
        ) : (
          <ul className={`grid grid-cols-1 gap-2 ${dense ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3'}`}>
            {exceptions.map((ex, i) => {
              const style = SEVERITY_STYLE[ex.severity];
              const Icon = style.icon;
              return (
                <li
                  key={`${ex.code}-${i}`}
                  className={`flex flex-col justify-between rounded-xl border px-3 py-2.5 print:rounded-none print:border-gray-900 ${style.card}`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10.5px] font-bold tracking-wide text-cfo-ink">{ex.code}</span>
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide ${style.badge}`}
                      >
                        <Icon size={9} aria-hidden />
                        {style.label}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11.5px] leading-relaxed text-cfo-ink">{ex.message}</p>
                  </div>
                  <Link
                    href={ex.href}
                    className="mt-2.5 inline-flex items-center gap-1 text-[11px] font-semibold text-cfo-blue hover:underline"
                  >
                    Open module <BsArrowRight size={10} aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
```

## `src/components/cfo/FinancialFailSafe.tsx`

```tsx
import { BsExclamationOctagon } from 'react-icons/bs';

/**
 * Dedicated financial fail-safe boundary.
 *
 * A failed query never renders `₦0.00` or `0 kg` — displaying a zero
 * balance for a statement that could not be read would be actively
 * misleading to a board. The boundary names the failed source and offers a
 * retry trigger. (`error.tsx` covers thrown render errors; this component
 * covers `DataResult.ok === false` from `runQuery`.)
 */
export default function FinancialFailSafe({
  source,
  detail,
  onRetryHref,
}: {
  source: string;
  detail?: string;
  onRetryHref?: string;
}) {
  return (
    <div
      role="alert"
      className="cfo-card flex items-start gap-3 border-cfo-red/35 bg-cfo-red-soft px-4 py-3.5 print-avoid-break"
    >
      <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-cfo-red text-white">
        <BsExclamationOctagon size={15} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[12px] font-bold uppercase tracking-[0.12em] text-cfo-red">
          DATA UNAVAILABLE — SOURCE QUERY FAILED
        </p>
        <p className="mt-1 text-[12.5px] leading-relaxed text-cfo-ink">
          {source} could not be loaded from the ledger, so <b>no figures are shown</b> rather than displaying a
          misleading zero balance. The exception has been logged on the server.
        </p>
        {detail && (
          <p className="mt-1.5 break-all font-mono text-[10px] leading-relaxed text-cfo-muted">{detail}</p>
        )}
        {onRetryHref && (
          <a
            href={onRetryHref}
            className="mt-2.5 inline-flex h-8 items-center rounded-lg bg-cfo-red px-3 text-[11.5px] font-bold text-white"
          >
            Retry
          </a>
        )}
      </div>
    </div>
  );
}
```

## `src/app/(dashboard)/layout.tsx`

```tsx
import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import DashboardShell from '@/components/layout/DashboardShell';
import { requireUserOrRedirect } from '@/lib/session';
import { NAV_SECTIONS } from '@/lib/nav';
import { can, ROLE_LABEL } from '@/lib/rbac';

export const metadata: Metadata = {
  title: { default: 'Pluck Agro Allied Limited — Executive ERP', template: '%s · Pluck Agro ERP' },
  description: 'Audit-grade ERP for Pluck Agro Allied Limited — Gum Arabic processing, commodity export, treasury and IAS 2 costing.',
};

/**
 * (dashboard) layout guard — the rendered edge that backs up `src/proxy.ts`.
 *
 *   - no signed cookie, or the user row is inactive → /login
 *   - `must_change_password = true`                 → /profile?forcePasswordReset=1
 *   - otherwise the sidebar is filtered to the role's permitted routes.
 *
 * The database row is authoritative: a deactivated or re-roled account loses
 * access on the next render even while an old signed cookie is still valid.
 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await requireUserOrRedirect();
  const allowedHrefs = NAV_SECTIONS.flatMap((s) => s.items)
    .filter((i) => !i.permission || can(user.role, i.permission))
    .map((i) => i.href);

  return (
    <DashboardShell
      userName={user.fullName}
      userRole={ROLE_LABEL[user.role]}
      roleKey={user.role}
      allowedHrefs={allowedHrefs}
    >
      {children}
    </DashboardShell>
  );
}
```

## `src/app/(dashboard)/loading.tsx`

```tsx
/**
 * Route-level loading skeleton — mirrors the executive layout: header strip,
 * 4-card control ribbon, KPI grid, bridge card and ledger table. Shown while
 * a Server Component streams after a period change or navigation.
 */
export default function DashboardLoading() {
  return (
    <div className="animate-pulse space-y-5" role="status" aria-label="Loading financial data">
      {/* Header */}
      <div className="space-y-2">
        <div className="h-3 w-32 rounded bg-cfo-line" />
        <div className="h-7 w-80 rounded-lg bg-cfo-line" />
        <div className="h-3 w-full max-w-xl rounded bg-cfo-line/70" />
      </div>

      {/* Control status ribbon */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="cfo-card cfo-card-pad">
            <div className="h-2.5 w-24 rounded bg-cfo-line" />
            <div className="mt-3 h-5 w-36 rounded bg-cfo-line" />
            <div className="mt-2 h-2.5 w-28 rounded bg-cfo-line/70" />
          </div>
        ))}
      </div>

      {/* Movement chain */}
      <div className="cfo-card cfo-card-pad">
        <div className="h-3 w-48 rounded bg-cfo-line" />
        <div className="mt-3 flex gap-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-20 flex-1 rounded-xl bg-cfo-surface-2" />
          ))}
        </div>
      </div>

      {/* Balance sheet KPI grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="cfo-card cfo-card-pad">
            <div className="h-2.5 w-20 rounded bg-cfo-line" />
            <div className="mt-3 h-5 w-28 rounded bg-cfo-line" />
            <div className="mt-2 h-2.5 w-24 rounded bg-cfo-line/70" />
          </div>
        ))}
      </div>

      {/* P&L strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="cfo-card cfo-card-pad">
            <div className="h-2.5 w-24 rounded bg-cfo-line" />
            <div className="mt-3 h-5 w-32 rounded bg-cfo-line" />
          </div>
        ))}
      </div>

      {/* Valuation bridge + chart */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <div className="h-64 rounded-[18px] bg-cfo-navy/90" />
        <div className="cfo-card cfo-card-pad xl:col-span-2">
          <div className="h-3 w-40 rounded bg-cfo-line" />
          <div className="mt-3 space-y-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-4 rounded bg-cfo-surface-2" />
            ))}
          </div>
        </div>
      </div>

      {/* Ledger table */}
      <div className="cfo-card overflow-hidden">
        <div className="border-b border-cfo-line px-4 py-3">
          <div className="h-3 w-56 rounded bg-cfo-line" />
        </div>
        <div className="space-y-2 p-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-6 rounded bg-cfo-surface-2" />
          ))}
        </div>
      </div>
    </div>
  );
}
```

## `src/app/(dashboard)/error.tsx`

```tsx
'use client';

import { BsExclamationOctagon, BsArrowClockwise } from 'react-icons/bs';

/**
 * Financial fail-safe error boundary for the (dashboard) route group.
 *
 * When any Server Component or engine throws during render, the boundary
 * renders `DATA UNAVAILABLE` with the Next.js error digest — never a
 * `₦0.00` placeholder. The digest ties the screen to the server log entry.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div
      role="alert"
      className="cfo-card border-cfo-red/35 bg-cfo-red-soft p-6 print-avoid-break"
    >
      <div className="flex items-start gap-3">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-cfo-red text-white">
          <BsExclamationOctagon size={17} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-bold uppercase tracking-[0.1em] text-cfo-red">
            DATA UNAVAILABLE — SOURCE QUERY FAILED
          </h2>
          <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-cfo-ink">
            This financial view could not be loaded, so <b>no figures are shown</b>. Displaying a zero balance
            here would be misleading — a statement that cannot be read must never look like a statement that
            balances at zero.
          </p>

          <dl className="mt-3 grid grid-cols-1 gap-1.5 text-[11.5px] sm:grid-cols-2">
            <div>
              <dt className="font-bold uppercase tracking-wide text-cfo-muted">Error digest</dt>
              <dd className="mt-0.5 break-all font-mono text-[10.5px] text-cfo-ink">
                {error.digest ?? 'no digest (development mode)'}
              </dd>
            </div>
            <div>
              <dt className="font-bold uppercase tracking-wide text-cfo-muted">Message</dt>
              <dd className="mt-0.5 break-all font-mono text-[10.5px] text-cfo-red">{error.message}</dd>
            </div>
          </dl>

          <button
            type="button"
            onClick={reset}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-cfo-red px-3 py-1.5 text-[12px] font-bold text-white hover:bg-cfo-red/90"
          >
            <BsArrowClockwise size={12} aria-hidden /> Retry this view
          </button>
        </div>
      </div>
    </div>
  );
}
```

## `src/app/(dashboard)/page.tsx`

```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  BsBank,
  BsBoxSeam,
  BsCashStack,
  BsExclamationTriangle,
  BsGraphUpArrow,
  BsShieldCheck,
} from 'react-icons/bs';

import AccountingExceptionsGrid from '@/components/cfo/AccountingExceptionsGrid';
import ControlStatusRibbon from '@/components/cfo/ControlStatusRibbon';
import ExpandableInventoryLedger from '@/components/cfo/ExpandableInventoryLedger';
import FinancialCharts from '@/components/cfo/FinancialCharts';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PhysicalMovementChain from '@/components/cfo/PhysicalMovementChain';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import ValuationBridgeCard from '@/components/cfo/ValuationBridgeCard';
import { InventoryCompositionChart, ProfitTrendChart } from '@/components/cfo/FinancialCharts';
import { requireFinanceOrRedirect } from '@/lib/session';
import { parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { runQuery } from '@/lib/data-result';
import { getControlCenterData, type ControlCenterData } from '@/lib/queries/control-center';
import { kgFormat, moneyCompact, moneyNGN, toDecimal } from '@/lib/money';
import { toDonutDto, toProfitTrendDto } from '@/lib/serializers';

export const metadata: Metadata = { title: 'CFO Financial Control Center' };

/**
 * Flagship CFO Financial Control Center (DIRECTOR / CFO only).
 *
 * Every figure is read from the live ledger through the Phase 2 engines —
 * zero hardcoded values, zero float arithmetic, zero EBITDA/multiple cards.
 * A failed query renders `<FinancialFailSafe />`, never ₦0.00.
 */
export default async function ControlCenterPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string; denied?: string }>;
}) {
  await requireFinanceOrRedirect();
  const sp = await searchParams;
  const year = parseYear(sp.year);
  const season = parseSeason(sp.season);
  const period = resolvePeriod(season, year);
  const years = yearOptions(new Date().getUTCFullYear(), 2023);

  const result = await runQuery(() => getControlCenterData(season, year), 'ControlCenter');

  return (
    <div className="space-y-5">
      {sp.denied && (
        <div
          role="alert"
          className="cfo-card border-cfo-orange/40 bg-cfo-orange-soft px-4 py-2.5 text-[12px] font-semibold text-cfo-orange print:hidden"
        >
          Access denied — that page requires a Director or CFO role.
        </div>
      )}

      {/* ---------------- Executive header ---------------- */}
      <header className="cfo-print-only mb-4 border-b border-slate-300 pb-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Pluck Agro Allied Limited</p>
        <h2 className="text-lg font-bold text-black">CFO Financial Control Center — {period.label}</h2>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Executive Analytics</p>
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">CFO Financial Control Center</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
            {period.label} · {period.start.toLocaleDateString('en-GB', { timeZone: 'UTC' })} —{' '}
            {period.lastDay.toLocaleDateString('en-GB', { timeZone: 'UTC' })} · All amounts in NGN unless stated ·
            Enterprise value is the asset-backed accounting identity.
          </p>
        </div>
        <PeriodFilterBar year={year} season={season} years={years} />
      </div>

      {!result.ok ? (
        <FinancialFailSafe
          source="The CFO Financial Control Center"
          detail={result.error}
          onRetryHref={`/?season=${season}&year=${year}`}
        />
      ) : (
        <ControlCenterBody data={result.data} season={season} year={year} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Body
// ---------------------------------------------------------------------------

function ControlCenterBody({
  data,
  season,
  year,
}: {
  data: ControlCenterData;
  season: string;
  year: number;
}) {
  const bs = data.balanceSheet;
  const pnl = data.pnl;
  const is = data.incomeStatement;

  const trend = toProfitTrendDto(
    data.monthly.map((m) => ({
      month: m.month,
      label: m.label,
      revenueNgn: m.revenueNgn,
      cogsNgn: m.cogsNgn,
      grossProfitNgn: m.grossProfitNgn,
    })),
  );
  const composition = toDonutDto(data.composition);
  const compositionByProduct = toDonutDto(data.inventoryCompositionByProduct);

  return (
    <>
      {/* 1 — Control status ribbon */}
      <ControlStatusRibbon
        periodLabel={data.ribbon.periodLabel}
        windowLabel={data.ribbon.windowLabel}
        closingFxLabel={data.ribbon.closingFxLabel}
        closingFxDate={data.fx.closingDate}
        bridgeNumber={moneyCompact(data.valuation.enterpriseValueNgn, 'NGN')}
        bridgeTies={data.ribbon.bridgeTies}
        bridgeResidual={data.ribbon.bridgeResidual}
        openPoPipelineCount={data.ribbon.openPoPipelineCount}
      />

      {/* 2 — Physical movement chain */}
      <PhysicalMovementChain
        rawPurchasedKg={data.chain.rawPurchasedKg}
        rawProcessedKg={data.chain.rawProcessedKg}
        cleanGeneratedKg={data.chain.cleanGeneratedKg}
        wasteGeneratedKg={data.chain.wasteGeneratedKg}
        cleanDispatchedKg={data.chain.cleanDispatchedKg}
        wasteSoldKg={data.chain.wasteSoldKg}
        unaccountedKg={data.chain.unaccountedKg}
        cleanPlusWasteExceedsRaw={data.chain.cleanPlusWasteExceedsRaw}
        yieldPct={data.chain.yieldPct}
        wastePct={data.chain.wastePct}
        unaccountedPct={data.chain.unaccountedPct}
      />

      {/* 3 — Balance sheet snapshot */}
      <section aria-label="Balance sheet snapshot">
        <SectionHeading
          title="Balance Sheet Snapshot"
          description="Assets and obligations as of the reporting date. Each card cites the ledger it is computed from."
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-6 print:grid-cols-6 print:gap-2">
          <KpiCard
            label="Cash & Equivalents"
            value={moneyCompact(bs.cashNgn, 'NGN')}
            sub={`NGN ${moneyCompact(data.bankTotals.ngnAccountNgn, 'NGN', { code: false })} · USD ${moneyCompact(data.bankTotals.usdAccountUsd, 'USD', { code: false })}`}
            footnote="bank_closing_balances"
            icon={<BsCashStack size={14} />}
            tone="green"
          />
          <KpiCard
            label="Trade Receivables"
            value={moneyCompact(bs.tradeReceivablesNgn, 'NGN')}
            sub={`${data.customers.length} open customer position${data.customers.length === 1 ? '' : 's'}`}
            footnote="purchase_orders − customer_payments"
            icon={<BsGraphUpArrow size={14} />}
            tone="blue"
          />
          <KpiCard
            label="Total Inventories"
            value={moneyCompact(bs.totalInventoriesNgn, 'NGN')}
            sub={`${kgFormat(bs.cleanKg, { decimals: 0 })} clean · ${kgFormat(bs.rawKg, { decimals: 0 })} raw`}
            footnote="IAS 2: AVCO raw + clean cost + waste NRV"
            icon={<BsBoxSeam size={14} />}
            tone="blue"
          />
          <KpiCard
            label="Total Payables"
            value={moneyCompact(bs.totalPayablesNgn, 'NGN')}
            sub={`Corp ${moneyCompact(bs.corporatePayablesNgn, 'NGN', { code: false })} · Trade ${moneyCompact(bs.tradeCreditorsNgn, 'NGN', { code: false })}`}
            footnote="corporate_payables + trade creditors"
            icon={<BsBank size={14} />}
            tone="red"
          />
          <KpiCard
            label="Fixed Assets"
            value={moneyCompact(bs.fixedAssetsNgn, 'NGN')}
            sub="Net book value (PPE)"
            footnote="fixed_assets.net_book_value_ngn"
            icon={<BsShieldCheck size={14} />}
            tone="slate"
          />
          <KpiCard
            label="Supplier Credit"
            value={moneyCompact(bs.supplierCreditNgn, 'NGN')}
            sub="Prepaid advances (asset)"
            footnote="supplier_advances − approved deliveries"
            icon={<BsGraphUpArrow size={14} />}
            tone="green"
          />
        </div>
      </section>

      {/* 4 — Performance P&L strip */}
      <section aria-label="Performance">
        <SectionHeading
          title="Performance — IAS 2 Income Statement"
          description="Revenue at approved PO value (USD at period average FX); COGS at clean unit cost × dispatched KG."
        />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5 print:grid-cols-5 print:gap-2">
          <KpiCard
            label="Net Export Revenue"
            value={moneyCompact(pnl.netExportRevenueNgn, 'NGN')}
            sub={`Export ${moneyCompact(is.revenueNgn, 'NGN', { code: false })} + waste ${moneyCompact(is.wasteRevenueNgn, 'NGN', { code: false })}`}
            footnote="purchase_orders (approved/completed) + waste_sales"
            icon={<BsGraphUpArrow size={14} />}
            tone="blue"
          />
          <KpiCard
            label="Gross Profit"
            value={moneyCompact(pnl.grossProfitNgn, 'NGN')}
            sub={`Margin ${pnl.grossMarginPct}`}
            footnote="Revenue − COGS (IAS 2)"
            icon={<BsShieldCheck size={14} />}
            tone={toDecimal(pnl.grossProfitNgn).gte(0) ? 'green' : 'red'}
          />
          <KpiCard
            label="Operating Expenses"
            value={moneyCompact(pnl.operatingExpensesNgn, 'NGN')}
            sub={`Logistics ${moneyCompact(is.exportLogisticsNgn, 'NGN', { code: false })} · Admin ${moneyCompact(is.adminOverheadNgn, 'NGN', { code: false })}`}
            footnote="expenses: EXPORT_LOGISTICS + ADMIN_OVERHEAD"
            icon={<BsBank size={14} />}
            tone="orange"
          />
          <KpiCard
            label="Operating Profit"
            value={moneyCompact(pnl.operatingProfitNgn, 'NGN')}
            sub={`Margin ${pnl.operatingMarginPct}`}
            footnote="Gross profit − operating expenses"
            icon={<BsGraphUpArrow size={14} />}
            tone={toDecimal(pnl.operatingProfitNgn).gte(0) ? 'green' : 'red'}
          />
          <KpiCard
            label="Net Profit"
            value={moneyCompact(pnl.netProfitNgn, 'NGN')}
            sub={`Margin ${pnl.netMarginPct}`}
            footnote="Operating profit − director draws"
            icon={<BsCashStack size={14} />}
            tone={toDecimal(pnl.netProfitNgn).gte(0) ? 'green' : 'red'}
          />
        </div>
      </section>

      {/* 5 — Asset-backed valuation bridge */}
      <ValuationBridgeCard
        enterpriseValueNgn={data.valuation.enterpriseValueNgn}
        enterpriseValueDisplay={moneyCompact(data.valuation.enterpriseValueNgn, 'NGN')}
        asOfLabel={new Date(`${data.period.lastDay}T00:00:00Z`).toLocaleDateString('en-GB', {
          day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC',
        })}
        totalAssetsDisplay={moneyCompact(data.valuation.totalAssetsNgn, 'NGN')}
        totalLiabilitiesDisplay={moneyCompact(data.valuation.totalLiabilitiesNgn, 'NGN')}
        residualDisplay={data.valuation.residualNgn}
        ties={data.valuation.ties}
        steps={data.bridge}
      />

      {/* 6 — Charts */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3 print:hidden">
        <section className="cfo-card cfo-card-pad xl:col-span-2">
          <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
                Monthly Net Export Revenue · COGS · Gross Profit
              </h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                {data.period.label} · monthly buckets at period average FX ₦{data.fx.average}/USD
              </p>
            </div>
          </header>
          <ProfitTrendChart data={trend} height={280} />
        </section>

        <section className="cfo-card cfo-card-pad">
          <header className="mb-2">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Inventory Composition (NGN)</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">Carrying value by stage at reporting date</p>
          </header>
          <InventoryCompositionChart
            data={composition}
            height={230}
            centerLabel="Total inventory"
            centerValue={moneyCompact(bs.totalInventoriesNgn, 'NGN')}
          />
        </section>
      </div>

      {/* 7 — Detailed IAS 2 income statement */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
            IAS 2 Income Statement — {data.period.label}
          </h3>
          <p className="mt-0.5 text-[11px] text-cfo-muted">
            Direct factory conversion is capitalised into clean cost; waste NRV credits offset COGS at the
            dispatched share of clean production.
          </p>
        </header>

        <div className="grid grid-cols-1 gap-0 lg:grid-cols-2">
          <div className="overflow-x-auto border-b border-cfo-line lg:border-b-0 lg:border-r">
            <table className="cfo-table">
              <tbody>
                <StmtRow label="Export Sales (approved POs, USD @ period avg FX)" value={is.revenueNgn} />
                <StmtRow label="Waste / By-Product Sales" value={is.wasteRevenueNgn} />
                <StmtRow label="Net Export Revenue" value={is.netExportRevenueNgn} bold />
                <StmtRow label="Raw Material Consumed (dispatched share × raw AVCO)" value={is.cogsRawNgn} negative />
                <StmtRow label="Allocated Direct Factory Conversion" value={is.cogsConversionNgn} negative />
                <StmtRow label="Less: Waste NRV Cost Offset" value={is.cogsWasteNrvCreditNgn} credit />
                <StmtRow label="Total COGS" value={is.cogsNgn} negative bold />
                <StmtRow label="Gross Profit" value={is.grossProfitNgn} bold highlight />
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto">
            <table className="cfo-table">
              <tbody>
                <StmtRow label="Gross Profit (brought forward)" value={is.grossProfitNgn} bold />
                <StmtRow label="Export Logistics & Port Charges" value={is.exportLogisticsNgn} negative />
                <StmtRow label="Admin & General Overhead" value={is.adminOverheadNgn} negative />
                <StmtRow label="Operating Profit" value={is.operatingProfitNgn} bold highlight />
                <StmtRow label="Director Draws (equity distribution)" value={is.directorDrawNgn} negative />
                <StmtRow label="Net Profit" value={is.netProfitNgn} bold highlight />
                <tr>
                  <td className="text-[11px] text-cfo-muted" colSpan={2}>
                    Director draws are tracked in the DIRECTOR_DRAW cost bucket and presented as an equity
                    distribution, not an operating expense.
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* 8 — Expandable inventory ledger */}
      <ExpandableInventoryLedger products={data.ledger} season={season} year={year} />

      {/* 9 — Customer & supplier exposure */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        {/* Trade receivables */}
        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Trade Receivables — Approved / Completed Unpaid POs
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Outstanding per customer in the contract currency, translated at closing FX ₦{data.fx.closing}/USD.
            </p>
          </header>
          <div className="overflow-x-auto">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Customer</th>
                  <th className="text-left">Ccy</th>
                  <th className="text-right">Invoiced</th>
                  <th className="text-right">Paid</th>
                  <th className="text-right">Net Owed</th>
                  <th className="text-right">NGN @ Closing</th>
                </tr>
              </thead>
              <tbody>
                {data.customers.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-[12px] text-cfo-muted">
                      No open receivables — every approved PO is fully settled.
                    </td>
                  </tr>
                )}
                {data.customers.map((c) => (
                  <tr key={`${c.legacyCode}-${c.currency}`}>
                    <td className="min-w-[160px]">
                      <span className="block font-semibold text-cfo-ink">{c.customerName}</span>
                      <span className="block font-mono text-[10px] text-cfo-muted">
                        {c.legacyCode} · {c.openPoCount} PO{c.openPoCount === 1 ? '' : 's'} · oldest {c.oldestPoDate}
                      </span>
                    </td>
                    <td className="text-[11px] font-semibold">{c.currency}</td>
                    <td className="cfo-num">{fmtCurrency(c.invoiced, c.currency)}</td>
                    <td className="cfo-num">{fmtCurrency(c.paid, c.currency)}</td>
                    <td className="cfo-num font-bold">{fmtCurrency(c.outstanding, c.currency)}</td>
                    <td className="cfo-num font-semibold">{moneyNGN(c.outstandingNgn)}</td>
                  </tr>
                ))}
                {data.customers.length > 0 && (
                  <tr className="bg-cfo-surface-2 font-bold">
                    <td colSpan={5}>Total trade receivables (NGN value)</td>
                    <td className="cfo-num">{moneyNGN(bs.tradeReceivablesNgn)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Pending PO commercial pipeline callout */}
          <div className="m-4 rounded-xl border border-dashed border-cfo-orange/50 bg-cfo-orange-soft px-3.5 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.12em] text-cfo-orange">
                <BsExclamationTriangle size={12} aria-hidden />
                Pending PO Commercial Pipeline — NOT AUTOMATIC A/R
              </p>
              <span className="text-[11px] font-bold tabular text-cfo-ink">
                {moneyCompact(data.pipelineTotalNgn, 'NGN')}
              </span>
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-cfo-muted">
              Purchase orders awaiting approval are commercial intent only. They are excluded from
              receivables and from enterprise value until approved by the CFO/Director.
            </p>
            {data.pipeline.length > 0 && (
              <table className="cfo-table mt-2">
                <thead>
                  <tr>
                    <th className="text-left">PO</th>
                    <th className="text-left">Date</th>
                    <th className="text-left">Customer</th>
                    <th className="text-right">Amount</th>
                    <th className="text-right">NGN Value</th>
                  </tr>
                </thead>
                <tbody>
                  {data.pipeline.map((p) => (
                    <tr key={p.poNumber}>
                      <td className="font-mono text-[10.5px] font-semibold">{p.poNumber}</td>
                      <td className="text-[11px]">{p.poDate}</td>
                      <td className="text-[11px]">{p.customerName}</td>
                      <td className="cfo-num">{fmtCurrency(p.totalAmount, p.currency)}</td>
                      <td className="cfo-num">{moneyNGN(p.totalAmountNgn)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>

        {/* Supplier credit / prepaid advances */}
        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Supplier Credit / Prepaid Advances
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Cash funded to buying agents versus approved physical stock delivered. A positive net advance is
              a current asset; deliveries in excess are trade creditors.
            </p>
          </header>
          <div className="overflow-x-auto">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Supplier</th>
                  <th className="text-right">Cash Funded</th>
                  <th className="text-right">Stock Delivered</th>
                  <th className="text-right">Refunds</th>
                  <th className="text-right">Net Advance Asset</th>
                </tr>
              </thead>
              <tbody>
                {data.suppliers.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-[12px] text-cfo-muted">
                      No supplier advances or approved deliveries recorded.
                    </td>
                  </tr>
                )}
                {data.suppliers.map((s) => (
                  <tr key={s.legacyCode + s.name}>
                    <td className="min-w-[160px]">
                      <span className="block font-semibold text-cfo-ink">{s.name}</span>
                      <span className="block font-mono text-[10px] text-cfo-muted">
                        {s.legacyCode} · {kgFormat(s.deliveredKg, { decimals: 0 })} delivered
                      </span>
                    </td>
                    <td className="cfo-num">{moneyNGN(s.cashFundedNgn)}</td>
                    <td className="cfo-num">{moneyNGN(s.stockDeliveredNgn)}</td>
                    <td className="cfo-num">{moneyNGN(s.refundsNgn)}</td>
                    <td className={`cfo-num font-bold ${toDecimal(s.netAdvanceNgn).gt(0) ? 'text-cfo-green' : 'text-cfo-muted'}`}>
                      {moneyNGN(s.netAdvanceNgn)}
                    </td>
                  </tr>
                ))}
                {data.suppliers.length > 0 && (
                  <tr className="bg-cfo-surface-2 font-bold">
                    <td colSpan={4}>Total prepaid advance asset</td>
                    <td className="cfo-num">{moneyNGN(bs.supplierCreditNgn)}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Inventory composition by product (value) */}
          <div className="border-t border-cfo-line px-4 py-3 print:hidden">
            <h4 className="mb-2 text-[12px] font-bold tracking-tight text-cfo-ink">
              Inventory Carrying Value by Product
            </h4>
            <InventoryCompositionChart
              data={compositionByProduct}
              height={200}
              centerLabel="Closing inventory"
              centerValue={moneyCompact(bs.totalInventoriesNgn, 'NGN')}
            />
          </div>
        </section>
      </div>

      {/* 10 — Combined liability schedule */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Corporate Payables &amp; Supplier Trade Creditors — Combined Liability Schedule
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Investor / Sukuk debt (principal + markup) with due dates is segregated from unpaid direct
              supplier stock deliveries.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="cfo-pill cfo-pill-orange">Corporate {moneyCompact(data.payableTotals.corporateNgn, 'NGN')}</span>
            <span className="cfo-pill cfo-pill-slate">Trade {moneyCompact(data.payableTotals.tradeCreditorNgn, 'NGN')}</span>
            <span className="cfo-pill cfo-pill-red">Overdue {moneyCompact(data.payableTotals.overdueNgn, 'NGN')}</span>
          </div>
        </header>

        <div className="overflow-x-auto">
          <table className="cfo-table">
            <thead>
              <tr>
                <th className="text-left">Kind</th>
                <th className="text-left">Reference</th>
                <th className="text-left">Creditor</th>
                <th className="text-right">Obligation</th>
                <th className="text-right">Settled</th>
                <th className="text-right">Outstanding</th>
                <th className="text-left">Due Date</th>
                <th className="text-left">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.payables.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-[12px] text-cfo-muted">
                    No open corporate payables or trade creditors.
                  </td>
                </tr>
              )}
              {data.payables.map((p, i) => (
                <tr key={`${p.kind}-${p.ref}-${i}`}>
                  <td>
                    <span className={`cfo-pill ${p.kind === 'CORPORATE' ? 'cfo-pill-blue' : 'cfo-pill-slate'}`}>
                      {p.kind === 'CORPORATE' ? 'Corporate / Sukuk' : 'Trade Creditor'}
                    </span>
                  </td>
                  <td className="font-mono text-[10.5px] font-semibold">{p.ref}</td>
                  <td className="min-w-[160px] text-[12px]">{p.creditor}</td>
                  <td className="cfo-num">{moneyNGN(p.obligationNgn)}</td>
                  <td className="cfo-num">{moneyNGN(p.settledNgn)}</td>
                  <td className="cfo-num font-bold">{moneyNGN(p.outstandingNgn)}</td>
                  <td className="text-[11px] tabular">{p.dueDate ?? '—'}</td>
                  <td>
                    {p.kind === 'TRADE' ? (
                      <span className="cfo-pill cfo-pill-orange">Unpaid Delivery</span>
                    ) : p.overdue ? (
                      <span
                        className="cfo-pill cfo-pill-red"
                        title={p.daysPastDue !== null ? `${p.daysPastDue} days past due` : undefined}
                      >
                        Overdue{p.daysPastDue !== null ? ` · ${p.daysPastDue}d` : ''}
                      </span>
                    ) : (
                      <span className="cfo-pill cfo-pill-green">Current</span>
                    )}
                  </td>
                </tr>
              ))}
              {data.payables.length > 0 && (
                <tr className="bg-cfo-surface-2 font-bold">
                  <td colSpan={5}>Total payables</td>
                  <td className="cfo-num">{moneyNGN(data.payableTotals.totalNgn)}</td>
                  <td colSpan={2} />
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 11 — Treasury bank liquidity */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Treasury Bank Liquidity</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Latest weekly statement closing per active account, translated at the closing FX rate.
            </p>
          </div>
          <Link href="/treasury/banks" className="cfo-actions text-[11.5px] font-semibold text-cfo-blue hover:underline">
            Bank ledger →
          </Link>
        </header>

        <div className="overflow-x-auto">
          <table className="cfo-table">
            <thead>
              <tr>
                <th className="text-left">Bank Account</th>
                <th className="text-left">Account No.</th>
                <th className="text-left">Ccy</th>
                <th className="text-left">Statement Closing</th>
                <th className="text-right">Raw Balance</th>
                <th className="text-right">Spot FX NGN Equivalent</th>
              </tr>
            </thead>
            <tbody>
              {data.banks.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[12px] text-cfo-muted">
                    No active bank accounts on the treasury register.
                  </td>
                </tr>
              )}
              {data.banks.map((b) => (
                <tr key={b.accountNumber + b.bankName}>
                  <td className="font-semibold">{b.bankName}</td>
                  <td className="font-mono text-[11px]">{b.accountNumber}</td>
                  <td>
                    <span className={`cfo-pill ${b.currency === 'USD' ? 'cfo-pill-green' : 'cfo-pill-blue'}`}>
                      {b.currency}
                    </span>
                  </td>
                  <td className="text-[11px] tabular">{b.weekEnding ?? '—'}</td>
                  <td className="cfo-num font-semibold">{fmtCurrency(b.closingBalance, b.currency)}</td>
                  <td className="cfo-num font-bold">{moneyNGN(b.closingNgn)}</td>
                </tr>
              ))}
              {data.banks.length > 0 && (
                <tr className="bg-cfo-surface-2 font-bold">
                  <td colSpan={4}>
                    Total liquidity — NGN {moneyCompact(data.bankTotals.ngnAccountNgn, 'NGN')} · USD{' '}
                    {moneyCompact(data.bankTotals.usdAccountUsd, 'USD')}
                  </td>
                  <td className="cfo-num">—</td>
                  <td className="cfo-num">{moneyNGN(data.bankTotals.totalNgn)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 12 — Accounting exceptions */}
      <AccountingExceptionsGrid exceptions={data.exceptions} />

      <p className="text-[11px] text-cfo-muted">
        Generated from the live ledger for {data.period.label} · Reporting date {data.period.reportingDate} ·
        Closing FX ₦{data.fx.closing}/USD · Mass in canonical KG · Valuation identity: EV = Assets − Payables.
      </p>
    </>
  );
}

// ---------------------------------------------------------------------------
//  Small presentational helpers
// ---------------------------------------------------------------------------

function SectionHeading({ title, description }: { title: string; description: string }) {
  return (
    <div className="mb-2.5">
      <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">{title}</h3>
      <p className="mt-0.5 text-[11.5px] text-cfo-muted">{description}</p>
    </div>
  );
}

const TONE_STYLES: Record<string, string> = {
  green: 'bg-cfo-green-soft text-cfo-green',
  blue: 'bg-cfo-blue-soft text-cfo-blue',
  orange: 'bg-cfo-orange-soft text-cfo-orange',
  red: 'bg-cfo-red-soft text-cfo-red',
  slate: 'bg-cfo-surface-2 text-cfo-muted',
};

function KpiCard({
  label,
  value,
  sub,
  footnote,
  icon,
  tone = 'slate',
}: {
  label: string;
  value: string;
  sub?: string;
  footnote?: string;
  icon?: ReactNode;
  tone?: 'green' | 'blue' | 'orange' | 'red' | 'slate';
}) {
  return (
    <article className="cfo-card cfo-card-pad print:rounded-none print:border print:border-gray-900 print:p-2 print:shadow-none">
      <div className="flex items-start justify-between gap-2">
        <p className="cfo-kpi-label">{label}</p>
        {icon && (
          <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-lg ${TONE_STYLES[tone]}`}>
            {icon}
          </span>
        )}
      </div>
      <p className="cfo-kpi-value mt-2">{value}</p>
      {sub && <p className="mt-1 text-[11px] leading-snug text-cfo-muted">{sub}</p>}
      {footnote && (
        <p className="mt-1.5 border-t border-cfo-line pt-1 font-mono text-[9px] leading-tight text-cfo-muted/80">
          {footnote}
        </p>
      )}
    </article>
  );
}

function StmtRow({
  label,
  value,
  bold = false,
  negative = false,
  credit = false,
  highlight = false,
}: {
  label: string;
  value: string;
  bold?: boolean;
  negative?: boolean;
  credit?: boolean;
  highlight?: boolean;
}) {
  const shown = moneyNGN(value);
  const isNegative = toDecimal(value).lt(0);
  return (
    <tr className={highlight ? 'bg-cfo-surface-2' : undefined}>
      <td className={`${bold ? 'font-bold text-cfo-ink' : 'text-cfo-muted'}`}>
        {label}
        {credit && !isNegative ? <span className="ml-1 text-[10px] font-semibold text-cfo-green">(credit)</span> : null}
        {negative && !isNegative ? <span className="ml-1 text-[10px] font-semibold text-cfo-muted">(deducted)</span> : null}
      </td>
      <td className={`cfo-num ${bold ? 'font-bold' : ''} ${isNegative ? 'text-cfo-red' : ''}`}>{shown}</td>
    </tr>
  );
}

/** Currency-aware display of an exact decimal string. */
function fmtCurrency(value: string, currency: 'NGN' | 'USD' | string): string {
  return currency === 'USD' ? `$${withThousands(value)}` : `₦${withThousands(value)}`;
}

function withThousands(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}
```

## `src/app/(dashboard)/dashboard/stock/page.tsx`

```tsx
import type { Metadata } from 'next';
import { BsBoxSeam, BsDroplet, BsExclamationTriangle, BsRecycle } from 'react-icons/bs';

import AccountingExceptionsGrid from '@/components/cfo/AccountingExceptionsGrid';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import MillingEfficiencyChart from '@/components/cfo/MillingEfficiencyChart';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import { exceptionHref, severityBand, type ControlCenterException } from '@/lib/queries/control-center';
import { requireUserOrRedirect } from '@/lib/session';
import { parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { runQuery } from '@/lib/data-result';
import { getStockDashboardData, type StockDashboardData } from '@/lib/queries/stock-dashboard';
import { Decimal, kgFormat, toDecimal } from '@/lib/money';

export const metadata: Metadata = { title: 'Stock & Milling Operations' };

/** Warehouse stock in canonical KG and metric tonnes (÷ 1,000). */
function mt(kgDecimalString: string): string {
  const tonnes = toDecimal(kgDecimalString).div(1000).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
  return `${tonnes.toFixed(3)} MT`;
}

function kgDisp(v: string): string {
  return kgFormat(v);
}

/**
 * Stock & Milling Operations Dashboard — the operational landing page for
 * HOD and OPERATIONS_STAFF, also reachable by DIRECTOR and CFO.
 *
 *   • Warehouse physical stock cards in KG and MT (RAW / CLEAN / WASTE)
 *   • Granular 8-grade by-product & waste matrix (generated / sold / closing)
 *   • Factory milling efficiency table + stacked Recharts chart
 */
export default async function StockPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string }>;
}) {
  await requireUserOrRedirect();
  const sp = await searchParams;
  const year = parseYear(sp.year);
  const season = parseSeason(sp.season);
  const period = resolvePeriod(season, year);
  const years = yearOptions(new Date().getUTCFullYear(), 2023);

  const result = await runQuery(() => getStockDashboardData(period.start, period.end), 'StockDashboard');

  return (
    <div className="space-y-5">
      <header className="cfo-print-only mb-4 border-b border-slate-300 pb-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Pluck Agro Allied Limited</p>
        <h2 className="text-lg font-bold text-black">Stock &amp; Milling Operations — {period.label}</h2>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Factory Operations</p>
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">Stock &amp; Milling Operations</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
            {period.label} · {period.start.toLocaleDateString('en-GB', { timeZone: 'UTC' })} —{' '}
            {period.lastDay.toLocaleDateString('en-GB', { timeZone: 'UTC' })} · Physical warehouse balances in KG
            and MT, all eight by-product classes, and cleaning-line yield efficiency.
          </p>
        </div>
        <PeriodFilterBar year={year} season={season} years={years} />
      </div>

      {!result.ok ? (
        <FinancialFailSafe
          source="The Stock & Milling dashboard"
          detail={result.error}
          onRetryHref={`/dashboard/stock?season=${season}&year=${year}`}
        />
      ) : (
        <StockBody data={result.data} />
      )}
    </div>
  );
}

const STAGE_CARDS: Array<{
  key: 'raw' | 'clean' | 'waste';
  title: string;
  caption: string;
  tone: 'blue' | 'green' | 'orange';
  icon: typeof BsBoxSeam;
}> = [
  { key: 'raw', title: 'Raw Warehouse Stock', caption: 'Unprocessed Gum Arabic in store · stock_purchases − cleaning consumption', tone: 'blue', icon: BsBoxSeam },
  { key: 'clean', title: 'Clean Finished Stock', caption: 'Graded export stock · GR-I · GR-II · GR-II Special · PP', tone: 'green', icon: BsDroplet },
  { key: 'waste', title: 'By-Product Waste Stock', caption: 'All eight recoverable grades in store awaiting sale', tone: 'orange', icon: BsRecycle },
];

const CARD_TONE: Record<string, { border: string; badge: string; bar: string }> = {
  blue: { border: 'border-l-cfo-blue', badge: 'bg-cfo-blue-soft text-cfo-blue', bar: 'bg-cfo-blue' },
  green: { border: 'border-l-cfo-green', badge: 'bg-cfo-green-soft text-cfo-green', bar: 'bg-cfo-green' },
  orange: { border: 'border-l-cfo-orange', badge: 'bg-cfo-orange-soft text-cfo-orange', bar: 'bg-cfo-orange' },
};

function StockBody({ data }: { data: StockDashboardData }) {
  const exceptions: ControlCenterException[] = data.exceptions.map((e) => ({
    code: e.code,
    severity: severityBand(e.severity),
    rawSeverity: e.severity,
    message: e.message,
    href: exceptionHref(e.code),
  }));

  const chartData = data.milling.map((m) => ({
    product: m.legacyCode,
    cleanYieldPct: m.cleanYieldAxis,
    recoverableWastePct: m.wasteAxis,
    unseenLossPct: m.unseenAxis,
    cleanYieldLabel: m.cleanYieldPct,
    wasteLabel: m.wastePct,
    unseenLabel: m.unseenPct,
  }));

  return (
    <>
      {/* ---------------- Warehouse stock cards (KG + MT) ---------------- */}
      <section aria-label="Warehouse physical stock" className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {STAGE_CARDS.map((card) => {
          const w = data.warehouses[card.key];
          const tone = CARD_TONE[card.tone]!;
          const Icon = card.icon;
          return (
            <article
              key={card.key}
              className={`cfo-card border-l-4 ${tone.border} p-5 print-avoid-break print:rounded-none print:border print:border-gray-900 print:p-2 print:shadow-none ${
                w.deficit ? 'bg-cfo-red-soft' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">{card.title}</p>
                  <p className="mt-0.5 max-w-xs text-[11px] leading-snug text-cfo-muted">{card.caption}</p>
                </div>
                <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${tone.badge}`}>
                  <Icon size={15} aria-hidden />
                </span>
              </div>

              <div className="mt-3 flex items-end justify-between gap-3">
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wide text-cfo-muted">Closing</p>
                  <p className={`text-[22px] font-bold tabular leading-tight tracking-tight ${w.deficit ? 'text-cfo-red' : 'text-cfo-ink'}`}>
                    {kgDisp(w.closingKg)}
                  </p>
                  <p className="mt-0.5 text-[12px] font-semibold tabular text-cfo-muted">{mt(w.closingKg)}</p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] font-bold uppercase tracking-wide text-cfo-muted">Opening</p>
                  <p className="text-[12.5px] font-semibold tabular text-cfo-ink">{kgDisp(w.openingKg)}</p>
                  <p className="mt-0.5 text-[11px] tabular text-cfo-muted">{mt(w.openingKg)}</p>
                </div>
              </div>

              {w.deficit && (
                <p className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-cfo-red px-2.5 py-1.5 text-[11px] font-bold text-white">
                  <BsExclamationTriangle size={11} aria-hidden />
                  Physical deficit — negative closing balance (not clamped)
                </p>
              )}
            </article>
          );
        })}
      </section>

      {/* ---------------- By-product / waste matrix ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              By-Product &amp; Waste Inventory Matrix — All Eight Grades
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Generated by approved cleaning runs, sold through waste_sales, and the closing physical balance per
              grade (signed reconciliation adjustments included).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="cfo-pill cfo-pill-orange">Generated {kgDisp(data.wasteTotals.generatedKg)}</span>
            <span className="cfo-pill cfo-pill-blue">Sold {kgDisp(data.wasteTotals.soldKg)}</span>
            <span className="cfo-pill cfo-pill-slate">Closing {kgDisp(data.wasteTotals.closingKg)}</span>
          </div>
        </header>

        <div className="overflow-x-auto">
          <table className="cfo-table">
            <thead>
              <tr>
                <th className="text-left">Waste Grade</th>
                <th className="text-right">Opening (KG)</th>
                <th className="text-right">Generated (KG)</th>
                <th className="text-right">Sold (KG)</th>
                <th className="text-right">Adjustment (KG)</th>
                <th className="text-right">Closing Physical (KG)</th>
                <th className="text-right">Closing (MT)</th>
              </tr>
            </thead>
            <tbody>
              {data.wasteMatrix.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-6 text-center text-[12px] text-cfo-muted">
                    No by-product movements recorded in this period.
                  </td>
                </tr>
              )}
              {data.wasteMatrix.map((row) => {
                const closing = toDecimal(row.closingKg);
                return (
                  <tr key={row.grade}>
                    <td className="font-semibold text-cfo-ink">
                      {row.label}
                      <span className="ml-1.5 font-mono text-[9.5px] font-normal text-cfo-muted">{row.grade}</span>
                    </td>
                    <td className="cfo-num">{kgDisp(row.openingKg)}</td>
                    <td className="cfo-num font-semibold text-cfo-orange">{kgDisp(row.generatedKg)}</td>
                    <td className="cfo-num text-cfo-blue">{kgDisp(row.soldKg)}</td>
                    <td className={`cfo-num ${toDecimal(row.adjustmentKg).lt(0) ? 'text-cfo-red' : 'text-cfo-muted'}`}>
                      {kgDisp(row.adjustmentKg)}
                    </td>
                    <td className={`cfo-num font-bold ${closing.lt(0) ? 'text-cfo-red' : 'text-cfo-ink'}`}>
                      {kgDisp(row.closingKg)}
                    </td>
                    <td className="cfo-num text-cfo-muted">{mt(row.closingKg)}</td>
                  </tr>
                );
              })}
              {data.wasteMatrix.length > 0 && (
                <tr className="bg-cfo-surface-2 font-bold">
                  <td>Total across grades</td>
                  <td className="cfo-num">—</td>
                  <td className="cfo-num">{kgDisp(data.wasteTotals.generatedKg)}</td>
                  <td className="cfo-num">{kgDisp(data.wasteTotals.soldKg)}</td>
                  <td className="cfo-num">—</td>
                  <td className="cfo-num">{kgDisp(data.wasteTotals.closingKg)}</td>
                  <td className="cfo-num">{mt(data.wasteTotals.closingKg)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------------- Milling efficiency ---------------- */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
        <section className="cfo-card cfo-card-pad xl:col-span-2 print:hidden">
          <header className="mb-2">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
              Milling Efficiency — Yield vs Recoverable Waste vs Unseen Loss
            </h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Stacked share of raw processed per product category. The three series sum to 100% when the period
              mass balance is fully explained.
            </p>
          </header>
          <div className="h-[260px]">
            <MillingEfficiencyChart data={chartData} />
          </div>
        </section>

        <section className="cfo-card overflow-hidden xl:col-span-3 print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Factory Milling Efficiency Table</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Approved cleaning logs only · yield + recoverable waste + unseen loss = 100% of raw processed.
            </p>
          </header>
          <div className="overflow-x-auto">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Product</th>
                  <th className="text-right">Raw Processed</th>
                  <th className="text-right">Clean Output</th>
                  <th className="text-right">Recoverable Waste</th>
                  <th className="text-right">Unseen Loss</th>
                  <th className="text-right">Clean Yield %</th>
                  <th className="text-right">Waste %</th>
                  <th className="text-right">Unseen %</th>
                </tr>
              </thead>
              <tbody>
                {data.milling.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-[12px] text-cfo-muted">
                      No approved cleaning runs in this period.
                    </td>
                  </tr>
                )}
                {data.milling.map((m) => (
                  <tr key={m.productId}>
                    <td className="font-semibold text-cfo-ink">
                      {m.legacyCode}
                      <span className="ml-1.5 font-normal text-cfo-muted">· {m.productName}</span>
                    </td>
                    <td className="cfo-num">{kgDisp(m.rawUsedKg)}</td>
                    <td className="cfo-num font-semibold text-cfo-green">{kgDisp(m.cleanGeneratedKg)}</td>
                    <td className="cfo-num text-cfo-orange">{kgDisp(m.wasteGeneratedKg)}</td>
                    <td className="cfo-num text-cfo-red">{kgDisp(m.unseenKg)}</td>
                    <td className="cfo-num font-bold">{m.cleanYieldPct}</td>
                    <td className="cfo-num">{m.wastePct}</td>
                    <td className="cfo-num">{m.unseenPct}</td>
                  </tr>
                ))}
                {data.milling.length > 0 && (
                  <tr className="bg-cfo-surface-2 font-bold">
                    <td>All products</td>
                    <td className="cfo-num">{kgDisp(data.millingTotals.rawUsedKg)}</td>
                    <td className="cfo-num">{kgDisp(data.millingTotals.cleanGeneratedKg)}</td>
                    <td className="cfo-num">{kgDisp(data.millingTotals.wasteGeneratedKg)}</td>
                    <td className="cfo-num">{kgDisp(data.millingTotals.unseenKg)}</td>
                    <td className="cfo-num">{data.millingTotals.cleanYieldPct}</td>
                    <td className="cfo-num">{data.millingTotals.wastePct}</td>
                    <td className="cfo-num">{data.millingTotals.unseenPct}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ---------------- Control exceptions ---------------- */}
      <AccountingExceptionsGrid exceptions={exceptions} dense />

      <p className="text-[11px] text-cfo-muted">
        Physical balances as of the reporting date · Canonical mass unit KG with gram precision · MT = KG ÷ 1,000 ·
        Negative balances surface as control exceptions and are never clamped to zero.
      </p>
    </>
  );
}
```

## `src/app/(dashboard)/dashboard/liquidity/page.tsx`

```tsx
import type { Metadata } from 'next';
import Link from 'next/link';
import {
  BsArrowDownRight,
  BsArrowUpRight,
  BsBank,
  BsCalendar3,
  BsCashStack,
  BsClockHistory,
  BsGraphUpArrow,
  BsWallet2,
} from 'react-icons/bs';

import AccountingExceptionsGrid from '@/components/cfo/AccountingExceptionsGrid';
import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PrintButton from '@/components/ui/PrintButton';
import { requireFinanceOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { getLiquidityData, type LiquidityData } from '@/lib/queries/liquidity';
import { moneyCompact, moneyNGN } from '@/lib/money';
import type { ControlCenterException } from '@/lib/queries/control-center';

export const metadata: Metadata = { title: 'Liquidity & Working Capital' };

const RUNWAY_TONE: Record<LiquidityData['burn']['runwayStatus'], { card: string; label: string }> = {
  healthy: { card: 'border-cfo-green/40', label: 'Healthy' },
  watch: { card: 'border-cfo-orange/40', label: 'Watch' },
  critical: { card: 'border-cfo-red/40 bg-cfo-red-soft', label: 'Critical' },
  'no-burn': { card: '', label: 'No burn' },
};

/**
 * Liquidity & Working Capital Overview — DIRECTOR / CFO only.
 *
 *   • Treasury KPIs: NGN cash, USD cash (native + NGN), burn, runway, NWC
 *   • Current / Quick / Cash ratios computed from live balances
 *   • 30 / 60 / 90 / 90+ maturity ladder: payables vs receivable aging
 *   • Imprest / petty-cash float summary
 */
export default async function LiquidityPage() {
  await requireFinanceOrRedirect();

  const result = await runQuery(() => getLiquidityData(new Date()), 'Liquidity');

  return (
    <div className="space-y-5">
      <header className="cfo-print-only mb-4 border-b border-slate-300 pb-3">
        <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-slate-500">Pluck Agro Allied Limited</p>
        <h2 className="text-lg font-bold text-black">Liquidity &amp; Working Capital</h2>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Executive Analytics</p>
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">Liquidity &amp; Working Capital</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
            Cash position, burn runway, working-capital ratios and a 30/60/90-day maturity ladder of investor and
            supplier obligations against export receivables.
          </p>
        </div>
        <PrintButton label="Print Report" />
      </div>

      {!result.ok ? (
        <FinancialFailSafe source="The liquidity position" detail={result.error} onRetryHref="/dashboard/liquidity" />
      ) : (
        <LiquidityBody data={result.data} />
      )}
    </div>
  );
}

function LiquidityBody({ data }: { data: LiquidityData }) {
  const c = data.cash;
  const wc = data.workingCapital;
  const b = data.burn;
  const tone = RUNWAY_TONE[b.runwayStatus];

  const exceptions: ControlCenterException[] = data.exceptions.map((e) => ({
    code: e.code,
    severity: e.severity,
    rawSeverity: e.severity,
    message: e.message,
    href: e.href,
  }));

  return (
    <>
      {/* ---------------- Treasury KPIs ---------------- */}
      <section aria-label="Treasury position" className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <article className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <div className="flex items-start justify-between gap-2">
            <p className="cfo-kpi-label">Total NGN Cash</p>
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-blue-soft text-cfo-blue">
              <BsBank size={13} aria-hidden />
            </span>
          </div>
          <p className="cfo-kpi-value mt-2">{moneyCompact(c.ngnCash, 'NGN')}</p>
          <p className="mt-1 text-[11px] text-cfo-muted">
            Bank closing balances in Naira as of {data.asOf}
          </p>
        </article>

        <article className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <div className="flex items-start justify-between gap-2">
            <p className="cfo-kpi-label">Total USD Cash</p>
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-green-soft text-cfo-green">
              <BsCashStack size={13} aria-hidden />
            </span>
          </div>
          <p className="cfo-kpi-value mt-2">{moneyCompact(c.usdCash, 'USD')}</p>
          <p className="mt-1 text-[11px] text-cfo-muted">
            ≈ {moneyNGN(c.usdCashNgn)} at closing ₦{data.fx.closing}/USD
          </p>
        </article>

        <article className={`cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none ${tone.card}`}>
          <div className="flex items-start justify-between gap-2">
            <p className="cfo-kpi-label">Cash Runway</p>
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-orange-soft text-cfo-orange">
              <BsCalendar3 size={13} aria-hidden />
            </span>
          </div>
          <p className="cfo-kpi-value mt-2">
            {b.runwayStatus === 'no-burn' ? '∞' : `${b.runwayMonths} mo`}
          </p>
          <p className="mt-1 text-[11px] text-cfo-muted">
            Avg monthly OpEx burn {moneyCompact(b.avgMonthlyOpexNgn, 'NGN')} over {b.monthsObserved} month
            {b.monthsObserved === 1 ? '' : 's'} · <b>{tone.label}</b>
          </p>
        </article>

        <article
          className={`cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none ${
            wc.netWorkingCapitalNgn.startsWith('-') ? 'border-cfo-red/40 bg-cfo-red-soft' : ''
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <p className="cfo-kpi-label">Net Working Capital</p>
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-blue-soft text-cfo-blue">
              <BsGraphUpArrow size={13} aria-hidden />
            </span>
          </div>
          <p className={`cfo-kpi-value mt-2 ${wc.netWorkingCapitalNgn.startsWith('-') ? 'text-cfo-red' : ''}`}>
            {moneyCompact(wc.netWorkingCapitalNgn, 'NGN')}
          </p>
          <p className="mt-1 text-[11px] text-cfo-muted">
            Current assets {moneyCompact(wc.currentAssetsNgn, 'NGN')} − current liabilities{' '}
            {moneyCompact(wc.currentLiabilitiesNgn, 'NGN')}
          </p>
        </article>
      </section>

      {/* ---------------- Ratios + working capital composition ---------------- */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-3">
        <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <h3 className="mb-3 text-[13px] font-bold tracking-tight text-cfo-ink">Working Capital Ratios</h3>
          <dl className="space-y-3">
            <RatioRow
              label="Current Ratio"
              value={data.ratios.current}
              hint={`(Cash ${moneyCompact(wc.cashNgn, 'NGN', { code: false })} + A/R ${moneyCompact(wc.receivablesNgn, 'NGN', { code: false })} + Inventory ${moneyCompact(wc.inventoryNgn, 'NGN', { code: false })}) ÷ current liabilities ${moneyCompact(wc.currentLiabilitiesNgn, 'NGN', { code: false })}`}
              good={isAtLeast(data.ratios.current, 1.5)}
            />
            <RatioRow
              label="Quick Ratio"
              value={data.ratios.quick}
              hint="Cash + receivables only (inventory excluded) ÷ current liabilities"
              good={isAtLeast(data.ratios.quick, 1)}
            />
            <RatioRow
              label="Cash Ratio"
              value={data.ratios.cash}
              hint="Cash only ÷ current liabilities"
              good={isAtLeast(data.ratios.cash, 0.5)}
            />
          </dl>
        </section>

        <section className="cfo-card cfo-card-pad xl:col-span-2 print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <h3 className="mb-3 text-[13px] font-bold tracking-tight text-cfo-ink">Working Capital Composition</h3>
          <div className="overflow-x-auto">
            <table className="cfo-table">
              <tbody>
                <WcRow label="Cash & equivalents (NGN + USD @ closing FX)" value={wc.cashNgn} />
                <WcRow label="Trade receivables (unpaid approved POs)" value={wc.receivablesNgn} />
                <WcRow label="Inventories (IAS 2 carrying value)" value={wc.inventoryNgn} />
                <WcRow label="Current assets" value={wc.currentAssetsNgn} bold />
                <WcRow label="Corporate payables due within 90 days (incl. overdue)" value={wc.corporatePayablesNgn} negative />
                <WcRow label="Trade creditors (unpaid supplier deliveries)" value={wc.tradeCreditorsNgn} negative />
                <WcRow label="Current liabilities" value={wc.currentLiabilitiesNgn} bold />
                <WcRow label="Net working capital" value={wc.netWorkingCapitalNgn} bold highlight />
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-[10.5px] text-cfo-muted">
            Corporate payables shown here are the obligations falling due within 90 days of {data.asOf} (overdue
            items included); longer-dated investor principal is scheduled in the maturity ladder below.
          </p>
        </section>
      </div>

      {/* ---------------- Debt maturity & cash-flow ladder ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div className="flex items-center gap-2">
            <BsClockHistory size={13} className="text-cfo-blue" aria-hidden />
            <div>
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
                Debt Maturity &amp; Cash-Flow Ladder
              </h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Maturing corporate payables (plus short-dated trade creditors) juxtaposed against open trade
                receivable aging.
              </p>
            </div>
          </div>
        </header>

        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4 print:grid-cols-4 print:gap-2 print:p-2">
          {data.ladder.map((l) => {
            const netNegative = l.netNgn.startsWith('-');
            return (
              <article
                key={l.window}
                className={`rounded-xl border p-3.5 print:rounded-none print:border-gray-900 ${
                  netNegative ? 'border-cfo-red/35 bg-cfo-red-soft' : 'border-cfo-green/30 bg-cfo-green-soft'
                }`}
              >
                <p className="text-[11px] font-bold uppercase tracking-wide text-cfo-muted">{l.window}</p>
                <div className="mt-2 space-y-1.5 text-[12px]">
                  <p className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-cfo-muted">
                      <BsArrowUpRight size={11} className="text-cfo-green" aria-hidden /> Inflows (A/R)
                    </span>
                    <b className="tabular text-cfo-green">{moneyCompact(l.receivablesNgn, 'NGN', { code: false })}</b>
                  </p>
                  <p className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-cfo-muted">
                      <BsArrowDownRight size={11} className="text-cfo-red" aria-hidden /> Outflows (payables)
                    </span>
                    <b className="tabular text-cfo-red">{moneyCompact(l.payablesNgn, 'NGN', { code: false })}</b>
                  </p>
                </div>
                <p
                  className={`mt-2.5 border-t border-current/10 pt-2 text-[13.5px] font-bold tabular ${
                    netNegative ? 'text-cfo-red' : 'text-cfo-green'
                  }`}
                >
                  Net {netNegative ? '' : '+'}
                  {moneyCompact(l.netNgn, 'NGN', { code: false })}
                </p>
              </article>
            );
          })}
        </div>
      </section>

      {/* ---------------- Detail schedules ---------------- */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Corporate Payable Maturity Schedule</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">Investor / Sukuk obligations with contractual due dates.</p>
          </header>
          <div className="overflow-x-auto">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">Ref</th>
                  <th className="text-left">Creditor</th>
                  <th className="text-left">Due Date</th>
                  <th className="text-right">Days</th>
                  <th className="text-right">Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {data.payables.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-[12px] text-cfo-muted">
                      No open corporate payables.
                    </td>
                  </tr>
                )}
                {data.payables.map((p) => (
                  <tr key={p.ref}>
                    <td className="font-mono text-[10.5px] font-semibold">{p.ref}</td>
                    <td className="min-w-[140px] text-[12px]">{p.creditor}</td>
                    <td className="text-[11px] tabular">{p.dueDate ?? '—'}</td>
                    <td
                      className={`cfo-num ${
                        p.daysToDue !== null && p.daysToDue > 0
                          ? 'font-bold text-cfo-red'
                          : p.daysToDue !== null && p.daysToDue >= -30
                            ? 'font-bold text-cfo-orange'
                            : ''
                      }`}
                    >
                      {p.daysToDue ?? '—'}
                    </td>
                    <td className="cfo-num font-bold">{moneyNGN(p.outstandingNgn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Open Export Receivables by Aging</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Unpaid approved / completed POs, aged from the PO date to {data.asOf}.
            </p>
          </header>
          <div className="overflow-x-auto">
            <table className="cfo-table">
              <thead>
                <tr>
                  <th className="text-left">PO</th>
                  <th className="text-left">Customer</th>
                  <th className="text-left">PO Date</th>
                  <th className="text-left">Ccy</th>
                  <th className="text-right">Outstanding</th>
                  <th className="text-right">Age (d)</th>
                  <th className="text-right">NGN Value</th>
                </tr>
              </thead>
              <tbody>
                {data.receivables.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-6 text-center text-[12px] text-cfo-muted">
                      No open receivables — every approved PO is fully settled.
                    </td>
                  </tr>
                )}
                {data.receivables.map((r) => (
                  <tr key={r.poNumber}>
                    <td className="font-mono text-[10.5px] font-semibold">{r.poNumber}</td>
                    <td className="min-w-[130px] text-[12px]">{r.customerName}</td>
                    <td className="text-[11px] tabular">{r.poDate}</td>
                    <td className="text-[11px] font-semibold">{r.currency}</td>
                    <td className="cfo-num font-semibold">
                      {r.currency === 'USD' ? '$' : '₦'}
                      {withThousands(r.outstanding)}
                    </td>
                    <td className={`cfo-num ${r.ageDays > 90 ? 'font-bold text-cfo-red' : r.ageDays > 60 ? 'font-bold text-cfo-orange' : ''}`}>
                      {r.ageDays}
                    </td>
                    <td className="cfo-num font-bold">{moneyNGN(r.outstandingNgn)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ---------------- Imprest / petty cash ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
          <div className="flex items-center gap-2">
            <BsWallet2 size={13} className="text-cfo-orange" aria-hidden />
            <div>
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Imprest / Petty-Cash Float</h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Cash funded to custodians net of waste-sale repayments and returns to the office.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="cfo-pill cfo-pill-blue">Funded {moneyCompact(data.imprest.fundingNgn, 'NGN')}</span>
            <span className="cfo-pill cfo-pill-green">Repaid {moneyCompact(data.imprest.repaymentsNgn, 'NGN')}</span>
            <span className="cfo-pill cfo-pill-slate">Float {moneyCompact(data.imprest.netFloatNgn, 'NGN')}</span>
          </div>
        </header>
        <div className="overflow-x-auto">
          <table className="cfo-table">
            <thead>
              <tr>
                <th className="text-left">Account</th>
                <th className="text-left">Custodian</th>
                <th className="text-right">Float Ceiling</th>
                <th className="text-right">Cash Funded</th>
                <th className="text-right">Repayments / Returns</th>
                <th className="text-right">Balance In Hand</th>
              </tr>
            </thead>
            <tbody>
              {data.imprest.accounts.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-[12px] text-cfo-muted">
                    No imprest accounts registered.
                  </td>
                </tr>
              )}
              {data.imprest.accounts.map((a) => (
                <tr key={a.code}>
                  <td className="font-mono text-[11px] font-semibold">{a.code}</td>
                  <td className="text-[12px]">{a.custodian}</td>
                  <td className="cfo-num text-cfo-muted">{moneyNGN(a.floatCeilingNgn)}</td>
                  <td className="cfo-num">{moneyNGN(a.fundedNgn)}</td>
                  <td className="cfo-num">{moneyNGN(a.repaidNgn)}</td>
                  <td className="cfo-num font-bold">{moneyNGN(a.balanceNgn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="border-t border-cfo-line px-4 py-2 print:hidden">
          <Link href="/treasury/imprest" className="text-[11.5px] font-semibold text-cfo-blue hover:underline">
            Imprest ledger →
          </Link>
        </div>
      </section>

      {/* ---------------- Exceptions ---------------- */}
      <AccountingExceptionsGrid exceptions={exceptions} dense />

      <p className="text-[11px] text-cfo-muted">
        As of {data.asOf} · Closing FX ₦{data.fx.closing}/USD effective {data.fx.closingDate} · Burn = mean monthly
        APPROVED/PAID expense across DIRECT_FACTORY, EXPORT_LOGISTICS and ADMIN_OVERHEAD over the trailing six
        calendar months · Ratios use Decimal arithmetic rounded to 2 decimals.
      </p>
    </>
  );
}

// ---------------------------------------------------------------------------
//  Presentational helpers
// ---------------------------------------------------------------------------

function withThousands(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

/** `"12.34×"` → TRUE when the ratio is at least `threshold`. No float money risk. */
function isAtLeast(ratio: string, threshold: number): boolean {
  const num = Number.parseFloat(ratio.replace('×', ''));
  return Number.isFinite(num) && num >= threshold;
}

function RatioRow({ label, value, hint, good }: { label: string; value: string; hint: string; good: boolean }) {
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <dt className="text-[11px] font-bold uppercase tracking-wide text-cfo-muted">{label}</dt>
        <dd className={`text-[20px] font-bold tabular ${good ? 'text-cfo-green' : 'text-cfo-orange'}`}>{value}</dd>
      </div>
      <p className="mt-1 text-[10.5px] leading-snug text-cfo-muted">{hint}</p>
    </div>
  );
}

function WcRow({
  label,
  value,
  bold = false,
  negative = false,
  highlight = false,
}: {
  label: string;
  value: string;
  bold?: boolean;
  negative?: boolean;
  highlight?: boolean;
}) {
  return (
    <tr className={highlight ? 'bg-cfo-navy text-white' : undefined}>
      <td className={highlight ? 'font-bold text-white' : bold ? 'font-bold text-cfo-ink' : 'text-cfo-muted'}>
        {label}
        {negative ? <span className="ml-1 text-[10px] text-cfo-muted">(liability)</span> : null}
      </td>
      <td className={`cfo-num ${highlight ? 'font-bold text-white' : bold ? 'font-bold' : ''}`}>
        {moneyNGN(value)}
      </td>
    </tr>
  );
}
```

## `src/app/(dashboard)/reports/management/page.tsx`

```tsx
import type { Metadata } from 'next';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PeriodFilterBar from '@/components/cfo/PeriodFilterBar';
import PrintOrientation from './PrintOrientation';
import { requireFinanceOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { parseSeason, parseYear, resolvePeriod, yearOptions } from '@/lib/period';
import { getManagementReportData, type ManagementReportData } from '@/lib/queries/management-report';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Management Accounts Pack' };

/** `14523000.50` → `14,523,000.50` (no float arithmetic, sign preserved). */
function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

/** `14523000.50` → `₦14,523,000.50` × 1,000 (display only). */
function ngn000(value: string): string {
  return ngn(value);
}

const ROW_TONE: Record<string, string> = {
  PLUS: '',
  MINUS: '',
  SUBTOTAL: 'bg-cfo-surface-2 font-semibold',
  RESULT: 'bg-cfo-navy text-white font-bold',
};

/**
 * Management Accounts Pack — DIRECTOR / CFO only. A4 landscape.
 *
 *   §1  Multi-column monthly comparative IAS 2 income statement, each line
 *       with its % of revenue, plus period total column.
 *   §2  Unit economics per product (raw AVCO, clean unit cost, waste NRV).
 *   §3  OpEx by CostBucket (monthly) and by expense category.
 *   §4  Closing inventory position (RAW / CLEAN / WASTE kg and NGN value).
 */
export default async function ManagementReportPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string }>;
}) {
  await requireFinanceOrRedirect();
  const sp = await searchParams;
  const year = parseYear(sp.year);
  const season = parseSeason(sp.season);
  const period = resolvePeriod(season, year);
  const years = yearOptions(new Date().getUTCFullYear(), 2023);

  const result = await runQuery(() => getManagementReportData(period), 'ManagementReport');

  return (
    <div className="space-y-5 print:space-y-3">
      <PrintOrientation orientation="landscape" />
      <header className="report-header mb-2">
        <div className="report-company">
          <div className="report-logo-placeholder">PA</div>
          <div>
            <p className="report-company-name">Pluck Agro Allied Limited</p>
            <p className="report-doc-title">Management Accounts Pack — {period.label}</p>
            <p className="report-doc-meta">
              Period {period.start.toISOString().slice(0, 10)} to {period.lastDay.toISOString().slice(0, 10)} ·{' '}
              A4 Landscape · Asset-backed IAS 2 basis
            </p>
          </div>
        </div>
        <div className="report-generated">
          <p>Generated</p>
          <p className="font-semibold">{new Date().toISOString().slice(0, 10)}</p>
        </div>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Statutory & Board Reporting</p>
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">Management Accounts Pack</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
            {period.label} · Monthly comparative IAS 2 income statement with % of revenue, unit economics per
            product, and the full operating-expense analysis. Formatted for A4 landscape printing.
          </p>
        </div>
        <PeriodFilterBar year={year} season={season} years={years} />
      </div>

      {!result.ok ? (
        <FinancialFailSafe
          source="The Management Accounts Pack"
          detail={result.error}
          onRetryHref={`/reports/management?season=${season}&year=${year}`}
        />
      ) : (
        <ReportBody data={result.data} />
      )}
    </div>
  );
}

function ReportBody({ data }: { data: ManagementReportData }) {
  return (
    <>
      {/* ---------------- Header strip ---------------- */}
      <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none print:px-2 print:py-1">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-[11.5px]">
          <p>
            <span className="text-cfo-muted">Period</span>{' '}
            <b className="text-cfo-ink">
              {data.period.start} → {data.period.end}
            </b>
          </p>
          <p>
            <span className="text-cfo-muted">Reporting date</span>{' '}
            <b className="text-cfo-ink">{data.period.reportingDate}</b>
          </p>
          <p>
            <span className="text-cfo-muted">Closing FX</span>{' '}
            <b className="tabular text-cfo-ink">₦{data.fx.closing}/USD</b>{' '}
            <span className="text-cfo-muted">(eff. {data.fx.closingDate})</span>
          </p>
          <p>
            <span className="text-cfo-muted">Average FX</span>{' '}
            <b className="tabular text-cfo-ink">₦{data.fx.average}/USD</b>
          </p>
          <p>
            <span className="text-cfo-muted">Columns</span>{' '}
            <b className="text-cfo-ink">{data.months.length} month{data.months.length === 1 ? '' : 's'} + total</b>
          </p>
        </div>
      </section>

      {/* ---------------- §1 Monthly comparative IAS 2 IS ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">
            §1 · Monthly Comparative IAS 2 Income Statement
          </h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Amounts in NGN · each cell shows the amount with its percentage of that month&apos;s revenue beneath ·
            USD revenue translated at the period average rate ₦{data.fx.average}/USD
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 min-w-[220px] bg-cfo-surface-2 text-left print:static">Line Item</th>
                {data.months.map((m) => (
                  <th key={m.month} className="min-w-[92px] text-right">
                    {m.label}
                  </th>
                ))}
                <th className="min-w-[100px] border-l border-cfo-line bg-cfo-navy text-right text-white">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.isRows.map((r) => (
                <tr key={r.key} className={ROW_TONE[r.kind]}>
                  <td
                    className={`sticky left-0 z-10 bg-white print:static ${r.kind === 'RESULT' ? 'bg-cfo-navy font-bold text-white' : ''}`}
                  >
                    {r.label}
                  </td>
                  {r.values.map((v, i) => (
                    <td key={i} className="cfo-num whitespace-nowrap">
                      <div>{ngn(v.amountNgn)}</div>
                      <div className={`text-[9.5px] ${r.kind === 'RESULT' ? 'text-slate-300' : 'text-cfo-muted'}`}>
                        {v.pctOfRevenue}
                      </div>
                    </td>
                  ))}
                  <td className="cfo-num border-l border-cfo-line whitespace-nowrap font-bold">
                    <div>{ngn(r.totalNgn)}</div>
                    <div className={`text-[9.5px] ${r.kind === 'RESULT' ? 'text-slate-300' : 'text-cfo-muted'}`}>
                      {r.totalPctOfRevenue}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="grid grid-cols-2 gap-3 border-t border-cfo-line px-4 py-3 sm:grid-cols-4 print:grid-cols-4 print:px-2 print:py-1">
          <SummaryCell label="Period Revenue" value={moneyNGN(data.totals.revenueNgn)} />
          <SummaryCell label="Gross Margin" value={data.totals.grossMarginPct} tone={data.totals.grossProfitNgn.startsWith('-') ? 'red' : 'green'} />
          <SummaryCell label="Operating Profit" value={moneyNGN(data.totals.operatingProfitNgn)} tone={data.totals.operatingProfitNgn.startsWith('-') ? 'red' : 'green'} />
          <SummaryCell label="Net Margin" value={data.totals.netMarginPct} tone={data.totals.netProfitNgn.startsWith('-') ? 'red' : 'green'} />
        </div>
      </section>

      {/* ---------------- §2 Unit economics ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§2 · Unit Economics by Product</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Raw AVCO per kg → clean unit cost per kg (raw + allocated conversion − waste NRV credit) → COGS for the
            kg dispatched in the period. Clean unit cost is never clamped to the raw AVCO.
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <thead>
              <tr>
                <th className="text-left">Product</th>
                <th className="text-right">Raw AVCO / kg</th>
                <th className="text-right">Clean Unit Cost / kg</th>
                <th className="text-right">Waste NRV / kg</th>
                <th className="text-right">Clean Generated (kg)</th>
                <th className="text-right">Dispatched (kg)</th>
                <th className="text-right">COGS</th>
                <th className="text-right">Closing Clean Value</th>
              </tr>
            </thead>
            <tbody>
              {data.unitEconomics.map((u) => (
                <tr key={u.productId}>
                  <td className="text-[11.5px] font-semibold text-cfo-ink">
                    {u.productName}
                    <span className="ml-1.5 font-mono text-[9.5px] font-normal text-cfo-muted">{u.legacyCode}</span>
                  </td>
                  <td className="cfo-num">{moneyNGN(u.rawAvcoPerKg)}</td>
                  <td className="cfo-num font-semibold">{moneyNGN(u.cleanUnitCostPerKg)}</td>
                  <td className="cfo-num">{moneyNGN(u.wasteNrvPerKg)}</td>
                  <td className="cfo-num">{ngn(u.cleanGeneratedKg)}</td>
                  <td className="cfo-num">{ngn(u.dispatchedKg)}</td>
                  <td className="cfo-num font-bold">{moneyNGN(u.cogsNgn)}</td>
                  <td className="cfo-num">{moneyNGN(u.closingCleanValueNgn)}</td>
                </tr>
              ))}
              <tr className="bg-cfo-surface-2 font-bold">
                <td>Total</td>
                <td className="cfo-num text-cfo-muted">—</td>
                <td className="cfo-num">{data.unitTotals.cogsPerKg === '—' ? '—' : moneyNGN(data.unitTotals.cogsPerKg)}</td>
                <td className="cfo-num text-cfo-muted">—</td>
                <td className="cfo-num">—</td>
                <td className="cfo-num">{ngn(data.unitTotals.dispatchedKg)}</td>
                <td className="cfo-num">{moneyNGN(data.unitTotals.cogsNgn)}</td>
                <td className="cfo-num">—</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="border-t border-cfo-line px-4 py-1.5 text-[10px] text-cfo-muted print:px-2">
          Total clean unit cost shown in the total row is the weighted COGS per dispatched kg (total COGS ÷ total kg
          dispatched).
        </p>
      </section>

      {/* ---------------- §3 OpEx analysis ---------------- */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-2 print:grid-cols-2 print:gap-3">
        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§3a · Operating Expenses by Cost Bucket (monthly)</h3>
          </header>
          <div className="overflow-x-auto print:overflow-visible">
            <table className="cfo-table w-full text-[10.5px] print:text-[8.5px]">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 min-w-[170px] bg-cfo-surface-2 text-left print:static">Cost Bucket</th>
                  {data.months.map((m) => (
                    <th key={m.month} className="text-right">
                      {m.label}
                    </th>
                  ))}
                  <th className="text-right">Total</th>
                  <th className="text-right">Share</th>
                </tr>
              </thead>
              <tbody>
                {data.opexBuckets.map((b) => (
                  <tr key={b.bucket}>
                    <td className="sticky left-0 z-10 bg-white text-[11px] print:static">{b.label}</td>
                    {b.months.map((mm) => (
                      <td key={mm.month} className="cfo-num whitespace-nowrap text-[10px]">
                        {ngn000(mm.amountNgn)}
                      </td>
                    ))}
                    <td className="cfo-num whitespace-nowrap font-bold">{ngn000(b.totalNgn)}</td>
                    <td className="cfo-num">{b.shareOfOpex}</td>
                  </tr>
                ))}
                <tr className="bg-cfo-navy font-bold text-white">
                  <td>Total OpEx</td>
                  <td colSpan={data.months.length} className="cfo-num text-right text-slate-300">
                    —
                  </td>
                  <td className="cfo-num">{ngn000(data.opexTotalNgn)}</td>
                  <td className="cfo-num">100.0%</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§3b · Operating Expenses by Category</h3>
            <p className="mt-0.5 text-[10.5px] text-cfo-muted">
              Every APPROVED / PAID expense in the period, grouped by its category and snapshotted cost bucket.
            </p>
          </header>
          <div className="max-h-[420px] overflow-auto print:max-h-none print:overflow-visible">
            <table className="cfo-table w-full text-[11px] print:text-[9px]">
              <thead>
                <tr>
                  <th className="sticky top-0 bg-cfo-surface-2 text-left">Category</th>
                  <th className="sticky top-0 bg-cfo-surface-2 text-left">Cost Bucket</th>
                  <th className="sticky top-0 bg-cfo-surface-2 text-right">Amount</th>
                  <th className="sticky top-0 bg-cfo-surface-2 text-right">Share</th>
                </tr>
              </thead>
              <tbody>
                {data.opexCategories.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-[12px] text-cfo-muted">
                      No approved or paid expenses recorded in this period.
                    </td>
                  </tr>
                )}
                {data.opexCategories.map((c) => (
                  <tr key={c.categoryId}>
                    <td className="text-[11.5px] font-medium text-cfo-ink">{c.name}</td>
                    <td className="text-[10.5px] text-cfo-muted">{c.bucketLabel}</td>
                    <td className="cfo-num font-semibold">{moneyNGN(c.totalNgn)}</td>
                    <td className="cfo-num">{c.shareOfOpex}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      {/* ---------------- §4 Closing inventory ---------------- */}
      <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none print:px-2 print:py-1">
        <h3 className="mb-2 text-[13px] font-bold tracking-tight text-cfo-ink">§4 · Closing Inventory Position at {data.period.end}</h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 print:grid-cols-4">
          <MiniStat label="RAW closing" value={`${ngn(data.inventory.closingRawKg)} kg`} />
          <MiniStat label="CLEAN closing" value={`${ngn(data.inventory.closingCleanKg)} kg`} />
          <MiniStat label="WASTE closing" value={`${ngn(data.inventory.closingWasteKg)} kg`} />
          <MiniStat label="Carrying value (IAS 2)" value={moneyNGN(data.inventory.closingInventoryNgn)} bold />
        </div>
      </section>

      {/* ---------------- Exceptions ---------------- */}
      {data.exceptions.length > 0 && (
        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Control Exceptions Carried in This Pack</h3>
          </header>
          <ul className="divide-y divide-cfo-line px-4 py-1 text-[11px] print:px-2">
            {data.exceptions.map((e, i) => (
              <li key={`${e.code}-${i}`} className="flex items-start gap-2 py-1.5">
                <span className="cfo-pill cfo-pill-orange mt-0.5 shrink-0 font-mono text-[9px]">{e.code}</span>
                <span className="text-cfo-muted">{e.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-[10.5px] text-cfo-muted">
        Prepared on the strict IAS 2 asset-backed basis. No EBITDA, no adjusted earnings, no valuation multiples and
        no sensitivity tables are presented anywhere in this pack — the financial position is stated at verified
        carrying values only.
      </p>
    </>
  );
}

function SummaryCell({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: 'green' | 'red';
}) {
  const color = tone === 'red' ? 'text-cfo-red' : tone === 'green' ? 'text-cfo-green' : 'text-cfo-ink';
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{label}</p>
      <p className={`mt-0.5 text-[15px] font-bold tabular ${color}`}>{value}</p>
    </div>
  );
}

function MiniStat({ label, value, bold = false }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{label}</p>
      <p className={`mt-0.5 text-[14px] tabular ${bold ? 'font-bold text-cfo-ink' : 'text-cfo-ink'}`}>{value}</p>
    </div>
  );
}
```

## `src/app/(dashboard)/reports/management/PrintOrientation.tsx`

```tsx
'use client';

import { useEffect } from 'react';

/**
 * Marks `<body>` for the duration of the visit so the print stylesheet
 * applies the `report-landscape` named page (A4 landscape) to the
 * Management Accounts Pack only. The attribute is cleared on unmount so
 * portrait statements are unaffected.
 */
export default function PrintOrientation({ orientation }: { orientation: 'landscape' | 'portrait' }) {
  useEffect(() => {
    const body = document.body;
    const previous = body.getAttribute('data-print-orientation');
    body.setAttribute('data-print-orientation', orientation);
    return () => {
      if (previous === null) body.removeAttribute('data-print-orientation');
      else body.setAttribute('data-print-orientation', previous);
    };
  }, [orientation]);

  return null;
}
```

## `src/app/(dashboard)/reports/closing-year/page.tsx`

```tsx
import type { Metadata } from 'next';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import { requireFinanceOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { resolvePeriod } from '@/lib/period';
import { getClosingYearData, type ClosingYearData } from '@/lib/queries/closing-year';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Closing-Year Financial Pack' };

/** `14523000.50` → `14,523,000.50` (no float arithmetic, sign preserved). */
function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

/** `230173.000` kg → `230.173 MT` (display only — pure string shift on an exact decimal). */
function mtFromKg(kg: string): string {
  const d = kg.startsWith('-') ? kg.slice(1) : kg;
  const neg = kg.startsWith('-');
  const [intPart = '0', frac = '000'] = d.split('.');
  const paddedInt = intPart.padStart(4, '0');
  const intOut = paddedInt.slice(0, -3).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${intOut}.${paddedInt.slice(-3)}${frac.slice(0, 3)} MT`;
}


/**
 * Closing-Year Financial Pack — DIRECTOR / CFO only. A4 portrait.
 *
 *   §1  Annual Executive Summary: revenue/profit lines + asset-backed EV
 *       opening vs closing with the movement by balance-sheet component.
 *   §2  Inventory & IAS 2 roll-forward per product (RAW / CLEAN / WASTE kg),
 *       closing carrying values and the COGS build-up.
 *   §3  PPE schedule with cost, accumulated depreciation, impairment and NBV.
 *   §4  Year-end schedules: corporate payables, trade creditors, closing
 *       balance sheet summary and the Dual-Director / CFO sign-off blocks.
 */
export default async function ClosingYearPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}) {
  await requireFinanceOrRedirect();
  const sp = await searchParams;
  const parsed = Number.parseInt(sp.year ?? '', 10);
  const year = Number.isFinite(parsed) && parsed >= 2023 && parsed <= 2100 ? parsed : new Date().getUTCFullYear();
  const period = resolvePeriod('FULL_YEAR', year);

  const result = await runQuery(() => getClosingYearData(year, period), 'ClosingYear');

  return (
    <div className="space-y-5 print:space-y-3">
      <header className="report-header mb-2">
        <div className="report-company">
          <div className="report-logo-placeholder">PA</div>
          <div>
            <p className="report-company-name">Pluck Agro Allied Limited</p>
            <p className="report-doc-title">Closing-Year Financial Pack — FY {year}</p>
            <p className="report-doc-meta">
              Year ended {period.lastDay.toISOString().slice(0, 10)} · A4 Portrait · Strict IAS 2 asset-backed basis
            </p>
          </div>
        </div>
        <div className="report-generated">
          <p>Generated</p>
          <p className="font-semibold">{new Date().toISOString().slice(0, 10)}</p>
        </div>
      </header>

      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Statutory & Board Reporting</p>
          <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">Closing-Year Financial Pack</h2>
          <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
            Financial year ending {period.lastDay.toISOString().slice(0, 10)}. Annual executive summary with the
            asset-backed Enterprise Value opening vs closing, IAS 2 inventory roll-forward, PPE schedule,
            year-end creditor schedules and the dual sign-off blocks — formatted for A4 portrait printing.
          </p>
        </div>
        <div className="flex items-center gap-2 print:hidden">
          <YearPicker year={year} />
          <PrintButton />
        </div>
      </div>

      {!result.ok ? (
        <FinancialFailSafe source="The Closing-Year Financial Pack" detail={result.error} onRetryHref={`/reports/closing-year?year=${year}`} />
      ) : (
        <ClosingBody data={result.data} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
//  Small client-free controls (plain links — the year picker is a native form)
// ---------------------------------------------------------------------------

function YearPicker({ year }: { year: number }) {
  const years: number[] = [];
  for (let y = Math.max(2023, year - 5); y <= Math.min(new Date().getUTCFullYear(), year + 1); y += 1) years.push(y);
  return (
    <form method="get" action="/reports/closing-year" className="flex items-center gap-1.5">
      <select
        name="year"
        defaultValue={String(year)}
        aria-label="Financial year"
        className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[12px] font-semibold text-cfo-ink focus:border-cfo-navy focus:outline-none"
      >
        {years.map((y) => (
          <option key={y} value={y}>
            FY {y}
          </option>
        ))}
      </select>
      <button
        type="submit"
        className="rounded-lg bg-cfo-navy px-3 py-1.5 text-[12px] font-bold text-white transition hover:opacity-90"
      >
        Open
      </button>
    </form>
  );
}

function PrintButton() {
  // Server component can't call window.print — render a link to the print
  // portal route which triggers the browser dialog on load.
  return (
    <a
      href="/reports/closing-year/print"
      target="_blank"
      rel="noopener noreferrer"
      className="rounded-lg border border-cfo-line bg-white px-3 py-1.5 text-[12px] font-bold text-cfo-ink transition hover:border-cfo-navy"
    >
      Print / Save PDF
    </a>
  );
}

// ---------------------------------------------------------------------------
//  Body
// ---------------------------------------------------------------------------

function ClosingBody({ data }: { data: ClosingYearData }) {
  const exec = data.executive;
  const inv = data.inventory;
  const ppe = data.ppe;
  const sched = data.schedules;

  return (
    <>
      {/* ---------------- Header strip ---------------- */}
      <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none print:px-2 print:py-1">
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 text-[11.5px]">
          <p>
            <span className="text-cfo-muted">Financial year</span>{' '}
            <b className="text-cfo-ink">
              {data.period.start} → {data.period.end}
            </b>
          </p>
          <p>
            <span className="text-cfo-muted">Reporting date</span>{' '}
            <b className="text-cfo-ink">{data.period.reportingDate}</b>
          </p>
          <p>
            <span className="text-cfo-muted">Closing FX</span>{' '}
            <b className="tabular text-cfo-ink">₦{data.fx.closing}/USD</b>{' '}
            <span className="text-cfo-muted">(eff. {data.fx.closingDate})</span>
          </p>
          <p>
            <span className="text-cfo-muted">Average FX</span>{' '}
            <b className="tabular text-cfo-ink">₦{data.fx.average}/USD</b>
          </p>
        </div>
      </section>

      {/* ---------------- §1 Executive summary ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§1 · Annual Executive Summary</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Full-year results on the strict IAS 2 basis, and the asset-backed Enterprise Value measured at{' '}
            {data.fx.openingDate} (opening) against {data.period.reportingDate} (closing).
          </p>
        </header>

        <div className="grid grid-cols-2 gap-3 border-b border-cfo-line p-4 sm:grid-cols-4 print:grid-cols-4 print:gap-2 print:p-2">
          <ExecStat label="Net Export Revenue" value={moneyNGN(exec.revenueNgn)} />
          <ExecStat label="Gross Profit" value={moneyNGN(exec.grossProfitNgn)} tone={exec.grossProfitNgn.startsWith('-') ? 'red' : 'green'} />
          <ExecStat label="Operating Profit" value={moneyNGN(exec.operatingProfitNgn)} tone={exec.operatingProfitNgn.startsWith('-') ? 'red' : 'green'} />
          <ExecStat label="Net Profit" value={moneyNGN(exec.netProfitNgn)} tone={exec.netProfitNgn.startsWith('-') ? 'red' : 'green'} />
        </div>

        <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-3 print:grid-cols-3 print:gap-2 print:p-2">
          <article
            className="rounded-[14px] p-4 text-white print:rounded-none print:border print:border-gray-900 print:p-2"
            style={{ background: 'linear-gradient(135deg, #0b1220, #152238)' }}
          >
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Enterprise Value — Opening</p>
            <p className="mt-1.5 text-[18px] font-bold tabular text-white">{moneyNGN(exec.openingEvNgn)}</p>
            <p className="mt-2 border-t border-white/10 pt-1.5 text-[10.5px] text-slate-400">
              At {data.fx.openingDate} · Assets {moneyNGN(exec.openingTotalAssetsNgn)} − Liabilities{' '}
              {moneyNGN(exec.openingTotalLiabilitiesNgn)}
            </p>
          </article>
          <article
            className="rounded-[14px] p-4 text-white print:rounded-none print:border print:border-gray-900 print:p-2"
            style={{ background: 'linear-gradient(135deg, #0b1220, #152238)' }}
          >
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Enterprise Value — Closing</p>
            <p className={`mt-1.5 text-[18px] font-bold tabular ${exec.closingEvNgn.startsWith('-') ? 'text-rose-300' : 'text-white'}`}>
              {moneyNGN(exec.closingEvNgn)}
            </p>
            <p className="mt-2 border-t border-white/10 pt-1.5 text-[10.5px] text-slate-400">
              At {data.period.reportingDate} · Assets {moneyNGN(exec.closingTotalAssetsNgn)} − Liabilities{' '}
              {moneyNGN(exec.closingTotalLiabilitiesNgn)}
            </p>
          </article>
          <article
            className={`rounded-[14px] border p-4 print:rounded-none print:border-gray-900 print:p-2 ${
              exec.movementNgn.startsWith('-') ? 'border-cfo-red/40 bg-cfo-red-soft' : 'border-cfo-green/30 bg-cfo-green-soft'
            }`}
          >
            <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">Movement FY {data.year}</p>
            <p className={`mt-1.5 text-[18px] font-bold tabular ${exec.movementNgn.startsWith('-') ? 'text-cfo-red' : 'text-cfo-green'}`}>
              {moneyNGN(exec.movementNgn)}
            </p>
            <p className="mt-2 border-t border-current/10 pt-1.5 text-[10.5px] text-cfo-muted">
              Bridge {exec.bridgeTies ? 'ties out' : `residual ${moneyNGN(exec.bridgeResidualNgn)}`} · Closing EV =
              Assets − Liabilities to the kobo
            </p>
          </article>
        </div>

        <div className="overflow-x-auto border-t border-cfo-line print:overflow-visible">
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <thead>
              <tr>
                <th className="text-left">Balance-sheet component</th>
                <th className="text-right">Opening ({data.fx.openingDate})</th>
                <th className="text-right">Closing ({data.period.reportingDate})</th>
                <th className="text-right">Movement</th>
              </tr>
            </thead>
            <tbody>
              {exec.components.map((c) => (
                <tr key={c.label}>
                  <td className="text-[11.5px]">
                    {c.label}
                    {c.kind === 'LIABILITY' ? (
                      <span className="ml-1.5 rounded bg-cfo-surface-2 px-1.5 py-0.5 text-[9px] font-semibold text-cfo-muted">
                        deduction
                      </span>
                    ) : null}
                  </td>
                  <td className="cfo-num">{ngn(c.openingNgn)}</td>
                  <td className="cfo-num font-semibold">{ngn(c.closingNgn)}</td>
                  <td className={`cfo-num font-bold ${c.movementNgn.startsWith('-') ? 'text-cfo-red' : 'text-cfo-green'}`}>
                    {ngn(c.movementNgn)}
                  </td>
                </tr>
              ))}
              <tr className="bg-cfo-navy font-bold text-white">
                <td>Net Asset-Backed Enterprise Value</td>
                <td className="cfo-num">{ngn(exec.openingEvNgn)}</td>
                <td className="cfo-num">{ngn(exec.closingEvNgn)}</td>
                <td className="cfo-num">{ngn(exec.movementNgn)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className="border-t border-cfo-line px-4 py-1.5 text-[10px] text-cfo-muted print:px-2">
          Opening balances are measured from pre-year-date data and translated at the closing FX basis for a
          like-for-like comparison. Liability movements are shown as the change in the obligation (a positive number
          reduces Enterprise Value).
        </p>
      </section>

      {/* ---------------- §2 Inventory & IAS 2 roll-forward ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§2 · Inventory &amp; IAS 2 Roll-Forward</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Opening + inflows − outflows ± adjustments = closing, per stage and per product. KG at gram precision;
            MT = KG ÷ 1,000.
          </p>
        </header>

        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[10px] print:text-[8px]">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 bg-cfo-surface-2 text-left print:static">Product</th>
                <th className="text-left">Stage</th>
                <th className="text-right">Opening</th>
                <th className="text-right">Inflow</th>
                <th className="text-right">Outflow</th>
                <th className="text-right">Adjustment</th>
                <th className="text-right">Closing</th>
                <th className="text-right">Closing MT</th>
                <th className="text-right">Carrying Value</th>
              </tr>
            </thead>
            <tbody>
              {inv.rows.map((r) => (
                <InventoryTriplet key={r.productId} row={r} />
              ))}
              <tr className="bg-cfo-navy font-bold text-white">
                <td>Total</td>
                <td>ALL</td>
                <td className="cfo-num">{ngn(inv.totals.rawOpeningKg)}</td>
                <td className="cfo-num text-slate-300">—</td>
                <td className="cfo-num text-slate-300">—</td>
                <td className="cfo-num text-slate-300">—</td>
                <td className="cfo-num">{ngn(inv.totals.rawClosingKg)}</td>
                <td className="cfo-num">{mtFromKg(inv.totals.rawClosingKg)}</td>
                <td className="cfo-num">{ngn(inv.totals.closingValueNgn)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-2 gap-3 border-t border-cfo-line p-4 sm:grid-cols-4 print:grid-cols-4 print:gap-2 print:p-2">
          <MiniStat label="RAW closing value" value={moneyNGN(inv.totals.rawClosingValueNgn)} />
          <MiniStat label="CLEAN closing value" value={moneyNGN(inv.totals.cleanClosingValueNgn)} />
          <MiniStat label="WASTE closing value" value={moneyNGN(inv.totals.wasteClosingValueNgn)} />
          <MiniStat label="Total inventory (IAS 2)" value={moneyNGN(inv.totals.closingValueNgn)} bold />
        </div>

        <div className="border-t border-cfo-line p-4 print:p-2">
          <h4 className="mb-2 text-[11.5px] font-bold tracking-tight text-cfo-ink">
            Period COGS build-up (dispatched {ngn(inv.cogsBuild.dispatchedKg)} kg · avg ₦
            {ngn(inv.cogsBuild.avgUnitCostPerKg)}/kg)
          </h4>
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <tbody>
              <tr>
                <td>Raw cost of material consumed (allocated to dispatched kg)</td>
                <td className="cfo-num">{ngn(inv.cogsBuild.rawCostNgn)}</td>
              </tr>
              <tr>
                <td>+ Direct factory conversion (allocated)</td>
                <td className="cfo-num">{ngn(inv.cogsBuild.conversionNgn)}</td>
              </tr>
              <tr>
                <td>− Waste NRV credit (allocated)</td>
                <td className="cfo-num">{ngn(inv.cogsBuild.wasteNrvCreditNgn)}</td>
              </tr>
              <tr className="bg-cfo-surface-2 font-bold">
                <td>= Cost of Sales recognised in the income statement</td>
                <td className="cfo-num">{ngn(inv.cogsBuild.cogsNgn)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------------- §3 PPE schedule ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§3 · Property, Plant &amp; Equipment Schedule</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            {ppe.totals.count} active asset{ppe.totals.count === 1 ? '' : 's'} carried at net book value as of{' '}
            {data.period.reportingDate}.
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[10.5px] print:text-[8.5px]">
            <thead>
              <tr>
                <th className="text-left">Asset</th>
                <th className="text-left">Category</th>
                <th className="text-left">Acquired</th>
                <th className="text-right">Acquisition Cost</th>
                <th className="text-right">Accum. Depreciation</th>
                <th className="text-right">Impairment</th>
                <th className="text-right">Net Book Value</th>
                <th className="text-right">Life (mo)</th>
                <th className="text-left">Status</th>
              </tr>
            </thead>
            <tbody>
              {ppe.rows.map((a) => (
                <tr key={a.assetCode} className={a.status === 'DISPOSED' ? 'text-cfo-muted line-through' : undefined}>
                  <td className="text-[11px] font-semibold text-cfo-ink">
                    {a.assetName}
                    <span className="ml-1.5 font-mono text-[9px] font-normal text-cfo-muted">{a.assetCode}</span>
                  </td>
                  <td className="text-[10.5px]">{a.category}</td>
                  <td className="text-[10.5px] tabular">{a.purchaseDate}</td>
                  <td className="cfo-num">{ngn(a.acquisitionCostNgn)}</td>
                  <td className="cfo-num">{ngn(a.accumulatedDepreciationNgn)}</td>
                  <td className="cfo-num">{ngn(a.impairmentNgn)}</td>
                  <td className="cfo-num font-bold">{ngn(a.netBookValueNgn)}</td>
                  <td className="cfo-num">{a.usefulLifeMonths ?? '—'}</td>
                  <td className="text-[9.5px] font-semibold">
                    <span
                      className={`rounded px-1.5 py-0.5 ${
                        a.status === 'ACTIVE'
                          ? 'bg-cfo-green-soft text-cfo-green'
                          : a.status === 'DISPOSED'
                            ? 'bg-cfo-surface-2 text-cfo-muted'
                            : 'bg-cfo-orange-soft text-cfo-orange'
                      }`}
                    >
                      {a.status.replaceAll('_', ' ')}
                    </span>
                  </td>
                </tr>
              ))}
              <tr className="bg-cfo-navy font-bold text-white">
                <td colSpan={3}>Total active assets</td>
                <td className="cfo-num">{ngn(ppe.totals.acquisitionCostNgn)}</td>
                <td className="cfo-num">{ngn(ppe.totals.accumulatedDepreciationNgn)}</td>
                <td className="cfo-num">{ngn(ppe.totals.impairmentNgn)}</td>
                <td className="cfo-num">{ngn(ppe.totals.netBookValueNgn)}</td>
                <td className="cfo-num text-slate-300">—</td>
                <td className="text-slate-300">{ppe.totals.count} assets</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------------- §4 Year-end schedules ---------------- */}
      <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§4a · Corporate Payables Schedule</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Investor / corporate obligations at {data.period.reportingDate}: total obligation, settlements to date and
            the open balance with its due date and overdue status.
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[10.5px] print:text-[8.5px]">
            <thead>
              <tr>
                <th className="text-left">Ref</th>
                <th className="text-left">Creditor</th>
                <th className="text-right">Principal</th>
                <th className="text-right">Markup</th>
                <th className="text-right">Total Obligation</th>
                <th className="text-right">Settled</th>
                <th className="text-right">Outstanding</th>
                <th className="text-left">Due Date</th>
                <th className="text-right">Days Past Due</th>
              </tr>
            </thead>
            <tbody>
              {sched.corporatePayables.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-6 text-center text-[12px] text-cfo-muted">
                    No corporate payables on record at the reporting date.
                  </td>
                </tr>
              )}
              {sched.corporatePayables.map((p) => (
                <tr key={p.payableRef}>
                  <td className="font-mono text-[9.5px] font-semibold">{p.payableRef}</td>
                  <td className="text-[11px]">
                    {p.creditorName}
                    {p.overdue ? (
                      <span className="ml-1.5 rounded bg-cfo-red-soft px-1.5 py-0.5 text-[8.5px] font-bold text-cfo-red">
                        OVERDUE
                      </span>
                    ) : null}
                  </td>
                  <td className="cfo-num">{ngn(p.principalNgn)}</td>
                  <td className="cfo-num">{ngn(p.markupNgn)}</td>
                  <td className="cfo-num">{ngn(p.totalObligationNgn)}</td>
                  <td className="cfo-num">{ngn(p.settledNgn)}</td>
                  <td className="cfo-num font-bold">{ngn(p.outstandingNgn)}</td>
                  <td className="text-[10.5px] tabular">{p.dueDate ?? '—'}</td>
                  <td className={`cfo-num ${p.overdue ? 'font-bold text-cfo-red' : ''}`}>
                    {p.daysPastDue > 0 ? p.daysPastDue : '—'}
                  </td>
                </tr>
              ))}
              <tr className="bg-cfo-surface-2 font-bold">
                <td colSpan={6}>Total outstanding</td>
                <td className="cfo-num">{ngn(sched.corporatePayablesTotalNgn)}</td>
                <td colSpan={2} className="text-[10.5px] font-semibold text-cfo-red">
                  Overdue {ngn(sched.corporatePayablesOverdueNgn)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <header className="border-t border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§4b · Trade Creditors &amp; Supplier Ledger</h3>
          <p className="mt-0.5 text-[10.5px] text-cfo-muted">
            Approved deliveries not yet covered by supplier funding, per supplier. Prepaid advances are current
            assets and shown for completeness.
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[10.5px] print:text-[8.5px]">
            <thead>
              <tr>
                <th className="text-left">Supplier</th>
                <th className="text-right">Total Delivered</th>
                <th className="text-right">Prepaid Advance</th>
                <th className="text-right">Trade Creditor</th>
              </tr>
            </thead>
            <tbody>
              {sched.tradeCreditors.map((s) => (
                <tr key={s.supplierId}>
                  <td className="text-[11px] font-semibold text-cfo-ink">
                    {s.name}
                    <span className="ml-1.5 font-mono text-[9px] font-normal text-cfo-muted">{s.legacyCode}</span>
                  </td>
                  <td className="cfo-num">{ngn(s.totalDeliveredNgn)}</td>
                  <td className="cfo-num">{ngn(s.prepaidAdvanceNgn)}</td>
                  <td className="cfo-num font-bold">{ngn(s.tradeCreditorNgn)}</td>
                </tr>
              ))}
              <tr className="bg-cfo-surface-2 font-bold">
                <td>Total</td>
                <td className="cfo-num text-cfo-muted">—</td>
                <td className="cfo-num">{ngn(sched.supplierAdvancesTotalNgn)}</td>
                <td className="cfo-num">{ngn(sched.tradeCreditorsTotalNgn)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <header className="border-t border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">§4c · Closing Balance Sheet Summary</h3>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table w-full text-[11px] print:text-[9px]">
            <tbody>
              {sched.balanceSheet.map((line, i) => (
                <tr
                  key={`${line.label}-${i}`}
                  className={
                    line.kind === 'SUBTOTAL'
                      ? i === sched.balanceSheet.length - 1
                        ? 'bg-cfo-navy font-bold text-white'
                        : 'bg-cfo-surface-2 font-semibold'
                      : undefined
                  }
                >
                  <td className={line.kind === 'LIABILITY' ? 'pl-5' : undefined}>{line.label}</td>
                  <td className="cfo-num">{ngn(line.amountNgn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* ---------------- Exceptions ---------------- */}
      {data.exceptions.length > 0 && (
        <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
          <header className="border-b border-cfo-line px-4 py-2.5 print:px-2 print:py-1">
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Control Exceptions Carried in This Pack</h3>
          </header>
          <ul className="divide-y divide-cfo-line px-4 py-1 text-[11px] print:px-2">
            {data.exceptions.map((e, i) => (
              <li key={`${e.code}-${i}`} className="flex items-start gap-2 py-1.5">
                <span className="cfo-pill cfo-pill-orange mt-0.5 shrink-0 font-mono text-[9px]">{e.code}</span>
                <span className="text-cfo-muted">{e.message}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* ---------------- Sign-off ---------------- */}
      <section className="cfo-signature-row grid grid-cols-1 gap-6 sm:grid-cols-3 print:mt-8">
        <div>
          <p className="text-[11px] font-bold text-cfo-ink">Director 1 — Signature &amp; Date</p>
          <p className="mt-4 border-t border-cfo-ink pt-1 text-[10px] text-cfo-muted">Name / Designation</p>
        </div>
        <div>
          <p className="text-[11px] font-bold text-cfo-ink">Director 2 — Signature &amp; Date</p>
          <p className="mt-4 border-t border-cfo-ink pt-1 text-[10px] text-cfo-muted">Name / Designation</p>
        </div>
        <div>
          <p className="text-[11px] font-bold text-cfo-ink">Chief Financial Officer — Signature &amp; Date</p>
          <p className="mt-4 border-t border-cfo-ink pt-1 text-[10px] text-cfo-muted">Name / Designation</p>
        </div>
      </section>

      <p className="text-[10.5px] text-cfo-muted">
        Prepared on the strict IAS 2 asset-backed basis. No EBITDA, no adjusted earnings, no valuation multiples and
        no sensitivity tables are presented anywhere in this pack — the financial position is stated at verified
        carrying values only. Figures are exact decimal strings rounded to the kobo at the point of display.
      </p>
    </>
  );
}

// ---------------------------------------------------------------------------
//  Sub-components
// ---------------------------------------------------------------------------

function InventoryTriplet({ row }: { row: ClosingYearData['inventory']['rows'][number] }) {
  const stages = [
    {
      key: 'RAW',
      opening: row.rawOpeningKg,
      inflow: row.rawPurchasedKg,
      outflow: row.rawUsedKg,
      adjustment: row.rawAdjustmentKg,
      closing: row.rawClosingKg,
      value: row.rawClosingValueNgn,
    },
    {
      key: 'CLEAN',
      opening: row.cleanOpeningKg,
      inflow: addStrings(row.cleanGeneratedKg, row.cleanTransferNetKg),
      outflow: row.cleanDispatchedKg,
      adjustment: row.cleanAdjustmentKg,
      closing: row.cleanClosingKg,
      value: row.cleanClosingValueNgn,
    },
    {
      key: 'WASTE',
      opening: row.wasteOpeningKg,
      inflow: row.wasteGeneratedKg,
      outflow: row.wasteSoldKg,
      adjustment: row.wasteAdjustmentKg,
      closing: row.wasteClosingKg,
      value: row.wasteClosingValueNgn,
    },
  ];

  return (
    <>
      {stages.map((s, i) => (
        <tr key={`${row.productId}-${s.key}`} className={i === 0 ? 'border-t-2 border-cfo-line' : undefined}>
          <td className="sticky left-0 z-10 bg-white print:static">
            {i === 0 ? (
              <>
                <span className="text-[11px] font-bold text-cfo-ink">{row.productName}</span>
                <span className="ml-1.5 font-mono text-[9px] text-cfo-muted">{row.legacyCode}</span>
              </>
            ) : (
              <span className="text-[9.5px] text-cfo-muted">&nbsp;</span>
            )}
          </td>
          <td className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{s.key}</td>
          <td className="cfo-num">{ngn(s.opening)}</td>
          <td className="cfo-num">{ngn(s.inflow)}</td>
          <td className="cfo-num">{ngn(s.outflow)}</td>
          <td className="cfo-num">{ngn(s.adjustment)}</td>
          <td className={`cfo-num font-semibold ${s.closing.startsWith('-') ? 'text-cfo-red' : ''}`}>{ngn(s.closing)}</td>
          <td className="cfo-num text-[10px]">{mtFromKg(s.closing)}</td>
          <td className="cfo-num">{ngn(s.value)}</td>
        </tr>
      ))}
    </>
  );
}

/** Exact decimal-string addition for display of composite inflow (never float). */
function addStrings(a: string, b: string): string {
  const negA = a.startsWith('-');
  const negB = b.startsWith('-');
  const [ai = '0', af = '000'] = (negA ? a.slice(1) : a).split('.');
  const [bi = '0', bf = '000'] = (negB ? b.slice(1) : b).split('.');
  const scale = 1000;
  const toInt = (i: string, f: string, neg: boolean): bigint => {
    const v = BigInt(i || '0') * BigInt(scale) + BigInt(f.padEnd(3, '0').slice(0, 3));
    return neg ? -v : v;
  };
  const total = toInt(ai, af, negA) + toInt(bi, bf, negB);
  const neg = total < BigInt(0);
  const abs = neg ? -total : total;
  const intPart = abs / BigInt(scale);
  const frac = (abs % BigInt(scale)).toString().padStart(3, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${frac}`;
}

function ExecStat({ label, value, tone }: { label: string; value: string; tone?: 'green' | 'red' }) {
  const color = tone === 'red' ? 'text-cfo-red' : tone === 'green' ? 'text-cfo-green' : 'text-cfo-ink';
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2 print:rounded-none print:border-gray-900">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{label}</p>
      <p className={`mt-0.5 text-[15px] font-bold tabular ${color}`}>{value}</p>
    </div>
  );
}

function MiniStat({ label, value, bold = false }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="rounded-xl border border-cfo-line bg-cfo-surface-2 px-3 py-2 print:rounded-none print:border-gray-900">
      <p className="text-[9.5px] font-bold uppercase tracking-wide text-cfo-muted">{label}</p>
      <p className={`mt-0.5 text-[14px] tabular ${bold ? 'font-bold text-cfo-ink' : 'text-cfo-ink'}`}>{value}</p>
    </div>
  );
}
```

## `src/app/(dashboard)/profile/page.tsx`

```tsx
import type { Metadata } from 'next';
import { BsExclamationTriangle, BsPersonBadge, BsShieldLock } from 'react-icons/bs';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import FormShell from '@/components/forms/FormShell';
import { Field, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { updateProfileAction, changePasswordAction } from '@/actions/auth-actions';
import { requireSessionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { ROLE_LABEL } from '@/lib/rbac';

export const metadata: Metadata = { title: 'My Profile' };

/**
 * Profile — identity card, forced password-reset alert (`?forcePasswordReset=1`
 * from the route guard when `must_change_password` is set), contact update,
 * password rotation and the last 20 audit events recorded by this user.
 */
export default async function ProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ forcePasswordReset?: string }>;
}) {
  const session = await requireSessionOrRedirect();
  const sp = await searchParams;
  const forced = sp.forcePasswordReset === '1';

  const res = await runQuery(
    () =>
      db.user.findUnique({
        where: { id: session.userId },
        select: {
          staffCode: true,
          fullName: true,
          email: true,
          phone: true,
          role: true,
          mustChangePassword: true,
          createdAt: true,
        },
      }),
    'Profile',
  );

  const logsRes = await runQuery(
    () =>
      db.auditLog.findMany({
        where: { actorId: session.userId },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { id: true, action: true, entityType: true, entityId: true, createdAt: true, ipAddress: true },
      }),
    'ProfileAuditLogs',
  );

  const showForcedAlert = forced || (res.ok && res.data ? res.data.mustChangePassword : false);

  return (
    <div className="space-y-5">
      <header className="report-header mb-2">
        <div className="report-company">
          <div className="report-logo-placeholder">PA</div>
          <div>
            <p className="report-company-name">Pluck Agro Allied Limited</p>
            <p className="report-doc-title">User Profile — {session.fullName}</p>
          </div>
        </div>
      </header>

      <div className="min-w-0">
        <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-cfo-muted">Account</p>
        <h2 className="text-2xl font-bold tracking-tight text-cfo-ink">My Profile</h2>
        <p className="mt-1 max-w-3xl text-[13px] leading-relaxed text-cfo-muted">
          Your identity, contact details, password and the audit trail of your last 20 actions in the workspace.
        </p>
      </div>

      {showForcedAlert && (
        <div
          role="alert"
          className="cfo-card flex items-start gap-2.5 border-cfo-orange/40 bg-cfo-orange-soft px-4 py-3 text-[12px] leading-relaxed text-cfo-orange print-avoid-break"
        >
          <BsExclamationTriangle size={15} className="mt-0.5 shrink-0" aria-hidden />
          <div>
            <p className="font-bold">Password change required before continuing.</p>
            <p className="mt-0.5 font-medium">
              Your account was migrated from the legacy system and is still using a temporary credential. Set a new
              password below (minimum 8 characters with upper case, lower case and a number or symbol), then return
              to the workspace.
            </p>
          </div>
        </div>
      )}

      {!res.ok || !res.data ? (
        <FinancialFailSafe source="Your profile record" detail={res.ok ? 'User record not found.' : res.error} onRetryHref="/profile" />
      ) : (
        <>
          {/* ---------------- Identity card ---------------- */}
          <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <span
                  className="grid h-14 w-14 place-items-center rounded-2xl text-[18px] font-bold text-white"
                  style={{ background: 'linear-gradient(135deg, #0b1220, #152238)' }}
                  aria-hidden
                >
                  {initials(res.data.fullName)}
                </span>
                <div>
                  <p className="text-[17px] font-bold tracking-tight text-cfo-ink">{res.data.fullName}</p>
                  <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-cfo-muted">
                    <BsPersonBadge size={12} aria-hidden />
                    <b className="font-semibold text-cfo-ink">{ROLE_LABEL[res.data.role]}</b>
                    <span aria-hidden>·</span>
                    <span className="font-mono font-semibold">{res.data.staffCode}</span>
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-cfo-muted">{res.data.email}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`cfo-pill ${
                    res.data.mustChangePassword ? 'cfo-pill-orange' : 'cfo-pill-green'
                  }`}
                >
                  <BsShieldLock size={11} className="mr-1" aria-hidden />
                  {res.data.mustChangePassword ? 'Temporary password — rotation required' : 'Password policy satisfied'}
                </span>
              </div>
            </div>

            <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 border-t border-cfo-line pt-4 text-[12px] sm:grid-cols-4">
              <div>
                <dt className="cfo-kpi-label">Staff code</dt>
                <dd className="mt-1 font-mono font-bold text-cfo-ink">{res.data.staffCode}</dd>
              </div>
              <div>
                <dt className="cfo-kpi-label">Role</dt>
                <dd className="mt-1 font-bold text-cfo-ink">{ROLE_LABEL[res.data.role]}</dd>
              </div>
              <div>
                <dt className="cfo-kpi-label">Account created</dt>
                <dd className="mt-1 tabular font-semibold text-cfo-ink">{day(res.data.createdAt)}</dd>
              </div>
              <div>
                <dt className="cfo-kpi-label">Phone on file</dt>
                <dd className="mt-1 tabular font-semibold text-cfo-ink">{res.data.phone ?? '—'}</dd>
              </div>
            </dl>
          </section>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {/* ---------------- Contact details ---------------- */}
            <section className="cfo-card cfo-card-pad print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Contact Details</h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Your name, email and role are managed by an administrator. You may keep your phone number current
                here.
              </p>
              <FormShell action={updateProfileAction} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Full name">
                  <TextInput value={res.data.fullName} readOnly disabled />
                </Field>
                <Field label="Email">
                  <TextInput value={res.data.email} readOnly disabled />
                </Field>
                <Field label="Phone" hint="Shown on internal documents where your name appears.">
                  <TextInput name="phone" defaultValue={res.data.phone ?? ''} placeholder="+234 …" autoComplete="tel" />
                </Field>
                <div className="flex items-end">
                  <SubmitButton>Save Phone</SubmitButton>
                </div>
              </FormShell>
            </section>

            {/* ---------------- Password rotation ---------------- */}
            <section className="cfo-card cfo-card-pad border-cfo-navy/20 print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Change Password</h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Minimum 8 characters with at least one upper-case letter, one lower-case letter and one number or
                symbol. Changing your password also clears the temporary-credential flag.
              </p>
              <FormShell action={changePasswordAction} className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                <Field label="Current password">
                  <TextInput name="currentPassword" type="password" autoComplete="current-password" required />
                </Field>
                <Field label="New password">
                  <TextInput name="newPassword" type="password" minLength={8} autoComplete="new-password" required />
                </Field>
                <Field label="Confirm new password">
                  <TextInput name="confirmPassword" type="password" minLength={8} autoComplete="new-password" required />
                </Field>
                <div className="flex items-end sm:col-span-3">
                  <SubmitButton variant={res.data.mustChangePassword ? 'danger' : 'primary'}>
                    {res.data.mustChangePassword ? 'Set New Password' : 'Update Password'}
                  </SubmitButton>
                </div>
              </FormShell>
            </section>
          </div>

          {/* ---------------- Audit trail ---------------- */}
          <section className="cfo-card overflow-hidden print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none">
            <header className="border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
              <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Recent Activity — Last 20 Audit Events</h3>
              <p className="mt-0.5 text-[11px] text-cfo-muted">
                Every action you have taken in the workspace is recorded in the append-only audit log.
              </p>
            </header>
            {!logsRes.ok ? (
              <div className="p-4">
                <FinancialFailSafe source="Your audit trail" detail={logsRes.error} onRetryHref="/profile" />
              </div>
            ) : logsRes.data.length === 0 ? (
              <p className="px-4 py-6 text-center text-[12px] text-cfo-muted">
                No audit events recorded for your account yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="cfo-table w-full text-[11.5px] print:text-[9px]">
                  <thead>
                    <tr>
                      <th className="text-left">Timestamp</th>
                      <th className="text-left">Action</th>
                      <th className="text-left">Entity</th>
                      <th className="text-left">Entity ID</th>
                      <th className="text-left">IP</th>
                    </tr>
                  </thead>
                  <tbody>
                    {logsRes.data.map((l) => (
                      <tr key={l.id}>
                        <td className="whitespace-nowrap tabular text-cfo-muted">{stamp(l.createdAt)}</td>
                        <td>
                          <span className="cfo-pill cfo-pill-blue font-mono text-[9.5px]">{l.action}</span>
                        </td>
                        <td className="text-[11px] font-semibold text-cfo-ink">{l.entityType}</td>
                        <td className="max-w-[220px] truncate font-mono text-[10px] text-cfo-muted" title={l.entityId}>
                          {l.entityId}
                        </td>
                        <td className="font-mono text-[10px] text-cfo-muted">{l.ipAddress ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toUpperCase() || 'U';
}

function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function stamp(d: Date): string {
  return d.toISOString().replace('T', ' ').slice(0, 16);
}
```

## `src/app/(print)/reports/management/print/page.tsx`

```tsx
import type { Metadata } from 'next';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PrintToolbar from '@/components/ui/PrintToolbar';
import PrintOrientation from '@/app/(dashboard)/reports/management/PrintOrientation';
import { requirePermissionOrRedirect } from '@/lib/session';
import { parseSeason, parseYear, resolvePeriod } from '@/lib/period';
import { runQuery } from '@/lib/data-result';
import { getManagementReportData, type ManagementReportData } from '@/lib/queries/management-report';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Management Accounts Pack (Print)' };

function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

const ROW_TONE: Record<string, string> = {
  PLUS: '',
  MINUS: '',
  SUBTOTAL: 'bg-cfo-surface-2 font-semibold',
  RESULT: 'bg-cfo-navy text-white font-bold',
};

/**
 * Standalone A4-landscape printable Management Accounts Pack. Uses the same
 * Phase 3 `getManagementReportData` engine as the dashboard page, so the two
 * views tie to the kobo.
 */
export default async function ManagementPrintPage({
  searchParams,
}: {
  searchParams: Promise<{ season?: string; year?: string }>;
}) {
  await requirePermissionOrRedirect('reports.view');
  const sp = await searchParams;
  const year = parseYear(sp.year);
  const season = parseSeason(sp.season);
  const period = resolvePeriod(season, year);

  const res = await runQuery(() => getManagementReportData(period), 'ManagementPrint');

  return (
    <>
      <PrintOrientation orientation="landscape" />
      <PrintToolbar
        backHref={`/reports/management?season=${season}&year=${year}`}
        backLabel="Management Accounts"
        title={`Management Accounts Pack — ${period.label}`}
      />
      {!res.ok ? (
        <div className="p-8">
          <FinancialFailSafe source="The Management Accounts Pack" detail={res.error} onRetryHref={`/reports/management?season=${season}&year=${year}`} />
        </div>
      ) : (
        <ManagementPrintBody data={res.data} />
      )}
    </>
  );
}

function ManagementPrintBody({ data }: { data: ManagementReportData }) {
  return (
    <article className="cfo-card bg-white p-8 print:border-0 print:p-0 print:shadow-none">
      <header className="report-header mb-4">
        <div className="report-company">
          <div className="report-logo-placeholder">PA</div>
          <div>
            <p className="report-company-name">Pluck Agro Allied Limited</p>
            <p className="report-doc-title">Management Accounts Pack — {data.period.label}</p>
            <p className="report-doc-meta">
              Period {data.period.start} → {data.period.end} · A4 Landscape · Asset-backed IAS 2 basis
            </p>
          </div>
        </div>
        <div className="report-generated">
          <p>Generated</p>
          <p className="font-semibold">{new Date().toISOString().slice(0, 10)}</p>
        </div>
      </header>

      <section className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-y border-cfo-line py-1.5 text-[11px]">
        <p>
          <span className="text-cfo-muted">Reporting date</span> <b>{data.period.reportingDate}</b>
        </p>
        <p>
          <span className="text-cfo-muted">Closing FX</span> <b className="tabular">₦{data.fx.closing}/USD</b>
        </p>
        <p>
          <span className="text-cfo-muted">Average FX</span> <b className="tabular">₦{data.fx.average}/USD</b>
        </p>
        <p>
          <span className="text-cfo-muted">Months</span> <b>{data.months.length}</b>
        </p>
      </section>

      <h2 className="mb-1 text-[13px] font-bold text-cfo-navy">§1 · Monthly Comparative IAS 2 Income Statement</h2>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
        <thead>
          <tr>
            <th className="text-left">Line Item</th>
            {data.months.map((m) => (
              <th key={m.month} className="text-right">
                {m.label}
              </th>
            ))}
            <th className="text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {data.isRows.map((r) => (
            <tr key={r.key} className={ROW_TONE[r.kind]}>
              <td>{r.label}</td>
              {r.values.map((v, i) => (
                <td key={i} className="cfo-num whitespace-nowrap">
                  <div>{ngn(v.amountNgn)}</div>
                  <div className={`text-[8px] ${r.kind === 'RESULT' ? 'text-slate-300' : 'text-cfo-muted'}`}>
                    {v.pctOfRevenue}
                  </div>
                </td>
              ))}
              <td className="cfo-num whitespace-nowrap font-bold">
                <div>{ngn(r.totalNgn)}</div>
                <div className={`text-[8px] ${r.kind === 'RESULT' ? 'text-slate-300' : 'text-cfo-muted'}`}>
                  {r.totalPctOfRevenue}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="mt-2 grid grid-cols-4 gap-2 text-center">
        {[
          { l: 'Period Revenue', v: moneyNGN(data.totals.revenueNgn) },
          { l: 'Gross Margin', v: data.totals.grossMarginPct },
          { l: 'Operating Profit', v: moneyNGN(data.totals.operatingProfitNgn) },
          { l: 'Net Margin', v: data.totals.netMarginPct },
        ].map((k) => (
          <div key={k.l} className="rounded-lg border border-cfo-line p-2">
            <p className="text-[8.5px] font-bold uppercase tracking-wide text-cfo-muted">{k.l}</p>
            <p className="mt-0.5 text-[12px] font-bold tabular text-cfo-ink">{k.v}</p>
          </div>
        ))}
      </div>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§2 · Unit Economics by Product</h2>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
        <thead>
          <tr>
            <th className="text-left">Product</th>
            <th className="text-right">Raw AVCO / kg</th>
            <th className="text-right">Clean Unit Cost / kg</th>
            <th className="text-right">Waste NRV / kg</th>
            <th className="text-right">Clean Generated (kg)</th>
            <th className="text-right">Dispatched (kg)</th>
            <th className="text-right">COGS</th>
            <th className="text-right">Closing Clean Value</th>
          </tr>
        </thead>
        <tbody>
          {data.unitEconomics.map((u) => (
            <tr key={u.productId}>
              <td className="font-semibold">{u.productName}</td>
              <td className="cfo-num">{ngn(u.rawAvcoPerKg)}</td>
              <td className="cfo-num font-semibold">{ngn(u.cleanUnitCostPerKg)}</td>
              <td className="cfo-num">{ngn(u.wasteNrvPerKg)}</td>
              <td className="cfo-num">{ngn(u.cleanGeneratedKg)}</td>
              <td className="cfo-num">{ngn(u.dispatchedKg)}</td>
              <td className="cfo-num font-bold">{ngn(u.cogsNgn)}</td>
              <td className="cfo-num">{ngn(u.closingCleanValueNgn)}</td>
            </tr>
          ))}
          <tr className="bg-cfo-surface-2 font-bold">
            <td>Total</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">{data.unitTotals.cogsPerKg === '—' ? '—' : ngn(data.unitTotals.cogsPerKg)}</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">{ngn(data.unitTotals.dispatchedKg)}</td>
            <td className="cfo-num">{ngn(data.unitTotals.cogsNgn)}</td>
            <td className="cfo-num">—</td>
          </tr>
        </tbody>
      </table>

      <div className="mt-5 grid grid-cols-2 gap-4">
        <div>
          <h2 className="mb-1 text-[13px] font-bold text-cfo-navy">§3a · Operating Expenses by Cost Bucket</h2>
          <table className="cfo-table w-full text-[9px] print:text-[7.5px]">
            <thead>
              <tr>
                <th className="text-left">Bucket</th>
                {data.months.map((m) => (
                  <th key={m.month} className="text-right">
                    {m.label}
                  </th>
                ))}
                <th className="text-right">Total</th>
                <th className="text-right">Share</th>
              </tr>
            </thead>
            <tbody>
              {data.opexBuckets.map((b) => (
                <tr key={b.bucket}>
                  <td>{b.label.split(' (')[0]}</td>
                  {b.months.map((mm) => (
                    <td key={mm.month} className="cfo-num whitespace-nowrap">
                      {ngn(mm.amountNgn)}
                    </td>
                  ))}
                  <td className="cfo-num whitespace-nowrap font-bold">{ngn(b.totalNgn)}</td>
                  <td className="cfo-num">{b.shareOfOpex}</td>
                </tr>
              ))}
              <tr className="bg-cfo-navy font-bold text-white">
                <td>Total OpEx</td>
                <td colSpan={data.months.length} className="text-right text-slate-300">
                  —
                </td>
                <td className="cfo-num">{ngn(data.opexTotalNgn)}</td>
                <td className="cfo-num">100.0%</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div>
          <h2 className="mb-1 text-[13px] font-bold text-cfo-navy">§3b · Operating Expenses by Category</h2>
          <table className="cfo-table w-full text-[9px] print:text-[7.5px]">
            <thead>
              <tr>
                <th className="text-left">Category</th>
                <th className="text-left">Cost Bucket</th>
                <th className="text-right">Amount</th>
                <th className="text-right">Share</th>
              </tr>
            </thead>
            <tbody>
              {data.opexCategories.map((c) => (
                <tr key={c.categoryId}>
                  <td>{c.name}</td>
                  <td className="text-cfo-muted">{c.bucketLabel.split(' (')[0]}</td>
                  <td className="cfo-num">{ngn(c.totalNgn)}</td>
                  <td className="cfo-num">{c.shareOfOpex}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§4 · Closing Inventory Position at {data.period.end}</h2>
      <table className="cfo-table w-full text-[10px]">
        <tbody>
          <tr>
            <td>RAW closing</td>
            <td className="cfo-num">{ngn(data.inventory.closingRawKg)} kg</td>
          </tr>
          <tr>
            <td>CLEAN closing</td>
            <td className="cfo-num">{ngn(data.inventory.closingCleanKg)} kg</td>
          </tr>
          <tr>
            <td>WASTE closing</td>
            <td className="cfo-num">{ngn(data.inventory.closingWasteKg)} kg</td>
          </tr>
          <tr className="font-bold">
            <td>Carrying value (IAS 2)</td>
            <td className="cfo-num">{moneyNGN(data.inventory.closingInventoryNgn)}</td>
          </tr>
        </tbody>
      </table>

      {data.exceptions.length > 0 && (
        <>
          <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-red">Control Exceptions Carried in This Pack</h2>
          <ul className="text-[9.5px]">
            {data.exceptions.map((e, i) => (
              <li key={`${e.code}-${i}`} className="border-b border-cfo-line py-1">
                <b className="font-mono">{e.code}</b> — {e.message}
              </li>
            ))}
          </ul>
        </>
      )}

      <footer className="mt-6 border-t border-cfo-line pt-2 text-[9px] text-cfo-muted">
        Generated {new Date().toISOString().slice(0, 16).replace('T', ' ')} from the live ledger · Pluck Agro Allied
        Limited · Strict IAS 2 asset-backed basis — no EBITDA, no multiples, no sensitivity tables · All amounts NGN
        unless stated.
      </footer>
    </article>
  );
}
```

## `src/app/(print)/reports/closing-year/print/page.tsx`

```tsx
import type { Metadata } from 'next';

import FinancialFailSafe from '@/components/cfo/FinancialFailSafe';
import PrintToolbar from '@/components/ui/PrintToolbar';
import { requirePermissionOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { resolvePeriod } from '@/lib/period';
import { getClosingYearData, type ClosingYearData } from '@/lib/queries/closing-year';
import { moneyNGN } from '@/lib/money';

export const metadata: Metadata = { title: 'Closing-Year Financial Pack (Print)' };

function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  return `${negative ? '-' : ''}${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

function mtFromKg(kg: string): string {
  const neg = kg.startsWith('-');
  const d = neg ? kg.slice(1) : kg;
  const [intPart = '0', frac = '000'] = d.split('.');
  const paddedInt = intPart.padStart(4, '0');
  const intOut = paddedInt.slice(0, -3).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${intOut}.${paddedInt.slice(-3)}${frac.slice(0, 3)} MT`;
}

function addStrings(a: string, b: string): string {
  const negA = a.startsWith('-');
  const negB = b.startsWith('-');
  const [ai = '0', af = '000'] = (negA ? a.slice(1) : a).split('.');
  const [bi = '0', bf = '000'] = (negB ? b.slice(1) : b).split('.');
  const scale = BigInt(1000);
  const toInt = (i: string, f: string, neg: boolean): bigint => {
    const v = BigInt(i || '0') * scale + BigInt(f.padEnd(3, '0').slice(0, 3));
    return neg ? -v : v;
  };
  const total = toInt(ai, af, negA) + toInt(bi, bf, negB);
  const neg = total < BigInt(0);
  const abs = neg ? -total : total;
  const intPart = abs / scale;
  const frac = (abs % scale).toString().padStart(3, '0');
  return `${neg ? '-' : ''}${intPart.toString()}.${frac}`;
}

/**
 * Standalone A4-portrait printable Closing-Year Financial Pack built on the
 * Phase 3 `getClosingYearData` engine (same figures as the dashboard page).
 */
export default async function ClosingYearPrintPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>;
}) {
  await requirePermissionOrRedirect('reports.view');
  const sp = await searchParams;
  const parsed = Number.parseInt(sp.year ?? '', 10);
  const year = Number.isFinite(parsed) && parsed >= 2023 && parsed <= 2100 ? parsed : new Date().getUTCFullYear();
  const period = resolvePeriod('FULL_YEAR', year);

  const res = await runQuery(() => getClosingYearData(year, period), 'ClosingYearPrint');

  return (
    <>
      <PrintToolbar backHref={`/reports/closing-year?year=${year}`} backLabel="Closing-Year Pack" title={`Closing-Year Financial Pack — FY ${year}`} />
      {!res.ok ? (
        <div className="p-8">
          <FinancialFailSafe source="The Closing-Year Financial Pack" detail={res.error} onRetryHref={`/reports/closing-year?year=${year}`} />
        </div>
      ) : (
        <ClosingPrintBody data={res.data} />
      )}
    </>
  );
}

function ClosingPrintBody({ data }: { data: ClosingYearData }) {
  const exec = data.executive;
  const inv = data.inventory;
  const ppe = data.ppe;
  const sched = data.schedules;

  return (
    <article className="cfo-card bg-white p-8 print:border-0 print:p-0 print:shadow-none">
      <header className="report-header mb-4">
        <div className="report-company">
          <div className="report-logo-placeholder">PA</div>
          <div>
            <p className="report-company-name">Pluck Agro Allied Limited</p>
            <p className="report-doc-title">Closing-Year Financial Pack — FY {data.year}</p>
            <p className="report-doc-meta">
              Year ended {data.period.end === `${data.year + 1}-01-01` ? `${data.year}-12-31` : data.period.end} · A4
              Portrait · Strict IAS 2 asset-backed basis
            </p>
          </div>
        </div>
        <div className="report-generated">
          <p>Generated</p>
          <p className="font-semibold">{new Date().toISOString().slice(0, 10)}</p>
        </div>
      </header>

      <section className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-y border-cfo-line py-1.5 text-[10.5px]">
        <p>
          <span className="text-cfo-muted">Reporting date</span> <b>{data.period.reportingDate}</b>
        </p>
        <p>
          <span className="text-cfo-muted">Closing FX</span> <b className="tabular">₦{data.fx.closing}/USD</b>
        </p>
        <p>
          <span className="text-cfo-muted">Average FX</span> <b className="tabular">₦{data.fx.average}/USD</b>
        </p>
      </section>

      <h2 className="mb-1 text-[13px] font-bold text-cfo-navy">§1 · Annual Executive Summary</h2>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
        <tbody>
          <tr>
            <td>Net Export Revenue</td>
            <td className="cfo-num">{ngn(exec.revenueNgn)}</td>
          </tr>
          <tr>
            <td>Gross Profit</td>
            <td className="cfo-num">{ngn(exec.grossProfitNgn)}</td>
          </tr>
          <tr>
            <td>Operating Profit</td>
            <td className="cfo-num">{ngn(exec.operatingProfitNgn)}</td>
          </tr>
          <tr className="font-bold">
            <td>Net Profit</td>
            <td className="cfo-num">{ngn(exec.netProfitNgn)}</td>
          </tr>
        </tbody>
      </table>

      <table className="cfo-table mt-2 w-full text-[10px] print:text-[8px]">
        <thead>
          <tr>
            <th className="text-left">Balance-sheet component</th>
            <th className="text-right">Opening ({data.fx.openingDate})</th>
            <th className="text-right">Closing ({data.period.reportingDate})</th>
            <th className="text-right">Movement</th>
          </tr>
        </thead>
        <tbody>
          {exec.components.map((c) => (
            <tr key={c.label}>
              <td>
                {c.label}
                {c.kind === 'LIABILITY' ? ' (deduction)' : ''}
              </td>
              <td className="cfo-num">{ngn(c.openingNgn)}</td>
              <td className="cfo-num font-semibold">{ngn(c.closingNgn)}</td>
              <td className="cfo-num font-bold">{ngn(c.movementNgn)}</td>
            </tr>
          ))}
          <tr className="bg-cfo-navy font-bold text-white">
            <td>Net Asset-Backed Enterprise Value</td>
            <td className="cfo-num">{ngn(exec.openingEvNgn)}</td>
            <td className="cfo-num">{ngn(exec.closingEvNgn)}</td>
            <td className="cfo-num">{ngn(exec.movementNgn)}</td>
          </tr>
        </tbody>
      </table>
      <p className="mt-1 text-[9px] text-cfo-muted">
        EV Opening {moneyNGN(exec.openingEvNgn)} · EV Closing {moneyNGN(exec.closingEvNgn)} · Bridge{' '}
        {exec.bridgeTies ? 'ties out' : `residual ${moneyNGN(exec.bridgeResidualNgn)}`}
      </p>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§2 · Inventory &amp; IAS 2 Roll-Forward</h2>
      <table className="cfo-table w-full text-[8.5px] print:text-[7.5px]">
        <thead>
          <tr>
            <th className="text-left">Product</th>
            <th className="text-left">Stage</th>
            <th className="text-right">Opening</th>
            <th className="text-right">Inflow</th>
            <th className="text-right">Outflow</th>
            <th className="text-right">Adjustment</th>
            <th className="text-right">Closing</th>
            <th className="text-right">Closing MT</th>
            <th className="text-right">Carrying Value</th>
          </tr>
        </thead>
        <tbody>
          {inv.rows.map((r) => {
            const stages = [
              { key: 'RAW', opening: r.rawOpeningKg, inflow: r.rawPurchasedKg, outflow: r.rawUsedKg, adjustment: r.rawAdjustmentKg, closing: r.rawClosingKg, value: r.rawClosingValueNgn },
              { key: 'CLEAN', opening: r.cleanOpeningKg, inflow: addStrings(r.cleanGeneratedKg, r.cleanTransferNetKg), outflow: r.cleanDispatchedKg, adjustment: r.cleanAdjustmentKg, closing: r.cleanClosingKg, value: r.cleanClosingValueNgn },
              { key: 'WASTE', opening: r.wasteOpeningKg, inflow: r.wasteGeneratedKg, outflow: r.wasteSoldKg, adjustment: r.wasteAdjustmentKg, closing: r.wasteClosingKg, value: r.wasteClosingValueNgn },
            ];
            return stages.map((s, i) => (
              <tr key={`${r.productId}-${s.key}`}>
                <td>{i === 0 ? r.productName : ''}</td>
                <td className="font-bold">{s.key}</td>
                <td className="cfo-num">{ngn(s.opening)}</td>
                <td className="cfo-num">{ngn(s.inflow)}</td>
                <td className="cfo-num">{ngn(s.outflow)}</td>
                <td className="cfo-num">{ngn(s.adjustment)}</td>
                <td className="cfo-num font-semibold">{ngn(s.closing)}</td>
                <td className="cfo-num">{mtFromKg(s.closing)}</td>
                <td className="cfo-num">{ngn(s.value)}</td>
              </tr>
            ));
          })}
          <tr className="bg-cfo-navy font-bold text-white">
            <td colSpan={2}>Total</td>
            <td className="cfo-num">{ngn(inv.totals.rawOpeningKg)}</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">{ngn(inv.totals.rawClosingKg)}</td>
            <td className="cfo-num">{mtFromKg(inv.totals.rawClosingKg)}</td>
            <td className="cfo-num">{ngn(inv.totals.closingValueNgn)}</td>
          </tr>
        </tbody>
      </table>

      <table className="cfo-table mt-2 w-full text-[10px] print:text-[8px]">
        <tbody>
          <tr>
            <td>RAW closing value</td>
            <td className="cfo-num">{ngn(inv.totals.rawClosingValueNgn)}</td>
          </tr>
          <tr>
            <td>CLEAN closing value</td>
            <td className="cfo-num">{ngn(inv.totals.cleanClosingValueNgn)}</td>
          </tr>
          <tr>
            <td>WASTE closing value</td>
            <td className="cfo-num">{ngn(inv.totals.wasteClosingValueNgn)}</td>
          </tr>
          <tr className="font-bold">
            <td>Total inventory (IAS 2)</td>
            <td className="cfo-num">{ngn(inv.totals.closingValueNgn)}</td>
          </tr>
        </tbody>
      </table>

      <h3 className="mb-1 mt-3 text-[11px] font-bold text-cfo-navy">Period COGS build-up</h3>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
        <tbody>
          <tr>
            <td>Raw cost of material consumed (allocated to dispatched kg)</td>
            <td className="cfo-num">{ngn(inv.cogsBuild.rawCostNgn)}</td>
          </tr>
          <tr>
            <td>+ Direct factory conversion (allocated)</td>
            <td className="cfo-num">{ngn(inv.cogsBuild.conversionNgn)}</td>
          </tr>
          <tr>
            <td>− Waste NRV credit (allocated)</td>
            <td className="cfo-num">{ngn(inv.cogsBuild.wasteNrvCreditNgn)}</td>
          </tr>
          <tr className="font-bold">
            <td>= Cost of Sales recognised</td>
            <td className="cfo-num">{ngn(inv.cogsBuild.cogsNgn)}</td>
          </tr>
          <tr>
            <td>Dispatched {ngn(inv.cogsBuild.dispatchedKg)} kg · avg ₦{ngn(inv.cogsBuild.avgUnitCostPerKg)}/kg</td>
            <td className="cfo-num">—</td>
          </tr>
        </tbody>
      </table>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§3 · Property, Plant &amp; Equipment Schedule</h2>
      <table className="cfo-table w-full text-[9.5px] print:text-[8px]">
        <thead>
          <tr>
            <th className="text-left">Asset</th>
            <th className="text-left">Category</th>
            <th className="text-left">Acquired</th>
            <th className="text-right">Acquisition Cost</th>
            <th className="text-right">Accum. Dep.</th>
            <th className="text-right">Impairment</th>
            <th className="text-right">NBV</th>
            <th className="text-right">Life (mo)</th>
            <th className="text-left">Status</th>
          </tr>
        </thead>
        <tbody>
          {ppe.rows.map((a) => (
            <tr key={a.assetCode}>
              <td className="font-semibold">{a.assetName}</td>
              <td>{a.category}</td>
              <td className="tabular">{a.purchaseDate}</td>
              <td className="cfo-num">{ngn(a.acquisitionCostNgn)}</td>
              <td className="cfo-num">{ngn(a.accumulatedDepreciationNgn)}</td>
              <td className="cfo-num">{ngn(a.impairmentNgn)}</td>
              <td className="cfo-num font-bold">{ngn(a.netBookValueNgn)}</td>
              <td className="cfo-num">{a.usefulLifeMonths ?? '—'}</td>
              <td>{a.status.replaceAll('_', ' ')}</td>
            </tr>
          ))}
          <tr className="bg-cfo-navy font-bold text-white">
            <td colSpan={3}>Total active assets</td>
            <td className="cfo-num">{ngn(ppe.totals.acquisitionCostNgn)}</td>
            <td className="cfo-num">{ngn(ppe.totals.accumulatedDepreciationNgn)}</td>
            <td className="cfo-num">{ngn(ppe.totals.impairmentNgn)}</td>
            <td className="cfo-num">{ngn(ppe.totals.netBookValueNgn)}</td>
            <td className="cfo-num">—</td>
            <td>{ppe.totals.count} assets</td>
          </tr>
        </tbody>
      </table>

      <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-navy">§4a · Corporate Payables Schedule</h2>
      <table className="cfo-table w-full text-[9.5px] print:text-[8px]">
        <thead>
          <tr>
            <th className="text-left">Ref</th>
            <th className="text-left">Creditor</th>
            <th className="text-right">Principal</th>
            <th className="text-right">Markup</th>
            <th className="text-right">Total Obligation</th>
            <th className="text-right">Settled</th>
            <th className="text-right">Outstanding</th>
            <th className="text-left">Due</th>
            <th className="text-right">Past Due (d)</th>
          </tr>
        </thead>
        <tbody>
          {sched.corporatePayables.map((p) => (
            <tr key={p.payableRef}>
              <td className="font-mono">{p.payableRef}</td>
              <td>
                {p.creditorName}
                {p.overdue ? ' (OVERDUE)' : ''}
              </td>
              <td className="cfo-num">{ngn(p.principalNgn)}</td>
              <td className="cfo-num">{ngn(p.markupNgn)}</td>
              <td className="cfo-num">{ngn(p.totalObligationNgn)}</td>
              <td className="cfo-num">{ngn(p.settledNgn)}</td>
              <td className="cfo-num font-bold">{ngn(p.outstandingNgn)}</td>
              <td className="tabular">{p.dueDate ?? '—'}</td>
              <td className="cfo-num">{p.daysPastDue > 0 ? p.daysPastDue : '—'}</td>
            </tr>
          ))}
          <tr className="bg-cfo-surface-2 font-bold">
            <td colSpan={6}>Total outstanding</td>
            <td className="cfo-num">{ngn(sched.corporatePayablesTotalNgn)}</td>
            <td colSpan={2}>Overdue {ngn(sched.corporatePayablesOverdueNgn)}</td>
          </tr>
        </tbody>
      </table>

      <h2 className="mb-1 mt-4 text-[13px] font-bold text-cfo-navy">§4b · Trade Creditors &amp; Supplier Ledger</h2>
      <table className="cfo-table w-full text-[9.5px] print:text-[8px]">
        <thead>
          <tr>
            <th className="text-left">Supplier</th>
            <th className="text-right">Total Delivered</th>
            <th className="text-right">Prepaid Advance</th>
            <th className="text-right">Trade Creditor</th>
          </tr>
        </thead>
        <tbody>
          {sched.tradeCreditors.map((s) => (
            <tr key={s.supplierId}>
              <td className="font-semibold">{s.name}</td>
              <td className="cfo-num">{ngn(s.totalDeliveredNgn)}</td>
              <td className="cfo-num">{ngn(s.prepaidAdvanceNgn)}</td>
              <td className="cfo-num font-bold">{ngn(s.tradeCreditorNgn)}</td>
            </tr>
          ))}
          <tr className="bg-cfo-surface-2 font-bold">
            <td>Total</td>
            <td className="cfo-num">—</td>
            <td className="cfo-num">{ngn(sched.supplierAdvancesTotalNgn)}</td>
            <td className="cfo-num">{ngn(sched.tradeCreditorsTotalNgn)}</td>
          </tr>
        </tbody>
      </table>

      <h2 className="mb-1 mt-4 text-[13px] font-bold text-cfo-navy">§4c · Closing Balance Sheet Summary</h2>
      <table className="cfo-table w-full text-[10px] print:text-[8px]">
        <tbody>
          {sched.balanceSheet.map((line, i) => (
            <tr
              key={`${line.label}-${i}`}
              className={
                line.kind === 'SUBTOTAL'
                  ? i === sched.balanceSheet.length - 1
                    ? 'bg-cfo-navy font-bold text-white'
                    : 'bg-cfo-surface-2 font-semibold'
                  : undefined
              }
            >
              <td>{line.label}</td>
              <td className="cfo-num">{ngn(line.amountNgn)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      {data.exceptions.length > 0 && (
        <>
          <h2 className="mb-1 mt-5 text-[13px] font-bold text-cfo-red">Control Exceptions Carried in This Pack</h2>
          <ul className="text-[9px]">
            {data.exceptions.map((e, i) => (
              <li key={`${e.code}-${i}`} className="border-b border-cfo-line py-0.5">
                <b className="font-mono">{e.code}</b> — {e.message}
              </li>
            ))}
          </ul>
        </>
      )}

      <section className="cfo-signature-row print-avoid-break">
        <div>
          <p className="font-semibold">Director 1 — Name, Signature &amp; Date</p>
        </div>
        <div>
          <p className="font-semibold">Director 2 — Name, Signature &amp; Date</p>
        </div>
        <div>
          <p className="font-semibold">Chief Financial Officer — Name, Signature &amp; Date</p>
        </div>
      </section>

      <footer className="mt-6 border-t border-cfo-line pt-2 text-[9px] text-cfo-muted">
        Generated {new Date().toISOString().slice(0, 16).replace('T', ' ')} from the live ledger · Pluck Agro Allied
        Limited · Strict IAS 2 asset-backed basis — no EBITDA, no multiples, no sensitivity tables · Audit pack
        retained with the company secretary.
      </footer>
    </article>
  );
}
```
