import { NextResponse } from 'next/server';

import { db } from '@/lib/db';
import { warmDatabase } from '@/lib/db-resilience';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
export const maxDuration = 30;

/**
 * Warm ping — the cheapest possible round trip, meant to run every few minutes.
 *
 * Neon suspends a compute after ~5 minutes idle, and the first query after a
 * suspend pays the resume. Firing `SELECT 1` more often than the suspend window
 * keeps the compute resident, so no user ever meets the resume latency.
 *
 * Design rules, because this endpoint is called very often:
 *   • one statement, no counts, no joins — it must cost nothing;
 *   • the response is two fields, so it can never be used to read the ledger;
 *   • no secrets: the only thing it proves is that the database answers.
 */
export async function GET() {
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
