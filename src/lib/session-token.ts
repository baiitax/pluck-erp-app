/**
 * ============================================================================
 *  SESSION TOKEN — pure signed-cookie primitives (NO next/headers import)
 *  ---------------------------------------------------------------------------
 *  Kept free of Next.js request-scoped APIs so it can be imported by:
 *    - `src/lib/auth.ts`          (Server Components / Actions)
 *    - `src/lib/route-access.ts`  (shared role / route predicates)
 *  The Edge middleware (`src/middleware.ts`) verifies via the Web Crypto
 *  twin in `@/lib/session-token-edge` (identical wire format), because
 *  the Edge runtime has no `node:crypto`.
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
  /**
   * `users.session_version` at the time of sign-in. Password rotation bumps the
   * column, so a cookie minted before the rotation no longer matches and is
   * refused by `getCurrentUser()` — the stolen-cookie window is the rotation
   * itself, not the remaining TTL.
   */
  sessionVersion?: number;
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
