/**
 * ETL — the seven domains the first pass never reached.
 *
 * The 2026-12 migration covered procurement, expenses and cleaning logs, but
 * stopped short of fixed assets, petty cash, investments, corporate payables,
 * payable settlements, waste sales and dispatches. All seven source tables are
 * present in `legacy_mysql_archive` (a verbatim copy of the legacy MySQL dump),
 * so nothing here is invented: every field is either read from a source column,
 * resolved against an existing ERP record, or explicitly marked as unrecorded.
 *
 * What this script also does is split `payment_records`, which the legacy
 * system used for TWO different things in one table:
 *
 *   payable_id = 'Inv-…' / 'INV-…'  -> a repayment of a corporate payable
 *                                      -> public.payable_settlements
 *   payable_id = '7558', '7713/000' -> a customer receipt against a PO
 *                                      -> public.customer_payments
 *
 * Everything that cannot be resolved to a parent record is REPORTED, never
 * guessed. Run with `--dry-run` to see the plan without writing.
 *
 * Usage:
 *   npx tsx scripts/etl-empty-tables.ts --dry-run
 *   npx tsx scripts/etl-empty-tables.ts
 */
import 'dotenv/config';

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

import {
  buildPayableRefMap,
  buildPoMatcher,
  classifyPaymentRecord,
  cleanText,
  cleanTextOrEmpty,
} from './etl-legacy';

const DRY_RUN = process.argv.includes('--dry-run');

const connectionString = process.env.PLUCK_DIRECT_DATABASE_URL || process.env.DIRECT_DATABASE_URL || process.env.DATABASE_URL;
if (!connectionString) throw new Error('No database URL configured (PLUCK_DIRECT_DATABASE_URL / DIRECT_DATABASE_URL).');
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

const ARCHIVE = 'legacy_mysql_archive';

type Row = Record<string, string | null>;

async function fetchArchive(table: string, orderBy = 'id'): Promise<Row[]> {
  return db.$queryRawUnsafe<Row[]>(`SELECT * FROM ${ARCHIVE}.${table} ORDER BY ${orderBy}::text::numeric`);
}

/** Legacy rows record no author; every imported record is attributed to this user. */
let systemUser = '';

const tally = new Map<string, number>();
function bump(key: string, n = 1): void {
  tally.set(key, (tally.get(key) ?? 0) + n);
}

const rejects: Array<{ domain: string; ref: string; reason: string }> = [];
function reject(domain: string, ref: string, reason: string): void {
  rejects.push({ domain, ref, reason });
  bump(`${domain}: rejected`);
}

const warnings: string[] = [];
function warn(msg: string): void {
  warnings.push(msg);
}

/** Legacy date cells arrive as text; `0000-00-00` and blanks are not dates. */
function parseDate(raw: string | null | undefined): Date | null {
  const s = cleanTextOrEmpty(raw);
  if (!s || /^0{4}-0{2}-0{2}/.test(s)) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) return new Date(`${iso[1]!}-${iso[2]!}-${iso[3]!}T00:00:00Z`);
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (dmy) return new Date(`${dmy[3]!}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}T00:00:00Z`);
  return null;
}

function num(raw: string | null | undefined): number {
  const s = cleanTextOrEmpty(raw).replace(/[,\s₦$]/g, '');
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

/** Legacy placeholder text (`NILL`, `nip`, `nil`, `-`) means "not recorded". */
function isPlaceholder(raw: string | null | undefined): boolean {
  const s = cleanTextOrEmpty(raw).toLowerCase();
  return s === '' || s === 'nill' || s === 'nil' || s === 'nip' || s === 'niil' || s === '-' || s === 'n/a' || s === 'na';
}

async function main(): Promise<void> {
  console.log(DRY_RUN ? '=== DRY RUN — nothing will be written ===' : '=== APPLYING ===');

  const firstUser = await db.user.findFirst({ orderBy: { createdAt: 'asc' }, select: { id: true, fullName: true } });
  if (!firstUser) throw new Error('No users exist; cannot attribute imported records.');
  systemUser = firstUser.id;
  console.log(`Attributing legacy records to ${firstUser.fullName} (${systemUser}) — the legacy dump records no author.\n`);

  await migrateFixedAssets();
  await migrateInvestments();
  const imprestAccounts = await migrateImprest();
  const payables = await migrateCorporatePayables();
  await migrateWasteSales();
  await migrateMissingPurchaseOrders();
  await migrateDispatches();
  await migratePaymentRecords(payables);
  await reconcilePayableStatuses();
  void imprestAccounts;

  report();
  await db.$disconnect();
}

// ---------------------------------------------------------------------------
// A. fixed_assets <- asset (7 rows)
// ---------------------------------------------------------------------------
async function migrateFixedAssets(): Promise<void> {
  const rows = await fetchArchive('asset');
  console.log(`▸ fixed_assets <- asset (${rows.length} rows)`);

  const categorise = (name: string): string => {
    const n = name.toLowerCase();
    if (n.includes('intangible')) return 'Intangible Assets';
    if (n.includes('land') || n.includes('farm')) return 'Land';
    if (n.includes('building')) return 'Buildings';
    if (n.includes('furniture')) return 'Furniture & Fittings';
    if (n.includes('solar')) return 'Plant & Equipment';
    if (n.includes('equipment')) return 'Plant & Equipment';
    return 'Other Assets';
  };

  for (const r of rows) {
    const code = cleanText(r.asset_id);
    const name = cleanText(r.asset_name);
    const purchaseDate = parseDate(r.purchase_date);
    const cost = num(r.value);
    if (!code || !name) { reject('fixed_assets', String(r.id), 'missing asset_id or asset_name'); continue; }
    if (!purchaseDate) { reject('fixed_assets', code, 'unparseable purchase_date'); continue; }
    if (cost <= 0) { reject('fixed_assets', code, 'non-positive value'); continue; }

    const data = {
      assetCode: code,
      assetName: name,
      category: categorise(name),
      purchaseDate,
      acquisitionCostNgn: cost.toFixed(2),
      accumulatedDepreciationNgn: '0.00',
      impairmentNgn: '0.00',
      // The legacy `asset` table carries cost only — no depreciation schedule.
      netBookValueNgn: cost.toFixed(2),
      status: 'ACTIVE' as const,
      notes: `Imported from legacy \`asset\` id ${r.id}. No depreciation history exists in the source; net book value equals cost.`,
      registeredById: null,
    };

    if (DRY_RUN) { bump('fixed_assets: inserted'); continue; }
    const existing = await db.fixedAsset.findUnique({ where: { assetCode: code } });
    if (existing) {
      await db.fixedAsset.update({ where: { assetCode: code }, data });
      bump('fixed_assets: updated');
    } else {
      await db.fixedAsset.create({ data });
      bump('fixed_assets: inserted');
    }
  }
}

// ---------------------------------------------------------------------------
// B. investments <- investments (1 row)
// ---------------------------------------------------------------------------
async function migrateInvestments(): Promise<void> {
  const rows = await fetchArchive('investments');
  console.log(`▸ investments <- investments (${rows.length} rows)`);

  const TYPE: Record<string, 'SHARES' | 'REAL_ESTATE' | 'BONDS' | 'COMMODITIES' | 'CRYPTO' | 'OTHER'> = {
    shares: 'SHARES',
    'real estate': 'REAL_ESTATE',
    bonds: 'BONDS',
    commodities: 'COMMODITIES',
    crypto: 'CRYPTO',
  };

  for (const r of rows) {
    const name = cleanText(r.asset_name);
    const purchaseDate = parseDate(r.purchase_date);
    if (!name) { reject('investments', String(r.id), 'missing asset_name'); continue; }
    if (!purchaseDate) { reject('investments', name, 'unparseable purchase_date'); continue; }

    const assetType = TYPE[cleanTextOrEmpty(r.asset_type).toLowerCase()] ?? 'OTHER';
    const data = {
      assetName: name,
      assetType,
      currency: (cleanTextOrEmpty(r.currency).toUpperCase() === 'USD' ? 'USD' : 'NGN') as 'USD' | 'NGN',
      quantity: cleanText(r.quantity) ?? null,
      purchaseDate,
      purchaseUnitPrice: cleanText(r.purchase_unit_price) ?? null,
      purchaseCost: num(r.purchase_cost).toFixed(2),
      currentUnitPrice: cleanText(r.current_unit_price) ?? null,
      currentValue: num(r.current_value).toFixed(2),
      description: cleanText(r.description),
      status: (cleanTextOrEmpty(r.status).toLowerCase() === 'active' ? 'ACTIVE' : 'LIQUIDATED') as 'ACTIVE' | 'LIQUIDATED',
      managedById: null,
    };

    if (DRY_RUN) { bump('investments: inserted'); continue; }
    const existing = await db.investment.findFirst({ where: { assetName: name, purchaseDate } });
    if (existing) {
      await db.investment.update({ where: { id: existing.id }, data });
      bump('investments: updated');
    } else {
      await db.investment.create({ data });
      bump('investments: inserted');
    }
  }
}

// ---------------------------------------------------------------------------
// C. imprest_accounts + imprest_transactions <- impress_sheet (44 rows)
// ---------------------------------------------------------------------------
async function migrateImprest(): Promise<Map<string, string>> {
  const rows = await fetchArchive('impress_sheet');
  console.log(`▸ imprest_accounts / imprest_transactions <- impress_sheet (${rows.length} rows)`);

  // The legacy sheet is a flat list of Taj Bank cash withdrawals funding petty
  // cash. It records no custodian as a column — only free text in `description`
  // — so a single float is created rather than inventing a per-person split.
  const ACCOUNT_CODE = 'IMP-TAJ-001';
  let accountId = '';
  const accountData = {
    accountCode: ACCOUNT_CODE,
    custodianName: 'Taj Bank Petty Cash',
    location: 'Kano Factory',
    floatCeilingNgn: '0.00',
    status: 'ACTIVE' as const,
    notes:
      'Imported from legacy `impress_sheet` (44 cash withdrawals, Jan 2025 – Nov 2026). The source names individual custodians (Muzammil, Abdulrashid) only in free text, so transactions are held on one float; reassign to per-custodian floats when the split is confirmed.',
  };
  if (!DRY_RUN) {
    const acc = await db.imprestAccount.upsert({
      where: { accountCode: ACCOUNT_CODE },
      create: accountData,
      update: { custodianName: accountData.custodianName, notes: accountData.notes },
    });
    accountId = acc.id;
    bump('imprest_accounts: upserted');
  } else {
    bump('imprest_accounts: upserted');
  }

  const tajBank = await db.bankAccount.findFirst({
    where: { bankName: { contains: 'TAJ', mode: 'insensitive' }, currency: 'NGN', isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { id: true, bankName: true },
  });

  for (const r of rows) {
    const ref = cleanText(r.transaction_id);
    const date = parseDate(r.date);
    const amount = num(r.amount);
    if (!ref) { reject('imprest', String(r.id), 'missing transaction_id'); continue; }
    if (!date) { reject('imprest', ref, 'unparseable date'); continue; }
    if (amount <= 0) { reject('imprest', ref, 'non-positive amount'); continue; }

    const description = cleanText(r.description) ?? '';
    // Two rows are money coming BACK into the float, not a withdrawal.
    const isRepayment = /repayment of impress debt/i.test(description);
    const mentionsTaj = /taj/i.test(description);

    const data = {
      transactionRef: ref,
      entryType: (isRepayment ? 'WASTE_SALE_REPAYMENT' : 'FUNDING') as 'FUNDING' | 'WASTE_SALE_REPAYMENT',
      amountNgn: amount.toFixed(2),
      transactionDate: date,
      bankAccountId: mentionsTaj && tajBank ? tajBank.id : null,
      imprestAccountId: accountId || null,
      wasteSaleId: null,
      description: description || null,
      recordedById: systemUser,
    };

    if (DRY_RUN) { bump(`imprest_transactions: ${isRepayment ? 'repayment' : 'funding'}`); continue; }
    const existing = await db.imprestTransaction.findUnique({ where: { transactionRef: ref } });
    if (existing) {
      await db.imprestTransaction.update({ where: { transactionRef: ref }, data });
      bump('imprest_transactions: updated');
    } else {
      await db.imprestTransaction.create({ data });
      bump('imprest_transactions: inserted');
    }
  }
  if (tajBank) console.log(`  bank link: ${tajBank.bankName} for rows mentioning Taj Bank`);
  return new Map([[ACCOUNT_CODE, accountId]]);
}

// ---------------------------------------------------------------------------
// D. corporate_payables <- payables (19 rows)
// ---------------------------------------------------------------------------
async function migrateCorporatePayables(): Promise<Map<string, string>> {
  const rows = await fetchArchive('payables');
  console.log(`▸ corporate_payables <- payables (${rows.length} rows)`);

  const out = new Map<string, string>();
  for (const r of rows) {
    const ref = cleanText(r.payable_id);
    const creditor = cleanText(r.vendor);
    const principal = num(r.amount);
    if (!ref || !creditor) { reject('corporate_payables', String(r.id), 'missing payable_id or vendor'); continue; }
    if (principal <= 0) { reject('corporate_payables', ref, 'non-positive principal'); continue; }

    const statusRaw = cleanTextOrEmpty(r.status).toLowerCase();
    const data = {
      payableRef: ref,
      creditorName: creditor,
      description: cleanText(r.description),
      principalNgn: principal.toFixed(2),
      markupNgn: num(r.mackup).toFixed(2),
      dueDate: parseDate(r.due_date),
      // The source sheet says "Paid"/"Unpaid" for the whole facility when the
      // payables sheet was exported; it does NOT reflect the payment_records
      // that are imported afterwards. The canonical rule derives status from
      // the settlement ledger (payableState in services/commercial-controls),
      // and `reconcilePayableStatuses()` below re-derives it once the
      // settlements are in — so a facility the legacy sheet called "Unpaid"
      // but 80% settled reads PARTIALLY_SETTLED, not OUTSTANDING.
      status: (statusRaw === 'paid' ? 'SETTLED' : 'OUTSTANDING') as 'SETTLED' | 'OUTSTANDING',
      notes: `Imported from legacy \`payables\` id ${r.id} (source status "${cleanTextOrEmpty(r.status) || 'blank'}").`,
      createdById: systemUser,
      approvedById: null,
      approvedAt: null,
      settledAt: statusRaw === 'paid' ? parseDate(r.due_date) : null,
    };

    if (DRY_RUN) { bump('corporate_payables: inserted'); out.set(ref, `dry:${ref}`); continue; }
    const existing = await db.corporatePayable.findUnique({ where: { payableRef: ref } });
    if (existing) {
      await db.corporatePayable.update({ where: { payableRef: ref }, data: { ...data, createdById: undefined } });
      out.set(ref, existing.id);
      bump('corporate_payables: updated');
    } else {
      const rec = await db.corporatePayable.create({ data });
      out.set(ref, rec.id);
      bump('corporate_payables: inserted');
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// E. waste_sales <- waste_sales (20 rows)
// ---------------------------------------------------------------------------
const WASTE_GRADE: Record<string, 'RED_GUM' | 'DANGER' | 'STONE_GUM' | 'TSAKI' | 'DUST' | 'GRADE_3' | 'POWDER' | 'GRADE_2_SPECIAL' | 'UNSEEN_LOSS'> = {
  'red gum': 'RED_GUM',
  danger: 'DANGER',
  'stone gum': 'STONE_GUM',
  tsaki: 'TSAKI',
  dust: 'DUST',
  'grade 3': 'GRADE_3',
  powder: 'POWDER',
  'grade 2 special': 'GRADE_2_SPECIAL',
  'unseen loss': 'UNSEEN_LOSS',
};

async function migrateWasteSales(): Promise<void> {
  const rows = await fetchArchive('waste_sales');
  console.log(`▸ waste_sales <- waste_sales (${rows.length} rows)`);

  const products = await db.product.findMany({ select: { id: true, legacyCode: true, name: true } });
  const byName = new Map(products.map((p) => [p.name.trim().toLowerCase(), p]));
  const byCode = new Map(products.map((p) => [(p.legacyCode ?? '').toLowerCase(), p]));

  for (const r of rows) {
    const ref = cleanText(r.sales_id);
    const saleDate = parseDate(r.date);
    const qty = num(r.quantity);
    const price = num(r.price);
    const total = num(r.total_amount);
    if (!ref) { reject('waste_sales', String(r.id), 'missing sales_id'); continue; }
    if (!saleDate) { reject('waste_sales', ref, 'unparseable date'); continue; }

    const product = byName.get(cleanTextOrEmpty(r.product_name).toLowerCase()) ?? byCode.get(cleanTextOrEmpty(r.product_name).toLowerCase());
    if (!product) { reject('waste_sales', ref, `unknown product "${cleanTextOrEmpty(r.product_name)}"`); continue; }

    const grade = WASTE_GRADE[cleanTextOrEmpty(r.waste_type).toLowerCase()];
    if (!grade) { reject('waste_sales', ref, `unknown waste_type "${cleanTextOrEmpty(r.waste_type)}"`); continue; }

    if (Math.abs(qty * price - total) > 0.5) {
      warn(`waste_sales ${ref}: quantity × price = ${(qty * price).toFixed(2)} but total_amount = ${total.toFixed(2)}; the source total is used.`);
    }

    const data = {
      salesRef: ref,
      saleDate,
      productId: product.id,
      wasteGrade: grade,
      qtyKg: qty.toFixed(3),
      unitPriceNgn: price.toFixed(4),
      totalAmountNgn: total.toFixed(2),
      customerName: cleanText(r.customer) ?? 'Unrecorded',
      notes: `Imported from legacy \`waste_sales\` id ${r.id}.`,
      recordedById: systemUser,
    };

    if (DRY_RUN) { bump('waste_sales: inserted'); continue; }
    const existing = await db.wasteSale.findUnique({ where: { salesRef: ref } });
    if (existing) {
      await db.wasteSale.update({ where: { salesRef: ref }, data });
      bump('waste_sales: updated');
    } else {
      await db.wasteSale.create({ data });
      bump('waste_sales: inserted');
    }
  }
}

// ---------------------------------------------------------------------------
// E2. purchase_orders <- purchase_order (rows the first pass dropped)
// ---------------------------------------------------------------------------
/**
 * The 2026-12 pass imported 13 of the 16 purchase orders in the archive and
 * silently skipped three valid USD local-market orders (`0001`, `2026-001`,
 * `2026-002`). Their receipts in `payment_records` and their dispatch batches
 * both reference them, so without this step those payments cannot resolve and
 * the sales look unpaid.
 */
async function migrateMissingPurchaseOrders(): Promise<void> {
  const rows = await fetchArchive('purchase_order');
  const products = await db.product.findMany({ select: { id: true, name: true, legacyCode: true } });
  const customers = await db.customer.findMany({ select: { id: true, buyerName: true, companyName: true } });

  const findCustomer = (raw: string) => {
    const key = raw.trim().toLowerCase();
    return (
      customers.find((c) => c.buyerName.trim().toLowerCase() === key) ??
      customers.find((c) => (c.companyName ?? '').trim().toLowerCase() === key) ??
      null
    );
  };
  const findProduct = (raw: string) => {
    const key = raw.trim().toLowerCase();
    return products.find((p) => p.name.trim().toLowerCase() === key) ?? products.find((p) => (p.legacyCode ?? '').toLowerCase() === key) ?? null;
  };

  const existing = await db.purchaseOrder.findMany({ select: { poNumber: true } });
  const known = new Set(existing.map((p) => p.poNumber));
  const seen = new Set<string>();
  let added = 0;
  console.log(`▸ purchase_orders <- purchase_order (${rows.length} archive rows, ${known.size} already present)`);

  for (const r of rows) {
    const poNumber = cleanTextOrEmpty(r.po_number).trim();
    if (!poNumber || seen.has(poNumber) || known.has(poNumber)) { seen.add(poNumber); continue; }
    seen.add(poNumber);

    const poDate = parseDate(r.po_date);
    const customer = findCustomer(cleanTextOrEmpty(r.customer_name));
    const product = findProduct(cleanTextOrEmpty(r.product_category));
    if (!poDate || !customer || !product) {
      reject('purchase_orders', poNumber, `unresolved ${!poDate ? 'po_date' : !customer ? `customer "${cleanTextOrEmpty(r.customer_name)}"` : `product "${cleanTextOrEmpty(r.product_category)}"`}`);
      continue;
    }

    const qtyKg = num(r.tonnage);
    const unitPrice = num(r.price);
    const total = num(r.total);
    // `purchase_order` has no currency column; every migrated PO is USD and
    // these three price out at $0.85–$4.13/kg, which is the USD band.
    const statusRaw = cleanTextOrEmpty(r.status).toLowerCase();
    const payRaw = cleanTextOrEmpty(r.payment_status).toLowerCase();

    const data = {
      poNumber,
      poDate,
      customerId: customer.id,
      productId: product.id,
      qtyKg: qtyKg.toFixed(3),
      unitPrice: unitPrice.toFixed(4),
      currency: 'USD' as const,
      freightAmount: num(r.freight).toFixed(2),
      totalAmount: total.toFixed(2),
      status: (statusRaw.includes('approved') ? 'APPROVED' : 'PENDING') as 'APPROVED' | 'PENDING',
      paymentStatus: (payRaw === 'paid' ? 'PAID' : payRaw.includes('partial') ? 'PARTIALLY_PAID' : 'UNPAID') as
        | 'PAID'
        | 'PARTIALLY_PAID'
        | 'UNPAID',
      receivingBankId: null,
      approvedById: statusRaw.includes('approved') ? systemUser : null,
      approvedAt: statusRaw.includes('approved') ? poDate : null,
      createdById: systemUser,
    };

    if (DRY_RUN) { bump('purchase_orders: inserted'); added++; continue; }
    await db.purchaseOrder.create({ data });
    bump('purchase_orders: inserted');
    added++;
  }
  if (added) console.log(`  added ${added} purchase order(s) the earlier pass had dropped`);
}

// ---------------------------------------------------------------------------
// F. dispatches <- dispatch_sheet (25 rows)
// ---------------------------------------------------------------------------
const DISPATCH_STATUS: Record<string, 'IN_TRANSIT' | 'OFFLOADED' | 'DELIVERED' | 'CANCELLED'> = {
  'in-transit': 'IN_TRANSIT',
  'in transit': 'IN_TRANSIT',
  intransit: 'IN_TRANSIT',
  offloaded: 'OFFLOADED',
  delivered: 'DELIVERED',
  cancelled: 'CANCELLED',
};

async function migrateDispatches(): Promise<void> {
  const rows = await fetchArchive('dispatch_sheet');
  console.log(`▸ dispatches <- dispatch_sheet (${rows.length} rows)`);

  const products = await db.product.findMany({ select: { id: true, legacyCode: true, name: true } });
  const byCode = new Map(products.map((p) => [(p.legacyCode ?? '').toLowerCase(), p]));
  const byName = new Map(products.map((p) => [p.name.trim().toLowerCase(), p]));

  const customers = await db.customer.findMany({ select: { id: true, buyerName: true, companyName: true } });
  const findCustomer = (raw: string) => {
    const key = raw.trim().toLowerCase();
    return (
      customers.find((c) => (c.companyName ?? '').trim().toLowerCase() === key) ??
      customers.find((c) => c.buyerName.trim().toLowerCase() === key) ??
      null
    );
  };

  const pos = await db.purchaseOrder.findMany({ select: { id: true, poNumber: true } });
  const poMatcher = buildPoMatcher(pos);
  const payableRefs = buildPayableRefMap([]);

  for (const r of rows) {
    const ref = cleanText(r.tracking_id);
    const dispatchDate = parseDate(r.dispatch_date);
    if (!ref) { reject('dispatches', String(r.id), 'missing tracking_id'); continue; }
    if (!dispatchDate) { reject('dispatches', ref, 'unparseable dispatch_date'); continue; }

    const product =
      byCode.get(cleanTextOrEmpty(r.product_id).toLowerCase()) ?? byName.get(cleanTextOrEmpty(r.product_name).toLowerCase());
    if (!product) { reject('dispatches', ref, `unknown product "${cleanTextOrEmpty(r.product_name)}"`); continue; }

    const customerName = cleanTextOrEmpty(r.customer_name);
    const customer = findCustomer(customerName);
    if (!customer) { reject('dispatches', ref, `unknown customer "${customerName}"`); continue; }

    const bags = Math.max(0, Math.round(num(r.quantity)));
    const tonnage = num(r.tonnage);

    /**
     * `tonnage` is unreliable in this sheet: for the container shipments it is
     * the mass in kg (880 bags x 25kg = 22,000), but on five local-market rows
     * it holds something else entirely (23 bags -> 11,285; 3,211 bags ->
     * 18,229,165). Trust it only when it is consistent with 5–60 kg per bag;
     * otherwise fall back to 25 kg per bag and flag the row for review.
     */
    const perBag = bags > 0 ? tonnage / bags : 0;
    const plausible = tonnage > 0 && perBag >= 5 && perBag <= 60;
    const qtyKg = plausible ? tonnage : bags * 25;
    if (!plausible) {
      warn(
        `dispatches ${ref}: tonnage ${tonnage} is not a plausible mass for ${bags} bags (${perBag.toFixed(1)} kg/bag); qty_kg set to ${qtyKg} using 25 kg/bag — REVIEW.`,
      );
    }

    // Batch numbers carry the PO reference in free text ("PO 7556", "P26-12897-02").
    const batch = cleanControl(cleanTextOrEmpty(r.batch_no));
    const match = batch ? classifyPaymentRecord(batch, payableRefs, poMatcher) : null;
    const purchaseOrderId = match && match.kind === 'CUSTOMER_PAYMENT' ? match.targetId : null;

    // Two source rows have an expected arrival BEFORE the dispatch date; the
    // database enforces `chk_dispatches_eta_after_dispatch`, and inventing a
    // new ETA would be worse than recording that the source is inconsistent.
    let expectedArrivalDate = parseDate(r.exp_date);
    if (expectedArrivalDate && expectedArrivalDate.getTime() <= dispatchDate.getTime()) {
      warn(`dispatches ${ref}: expected arrival ${expectedArrivalDate.toISOString().slice(0, 10)} is not after dispatch date ${dispatchDate.toISOString().slice(0, 10)}; ETA left blank — REVIEW.`);
      expectedArrivalDate = null;
    }

    const statusRaw = cleanTextOrEmpty(r.status).toLowerCase().replace(/\s+/g, ' ');
    const status = DISPATCH_STATUS[statusRaw] ?? 'IN_TRANSIT';
    if (!DISPATCH_STATUS[statusRaw]) warn(`dispatches ${ref}: unknown status "${cleanTextOrEmpty(r.status)}" → IN_TRANSIT.`);

    const data = {
      trackingRef: ref,
      productId: product.id,
      customerId: customer.id,
      purchaseOrderId,
      containerNo: null,
      batchNo: batch || 'UNRECORDED',
      waybillNo: isPlaceholder(r.waybill_no) ? 'UNRECORDED' : cleanTextOrEmpty(r.waybill_no),
      bagsCount: bags,
      qtyKg: qtyKg.toFixed(3),
      truckNo: isPlaceholder(r.truck_no) ? 'UNRECORDED' : cleanTextOrEmpty(r.truck_no),
      agentName: isPlaceholder(r.agent_name) ? 'UNRECORDED' : cleanTextOrEmpty(r.agent_name),
      agentPhone: isPlaceholder(r.agent_phone_no) ? 'UNRECORDED' : cleanTextOrEmpty(r.agent_phone_no),
      driverName: isPlaceholder(r.driver_name) ? 'UNRECORDED' : cleanTextOrEmpty(r.driver_name),
      driverPhone: isPlaceholder(r.driver_phone_no) ? 'UNRECORDED' : cleanTextOrEmpty(r.driver_phone_no),
      escortName: isPlaceholder(r.escort_name) ? null : cleanText(r.escort_name),
      escortPhone: isPlaceholder(r.escort_phone_no) ? null : cleanText(r.escort_phone_no),
      dispatchDate,
      expectedArrivalDate,
      shippingDocUrl: null,
      status,
      notes: `Imported from legacy \`dispatch_sheet\` id ${r.id}. Source batch "${cleanTextOrEmpty(r.batch_no)}", tonnage cell ${tonnage}${plausible ? '' : ' (implausible — see qty_kg rule)'}.`,
      createdById: systemUser,
    };

    if (DRY_RUN) { bump('dispatches: inserted'); continue; }
    const existing = await db.dispatch.findUnique({ where: { trackingRef: ref } });
    if (existing) {
      await db.dispatch.update({ where: { trackingRef: ref }, data });
      bump('dispatches: updated');
    } else {
      await db.dispatch.create({ data });
      bump('dispatches: inserted');
    }
  }
}

/** Collapse runs of punctuation/space so "PO:  7556" is matchable. */
function cleanControl(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// G. payment_records -> payable_settlements  +  customer_payments
// ---------------------------------------------------------------------------
async function migratePaymentRecords(payables: Map<string, string>): Promise<void> {
  const rows = await fetchArchive('payment_records');
  console.log(`▸ payment_records split (${rows.length} rows) -> payable_settlements | customer_payments`);

  const pos = await db.purchaseOrder.findMany({ select: { id: true, poNumber: true, currency: true } });
  const poById = new Map(pos.map((p) => [p.id, p]));
  const poMatcher = buildPoMatcher(pos);

  // In a dry run the payables have not been written yet, so build the lookup
  // from the planned refs as well as what is already in the database.
  const payableRows = await db.corporatePayable.findMany({ select: { id: true, payableRef: true } });
  const plannedRefs = [...payables.entries()].map(([ref, id]) => ({ id, payableRef: ref }));
  const payableRefs = buildPayableRefMap([...payableRows, ...plannedRefs]);

  const banks = await db.bankAccount.findMany({
    select: { id: true, bankName: true, currency: true, isActive: true },
    orderBy: { createdAt: 'asc' },
  });
  // `payment_records` names a bank only for the bank-integrated rows; the
  // dashboard-posted ones say just "Transfer". Settlements require a bank
  // account, so those fall back to the main operating account and say so.
  const ngnFallback =
    banks.find((b) => b.currency === 'NGN' && b.isActive && b.bankName.toUpperCase().includes('ZENITH')) ??
    banks.find((b) => b.currency === 'NGN' && b.isActive);

  /** `Bank Transfer (ZENITH BANK)` -> the named account, in the wanted currency. */
  const bankFromMethod = (method: string, currency: 'NGN' | 'USD') => {
    const m = /\(([^)]+)\)/.exec(method);
    if (!m) return null;
    const name = m[1]!.trim().toLowerCase();
    return (
      banks.find((b) => b.currency === currency && b.bankName.trim().toLowerCase() === name) ??
      banks.find((b) => b.currency === currency && b.bankName.toLowerCase().includes(name)) ??
      null
    );
  };

  if (!DRY_RUN) {
    // This step owns the `CP-` receipts: the earlier ETL imported them with a
    // PO matcher that collapsed look-alike numbers (CFL261135 / CFL261135-),
    // so they are rebuilt from source. Manual app entries (RCPT-…) are NOT
    // touched. This must run before the inserts below, never after.
    const stale = await db.customerPayment.deleteMany({ where: { paymentRef: { startsWith: 'CP-' } } });
    if (stale.count > 0) console.log(`  cleared ${stale.count} previously imported receipt(s) (payment_ref LIKE 'CP-%') for rebuild`);
    const manual = await db.customerPayment.count({ where: { paymentRef: { startsWith: 'RCPT-' } } });
    if (manual > 0) console.log(`  preserving ${manual} manually-entered receipt(s) (payment_ref LIKE 'RCPT-%')`);
  }

  const seen = new Set<string>();
  for (const r of rows) {
    const rawRef = cleanTextOrEmpty(r.payable_id);
    const amount = num(r.amount_paid);
    const date = parseDate(r.payment_date);
    const ref = String(r.id);
    if (!rawRef) { reject('payment_records', ref, 'blank payable_id'); continue; }
    if (!date) { reject('payment_records', ref, 'unparseable payment_date'); continue; }
    if (amount <= 0) { reject('payment_records', ref, 'non-positive amount_paid'); continue; }

    // The legacy table double-posts: 2 rows are byte-identical repeats.
    const fingerprint = [rawRef.toLowerCase(), amount, date.toISOString().slice(0, 10), cleanTextOrEmpty(r.notes), cleanTextOrEmpty(r.payment_method), cleanTextOrEmpty(r.created_at)].join('|');
    if (seen.has(fingerprint)) {
      reject('payment_records', ref, `exact duplicate of an earlier row (${rawRef} ${amount})`);
      continue;
    }
    seen.add(fingerprint);

    const cls = classifyPaymentRecord(rawRef, payableRefs, poMatcher);
    const method = cleanTextOrEmpty(r.payment_method);
    const noteText = cleanText(r.notes) ?? '';

    if (cls.kind === 'PAYABLE_SETTLEMENT' && cls.targetId) {
      const currency: 'NGN' = 'NGN';
      const named = bankFromMethod(method, currency);
      const bank = named ?? ngnFallback;
      if (!bank) { reject('payable_settlements', ref, 'no NGN bank account available'); continue; }
      if (!named) {
        warn(`payable_settlements ${ref}: payment_records records no bank ("${method || 'blank'}"); settled against ${bank.bankName} (currency fallback) — CONFIRM against the bank statement.`);
      }

      const data = {
        settlementRef: `PS-${ref}`,
        corporatePayableId: cls.targetId,
        bankAccountId: bank.id,
        amountNgn: amount.toFixed(2),
        settlementDate: date,
        notes: [
          noteText,
          method ? `Method: ${method}` : '',
          named ? '' : 'Bank not recorded in legacy payment_records; attributed to the default NGN account.',
        ]
          .filter(Boolean)
          .join(' | '),
        recordedById: systemUser,
      };

      if (DRY_RUN) { bump('payable_settlements: inserted'); continue; }
      const existing = await db.payableSettlement.findUnique({ where: { settlementRef: `PS-${ref}` } });
      if (existing) {
        await db.payableSettlement.update({ where: { settlementRef: `PS-${ref}` }, data: { ...data, recordedById: undefined } });
        bump('payable_settlements: updated');
      } else {
        await db.payableSettlement.create({ data });
        bump('payable_settlements: inserted');
      }
      continue;
    }

    if (cls.kind === 'CUSTOMER_PAYMENT' && cls.targetId) {
      const po = poById.get(cls.targetId);
      if (!po) { reject('customer_payments', ref, 'matched PO disappeared'); continue; }
      const named = bankFromMethod(method, po.currency);
      const bank =
        named ??
        banks.find((b) => b.currency === po.currency && b.bankName.toUpperCase().includes('ZENITH')) ??
        banks.find((b) => b.currency === po.currency);
      if (!bank) { reject('customer_payments', ref, `no ${po.currency} bank account available`); continue; }

      const fx = await fxOn(date);
      const bankRef = /Ref:\s*([^|]+)/i.exec(noteText)?.[1]?.trim();

      const data = {
        paymentRef: `CP-${ref}`,
        purchaseOrderId: po.id,
        bankAccountId: bank.id,
        amount: amount.toFixed(2),
        currency: po.currency as 'NGN' | 'USD',
        fxRateAtReceipt: fx.toFixed(4),
        receiptDate: date,
        bankReference: bankRef && bankRef.toUpperCase() !== 'N/A' ? bankRef.slice(0, 120) : null,
        notes: [noteText, method ? `Method: ${method}` : '', `Matched to PO ${po.poNumber} via ${cls.via}.`]
          .filter(Boolean)
          .join(' | '),
        recordedById: systemUser,
      };

      if (DRY_RUN) { bump(`customer_payments: inserted (${cls.via})`); continue; }
      const existing = await db.customerPayment.findUnique({ where: { paymentRef: `CP-${ref}` } });
      if (existing) {
        await db.customerPayment.update({ where: { paymentRef: `CP-${ref}` }, data: { ...data, recordedById: undefined } });
        bump('customer_payments: updated');
      } else {
        await db.customerPayment.create({ data });
        bump('customer_payments: inserted');
      }
      continue;
    }

    reject('payment_records', `${ref} (${rawRef})`, `no parent record: neither a payable ref nor a known PO number`);
  }

}

/** Latest FX rate effective on or before `date` (the engine's own convention). */
async function fxOn(date: Date): Promise<number> {
  const hit = await db.$queryRawUnsafe<Array<{ rate_ngn_per_usd: string }>>(
    `SELECT rate_ngn_per_usd::text FROM public.fx_rates WHERE effective_date <= $1::date ORDER BY effective_date DESC LIMIT 1`,
    date,
  );
  if (hit[0]) return Number(hit[0].rate_ngn_per_usd);
  const earliest = await db.$queryRawUnsafe<Array<{ rate_ngn_per_usd: string }>>(
    `SELECT rate_ngn_per_usd::text FROM public.fx_rates ORDER BY effective_date ASC LIMIT 1`,
  );
  return earliest[0] ? Number(earliest[0].rate_ngn_per_usd) : 1;
}

// ---------------------------------------------------------------------------
// H. re-derive corporate_payables.status from the settlements just loaded
// ---------------------------------------------------------------------------
//  `payables.status` in the legacy sheet is a whole-facility label ("Paid" /
//  "Unpaid"), written before the individual payments were split out into
//  `payment_records`. Once those settlements are imported the canonical state
//  is the one the settlement ledger implies — the same rule
//  `settlePayableAction` applies (services/commercial-controls.payableState).
//  Without this step a facility the sheet called "Unpaid" but which is 80%
//  settled stays OUTSTANDING for ever.
async function reconcilePayableStatuses(): Promise<void> {
  const { payableState } = await import('../src/services/commercial-controls');
  const rows = await db.corporatePayable.findMany({
    select: { id: true, payableRef: true, principalNgn: true, markupNgn: true, status: true, settlements: { select: { amountNgn: true } } },
  });
  let changed = 0;
  for (const p of rows) {
    if (p.status === 'CANCELLED' || p.status === 'WRITTEN_OFF') continue;
    const obligation = Number(p.principalNgn) + Number(p.markupNgn);
    const settled = p.settlements.reduce((sum, s) => sum + Number(s.amountNgn), 0);
    const expected = payableState(String(settled), String(obligation));
    if (expected === p.status) continue;
    changed += 1;
    if (DRY_RUN) { bump('corporate_payables: status re-derived (planned)'); continue; }
    await db.corporatePayable.update({
      where: { id: p.id },
      data: { status: expected, settledAt: expected === 'SETTLED' ? new Date() : null },
    });
    bump('corporate_payables: status re-derived');
    console.log(`  ${p.payableRef}: status ${p.status} -> ${expected} (settled ${settled.toFixed(2)} of ${obligation.toFixed(2)})`);
  }
  if (changed === 0) console.log('\nCorporate payable statuses already match their settlements.');
}

// ---------------------------------------------------------------------------
function report(): void {
  console.log('\n=== TALLY ===');
  for (const [k, v] of [...tally.entries()].sort()) console.log(`  ${k}: ${v}`);

  if (warnings.length) {
    console.log(`\n=== WARNINGS (${warnings.length}) ===`);
    for (const w of warnings) console.log(`  ! ${w}`);
  }

  if (rejects.length) {
    console.log(`\n=== NOT IMPORTED (${rejects.length}) ===`);
    for (const r of rejects) console.log(`  ✗ [${r.domain}] ${r.ref}: ${r.reason}`);
  } else {
    console.log('\nNo rows were rejected.');
  }
}

main().catch(async (err) => {
  console.error(err);
  await db.$disconnect();
  process.exit(1);
});
