/**
 * ============================================================================
 *  PLUCK AGRO ALLIED LIMITED — LEGACY ARCHIVE → JSON SOURCE EXPORTER
 *  ---------------------------------------------------------------------------
 *  The forensic MySQL → PostgreSQL ETL (`scripts/etl-mysql-to-pg.ts`) reads
 *  either a live MySQL server or an offline JSON dump (`--from-json=`).
 *
 *  When the original MySQL host is gone, the raw legacy rows survive in this
 *  database under the `legacy_mysql_archive` schema. This script exports that
 *  schema into the exact JSON shape the ETL expects, so the transform can be
 *  re-run faithfully without the MySQL server.
 *
 *  Usage:
 *      npx tsx scripts/archive-to-json.ts                 # -> .etl/legacy-archive.json
 *      npx tsx scripts/archive-to-json.ts --out=/tmp/x.json
 *
 *  Requires DATABASE_URL. Reads only; never writes to PostgreSQL.
 * ============================================================================
 */

import 'dotenv/config';

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';

const ARCHIVE_SCHEMA = 'legacy_mysql_archive';

/**
 * Tables the ETL reads, mapped to the archive table that holds them.
 * `bank_accounts` is the legacy MySQL table name; the archive kept it as
 * `bank_info`, so it is aliased here.
 */
const TABLES: Record<string, string> = {
  employee_table: 'employee_table',
  product_category: 'product_category',
  supplier_sheet: 'supplier_sheet',
  customer_sheet: 'customer_sheet',
  bank_accounts: 'bank_info',
  bank_closing_balance: 'bank_closing_balance',
  stock_sheet: 'stock_sheet',
  daily_log_sheet: 'daily_log_sheet',
  credit_sheet: 'credit_sheet',
  purchase_order: 'purchase_order',
  payment_records: 'payment_records',
  expense_cat: 'expense_cat',
  general_expenses: 'general_expenses',
  logistics_expenses: 'logistics_expenses',
  // Not consumed by the ETL's entity steps, but exported so the FX backfill
  // (`migrateFxRates`) has its source rows available offline.
  dollar_rate: 'dollar_rate',
};

/**
 * The ERP already holds curated staff accounts whose login emails and staff
 * codes differ from the legacy MySQL rows (`m.talle@…` vs
 * `musaddiq.talle@…`). The ETL matches users on email OR staff code, so
 * without this map it would create a SECOND account per person.
 *
 * Each alias is the legacy email → the existing ERP email, matched on the
 * human name recorded in `employee_table.staff_name`. Remapping the source
 * email lets the ETL update the real account in place instead of duplicating.
 */
const EMAIL_ALIASES: Record<string, string> = {
  'm.talle@pluckagro.com': 'musaddiq.talle@pluckagro.com', // Musaddiq AB Talle
  'mb.talle@pluckagro.com': 'muzammil.talle@pluckagro.com', // Muzammil Ado Bala
  'a.rabiu@pluckagro.com': 'abdulrashid.rabiu@pluckagro.com', // Abdulrashid Rabiu
  'baita@pluckagro.com': 'mujahid.baita@pluckagro.com', // Mujahid Baita
  'abdullahiibrahim223311@gmail.com': 'abdullahi@pluckagro.com', // Abdullahi Ibrahim
  // surayyabala@pluckagro.com has no ERP account yet — it is intentionally
  // NOT aliased so the ETL creates it.
};

async function main(): Promise<void> {
  const outArg = process.argv.find((a) => a.startsWith('--out='));
  const outPath = resolve(outArg ? outArg.slice('--out='.length) : '.etl/legacy-archive.json');

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required.');

  const client = new pg.Client({ connectionString });
  await client.connect();

  const dump: Record<string, Array<Record<string, unknown>>> = {};
  let totalRows = 0;

  try {
    for (const [target, source] of Object.entries(TABLES)) {
      const exists = await client.query<{ n: string }>(
        `select count(*)::text as n from information_schema.tables
          where table_schema = $1 and table_name = $2`,
        [ARCHIVE_SCHEMA, source],
      );
      if (exists.rows[0]?.n === '0') {
        console.warn(`  ! ${ARCHIVE_SCHEMA}.${source} missing — ${target} skipped`);
        continue;
      }

      const { rows } = await client.query(`select * from "${ARCHIVE_SCHEMA}"."${source}"`);
      dump[target] = rows as Array<Record<string, unknown>>;
      totalRows += rows.length;
      console.log(`  ✓ ${target.padEnd(20)} ← ${ARCHIVE_SCHEMA}.${source.padEnd(20)} ${rows.length} rows`);
    }
  } finally {
    await client.end();
  }

  // Align legacy staff emails with the curated ERP accounts.
  const staff = dump.employee_table;
  if (staff) {
    for (const row of staff) {
      const raw = typeof row.email === 'string' ? row.email.trim().toLowerCase() : '';
      const mapped = EMAIL_ALIASES[raw];
      if (mapped) {
        console.log(`  ↺ staff email ${raw} → ${mapped} (existing ERP account)`);
        row.email = mapped;
      }
    }
  }

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(dump, null, 2), 'utf8');

  console.log(`\n✓ Wrote ${totalRows} rows across ${Object.keys(dump).length} tables → ${outPath}`);
}

main().catch((err) => {
  console.error('\n✗ Archive export failed:', err);
  process.exit(1);
});
