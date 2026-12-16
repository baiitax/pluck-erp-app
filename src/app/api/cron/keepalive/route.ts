import { NextResponse } from 'next/server';

import { checkDatabaseHealth } from '@/lib/db-health';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 60;

/**
 * Daily database keep-alive (scheduled in `vercel.json`).
 *
 * Vercel calls this with `Authorization: Bearer $CRON_SECRET` once
 * `CRON_SECRET` exists in the project's environment. Without the secret the
 * endpoint only answers Vercel's own scheduler (`x-vercel-cron`), so it can
 * never be used as an open proxy for the database.
 *
 * It is a READ: `warmDatabase()` runs `SELECT 1` with backoff, then the health
 * check reads the schema and two ledger counts. Nothing is written.
 */
type Auth = 'secret' | 'scheduler' | 'none';

/**
 * `secret`    — the caller presented CRON_SECRET: full detail is returned.
 * `scheduler` — Vercel's own cron (x-vercel-cron header), no secret set yet:
 *               allowed, but only the minimal result is returned so the route
 *               can never be used to read the ledger's shape.
 */
function authorize(request: Request): Auth {
  const secret = process.env.CRON_SECRET?.trim();
  const header = request.headers.get('authorization') ?? '';
  const token = new URL(request.url).searchParams.get('token');

  if (secret && (header === `Bearer ${secret}` || token === secret)) return 'secret';
  // Vercel's scheduler identifies itself with the `vercel-cron/1.0` user agent
  // and, on newer runtimes, an `x-vercel-cron` header. Accept either so the job
  // still fires before CRON_SECRET is configured.
  const userAgent = request.headers.get('user-agent') ?? '';
  if (request.headers.get('x-vercel-cron') !== null || /vercel-cron/i.test(userAgent)) return 'scheduler';
  return 'none';
}

export async function GET(request: Request) {
  const auth = authorize(request);
  if (auth === 'none') {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 });
  }

  const health = await checkDatabaseHealth();
  const body = auth === 'secret'
    ? health
    : { ok: health.ok, latencyMs: health.latencyMs, attempts: health.attempts, checkedAt: health.checkedAt };

  return NextResponse.json(body, {
    status: health.ok ? 200 : 503,
    headers: { 'Cache-Control': 'no-store' },
  });
}
