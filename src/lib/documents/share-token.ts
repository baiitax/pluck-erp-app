/**
 * ============================================================================
 *  SHARE TOKENS — the secret material behind a /share/[token] link
 *  ---------------------------------------------------------------------------
 *  Pure crypto, no I/O, safe to unit-test:
 *
 *    • makeShareToken()      32 random bytes, base64url → 43 URL-safe chars
 *    • hashShareToken()      SHA-256 hex digest — the ONLY form stored in
 *                            `shared_document_links.token_hash`. A leaked table
 *                            row cannot be replayed as a URL.
 *    • shareRefFor()         human-verifiable reference `SHR-YYMM-NNNN`
 *    • sharePinHash()        scrypt hash (the app's `hashPassword`) of the
 *                            optional 6-digit PIN — one hashing scheme for
 *                            passwords and PINs alike
 *    • SharePinLimiter       in-process failed-PIN counter: after 5 wrong
 *                            attempts on one token the link locks for 15 min.
 *
 *  Nothing in this module touches the database or next/headers; the stateful
 *  half lives in `src/lib/documents/share-portal.ts`.
 * ============================================================================
 */

import { createHash, randomBytes } from 'node:crypto';

import { hashPassword, verifyPassword } from '@/lib/password';

/** 32 random bytes, base64url — 43 characters, URL-safe, no padding. */
export function makeShareToken(): string {
  return randomBytes(32).toString('base64url');
}

/** SHA-256 hex digest of a raw share token. Deterministic; the lookup key. */
export function hashShareToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A token shape check: base64url of exactly 43 chars. Rejects junk early. */
export const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * `SHR-YYMM-NNNN` — the human-verifiable reference printed on the recipient's
 * screen and written to the register. `sequence` is a per-month counter from
 * the database (collisions are retried by the caller).
 */
export function shareRefFor(when: Date, sequence: number): string {
  const yy = String(when.getUTCFullYear()).slice(-2);
  const mm = String(when.getUTCMonth() + 1).padStart(2, '0');
  const nnnn = String(Math.max(1, Math.floor(sequence))).padStart(4, '0');
  return `SHR-${yy}${mm}-${nnnn}`;
}

/** scrypt hash of a 6-digit PIN (the same scheme as user passwords). Null
 *  when the caller passed nothing. */
export async function sharePinHash(pin: string | null | undefined): Promise<string | null> {
  const clean = (pin ?? '').replace(/\D/g, '');
  if (!clean) return null;
  if (!/^\d{6}$/.test(clean)) throw new Error('Share PIN must be exactly 6 digits.');
  return hashPassword(clean);
}

/** TRUE when `pin` matches the stored hash. Malformed input never throws. */
export async function verifySharePin(pin: string, hash: string): Promise<boolean> {
  const clean = (pin ?? '').replace(/\D/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  try {
    return await verifyPassword(clean, hash);
  } catch {
    return false;
  }
}

/**
 * Failed-PIN rate limiter. 5 wrong attempts on one token ⇒ locked for
 * `LOCK_MS` (15 minutes). This in-process limiter is the L1 tier: share-portal
 * ALSO records every failure into edge-security-kv (PG counters + KV mirror),
 * which is authoritative across Worker isolates/edge locations. Keys are the
 * token HASH, never the token.
 */
export const PIN_MAX_ATTEMPTS = 5;
export const PIN_LOCK_MS = 15 * 60 * 1000;

interface Attempt { count: number; firstAt: number; lockedUntil: number }

const attempts = new Map<string, Attempt>();

/** TRUE when the token hash is currently locked out. */
export function pinLocked(tokenHash: string, now = Date.now()): boolean {
  const entry = attempts.get(tokenHash);
  if (!entry) return false;
  if (entry.lockedUntil > now) return true;
  if (entry.lockedUntil !== 0 && entry.lockedUntil <= now) attempts.delete(tokenHash);
  return false;
}

/** Record a failed PIN attempt; returns the number remaining before lockout. */
export function recordFailedPin(tokenHash: string, now = Date.now()): { remaining: number; locked: boolean } {
  const entry = attempts.get(tokenHash) ?? { count: 0, firstAt: now, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= PIN_MAX_ATTEMPTS) {
    entry.lockedUntil = now + PIN_LOCK_MS;
    attempts.set(tokenHash, entry);
    return { remaining: 0, locked: true };
  }
  attempts.set(tokenHash, entry);
  return { remaining: PIN_MAX_ATTEMPTS - entry.count, locked: false };
}

/** Clear the counter after a correct PIN. */
export function clearFailedPins(tokenHash: string): void {
  attempts.delete(tokenHash);
}

/** Test seam: wipe the limiter. */
export function resetPinLimiterForTests(): void {
  attempts.clear();
}

/** Seconds remaining in the current lockout, 0 when not locked. */
export function pinLockSecondsRemaining(tokenHash: string, now = Date.now()): number {
  const entry = attempts.get(tokenHash);
  if (!entry || entry.lockedUntil <= now) return 0;
  return Math.ceil((entry.lockedUntil - now) / 1000);
}
