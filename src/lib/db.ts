import fs from 'node:fs';

import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

import { PrismaClient } from '@/generated/prisma/client';
import { explicitPgTlsMode, toTransactionPooler } from '@/lib/database-url';
import { RETRYABLE_READ_OPERATIONS, withDbRetry } from '@/lib/db-resilience';
import { getCloudflareContextSafe, type CloudflareContextLike } from '@/lib/cloudflare';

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
const isServerless =
  process.env.VERCEL === '1' ||
  process.env.AWS_LAMBDA_FUNCTION_NAME !== undefined ||
  process.env.CLOUDFLARE_WORKERS === '1';


/**
 * Decide the `ssl` option for node-postgres.
 *
 * node-postgres only ever reads a TOP-LEVEL `ssl` option: `sslmode` in the URL
 * is parsed by pg-connection-string and then ignored by `ConnectionParameters`.
 * A Supabase URL without `sslmode` therefore connects in PLAINTEXT — which is
 * how this app was running against production.
 *
 * Supabase's pooler presents a certificate signed by its own private CA
 * ("Supabase Root 2021 CA"), so `sslmode=require` / `verify-full` fail with
 * "self-signed certificate in certificate chain" unless that CA is supplied.
 *
 * Precedence:
 *   1. `DB_SSL=disable`                        -> no TLS (local socket, trusted VPC)
 *   2. `DB_SSL=verify-full` + `DB_SSL_CA` (PEM) -> TLS verified against the CA
 *   3. `DB_SSL=require`                        -> TLS, no verification
 *   4. URL already names an sslmode            -> honour it
 *   5. remote host                             -> TLS, no verification
 *   6. loopback host                           -> no TLS
 */
function pgSslOption(connectionString: string): boolean | { rejectUnauthorized: boolean; ca?: string } {
  const mode = process.env.DB_SSL?.trim().toLowerCase();
  if (mode === 'disable' || mode === 'false' || mode === '0') return false;

  // PEM may be given inline (Vercel: no filesystem guarantee) or as a path
  // (local development, Docker image).
  let ca: string | undefined = process.env.DB_SSL_CA?.replace(/\\n/g, '\n').trim();
  if (ca && !ca.includes('BEGIN CERTIFICATE')) {
    try {
      ca = fs.readFileSync(ca, 'utf8');
    } catch {
      ca = undefined;
    }
  }

  if (mode === 'verify-full' || mode === 'verify-ca') {
    if (!ca) {
      throw new Error(
        '[pluck-agro/db] DB_SSL=verify-full needs DB_SSL_CA — the Supabase Root 2021 CA, as a PEM string or a file path.',
      );
    }
    return { rejectUnauthorized: true, ca };
  }
  if (mode === 'require') return { rejectUnauthorized: false };

  // Explicit URL configuration wins over the automatic default.
  try {
    const url = new URL(connectionString);
    const urlMode = url.searchParams.getAll('sslmode').at(-1);
    if (urlMode === 'disable') return false;
    if (urlMode === 'no-verify') return { rejectUnauthorized: false };
    if (urlMode === 'verify-full' || urlMode === 'verify-ca' || urlMode === 'require' || urlMode === 'prefer') {
      return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: false };
    }
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '::1') return false;
  } catch {
    // Not a URL: fall through to the environment-level default.
  }

  if (process.env.PGSSLMODE === 'disable') return false;
  // Remote host and no explicit choice: encrypt without verification. Same
  // posture as libpq `require`, and strictly better than plaintext.
  return { rejectUnauthorized: false };
}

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

  // Pool sizing: 3 on serverless, 10 elsewhere. Set DB_POOL_MAX=1 when running
  // against a single-connection server (e.g. the embedded PGlite dev socket).
  const poolMax = resolvePoolMax();

  // SUPABASE: always use the TRANSACTION pooler (:6543) at runtime.
  //
  // Vercel's Supabase integration writes its env vars onto the SESSION pooler
  // (:5432). Session mode pins one backend per client and refuses new clients
  // past Supavisor's `pool_size` (15) with
  //   FATAL: (EMAXCONNSESSION) max clients reached in session mode
  // — which is exactly what took the dashboard down under load: every
  // concurrent Function instance holds its own pg pool. Transaction mode
  // returns the backend at COMMIT, so the same load is absorbed.
  //
  // Rewriting here (rather than relying on the dashboard value alone) means a
  // re-attached integration or a re-pasted connection string cannot silently
  // reintroduce the cap. Migrations still use DIRECT_URL (session mode) via
  // prisma.config.direct.ts.
  const runtimeConnectionString = toTransactionPooler(connectionString);

  const adapter = new PrismaPg({
    connectionString: explicitPgTlsMode(runtimeConnectionString),
    // SUPABASE TLS: node-postgres must be TOLD to encrypt.
    //
    // pg-connection-string parses `sslmode` but node-postgres ignores the
    // parsed field — `ConnectionParameters` only ever reads a top-level `ssl`
    // option. A Supabase URL with no `sslmode` therefore connects in
    // PLAINTEXT, which is how this app was running. Supabase's pooler presents
    // a certificate signed by its own private CA ("Supabase Root 2021 CA"),
    // so `sslmode=require` / `verify-full` fail with "self-signed certificate in
    // certificate chain" unless that CA is supplied.
    //
    // `DB_SSL=verify-full` + `DB_SSL_CA` (PEM) gives encrypted, verified TLS.
    // `DB_SSL=require` encrypts without verification. Default: encrypt without
    // verification when the host is remote (same posture as libpq `require`),
    // which is strictly better than the plaintext connection in use today and
    // needs no extra configuration. Loopback / unix sockets stay unencrypted.
    ssl: pgSslOption(runtimeConnectionString),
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
 * ============================================================================
 *  CLOUDFLARE WORKERS — REQUEST-SCOPED CLIENT (OpenNext + Hyperdrive)
 * ----------------------------------------------------------------------------
 *  workerd isolates are long-lived and shared across requests, but an open
 *  TCP socket / pg Pool must never be: a pool created for request A and
 *  reused by request B leaks sessions, transaction state and credentials
 *  across tenants of the same isolate. So on Workers:
 *
 *    • the connection string comes from the Hyperdrive binding
 *      (`env.HYPERDRIVE.connectionString`, caching disabled at provisioning
 *      so SELECT … FOR UPDATE always sees committed state), falling back to
 *      PLUCK_DATABASE_URL ?? DATABASE_URL for `wrangler dev` without one;
 *    • each request gets its own `Pool({ max: 1, idleTimeoutMillis: 5000,
 *      connectionTimeoutMillis: 10000 })` wrapped in `PrismaPg`, because an
 *      isolate may handle many concurrent requests and Hyperdrive already
 *      multiplexes origins efficiently (one connection per request);
 *    • the client is cached in a WeakMap keyed by the OpenNext request
 *      context object — that context is minted per request and stored in
 *      AsyncLocalStorage by @opennextjs/cloudflare, so the cache entry dies
 *      with the request. NOTHING is written to globalThis on this path;
 *    • the pool is ended when it has been idle for 2s (timer reset on every
 *      acquire, so an open transaction is never cut), and the end is
 *      registered with `ctx.waitUntil(pool.end())` so the platform does not
 *      freeze the isolate mid-teardown. If a later query arrives after the
 *      pool ended (long-running render between queries), a fresh pool/client
 *      is created transparently.
 *
 *  Hyperdrive keeps 100% of PostgreSQL semantics — row locks, triggers,
 *  pgcrypto, btree_gist — because the Worker still talks real PostgreSQL;
 *  only the connection establishment is accelerated. `caching: disabled`
 *  is enforced by scripts/check-cloudflare-config.mjs at deploy time.
 * ============================================================================
 */
interface RequestClientEntry {
  client: PrismaClient;
  pool: Pool;
  ended: boolean;
  endTimer: ReturnType<typeof setTimeout> | null;
  resolveEnd: () => void;
}

const requestClients = new WeakMap<object, RequestClientEntry>();

function requestScopedClient(cf: CloudflareContextLike): PrismaClient {
  const key = cf as unknown as object;
  const existing = requestClients.get(key);
  if (existing && !existing.ended) return existing.client;

  const connectionString =
    cf.env.HYPERDRIVE?.connectionString ??
    process.env.PLUCK_DATABASE_URL?.trim() ??
    process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      '[pluck-agro/db] Cloudflare runtime has no HYPERDRIVE connectionString and DATABASE_URL is not set. ' +
        'Create the Hyperdrive binding (see docs/CLOUDFLARE_MIGRATION_RUNBOOK.md) or set DATABASE_URL.',
    );
  }

  const pool = new Pool({
    connectionString: explicitPgTlsMode(connectionString),
    max: 4,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis: 40000,
  });
  const adapter = new PrismaPg(pool);
  const client = withReadRetry(
    new PrismaClient({
      adapter,
      log: process.env.DB_LOG_QUERIES === '1' ? ['query', 'warn', 'error'] : ['error'],
    }),
  );

  let resolveEnd: () => void = () => undefined;
  const endPromise = new Promise<unknown>((resolve) => {
    resolveEnd = () => resolve(undefined);
  });

  const entry: RequestClientEntry = { client, pool, ended: false, endTimer: null, resolveEnd };
  const scheduleEnd = (delayMs: number) => {
    if (entry.endTimer) clearTimeout(entry.endTimer);
    entry.endTimer = setTimeout(() => {
      entry.ended = true;
      void pool
        .end()
        .catch(() => undefined)
        .finally(() => entry.resolveEnd());
    }, delayMs);
    if (typeof entry.endTimer.unref === 'function') entry.endTimer.unref();
  };
  pool.on('acquire', () => {
    if (entry.endTimer) clearTimeout(entry.endTimer);
  });
  pool.on('release', () => scheduleEnd(2_000));
  scheduleEnd(30_000); // pool created but never queried

  // Let the platform keep the isolate alive until teardown settles.
  try {
    cf.ctx?.waitUntil?.(endPromise);
  } catch {
    /* waitUntil is best-effort; idle timers still end the pool */
  }

  requestClients.set(key, entry);
  return client;
}

/** Which database runtime this process is using (health pages, diagnostics). */
export function databaseRuntimeKind(): 'cloudflare-workers' | 'node' {
  return getCloudflareContextSafe() ? 'cloudflare-workers' : 'node';
}

/**
 * Every read survives a dropped connection.
 *
 * The extension intercepts model reads and read-only raw SQL and replays them
 * through `withDbRetry`; `create`, `update`, `delete`, `upsert`, `*Many` and
 * `$transaction` pass straight through, so no write can ever be duplicated by
 * this layer.
 *
 * ThudflareContextSafe() ? 'cloudflare-workers' : 'node';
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
    // Cloudflare Workers: strictly per-request client (never globalThis).
    const cf = getCloudflareContextSafe();
    if (cf) return requestScopedClient(cf);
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
