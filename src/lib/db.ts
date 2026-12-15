import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '@/generated/prisma/client';
import { explicitPgTlsMode } from '@/lib/database-url';

/**
 * Prisma client singleton for Next.js App Router.
 *
 * Next.js hot-reloads server modules in development, which would otherwise
 * create a new `PrismaClient` (and a new pg connection pool) on every edit
 * until PostgreSQL refuses connections. We cache the instance on `globalThis`
 * so reloads reuse the same pool.
 *
 * Prisma ORM 7 is driver-adapter based: the pg pool is created by
 * `PrismaPg`. Pool sizing is controlled from the connection string
 * (`?connection_limit=10&pool_timeout=15`) or, more reliably here, by
 * `DB_POOL_MAX` — see `.env.example`.
 *
 * ── DEPLOYMENT NOTES (Neon serverless) ─────────────────────────────────────
 *
 * 1. POOL SIZE. `DATABASE_URL` points at Neon's pooled (PgBouncer) endpoint,
 *    which already multiplexes many clients onto few server connections. Every
 *    concurrent Vercel Function gets its OWN pool, so a `max` of 10 per
 *    instance multiplies into connection exhaustion ("remaining connection
 *    slots are reserved"). Serverless therefore defaults to 1.
 *
 * 2. COLD START. Neon suspends compute after a few minutes idle; resuming can
 *    take longer than the 5s pg default, so the first request after a quiet
 *    period used to fail with a connection timeout. The connect timeout is
 *    raised to 20s to absorb the resume.
 *
 * 3. `search_path` IS NOT RELIABLE ON THE POOLER. Neon's pooler has been
 *    observed handing sessions an EMPTY `search_path`, and it rejects
 *    `search_path` in the startup packet ("unsupported startup parameter in
 *    options"), so it cannot be pinned from the client. Raw SQL in this
 *    codebase is therefore ALWAYS schema-qualified (`public.<table>`) — see
 *    `scripts/qualify-sql-schema.py`, which enforces it. Prisma's own ORM
 *    queries are emitted qualified already. Never add an unqualified table
 *    reference to `$queryRaw`/`$executeRaw`.
 *
 * 4. `channel_binding` is stripped by `explicitPgTlsMode()` because
 *    node-postgres does not implement channel binding; Neon's dashboard adds
 *    the parameter to copy/paste connection strings.
 */

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/** Vercel sets `VERCEL=1` in every Function. */
const isServerless = process.env.VERCEL === '1' || process.env.AWS_LAMBDA_FUNCTION_NAME !== undefined;

function resolvePoolMax(): number {
  const configured = Number(process.env.DB_POOL_MAX);
  if (Number.isFinite(configured) && configured > 0) return Math.floor(configured);
  // A single connection per Function instance: the pooler multiplexes the rest.
  return isServerless ? 1 : 10;
}

function createPrismaClient(): PrismaClient {
  // `PLUCK_DATABASE_URL` WINS over `DATABASE_URL` when present.
  //
  // The Neon Vercel integration injects `DATABASE_URL` from its own store on
  // every deployment, which means the value cannot be corrected from the
  // project's environment settings — a patched value is silently replaced at
  // deploy time. That integration was pointed at a different (empty) Neon
  // database than the one this ERP is provisioned against, so the explicit
  // override is the deterministic way to pin the correct endpoint. Once the
  // integration is re-attached to the right Neon project, this variable can be
  // removed and `DATABASE_URL` will be used again.
  const connectionString = process.env.PLUCK_DATABASE_URL?.trim() || process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(
      '[pluck-agro/db] DATABASE_URL is not set. Copy .env.example to .env and configure your PostgreSQL 18 connection string.',
    );
  }

  // Pool sizing: 1 on serverless, 10 elsewhere. Set DB_POOL_MAX=1 when running
  // against a single-connection server (e.g. the embedded PGlite dev socket).
  const poolMax = resolvePoolMax();

  const adapter = new PrismaPg({
    connectionString: explicitPgTlsMode(connectionString),
    // Absorb a Neon compute resume instead of failing the first request.
    connectionTimeoutMillis: Number(process.env.DB_CONNECT_TIMEOUT_MS ?? 20_000),
    idleTimeoutMillis: poolMax === 1 ? 0 : 30_000,
    max: poolMax,
    // Detect half-open sockets left by an idle Lambda rather than hanging.
    keepAlive: true,
    allowExitOnIdle: isServerless,
  });

  return new PrismaClient({
    adapter,
    log:
      process.env.NODE_ENV === 'development'
        ? ['warn', 'error']
        : ['error'],
  });
}

export const db: PrismaClient =
  globalForPrisma.prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = db;
}

export default db;
