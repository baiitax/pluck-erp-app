/**
 * Password hashing — Node runtime only.
 *
 * Uses Node's built-in `scrypt` (no native dependency) with a per-password
 * 16-byte salt. Stored format: `scrypt$N$r$p$salt_b64$hash_b64`.
 * `timingSafeEqual` prevents timing oracles on comparison.
 *
 * Phase 3 can swap this for Argon2id without touching call sites: only
 * `hashPassword` and `verifyPassword` are imported elsewhere.
 */

import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

import bcrypt from 'bcryptjs';

const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

const N = 1 << 15; // 32768
const R = 8;
const P = 1;
const KEYLEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, KEYLEN, {
    N,
    r: R,
    p: P,
    maxmem: 128 * N * R * 2,
  });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/**
 * TRUE when the stored credential is a bcrypt hash (`$2a$`, `$2b$`, `$2y$`).
 * Legacy PHP rows arrive as `$2y$10$...`; the ETL rewrites the prefix to
 * `$2b$` so the Node `bcryptjs` implementation verifies them directly.
 */
export function isBcryptHash(stored: string): boolean {
  return /^\$2[aby]\$\d{2}\$/.test(stored);
}

/**
 * Verify a password against either:
 *   - the native `scrypt$N$r$p$salt$hash` format written by `hashPassword`, or
 *   - a bcrypt hash migrated from the legacy PHP system (cost 10 or 12).
 *
 * A boolean is returned in every case; malformed input never throws so a
 * corrupt row cannot turn into a login oracle.
 */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (isBcryptHash(stored)) {
    try {
      return await bcrypt.compare(password, stored);
    } catch {
      return false;
    }
  }

  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4] ?? '', 'base64');
  const expected = Buffer.from(parts[5] ?? '', 'base64');
  if (!Number.isFinite(n) || !Number.isFinite(r) || !Number.isFinite(p)) return false;
  if (salt.length === 0 || expected.length === 0) return false;

  const actual = await scrypt(password, salt, expected.length, {
    N: n,
    r,
    p,
    maxmem: 128 * n * r * 2,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * True when a stored hash is one of the Phase 1 seed placeholders. Used by
 * the login flow to force a reset rather than accepting `PHASE1_PLACEHOLDER_x`
 * as a valid credential.
 */
export function isPlaceholderHash(stored: string): boolean {
  return stored.startsWith('PHASE1_PLACEHOLDER_');
}

/**
 * Re-hash a verified credential with the current native algorithm when the
 * stored value is a legacy bcrypt hash (transparent upgrade on login).
 * Returns the new hash, or `null` when the stored value is already native.
 */
export async function upgradeHashIfLegacy(password: string, stored: string): Promise<string | null> {
  if (!isBcryptHash(stored)) return null;
  return hashPassword(password);
}
