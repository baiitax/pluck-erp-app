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
 * (`?connection_limit=10&pool_timeout=15`) — see `.env.example`.
 */

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

function createPrismaClient(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error(
      '[pluck-agro/db] DATABASE_URL is not set. Copy .env.example to .env and configure your PostgreSQL 18 connection string.',
    );
  }

  // Pool sizing: 10 is the production default. Set DB_POOL_MAX=1 when running
  // against a single-connection server (e.g. the embedded PGlite dev socket).
  const poolMax = Number(process.env.DB_POOL_MAX ?? 10);

  const adapter = new PrismaPg({
    connectionString: explicitPgTlsMode(connectionString),
    // Match Prisma ORM 6-era guardrails: never hang forever on a dead DB.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: poolMax === 1 ? 0 : 30_000,
    max: poolMax,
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
