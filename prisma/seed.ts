/**
 * ============================================================================
 *  PLUCK AGRO ALLIED LIMITED — SEED (PHASE 2 — RICH DEMO DATASET)
 *  ---------------------------------------------------------------------------
 *  Idempotent reference data + ~9 months of operating history so every one
 *  of the 40 screens renders meaningful figures:
 *    users (real scrypt hashes), products, suppliers, customers, bank accounts,
 *    FX rates (daily-ish), expense categories, cost templates, clean prices,
 *    buy/sell POs (approved/pending), customer payments, dispatches,
 *    export ledger + documents, stock purchases (approved/pending),
 *    supplier advances, cleaning logs (~15 weeks), transfers, powder milling,
 *    waste sales, stock counts + reconciliations, imprest accounts/transactions,
 *    expenses, corporate payables + settlements, fixed assets, investments,
 *    approval tickets, audit logs.
 *
 *  All money/weight values are STRINGS formatted by Decimal.js helpers.
 * ============================================================================
 */

import 'dotenv/config';

import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../src/generated/prisma/client.js';
import { hashPassword } from '../src/lib/password.js';
import { allocateRef } from '../src/lib/ref-sequence.js';
import { toKgString, toMoneyString, toRateString, toDecimal } from '../src/lib/money.js';
import { boundedSeedFollowup } from '../src/services/seed-receipts.js';

// This seed destroys all application and audit data. Fail closed before connecting.
const seedUrl = process.env.DATABASE_URL;
if (process.env.NODE_ENV === 'production') throw new Error('Dev seed reset forbidden in production.');
if (process.env.ALLOW_DEV_SEED_RESET !== 'YES') throw new Error('Dev seed reset requires ALLOW_DEV_SEED_RESET=YES.');
if (!seedUrl) throw new Error('DATABASE_URL is required.');
const seedHost = new URL(seedUrl).hostname;
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(seedHost)) throw new Error('Dev seed reset requires a loopback database host.');

// `max: 1` — the embedded dev Postgres (PGlite socket server) handles a
// single client connection; Prisma serialises everything onto it.
const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL!,
  max: 1,
  idleTimeoutMillis: 0,
});
const db = new PrismaClient({ adapter });

// Deterministic PRNG so re-seeding yields identical figures.
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(20261214);
const between = (min: number, max: number) => min + rnd() * (max - min);
const pick = <T,>(arr: readonly T[]): T => arr[Math.floor(rnd() * arr.length)] as T;

const D = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));

async function reset() {
  // Known ETL markers are checked before any DDL. Legacy identifiers alone
  // are insufficient because the synthetic seed itself uses legacy-style codes.
  const etlAudit = await db.auditLog.count({ where: { OR: [{ action: { contains: 'ETL', mode: 'insensitive' } }, { entityType: { contains: 'ETL', mode: 'insensitive' } }] } });
  const markerRows = await db.$queryRaw<Array<{ count: bigint }>>`
    SELECT COUNT(*)::bigint AS count FROM (
      SELECT notes FROM customer_payments UNION ALL SELECT notes FROM purchase_orders
      UNION ALL SELECT notes FROM stock_purchases UNION ALL SELECT notes FROM daily_cleaning_logs
      UNION ALL SELECT description AS notes FROM supplier_advances UNION ALL SELECT reason AS notes FROM stock_reconciliations
      UNION ALL SELECT notes FROM suppliers UNION ALL SELECT notes FROM customers
    ) x WHERE notes ILIKE '%legacy%' OR notes ILIKE '%ETL%' OR notes ILIKE '%migrat%'
  `;
  const users = await db.user.findMany({ select: { email: true, staffCode: true } });
  const expected = new Set(['director@pluckagro.ng|PLK-EMP-0001', 'cfo@pluckagro.ng|PLK-EMP-0002', 'hod@pluckagro.ng|PLK-EMP-0003', 'ops@pluckagro.ng|PLK-EMP-0004']);
  const syntheticUsers = users.length === 4 && users.every(u => expected.has(`${u.email}|${u.staffCode}`));
  const [badPo, badReceipt, badStock, badCleaning] = await Promise.all([
    db.purchaseOrder.count({ where: { NOT: { poNumber: { startsWith: 'PO-2026-' } } } }),
    db.customerPayment.count({ where: { NOT: { paymentRef: { startsWith: 'RCPT-2026-' } } } }),
    db.stockPurchase.count({ where: { NOT: { stockRef: { startsWith: 'STK-2026-' } } } }),
    db.dailyCleaningLog.count({ where: { NOT: { logRef: { startsWith: 'CLN-2026-' } } } }),
  ]);
  if (etlAudit || (markerRows[0]?.count ?? 0n) > 0n || !syntheticUsers || badPo || badReceipt || badStock || badCleaning) {
    throw new Error(`Reset refused: dataset is not confirmed synthetic (ETL audits=${etlAudit}, note markers=${markerRows[0]?.count ?? 0n}, known users=${syntheticUsers}, non-seed refs=${badPo + badReceipt + badStock + badCleaning}).`);
  }
  console.log('  ✓ Loopback + explicit reset consent + expected seed users/refs + no known ETL audit/note markers.');
  console.log('  ! Marker screening cannot prove absence of unmarked legacy rows.');
  // DDL and truncation share a transaction, so errors restore audit triggers.
  await db.$transaction(async tx => {
    await tx.$executeRawUnsafe(`DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs`);
    await tx.$executeRawUnsafe(`DROP TRIGGER IF EXISTS trg_audit_logs_no_truncate ON audit_logs`);
    await tx.$executeRawUnsafe(`
      TRUNCATE TABLE
        audit_logs, password_reset_tokens, export_documents, export_ledger,
        powder_milling_logs, imprest_transactions, imprest_accounts,
        stock_reconciliations, stock_counts, waste_sales, dispatches,
        customer_payments, purchase_orders, daily_cleaning_logs,
        clean_product_transfers, supplier_advances, stock_purchases,
        approval_tickets, investments, fixed_assets, payable_settlements,
        corporate_payables, expenses, expense_categories,
        bank_closing_balances, bank_instructions,
        fx_rates, bank_accounts, customers, suppliers,
        product_cost_templates, product_clean_prices, products, users
      RESTART IDENTITY CASCADE
    `);
    await tx.$executeRawUnsafe(`CREATE TRIGGER trg_audit_logs_immutable BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION fn_audit_logs_immutable()`);
    await tx.$executeRawUnsafe(`CREATE TRIGGER trg_audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs FOR EACH STATEMENT EXECUTE FUNCTION fn_audit_logs_immutable()`);
  });
}

async function main() {
  console.log('▸ Seeding Pluck Agro ERP (Phase 2 rich dataset)…');
  await reset();

  // ---------------------------------------------------------------------
  // 1. Users
  // ---------------------------------------------------------------------
  const passwordHashes = await Promise.all([
    hashPassword('Director@2026'),
    hashPassword('Cfo@2026'),
    hashPassword('Hod@2026'),
    hashPassword('Ops@2026'),
  ]);

  const [director, cfo, hod, ops] = await Promise.all([
    db.user.create({ data: { staffCode: 'PLK-EMP-0001', fullName: 'Alhaji Umar Farouk', email: 'director@pluckagro.ng', phone: '+234-803-100-0001', passwordHash: passwordHashes[0]!, role: 'DIRECTOR' } }),
    db.user.create({ data: { staffCode: 'PLK-EMP-0002', fullName: 'Aisha Bello', email: 'cfo@pluckagro.ng', phone: '+234-803-100-0002', passwordHash: passwordHashes[1]!, role: 'CFO' } }),
    db.user.create({ data: { staffCode: 'PLK-EMP-0003', fullName: 'Ibrahim Musa', email: 'hod@pluckagro.ng', phone: '+234-803-100-0003', passwordHash: passwordHashes[2]!, role: 'HOD' } }),
    db.user.create({ data: { staffCode: 'PLK-EMP-0004', fullName: 'Grace Okonkwo', email: 'ops@pluckagro.ng', phone: '+234-803-100-0004', passwordHash: passwordHashes[3]!, role: 'OPERATIONS_STAFF' } }),
  ]);
  console.log('  ✓ 4 users (scrypt hashes; passwords documented in README)');

  // ---------------------------------------------------------------------
  // 1b. The remaining roles — one account per role so every persona has a
  //     verified sign-in on a fresh install (ACCOUNTANT, HR_MANAGER and the
  //     two site-scoped FARM_MANAGERs). Idempotent upserts: re-running the
  //     seed re-pins the documented manual password rather than duplicating.
  //     Farm sites are created by migration 0015; the manager profile is
  //     attached only when the site exists.
  // ---------------------------------------------------------------------
  // Never committed: the seed reads the manual password from the environment.
  // If it is absent the manual accounts are skipped entirely rather than pinned
  // to a guessable literal.
  const MANUAL_PASSWORD = process.env.MANUAL_PASSWORD?.trim() ?? '';
  const manualHash = MANUAL_PASSWORD ? await hashPassword(MANUAL_PASSWORD) : null;

  const manualRoles = [
    { staffCode: 'PLK-MAN-0001', fullName: 'Aminu Bello (Manual — Director)', email: 'director.manual@pluckagro.com', role: 'DIRECTOR' as const },
    { staffCode: 'PLK-MAN-0002', fullName: 'Zainab Yusuf (Manual — CFO)', email: 'cfo.manual@pluckagro.com', role: 'CFO' as const },
    { staffCode: 'PLK-MAN-0003', fullName: 'Tunde Okafor (Manual — Accountant)', email: 'accountant.manual@pluckagro.com', role: 'ACCOUNTANT' as const },
    { staffCode: 'PLK-MAN-0004', fullName: 'Ngozi Eze (Manual — HR Manager)', email: 'hr.manager@pluckagro.ng', role: 'HR_MANAGER' as const },
    { staffCode: 'PLK-MAN-0005', fullName: 'Hauwa Sani (Manual)', email: 'hr.manual@pluckagro.com', role: 'HR_MANAGER' as const },
    { staffCode: 'PLK-MAN-0006', fullName: 'Emeka Nwosu (Manual — Abuja)', email: 'farm.abuja.manual@pluckagro.com', role: 'FARM_MANAGER' as const, siteCode: 'FRM-ABUJA-01' },
    { staffCode: 'PLK-MAN-0007', fullName: 'Sadiq Lawal (Manual)', email: 'hod.manual@pluckagro.com', role: 'HOD' as const },
    { staffCode: 'PLK-MAN-0008', fullName: 'Rukayat Adeniyi (Manual)', email: 'ops.manual@pluckagro.com', role: 'OPERATIONS_STAFF' as const },
  ];
  if (manualHash) {
    for (const m of manualRoles) {
        const u = await db.user.upsert({
          where: { email: m.email },
          update: { staffCode: m.staffCode, fullName: m.fullName, role: m.role, passwordHash: manualHash, isActive: true, mustChangePassword: false },
          create: { staffCode: m.staffCode, fullName: m.fullName, email: m.email, passwordHash: manualHash, role: m.role, isActive: true, mustChangePassword: false },
        });
        if (m.role === 'FARM_MANAGER' && m.siteCode) {
          const site = await db.farmSite.findFirst({ where: { siteCode: m.siteCode }, select: { id: true } });
          if (site) {
            const existingProfile = await db.farmManager.findUnique({ where: { userId: u.id }, select: { id: true } });
            if (existingProfile) {
              await db.farmManager.update({ where: { id: existingProfile.id }, data: { primaryFarmSiteId: site.id, assignedSiteIds: [site.id], canViewAllSites: false, isActive: true } });
            } else {
              const managerCode = await db.$transaction(async (tx) => allocateRef(tx, { prefix: 'FM', table: 'farm_managers', column: 'manager_code', width: 3 }));
              await db.farmManager.create({ data: { managerCode, userId: u.id, primaryFarmSiteId: site.id, assignedSiteIds: [site.id], canViewAllSites: false, appointedAt: new Date(), appointedById: director.id, isActive: true } });
            }
          }
        }
      }
    }
  console.log(manualHash ? `  ✓ ${manualRoles.length} manual role accounts upserted` : '  · manual role accounts skipped (set MANUAL_PASSWORD to provision them)');

  // ---------------------------------------------------------------------
  // 2. Products
  // ---------------------------------------------------------------------
  const products = {
    gr1: await db.product.create({ data: { legacyCode: 'Plck-Prd-0001', grade: 'GR_I', name: 'Gum Arabic — Grade I', description: 'Premium clean grade for export contracts.', defaultWasteNrvPerKg: '1200.00' } }),
    gr2: await db.product.create({ data: { legacyCode: 'Plck-Prd-0002', grade: 'GR_II', name: 'Gum Arabic — Grade II', description: 'Standard clean grade.', defaultWasteNrvPerKg: '900.00' } }),
    pp: await db.product.create({ data: { legacyCode: 'Plck-Prd-0003', grade: 'PP', name: 'Gum Arabic — PP (Powder)', description: 'Processed powder grade.', defaultWasteNrvPerKg: '750.00' } }),
    gr2s: await db.product.create({ data: { legacyCode: 'Plck-Prd-0004', grade: 'GR_II_SPECIAL', name: 'Gum Arabic — Grade II Special', description: 'Special re-graded clean product.', defaultWasteNrvPerKg: '1000.00' } }),
  };
  const productList = Object.values(products);

  // Clean price history (monthly benchmarks for the last 10 months)
  const cleanPriceRows = [] as Array<{ productId: string; currency: 'NGN' | 'USD'; pricePerKg: string; effectiveDate: Date; sourceNote: string }>;
  const months: Array<[number, number]> = [
    [3, 31], [4, 30], [5, 31], [6, 30], [7, 31], [8, 31], [9, 30], [10, 31], [11, 30], [12, 10],
  ];
  for (const [m, d] of months) {
    cleanPriceRows.push({ productId: products.gr1.id, currency: 'USD', pricePerKg: toRateString(between(3.85, 4.45)), effectiveDate: D(2026, m, d), sourceNote: 'Export benchmark' });
    cleanPriceRows.push({ productId: products.gr2.id, currency: 'USD', pricePerKg: toRateString(between(3.1, 3.6)), effectiveDate: D(2026, m, d), sourceNote: 'Export benchmark' });
    cleanPriceRows.push({ productId: products.gr2s.id, currency: 'USD', pricePerKg: toRateString(between(3.5, 4.0)), effectiveDate: D(2026, m, d), sourceNote: 'Export benchmark' });
    cleanPriceRows.push({ productId: products.pp.id, currency: 'USD', pricePerKg: toRateString(between(2.6, 3.0)), effectiveDate: D(2026, m, d), sourceNote: 'Export benchmark' });
  }
  await db.productCleanPrice.createMany({ data: cleanPriceRows });

  // Cost templates (per container, 20 MT = 20000 kg)
  await db.productCostTemplate.createMany({
    data: [
      { productId: products.gr1.id, templateName: 'GR-I 20MT Container', containerCount: 1, tonnagePerContainer: '20.000', currency: 'NGN', cleaningCost: '1800000.00', gradingCost: '900000.00', sackCost: '650000.00', innerBagCost: '250000.00', transportCost: '2200000.00', supervisorCost: '400000.00', loadingCost: '300000.00', exportCharges: '1600000.00', carriageInward: '500000.00', escortCost: '350000.00', miscellaneousCost: '300000.00', effectiveDate: D(2026, 11, 1), isActive: true, notes: 'Standard Kano-Lagos FOB template' },
      { productId: products.gr2.id, templateName: 'GR-II 20MT Container', containerCount: 1, tonnagePerContainer: '20.000', currency: 'NGN', cleaningCost: '1500000.00', gradingCost: '750000.00', sackCost: '650000.00', innerBagCost: '250000.00', transportCost: '2200000.00', supervisorCost: '400000.00', loadingCost: '300000.00', exportCharges: '1600000.00', carriageInward: '500000.00', escortCost: '350000.00', miscellaneousCost: '300000.00', effectiveDate: D(2026, 11, 1), isActive: true },
      { productId: products.gr2s.id, templateName: 'GR-II Special 20MT Container', containerCount: 1, tonnagePerContainer: '20.000', currency: 'NGN', cleaningCost: '1650000.00', gradingCost: '850000.00', sackCost: '650000.00', innerBagCost: '250000.00', transportCost: '2200000.00', supervisorCost: '400000.00', loadingCost: '300000.00', exportCharges: '1600000.00', carriageInward: '500000.00', escortCost: '350000.00', miscellaneousCost: '300000.00', effectiveDate: D(2026, 11, 1), isActive: true },
      { productId: products.pp.id, templateName: 'PP Powder 20MT Container', containerCount: 1, tonnagePerContainer: '20.000', currency: 'NGN', cleaningCost: '1400000.00', gradingCost: '700000.00', sackCost: '700000.00', innerBagCost: '250000.00', transportCost: '2100000.00', supervisorCost: '380000.00', loadingCost: '280000.00', exportCharges: '1600000.00', carriageInward: '480000.00', escortCost: '330000.00', miscellaneousCost: '280000.00', effectiveDate: D(2026, 11, 1), isActive: true },
    ],
  });
  console.log('  ✓ products + clean prices + cost templates');

  // ---------------------------------------------------------------------
  // 3. Expense categories (typed cost buckets)
  // ---------------------------------------------------------------------
  const catDefs: Array<[string, 'DIRECT_FACTORY' | 'EXPORT_LOGISTICS' | 'ADMIN_OVERHEAD' | 'DIRECTOR_DRAW' | 'OTHER_REVENUE_OFFSET', string]> = [
    ['Cleaning Labour', 'DIRECT_FACTORY', 'Factory cleaning wages'],
    ['Grading Labour', 'DIRECT_FACTORY', 'Grade sorting labour'],
    ['Supervisors', 'DIRECT_FACTORY', 'Shift supervisors'],
    ['Inspectors', 'DIRECT_FACTORY', 'Quality inspectors'],
    ['Scaling & Weighing', 'DIRECT_FACTORY', 'Weighbridge and scaling'],
    ['Factory Diesel', 'DIRECT_FACTORY', 'Generator and machinery diesel'],
    ['Factory Water', 'DIRECT_FACTORY', 'Water supply for the line'],
    ['Factory Repairs', 'DIRECT_FACTORY', 'Plant maintenance and spares'],
    ['Staff Transport (Factory)', 'DIRECT_FACTORY', 'Workers transport to the factory'],
    ['POS / Bank Charges (Factory)', 'DIRECT_FACTORY', 'Transaction charges on factory payments'],
    ['Inland Freight (Kano–Lagos)', 'EXPORT_LOGISTICS', 'Trucking to Lagos port'],
    ['Escort Fees', 'EXPORT_LOGISTICS', 'Security escort for haulage'],
    ['Terminal Handling (THC)', 'EXPORT_LOGISTICS', 'Port terminal handling'],
    ['Port & Customs Charges', 'EXPORT_LOGISTICS', 'Customs clearance and port dues'],
    ['Office Expenses', 'ADMIN_OVERHEAD', 'Head office running costs'],
    ['Data Subscriptions', 'ADMIN_OVERHEAD', 'ERP, internet and software'],
    ['Staff Welfare', 'ADMIN_OVERHEAD', 'Staff welfare and benefits'],
    ['Admin Salaries', 'ADMIN_OVERHEAD', 'Non-factory salaries'],
    ['Tax & Levies', 'ADMIN_OVERHEAD', 'Statutory taxes and levies'],
    ['Director Draw', 'DIRECTOR_DRAW', 'Equity draws tracked separately'],
    ['Waste Sale Offset', 'OTHER_REVENUE_OFFSET', 'By-product proceeds applied against cost'],
  ];
  const categories = await Promise.all(
    catDefs.map(([name, costBucket, description]) => db.expenseCategory.create({ data: { name, costBucket, description } })),
  );
  const catByName = (n: string) => categories.find((c) => c.name === n)!;
  console.log(`  ✓ ${categories.length} expense categories`);

  // ---------------------------------------------------------------------
  // 4. Bank accounts + weekly closing balances
  // ---------------------------------------------------------------------
  const banks = await Promise.all([
    db.bankAccount.create({ data: { legacyBankCode: 'PLK-BNK-001', bankName: 'Zenith Bank Plc', accountName: 'Pluck Agro Allied Limited', accountNumber: '1234567890', currency: 'NGN', sortCode: '057', swiftCode: 'ZEIBNGLA' } }),
    db.bankAccount.create({ data: { legacyBankCode: 'PLK-BNK-002', bankName: 'GTBank Plc', accountName: 'Pluck Agro Allied Limited — Export Domiciliary', accountNumber: '0123456789', currency: 'USD', sortCode: '058', swiftCode: 'GTBINGLA', intermediaryBank: 'Standard Chartered Bank, New York' } }),
    db.bankAccount.create({ data: { legacyBankCode: 'PLK-BNK-003', bankName: 'Access Bank Plc', accountName: 'Pluck Agro Allied Limited — Ops', accountNumber: '0987654321', currency: 'NGN', sortCode: '044', swiftCode: 'ABNGNGLA' } }),
  ]);
  const [ngnBank, usdBank, opsBank] = banks as [typeof banks[0], typeof banks[0], typeof banks[0]];

  // Weekly closing balances for the last 12 weeks
  const closingRows = [] as Array<{ bankAccountId: string; closingBalance: string; weekEnding: Date; recordedById: string }>;
  let balNgn = 142_000_000;
  let balUsd = 118_000;
  let balOps = 46_000_000;
  for (let w = 11; w >= 0; w--) {
    const dt = new Date(Date.UTC(2026, 11, 13) - w * 7 * 86400_000);
    balNgn += between(-9_000_000, 16_000_000);
    balUsd += between(-11_000, 24_000);
    balOps += between(-3_000_000, 6_000_000);
    closingRows.push({ bankAccountId: ngnBank.id, closingBalance: toMoneyString(balNgn), weekEnding: dt, recordedById: cfo.id });
    closingRows.push({ bankAccountId: usdBank.id, closingBalance: toMoneyString(balUsd), weekEnding: dt, recordedById: cfo.id });
    closingRows.push({ bankAccountId: opsBank.id, closingBalance: toMoneyString(balOps), weekEnding: dt, recordedById: cfo.id });
  }
  await db.bankClosingBalance.createMany({ data: closingRows });
  console.log('  ✓ 3 bank accounts + 36 weekly closing balances');

  // ---------------------------------------------------------------------
  // 5. FX rates (weekly from Mar to Dec)
  // ---------------------------------------------------------------------
  const fxRows = [] as Array<{ rateNgnPerUsd: string; effectiveDate: Date; source: string; createdById: string; approvedById: string }>;
  let fx = 1505;
  const fxStart = Date.UTC(2026, 2, 2);
  const fxEnd = Date.UTC(2026, 11, 12);
  // NB: Date.UTC(...) is a number, not a Date — loop on epoch milliseconds.
  for (let ms = fxStart; ms <= fxEnd; ms += 7 * 86400_000) {
    fx = Math.max(1380, fx + between(-9, 17));
    fxRows.push({ rateNgnPerUsd: toRateString(fx), effectiveDate: new Date(ms), source: 'CBN official', createdById: cfo.id, approvedById: cfo.id });
  }
  // Ensure a rate effective exactly on 2026-12-10 & 2026-12-14
  fxRows.push({ rateNgnPerUsd: '1615.0000', effectiveDate: D(2026, 12, 10), source: 'CBN official', createdById: cfo.id, approvedById: cfo.id });
  fxRows.push({ rateNgnPerUsd: '1622.5000', effectiveDate: D(2026, 12, 14), source: 'CBN official', createdById: cfo.id, approvedById: cfo.id });
  await db.fxRate.createMany({ data: fxRows });
  const LATEST_FX = 1622.5;
  console.log(`  ✓ ${fxRows.length} FX rates`);

  // ---------------------------------------------------------------------
  // 6. Suppliers & Customers
  // ---------------------------------------------------------------------
  const suppliers = await Promise.all([
    db.supplier.create({ data: { legacySupplierCode: 'Plck-Spl-9182-001', name: 'Kano Gum Collectors Cooperative', contactName: 'Malam Sani', phone: '+234-803-111-0001', city: 'Kano', state: 'Kano', bankName: 'Zenith Bank Plc', bankAccountName: 'Kano Gum Collectors Cooperative', bankAccountNumber: '2233445566' } }),
    db.supplier.create({ data: { legacySupplierCode: 'Plck-Spl-9182-002', name: 'Dawanau Market Agents Ltd', contactName: 'Hajiya Amina', phone: '+234-803-111-0002', city: 'Kano', state: 'Kano', bankName: 'Access Bank Plc', bankAccountName: 'Dawanau Market Agents Ltd', bankAccountNumber: '3344556677' } }),
    db.supplier.create({ data: { legacySupplierCode: 'Plck-Spl-9182-003', name: 'Bauchi Field Buyers Union', contactName: 'Mallam Ibrahim', phone: '+234-803-111-0003', city: 'Bauchi', state: 'Bauchi', bankName: 'GTBank Plc', bankAccountName: 'Bauchi Field Buyers Union', bankAccountNumber: '4455667788' } }),
    db.supplier.create({ data: { legacySupplierCode: 'Plck-Spl-9182-004', name: 'Gum Arabic Aggregators — Jigawa', contactName: 'Alhaji Sale', phone: '+234-803-111-0004', city: 'Dutse', state: 'Jigawa', bankName: 'Zenith Bank Plc', bankAccountName: 'Gum Arabic Aggregators Jigawa', bankAccountNumber: '5566778899' } }),
  ]);

  const customers = await Promise.all([
    db.customer.create({ data: { legacyCustomerCode: 'Plc-Cust-3957', buyerName: 'Jean-Luc Moreau', companyName: 'EuroGum Trading SARL', email: 'buyer@eurogum.example', phone: '+33-1-0000-0000', addressLine1: '12 Quai du Port', city: 'Marseille', country: 'France' } }),
    db.customer.create({ data: { legacyCustomerCode: 'Plc-Cust-3958', buyerName: 'Klaus Weber', companyName: 'RheinGum GmbH', email: 'einkauf@rheingum.example', phone: '+49-30-000000', addressLine1: 'Friedrichstrasse 88', city: 'Berlin', country: 'Germany' } }),
    db.customer.create({ data: { legacyCustomerCode: 'Plc-Cust-3959', buyerName: 'Ngozi Eze', companyName: 'Lagos Confectionery Ltd', email: 'procurement@lagosconfection.example', phone: '+234-802-000-0002', addressLine1: '14 Adeola Odeku St', city: 'Lagos', country: 'Nigeria' } }),
    db.customer.create({ data: { legacyCustomerCode: 'Plc-Cust-3960', buyerName: 'Ahmed Al-Mansoor', companyName: 'Gulf Ingredients FZE', email: 'trade@gulfingredients.example', phone: '+971-4-000000', addressLine1: 'Jebel Ali Free Zone', city: 'Dubai', country: 'UAE' } }),
  ]);
  console.log(`  ✓ ${suppliers.length} suppliers, ${customers.length} customers`);

  // ---------------------------------------------------------------------
  // 7. Stock purchases (approved + pending) across May–Dec
  // ---------------------------------------------------------------------
  const stockRows = [] as Array<{ stockRef: string; supplierId: string; productId: string; qtyKg: string; bagsCount: number; unitCostNgn: string; totalNgn: string; purchaseDate: Date; status: 'APPROVED' | 'PENDING'; isOpeningStock: boolean; createdById: string; approvedById?: string; approvedAt?: Date }>;
  let stkSeq = 1;
  const rawPriceByMonth = (m: number) => 10500 + (m - 4) * 420 + between(-250, 250);
  for (let m = 4; m <= 12; m++) {
    const days = m === 12 ? 10 : 28;
    for (let i = 0; i < 8; i++) {
      const day = Math.min(days, 1 + Math.floor((i * days) / 8));
      const date = D(2026, m, day);
      if (date > D(2026, 12, 13)) continue;
      const qtyKg = Math.round(between(6000, 14000));
      const price = rawPriceByMonth(m);
      const isPending = (m === 12 && i >= 6) || (m === 11 && i === 7);
      stockRows.push({
        stockRef: `STK-2026-${String(stkSeq++).padStart(4, '0')}`,
        supplierId: pick(suppliers).id,
        productId: pick(productList).id,
        qtyKg: toKgString(qtyKg),
        bagsCount: Math.ceil(qtyKg / 50),
        unitCostNgn: toRateString(price),
        totalNgn: toMoneyString(toDecimal(qtyKg).times(price)),
        purchaseDate: date,
        status: isPending ? 'PENDING' : 'APPROVED',
        isOpeningStock: m === 4 && i === 0,
        createdById: pick([hod, cfo, ops, director]).id,
        ...(isPending ? {} : { approvedById: pick([director, hod, cfo]).id, approvedAt: new Date(date.getTime() + 86400_000) }),
      });
    }
  }
  await db.stockPurchase.createMany({ data: stockRows });
  console.log(`  ✓ ${stockRows.length} stock purchases (approx)`);

  // ---------------------------------------------------------------------
  // 8. Supplier advances (DISBURSEMENT / REFUND / ADJUSTMENT)
  // ---------------------------------------------------------------------
  const advRows = [] as Array<{ transactionRef: string; supplierId: string; productId?: string; bankAccountId: string; entryType: 'DISBURSEMENT' | 'REFUND' | 'ADJUSTMENT'; amountNgn: string; description: string; transactionDate: Date; recordedById: string }>;
  let advSeq = 1;
  for (let m = 4; m <= 12; m++) {
    const n = m === 12 ? 4 : 3;
    for (let i = 0; i < n; i++) {
      const date = D(2026, m, Math.min(27, 3 + i * 8));
      if (date > D(2026, 12, 13)) continue;
      const supplier = pick(suppliers);
      const amt = toMoneyString(between(1_800_000, 6_500_000));
      advRows.push({ transactionRef: `ADV-2026-${String(advSeq++).padStart(4, '0')}`, supplierId: supplier.id, productId: pick(productList).id, bankAccountId: pick([ngnBank, opsBank]).id, entryType: 'DISBURSEMENT', amountNgn: amt, description: 'Cash advance to buying agent', transactionDate: date, recordedById: cfo.id });
      if (rnd() < 0.28) {
        advRows.push({ transactionRef: `ADV-2026-${String(advSeq++).padStart(4, '0')}`, supplierId: supplier.id, productId: pick(productList).id, bankAccountId: pick([ngnBank, opsBank]).id, entryType: 'REFUND', amountNgn: toMoneyString(-between(200_000, 900_000) * (rnd() < 0.2 ? -1 : 1)), description: rnd() < 0.2 ? 'Negative adjustment for moisture loss' : 'Agent cash refund', transactionDate: new Date(date.getTime() + 6 * 86400_000), recordedById: cfo.id });
      }
    }
  }
  await db.supplierAdvance.createMany({ data: advRows });
  console.log(`  ✓ ${advRows.length} supplier advance entries`);

  // ---------------------------------------------------------------------
  // 9. Daily cleaning logs (Approved, DRAFT & SUBMITTED mix) — 8 weeks daily
  // ---------------------------------------------------------------------
  const cleanRows = [] as Array<{ logRef: string; productId: string; productionDate: Date; rawUsedKg: string; cleanOutputKg: string; redGumKg: string; dangerKg: string; stoneGumKg: string; tsakiKg: string; dustKg: string; grade3Kg: string; powderKg: string; grade2SpecialKg: string; unseenLossKg: string; status: 'APPROVED' | 'DRAFT' | 'SUBMITTED' | 'CANCELLED'; recordedById: string; approvedById?: string; approvedAt?: Date }>;
  let clnSeq = 1;
  for (let day = 0; day < 70; day++) {
    const date = new Date(Date.UTC(2026, 11, 13) - day * 86400_000);
    // ~5 days/week operating
    if ([4, 0].includes(date.getUTCDay())) continue; // skip Thu & Sun
    const raw = Math.round(between(6000, 9500));
    const clean = Math.round(raw * between(0.76, 0.82));
    const wastePool = raw - clean;
    const split = [0.07, 0.02, 0.055, 0.05, 0.09, 0.28, 0.04, 0.15] as const; // shares of wastePool for 8 by-products
    const remain = wastePool - split.reduce((s, x) => s + x * wastePool, 0);
    const by = split.map((s) => Math.round(s * wastePool));
    const unseen = Math.round(remain);
    const status: 'APPROVED' | 'DRAFT' | 'SUBMITTED' = day === 0 || day === 1 ? 'DRAFT' : day === 2 || day === 3 ? 'SUBMITTED' : 'APPROVED';
    cleanRows.push({
      logRef: `CLN-2026-${String(clnSeq++).padStart(4, '0')}`,
      productId: pick(productList).id,
      productionDate: date,
      rawUsedKg: toKgString(raw),
      cleanOutputKg: toKgString(clean),
      redGumKg: toKgString(by[0] ?? 0),
      dangerKg: toKgString(by[1] ?? 0),
      stoneGumKg: toKgString(by[2] ?? 0),
      tsakiKg: toKgString(by[3] ?? 0),
      dustKg: toKgString(by[4] ?? 0),
      grade3Kg: toKgString(by[5] ?? 0),
      powderKg: toKgString(by[6] ?? 0),
      grade2SpecialKg: toKgString(by[7] ?? 0),
      unseenLossKg: toKgString(unseen),
      status,
      recordedById: pick([ops, hod]).id,
      ...(status === 'APPROVED' ? { approvedById: pick([hod, director, cfo]).id, approvedAt: new Date(date.getTime() + 18 * 3600_000) } : {}),
    });
  }
  await db.dailyCleaningLog.createMany({ data: cleanRows });
  console.log(`  ✓ ${cleanRows.length} daily cleaning logs`);

  // ---------------------------------------------------------------------
  // 10. Transfers + powder milling
  // ---------------------------------------------------------------------
  const transferRows = [] as Array<{ transferRef: string; fromProductId: string; toProductId: string; qtyKg: string; transferDate: Date; reason: string; createdById: string }>;
  const powderRows = [] as Array<{ millingRef: string; fromProductId: string; toProductId: string; millingDate: Date; inputKg: string; outputKg: string; lossKg: string; notes: string; recordedById: string }>;
  let tSeq = 1, pSeq = 1;
  // GR-II is the only source for re-grading and powder milling. Budget 55% of
  // its approved clean output so the grade never goes physically negative.
  {
    const gr2Clean = await db.dailyCleaningLog.aggregate({
      where: { productId: products.gr2.id, status: 'APPROVED' },
      _sum: { cleanOutputKg: true },
    });
    let gr2Budget = Number(gr2Clean._sum.cleanOutputKg ?? 0) * 0.55;
    const dates: Date[] = [];
    for (let m = 6; m <= 12; m++) for (let i = 0; i < 4; i++) dates.push(D(2026, m, Math.min(26, 4 + i * 6)));
    for (const date of dates) {
      if (date > D(2026, 12, 13) || gr2Budget < 1500) continue;
      const trQty = Math.min(gr2Budget * 0.28, between(1200, 3600));
      if (trQty < 500) continue;
      gr2Budget -= trQty;
      transferRows.push({ transferRef: `TRF-2026-${String(tSeq++).padStart(4, '0')}`, fromProductId: products.gr2.id, toProductId: products.gr2s.id, qtyKg: toKgString(Math.round(trQty)), transferDate: date, reason: 'Re-grading GR-II to GR-II Special', createdById: hod.id });
      if (gr2Budget > 2500 && rnd() < 0.55) {
        const inp = Math.round(Math.min(gr2Budget * 0.4, between(1500, 2800)));
        if (inp >= 500) {
          const out = Math.round(inp * between(0.93, 0.97));
          gr2Budget -= inp;
          powderRows.push({ millingRef: `PWD-2026-${String(pSeq++).padStart(4, '0')}`, fromProductId: products.gr2.id, toProductId: products.pp.id, millingDate: date, inputKg: toKgString(inp), outputKg: toKgString(out), lossKg: toKgString(inp - out), notes: 'Clean gum milled to powder', recordedById: hod.id });
        }
      }
    }
  }
  await db.cleanProductTransfer.createMany({ data: transferRows });
  await db.powderMillingLog.createMany({ data: powderRows });
  console.log(`  ✓ ${transferRows.length} transfers, ${powderRows.length} powder milling logs`);

  // ---------------------------------------------------------------------
  // 11. Waste sales
  // ---------------------------------------------------------------------
  const wasteGrades = ['RED_GUM', 'DANGER', 'STONE_GUM', 'TSAKI', 'DUST', 'GRADE_3', 'POWDER', 'GRADE_2_SPECIAL'] as const;
  const wasteNrv: Record<string, number> = { RED_GUM: 1200, DANGER: 500, STONE_GUM: 800, TSAKI: 700, DUST: 200, GRADE_3: 300, POWDER: 600, GRADE_2_SPECIAL: 900 };
  const wasteRows = [] as Array<{ salesRef: string; saleDate: Date; productId: string; wasteGrade: typeof wasteGrades[number]; qtyKg: string; unitPriceNgn: string; totalAmountNgn: string; customerName: string; recordedById: string }>;
  let wSeq = 1;
  const generatedByGrade = await db.$queryRawUnsafe<Array<{ grade: string; kg: string }>>(
    `SELECT g.grade, SUM(g.kg)::text AS kg FROM daily_cleaning_logs l CROSS JOIN LATERAL (VALUES
      ('RED_GUM', l.red_gum_kg), ('DANGER', l.danger_kg), ('STONE_GUM', l.stone_gum_kg),
      ('TSAKI', l.tsaki_kg), ('DUST', l.dust_kg), ('GRADE_3', l.grade_3_kg),
      ('POWDER', l.powder_kg), ('GRADE_2_SPECIAL', l.grade_2_special_kg)
    ) AS g(grade, kg) WHERE l.status = 'APPROVED' GROUP BY g.grade`,
  );
  const wasteByProductGrade = await db.$queryRawUnsafe<Array<{ product_id: string; grade: string; kg: string }>>(
    `SELECT l.product_id, g.grade, SUM(g.kg)::text AS kg FROM daily_cleaning_logs l CROSS JOIN LATERAL (VALUES
      ('RED_GUM', l.red_gum_kg), ('DANGER', l.danger_kg), ('STONE_GUM', l.stone_gum_kg),
      ('TSAKI', l.tsaki_kg), ('DUST', l.dust_kg), ('GRADE_3', l.grade_3_kg),
      ('POWDER', l.powder_kg), ('GRADE_2_SPECIAL', l.grade_2_special_kg)
    ) AS g(grade, kg) WHERE l.status = 'APPROVED' AND g.kg > 0 GROUP BY l.product_id, g.grade`,
  );
  const remainingWaste = new Map<string, number>();
  for (const r of wasteByProductGrade) remainingWaste.set(`${r.product_id}::${r.grade}`, Number(r.kg) * 0.5);
  const wasteKeys = [...remainingWaste.keys()];
  for (let i = 0; i < 42; i++) {
    const date = new Date(Date.UTC(2026, 5, 1) + Math.floor(rnd() * 190) * 86400_000);
    if (date > D(2026, 12, 13)) continue;
    const key = pick(wasteKeys);
    const [pid, grade] = key.split('::') as [string, typeof wasteGrades[number]];
    const avail = remainingWaste.get(key) ?? 0;
    if (avail < 300) continue;
    const qtyKg = Math.round(Math.min(avail, between(250, 1800)));
    remainingWaste.set(key, avail - qtyKg);
    const price = (wasteNrv[grade] ?? 500) * between(0.85, 1.2);
    wasteRows.push({ salesRef: `WST-2026-${String(wSeq++).padStart(4, '0')}`, saleDate: date, productId: pid, wasteGrade: grade, qtyKg: toKgString(qtyKg), unitPriceNgn: toRateString(price), totalAmountNgn: toMoneyString(toDecimal(qtyKg).times(price)), customerName: pick(['Lagos Feed Mill', 'Kano Local Traders', 'Abuja Confectioners', 'Mallam Audu Trading']), recordedById: pick([ops, hod]).id });
  }
  await db.wasteSale.createMany({ data: wasteRows });
  console.log(`  ✓ ${wasteRows.length} waste sales`);

  // ---------------------------------------------------------------------
  // 12. Purchase orders (approved / completed / pending) + customer payments
  // ---------------------------------------------------------------------
  const poRows = [] as Array<{ poNumber: string; poDate: Date; customerId: string; productId: string; receivingBankId: string; qtyKg: string; bagsCount: number; bagSizeKg: string; unitPrice: string; currency: 'USD' | 'NGN'; freightAmount: string; totalAmount: string; incoterms: 'FOB' | 'CIF' | 'CFR' | 'EXW'; paymentStatus: 'UNPAID' | 'PARTIALLY_PAID' | 'PAID'; fulfillmentStatus: 'UNFULFILLED' | 'PARTIALLY_DISPATCHED' | 'FULFILLED'; status: 'PENDING' | 'APPROVED' | 'COMPLETED' | 'CANCELLED'; approvedById?: string; approvedAt?: Date; createdById: string; notes: string }>;
  let poSeq = 1;
  const poMeta: Array<{ seq: number; poDate: Date; customerId: string; productId: string; qtyKg: number; unitPrice: number; currency: 'USD' | 'NGN'; freight: number; incoterms: 'FOB' | 'CIF' | 'CFR' | 'EXW' }> = [];
  for (let m = 5; m <= 12; m++) {
    const n = m === 12 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const date = D(2026, m, Math.min(24, 4 + i * 9));
      if (date > D(2026, 12, 12)) continue;
      const prod = pick(productList);
      const usd = prod.grade === 'GR_I' ? between(4.05, 4.5) : prod.grade === 'GR_II' ? between(3.15, 3.55) : prod.grade === 'GR_II_SPECIAL' ? between(3.55, 3.95) : between(2.65, 2.95);
      const qty = Math.round(between(18000, 42000) / 1000) * 1000;
      const freight = Math.round(between(18000, 30000));
      const isPending = m === 12;
      const cur: 'USD' | 'NGN' = prod.grade === 'PP' && rnd() < 0.3 ? 'NGN' : 'USD';
      const x = poSeq++;
      poMeta.push({ seq: x, poDate: date, customerId: pick(customers).id, productId: prod.id, qtyKg: qty, unitPrice: cur === 'USD' ? usd : usd * 1400, currency: cur, freight: cur === 'USD' ? freight : freight * 1400, incoterms: pick(['FOB', 'CIF'] as const) });
      poRows.push({
        poNumber: `PO-2026-${String(x).padStart(4, '0')}`,
        poDate: date, customerId: pick(customers).id, productId: prod.id, receivingBankId: cur === 'USD' ? usdBank.id : ngnBank.id,
        qtyKg: toKgString(qty), bagsCount: Math.ceil(qty / 50), bagSizeKg: '50.000',
        unitPrice: toRateString(poMeta.at(-1)!.unitPrice), currency: cur, freightAmount: toMoneyString(poMeta.at(-1)!.freight),
        totalAmount: toMoneyString(toDecimal(toKgString(qty)).times(toRateString(poMeta.at(-1)!.unitPrice)).plus(toMoneyString(poMeta.at(-1)!.freight))),
        incoterms: poMeta.at(-1)!.incoterms,
        paymentStatus: 'UNPAID', fulfillmentStatus: 'UNFULFILLED',
        status: isPending ? 'PENDING' : 'APPROVED',
        ...(isPending ? {} : { approvedById: pick([director, cfo]).id, approvedAt: new Date(date.getTime() + 2 * 86400_000) }),
        createdById: cfo.id,
        notes: 'Export contract. Incoterm and freight confirmed.',
      });
    }
  }
  const createdPOs = await Promise.all(poRows.map((p) => db.purchaseOrder.create({ data: p })));
  // fix customer consistency for poMeta: simplest is to use the createdPO's actual customer
  const poBySeq = new Map(createdPOs.map((p, i) => [poMeta[i]!.seq, p]));

  // Customer payments: 60% paid, 25% partial, 15% unpaid
  const payRows = [] as Array<{ paymentRef: string; purchaseOrderId: string; bankAccountId: string; amount: string; currency: 'USD' | 'NGN'; fxRateAtReceipt: string; receiptDate: Date; bankReference: string; recordedById: string }>;
  let paySeq = 1;
  for (const po of createdPOs) {
    if (po.status === 'PENDING') continue;
    const r = rnd();
    if (r < 0.15) continue;
    const total = toDecimal(po.totalAmount.toString());
    const usd = po.currency === 'USD';
    const amount = r < 0.4 ? total : total.times(between(0.35, 0.7));
    const receiptDate = new Date(po.poDate.getTime() + (8 + Math.floor(rnd() * 25)) * 86400_000);
    if (receiptDate > D(2026, 12, 14)) continue;
    payRows.push({ paymentRef: `RCPT-2026-${String(paySeq++).padStart(4, '0')}`, purchaseOrderId: po.id, bankAccountId: usd ? usdBank.id : ngnBank.id, amount: toMoneyString(amount), currency: po.currency, fxRateAtReceipt: usd ? toRateString(between(1520, 1615)) : '1.0000', receiptDate, bankReference: `SWIFT-${Math.floor(between(1000, 9999))}`, recordedById: cfo.id });
    if (r >= 0.4 && rnd() < 0.6) {
      const amt2 = boundedSeedFollowup(total.toString(), toMoneyString(amount), total.times(between(0.2, 0.45)).toString());
      const rd2 = new Date(receiptDate.getTime() + 10 * 86400_000);
      if (amt2.gt(0) && rd2 <= D(2026, 12, 14)) payRows.push({ paymentRef: `RCPT-2026-${String(paySeq++).padStart(4, '0')}`, purchaseOrderId: po.id, bankAccountId: usd ? usdBank.id : ngnBank.id, amount: toMoneyString(amt2), currency: po.currency, fxRateAtReceipt: usd ? toRateString(between(1540, 1620)) : '1.0000', receiptDate: rd2, bankReference: `SWIFT-${Math.floor(between(1000, 9999))}`, recordedById: cfo.id });
    }
  }
  await db.customerPayment.createMany({ data: payRows });

  // Recompute PO paymentStatus (exactly what the action does)
  const paySum = await db.customerPayment.groupBy({ by: ['purchaseOrderId'], _sum: { amount: true } });
  for (const s of paySum) {
    const po = createdPOs.find((p) => p.id === s.purchaseOrderId);
    if (!po) continue;
    const paid = s._sum.amount ? toDecimal(s._sum.amount.toString()) : toDecimal(0);
    const total = toDecimal(po.totalAmount.toString());
    const status = paid.gte(total) ? 'PAID' : paid.gt(0) ? 'PARTIALLY_PAID' : 'UNPAID';
    await db.purchaseOrder.update({ where: { id: po.id }, data: { paymentStatus: status } });
  }
  console.log(`  ✓ ${createdPOs.length} purchase orders, ${payRows.length} customer payments`);

  // ---------------------------------------------------------------------
  // 13. Dispatches + export ledger + documents
  // ---------------------------------------------------------------------
  const dispatchRows = [] as Array<{ trackingRef: string; productId: string; customerId: string; purchaseOrderId: string; containerNo?: string; batchNo: string; waybillNo: string; bagsCount: number; qtyKg: string; truckNo: string; agentName: string; agentPhone: string; driverName: string; driverPhone: string; escortName: string; escortPhone: string; dispatchDate: Date; expectedArrivalDate: Date; status: 'IN_TRANSIT' | 'OFFLOADED' | 'DELIVERED'; createdById: string }>;
  let dSeq = 1;
  const approvedPOs = createdPOs.filter((p) => p.status === 'APPROVED');
  // Running clean stock per product so seeded dispatches never exceed what the
  // factory actually produced (a physical deficit would be a real exception).
  const cleanOnHand = new Map<string, number>();
  {
    // Available clean stock = cleaning output + transfers in − transfers out
    // − powder milling input. Dispatches are then capped to 55% of that, so
    // no grade can ever be dispatched beyond what physically exists.
    const r = await db.$queryRawUnsafe<Array<{ product_id: string; kg: string }>>(
      `SELECT product_id, SUM(q)::text AS kg FROM (
         SELECT product_id, clean_output_kg AS q FROM daily_cleaning_logs WHERE status = 'APPROVED'
         UNION ALL SELECT to_product_id, qty_kg FROM clean_product_transfers
         UNION ALL SELECT from_product_id, -qty_kg FROM clean_product_transfers
         UNION ALL SELECT to_product_id, output_kg FROM powder_milling_logs
         UNION ALL SELECT from_product_id, -input_kg FROM powder_milling_logs
       ) mv GROUP BY product_id`,
    );
    for (const x of r) cleanOnHand.set(x.product_id, Number(x.kg));
  }
  for (const po of approvedPOs.slice(0, 12)) {
    if (po.currency !== 'USD') continue;
    const numCont = rnd() < 0.25 ? 2 : 1;
    const totalKg = toDecimal(po.qtyKg.toString());
    const perKg = totalKg.div(numCont);
    const dDate = new Date(po.poDate.getTime() + (10 + Math.floor(rnd() * 20)) * 86400_000);
    if (dDate > D(2026, 12, 12)) continue;
    const stale = dDate < D(2026, 10, 15);
    for (let c = 0; c < numCont; c++) {
      const container = `MSCU${Math.floor(between(1000000, 9999999))}`;
      const avail = cleanOnHand.get(po.productId) ?? 0;
      const wanted = perKg.toNumber();
      const capped = Math.min(wanted, avail * 0.6);
      if (capped < 2000) break; // not enough clean stock for this grade
      const qtyKg = toDecimal(Math.round(capped));
      cleanOnHand.set(po.productId, avail - qtyKg.toNumber());
      const bags = Math.round(qtyKg.toNumber() / 50);
      dispatchRows.push({
        trackingRef: `DSP-2026-${String(dSeq++).padStart(4, '0')}`, productId: po.productId, customerId: po.customerId, purchaseOrderId: po.id, containerNo: container,
        batchNo: `B-${String(po.poNumber).slice(-4)}-${c + 1}`, waybillNo: `WB-${Math.floor(between(100000, 999999))}`,
        bagsCount: bags, qtyKg: toKgString(qtyKg), truckNo: pick(['KMC-452-XA', 'KJA-881-ZB', 'LSD-330-AA', 'TRK-772-KN']),
        agentName: pick(['Musa Clearing Ltd', 'Lagos Port Agents', 'Northgate Logistics']), agentPhone: '+234-805-200-0001',
        driverName: pick(['Sani Driver', 'Emeka Driver', 'Aliyu Driver']), driverPhone: '+234-806-300-0001',
        escortName: pick(['Sgt. Bello', 'Insp. Okafor', 'Cpl. Yakubu']), escortPhone: '+234-807-400-0001',
        dispatchDate: dDate, expectedArrivalDate: new Date(dDate.getTime() + 4 * 86400_000),
        status: stale ? 'DELIVERED' : c === 0 && rnd() < 0.5 ? 'IN_TRANSIT' : 'DELIVERED',
        createdById: ops.id,
      });
    }
  }
  const dispatches = await Promise.all(dispatchRows.map((d) => db.dispatch.create({ data: d })));

  const exportRows = [] as Array<{ containerNo: string; dispatchId: string; purchaseOrderId: string; productId: string; customerId: string; sealNo: string; vesselName: string; billOfLadingNo: string; portOfLoading: string; portOfDischarge: string; qtyKg: string; usdValue: string; fxRate: string; ngnValue: string; shipmentDate: Date; status: 'OPEN' | 'SHIPPED' | 'CLOSED'; createdById: string }>;
  let eSeq = 1;
  for (const d of dispatches) {
    if (d.status !== 'DELIVERED') continue;
    const po = createdPOs.find((p) => p.id === d.purchaseOrderId);
    if (!po) continue;
    const fxAt = between(1520, 1615);
    // NGN must be derived from the BOOKED (kobo-rounded) USD value, otherwise
    // the CHECK identity ngn = round(usd * fx, 2) fails by a fraction of a kobo.
    const usdValue = toMoneyString(toDecimal(d.qtyKg.toString()).times(toDecimal(po.unitPrice.toString())));
    // Use the 4dp-rounded rate that is actually persisted, so the CHECK
    // identity holds exactly against the stored values.
    const fxAtR = toRateString(fxAt);
    const ngnValue = toMoneyString(toDecimal(usdValue).times(fxAtR));
    exportRows.push({
      containerNo: d.containerNo ?? `MSCU${Math.floor(between(1000000, 9999999))}-${eSeq}`, dispatchId: d.id, purchaseOrderId: po.id, productId: d.productId, customerId: d.customerId,
      sealNo: `SEAL-${Math.floor(between(1000, 9999))}`, vesselName: pick(['MSC HEIDI', 'CMA CGM TAGE', 'MAERSK KANO', 'ONE TRIBUTE']),
      billOfLadingNo: `BL-${Math.floor(between(100000, 999999))}`, portOfLoading: 'Lagos, Nigeria', portOfDischarge: pick(['Marseille, France', 'Hamburg, Germany', 'Jebel Ali, UAE']),
      qtyKg: d.qtyKg.toString(), usdValue, fxRate: fxAtR, ngnValue,
      shipmentDate: new Date(d.dispatchDate.getTime() + 3 * 86400_000), status: 'SHIPPED', createdById: cfo.id,
    });
    eSeq++;
  }
  const exportEntries = await Promise.all(exportRows.map((e) => db.exportLedger.create({ data: e })));
  await db.exportDocument.createMany({
    data: exportEntries.slice(0, 8).flatMap((e) => [
      { exportLedgerId: e.id, documentType: 'BILL_OF_LADING' as const, documentNo: e.billOfLadingNo ?? undefined, fileUrl: `/vault/${e.containerNo}-bl.pdf`, fileSizeBytes: 240_000, uploadedById: cfo.id },
      { exportLedgerId: e.id, documentType: 'FORM_NXP' as const, documentNo: `NXP-${Math.floor(between(10000, 99999))}`, fileUrl: `/vault/${e.containerNo}-nxp.pdf`, fileSizeBytes: 180_000, uploadedById: cfo.id },
      { exportLedgerId: e.id, documentType: 'PHYTOSANITARY' as const, documentNo: `PHY-${Math.floor(between(10000, 99999))}`, fileUrl: `/vault/${e.containerNo}-phyto.pdf`, fileSizeBytes: 150_000, uploadedById: cfo.id },
    ]),
  });
  console.log(`  ✓ ${dispatches.length} dispatches, ${exportEntries.length} export ledger entries + docs`);

  // Update PO fulfilment status
  for (const po of createdPOs) {
    const ds = dispatches.filter((d) => d.purchaseOrderId === po.id && d.status !== 'CANCELLED');
    if (ds.length === 0) continue;
    const sum = ds.reduce((acc, d) => acc.plus(toDecimal(d.qtyKg.toString())), toDecimal(0));
    const total = toDecimal(po.qtyKg.toString());
    const f = sum.gte(total) ? 'FULFILLED' : sum.gt(0) ? 'PARTIALLY_DISPATCHED' : 'UNFULFILLED';
    await db.purchaseOrder.update({ where: { id: po.id }, data: { fulfillmentStatus: f, ...(f === 'FULFILLED' ? { status: 'COMPLETED' } : {}) } });
  }

  // ---------------------------------------------------------------------
  // 14. Stock counts + reconciliations
  // ---------------------------------------------------------------------
  const scRows = [] as Array<{ countRef: string; productId: string; stage: 'RAW' | 'CLEAN' | 'WASTE'; countDate: Date; warehouseSection: 'KANO_MAIN' | 'KANO_MILLING' | 'LAGOS_PORT'; counterName: string; fiscalYear: number; systemQtyKg: string; countedQtyKg: string; varianceKg: string; status: 'SUBMITTED' | 'VERIFIED' | 'APPROVED' | 'DRAFT'; countedById: string; verifiedById?: string; verifiedAt?: Date; approvedById?: string; approvedAt?: Date }>;
  const stages: Array<'RAW' | 'CLEAN' | 'WASTE'> = ['RAW', 'CLEAN', 'WASTE'];
  let scSeq = 1;
  for (const stage of stages) {
    for (const prod of productList) {
      const date = D(2026, 12, 5);
      const sys = stage === 'RAW' ? between(25000, 80000) : stage === 'CLEAN' ? between(12000, 46000) : between(4000, 14000);
      // Round to 3dp FIRST, then derive variance from the rounded values so
      // the CHECK identity (variance = counted - system) holds exactly.
      const sysKg = toKgString(sys);
      const countedKg = toKgString(sys * between(0.94, 1.01));
      const varianceKg = toKgString(toDecimal(countedKg).minus(toDecimal(sysKg)));
      const status: 'SUBMITTED' | 'VERIFIED' | 'APPROVED' = stage === 'RAW' ? 'APPROVED' : stage === 'CLEAN' ? 'VERIFIED' : 'SUBMITTED';
      scRows.push({ countRef: `SC-2026-${String(scSeq++).padStart(4, '0')}`, productId: prod.id, stage, countDate: date, warehouseSection: stage === 'CLEAN' ? 'KANO_MILLING' : 'KANO_MAIN', counterName: pick(['Mallam Yusuf', 'Chinedu O.', 'Fatima A.']), fiscalYear: 2026, systemQtyKg: sysKg, countedQtyKg: countedKg, varianceKg, status, countedById: ops.id, ...(status !== 'SUBMITTED' ? { verifiedById: hod.id, verifiedAt: D(2026, 12, 6) } : {}), ...(status === 'APPROVED' ? { approvedById: cfo.id, approvedAt: D(2026, 12, 7) } : {}) });
    }
  }
  const counts = await Promise.all(scRows.map((c) => db.stockCount.create({ data: c })));
  const reconRows: Array<{ reconciliationRef: string; stockCountId: string; productId: string; stage: 'RAW' | 'CLEAN' | 'WASTE'; adjustmentQtyKg: string; adjustmentValueNgn: string; reason: string; status: 'POSTED' | 'PENDING'; createdById: string; approvedById?: string; approvedAt?: Date; postedAt?: Date }> = counts.filter((c) => c.status === 'APPROVED' && toDecimal(c.varianceKg.toString()).abs().gt(1)).map((c, i) => ({
    reconciliationRef: `REC-2026-${String(i + 1).padStart(4, '0')}`,
    stockCountId: c.id, productId: c.productId, stage: c.stage,
    adjustmentQtyKg: toKgString(c.varianceKg),
    adjustmentValueNgn: toMoneyString(toDecimal(c.varianceKg).abs().times(9500)),
    reason: c.stage === 'RAW' ? 'Moisture loss / weighbridge variance' : 'Physical count variance — factory floor',
    status: 'POSTED' as const, createdById: cfo.id, approvedById: cfo.id, approvedAt: D(2026, 12, 8), postedAt: D(2026, 12, 8),
  }));
  // Two pending reconciliations
  const pendingCounts = counts.filter((c) => c.status === 'VERIFIED' && !reconRows.some((r) => r.stockCountId === c.id)).slice(0, 2);
  for (const [i, c] of pendingCounts.entries()) {
    reconRows.push({
      reconciliationRef: `REC-2026-P${String(i + 1).padStart(3, '0')}`, stockCountId: c.id, productId: c.productId, stage: c.stage,
      adjustmentQtyKg: toKgString(c.varianceKg), adjustmentValueNgn: toMoneyString(toDecimal(c.varianceKg).abs().times(12000)),
      reason: 'Awaiting CFO sign-off — physical count variance', status: 'PENDING' as const, createdById: hod.id,
    });
  }
  await db.stockReconciliation.createMany({ data: reconRows });
  console.log(`  ✓ ${counts.length} stock counts, ${reconRows.length} reconciliations`);

  // ---------------------------------------------------------------------
  // 15. Imprest accounts + transactions
  // ---------------------------------------------------------------------
  const imprestAccounts = await Promise.all([
    db.imprestAccount.create({ data: { accountCode: 'IMP-KANO-01', custodianName: 'Malam Adamu (Factory Cashier)', location: 'Kano Factory', floatCeilingNgn: '5000000.00', custodianId: ops.id } }),
    db.imprestAccount.create({ data: { accountCode: 'IMP-LAGOS-01', custodianName: 'Tunde Balogun (Port Cashier)', location: 'Lagos Port', floatCeilingNgn: '4000000.00' } }),
  ]);
  const impRows = [] as Array<{ transactionRef: string; entryType: 'FUNDING' | 'WASTE_SALE_REPAYMENT' | 'REPAYMENT_TO_OFFICE' | 'ADJUSTMENT'; amountNgn: string; transactionDate: Date; bankAccountId?: string; imprestAccountId: string; description: string; recordedById: string }>;
  let impSeq = 1;
  for (let i = 0; i < 16; i++) {
    const date = new Date(Date.UTC(2026, 9, 1) + i * 4 * 86400_000);
    if (date > D(2026, 12, 13)) break;
    impRows.push({ transactionRef: `IMPR-2026-${String(impSeq++).padStart(4, '0')}`, entryType: i % 3 === 0 ? 'FUNDING' : 'WASTE_SALE_REPAYMENT', amountNgn: toMoneyString(i % 3 === 0 ? between(1_200_000, 2_500_000) : between(80_000, 350_000)), transactionDate: date, bankAccountId: ngnBank.id, imprestAccountId: imprestAccounts[i % 2]!.id, description: i % 3 === 0 ? 'Bank withdrawal to petty cash' : 'Waste sale cash repayment', recordedById: ops.id });
  }
  await db.imprestTransaction.createMany({ data: impRows });
  console.log(`  ✓ ${imprestAccounts.length} imprest accounts, ${impRows.length} transactions`);

  // ---------------------------------------------------------------------
  // 16. Expenses — DIRECT_FACTORY (daily push), EXPORT_LOGISTICS, ADMIN, DIRECTOR_DRAW
  // ---------------------------------------------------------------------
  const expRows = [] as Array<{ expenseRef: string; categoryId: string; costBucket: import('../src/generated/prisma/enums').CostBucket; description: string; amountNgn: string; expenseDate: Date; vendorName?: string; truckNo?: string; bankAccountId?: string; status: 'APPROVED' | 'PENDING' | 'PAID'; expenseById: string; approvedById?: string; approvedAt?: Date }>;
  let expSeq = 1;
  const addExp = (catName: string, amount: number, date: Date, status: 'APPROVED' | 'PENDING' | 'PAID', extra: { vendorName?: string; truckNo?: string } = {}) => {
    const cat = catByName(catName);
    expRows.push({ expenseRef: `EXP-2026-${String(expSeq++).padStart(4, '0')}`, categoryId: cat.id, costBucket: cat.costBucket, description: `${catName} — ${date.toISOString().slice(0, 10)}`, amountNgn: toMoneyString(amount), expenseDate: date, ...extra, bankAccountId: pick([ngnBank, opsBank]).id, status, expenseById: pick([hod, ops, cfo]).id, ...(status !== 'PENDING' ? { approvedById: pick([cfo, director]).id, approvedAt: new Date(date.getTime() + 86400_000) } : {}) });
  };
  // Daily factory sheet for last 30 days
  for (let day = 0; day < 32; day++) {
    const date = new Date(Date.UTC(2026, 11, 13) - day * 86400_000);
    if (date > D(2026, 12, 13) || date < D(2026, 11, 12)) continue;
    addExp('Cleaning Labour', Math.round(between(140_000, 260_000)), date, 'APPROVED');
    addExp('Grading Labour', Math.round(between(80_000, 160_000)), date, 'APPROVED');
    addExp('Supervisors', Math.round(between(45_000, 75_000)), date, 'APPROVED');
    addExp('Inspectors', Math.round(between(25_000, 50_000)), date, 'APPROVED');
    addExp('Scaling & Weighing', Math.round(between(12_000, 30_000)), date, 'APPROVED');
    addExp('Factory Diesel', Math.round(between(95_000, 190_000)), date, 'APPROVED');
    addExp('Factory Water', Math.round(between(15_000, 35_000)), date, 'APPROVED');
    addExp('Staff Transport (Factory)', Math.round(between(30_000, 65_000)), date, 'APPROVED');
    addExp('POS / Bank Charges (Factory)', Math.round(between(5_000, 18_000)), date, 'APPROVED');
  }
  // Monthly export logistics + admin + draws
  for (let m = 6; m <= 12; m++) {
    const date = D(2026, m, 20);
    if (date > D(2026, 12, 13)) continue;
    addExp('Inland Freight (Kano–Lagos)', Math.round(between(1_800_000, 3_400_000)), date, 'PAID', { vendorName: 'Dangote Transport', truckNo: pick(['KMC-452-XA', 'KJA-881-ZB']) });
    addExp('Escort Fees', Math.round(between(250_000, 420_000)), date, 'PAID', { vendorName: 'Nigeria Police Escort' });
    addExp('Terminal Handling (THC)', Math.round(between(700_000, 1_300_000)), date, 'PAID', { vendorName: 'APM Terminals' });
    addExp('Port & Customs Charges', Math.round(between(1_100_000, 1_900_000)), date, 'PAID', { vendorName: 'NCS / Customs' });
    addExp('Office Expenses', Math.round(between(220_000, 480_000)), date, 'APPROVED');
    addExp('Data Subscriptions', Math.round(between(60_000, 110_000)), date, 'APPROVED');
    addExp('Staff Welfare', Math.round(between(180_000, 380_000)), date, 'APPROVED');
    addExp('Admin Salaries', Math.round(between(1_600_000, 2_200_000)), date, 'PAID');
    addExp('Tax & Levies', Math.round(between(450_000, 950_000)), date, 'PAID');
    addExp('Director Draw', Math.round(between(1_500_000, 3_000_000)), date, 'PAID');
  }
  // Pending approvals
  addExp('Inland Freight (Kano–Lagos)', 2_650_000, D(2026, 12, 12), 'PENDING', { vendorName: 'Northgate Logistics', truckNo: 'LSD-330-AA' });
  addExp('Factory Repairs', 1_450_000, D(2026, 12, 13), 'PENDING', { vendorName: 'Kano Mill Spares' });
  addExp('Director Draw', 2_500_000, D(2026, 12, 13), 'PENDING');
  await db.expense.createMany({ data: expRows });
  console.log(`  ✓ ${expRows.length} expenses`);

  // ---------------------------------------------------------------------
  // 17. Corporate payables + settlements
  // ---------------------------------------------------------------------
  const payables = await Promise.all([
    db.corporatePayable.create({ data: { payableRef: 'PAY-2026-0001', creditorName: 'Alhaji Tanko Investment Trust', description: 'Sukuk facility — equipment financing', principalNgn: '60000000.00', markupNgn: '7200000.00', dueDate: D(2027, 3, 31), status: 'PARTIALLY_SETTLED', createdById: director.id, approvedById: director.id, approvedAt: D(2026, 7, 1) } }),
    db.corporatePayable.create({ data: { payableRef: 'PAY-2026-0002', creditorName: 'Mrs. Amina Yusuf', description: 'Working capital placement', principalNgn: '25000000.00', markupNgn: '3000000.00', dueDate: D(2026, 11, 30), status: 'OUTSTANDING', createdById: cfo.id, approvedById: director.id, approvedAt: D(2026, 8, 15) } }),
    db.corporatePayable.create({ data: { payableRef: 'PAY-2026-0003', creditorName: 'Northern Farmers Coop Fund', description: 'Seasonal stock financing', principalNgn: '18000000.00', markupNgn: '1800000.00', dueDate: D(2026, 9, 30), status: 'SETTLED', settledAt: D(2026, 9, 25), createdById: cfo.id, approvedById: director.id, approvedAt: D(2026, 5, 20) } }),
    db.corporatePayable.create({ data: { payableRef: 'PAY-2026-0004', creditorName: 'Gum Export Fund Ltd', description: 'Bridge facility for container deposits', principalNgn: '32000000.00', markupNgn: '3840000.00', dueDate: D(2027, 6, 30), status: 'PARTIALLY_SETTLED', createdById: director.id, approvedById: director.id, approvedAt: D(2026, 10, 1) } }),
  ]);
  await db.payableSettlement.createMany({
    data: [
      { settlementRef: 'SET-2026-0001', corporatePayableId: payables[0]!.id, bankAccountId: ngnBank.id, amountNgn: '18000000.00', settlementDate: D(2026, 10, 15), notes: 'Q3 installment', recordedById: cfo.id },
      { settlementRef: 'SET-2026-0002', corporatePayableId: payables[0]!.id, bankAccountId: ngnBank.id, amountNgn: '12000000.00', settlementDate: D(2026, 11, 20), notes: 'Q4 installment', recordedById: cfo.id },
      { settlementRef: 'SET-2026-0003', corporatePayableId: payables[2]!.id, bankAccountId: ngnBank.id, amountNgn: '19800000.00', settlementDate: D(2026, 9, 25), notes: 'Full settlement incl. markup', recordedById: cfo.id },
      { settlementRef: 'SET-2026-0004', corporatePayableId: payables[3]!.id, bankAccountId: ngnBank.id, amountNgn: '10000000.00', settlementDate: D(2026, 11, 10), notes: 'First tranche', recordedById: cfo.id },
    ],
  });
  console.log(`  ✓ ${payables.length} corporate payables, 4 settlements`);

  // ---------------------------------------------------------------------
  // 18. Fixed assets, investments
  // ---------------------------------------------------------------------
  await db.fixedAsset.createMany({
    data: [
      { assetCode: 'FA-001', assetName: 'Factory Building — Kano Industrial Estate', category: 'Buildings', purchaseDate: D(2021, 6, 15), acquisitionCostNgn: '260000000.00', accumulatedDepreciationNgn: '42000000.00', impairmentNgn: '0.00', netBookValueNgn: '218000000.00', usefulLifeMonths: 600, status: 'ACTIVE', registeredById: director.id },
      { assetCode: 'FA-002', assetName: 'Kano Farm Land (Industrial Plot)', category: 'Land', purchaseDate: D(2020, 3, 1), acquisitionCostNgn: '85000000.00', accumulatedDepreciationNgn: '0.00', impairmentNgn: '0.00', netBookValueNgn: '85000000.00', usefulLifeMonths: null, status: 'ACTIVE', registeredById: director.id },
      { assetCode: 'FA-003', assetName: 'Abuja Farm Land', category: 'Land', purchaseDate: D(2022, 1, 20), acquisitionCostNgn: '52000000.00', accumulatedDepreciationNgn: '0.00', impairmentNgn: '0.00', netBookValueNgn: '52000000.00', usefulLifeMonths: null, status: 'ACTIVE', registeredById: director.id },
      { assetCode: 'FA-004', assetName: 'Solar Installation (120 kWp)', category: 'Plant & Equipment', purchaseDate: D(2023, 5, 10), acquisitionCostNgn: '48000000.00', accumulatedDepreciationNgn: '12000000.00', impairmentNgn: '0.00', netBookValueNgn: '36000000.00', usefulLifeMonths: 240, status: 'ACTIVE', registeredById: cfo.id },
      { assetCode: 'FA-005', assetName: 'Gum Cleaning Line — Machinery & Fittings', category: 'Plant & Equipment', purchaseDate: D(2022, 9, 1), acquisitionCostNgn: '72000000.00', accumulatedDepreciationNgn: '24000000.00', impairmentNgn: '0.00', netBookValueNgn: '48000000.00', usefulLifeMonths: 180, status: 'ACTIVE', registeredById: cfo.id },
      { assetCode: 'FA-006', assetName: 'Weighbridge & Laboratory Equipment', category: 'Plant & Equipment', purchaseDate: D(2024, 2, 12), acquisitionCostNgn: '21000000.00', accumulatedDepreciationNgn: '4200000.00', impairmentNgn: '0.00', netBookValueNgn: '16800000.00', usefulLifeMonths: 120, status: 'ACTIVE', registeredById: ops.id },
    ],
  });
  await db.investment.createMany({
    data: [
      { assetName: 'Dangote Cement Plc', assetType: 'SHARES', currency: 'NGN', quantity: '15000.0000', purchaseDate: D(2025, 6, 1), purchaseUnitPrice: '320.0000', purchaseCost: '4800000.00', currentUnitPrice: '385.0000', currentValue: '5775000.00', status: 'ACTIVE', managedById: director.id },
      { assetName: 'Zenith Bank Plc', assetType: 'SHARES', currency: 'NGN', quantity: '20000.0000', purchaseDate: D(2025, 8, 15), purchaseUnitPrice: '28.5000', purchaseCost: '570000.00', currentUnitPrice: '34.2000', currentValue: '684000.00', status: 'ACTIVE', managedById: director.id },
      { assetName: 'FGN Savings Bond — Sukuk', assetType: 'BONDS', currency: 'NGN', purchaseDate: D(2026, 2, 1), purchaseCost: '25000000.00', currentValue: '26400000.00', description: '10-year FGN Sukuk, 15.5% coupon', status: 'ACTIVE', managedById: cfo.id },
      { assetName: 'Warehouse Unit — Sharada Industrial', assetType: 'REAL_ESTATE', currency: 'NGN', purchaseDate: D(2023, 9, 1), purchaseCost: '58000000.00', currentValue: '72000000.00', description: 'Rental yield asset', status: 'ACTIVE', managedById: director.id },
      { assetName: 'USD Money Market Fund', assetType: 'OTHER', currency: 'USD', purchaseDate: D(2026, 1, 15), purchaseCost: '25000.00', currentValue: '26750.00', description: 'Domiciliary money market', status: 'ACTIVE', managedById: cfo.id },
    ],
  });
  console.log('  ✓ 6 fixed assets, 5 investments');

  // ---------------------------------------------------------------------
  // 19. Bank instructions (mix of statuses)
  // ---------------------------------------------------------------------
  await db.bankInstruction.createMany({
    data: [
      { instructionRef: 'INST-2026-0001', sourceBankId: ngnBank.id, instructionType: 'SUPPLIER_PAYMENT', beneficiaryName: 'Kano Gum Collectors Cooperative', beneficiaryAccount: '2233445566', beneficiaryBank: 'Zenith Bank Plc', amount: '4200000.00', currency: 'NGN', purpose: 'Payment for stock delivery STK-2026-0042', status: 'COMPLETED', createdById: cfo.id, approvedById: director.id, processedAt: D(2026, 12, 4) },
      { instructionRef: 'INST-2026-0002', sourceBankId: usdBank.id, instructionType: 'FX_PURCHASE', beneficiaryName: 'Pluck Agro Allied Limited', beneficiaryAccount: '1234567890', beneficiaryBank: 'Zenith Bank Plc', amount: '45000.00', currency: 'USD', fxRate: '1612.5000', purpose: 'FX conversion mandate — USD to NGN operational account', status: 'PENDING', createdById: cfo.id },
      { instructionRef: 'INST-2026-0003', sourceBankId: ngnBank.id, instructionType: 'PAYABLE_SETTLEMENT', beneficiaryName: 'Alhaji Tanko Investment Trust', beneficiaryAccount: '6677889900', beneficiaryBank: 'GTBank Plc', amount: '10000000.00', currency: 'NGN', purpose: 'Sukuk facility installment — PAY-2026-0004', status: 'APPROVED', createdById: cfo.id, approvedById: director.id },
      { instructionRef: 'INST-2026-0004', sourceBankId: ngnBank.id, instructionType: 'CASH_WITHDRAWAL', beneficiaryName: 'Malam Adamu (Factory Cashier)', beneficiaryAccount: 'N/A', beneficiaryBank: 'Zenith Bank Plc — Kano Branch', amount: '1500000.00', currency: 'NGN', purpose: 'Petty cash bearer withdrawal authorization', status: 'SENT', createdById: ops.id, approvedById: director.id, processedAt: D(2026, 12, 11) },
      { instructionRef: 'INST-2026-0005', sourceBankId: usdBank.id, instructionType: 'INTERNAL_TRANSFER', beneficiaryName: 'Pluck Agro Allied Limited — Ops', beneficiaryAccount: '0987654321', beneficiaryBank: 'Access Bank Plc', amount: '18000.00', currency: 'USD', fxRate: '1605.0000', purpose: 'Internal USD account transfer', status: 'PENDING', createdById: cfo.id },
    ],
  });

  // ---------------------------------------------------------------------
  // 20. Approval tickets
  // ---------------------------------------------------------------------
  await db.approvalTicket.createMany({
    data: [
      { ticketRef: 'TKT-2026-0001', ticketType: 'ADVANCE_REQUEST', title: 'Cash advance — Bauchi buying trip', description: 'Requesting NGN 3.5m advance for Bauchi field buyers. Bank details attached.', amountNgn: '3500000.00', requestedById: hod.id, status: 'PENDING' },
      { ticketRef: 'TKT-2026-0002', ticketType: 'PAYMENT_REQUEST', title: 'Supplier payment — Dawanau Market Agents', description: 'Payment for approved stock STK-2026-0055.', amountNgn: '5850000.00', requestedById: cfo.id, decidedById: director.id, status: 'APPROVED', decisionNote: 'Approved subject to delivery confirmation.', decidedAt: D(2026, 12, 9) },
      { ticketRef: 'TKT-2026-0003', ticketType: 'EXPENSE_REQUEST', title: 'Factory repairs — mill grinder', description: 'Emergency mill grinder repair from Kano Mill Spares.', amountNgn: '1450000.00', requestedById: hod.id, status: 'PENDING' },
      { ticketRef: 'TKT-2026-0004', ticketType: 'BANK_INSTRUCTION', title: 'FX sale redemption mandate', description: 'USD 45,000 conversion to NGN operational account.', amountUsd: '45000.00', requestedById: cfo.id, decidedById: director.id, status: 'APPROVED', decidedAt: D(2026, 12, 12) },
    ],
  });
  console.log('  ✓ 5 bank instructions, 4 approval tickets');

  // ---------------------------------------------------------------------
  // 21. Audit log sample
  // ---------------------------------------------------------------------
  await db.auditLog.createMany({
    data: [
      { actorId: director.id, actorRole: 'DIRECTOR', entityType: 'PURCHASE_ORDER', entityId: createdPOs[0]!.id, action: 'APPROVE', beforeJson: { status: 'PENDING' }, afterJson: { status: 'APPROVED' } },
      { actorId: cfo.id, actorRole: 'CFO', entityType: 'CUSTOMER_PAYMENT', entityId: 'RCPT-2026-0001', action: 'CREATE', afterJson: { amount: '60000.00' } },
      { actorId: hod.id, actorRole: 'HOD', entityType: 'DAILY_CLEANING_LOG', entityId: 'CLN-2026-0001', action: 'APPROVE', beforeJson: { status: 'SUBMITTED' }, afterJson: { status: 'APPROVED' } },
    ],
  });

  console.log('✅ Seed complete.');
}

main()
  .catch((err) => {
    console.error('❌ Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
