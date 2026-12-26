/**
 * ============================================================================
 *  EDGE SECURITY KV — distributed IP quarantine, counters & flags
 * ----------------------------------------------------------------------------
 *  Cloudflare Workers run in many isolates/processes; a process-local `Map`
 *  rate limiter silently resets per isolate and per deploy, so `/login`,
 *  `/forgot-password` and `/share/[token]` PIN lockouts were only as strong
 *  as whichever isolate happened to answer. This service is the distributed
 *  replacement, layered as:
 *
 *    L1  in-isolate micro-cache (15s TTL, bounded) — absorbs hot peeks only;
 *    KV  `ERP_SECURITY_KV` — eventual-consistent mirror for edge-fast reads
 *        (quarantine records, counter reflections, maintenance flags);
 *    PG  PostgreSQL (via Hyperdrive) — AUTHORITATIVE store: `security_ip_blocks`,
 *        `security_events`, `edge_flags` (migration 0029) and the existing
 *        `rate_limit_counters` table. Every enforcement decision can be
 *        re-derived from PG alone; KV/L1 only ever accelerate reads.
 *
 *  Failure policy mirrors @/lib/rate-limit: counters fail OPEN (a broken
 *  limiter must not take sign-in down; the password check still runs), while
 *  quarantine writes are awaited so a block is durable before it is relied on.
 *  Client attribution (`cf-connecting-ip`, `cf-ipcountry`, `cf-ray`) is
 *  recorded on every security event for forensics.
 *
 *  The factory accepts injected deps (`createEdgeSecurityService`) so the
 *  KV/L1/PG fallback logic is behaviourally testable without a Worker.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { getCloudflareBindings, type KvNamespaceLike } from '@/lib/cloudflare';
import type { RateLimitResult } from '@/lib/rate-limit';
import type { RequestAttribution } from '@/lib/request-ip';

export interface IpBlockInfo {
  ipAddress: string;
  reason: string;
  blockedBy: string | null;
  /** ISO timestamp, or null for a permanent block. */
  expiresAt: string | null;
}

export interface PinLockoutState {
  locked: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/** Minimal structural slice of the Prisma client this service needs. */
export interface EdgeSecurityDb {
  securityIpBlock: {
    findUnique(args: { where: { ipAddress: string } }): Promise<{
      ipAddress: string;
      reason: string;
      blockedBy: string | null;
      expiresAt: Date | null;
    } | null>;
    upsert(args: {
      where: { ipAddress: string };
      create: { ipAddress: string; reason: string; blockedBy: string | null; expiresAt: Date | null };
      update: { reason: string; blockedBy: string | null; expiresAt: Date | null };
    }): Promise<unknown>;
    delete(args: { where: { ipAddress: string } }): Promise<unknown>;
  };
  securityEvent: {
    create(args: { data: Record<string, unknown> }): Promise<unknown>;
  };
  edgeFlag: {
    findUnique(args: { where: { key: string } }): Promise<{ key: string; value: unknown } | null>;
    upsert(args: {
      where: { key: string };
      create: { key: string; value: unknown };
      update: { value: unknown };
    }): Promise<unknown>;
  };
  $queryRawUnsafe<T>(sql: string, ...params: unknown[]): Promise<T>;
  $executeRawUnsafe(sql: string, ...params: unknown[]): Promise<unknown>;
}

export interface EdgeSecurityDeps {
  /** KV namespace; omit to resolve the Worker binding per call, null to disable. */
  kv?: KvNamespaceLike | null;
  db?: EdgeSecurityDb;
  now?: () => number;
}

/** Resolved ERP_SECURITY_KV binding for this request, or null outside Workers. */
export function getSecurityKv(): KvNamespaceLike | null {
  return getCloudflareBindings()?.ERP_SECURITY_KV ?? null;
}

const L1_TTL_MS = 15_000;
const L1_MAX_ENTRIES = 1_000;
const COUNTER_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS public.rate_limit_counters (
    scope       text        NOT NULL,
    key         text        NOT NULL,
    window_start timestamptz NOT NULL,
    count       integer     NOT NULL DEFAULT 0,
    updated_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (scope, key, window_start)
  )`;

interface L1Entry {
  expiresAt: number;
  value: unknown;
}

const IP_BLOCK_DEFAULT_TTL_SECONDS = 15 * 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createEdgeSecurityService(deps: EdgeSecurityDeps = {}) {
  const database: EdgeSecurityDb = deps.db ?? (db as unknown as EdgeSecurityDb);
  const now = deps.now ?? Date.now;
  const l1 = new Map<string, L1Entry>();

  const resolveKv = (): KvNamespaceLike | null =>
    deps.kv === undefined ? getSecurityKv() : deps.kv;

  function l1Get<T>(key: string): T | undefined {
    const entry = l1.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= now()) {
      l1.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  function l1Set(key: string, value: unknown, ttlMs = L1_TTL_MS): void {
    if (l1.size >= L1_MAX_ENTRIES) {
      const oldest = l1.keys().next().value;
      if (oldest) l1.delete(oldest);
    }
    l1.set(key, { expiresAt: now() + ttlMs, value });
  }

  async function kvGetJson(key: string): Promise<unknown> {
    const kv = resolveKv();
    if (!kv) return undefined;
    try {
      const raw = await kv.get(key);
      return raw ? (JSON.parse(raw) as unknown) : undefined;
    } catch {
      return undefined;
    }
  }

  async function kvPutJson(key: string, value: unknown, expirationTtlSeconds?: number): Promise<void> {
    const kv = resolveKv();
    if (!kv) return;
    try {
      await kv.put(key, JSON.stringify(value), expirationTtlSeconds ? { expirationTtl: Math.max(60, Math.floor(expirationTtlSeconds)) } : undefined);
    } catch {
      /* mirror is best-effort; PG is authoritative */
    }
  }

  async function kvDelete(key: string): Promise<void> {
    const kv = resolveKv();
    if (!kv) return;
    try {
      await kv.delete(key);
    } catch {
      /* as above */
    }
  }

  // --------------------------------------------------------------------------
  //  Security events (forensics)
  // --------------------------------------------------------------------------

  async function recordSecurityEvent(
    eventType: string,
    attribution?: Partial<RequestAttribution> & { ipAddress?: string | null },
    detail?: Record<string, unknown>,
    actorId?: string | null,
  ): Promise<void> {
    await database.securityEvent.create({
      data: {
        eventType: eventType.slice(0, 60),
        ipAddress: attribution?.ipAddress ? attribution.ipAddress.slice(0, 64) : null,
        countryCode: attribution?.countryCode ? attribution.countryCode.slice(0, 2).toUpperCase() : null,
        cfRay: attribution?.cfRay ? attribution.cfRay.slice(0, 80) : null,
        actorId: actorId && UUID_RE.test(actorId) ? actorId : null,
        detail: detail ?? {},
      },
    });
  }

  async function recordSecurityEventSafe(
    eventType: string,
    attribution?: Partial<RequestAttribution> & { ipAddress?: string | null },
    detail?: Record<string, unknown>,
    actorId?: string | null,
  ): Promise<void> {
    try {
      await recordSecurityEvent(eventType, attribution, detail, actorId);
    } catch {
      /* forensics must never break the guarded action */
    }
  }

  // --------------------------------------------------------------------------
  //  IP quarantine (SecurityIpBlock)
  // --------------------------------------------------------------------------

  const blockIsActive = (info: IpBlockInfo): boolean =>
    info.expiresAt === null || new Date(info.expiresAt).getTime() > now();

  async function isIpBlocked(ipAddress: string): Promise<IpBlockInfo | null> {
    if (!ipAddress || ipAddress === 'unknown') return null;

    const cached = l1Get<IpBlockInfo | null>(`ipblock:${ipAddress}`);
    if (cached !== undefined) return cached && blockIsActive(cached) ? cached : null;

    const fromKv = await kvGetJson(`ipblock:${ipAddress}`);
    if (fromKv && typeof fromKv === 'object') {
      const info = fromKv as IpBlockInfo;
      if (info.ipAddress === ipAddress && blockIsActive(info)) {
        l1Set(`ipblock:${ipAddress}`, info);
        return info;
      }
    }

    const row = await database.securityIpBlock.findUnique({ where: { ipAddress } });
    if (!row) {
      l1Set(`ipblock:${ipAddress}`, null);
      return null;
    }
    const info: IpBlockInfo = {
      ipAddress: row.ipAddress,
      reason: row.reason,
      blockedBy: row.blockedBy,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    };
    if (!blockIsActive(info)) {
      l1Set(`ipblock:${ipAddress}`, null);
      await kvDelete(`ipblock:${ipAddress}`);
      return null;
    }
    const ttlSeconds = info.expiresAt ? Math.max(60, Math.ceil((new Date(info.expiresAt).getTime() - now()) / 1000)) : undefined;
    await kvPutJson(`ipblock:${ipAddress}`, info, ttlSeconds);
    l1Set(`ipblock:${ipAddress}`, info);
    return info;
  }

  async function blockIp(
    ipAddress: string,
    options: {
      reason?: string;
      blockedBy?: string | null;
      ttlSeconds?: number;
      attribution?: Partial<RequestAttribution>;
      actorId?: string | null;
    } = {},
  ): Promise<IpBlockInfo> {
    const ttlSeconds = options.ttlSeconds ?? IP_BLOCK_DEFAULT_TTL_SECONDS;
    const expiresAt = ttlSeconds > 0 ? new Date(now() + ttlSeconds * 1000) : null;
    const reason = (options.reason ?? 'manual').slice(0, 200);
    const blockedBy = options.blockedBy ?? null;
    await database.securityIpBlock.upsert({
      where: { ipAddress },
      create: { ipAddress, reason, blockedBy, expiresAt },
      update: { reason, blockedBy, expiresAt },
    });
    const info: IpBlockInfo = {
      ipAddress,
      reason,
      blockedBy,
      expiresAt: expiresAt ? expiresAt.toISOString() : null,
    };
    await kvPutJson(`ipblock:${ipAddress}`, info, expiresAt ? ttlSeconds : undefined);
    l1Set(`ipblock:${ipAddress}`, info);
    await recordSecurityEventSafe(
      'IP_BLOCKED',
      options.attribution ?? { ipAddress },
      { reason, expiresAt: info.expiresAt },
      options.actorId ?? null,
    );
    return info;
  }

  async function unblockIp(
    ipAddress: string,
    options: { attribution?: Partial<RequestAttribution>; actorId?: string | null } = {},
  ): Promise<void> {
    try {
      await database.securityIpBlock.delete({ where: { ipAddress } });
    } catch {
      /* already gone */
    }
    await kvDelete(`ipblock:${ipAddress}`);
    l1Set(`ipblock:${ipAddress}`, null);
    await recordSecurityEventSafe('IP_UNBLOCKED', options.attribution ?? { ipAddress }, {}, options.actorId ?? null);
  }

  // --------------------------------------------------------------------------
  //  Counters — PG authoritative, KV/L1 mirrors (same table as rate-limit.ts)
  // --------------------------------------------------------------------------

  let schemaReady: Promise<void> | null = null;
  function ensureCounterSchema(): Promise<void> {
    if (!schemaReady) {
      schemaReady = database.$executeRawUnsafe(COUNTER_TABLE_DDL).then(
        () => undefined,
        (error) => {
          schemaReady = null;
          throw error;
        },
      );
    }
    return schemaReady;
  }

  function windowFor(windowSeconds: number): { windowStart: Date; retryAfterSeconds: number } {
    const current = now();
    const startMs = Math.floor(current / (windowSeconds * 1000)) * windowSeconds * 1000;
    return {
      windowStart: new Date(startMs),
      retryAfterSeconds: Math.max(1, Math.ceil((startMs + windowSeconds * 1000 - current) / 1000)),
    };
  }

  const counterKvKey = (scope: string, key: string, windowStartIso: string) => `rl:${scope}:${key}:${windowStartIso}`;
  const counterL1Key = (scope: string, key: string, windowStartIso: string) => `rlcnt:${scope}:${key}:${windowStartIso}`;
  // Windows this isolate has mirrored into KV, so resetCounter can delete its
  // own mirrors instead of leaving a stale count behind for other isolates.
  const mirroredWindows = new Map<string, Set<string>>();

  async function mirrorCounter(scope: string, key: string, windowStartIso: string, result: RateLimitResult): Promise<void> {
    l1Set(counterL1Key(scope, key, windowStartIso), result);
    const trackKey = `${scope}:${key}`;
    if (!mirroredWindows.has(trackKey)) mirroredWindows.set(trackKey, new Set());
    mirroredWindows.get(trackKey)!.add(windowStartIso);
    await kvPutJson(counterKvKey(scope, key, windowStartIso), result, result.retryAfterSeconds);
  }

  async function peekCounter(scope: string, key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const { windowStart, retryAfterSeconds } = windowFor(windowSeconds);
    const windowIso = windowStart.toISOString();

    const fromL1 = l1Get<RateLimitResult>(counterL1Key(scope, key, windowIso));
    if (fromL1) return fromL1;

    const fromKv = await kvGetJson(counterKvKey(scope, key, windowIso));
    if (fromKv && typeof fromKv === 'object' && typeof (fromKv as RateLimitResult).count === 'number') {
      const result = fromKv as RateLimitResult;
      // A mirror at/over the limit might be stale (e.g. the counter was reset
      // on another isolate): confirm denials against PostgreSQL before the
      // caller acts on them. Allowed mirrors are safe to trust — hits are
      // always PG-authoritative and self-correct on the next write.
      if (result.count < limit) {
        l1Set(counterL1Key(scope, key, windowIso), result);
        return result;
      }
    }

    try {
      await ensureCounterSchema();
      const [row] = await database.$queryRawUnsafe<Array<{ count: number }>>(
        `SELECT count FROM public.rate_limit_counters WHERE scope = $1 AND key = $2 AND window_start = $3::timestamptz`,
        scope,
        key,
        windowIso,
      );
      const count = Number(row?.count ?? 0);
      const result: RateLimitResult = { allowed: count < limit, count, retryAfterSeconds, failOpen: false };
      await mirrorCounter(scope, key, windowIso, result);
      return result;
    } catch {
      return { allowed: true, count: 0, retryAfterSeconds: 0, failOpen: true };
    }
  }

  async function hitCounter(scope: string, key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const { windowStart, retryAfterSeconds } = windowFor(windowSeconds);
    const windowIso = windowStart.toISOString();
    try {
      await ensureCounterSchema();
      const [row] = await database.$queryRawUnsafe<Array<{ count: number }>>(
        `INSERT INTO public.rate_limit_counters (scope, key, window_start, count, updated_at)
         VALUES ($1, $2, $3::timestamptz, 1, now())
         ON CONFLICT (scope, key, window_start)
         DO UPDATE SET count = public.rate_limit_counters.count + 1, updated_at = now()
         RETURNING count`,
        scope,
        key,
        windowIso,
      );
      const count = Number(row?.count ?? 1);
      const result: RateLimitResult = { allowed: count <= limit, count, retryAfterSeconds, failOpen: false };
      await mirrorCounter(scope, key, windowIso, result);
      return result;
    } catch {
      return { allowed: true, count: 0, retryAfterSeconds: 0, failOpen: true };
    }
  }

  async function resetCounter(scope: string, key: string): Promise<void> {
    try {
      await ensureCounterSchema();
      await database.$executeRawUnsafe(`DELETE FROM public.rate_limit_counters WHERE scope = $1 AND key = $2`, scope, key);
    } catch {
      /* best effort, mirrors rate-limit.reset */
    }
    for (const l1Key of [...l1.keys()]) {
      if (l1Key.startsWith(`rlcnt:${scope}:${key}:`)) l1.delete(l1Key);
    }
    const tracked = mirroredWindows.get(`${scope}:${key}`);
    if (tracked) {
      for (const windowIso of tracked) await kvDelete(counterKvKey(scope, key, windowIso));
      mirroredWindows.delete(`${scope}:${key}`);
    }
    // Mirrors written by OTHER isolates expire with their window; the
    // deny-path PG verification in peekCounter covers that gap.
  }

  // --------------------------------------------------------------------------
  //  Share-link PIN lockout (distributed twin of share-token.ts sync limiter)
  // --------------------------------------------------------------------------

  const PIN_SCOPE = 'share-pin';
  const PIN_LIMIT = 5;
  const PIN_WINDOW_SECONDS = 15 * 60;

  async function checkPinLockout(tokenHash: string): Promise<PinLockoutState> {
    const result = await peekCounter(PIN_SCOPE, tokenHash, PIN_LIMIT, PIN_WINDOW_SECONDS);
    return {
      locked: result.count >= PIN_LIMIT,
      remaining: Math.max(0, PIN_LIMIT - result.count),
      retryAfterSeconds: result.retryAfterSeconds,
    };
  }

  async function recordPinFailure(tokenHash: string): Promise<PinLockoutState> {
    const result = await hitCounter(PIN_SCOPE, tokenHash, PIN_LIMIT, PIN_WINDOW_SECONDS);
    return {
      locked: result.count >= PIN_LIMIT,
      remaining: Math.max(0, PIN_LIMIT - result.count),
      retryAfterSeconds: result.retryAfterSeconds,
    };
  }

  async function clearPinFailures(tokenHash: string): Promise<void> {
    await resetCounter(PIN_SCOPE, tokenHash);
  }

  // --------------------------------------------------------------------------
  //  Generic flags (KV primary mirror, PG edge_flags authoritative)
  // --------------------------------------------------------------------------

  async function getFlag<T>(key: string, fallback: T): Promise<T> {
    const cached = l1Get<T>(`flag:${key}`);
    if (cached !== undefined) return cached;
    const fromKv = await kvGetJson(`flag:${key}`);
    if (fromKv !== undefined) {
      l1Set(`flag:${key}`, fromKv);
      return fromKv as T;
    }
    try {
      const row = await database.edgeFlag.findUnique({ where: { key } });
      if (row) {
        l1Set(`flag:${key}`, row.value);
        return row.value as T;
      }
    } catch {
      /* fall through to fallback */
    }
    return fallback;
  }

  async function setFlag(key: string, value: unknown): Promise<void> {
    await database.edgeFlag.upsert({ where: { key }, create: { key, value }, update: { value } });
    await kvPutJson(`flag:${key}`, value);
    l1Set(`flag:${key}`, value);
  }

  async function isMaintenanceFrozen(): Promise<boolean> {
    return (await getFlag('maintenance:freeze', false)) === true;
  }

  async function setMaintenanceFrozen(frozen: boolean, actorId?: string | null): Promise<void> {
    await setFlag('maintenance:freeze', frozen);
    await recordSecurityEventSafe(frozen ? 'MAINTENANCE_FREEZE_ON' : 'MAINTENANCE_FREEZE_OFF', undefined, {}, actorId ?? null);
  }

  return {
    isIpBlocked,
    blockIp,
    unblockIp,
    recordSecurityEvent,
    recordSecurityEventSafe,
    peekCounter,
    hitCounter,
    resetCounter,
    checkPinLockout,
    recordPinFailure,
    clearPinFailures,
    getFlag,
    setFlag,
    isMaintenanceFrozen,
    setMaintenanceFrozen,
  };
}

/** Process-wide service (bindings resolved per call). */
export const edgeSecurityKv = createEdgeSecurityService();

export const isIpBlocked = (ipAddress: string) => edgeSecurityKv.isIpBlocked(ipAddress);
export const blockIp = edgeSecurityKv.blockIp;
export const unblockIp = edgeSecurityKv.unblockIp;
export const recordSecurityEvent = edgeSecurityKv.recordSecurityEvent;
export const recordSecurityEventSafe = edgeSecurityKv.recordSecurityEventSafe;
export const peekCounter = edgeSecurityKv.peekCounter;
export const hitCounter = edgeSecurityKv.hitCounter;
export const resetCounter = edgeSecurityKv.resetCounter;
export const checkPinLockout = edgeSecurityKv.checkPinLockout;
export const recordPinFailure = edgeSecurityKv.recordPinFailure;
export const clearPinFailures = edgeSecurityKv.clearPinFailures;
export const getEdgeFlag = edgeSecurityKv.getFlag;
export const setEdgeFlag = edgeSecurityKv.setFlag;
export const isMaintenanceFrozen = edgeSecurityKv.isMaintenanceFrozen;
export const setMaintenanceFrozen = edgeSecurityKv.setMaintenanceFrozen;
