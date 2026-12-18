/**
 * Apply a SQL migration file over the app's own driver and record it in
 * `_prisma_migrations`. Exists because the Prisma CLI cannot reach the
 * Supabase pooler from this environment (it hangs on connect), while the
 * application driver (DB_SSL=require, single pooled connection) works.
 *
 *   npx tsx scripts/apply-migration.ts 0012_reconciliation_zero_count
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { splitSqlStatements } from './split-sql';

process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

(async () => {
  const name = process.argv[2];
  if (!name) throw new Error('Usage: apply-migration.ts <migration_dir_name>');
  const file = `prisma/migrations/${name}/migration.sql`;
  const sql = readFileSync(file, 'utf8');
  const checksum = createHash('sha256').update(sql).digest('hex');
  const { db } = await import('../src/lib/db');

  const existing = await db.$queryRawUnsafe<Array<{ migration_name: string; finished_at: Date | null }>>(
    `SELECT migration_name, finished_at FROM public._prisma_migrations WHERE migration_name = $1::text`, name,
  );
  if (existing.length > 0) {
    console.log(`${name} is already recorded (finished_at ${existing[0]!.finished_at ?? 'NULL'}). Nothing to do.`);
    process.exit(0);
  }

  // `splitSqlStatements` is dollar-quote / single-quote / comment aware, so a
  // `$$`-quoted PL/pgSQL body stays ONE statement. The old `split(';')` split a
  // function body down the middle.
  const statements = splitSqlStatements(sql);

  const startedAt = new Date();
  for (const stmt of statements) {
    await db.$executeRawUnsafe(stmt);
    console.log('applied:', stmt.replace(/\s+/g, ' ').slice(0, 90));
  }
  await db.$executeRawUnsafe(
    `INSERT INTO public._prisma_migrations
       (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
     VALUES (gen_random_uuid(), $1::text, now(), $2::text, NULL, NULL, $3::timestamptz, $4::int)`,
    checksum, name, startedAt.toISOString(), statements.length,
  );
  console.log(`recorded ${name} (${statements.length} statement(s))`);
  process.exit(0);
})().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
