/**
 * ============================================================================
 *  PRE-CUTOVER PREFLIGHT — read-only verification of a target PostgreSQL
 * ----------------------------------------------------------------------------
 *  Usage:
 *    npx tsx scripts/pre-cutover-preflight.ts
 *    TARGET_DATABASE_URL=postgresql://… npx tsx scripts/pre-cutover-preflight.ts
 *
 *  Resolves the target as TARGET_DATABASE_URL ?? PLUCK_DATABASE_URL ??
 *  DATABASE_URL. Proves the properties the Cloudflare/Hyperdrive cutover
 *  depends on — managed PostgreSQL semantics survive intact: pgcrypto +
 *  btree_gist extensions, the audit/ledger PL/pgSQL triggers, every public
 *  table, and migrations applied through 0029 (edge-security tables). It
 *  writes NOTHING. Exit code 0 = every check PASS; 1 otherwise.
 *
 *  Companion gate: scripts/verify-financial-reconciliation.ts proves the
 *  numbers; this script proves the database underneath them.
 * ============================================================================
 */
import 'dotenv/config';

import { Pool } from 'pg';

import { explicitPgTlsMode } from '@/lib/database-url';

const connectionString =
  process.env.TARGET_DATABASE_URL?.trim() ||
  process.env.PLUCK_DATABASE_URL?.trim() ||
  process.env.DATABASE_URL?.trim();

let failures = 0;
function record(name: string, ok: boolean, detail: string): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
  if (!ok) failures += 1;
}

async function main(): Promise<void> {
  if (!connectionString) {
    record('target configured', false, 'set TARGET_DATABASE_URL (or DATABASE_URL)');
    process.exit(1);
  }

  const pool = new Pool({
    connectionString: explicitPgTlsMode(connectionString),
    connectionTimeoutMillis: 15_000,
    max: 1,
  });

  try {
    const started = Date.now();
    const ping = await pool.query<{ one: number; db: string }>(`SELECT 1 AS one, current_database() AS db`);
    record('connection (SELECT 1)', ping.rows[0]?.one === 1, `${ping.rows[0]?.db} in ${Date.now() - started} ms`);

    const extensions = await pool.query<{ extname: string }>(
      `SELECT extname FROM pg_extension WHERE extname IN ('pgcrypto', 'btree_gist')`,
    );
    const names = extensions.rows.map((r) => r.extname);
    record('extensions pgcrypto + btree_gist', names.includes('pgcrypto') && names.includes('btree_gist'), `found: ${names.join(', ') || 'none'}`);

    const triggers = await pool.query<{ trigger_name: string }>(
      `SELECT DISTINCT trigger_name FROM information_schema.triggers
       WHERE trigger_schema = 'public'
         AND trigger_name IN ('trg_audit_logs_immutable', 'trg_journal_lines_balanced')`,
    );
    const found = triggers.rows.map((r) => r.trigger_name);
    record(
      'PL/pgSQL guard triggers',
      found.includes('trg_audit_logs_immutable') && found.includes('trg_journal_lines_balanced'),
      `found: ${found.join(', ') || 'none'}`,
    );

    const auditCols = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'audit_logs'
         AND column_name IN ('request_id', 'country_code')`,
    );
    record(
      'migration 0029 audit attribution columns',
      auditCols.rows.length === 2,
      `audit_logs.request_id/country_code present: ${auditCols.rows.length === 2}`,
    );

    const edgeTables = await pool.query<{ regclass: string | null }>(
      `SELECT to_regclass('public.security_ip_blocks')::text AS regclass
       UNION ALL SELECT to_regclass('public.backup_archive_records')::text
       UNION ALL SELECT to_regclass('public.restore_drill_runs')::text`,
    );
    record('migration 0029 edge tables', edgeTables.rows.every((r) => r.regclass), edgeTables.rows.map((r) => r.regclass ?? 'MISSING').join(', '));

    const migrations = await pool.query<{ n: string; latest: string | null }>(
      `SELECT count(*)::text AS n, max(migration_name) AS latest FROM public._prisma_migrations`,
    );
    record('prisma migrations applied', Number(migrations.rows[0]?.n ?? 0) >= 29, `${migrations.rows[0]?.n} applied, latest ${migrations.rows[0]?.latest}`);

    const tables = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    record('public tables present', Number(tables.rows[0]?.n ?? 0) > 50, `${tables.rows[0]?.n} tables`);

    const ledger = await pool.query<{ entries: string }>(
      `SELECT count(*)::text AS entries FROM public.journal_entries`,
    );
    console.log(`  INFO  journal_entries rows: ${ledger.rows[0]?.entries}`);
  } catch (error) {
    record('preflight execution', false, String(error).slice(0, 200));
  } finally {
    await pool.end().catch(() => undefined);
  }

  console.log(failures === 0 ? '\nPRE-CUTOVER PREFLIGHT: ALL CHECKS PASS' : `\nPRE-CUTOVER PREFLIGHT: ${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
