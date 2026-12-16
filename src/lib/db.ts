import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '@/generated/prisma/client';
import { explicitPgTlsMode } from '@/lib/database-url';
import { RETRYABLE_READ_OPERATIONS, withDbRetry } from '@/lib/db-resilience';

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
 *
 * 5. TRANSIENT RETRY. Neon also CLOSES connections that a warm Lambda is still
 *    holding, and suspends the compute when no one queries it. Either shows up
 *    as P1001/P1017/57P01/ECONNRESET — a connection failure, not a data
 *    failure — and used to render "DATA UNAVAILABLE" on the first request after
 *    a quiet period. Read operations (and read-only raw SQL) are therefore
 *    replayed up to three times with exponential backoff through the
 *    `read-retry` extension below. Writes and `$transaction` are NEVER retried:
 *    a committed transaction whose acknowledgement was lost must not run twice.
 */

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/** Vercel sets `VERCEL=1` in every Function. */
const isServerless = process.env.VERCEL === '1' || process.env.AWS_LAMBDA_FUNCTION_NAME !== undefined;


function resolvePoolMax(): number {
  const configured = Number(process.env.DB_POOL_MAX);
  if (Number.isFinite(configured) && configured > 0) return Math.floor(configured);
  // Three connections per Function instance, not one.
  //
  // The control center fans out to ~48 statements across six engines. On a
  // single connection those run strictly one after another, so an instance
  // serving two or three concurrent views (a dashboard plus a report tab)
  // queues past the acquire timeout and the page renders DATA UNAVAILABLE —
  // the failure that looked like "the dashboard will not load". Three is still
  // small enough that the PgBouncer endpoint absorbs it.
  return isServerless ? 3 : 10;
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
      // `DB_LOG_QUERIES=1` adds statement logging: the only way to see the real
      // fan-out and latency of a heavy page (e.g. the control center) without a
      // profiler attached. Never enabled in a normal run.
      process.env.DB_LOG_QUERIES === '1'
        ? ['query', 'warn', 'error']
        : process.env.NODE_ENV === 'development'
          ? ['warn', 'error']
          : ['error'],
  });
}

/**
 * Every read survives a dropped connection.
 *
 * The extension intercepts model reads and read-only raw SQL and replays them
 * through `withDbRetry`; `create`, `update`, `delete`, `upsert`, `*Many` and
 * `$transaction` pass straight through, so no write can ever be duplicated by
 * this layer.
 *
 * The result is cast back to `PrismaClient` because the extension only changes
 * runtime behaviour, never the model surface — call sites keep full typing.
 */
export function withReadRetry(client: PrismaClient): PrismaClient {
  const extended = client.$extends({
    name: 'read-retry',
    query: {
      $allOperations({ operation, args, query }) {
        if (!RETRYABLE_READ_OPERATIONS.has(operation)) return query(args);
        return withDbRetry(() => query(args), {
          attempts: 3,
          baseDelayMs: 300,
          maxDelayMs: 3_000,
          onRetry: ({ attempt, delayMs, code }) => {
            console.warn(`[db] transient read failure, retry ${attempt} in ${delayMs}ms${code ? ` (${code})` : ''}`);
          },
        });
      },
    },
  });
  return extended as unknown as PrismaClient;
}

/**
 * The client is created on FIRST USE, not on import.
 *
 * Importing this module must never require a database. `next build` imports
 * every route while collecting page data — on a CI box, a Docker build or a
 * Cloudflare build there is no DATABASE_URL at that moment, and an eager client
 * there aborted the whole build:
 *
 *   Error: [pluck-agro/db] DATABASE_URL is not set
 *   Error: Failed to collect page data for /api/cron/warm
 *
 * A missing connection string is still a hard error, just at the moment a query
 * is actually attempted — where it can be reported instead of killing a build.
 */
function lazyClient(): PrismaClient {
  let client: PrismaClient | undefined;

  const resolve = (): PrismaClient => {
    if (client) return client;
    client = globalForPrisma.prisma ?? withReadRetry(createPrismaClient());
    if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = client;
    return client;
  };

  return new Proxy({} as PrismaClient, {
    get(_target, property, receiver) {
      const value = Reflect.get(resolve() as object, property, receiver);
      // Model delegates and `$` methods rely on `this`; keep them bound to the
      // real client rather than to the proxy.
      return typeof value === 'function' ? value.bind(resolve()) : value;
    },
    set(_target, property, value) {
      return Reflect.set(resolve() as object, property, value);
    },
    has(_target, property) {
      return Reflect.has(resolve() as object, property);
    },
    ownKeys() {
      return Reflect.ownKeys(resolve() as object);
    },
    getOwnPropertyDescriptor(_target, property) {
      return Reflect.getOwnPropertyDescriptor(resolve() as object, property);
    },
  });
}

export const db: PrismaClient = lazyClient();

export default db;
