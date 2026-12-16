import { NextResponse } from 'next/server';

import { db } from '@/lib/db';
import { warmDatabase } from '@/lib/db-resilience';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

/**
 * Warm ping — the cheapest possible round trip, meant to run every few minutes.
 *
 * Supabase suspends an idle project's pooler/compute, and the first query after
 * a suspend pays the resume. Firing `SELECT 1` more often than the suspend
 * window keeps it resident, so no user ever meets the resume latency.
 *
 * AUTHENTICATION: this endpoint wakes the database, so it must not be callable
 * by anyone who guesses the URL (it was, before — an unauthenticated 200). It
 * accepts either `Authorization: Bearer $CRON_SECRET` / `?token=$CRON_SECRET`
 * (what Vercel Cron sends once the secret is set) or Vercel's scheduler
 * headers. When CRON_SECRET is absent the scheduler headers are still accepted
 * so the job keeps working, but any other caller gets 401.
 *
 * Design rules, because it is called very often:
 *   • one statement, no counts, no joins — it must cost nothing;
 *   • the response is two fields, so it can never be read as ledger data;
 *   • no secrets: the only thing it proves is that the database answers.
 */
function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (secret) {
    const header = request.headers.get('authorization');
    const token = new URL(request.url).searchParams.get('token');
    return header === `Bearer ${secret}` || token === secret;
  }
  // No secret configured: only Vercel's own scheduler identity is accepted.
  return (
    request.headers.get('x-vercel-cron') !== null ||
    /vercel-cron/i.test(request.headers.get('user-agent') ?? '')
  );
}

export async function GET(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ ok: false, error: 'UNAUTHORIZED' }, { status: 401 });
  }

  const startedAt = Date.now();
  const warm = await warmDatabase(
    db as unknown as { $queryRawUnsafe: (q: string, ...v: unknown[]) => Promise<unknown> },
    { attempts: 2, baseDelayMs: 300, maxDelayMs: 1_000 },
  );

  return NextResponse.json(
    { ok: warm.ok, latencyMs: warm.latencyMs || Date.now() - startedAt },
    { status: warm.ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } },
  );
}
