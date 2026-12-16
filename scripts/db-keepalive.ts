/**
 * Manual equivalent of the daily Vercel cron.
 *
 *   npx tsx --env-file=.env scripts/db-keepalive.ts
 *
 * Exits 0 when the ledger answers, 1 when it does not — so CI or a local
 * scheduler can use it as a gate.
 */
import { db } from '@/lib/db';
import { checkDatabaseHealth } from '@/lib/db-health';

async function main() {
  const health = await checkDatabaseHealth();
  console.log(JSON.stringify(health, null, 2));
  await db.$disconnect().catch(() => undefined);
  process.exit(health.ok ? 0 : 1);
}

void main();
