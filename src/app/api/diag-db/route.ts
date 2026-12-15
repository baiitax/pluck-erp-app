import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * TEMPORARY diagnostic endpoint.
 *
 * Reports only *where* each database-style env var points (hostname + database
 * name), never credentials. Used once to prove which Neon project the Vercel
 * Neon integration is attached to; removed immediately afterwards.
 *
 * Returns 404 unless the x-diag-token header matches DIAG_TOKEN.
 */
function redact(raw: string | undefined): string {
  if (!raw) return '(unset)';
  try {
    const u = new URL(raw);
    return `${u.hostname}${u.pathname}`;
  } catch {
    return '(unparseable)';
  }
}

export async function GET(req: Request) {
  const expected = process.env.DIAG_TOKEN;
  if (!expected || req.headers.get('x-diag-token') !== expected) {
    return new NextResponse('Not Found', { status: 404 });
  }

  const keys = [
    'DATABASE_URL',
    'DATABASE_URL_UNPOOLED',
    'POSTGRES_URL',
    'POSTGRES_URL_NON_POOLING',
    'DIRECT_DATABASE_URL',
    'PLUCK_DATABASE_URL',
    'PLUCK_DIRECT_DATABASE_URL',
  ];

  return NextResponse.json({
    vercelEnv: process.env.VERCEL_ENV ?? '(none)',
    neonProjectId: process.env.NEON_PROJECT_ID ?? '(unset)',
    pgHost: process.env.PGHOST ?? '(unset)',
    pgHostUnpooled: process.env.PGHOST_UNPOOLED ?? '(unset)',
    pgDatabase: process.env.PGDATABASE ?? '(unset)',
    targets: Object.fromEntries(keys.map((k) => [k, redact(process.env[k])])),
    resolvedByApp: redact(process.env.PLUCK_DATABASE_URL || process.env.DATABASE_URL),
  });
}
