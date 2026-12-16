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
