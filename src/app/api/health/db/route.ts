import { NextResponse } from 'next/server';

import { checkDatabaseHealth } from '@/lib/db-health';
import { checkPublicPrivileges } from '@/lib/db-privilege-probe';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Minimal, public liveness probe for uptime monitors.
 *
 * Returns only whether the database answers and how long it took — never a
 * schema name, row count, credential or driver message. The detailed version
 * lives behind the cron secret at `/api/cron/keepalive`.
 *
 * One added boolean: whether the `anon` privilege lockdown from migration
 * 0008 is in force (`privilegesLockedDown`). It is a state flag, not schema
 * detail — the same shape as `ok` — and lets a monitor alert if the lockdown
 * is ever rolled back or the migration is not applied to a fresh database.
 */
export async function GET() {
  const [health, privileges] = await Promise.all([
    checkDatabaseHealth(),
    checkPublicPrivileges(),
  ]);
  return NextResponse.json(
    {
      ok: health.ok,
      latencyMs: health.latencyMs,
      attempts: health.attempts,
      checkedAt: health.checkedAt,
      privilegesLockedDown: privileges.anonLockedDown && !privileges.viewsExposed,
    },
    { status: health.ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
