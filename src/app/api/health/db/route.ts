import { NextResponse } from 'next/server';

import { checkDatabaseHealth } from '@/lib/db-health';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Minimal, public liveness probe for uptime monitors.
 *
 * Returns only whether the database answers and how long it took — never a
 * schema name, row count, credential or driver message. The detailed version
 * lives behind the cron secret at `/api/cron/keepalive`.
 */
export async function GET() {
  const health = await checkDatabaseHealth();
  return NextResponse.json(
    { ok: health.ok, latencyMs: health.latencyMs, attempts: health.attempts, checkedAt: health.checkedAt },
    { status: health.ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
