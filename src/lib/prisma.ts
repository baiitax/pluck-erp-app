/**
 * ============================================================================
 *  PRISMA ENTRY POINT (canonical import path)
 * ----------------------------------------------------------------------------
 *  The client itself lives in `@/lib/db` (the historical path every service
 *  already imports). This module re-exports that same dual-runtime Proxy as
 *  `prisma` so Cloudflare-era code can use the conventional
 *  `import { prisma } from '@/lib/prisma'` without a second client, a second
 *  pool, or any call-site rewrites in the 60+ services that import `@/lib/db`.
 *
 *  Runtime behaviour (implemented in db.ts):
 *    • Cloudflare Workers — request-scoped PrismaPg adapter over a
 *      Hyperdrive-backed `pg` Pool (max: 1), cached on the request's
 *      AsyncLocalStorage context (WeakMap), ended via `ctx.waitUntil`.
 *    • Node (dev / Vitest / scripts) — the classic singleton pool over
 *      PLUCK_DATABASE_URL ?? DATABASE_URL.
 *  `prisma.$transaction(async (tx) => …)` with raw
 *  `SELECT … FOR UPDATE` works identically on both.
 * ============================================================================
 */

import { db } from '@/lib/db';

export const prisma = db;
export { db };
export default prisma;
