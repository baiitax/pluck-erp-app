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
      phone: true, isActive: true, mustChangePassword: true, sessionVersion: true,
    },
  });
  if (!user || !user.isActive) return null;

  // Session revocation. A cookie minted before a password rotation carries an
  // older `sessionVersion`; the row is the authority, so the cookie is dead the
  // moment the password changes — every other device is signed out with it.
  // `undefined` (a cookie from before the column existed) is treated as 0 so an
  // already-open session is not logged out by the deploy itself.
  const cookieVersion = session.sessionVersion ?? 0;
  if (cookieVersion !== (user.sessionVersion ?? 0)) return null;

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
  /** `users.session_version` at sign-in; stamped into the signed cookie. */
  sessionVersion: number;
}

/**
 * A throwaway scrypt hash used to keep the failure path the same cost as the
 * success path (see `authenticateUser`). Generated once per process; no
 * password is ever verified against it as a credential — it only absorbs the
 * work factor so an unknown email cannot be told apart by response time.
 */
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  if (!dummyHashPromise) {
    dummyHashPromise = hashPassword('pluck-timing-equaliser-not-a-credential');
  }
  return dummyHashPromise;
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

  // TIMING-EQUAL FAILURE PATH.
  // Returning early for an unknown or inactive identifier answered in ~290 ms
  // while a real account with a wrong password took ~410 ms — the scrypt
  // verification. That difference let an unauthenticated caller enumerate which
  // emails exist. Unknown, inactive, placeholder-hash and wrong-password cases
  // now all burn one verification against a throwaway hash, so the response
  // time is the same whatever happened. (The dummy hash is produced once per
  // process; it is never a valid credential.)
  if (!user || !user.isActive || isPlaceholderHash(user.passwordHash)) {
    await verifyPassword(password, await getDummyHash());
    return null;
  }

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
    sessionVersion: user.sessionVersion ?? 0,
  };
}

/**
 * Set a brand-new password and clear the force-change flag (atomic).
 * Bumps `session_version` so every session minted under the old password is
 * refused at its next request.
 */
export async function setUserPassword(userId: string, newPassword: string): Promise<void> {
  const passwordHash = await hashPassword(newPassword);
  await db.user.update({
    where: { id: userId },
    data: { passwordHash, mustChangePassword: false, sessionVersion: { increment: 1 } },
  });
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
