/**
 * ============================================================================
 *  DATABASE HEALTH — one ping used by the cron keep-alive and the health route
 *  ---------------------------------------------------------------------------
 *  The ping proves three things in one round trip:
 *    1. the socket reaches the Neon endpoint (or wakes it from suspension),
 *    2. the `public` schema is reachable through the pooler, and
 *    3. the ledger tables that every dashboard reads still answer.
 *
 *  The row counts are deliberately tiny tables — this must stay cheap enough to
 *  run on a schedule without costing anything meaningful.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { warmDatabase, type WarmupResult } from '@/lib/db-resilience';
import { databaseRuntimeKind } from '@/lib/db';
import { getCloudflareBindings } from '@/lib/cloudflare';

export interface DatabaseHealth extends WarmupResult {
  checkedAt: string;
  database?: string;
  serverTime?: string;
  ledger?: { purchaseOrders: number; dispatches: number };
  /** Which endpoint the client is actually using. */
  target: 'pooled' | 'direct' | 'unknown';
}

function resolveTarget(): DatabaseHealth['target'] {
  const url = process.env.PLUCK_DATABASE_URL?.trim() || process.env.DATABASE_URL || '';
  if (!url) return 'unknown';
  if (/-pooler\./.test(url)) return 'pooled';
  if (url.length > 0) return 'direct';
  return 'unknown';
}

interface PingRow {
  database: string;
  server_time: string;
  purchase_orders: string;
  dispatches: string;
}

export async function checkDatabaseHealth(): Promise<DatabaseHealth> {
  const checkedAt = new Date().toISOString();
  const target = resolveTarget();

  // 1. Cheapest possible round trip; absorbs a Neon compute resume.
  const warm = await warmDatabase(db as unknown as { $queryRawUnsafe: <T>(q: string, ...v: unknown[]) => Promise<T> });
  if (!warm.ok) return { ...warm, checkedAt, target };

  // 2. Schema + ledger reachability. Read-only; retried by the db read layer.
  try {
    const rows = await db.$queryRawUnsafe<PingRow[]>(
      `SELECT current_database()                                  AS database,
              to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS server_time,
              (SELECT count(*) FROM public.purchase_orders)::text AS purchase_orders,
              (SELECT count(*) FROM public.dispatches)::text      AS dispatches`,
    );
    const row = rows[0];
    return {
      ...warm,
      checkedAt,
      target,
      ...(row
        ? {
            database: row.database,
            serverTime: `${row.server_time} UTC`,
            ledger: {
              purchaseOrders: Number(row.purchase_orders),
              dispatches: Number(row.dispatches),
            },
          }
        : {}),
    };
  } catch (error) {
    const rawCode = typeof error === 'object' && error !== null && 'code' in error ? (error as { code?: unknown }).code : undefined;
    return {
      ...warm,
      ok: false,
      checkedAt,
      target,
      ...(typeof rawCode === 'string' ? { code: rawCode } : {}),
    };
  }
}

/**
 * ============================================================================
 *  EDGE DATABASE HEALTH — Hyperdrive-era diagnostics for /settings/database
 * ----------------------------------------------------------------------------
 *  Workers have no local disk and no `ops/.db-runtime.vault.enc` to read, so
 *  connection health is proven against PostgreSQL itself: a `SELECT 1`
 *  latency, connection/lock pressure, trigger presence and dead-tuple bloat.
 *  Every probe is read-only, schema-qualified and individually fault-tolerant
 *  (a missing probe degrades to null, never a page crash).
 * ============================================================================
 */

export interface EdgeDatabaseHealth {
  runtime: 'cloudflare-workers' | 'node';
  hyperdriveBound: boolean;
  /** SELECT 1 round-trip latency in ms, or null when unreachable. */
  latencyMs: number | null;
  checkedAt: string;
  database?: string;
  /** Rows visible in pg_stat_activity through the pooler (lower bound). */
  visibleConnections: number | null;
  /** Locks currently waiting to be granted. */
  blockedLocks: number | null;
  /** Active quarantined addresses (security_ip_blocks). */
  quarantinedIps: number | null;
  /** Critical PL/pgSQL triggers confirmed present. */
  triggersPresent: string[];
  /** Worst dead-tuple accumulations (table-bloat signal). */
  bloatTop: Array<{ table: string; deadTuples: number }>;
}

async function probe<T>(sql: string): Promise<T | null> {
  try {
    const rows = await db.$queryRawUnsafe<T[]>(sql);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

export async function getEdgeDatabaseHealth(): Promise<EdgeDatabaseHealth> {
  const checkedAt = new Date().toISOString();
  const warm = await warmDatabase(db as unknown as { $queryRawUnsafe: <T>(q: string, ...v: unknown[]) => Promise<T> });
  const base: EdgeDatabaseHealth = {
    runtime: databaseRuntimeKind(),
    hyperdriveBound: Boolean(getCloudflareBindings()?.HYPERDRIVE),
    latencyMs: warm.ok ? warm.latencyMs : null,
    checkedAt,
    visibleConnections: null,
    blockedLocks: null,
    quarantinedIps: null,
    triggersPresent: [],
    bloatTop: [],
  };
  if (!warm.ok) return base;

  const [dbRow, connRow, lockRow, ipRow, triggerRows, bloatRows] = await Promise.all([
    probe<{ database: string }>(`SELECT current_database() AS database`),
    probe<{ n: string }>(`SELECT count(*)::text AS n FROM pg_stat_activity`),
    probe<{ n: string }>(`SELECT count(*)::text AS n FROM pg_locks WHERE NOT granted`),
    probe<{ n: string }>(`SELECT count(*)::text AS n FROM public.security_ip_blocks WHERE expires_at IS NULL OR expires_at > now()`),
    db.$queryRawUnsafe<Array<{ trigger_name: string }>>(
      `SELECT trigger_name FROM information_schema.triggers
       WHERE trigger_schema = 'public'
         AND trigger_name IN ('trg_audit_logs_immutable', 'trg_journal_lines_balanced')`,
    ).catch(() => [] as Array<{ trigger_name: string }>),
    db.$queryRawUnsafe<Array<{ relname: string; dead: string }>>(
      `SELECT relname, n_dead_tup::text AS dead FROM pg_stat_user_tables
       WHERE schemaname = 'public' ORDER BY n_dead_tup DESC LIMIT 5`,
    ).catch(() => [] as Array<{ relname: string; dead: string }>),
  ]);

  return {
    ...base,
    database: dbRow?.database,
    visibleConnections: connRow ? Number(connRow.n) : null,
    blockedLocks: lockRow ? Number(lockRow.n) : null,
    quarantinedIps: ipRow ? Number(ipRow.n) : null,
    triggersPresent: (triggerRows ?? []).map((r) => r.trigger_name),
    bloatTop: (bloatRows ?? []).map((r) => ({ table: r.relname, deadTuples: Number(r.dead) })),
  };
}
