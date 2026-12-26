/**
 * ============================================================================
 *  RATE LIMITING — fixed-window counters held in the Postgres we already have
 *  ---------------------------------------------------------------------------
 *  The login action had no throttle of any kind: 12 wrong passwords in a row
 *  were accepted, each answered with the same generic error. Workers are
 *  stateless across isolates, so an in-process counter would reset on every
 *  cold start and differ per edge location. This module keeps the counter in
 *  `public` — the same database every isolate already talks to (through
 *  Hyperdrive on Cloudflare). edge-security-kv mirrors these counters into
 *  Cloudflare KV for read-mostly peeks; PostgreSQL stays authoritative.
 *
 *  Model: fixed window per (scope, key). `hit()` increments and returns the
 *  count; `peek()` reads without incrementing. Callers decide the policy.
 *
 *  Failure policy: a rate-limiter that throws would take sign-in down with it,
 *  so DB errors are reported as "not limited" (`allowed: true`, `failOpen`).
 *  The password hash comparison still runs; an attacker who can break the
 *  database cannot sign in anyway.
 *
 *  The table is created on first use (CREATE TABLE IF NOT EXISTS) so this
 *  ships without a migration dependency, and it is deliberately NOT a business
 *  table: no RLS, no triggers, pruned opportunistically. The `0008` lockdown
 *  revokes anon privileges on it like every other table in `public`.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { getClientIp } from '@/lib/request-ip';

export interface RateLimitResult {
  /** FALSE → the caller is over the limit. */
  allowed: boolean;
  /** Requests counted in the current window (after this hit when applicable). */
  count: number;
  /** Seconds until the window rolls over. */
  retryAfterSeconds: number;
  /** TRUE when the limiter could not be consulted and the call was let through. */
  failOpen: boolean;
}

const TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS public.rate_limit_counters (
    scope       text        NOT NULL,
    key         text        NOT NULL,
    window_start timestamptz NOT NULL,
    count       integer     NOT NULL DEFAULT 0,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (scope, key, window_start)
  )
`;

let schemaReady: Promise<void> | null = null;

function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = db.$executeRawUnsafe(TABLE_DDL).then(
      () => undefined,
      (error) => {
        schemaReady = null; // retry on the next call
        throw error;
      },
    );
  }
  return schemaReady;
}

function windowStartFor(now: number, windowSeconds: number): Date {
  return new Date(Math.floor(now / (windowSeconds * 1000)) * windowSeconds * 1000);
}

/**
 * Count one attempt. Returns the state AFTER incrementing.
 *
 * @param scope           which policy (e.g. 'login:ip', 'login:account')
 * @param key             the actor (IP, email, user id)
 * @param limit           max attempts per window
 * @param windowSeconds   window length
 */
export async function hit(scope: string, key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
  const now = Date.now();
  const windowStart = windowStartFor(now, windowSeconds);
  const retryAfterSeconds = Math.max(1, Math.ceil((windowStart.getTime() + windowSeconds * 1000 - now) / 1000));
  try {
    await ensureSchema();
    const [row] = await db.$queryRawUnsafe<Array<{ count: number }>>(
      `INSERT INTO public.rate_limit_counters (scope, key, window_start, count, updated_at)
       VALUES ($1, $2, $3::timestamptz, 1, now())
       ON CONFLICT (scope, key, window_start)
       DO UPDATE SET count = public.rate_limit_counters.count + 1, updated_at = now()
       RETURNING count`,
      scope,
      key,
      windowStart.toISOString(),
    );
    const count = Number(row?.count ?? 1);
    // Opportunistic prune: drop windows older than an hour, cheap and bounded.
    void db.$executeRawUnsafe(`DELETE FROM public.rate_limit_counters WHERE window_start < now() - interval '1 hour'`).catch(() => undefined);
    return { allowed: count <= limit, count, retryAfterSeconds, failOpen: false };
  } catch {
    return { allowed: true, count: 0, retryAfterSeconds: 0, failOpen: true };
  }
}

/** Read the current window without incrementing (e.g. to decide whether to lock out). */
export async function peek(scope: string, key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
  const now = Date.now();
  const windowStart = windowStartFor(now, windowSeconds);
  const retryAfterSeconds = Math.max(1, Math.ceil((windowStart.getTime() + windowSeconds * 1000 - now) / 1000));
  try {
    await ensureSchema();
    const [row] = await db.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT count FROM public.rate_limit_counters WHERE scope = $1 AND key = $2 AND window_start = $3::timestamptz`,
      scope,
      key,
      windowStart.toISOString(),
    );
    const count = Number(row?.count ?? 0);
    return { allowed: count < limit, count, retryAfterSeconds, failOpen: false };
  } catch {
    return { allowed: true, count: 0, retryAfterSeconds: 0, failOpen: true };
  }
}

/** Clear a counter (call after a successful sign-in so only failures accumulate). */
export async function reset(scope: string, key: string): Promise<void> {
  try {
    await ensureSchema();
    await db.$executeRawUnsafe(`DELETE FROM public.rate_limit_counters WHERE scope = $1 AND key = $2`, scope, key);
  } catch {
    /* best effort */
  }
}

/**
 * Login policy: a person gets 8 failed tries per account and 30 per source
 * address in a 15-minute window, plus a slower 24-hour cap on the account so
 * a leaked password list cannot be replayed at 100/hour.
 */
export const LOGIN_LIMITS = {
  account: { limit: 8, windowSeconds: 15 * 60 },
  accountDaily: { limit: 60, windowSeconds: 24 * 60 * 60 },
  ip: { limit: 30, windowSeconds: 15 * 60 },
} as const;

/**
 * Authoritative client address. On Cloudflare this is `CF-Connecting-IP`
 * (set by Cloudflare, unforgeable through the zone); forwarded headers are
 * honoured only in local development. See @/lib/request-ip.
 */
export function clientAddress(headers: Headers): string {
  return getClientIp(headers);
}
