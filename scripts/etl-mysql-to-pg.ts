/**
 * ============================================================================
 *  PLUCK AGRO ALLIED LIMITED — FORENSIC MySQL → PostgreSQL ETL
 *  ---------------------------------------------------------------------------
 *  Usage:
 *      npx tsx scripts/etl-mysql-to-pg.ts            # full migration
 *      npx tsx scripts/etl-mysql-to-pg.ts --dry-run  # read + classify, no writes
 *      npx tsx scripts/etl-mysql-to-pg.ts --only=users,stock_sheet,...
 *
 *  Reads the legacy `pluckag1_erp_system` MySQL database via `mysql2/promise`
 *  and writes cleaned, constraint-safe records into PostgreSQL through Prisma.
 *
 *  IDEMPOTENCY — every entity is upserted on its natural unique key
 *  (staff_code, legacy_code, name, stock_ref, log_ref, transaction_ref,
 *  payment_ref, expense_ref …). Re-running the script converges on the same
 *  state and never duplicates a row. Each run appends a single
 *  `ETL_IMPORT` audit record per migrated entity type.
 *
 *  LEGACY ANOMALIES RESOLVED (see scripts/etl-legacy.ts for the pure rules):
 *    1. employee_table  → users        bcrypt $2y$→$2b$, plaintext → bcrypt(12)
 *                                      + must_change_password; role mapping.
 *    2. products/suppliers/customers/bank_accounts → trim, unescape, keep
 *                                      legacy_code, auto-register orphan
 *                                      supplier names referenced by ledgers.
 *    3. stock_sheet     → stock_purchases + stock_reconciliations
 *                                      '0000-00-00' / 'NILL' closing-stock
 *                                      rows become OPENING reconciliations
 *                                      (dated 2024-12-31) at CLEAN / WASTE
 *                                      stage — never raw purchases.
 *    4. daily_log_sheet → daily_cleaning_logs + stock_reconciliations
 *                                      raw_qty = 0 or negative by-product
 *                                      cells become signed reconciliation
 *                                      postings; the log stays non-negative.
 *    5. credit_sheet    → supplier_advances  positive → DISBURSEMENT,
 *                                      negative → REFUND (positive amount,
 *                                      sign −1 in the signed ledger).
 *    6. payment_records → payable_settlements vs customer_payments
 *                                      by ref match; PO payment_status
 *                                      recomputed from actual receipts.
 *    7. expense_cat / general_expenses / logistics_expenses
 *                        → expense_categories (canonical, deduped) + expenses
 *                                      with deterministic CostBucket.
 *
 *  Requires: MYSQL_HOST, MYSQL_PORT, MYSQL_USER, MYSQL_PASSWORD,
 *            MYSQL_DATABASE (default pluckag1_erp_system), DATABASE_URL.
 * ============================================================================
 */

import 'dotenv/config';

import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import bcrypt from 'bcryptjs';
import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../src/generated/prisma/client.js';
import {
  WASTE_FIELD_TO_GRADE,
  bucketForLogisticsCategory,
  buildPayableRefMap,
  buildPoMatcher,
  canonicalCategory,
  classifyLegacyPassword,
  classifyPaymentRecord,
  classifyStockSheetRow,
  cleanEmail,
  cleanText,
  cleanTextOrEmpty,
  entityKey,
  fallbackEmail,
  isOrphanSupplierReference,
  isZeroOrNullDate,
  legacyDecimal,
  mapLegacyRole,
  mapProductGrade,
  hasExplicitGrade,
  legacyCodeDigits,
  mintLegacyCode,
  normaliseAdvanceEntry,
  normaliseBcryptPrefix,
  OPENING_STOCK_DATE,
  orphanSupplierCode,
  parseLegacyDate,
  poDigits,
  productNameForGrade,
  recomputePaymentStatus,
  splitDailyLog,
  staffCodeFrom,
  type CostBucketName,
  type DailyLogFields,
} from './etl-legacy.js';

// ---------------------------------------------------------------------------
//  Clients
// ---------------------------------------------------------------------------

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL!,
  max: Number(process.env.DB_POOL_MAX ?? 1),
  idleTimeoutMillis: 0,
});
const db = new PrismaClient({ adapter });

const DRY_RUN = process.argv.includes('--dry-run');
const ONLY = (() => {
  const arg = process.argv.find((a) => a.startsWith('--only='));
  return arg ? new Set(arg.slice('--only='.length).split(',').map((s) => s.trim())) : null;
})();
const wants = (step: string) => !ONLY || ONLY.has(step);

function mysqlConfig() {
  return {
    host: process.env.MYSQL_HOST ?? '127.0.0.1',
    port: Number(process.env.MYSQL_PORT ?? 3306),
    user: process.env.MYSQL_USER ?? 'root',
    password: process.env.MYSQL_PASSWORD ?? '',
    database: process.env.MYSQL_DATABASE ?? 'pluckag1_erp_system',
    dateStrings: true,
    multipleStatements: false,
    connectTimeout: 10_000,
  };
}

type Row = Record<string, unknown>;

/** Case/underscore-insensitive field getter over a legacy MySQL row. */
function cell(row: Row, ...names: string[]): unknown {
  const lower = new Map(Object.keys(row).map((k) => [k.toLowerCase().replace(/[^a-z0-9]/g, ''), k]));
  for (const n of names) {
    const key = n.toLowerCase().replace(/[^a-z0-9]/g, '');
    const actual = lower.get(key);
    if (actual !== undefined) return row[actual];
  }
  return null;
}

function firstCell(row: Row, names: string[], fallback: unknown = null): unknown {
  const v = cell(row, ...names);
  return v === null || v === undefined ? fallback : v;
}

/**
 * Offline source: `--from-json=<file>` reads a JSON dump shaped as
 * `{ "employee_table": [...], "stock_sheet": [...], ... }` instead of opening
 * a MySQL connection. Used for offline migrations and for exercising the full
 * pipeline in CI without a MySQL server.
 */
const FROM_JSON = (() => {
  const arg = process.argv.find((a) => a.startsWith('--from-json='));
  return arg ? arg.slice('--from-json='.length) : null;
})();

let jsonSource: Record<string, Row[]> | null = null;

async function loadJsonSource(): Promise<void> {
  if (!FROM_JSON) return;
  const { readFile } = await import('node:fs/promises');
  const raw = await readFile(FROM_JSON, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== 'object' || parsed === null) throw new Error('--from-json file must contain an object of tables.');
  jsonSource = parsed as Record<string, Row[]>;
  console.log(`  source : JSON dump ${FROM_JSON} (tables: ${Object.keys(jsonSource).join(', ')})`);
}

/** Fetch a whole small/medium table, tolerating a missing table. */
async function fetchTable(conn: mysql.Connection | null, table: string): Promise<Row[]> {
  if (jsonSource) {
    const rows = jsonSource[table];
    if (!rows) {
      console.warn(`  ! legacy table \`${table}\` not present in JSON dump — skipped`);
      return [];
    }
    return rows;
  }
  if (!conn) throw new Error('No legacy data source configured.');
  try {
    const [rows] = await conn.query<RowDataPacket[]>(`SELECT * FROM \`${table}\``);
    return rows as Row[];
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === 'ER_NO_SUCH_TABLE' || code === 'ER_BAD_DB_ERROR') {
      console.warn(`  ! legacy table \`${table}\` not present — skipped`);
      return [];
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
//  Run ledger (for the audit trail + summary)
// ---------------------------------------------------------------------------

interface Counters {
  inserted: number;
  updated: number;
  skipped: number;
  transformed: number;
  rejected: number;
}
const stats: Record<string, Counters> = {};
const rejections: Array<{ table: string; ref: string; reason: string }> = [];
const notes: string[] = [];

function tally(bucket: string, key: keyof Counters, n = 1): void {
  const c = (stats[bucket] ??= { inserted: 0, updated: 0, skipped: 0, transformed: 0, rejected: 0 });
  c[key] += n;
}

function reject(table: string, ref: string, reason: string): void {
  tally(table, 'rejected');
  rejections.push({ table, ref, reason });
}

const BCRYPT_COST = 12;

// ---------------------------------------------------------------------------
//  Step 0 — FX rates (dollar_rate → fx_rates)
// ---------------------------------------------------------------------------

/**
 * The legacy `dollar_rate` table is the ONLY historical source of the NGN/USD
 * rate. It was never migrated, which left `fx_rates` empty — and because
 * `getClosingFxRate()` (src/services/fx-engine.ts) is deliberately fail-closed,
 * an empty registry makes every USD-aware engine throw
 * `DataUnavailableException` ("DATA UNAVAILABLE — SOURCE QUERY FAILED") across
 * the Executive Dashboard, Liquidity, CFO Control Center and Management Report.
 *
 * This step must run FIRST: later steps read the closest rate on or before a
 * payment/shipment date (`fxRateAtReceipt`) and will book the wrong value (or
 * fail) if the registry is still empty.
 *
 * Duplicate `effective_date` values exist in the legacy data (e.g. 2025-12-17
 * carries both 1452.00 and 1250.00). One rate per day is kept — the row with
 * the latest `created_date`, i.e. the most recently recorded correction.
 */
async function migrateFxRates(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'dollar_rate');
  console.log(`▸ fx_rates ← dollar_rate (${rows.length} rows)`);

  // Collapse to one rate per calendar day, preferring the latest recording.
  const byDate = new Map<string, { rate: string; createdAt: Date; legacyId: string }>();
  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const legacyId = cleanTextOrEmpty(firstCell(r, ['id', 'dollar_id', 'rate_id'])) || `FX-LEG-${seq}`;
    const rawDate = firstCell(r, ['effective_date', 'date', 'rate_date', 'created_date']);
    const rawRate = firstCell(r, ['rate', 'ngn_per_usd', 'dollar_rate', 'exchange_rate']);

    // `parseLegacyDate` throws `LegacyZeroDateError` on '0000-00-00' / 'NILL'.
    let effectiveDate: Date;
    try {
      effectiveDate = parseLegacyDate(rawDate);
    } catch {
      reject('dollar_rate', legacyId, `Unparseable effective_date (${String(rawDate)}).`);
      continue;
    }
    const rate = legacyDecimal(rawRate);
    if (!rate.isFinite() || rate.lte(0)) {
      reject('dollar_rate', legacyId, `Non-positive or unparseable rate (${String(rawRate)}).`);
      continue;
    }

    const day = effectiveDate.toISOString().slice(0, 10);
    let recordedAt = effectiveDate;
    try {
      recordedAt = parseLegacyDate(firstCell(r, ['created_date', 'created_at'])) ?? effectiveDate;
    } catch {
      recordedAt = effectiveDate;
    }
    const candidate = { rate: rate.toFixed(4), createdAt: recordedAt, legacyId };

    const seen = byDate.get(day);
    if (seen) {
      notes.push(
        `dollar_rate: duplicate effective_date ${day} — kept ${(seen.createdAt >= recordedAt ? seen : candidate).rate} ` +
          `(latest recorded), dropped ${(seen.createdAt >= recordedAt ? candidate : seen).rate}.`,
      );
      tally('fx_rates', 'transformed');
      if (seen.createdAt >= recordedAt) continue;
    }
    byDate.set(day, candidate);
  }

  for (const [day, { rate, createdAt, legacyId }] of [...byDate].sort(([a], [b]) => a.localeCompare(b))) {
    if (DRY_RUN) {
      tally('fx_rates', 'skipped');
      continue;
    }

    const effectiveDate = new Date(`${day}T00:00:00.000Z`);
    const existing = await db.fxRate.findFirst({ where: { effectiveDate } });

    if (existing) {
      // Idempotent: converge on the legacy rate without duplicating the day.
      if (existing.rateNgnPerUsd.toFixed(4) === rate) {
        tally('fx_rates', 'skipped');
        continue;
      }
      await db.fxRate.update({
        where: { id: existing.id },
        data: { rateNgnPerUsd: rate, source: `legacy dollar_rate #${legacyId}`, createdAt },
      });
      tally('fx_rates', 'updated');
      continue;
    }

    await db.fxRate.create({
      data: {
        rateNgnPerUsd: rate,
        effectiveDate,
        source: `legacy dollar_rate #${legacyId}`,
        createdAt,
      },
    });
    tally('fx_rates', 'inserted');
  }

  if (!DRY_RUN) {
    const latest = await db.fxRate.findFirst({ orderBy: { effectiveDate: 'desc' } });
    if (latest) {
      notes.push(
        `fx_rates: latest rate is ${latest.rateNgnPerUsd.toFixed(4)} effective ${latest.effectiveDate
          .toISOString()
          .slice(0, 10)} — record a current rate in Treasury → FX Rates so USD valuations are not stale.`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
//  Step 1 — users (employee_table)
// ---------------------------------------------------------------------------

const usersByLegacyId = new Map<string, string>(); // legacy id → new uuid
let actorId: string | null = null; // CFO/Director/first user for createdById

async function migrateUsers(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'employee_table');
  if (rows.length === 0) return;
  console.log(`▸ users ← employee_table (${rows.length} rows)`);

  const takenEmails = new Set((await db.user.findMany({ select: { email: true } })).map((u) => u.email));
  const takenCodes = new Set((await db.user.findMany({ select: { staffCode: true } })).map((u) => u.staffCode));

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const legacyId = cleanTextOrEmpty(firstCell(r, ['id', 'employee_id', 'emp_id', 'staff_id']));
    const fullName = cleanText(firstCell(r, ['full_name', 'name', 'fullname', 'employee_name', 'names'])) ?? `Legacy Staff ${seq}`;
    const rawEmail = cleanEmail(firstCell(r, ['email', 'email_address', 'mail']));
    let staffCode = staffCodeFrom({ staffCode: firstCell(r, ['staff_code', 'staffcode', 'code', 'username']), id: legacyId, email: rawEmail }, seq);
    if (takenCodes.has(staffCode)) staffCode = `${staffCode}-${seq}`;
    const email = rawEmail ?? fallbackEmail(staffCode, fullName, takenEmails);
    const phone = cleanText(firstCell(r, ['phone', 'phone_number', 'mobile', 'telephone', 'gsm']));
    const role = mapLegacyRole(firstCell(r, ['role', 'designation', 'position', 'user_role', 'level', 'post']));
    const activeRaw = firstCell(r, ['is_active', 'active', 'status', 'isactive'], '1');
    const activeStr = String(activeRaw).toLowerCase().trim();
    const isActive = !(activeStr === '0' || activeStr === 'inactive' || activeStr === 'false' || activeStr === 'disabled');

    // ---- password upgrade ----
    const pwCell = firstCell(r, ['password', 'pass', 'password_hash', 'pwd', 'user_password']);
    const pw = classifyLegacyPassword(pwCell);

    if (DRY_RUN) {
      if (pw.kind === 'PLAINTEXT' || pw.kind === 'EMPTY' || pw.kind === 'BCRYPT_PHP') tally('users', 'transformed');
      tally('users', 'skipped');
      if (legacyId) usersByLegacyId.set(legacyId, `dry-${legacyId}`);
      continue;
    }

    const existing = await db.user.findFirst({ where: { OR: [{ staffCode }, { email }] } });

    // Idempotency: re-hashing a plaintext legacy password with a fresh salt
    // would mutate the row on every run. If the account is already on a
    // bcrypt hash with must_change_password set, leave the credential alone.
    const alreadyMigrated =
      existing !== null &&
      /^\$2[aby]\$/.test(existing.passwordHash) &&
      existing.mustChangePassword === true &&
      (pw.kind === 'PLAINTEXT' || pw.kind === 'EMPTY');

    let passwordHash: string;
    let mustChangePassword: boolean;

    if (alreadyMigrated) {
      passwordHash = existing.passwordHash;
      mustChangePassword = true;
      tally('users', 'skipped');
    } else if (pw.kind === 'BCRYPT_PHP') {
      passwordHash = normaliseBcryptPrefix(pw.value);
      mustChangePassword = false;
      tally('users', 'transformed');
    } else if (pw.kind === 'BCRYPT_NODE') {
      passwordHash = pw.value;
      mustChangePassword = false;
    } else if (pw.kind === 'PLAINTEXT') {
      passwordHash = await bcrypt.hash(pw.value, BCRYPT_COST);
      mustChangePassword = true;
      tally('users', 'transformed');
    } else {
      // No usable credential: a random secret nobody knows, forced change.
      passwordHash = await bcrypt.hash(`RESET-${staffCode}-${Date.now()}`, BCRYPT_COST);
      mustChangePassword = true;
      tally('users', 'transformed');
    }

    if (existing) {
      const u = await db.user.update({
        where: { id: existing.id },
        data: { fullName, email, phone, role, isActive, passwordHash, mustChangePassword },
      });
      tally('users', 'updated');
      if (legacyId) usersByLegacyId.set(legacyId, u.id);
    } else {
      const u = await db.user.create({
        data: { staffCode, fullName, email, phone, role, isActive, passwordHash, mustChangePassword },
      });
      tally('users', 'inserted');
      if (legacyId) usersByLegacyId.set(legacyId, u.id);
    }
    takenEmails.add(email);
    takenCodes.add(staffCode);
  }

  // Pick an actor for created-by defaults: prefer CFO, then DIRECTOR, then any active user.
  const actor = await db.user.findFirst({ where: { isActive: true }, orderBy: { role: 'asc' } });
  actorId = actor?.id ?? null;
  if (!actorId) notes.push('No active user exists — run the seed or migrate employee_table first; created-by defaults will be null.');
}

function resolveActor(legacyStaffRef: unknown): string | null {
  const ref = cleanTextOrEmpty(legacyStaffRef);
  if (ref) {
    const hit = usersByLegacyId.get(ref);
    if (hit) return hit;
  }
  return actorId;
}

// ---------------------------------------------------------------------------
//  Step 2 — master entities
// ---------------------------------------------------------------------------

const productByLegacy = new Map<string, string>();
const productByKey = new Map<string, string>();
const productByGrade = new Map<string, string>();

const supplierByLegacy = new Map<string, string>();
const supplierByKey = new Map<string, string>();

const customerByLegacy = new Map<string, string>();
const customerByKey = new Map<string, string>();

const bankByLegacy = new Map<string, string>();
const bankByKey = new Map<string, string>();

async function migrateProducts(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'product_category');
  console.log(`▸ products ← product_category (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    // `product_category.product_id` (e.g. `Plck-Prd-0001`) is the code every
    // other legacy table references; the numeric `id` must not become the key.
    const legacyCode = cleanText(firstCell(r, ['legacy_code', 'product_code', 'product_id', 'code', 'category_id', 'id']));
    const nameRaw = cleanText(firstCell(r, ['name', 'product_name', 'category', 'product', 'title']));
    if (!legacyCode && !nameRaw) {
      reject('products', `row#${seq}`, 'No legacy code or product name.');
      continue;
    }
    const grade = mapProductGrade(nameRaw, legacyCode);
    const name = nameRaw ?? productNameForGrade(grade);
    const code = legacyCode ?? mintLegacyCode('Plck-Prd', seq);
    const nrvRaw = legacyDecimal(firstCell(r, ['waste_nrv', 'nrv', 'waste_nrv_per_kg', 'default_waste_nrv'], 0));
    const nrv = nrvRaw.gt(0) ? nrvRaw.toFixed(2) : defaultWasteNrv(grade);
    const description = cleanText(firstCell(r, ['description', 'note', 'notes']));

    if (DRY_RUN) {
      tally('products', 'skipped');
      productByLegacy.set(code, code);
      continue;
    }

    const existing = await db.product.findUnique({ where: { legacyCode: code } });
    const rec = existing
      ? await db.product.update({ where: { id: existing.id }, data: { grade, name, description, defaultWasteNrvPerKg: nrv } })
      : await db.product.create({ data: { legacyCode: code, grade, name, description, defaultWasteNrvPerKg: nrv } });
    tally('products', existing ? 'updated' : 'inserted');
    productByLegacy.set(code, rec.id);
    productByKey.set(entityKey(name), rec.id);
    if (!productByGrade.has(grade)) productByGrade.set(grade, rec.id);
  }
}

function defaultWasteNrv(grade: string): string {
  // Sensible per-grade default NRV (NGN/kg); products can be re-rated later.
  switch (grade) {
    case 'GR_I':
      return '1200.00';
    case 'GR_II':
      return '1000.00';
    case 'GR_II_SPECIAL':
      return '1100.00';
    case 'PP':
      return '1500.00';
    default:
      return '800.00';
  }
}

/** Find a product by legacy code → exact name → grade → first product. */
async function ensureProduct(legacyCode: string | null, rawName: string | null): Promise<string> {
  if (legacyCode && productByLegacy.has(legacyCode)) return productByLegacy.get(legacyCode)!;
  const key = entityKey(rawName);
  if (key && productByKey.has(key)) return productByKey.get(key)!;

  const grade = mapProductGrade(rawName, legacyCode);
  if (productByGrade.has(grade)) return productByGrade.get(grade)!;

  // Auto-create a product for an unlisted grade/code so the FK holds.
  const code = legacyCode ?? mintLegacyCode('Plck-Prd', productByLegacy.size + 1);
  const name = cleanText(rawName) ?? productNameForGrade(grade);
  const rec = await db.product.upsert({
    where: { legacyCode: code },
    create: { legacyCode: code, grade, name, defaultWasteNrvPerKg: defaultWasteNrv(grade) },
    update: {},
  });
  tally('products', 'inserted');
  productByLegacy.set(code, rec.id);
  productByKey.set(entityKey(name), rec.id);
  if (!productByGrade.has(grade)) productByGrade.set(grade, rec.id);
  return rec.id;
}

async function migrateSuppliers(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'supplier_sheet');
  console.log(`▸ suppliers ← supplier_sheet (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const name = cleanText(firstCell(r, ['name', 'supplier_name', 'supplier', 'company', 'company_name']));
    if (!name) {
      reject('suppliers', `row#${seq}`, 'Blank supplier name.');
      continue;
    }
    const legacyCode = cleanText(firstCell(r, ['id', 'legacy_code', 'supplier_code', 'code']));
    const key = entityKey(name);
    const data = {
      name,
      contactName: cleanText(firstCell(r, ['contact_name', 'contact', 'contact_person'])),
      phone: cleanText(firstCell(r, ['phone', 'phone_number', 'mobile', 'telephone'])),
      email: cleanEmail(firstCell(r, ['email', 'email_address'])),
      addressLine1: cleanText(firstCell(r, ['address', 'address_1', 'address_line1'])),
      addressLine2: cleanText(firstCell(r, ['address_2', 'address_line2'])),
      city: cleanText(firstCell(r, ['city', 'town'])),
      state: cleanText(firstCell(r, ['state'])),
      country: cleanText(firstCell(r, ['country'])) ?? 'Nigeria',
      bankName: cleanText(firstCell(r, ['bank_name', 'bank'])),
      bankAccountName: cleanText(firstCell(r, ['account_name', 'bank_account_name'])),
      bankAccountNumber: cleanText(firstCell(r, ['account_number', 'bank_account_number', 'acct_no'])),
      bankSortCode: cleanText(firstCell(r, ['sort_code', 'bank_sort_code'])),
      notes: cleanText(firstCell(r, ['notes', 'note', 'remarks'])),
    };

    if (DRY_RUN) {
      tally('suppliers', 'skipped');
      if (legacyCode) supplierByLegacy.set(legacyCode, legacyCode);
      supplierByKey.set(key, legacyCode ?? key);
      continue;
    }

    const existingByCode = legacyCode ? await db.supplier.findUnique({ where: { legacySupplierCode: legacyCode } }) : null;
    const existingByName = existingByCode ?? (await db.supplier.findFirst({ where: { name } }));
    const rec = existingByName
      ? await db.supplier.update({ where: { id: existingByName.id }, data: { ...data, legacySupplierCode: existingByName.legacySupplierCode ?? legacyCode } })
      : await db.supplier.create({ data: { ...data, legacySupplierCode: legacyCode ?? mintLegacyCode('Plck-Spl', seq) } });
    tally('suppliers', existingByName ? 'updated' : 'inserted');
    if (legacyCode) supplierByLegacy.set(legacyCode, rec.id);
    if (rec.legacySupplierCode) supplierByLegacy.set(rec.legacySupplierCode, rec.id);
    supplierByKey.set(key, rec.id);
    supplierByKey.set(entityKey(rec.name), rec.id);
  }
}

/** Auto-register a supplier referenced by a ledger but absent from the master. */
async function ensureSupplier(rawName: string | null, legacyCode: string | null): Promise<string | null> {
  const name = cleanText(rawName);
  // A ledger cell may hold EITHER a legacy supplier code OR a display name.
  // Resolve by code first so a known supplier is never duplicated as an orphan.
  for (const candidate of [legacyCode, name]) {
    if (candidate && supplierByLegacy.has(candidate)) return supplierByLegacy.get(candidate)!;
  }
  if (!name || !isOrphanSupplierReference(name)) return null;
  const key = entityKey(name);
  if (supplierByKey.has(key)) return supplierByKey.get(key)!;

  const code = legacyCode ?? orphanSupplierCode(name, supplierByLegacy.size + 1);
  const rec = await db.supplier.upsert({
    where: { legacySupplierCode: code },
    create: { legacySupplierCode: code, name, notes: 'Auto-registered by the ETL from a ledger reference (absent from the legacy supplier master).' },
    update: {},
  });
  tally('suppliers', 'inserted');
  if (legacyCode) supplierByLegacy.set(legacyCode, rec.id);
  if (rec.legacySupplierCode) supplierByLegacy.set(rec.legacySupplierCode, rec.id);
  supplierByKey.set(key, rec.id);
  notes.push(`Auto-registered orphan supplier "${name}" (${rec.legacySupplierCode}).`);
  return rec.id;
}

async function migrateCustomers(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'customer_sheet');
  console.log(`▸ customers ← customer_sheet (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const buyerName = cleanText(firstCell(r, ['buyer_name', 'name', 'customer_name', 'buyer', 'contact_person']));
    const companyName = cleanText(firstCell(r, ['company_name', 'company', 'organisation', 'organization']));
    if (!buyerName && !companyName) {
      reject('customers', `row#${seq}`, 'Blank customer name.');
      continue;
    }
    const legacyCode = cleanText(firstCell(r, ['id', 'legacy_code', 'customer_code', 'code']));
    const key = entityKey(companyName ?? buyerName);
    const data = {
      buyerName: buyerName ?? companyName!,
      companyName,
      email: cleanEmail(firstCell(r, ['email', 'email_address'])),
      phone: cleanText(firstCell(r, ['phone', 'phone_number', 'mobile', 'telephone'])),
      addressLine1: cleanText(firstCell(r, ['address', 'address_1', 'address_line1'])),
      addressLine2: cleanText(firstCell(r, ['address_2', 'address_line2'])),
      city: cleanText(firstCell(r, ['city', 'town'])),
      state: cleanText(firstCell(r, ['state'])),
      country: cleanText(firstCell(r, ['country'])) ?? 'Nigeria',
      notes: cleanText(firstCell(r, ['notes', 'note', 'remarks'])),
    };

    if (DRY_RUN) {
      tally('customers', 'skipped');
      customerByKey.set(key, legacyCode ?? key);
      if (legacyCode) customerByLegacy.set(legacyCode, legacyCode);
      continue;
    }

    const existingByCode = legacyCode ? await db.customer.findUnique({ where: { legacyCustomerCode: legacyCode } }) : null;
    const existingByName =
      existingByCode ??
      (await db.customer.findFirst({ where: companyName ? { companyName } : { buyerName: buyerName ?? companyName ?? '' } }));
    const rec = existingByName
      ? await db.customer.update({ where: { id: existingByName.id }, data: { ...data, legacyCustomerCode: existingByName.legacyCustomerCode ?? legacyCode } })
      : await db.customer.create({ data: { ...data, legacyCustomerCode: legacyCode ?? mintLegacyCode('Plc-Cust', seq) } });
    tally('customers', existingByName ? 'updated' : 'inserted');
    if (legacyCode) customerByLegacy.set(legacyCode, rec.id);
    if (rec.legacyCustomerCode) customerByLegacy.set(rec.legacyCustomerCode, rec.id);
    customerByKey.set(key, rec.id);
    if (companyName) customerByKey.set(entityKey(companyName), rec.id);
    customerByKey.set(entityKey(buyerName ?? ''), rec.id);
  }
}

async function ensureCustomer(rawName: string | null, legacyCode: string | null): Promise<string | null> {
  const name = cleanText(rawName);
  // As with suppliers, the ledger cell may carry a legacy customer code.
  for (const candidate of [legacyCode, name]) {
    if (candidate && customerByLegacy.has(candidate)) return customerByLegacy.get(candidate)!;
  }
  if (!name) return null;
  const key = entityKey(name);
  if (customerByKey.has(key)) return customerByKey.get(key)!;

  const code = legacyCode ?? mintLegacyCode('Plc-Cust', customerByKey.size + 1);
  const rec = await db.customer.upsert({
    where: { legacyCustomerCode: code },
    create: { legacyCustomerCode: code, buyerName: name, companyName: name, notes: 'Auto-registered by the ETL from a purchase-order reference.' },
    update: {},
  });
  tally('customers', 'inserted');
  customerByKey.set(key, rec.id);
  if (rec.legacyCustomerCode) customerByLegacy.set(rec.legacyCustomerCode, rec.id);
  return rec.id;
}

async function migrateBankAccounts(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'bank_accounts');
  console.log(`▸ bank accounts ← bank_accounts (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const bankName = cleanText(firstCell(r, ['bank_name', 'bank', 'name']));
    const accountNumber = cleanText(firstCell(r, ['account_number', 'account_no', 'acct_no', 'number']));
    if (!bankName || !accountNumber) {
      reject('bank_accounts', `row#${seq}`, 'Missing bank name or account number.');
      continue;
    }
    // Every other legacy table references a bank by `bank_id` (e.g.
    // `Pluck-Acc-1329198270`), NOT by the numeric surrogate `id`. Keying on
    // `id` breaks every cross-reference (closing balances, payment records),
    // so `bank_id` is resolved first and `id` is only a last resort.
    const legacyCode = cleanText(firstCell(r, ['legacy_bank_code', 'bank_code', 'bank_id', 'code', 'id']));
    // `bank_info.bank_type` carries the currency ('USD' / 'NGN'); without it
    // every account, including the domiciliary USD account, lands as NGN.
    const ccyRaw = cleanTextOrEmpty(firstCell(r, ['currency', 'ccy', 'curr', 'bank_type'])).toUpperCase();
    const currency = ccyRaw === 'USD' || ccyRaw === '$' || ccyRaw === 'DOLLAR' ? 'USD' : 'NGN';
    const key = entityKey(`${bankName}-${accountNumber.slice(-4)}`);
    const data = {
      bankName,
      accountName: cleanText(firstCell(r, ['account_name', 'acct_name', 'title'])) ?? 'Pluck Agro Allied Limited',
      accountNumber,
      currency: currency as 'NGN' | 'USD',
      swiftCode: cleanText(firstCell(r, ['swift_code', 'swift'])),
      sortCode: cleanText(firstCell(r, ['sort_code'])),
      intermediaryBank: cleanText(firstCell(r, ['intermediary_bank', 'intermediary'])),
      notes: cleanText(firstCell(r, ['notes', 'note'])),
    };

    if (DRY_RUN) {
      tally('bank_accounts', 'skipped');
      bankByKey.set(key, legacyCode ?? key);
      if (legacyCode) bankByLegacy.set(legacyCode, legacyCode);
      continue;
    }

    const existing = await db.bankAccount.findUnique({ where: { accountNumber_bankName: { accountNumber, bankName } } });
    // The legacy code is authoritative: an earlier run may have stored the
    // wrong key (numeric `id`) and must be corrected, not preserved.
    const rec = existing
      ? await db.bankAccount.update({ where: { id: existing.id }, data: { ...data, legacyBankCode: legacyCode ?? existing.legacyBankCode } })
      : await db.bankAccount.create({ data: { ...data, legacyBankCode: legacyCode ?? mintLegacyCode('Pluck-Acc', seq) } });
    tally('bank_accounts', existing ? 'updated' : 'inserted');
    if (legacyCode) bankByLegacy.set(legacyCode, rec.id);
    if (rec.legacyBankCode) bankByLegacy.set(rec.legacyBankCode, rec.id);
    bankByKey.set(key, rec.id);
  }
}

/** Bank account resolver: legacy id → exact account → first NGN account. */
async function ensureBank(
  rawId: string | null,
  currency: 'NGN' | 'USD',
  opts: { allowFallback?: boolean } = {},
): Promise<string | null> {
  const id = cleanText(rawId);
  if (id) {
    const hit = bankByLegacy.get(id);
    if (hit) return hit;
    // Try matching on account number tail.
    const digits = poDigits(id);
    if (digits.length >= 4) {
      for (const [, bankId] of bankByKey) {
        const rows = await db.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT id FROM bank_accounts WHERE RIGHT(account_number, 4) = $1 LIMIT 1`,
          digits.slice(-4),
        );
        if (rows[0]) {
          bankByLegacy.set(id, rows[0].id);
          return rows[0].id;
        }
        break;
      }
    }
  }
  // No reference at all. Inventing an account is only acceptable where the
  // column is NOT NULL and something must be recorded; for nullable columns the
  // honest answer is "unknown", so callers can opt out of the fallback.
  if (opts.allowFallback === false) return null;

  // Prefer an account in the requested currency. The previous ordering
  // (`currency desc`) sorted USD ahead of NGN, which booked every NGN expense
  // and supplier advance onto the USD domiciliary account.
  const pick =
    (await db.bankAccount.findFirst({ where: { isActive: true, currency }, orderBy: { createdAt: 'asc' } })) ??
    (await db.bankAccount.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } }));
  return pick?.id ?? null;
}

/**
 * Weekly bank closing balances (`bank_closing_balance` → `bank_closing_balances`).
 *
 * The valuation engine refuses to value the treasury without a closing balance
 * per active account (`src/services/valuation-engine.ts:273`), so an empty
 * table makes the Executive Dashboard and CFO Control Center render
 * "DATA UNAVAILABLE". The archive holds 100+ weekly snapshots that were never
 * migrated.
 *
 * Unlike `ensureBank`, this step NEVER falls back to an arbitrary account: a
 * balance attributed to the wrong bank would corrupt the cash position, so
 * unmatched rows are rejected and reported instead.
 */
async function migrateBankClosingBalances(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'bank_closing_balance');
  console.log(`▸ bank_closing_balances ← bank_closing_balance (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const legacyId = cleanTextOrEmpty(firstCell(r, ['id', 'closing_id'])) || `CLB-LEG-${seq}`;
    const rawBankId = firstCell(r, ['bank_id', 'bank_account_id', 'bank']);
    const bankCode = cleanText(rawBankId);
    const bankAccountId = bankCode ? bankByLegacy.get(bankCode) : undefined;

    if (!bankAccountId) {
      reject('bank_closing_balance', legacyId, `Unknown bank "${String(rawBankId)}" — no matching bank account.`);
      continue;
    }

    let weekEnding: Date;
    try {
      weekEnding = parseLegacyDate(firstCell(r, ['week_ending', 'week_end', 'closing_date', 'date']));
    } catch {
      reject('bank_closing_balance', legacyId, 'Unparseable week_ending.');
      continue;
    }

    const closingBalance = legacyDecimal(firstCell(r, ['closing_balance', 'balance', 'amount']));
    if (!closingBalance.isFinite()) {
      reject('bank_closing_balance', legacyId, 'Non-numeric closing_balance.');
      continue;
    }

    if (DRY_RUN) {
      tally('bank_closing_balances', 'skipped');
      continue;
    }

    const existing = await db.bankClosingBalance.findUnique({
      where: { bankAccountId_weekEnding: { bankAccountId, weekEnding } },
    });

    if (existing) {
      if (existing.closingBalance.toFixed(2) === closingBalance.toFixed(2)) {
        tally('bank_closing_balances', 'skipped');
        continue;
      }
      await db.bankClosingBalance.update({
        where: { id: existing.id },
        data: { closingBalance: closingBalance.toFixed(2), notes: `legacy bank_closing_balance #${legacyId}` },
      });
      tally('bank_closing_balances', 'updated');
      continue;
    }

    await db.bankClosingBalance.create({
      data: {
        bankAccountId,
        weekEnding,
        closingBalance: closingBalance.toFixed(2),
        notes: `legacy bank_closing_balance #${legacyId}`,
      },
    });
    tally('bank_closing_balances', 'inserted');
  }
}

/** Product resolver from a legacy product id or product label. */
async function resolveProduct(rawId: string | null, rawName: string | null): Promise<string | null> {
  const id = cleanText(rawId);
  const name = cleanText(rawName);
  if (id && productByLegacy.has(id)) return productByLegacy.get(id)!;
  if (name && productByKey.has(entityKey(name))) return productByKey.get(entityKey(name))!;
  if (id) {
    const existing = await db.product.findUnique({ where: { legacyCode: id } });
    if (existing) return existing.id;
  }
  // A code such as "Plck-Prd-0001" carries the legacy id in its trailing digits.
  for (const candidate of [legacyCodeDigits(id), legacyCodeDigits(name)]) {
    if (!candidate) continue;
    if (productByLegacy.has(candidate)) return productByLegacy.get(candidate)!;
    const existing = await db.product.findUnique({ where: { legacyCode: candidate } });
    if (existing) return existing.id;
  }
  // Only fall back to grade matching when the text actually names a grade.
  // `mapProductGrade` answers GR_II for anything unrecognised, so an unknown
  // code used to be booked onto GR-II instead of being rejected.
  if ((id || name) && hasExplicitGrade(name, id)) {
    const grade = mapProductGrade(name, id);
    if (productByGrade.has(grade)) return productByGrade.get(grade)!;
  }
  return null;
}

// ---------------------------------------------------------------------------
//  In-memory idempotency caches (existing natural refs in PostgreSQL)
// ---------------------------------------------------------------------------

const existingRefs = {
  stockPurchases: new Set<string>(),
  cleaningLogs: new Set<string>(),
  recons: new Set<string>(),
  advances: new Set<string>(),
  expenses: new Set<string>(),
  customerPayments: new Set<string>(),
  payableSettlements: new Set<string>(),
  purchaseOrders: new Set<string>(),
  wasteSales: new Set<string>(),
  dispatches: new Set<string>(),
  fxRates: new Set<string>(),
  closingBalances: new Set<string>(),
  categories: new Map<string, string>(), // name → id
};

async function primeCaches(): Promise<void> {
  const [sp, cl, rc, sa, ex, cp, ps, po, ws, dp, fx, cb, cats] = await Promise.all([
    db.stockPurchase.findMany({ select: { stockRef: true } }),
    db.dailyCleaningLog.findMany({ select: { logRef: true } }),
    db.stockReconciliation.findMany({ select: { reconciliationRef: true } }),
    db.supplierAdvance.findMany({ select: { transactionRef: true } }),
    db.expense.findMany({ select: { expenseRef: true } }),
    db.customerPayment.findMany({ select: { paymentRef: true } }),
    db.payableSettlement.findMany({ select: { settlementRef: true } }),
    db.purchaseOrder.findMany({ select: { poNumber: true } }),
    db.wasteSale.findMany({ select: { salesRef: true } }),
    db.dispatch.findMany({ select: { trackingRef: true } }),
    db.fxRate.findMany({ select: { effectiveDate: true } }),
    db.bankClosingBalance.findMany({ select: { bankAccountId: true, weekEnding: true } }),
    db.expenseCategory.findMany({ select: { id: true, name: true } }),
  ]);
  sp.forEach((r) => existingRefs.stockPurchases.add(r.stockRef));
  cl.forEach((r) => existingRefs.cleaningLogs.add(r.logRef));
  rc.forEach((r) => existingRefs.recons.add(r.reconciliationRef));
  sa.forEach((r) => existingRefs.advances.add(r.transactionRef));
  ex.forEach((r) => existingRefs.expenses.add(r.expenseRef));
  cp.forEach((r) => existingRefs.customerPayments.add(r.paymentRef));
  ps.forEach((r) => existingRefs.payableSettlements.add(r.settlementRef));
  po.forEach((r) => existingRefs.purchaseOrders.add(r.poNumber));
  ws.forEach((r) => existingRefs.wasteSales.add(r.salesRef));
  dp.forEach((r) => existingRefs.dispatches.add(r.trackingRef));
  fx.forEach((r) => existingRefs.fxRates.add(r.effectiveDate.toISOString().slice(0, 10)));
  cb.forEach((r) => existingRefs.closingBalances.add(`${r.bankAccountId}|${r.weekEnding.toISOString().slice(0, 10)}`));
  cats.forEach((c) => existingRefs.categories.set(c.name.toLowerCase(), c.id));
}

/** Ensure a stock-reconciliation "container" for rows with no physical count. */
async function ensureOpeningRecon(
  reconciliationRef: string,
  productId: string,
  stage: 'RAW' | 'CLEAN' | 'WASTE',
  wasteGrade: 'STONE_GUM' | 'GRADE_3' | 'RED_GUM' | 'DANGER' | 'TSAKI' | 'DUST' | 'POWDER' | 'GRADE_2_SPECIAL' | 'UNSEEN_LOSS' | null,
  adjustmentQtyKg: string,
  valueNgn: string | null,
  reason: string,
  postedAt: Date,
  isOpeningStock: boolean,
): Promise<void> {
  if (existingRefs.recons.has(reconciliationRef)) {
    tally('reconciliations', 'skipped');
    return;
  }
  await db.stockReconciliation.create({
    data: {
      reconciliationRef,
      stockCountId: null,
      productId,
      stage,
      wasteGrade: stage === 'WASTE' ? (wasteGrade as never) : null,
      isOpeningStock,
      adjustmentQtyKg,
      adjustmentValueNgn: valueNgn,
      reason,
      status: 'POSTED',
      createdById: actorId ?? (await firstUserId()),
      approvedById: actorId,
      approvedAt: postedAt,
      postedAt,
    },
  });
  existingRefs.recons.add(reconciliationRef);
  tally('reconciliations', 'inserted');
}

async function firstUserId(): Promise<string> {
  if (actorId) return actorId;
  const any = await db.user.findFirst({ orderBy: { createdAt: 'asc' } });
  if (!any) throw new Error('No user present — seed users or migrate employee_table before running ledger steps.');
  actorId = any.id;
  return any.id;
}

// ---------------------------------------------------------------------------
//  Step 3 — stock_sheet → stock_purchases / opening reconciliations
// ---------------------------------------------------------------------------

async function migrateStockSheet(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'stock_sheet');
  console.log(`▸ stock_purchases ← stock_sheet (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const legacyId = cleanTextOrEmpty(firstCell(r, ['id', 'stock_id', 'stock_ref', 'code']));
    const ref = legacyId || `STK-LEG-${String(seq).padStart(5, '0')}`;
    const supplierCell = cleanText(firstCell(r, ['supplier_id', 'supplier', 'supplier_name']));
    // `stock_sheet` also carries the human name next to the code; keep both so a
    // new supplier is registered as "Lawan Babaldu" and not "Plck-Spl-8086-1296".
    const supplierName = cleanText(firstCell(r, ['supplier_name', 'supplier', 'supplier_id']));
    const productCell = cleanText(firstCell(r, ['product_id', 'product']));
    // `stock_sheet` carries the grade in `product_name` ("GR-I", "GR-II",
    // "GR-II Special"); passing only `product_id` threw that away.
    const productNameCell = cleanText(firstCell(r, ['product_name', 'product', 'category', 'grade', 'grade_name']));
    const description = cleanText(firstCell(r, ['description', 'narration', 'details', 'remarks', 'note']));
    const rawQty = legacyDecimal(firstCell(r, ['qty', 'quantity', 'qty_kg', 'weight', 'tonnage', 'kg'], 0));
    const qtyKg = rawQty.gt(1000) && /ton/i.test(cleanTextOrEmpty(firstCell(r, ['unit', 'uom']))) ? rawQty.times(1000) : rawQty;
    const unitCost = legacyDecimal(firstCell(r, ['unit_cost', 'rate', 'price', 'unit_price'], 0));
    const total = legacyDecimal(firstCell(r, ['total', 'amount', 'total_ngn', 'total_cost', 'value'], 0));
    const cls = classifyStockSheetRow({ date: firstCell(r, ['date', 'purchase_date', 'created_at']), supplierId: supplierCell, description, productName: productCell });

    if (cls.kind !== 'PURCHASE') {
      // ---- Opening stock interception ----
      if (qtyKg.isZero() || qtyKg.lt(0)) {
        reject('stock_sheet', ref, 'Opening-stock row has zero/negative quantity.');
        continue;
      }
      const productId = await resolveProduct(productCell, `${productCell ?? ''} ${description ?? ''}`.trim() || null);
      if (!productId) {
        reject('stock_sheet', ref, 'Opening-stock row could not be matched to a product.');
        continue;
      }
      const value = total.gt(0) ? total : unitCost.times(qtyKg).abs();
      const reconRef = `REC-OPEN-${ref}`.slice(0, 40);
      const reason =
        `Opening stock intercepted from legacy stock_sheet ${ref}: "${description ?? 'closing stock'}" ` +
        `(supplier=${supplierCell ?? 'NULL'}, date=${isZeroOrNullDate(firstCell(r, ['date', 'purchase_date'])) ? '0000-00-00' : String(firstCell(r, ['date', 'purchase_date'])) || 'blank'}). ` +
        `Posted ${cls.kind === 'OPENING_CLEAN' ? 'to the CLEAN stage' : `to the WASTE stage (${cls.wasteGrade})`} as an opening-balance reconciliation dated ${OPENING_STOCK_DATE.toISOString().slice(0, 10)} — NOT as a raw purchase, so raw purchase totals are not distorted.`;

      if (DRY_RUN) {
        tally('reconciliations', 'skipped');
        console.log(`    [dry] ${ref} → OPENING ${cls.stage}${cls.wasteGrade ? `/${cls.wasteGrade}` : ''} ${qtyKg.toFixed(3)} kg`);
        continue;
      }
      await ensureOpeningRecon(
        reconRef,
        productId,
        cls.stage,
        cls.wasteGrade ?? null,
        qtyKg.toFixed(3),
        value.gt(0) ? value.toFixed(2) : null,
        reason,
        new Date(OPENING_STOCK_DATE.getTime() + 20 * 3_600_000), // posted 2024-12-31 20:00 UTC (end of day)
        true,
      );
      tally('stock_sheet', 'transformed');
      continue;
    }

    // ---- Normal RAW purchase ----
    if (qtyKg.lte(0)) {
      reject('stock_sheet', ref, `Purchase row has non-positive quantity (${qtyKg.toFixed(3)} kg).`);
      continue;
    }
    let purchaseDate: Date;
    try {
      purchaseDate = parseLegacyDate(firstCell(r, ['date', 'purchase_date', 'created_at']));
    } catch {
      reject('stock_sheet', ref, 'Purchase row carries a zero/invalid date and is not flagged as opening stock.');
      continue;
    }
    if (existingRefs.stockPurchases.has(ref)) {
      tally('stock_purchases', 'skipped');
      continue;
    }
    const productId = await resolveProduct(productCell, productNameCell ?? productCell);
    if (!productId) {
      reject('stock_sheet', ref, 'No matching product.');
      continue;
    }
    const totalNgn = total.gt(0) ? total : unitCost.times(qtyKg);
    const unitNgn = unitCost.gt(0) ? unitCost : totalNgn.div(qtyKg);
    const statusRaw = cleanTextOrEmpty(firstCell(r, ['status', 'approved', 'state'], 'approved')).toLowerCase();
    const status = statusRaw.includes('pend') || statusRaw === '0' ? 'PENDING' : statusRaw.includes('cancel') ? 'CANCELLED' : 'APPROVED';

    if (DRY_RUN) {
      tally('stock_purchases', 'skipped');
      continue;
    }
    const supplierId = await ensureSupplier(supplierName, supplierCell);
    const createdBy = resolveActor(firstCell(r, ['created_by', 'recorded_by', 'staff_id'])) ?? (await firstUserId());
    await db.stockPurchase.create({
      data: {
        stockRef: ref,
        supplierId,
        productId,
        qtyKg: qtyKg.toFixed(3),
        bagsCount: (() => {
          const b = legacyDecimal(firstCell(r, ['bags', 'bags_count', 'no_of_bags'], 0));
          return b.gt(0) ? Math.round(b.toNumber()) : null;
        })(),
        unitCostNgn: unitNgn.toFixed(4),
        totalNgn: totalNgn.toFixed(2),
        purchaseDate,
        status: status as 'PENDING' | 'APPROVED' | 'CANCELLED',
        isOpeningStock: !isZeroOrNullDate(firstCell(r, ['date'])) && status === 'APPROVED' && /opening/i.test(description ?? ''),
        notes: description,
        createdById: createdBy,
        approvedById: status === 'APPROVED' ? actorId : null,
        approvedAt: status === 'APPROVED' ? purchaseDate : null,
      },
    });
    existingRefs.stockPurchases.add(ref);
    tally('stock_purchases', 'inserted');
  }
}

// ---------------------------------------------------------------------------
//  Step 4 — daily_log_sheet → daily_cleaning_logs + reconciliations
// ---------------------------------------------------------------------------

async function migrateDailyLog(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'daily_log_sheet');
  console.log(`▸ daily_cleaning_logs ← daily_log_sheet (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const legacyId = cleanTextOrEmpty(firstCell(r, ['id', 'log_id', 'log_ref', 'ref']));
    const ref = (legacyId || `LOG-LEG-${String(seq).padStart(5, '0')}`).slice(0, 40);
    const productId = await resolveProduct(
      cleanText(firstCell(r, ['product_id', 'product'])),
      cleanText(firstCell(r, ['product_name', 'product', 'category', 'grade'])),
    );
    if (!productId) {
      reject('daily_log_sheet', ref, 'No matching product.');
      continue;
    }
    let productionDate: Date;
    try {
      productionDate = parseLegacyDate(firstCell(r, ['date', 'production_date', 'log_date', 'created_at']));
    } catch {
      reject('daily_log_sheet', ref, 'Zero/invalid production date.');
      continue;
    }

    const fields: DailyLogFields = {
      rawQty: legacyDecimal(firstCell(r, ['raw_qty', 'raw_used', 'raw_used_kg', 'raw', 'quantity_raw'], 0)),
      cleanQty: legacyDecimal(firstCell(r, ['clean_qty', 'clean_output', 'clean_output_kg', 'clean', 'quantity_clean'], 0)),
      redGumKg: legacyDecimal(firstCell(r, ['red_gum', 'red_gum_kg'], 0)),
      dangerKg: legacyDecimal(firstCell(r, ['danger', 'danger_kg'], 0)),
      stoneGumKg: legacyDecimal(firstCell(r, ['stone_gum', 'stone_gum_kg'], 0)),
      tsakiKg: legacyDecimal(firstCell(r, ['tsaki', 'tsaki_kg'], 0)),
      dustKg: legacyDecimal(firstCell(r, ['dust', 'dust_kg'], 0)),
      grade3Kg: legacyDecimal(firstCell(r, ['grade_3', 'grade_3_kg', 'grade3', 'grade_3_kg'], 0)),
      powderKg: legacyDecimal(firstCell(r, ['powder', 'powder_kg'], 0)),
      grade2SpecialKg: legacyDecimal(firstCell(r, ['grade_2_special', 'grade_2_special_kg', 'grade2_special', 'grade_2_special'], 0)),
      unseenLossKg: legacyDecimal(firstCell(r, ['unseen', 'unseen_loss', 'unseen_loss_kg'], 0)),
    };

    const split = splitDailyLog(fields, ref, productionDate.toISOString().slice(0, 10));
    const createdBy = resolveActor(firstCell(r, ['recorded_by', 'created_by', 'staff_id'])) ?? (await firstUserId());
    const noteText = cleanText(firstCell(r, ['notes', 'note', 'remarks', 'description']));

    // ---- Adjustments → signed reconciliations ----
    for (let i = 0; i < split.adjustments.length; i += 1) {
      const adj = split.adjustments[i]!;
      if (adj.adjustmentQtyKg.isZero()) continue;
      const reconRef = `REC-ADJ-${ref}${split.adjustments.length > 1 ? `-${i + 1}` : ''}`.slice(0, 40);
      if (existingRefs.recons.has(reconRef)) {
        tally('reconciliations', 'skipped');
        continue;
      }
      if (DRY_RUN) {
        tally('reconciliations', 'skipped');
        continue;
      }
      await ensureOpeningRecon(
        reconRef,
        productId,
        adj.stage,
        adj.stage === 'WASTE' ? (adj.wasteGrade ?? null) : null,
        adj.adjustmentQtyKg.toFixed(3),
        null,
        adj.reason + (noteText ? ` Legacy note: ${noteText}` : ''),
        new Date(productionDate.getTime() + 18 * 3_600_000),
        false,
      );
      tally('daily_log_sheet', 'transformed');
    }

    if (split.isAdjustment || !split.production) {
      tally('daily_log_sheet', 'transformed');
      continue;
    }

    if (existingRefs.cleaningLogs.has(ref)) {
      tally('daily_cleaning_logs', 'skipped');
      continue;
    }
    if (DRY_RUN) {
      tally('daily_cleaning_logs', 'skipped');
      continue;
    }

    const p = split.production;
    const statusRaw = cleanTextOrEmpty(firstCell(r, ['status', 'approved', 'state'], 'approved')).toLowerCase();
    const status = statusRaw.includes('draft') || statusRaw === '0' ? 'APPROVED' : statusRaw.includes('pend') ? 'SUBMITTED' : statusRaw.includes('cancel') ? 'CANCELLED' : 'APPROVED';

    // The CHECK constraint enforces clean_output_kg <= raw_used_kg; a legacy
    // row violating it is clamped with an explicit note (and would not occur
    // in production rows after splitDailyLog).
    let cleanSeq = p.cleanOutputKg;
    if (cleanSeq.gt(p.rawUsedKg)) {
      notes.push(`Cleaning log ${ref}: clean output ${cleanSeq.toFixed(3)} kg exceeded raw used ${p.rawUsedKg.toFixed(3)} kg — clamped at raw used.`);
      cleanSeq = p.rawUsedKg;
    }

    await db.dailyCleaningLog.create({
      data: {
        logRef: ref,
        productId,
        productionDate,
        rawUsedKg: p.rawUsedKg.toFixed(3),
        cleanOutputKg: cleanSeq.toFixed(3),
        redGumKg: p.redGumKg.toFixed(3),
        dangerKg: p.dangerKg.toFixed(3),
        stoneGumKg: p.stoneGumKg.toFixed(3),
        tsakiKg: p.tsakiKg.toFixed(3),
        dustKg: p.dustKg.toFixed(3),
        grade3Kg: p.grade3Kg.toFixed(3),
        powderKg: p.powderKg.toFixed(3),
        grade2SpecialKg: p.grade2SpecialKg.toFixed(3),
        unseenLossKg: p.unseenLossKg.toFixed(3),
        isReconciliationAdjustment: false,
        status: status as 'APPROVED' | 'SUBMITTED' | 'CANCELLED' | 'DRAFT',
        notes: noteText,
        recordedById: createdBy,
        approvedById: status === 'APPROVED' ? actorId : null,
        approvedAt: status === 'APPROVED' ? productionDate : null,
      },
    });
    existingRefs.cleaningLogs.add(ref);
    tally('daily_cleaning_logs', 'inserted');
  }
}

// ---------------------------------------------------------------------------
//  Step 5 — credit_sheet → supplier_advances
// ---------------------------------------------------------------------------

async function migrateCreditSheet(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'credit_sheet');
  console.log(`▸ supplier_advances ← credit_sheet (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const legacyId = cleanTextOrEmpty(firstCell(r, ['id', 'credit_id', 'transaction_ref', 'ref', 'code']));
    const ref = (legacyId || `PLC-CRD-${String(seq).padStart(6, '0')}`).slice(0, 40);
    const amountRaw = legacyDecimal(firstCell(r, ['amount', 'amount_ngn', 'credit', 'debit', 'value'], 0));
    if (amountRaw.isZero()) {
      reject('credit_sheet', ref, 'Zero amount — cannot classify as DISBURSEMENT or REFUND.');
      continue;
    }
    let txDate: Date;
    try {
      txDate = parseLegacyDate(firstCell(r, ['date', 'transaction_date', 'created_at']));
    } catch {
      reject('credit_sheet', ref, 'Zero/invalid transaction date.');
      continue;
    }
    if (existingRefs.advances.has(ref)) {
      tally('supplier_advances', 'skipped');
      continue;
    }
    if (DRY_RUN) {
      tally('supplier_advances', 'skipped');
      continue;
    }

    // `credit_sheet` carries BOTH the code (`supplier_id`) and the human name
    // (`supplier_name`). Passing the code as the *name* registered suppliers
    // called "Plck-Spl-9182-001" while the real name sat unread in the same row.
    const supplierId = await ensureSupplier(
      cleanText(firstCell(r, ['supplier_name', 'supplier', 'name', 'supplier_id'])),
      cleanText(firstCell(r, ['supplier_id', 'supplier_code'])),
    );
    if (!supplierId) {
      reject('credit_sheet', ref, 'No supplier on the row and none could be resolved.');
      continue;
    }
    const normalised = normaliseAdvanceEntry(amountRaw);
    const description = cleanText(firstCell(r, ['description', 'narration', 'details', 'remarks', 'note']));
    if (normalised.entryType === 'REFUND' && normalised.sign === -1) {
      notes.push(`credit_sheet ${ref}: negative amount ${amountRaw.toFixed(2)} mapped to REFUND with positive amount ${normalised.amountNgn.toFixed(2)} (signed ledger −).`);
    }
    const createdBy = resolveActor(firstCell(r, ['recorded_by', 'created_by', 'staff_id'])) ?? (await firstUserId());
    const productId = await resolveProduct(cleanText(firstCell(r, ['product_id', 'product'])), null);
    // `credit_sheet` carries no bank reference, so leave it unassigned rather
    // than attributing NGN advances to whichever account sorts first.
    const bankId = await ensureBank(cleanText(firstCell(r, ['bank_account_id', 'bank', 'bank_id'])), 'NGN', { allowFallback: false });

    await db.supplierAdvance.create({
      data: {
        transactionRef: ref,
        supplierId,
        productId,
        bankAccountId: bankId,
        entryType: normalised.entryType,
        amountNgn: normalised.amountNgn.toFixed(2),
        description: description ?? (normalised.entryType === 'REFUND' ? 'Legacy cash refund from buying agent (negative credit_sheet amount).' : 'Legacy cash advance to buying agent.'),
        transactionDate: txDate,
        recordedById: createdBy,
      },
    });
    existingRefs.advances.add(ref);
    tally('supplier_advances', 'inserted');
    if (normalised.entryType === 'REFUND') tally('supplier_advances', 'transformed');
  }
}

// ---------------------------------------------------------------------------
//  Step 6 — purchase_order + payment_records split
// ---------------------------------------------------------------------------

interface LegacyPoRow {
  id: string;
  poNumber: string;
  poDate: Date;
  customerId: string;
  productId: string;
  qtyKg: string;
  unitPrice: string;
  currency: 'NGN' | 'USD';
  totalAmount: string;
  status: 'PENDING' | 'APPROVED' | 'COMPLETED' | 'CANCELLED';
}

async function migratePurchaseOrders(conn: mysql.Connection | null): Promise<Array<{ id: string; poNumber: string; currency: 'NGN' | 'USD'; total: string; status: string }>> {
  const rows = await fetchTable(conn, 'purchase_order');
  console.log(`▸ purchase_orders ← purchase_order (${rows.length} rows)`);

  const out: Array<{ id: string; poNumber: string; currency: 'NGN' | 'USD'; total: string; status: string }> = [];
  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const poNumber = cleanText(firstCell(r, ['po_number', 'po_no', 'po', 'reference', 'ref', 'id']));
    if (!poNumber) {
      reject('purchase_order', `row#${seq}`, 'Missing PO number.');
      continue;
    }
    let poDate: Date;
    try {
      poDate = parseLegacyDate(firstCell(r, ['po_date', 'date', 'created_at']));
    } catch {
      poDate = new Date(Date.UTC(2025, 0, 1));
      notes.push(`purchase_order ${poNumber}: zero/invalid date replaced with 2025-01-01 for the record to load.`);
    }
    const ccyRaw = cleanTextOrEmpty(firstCell(r, ['currency', 'ccy', 'curr'], 'USD')).toUpperCase();
    const currency: 'NGN' | 'USD' = ccyRaw.includes('NGN') || ccyRaw.includes('N') ? 'NGN' : 'USD';
    const qty = legacyDecimal(firstCell(r, ['qty', 'quantity', 'qty_kg', 'weight', 'tonnage'], 0));
    const unitPrice = legacyDecimal(firstCell(r, ['unit_price', 'price', 'rate'], 0));
    const freight = legacyDecimal(firstCell(r, ['freight', 'freight_amount', 'shipping'], 0));
    const totalRaw = legacyDecimal(firstCell(r, ['total', 'total_amount', 'amount', 'value'], 0));
    const qtyKg = qty.gt(0) ? qty : totalRaw.gt(0) && unitPrice.gt(0) ? totalRaw.div(unitPrice) : legacyDecimal(0);
    if (qtyKg.lte(0)) {
      reject('purchase_order', poNumber, 'PO has no usable quantity.');
      continue;
    }
    const total = totalRaw.gt(0) ? totalRaw : qtyKg.times(unitPrice).plus(freight);
    const unitPriceFinal = unitPrice.gt(0) ? unitPrice : total.minus(freight).div(qtyKg);
    if (unitPriceFinal.lte(0)) {
      reject('purchase_order', poNumber, 'Non-positive unit price after freight; contract requires review.');
      continue;
    }
    // Never silently import a contract whose stored quantity and rounded price
    // disagree with the source total. Report the source reference in rejects.
    const storedQty = legacyDecimal(qtyKg.toFixed(3));
    const storedPrice = legacyDecimal(unitPriceFinal.toFixed(4));
    const storedFreight = legacyDecimal(freight.toFixed(2));
    const calculatedTotal = storedQty.times(storedPrice).plus(storedFreight).toDecimalPlaces(2);
    if (!calculatedTotal.eq(legacyDecimal(total.toFixed(2)))) {
      reject('purchase_order', poNumber, `CONTRACT_ARITHMETIC_MISMATCH: source total ${total.toFixed(2)}, computed ${calculatedTotal.toFixed(2)}; review source contract.`);
      continue;
    }
    const statusRaw = cleanTextOrEmpty(firstCell(r, ['status', 'state', 'approved'], 'approved')).toLowerCase();
    const status = statusRaw.includes('pend') || statusRaw === '0' ? 'PENDING' : statusRaw.includes('cancel') ? 'CANCELLED' : statusRaw.includes('complete') || statusRaw.includes('ship') || statusRaw.includes('fulfil') ? 'COMPLETED' : 'APPROVED';

    if (DRY_RUN) {
      tally('purchase_orders', 'skipped');
      out.push({ id: poNumber, poNumber, currency, total: total.toFixed(2), status });
      continue;
    }

    const customerId = await ensureCustomer(
      cleanText(firstCell(r, ['customer_id', 'customer', 'buyer', 'buyer_name', 'company_name', 'customer_name'])),
      cleanText(firstCell(r, ['customer_code'])),
    );
    if (!customerId) {
      reject('purchase_order', poNumber, 'No customer on the PO and none could be resolved.');
      continue;
    }
    const productId =
      (await resolveProduct(cleanText(firstCell(r, ['product_id', 'product'])), cleanText(firstCell(r, ['product_name', 'product', 'category', 'grade'])))) ??
      (await ensureProduct(null, cleanText(firstCell(r, ['product_name', 'product', 'category', 'grade'])) ?? 'GR-II'));

    // `purchase_order` carries `bank_id_fk` (the receiving/collection account);
    // it was never mapped, so every PO showed no bank.
    const receivingBankId = await ensureBank(
      cleanText(firstCell(r, ['bank_id_fk', 'bank_id', 'bank_account_id', 'bank'])),
      currency,
      { allowFallback: false },
    );

    const existing = await db.purchaseOrder.findUnique({ where: { poNumber } });
    const createdBy = resolveActor(firstCell(r, ['created_by', 'recorded_by', 'staff_id'])) ?? (await firstUserId());
    const rec = existing
      ? await db.purchaseOrder.update({
          where: { id: existing.id },
          data: {
            poDate, customerId, productId, qtyKg: qtyKg.toFixed(3), unitPrice: unitPriceFinal.toFixed(4),
            currency, freightAmount: freight.toFixed(2), totalAmount: total.toFixed(2), status: status as never,
            ...(receivingBankId ? { receivingBankId } : {}),
          },
        })
      : await db.purchaseOrder.create({
          data: {
            poNumber, poDate, customerId, productId, qtyKg: qtyKg.toFixed(3), unitPrice: unitPriceFinal.toFixed(4),
            currency, freightAmount: freight.toFixed(2), totalAmount: total.toFixed(2),
            status: status as never,
            receivingBankId,
            approvedById: status === 'PENDING' ? null : actorId,
            approvedAt: status === 'PENDING' ? null : poDate,
            createdById: createdBy,
          },
        });
    tally('purchase_orders', existing ? 'updated' : 'inserted');
    existingRefs.purchaseOrders.add(poNumber);
    out.push({ id: rec.id, poNumber: rec.poNumber, currency: rec.currency as 'NGN' | 'USD', total: rec.totalAmount.toString(), status: rec.status });
  }
  return out;
}

const payablesByRef = new Map<string, string>();

async function loadPayableRefs(): Promise<void> {
  const rows = await db.corporatePayable.findMany({ select: { id: true, payableRef: true } });
  for (const [k, v] of buildPayableRefMap(rows)) payablesByRef.set(k, v);
}

async function migratePaymentRecords(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'payment_records');
  console.log(`▸ payable_settlements / customer_payments ← payment_records (${rows.length} rows)`);

  await loadPayableRefs();
  const poRows = await db.purchaseOrder.findMany({ select: { id: true, poNumber: true } });
  const poMatcher = buildPoMatcher(poRows);
  const poById = new Map(poRows.map((p) => [p.id, p.poNumber]));

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const legacyId = cleanTextOrEmpty(firstCell(r, ['id', 'payment_id', 'receipt_id', 'ref']));
    const refBase = legacyId || `PAY-LEG-${String(seq).padStart(6, '0')}`;
    const payableIdCell = firstCell(r, ['payable_id', 'payable', 'po_id', 'invoice_id', 'reference', 'ref_no']);
    const cls = classifyPaymentRecord(payableIdCell, payablesByRef, poMatcher);

    if (cls.kind === 'UNMATCHED') {
      reject('payment_records', refBase, `payable_id "${String(payableIdCell ?? '')}" matched no corporate payable and no PO.`);
      continue;
    }

    let payDate: Date;
    try {
      payDate = parseLegacyDate(firstCell(r, ['date', 'payment_date', 'receipt_date', 'created_at']));
    } catch {
      reject('payment_records', refBase, 'Zero/invalid payment date.');
      continue;
    }
    const amountRaw = legacyDecimal(firstCell(r, ['amount', 'amount_paid', 'credit', 'value', 'paid'], 0));
    if (amountRaw.lte(0)) {
      reject('payment_records', refBase, `Non-positive payment amount (${amountRaw.toFixed(2)}).`);
      continue;
    }

    if (cls.kind === 'PAYABLE_SETTLEMENT') {
      const settlementRef = `STL-${refBase}`.slice(0, 60);
      if (existingRefs.payableSettlements.has(settlementRef)) {
        tally('payable_settlements', 'skipped');
        continue;
      }
      if (DRY_RUN) {
        tally('payable_settlements', 'skipped');
        continue;
      }
      const bankId = await ensureBank(cleanText(firstCell(r, ['bank_account_id', 'bank', 'bank_id'])), 'NGN');
      if (!bankId) {
        reject('payment_records', refBase, 'No bank account available for the settlement.');
        continue;
      }
      await db.payableSettlement.create({
        data: {
          settlementRef,
          corporatePayableId: cls.targetId!,
          bankAccountId: bankId,
          amountNgn: amountRaw.toFixed(2),
          settlementDate: payDate,
          notes: `Legacy payment_records row ${legacyId || seq} matched corporate payable "${cleanTextOrEmpty(payableIdCell)}" (${cls.via}).`,
          recordedById: resolveActor(firstCell(r, ['recorded_by', 'created_by', 'staff_id'])) ?? (await firstUserId()),
        },
      });
      existingRefs.payableSettlements.add(settlementRef);
      tally('payable_settlements', 'inserted');
      continue;
    }

    // ---- CUSTOMER PAYMENT ----
    const paymentRef = `CP-${refBase}`.slice(0, 60);
    if (existingRefs.customerPayments.has(paymentRef)) {
      tally('customer_payments', 'skipped');
      continue;
    }
    if (DRY_RUN) {
      tally('customer_payments', 'skipped');
      continue;
    }
    const poNum = poById.get(cls.targetId!) ?? 'PO';
    const poCcy: 'NGN' | 'USD' = /^NGN/i.test(cleanTextOrEmpty(firstCell(r, ['currency', 'ccy'], 'USD'))) ? 'NGN' : cleanTextOrEmpty(firstCell(r, ['currency', 'ccy'])) === '' ? 'USD' : (cleanTextOrEmpty(firstCell(r, ['currency', 'ccy'])).toUpperCase() === 'NGN' ? 'NGN' : 'USD');
    const amountCcy = amountRaw;
    let fxAtReceipt = legacyDecimal(firstCell(r, ['fx_rate', 'rate', 'exchange_rate', 'dollar_rate'], 0));
    if (poCcy === 'USD' && fxAtReceipt.lte(1)) {
      // Legacy USD receipts sometimes omitted the rate. Use the rate effective
      // on the receipt date so the CHECK (fx > 1) holds; note it for audit.
      const fxRow = await db.fxRate.findFirst({ where: { effectiveDate: { lte: payDate } }, orderBy: { effectiveDate: 'desc' } });
      fxAtReceipt = fxRow ? legacyDecimal(fxRow.rateNgnPerUsd.toString()) : legacyDecimal('1');
      if (fxAtReceipt.lte(1)) {
        reject('payment_records', refBase, `No FX rate on or before ${payDate.toISOString().slice(0, 10)} for USD receipt; treasury confirmation required.`);
        continue;
      } else {
        notes.push(`payment_records ${refBase}: USD receipt had no FX rate — resolved to the rate effective on ${payDate.toISOString().slice(0, 10)} (${fxAtReceipt.toFixed(4)}).`);
      }
    }
    if (poCcy === 'NGN') fxAtReceipt = legacyDecimal('1');

    const bankId = await ensureBank(cleanText(firstCell(r, ['bank_account_id', 'bank', 'bank_id'])), poCcy);
    if (!bankId) {
      reject('payment_records', refBase, 'No bank account available for the customer receipt.');
      continue;
    }
    const amountForPo = poCcy === 'USD' ? amountCcy : amountCcy.div(fxAtReceipt.gt(0) ? fxAtReceipt : legacyDecimal('1'));

    await db.customerPayment.create({
      data: {
        paymentRef,
        purchaseOrderId: cls.targetId!,
        bankAccountId: bankId,
        amount: (poCcy === 'USD' ? amountForPo : amountCcy).toFixed(2),
        currency: poCcy,
        fxRateAtReceipt: fxAtReceipt.toFixed(4),
        receiptDate: payDate,
        bankReference: cleanText(firstCell(r, ['bank_reference', 'teller', 'reference_no', 'bank_ref'])),
        notes: `Legacy payment_records row matched PO ${poNum} (${cls.via}${cls.via === 'EXACT' ? '' : ` via "${cleanTextOrEmpty(payableIdCell)}"`}).`,
        recordedById: resolveActor(firstCell(r, ['recorded_by', 'created_by', 'staff_id'])) ?? (await firstUserId()),
      },
    });
    existingRefs.customerPayments.add(paymentRef);
    tally('customer_payments', 'inserted');
  }

  // ---- Recompute every PO's payment_status from actual receipts ----
  if (!DRY_RUN) {
    const pos = await db.purchaseOrder.findMany({
      select: {
        id: true, poNumber: true, currency: true, totalAmount: true, paymentStatus: true,
        customerPayments: { select: { amount: true, currency: true, fxRateAtReceipt: true } },
      },
    });
    for (const po of pos) {
      const receipts: string[] = [];
      for (const p of po.customerPayments) {
        const amt = legacyDecimal(p.amount.toString());
        if (p.currency === po.currency) receipts.push(amt.toFixed(2));
        else if (po.currency === 'USD') receipts.push(amt.div(legacyDecimal(p.fxRateAtReceipt.toString())).toFixed(2));
        else receipts.push(amt.times(legacyDecimal(p.fxRateAtReceipt.toString())).toFixed(2));
      }
      const status = recomputePaymentStatus(legacyDecimal(po.totalAmount.toString()), receipts.map((r) => legacyDecimal(r)));
      if (status !== po.paymentStatus) {
        await db.purchaseOrder.update({ where: { id: po.id }, data: { paymentStatus: status } });
        tally('purchase_orders', 'transformed');
        if (po.poNumber === '2026-25-55' || /25-55/.test(po.poNumber)) {
          const paid = receipts.reduce((a, r) => a.plus(legacyDecimal(r)), legacyDecimal(0));
          notes.push(`PO ${po.poNumber}: payment_status recomputed ${po.paymentStatus} → ${status}; total ${legacyDecimal(po.totalAmount.toString()).toFixed(2)} − received ${paid.toFixed(2)} = ${(legacyDecimal(po.totalAmount.toString()).minus(paid)).toFixed(2)} ${po.currency}.`);
        }
      }
    }
  }
  void (await 0);
}

// ---------------------------------------------------------------------------
//  Step 7 — expenses
// ---------------------------------------------------------------------------

const categoriesByName = new Map<string, { id: string; name: string; costBucket: CostBucketName }>();

async function ensureCategory(rawName: string | null, bucketHint: CostBucketName | null): Promise<string> {
  const { name, costBucket } = canonicalCategory(rawName);
  const key = name.toLowerCase();
  const cached = categoriesByName.get(key);
  if (cached) return cached.id;

  const bucket = bucketHint ?? costBucket;
  const rec = await db.expenseCategory.upsert({
    where: { name },
    create: { name, costBucket: bucket },
    update: {},
  });
  categoriesByName.set(key, { id: rec.id, name: rec.name, costBucket: rec.costBucket as CostBucketName });
  existingRefs.categories.set(key, rec.id);
  tally('expense_categories', 'inserted');
  return rec.id;
}

async function migrateExpenseCategories(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'expense_cat');
  console.log(`▸ expense_categories ← expense_cat (${rows.length} rows)`);

  const merged = new Map<string, string[]>();
  for (const r of rows) {
    const rawName = cleanText(firstCell(r, ['name', 'category', 'expense_category', 'title', 'description']));
    if (!rawName) {
      reject('expense_cat', 'row', 'Blank category name.');
      continue;
    }
    const canon = canonicalCategory(rawName);
    merged.set(canon.name, [...(merged.get(canon.name) ?? []), rawName]);
    if (DRY_RUN) {
      tally('expense_categories', 'skipped');
      continue;
    }
    await ensureCategory(rawName, null);
  }
  for (const [canon, originals] of merged) {
    const distinct = [...new Set(originals)];
    if (distinct.length > 1) {
      notes.push(`expense_cat: merged ${distinct.map((d) => `"${d}"`).join(' + ')} → "${canon}".`);
      tally('expense_cat', 'transformed');
    }
  }
}

async function migrateGeneralExpenses(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'general_expenses');
  console.log(`▸ expenses ← general_expenses (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const legacyId = cleanTextOrEmpty(firstCell(r, ['id', 'expense_id', 'ref']));
    const ref = (legacyId || `EXP-LEG-${String(seq).padStart(6, '0')}`).slice(0, 40);
    if (existingRefs.expenses.has(ref)) {
      tally('expenses', 'skipped');
      continue;
    }
    let date: Date;
    try {
      date = parseLegacyDate(firstCell(r, ['date', 'expense_date', 'created_at']));
    } catch {
      reject('general_expenses', ref, 'Zero/invalid expense date.');
      continue;
    }
    const amount = legacyDecimal(firstCell(r, ['amount', 'amount_ngn', 'total', 'value', 'cost'], 0));
    if (amount.lte(0)) {
      reject('general_expenses', ref, `Non-positive expense amount (${amount.toFixed(2)}).`);
      continue;
    }
    // The legacy column is `expense_name`; without it every row fell through to
    // the "Legacy expense N" placeholder and the real description was lost.
    const description =
      cleanText(firstCell(r, ['expense_name', 'description', 'narration', 'details', 'particulars', 'purpose'])) ??
      `Legacy expense ${legacyId || seq}`;
    if (DRY_RUN) {
      tally('expenses', 'skipped');
      continue;
    }
    const categoryId = await ensureCategory(cleanText(firstCell(r, ['category', 'expense_category', 'category_id', 'type'])), null);
    const cat = categoriesByName.get((await db.expenseCategory.findUnique({ where: { id: categoryId }, select: { name: true } }))?.name.toLowerCase() ?? '');
    const costBucket = cat?.costBucket ?? 'ADMIN_OVERHEAD';
    const statusRaw = cleanTextOrEmpty(firstCell(r, ['status', 'state', 'approved'], 'approved')).toLowerCase();
    const status = statusRaw.includes('pend') || statusRaw === '0' ? 'PENDING' : statusRaw.includes('reject') ? 'REJECTED' : statusRaw.includes('paid') ? 'PAID' : statusRaw.includes('cancel') ? 'CANCELLED' : 'APPROVED';
    const createdBy = resolveActor(firstCell(r, ['recorded_by', 'created_by', 'staff_id', 'expense_by'])) ?? (await firstUserId());

    await db.expense.create({
      data: {
        expenseRef: ref,
        categoryId,
        costBucket,
        description,
        amountNgn: amount.toFixed(2),
        expenseDate: date,
        vendorName: cleanText(firstCell(r, ['vendor', 'vendor_name', 'payee', 'supplier'])),
        truckNo: cleanText(firstCell(r, ['truck_no', 'truck', 'vehicle'])),
        // `general_expenses` / `logistics_expenses` carry no bank column:
        // leave unassigned rather than booking onto a USD account.
        bankAccountId: await ensureBank(cleanText(firstCell(r, ['bank_account_id', 'bank'])), 'NGN', { allowFallback: false }),
        status: status as 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAID' | 'CANCELLED',
        notes: cleanText(firstCell(r, ['notes', 'note', 'remarks'])),
        expenseById: createdBy,
        approvedById: status === 'APPROVED' || status === 'PAID' ? actorId : null,
        approvedAt: status === 'APPROVED' || status === 'PAID' ? date : null,
      },
    });
    existingRefs.expenses.add(ref);
    tally('expenses', 'inserted');
  }
}

async function migrateLogisticsExpenses(conn: mysql.Connection | null): Promise<void> {
  const rows = await fetchTable(conn, 'logistics_expenses');
  console.log(`▸ expenses ← logistics_expenses (${rows.length} rows)`);

  let seq = 0;
  for (const r of rows) {
    seq += 1;
    const legacyId = cleanTextOrEmpty(firstCell(r, ['id', 'expense_id', 'ref']));
    const ref = (legacyId ? (legacyId.toUpperCase().startsWith('LEX-') ? legacyId : `LEX-${legacyId}`) : `LEX-LEG-${String(seq).padStart(6, '0')}`).slice(0, 40);
    if (existingRefs.expenses.has(ref)) {
      tally('expenses', 'skipped');
      continue;
    }
    let date: Date;
    try {
      date = parseLegacyDate(firstCell(r, ['date', 'expense_date', 'created_at']));
    } catch {
      reject('logistics_expenses', ref, 'Zero/invalid expense date.');
      continue;
    }
    const amount = legacyDecimal(firstCell(r, ['amount', 'amount_ngn', 'total', 'value', 'cost', 'charge'], 0));
    if (amount.lte(0)) {
      reject('logistics_expenses', ref, `Non-positive expense amount (${amount.toFixed(2)}).`);
      continue;
    }
    const rawCat = cleanText(firstCell(r, ['category', 'expense_category', 'type', 'item', 'description']));
    const costBucket = bucketForLogisticsCategory(rawCat);
    if (DRY_RUN) {
      tally('expenses', 'skipped');
      continue;
    }
    const categoryId = await ensureCategory(rawCat ?? 'Export Logistics', costBucket);
    const description = cleanText(firstCell(r, ['description', 'narration', 'details', 'particulars', 'item'])) ?? `Legacy logistics expense ${legacyId || seq}`;
    const statusRaw = cleanTextOrEmpty(firstCell(r, ['status', 'state', 'approved'], 'approved')).toLowerCase();
    const status = statusRaw.includes('pend') || statusRaw === '0' ? 'PENDING' : statusRaw.includes('reject') ? 'REJECTED' : statusRaw.includes('paid') ? 'PAID' : statusRaw.includes('cancel') ? 'CANCELLED' : 'APPROVED';
    const createdBy = resolveActor(firstCell(r, ['recorded_by', 'created_by', 'staff_id'])) ?? (await firstUserId());

    await db.expense.create({
      data: {
        expenseRef: ref,
        categoryId,
        costBucket,
        description,
        amountNgn: amount.toFixed(2),
        expenseDate: date,
        vendorName: cleanText(firstCell(r, ['vendor', 'vendor_name', 'payee', 'transporter'])),
        truckNo: cleanText(firstCell(r, ['truck_no', 'truck', 'vehicle', 'truck_number'])),
        // `general_expenses` / `logistics_expenses` carry no bank column:
        // leave unassigned rather than booking onto a USD account.
        bankAccountId: await ensureBank(cleanText(firstCell(r, ['bank_account_id', 'bank'])), 'NGN', { allowFallback: false }),
        status: status as 'PENDING' | 'APPROVED' | 'REJECTED' | 'PAID' | 'CANCELLED',
        notes: `Unified from legacy logistics_expenses${legacyId ? ` (id ${legacyId})` : ''}. Bucket: ${costBucket}.`,
        expenseById: createdBy,
        approvedById: status === 'APPROVED' || status === 'PAID' ? actorId : null,
        approvedAt: status === 'APPROVED' || status === 'PAID' ? date : null,
      },
    });
    existingRefs.expenses.add(ref);
    tally('expenses', 'inserted');
  }
}

// ---------------------------------------------------------------------------
//  Audit trail & report
// ---------------------------------------------------------------------------

async function writeEtlAudit(startedAt: Date): Promise<void> {
  if (DRY_RUN) return;
  const totalInserted = Object.values(stats).reduce((a, c) => a + c.inserted, 0);
  const totalUpdated = Object.values(stats).reduce((a, c) => a + c.updated, 0);
  const totalSkipped = Object.values(stats).reduce((a, c) => a + c.skipped, 0);
  const totalRejected = Object.values(stats).reduce((a, c) => a + c.rejected, 0);
  await db.auditLog.create({
    data: {
      actorId,
      actorRole: actorId ? undefined : null,
      entityType: 'ETL_RUN',
      entityId: `mysql:${process.env.MYSQL_DATABASE ?? 'pluckag1_erp_system'}`,
      action: 'ETL_IMPORT',
      afterJson: {
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        inserted: totalInserted,
        updated: totalUpdated,
        skipped: totalSkipped,
        rejected: totalRejected,
        notes: notes.slice(0, 200),
      } as never,
    },
  });
}

function printReport(): void {
  console.log('\n─── ETL SUMMARY ───────────────────────────────────────────────');
  const rows = Object.entries(stats).sort(([a], [b]) => a.localeCompare(b));
  for (const [bucket, c] of rows) {
    console.log(
      `  ${bucket.padEnd(22)} ins ${String(c.inserted).padStart(5)}  upd ${String(c.updated).padStart(5)}  ` +
        `skip ${String(c.skipped).padStart(5)}  xform ${String(c.transformed).padStart(5)}  rej ${String(c.rejected).padStart(3)}`,
    );
  }
  if (rejections.length > 0) {
    console.log('\n─── REJECTED ROWS (not written) ───────────────────────────────');
    for (const r of rejections.slice(0, 100)) console.log(`  [${r.table}] ${r.ref}: ${r.reason}`);
    if (rejections.length > 100) console.log(`  … and ${rejections.length - 100} more`);
  }
  if (notes.length > 0) {
    console.log('\n─── NOTES / ANOMALIES RESOLVED ────────────────────────────────');
    for (const n of notes.slice(0, 80)) console.log(`  • ${n}`);
    if (notes.length > 80) console.log(`  … and ${notes.length - 80} more`);
  }
  console.log(DRY_RUN ? '\nDRY RUN — no writes were performed.' : '\n✓ Legacy migration complete.');
}

// ---------------------------------------------------------------------------
//  Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const startedAt = new Date();
  console.log(`\nPluck Agro — forensic MySQL → PostgreSQL ETL${DRY_RUN ? ' (DRY RUN)' : ''}`);
  await loadJsonSource();
  if (!jsonSource) {
    console.log(`  source : mysql://${process.env.MYSQL_USER ?? 'root'}@${process.env.MYSQL_HOST ?? '127.0.0.1'}:${process.env.MYSQL_PORT ?? 3306}/${process.env.MYSQL_DATABASE ?? 'pluckag1_erp_system'}`);
  }

  const conn: mysql.Connection | null = jsonSource ? null : await mysql.createConnection(mysqlConfig());
  try {
    await primeCaches();

    // FX first: later steps read the closest rate on or before a posting date.
    if (wants('fx_rates')) await migrateFxRates(conn);
    if (wants('users')) await migrateUsers(conn);
    if (wants('products')) await migrateProducts(conn);
    if (wants('suppliers')) await migrateSuppliers(conn);
    if (wants('customers')) await migrateCustomers(conn);
    if (wants('banks')) await migrateBankAccounts(conn);
    if (wants('bank_closing')) await migrateBankClosingBalances(conn);
    if (wants('stock_sheet')) await migrateStockSheet(conn);
    if (wants('daily_log_sheet')) await migrateDailyLog(conn);
    if (wants('credit_sheet')) await migrateCreditSheet(conn);
    if (wants('purchase_order')) await migratePurchaseOrders(conn);
    if (wants('payment_records')) await migratePaymentRecords(conn);
    if (wants('expense_cat')) await migrateExpenseCategories(conn);
    if (wants('general_expenses')) await migrateGeneralExpenses(conn);
    if (wants('logistics_expenses')) await migrateLogisticsExpenses(conn);

    await refreshCategoriesCache();
    await writeEtlAudit(startedAt);
    printReport();
  } finally {
    if (conn) await conn.end();
    await db.$disconnect();
  }
}

async function refreshCategoriesCache(): Promise<void> {
  if (DRY_RUN) return;
  const cats = await db.expenseCategory.findMany({ select: { id: true, name: true, costBucket: true } });
  for (const c of cats) {
    categoriesByName.set(c.name.toLowerCase(), { id: c.id, name: c.name, costBucket: c.costBucket as CostBucketName });
  }
}

// Referenced for completeness — the by-product mapping table is shared with the
// cleaning-log splitter above.
void WASTE_FIELD_TO_GRADE;
void poDigits;

main().catch(async (err) => {
  console.error('\n✗ ETL failed:', err);
  await db.$disconnect().catch(() => undefined);
  process.exit(1);
});
