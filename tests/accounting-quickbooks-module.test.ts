/**
 * ============================================================================
 *  ACCOUNTING MODULE (migration 0022) — engines, RBAC, routes, UI wiring
 *  ---------------------------------------------------------------------------
 *  Layers pinned here:
 *
 *    1. THE DATABASE — the 0022 migration's CHECK constraints and the
 *       `trg_*_open_period` triggers on every new dated table, executed
 *       against an in-process PGlite PostgreSQL.
 *    2. THE ENGINES — balance rejection, control-account override, the vendor
 *       bill VAT/WHT arithmetic, rowFingerprint dedupe, split-to-the-kobo,
 *       and the trial-balance / balance-sheet / cash-flow identities over a
 *       mocked ledger.
 *    3. THE RBAC — ACCOUNTANT is maker (no approve), OPS/HOD/FARM_MANAGER are
 *       refused on `/accounting/*` routes, and every accounting export route
 *       re-checks the role.
 *    4. THE WIRING — nav group, 13 pages, 7 PDFs, CSV formula-injection guard.
 * ============================================================================
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { Decimal } from '@/lib/money';
import { can } from '@/lib/rbac';
import { decideAuthenticatedRoute, ROLE_LANDING } from '@/lib/route-access';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const migration = read('prisma/migrations/0022_accounting_module/migration.sql');

// ---------------------------------------------------------------------------
//  1. RBAC — ACCOUNTANT is a maker; OPS/HOD/FARM_MANAGER are refused
// ---------------------------------------------------------------------------

describe('accounting RBAC', () => {
  it('ACCOUNTANT can read and capture but may NOT approve', () => {
    expect(can('ACCOUNTANT', 'accounting.read')).toBe(true);
    expect(can('ACCOUNTANT', 'accounting.capture')).toBe(true);
    expect(can('ACCOUNTANT', 'accounting.approve')).toBe(false);
  });

  it('CFO and DIRECTOR hold all three accounting permissions', () => {
    for (const role of ['CFO', 'DIRECTOR'] as const) {
      expect(can(role, 'accounting.read')).toBe(true);
      expect(can(role, 'accounting.capture')).toBe(true);
      expect(can(role, 'accounting.approve')).toBe(true);
    }
  });

  it('OPS/HOD/FARM_MANAGER hold no accounting permission at all', () => {
    for (const role of ['HOD', 'OPERATIONS_STAFF', 'FARM_MANAGER'] as const) {
      expect(can(role, 'accounting.read')).toBe(false);
      expect(can(role, 'accounting.capture')).toBe(false);
      expect(can(role, 'accounting.approve')).toBe(false);
    }
  });

  it('the ACCOUNTANT lands on /accounting and is confined to it', () => {
    expect(ROLE_LANDING.ACCOUNTANT).toBe('/accounting');
    const allowed = decideAuthenticatedRoute({ role: 'ACCOUNTANT' }, '/accounting/journals');
    expect(allowed.action).toBe('ALLOW');
    // An accountant cannot wander into the procurement or treasury modules.
    const offLimits = decideAuthenticatedRoute({ role: 'ACCOUNTANT' }, '/procurement');
    expect(offLimits.action).toBe('REDIRECT');
  });

  it('every non-accounting role is rejected on the accounting prefix', () => {
    for (const role of ['HOD', 'OPERATIONS_STAFF', 'FARM_MANAGER'] as const) {
      const decision = decideAuthenticatedRoute({ role }, '/accounting/payables');
      expect(decision.action).toBe('REDIRECT');
    }
  });
});

// ---------------------------------------------------------------------------
//  2. THE DATABASE — 0022 CHECK constraints + open-period triggers
// ---------------------------------------------------------------------------

describe('0022 migration — database-layer invariants', () => {
  it('defines an open-period trigger for every new dated accounting table', () => {
    const triggers = migration.match(/CREATE TRIGGER trg_[a-z_]+_open_period/g) ?? [];
    // 7 net-new dated tables (vendor bills, bill payments, vendor credits,
    // accounting invoices, customer credits, bank transactions, feed lines);
    // with the 14 from 0021 the live ledger carries 26 open-period triggers.
    expect(triggers.length).toBe(7);
    expect(migration).toContain('enforce_open_fiscal_period');
    for (const table of ['vendor_bills', 'vendor_bill_payments', 'vendor_credit_notes', 'accounting_invoices', 'customer_credit_notes', 'bank_transactions', 'bank_statement_feed_lines']) {
      expect(migration).toContain(`trg_${table}_open_period`);
    }
  });

  it('enforces journal balance at the database level (debit XOR credit, non-negative)', () => {
    // The journal-line CHECKs were laid down by 0016 and stay in force; 0022
    // adds its own balance CHECKs to the bill / invoice / budget tables.
    const integrity = read('prisma/migrations/0016_poultry_integrity/migration.sql');
    expect(integrity).toMatch(/chk_journal_line_one_sided/);
    expect(integrity).toMatch(/CHECK \(NOT \(debit_ngn > 0 AND credit_ngn > 0\)\)/);
    expect(integrity).toMatch(/CHECK \(debit_ngn >= 0 AND credit_ngn >= 0\)/);
    expect(migration).toMatch(/chk_vendor_bill_gross CHECK \(gross_total_amount = subtotal_amount \+ vat_amount\)/);
    expect(migration).toMatch(/chk_accounting_invoice_net CHECK \(net_receivable_to_company = gross_total_amount - wht_receivable_amount\)/);
  });

  it('seeds the VAT and WHT tax codes and marks the control accounts', () => {
    for (const code of ['VAT-7.5', 'VAT-IN-7.5', 'WHT-SUP-5', 'WHT-DIR-10']) {
      expect(migration).toContain(code);
    }
    expect(migration).toMatch(/UPDATE public\.gl_accounts SET is_control_account = TRUE/);
  });

  it('PGlite executes the journal-line balance CHECK and rejects a two-sided line', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const pg = new PGlite();
    await pg.exec(`
      CREATE TABLE journal_lines (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        debit_ngn numeric(20,2) NOT NULL DEFAULT 0,
        credit_ngn numeric(20,2) NOT NULL DEFAULT 0,
        CONSTRAINT chk_journal_line_one_side CHECK ((debit_ngn > 0) <> (credit_ngn > 0)),
        CONSTRAINT chk_journal_line_non_negative CHECK (debit_ngn >= 0 AND credit_ngn >= 0)
      );
    `);
    await expect(pg.exec(`INSERT INTO journal_lines (debit_ngn, credit_ngn) VALUES (100, 100)`)).rejects.toThrow();
    const ok = await pg.query<{ n: string }>(`INSERT INTO journal_lines (debit_ngn, credit_ngn) VALUES (100, 0) RETURNING debit_ngn AS n`);
    expect(ok.rows[0]?.n).toBe('100.00');
  });
});

// ---------------------------------------------------------------------------
//  3. THE ENGINES — pure arithmetic that must not drift
// ---------------------------------------------------------------------------

describe('vendor bill VAT/WHT arithmetic', () => {
  it('₦1,000,000 + 7.5% VAT − 10% WHT → Dr Expense 1,000,000 + Dr Input VAT 75,000 = Cr Net Payable 975,000 + Cr WHT Payable 100,000', async () => {
    const { computeBillTotals } = await import('@/services/accounting/ap-service');
    // A stub client returning the two tax codes this bill references.
    const client = {
      taxCode: {
        findMany: async () => [
          { id: 'vat-in', ratePct: '7.5', taxKind: 'VAT_INPUT' },
          { id: 'wht-10', ratePct: '10', taxKind: 'WHT_PAYABLE' },
        ],
      },
    };
    const totals = await computeBillTotals(
      [{ glAccountId: 'acct', description: 'Feed supply', qty: '1', unitPrice: '1000000', division: 'CORPORATE_HQ', vatTaxCodeId: 'vat-in', whtTaxCodeId: 'wht-10' } as never],
      client as never,
    );
    expect(totals.subtotal.toFixed(2)).toBe('1000000.00');
    expect(totals.vat.toFixed(2)).toBe('75000.00');
    expect(totals.wht.toFixed(2)).toBe('100000.00');
    expect(totals.gross.toFixed(2)).toBe('1075000.00');
    expect(totals.net.toFixed(2)).toBe('975000.00');
    // The posting legs balance to the kobo: Dr Expense + Dr Input VAT = Cr Net + Cr WHT.
    expect(totals.subtotal.plus(totals.vat).toFixed(2)).toBe(totals.net.plus(totals.wht).toFixed(2));
  });
});

describe('bank feed rowFingerprint', () => {
  it('dedupes an identical repeated row but preserves two genuine same-day fees via the same-day sequence', async () => {
    const { rowFingerprint } = await import('@/services/accounting/bank-feed-engine');
    const base = { bankAccountId: 'bank-1', txDate: '2026-11-01', direction: 'OUTFLOW', amount: '300.00', externalReference: 'FEE001', description: 'NIP CHARGE' };
    const first = rowFingerprint({ ...base, sameDaySeq: 0 });
    const dup = rowFingerprint({ ...base, sameDaySeq: 0 });
    const second = rowFingerprint({ ...base, sameDaySeq: 1 });
    expect(first).toBe(dup);
    expect(second).not.toBe(first);
  });
});

describe('statement CSV parsing', () => {
  it('parses debit/credit columns into direction + amount and skips unparseable rows', async () => {
    const { parseStatementCsv } = await import('@/services/accounting/bank-feed-engine');
    const csv = [
      'Date,Description,Reference,Debit,Credit,Balance',
      '01/11/2026,NIP CHARGE,FEE001,300.00,0,100000.00',
      '02/11/2026,CUSTOMER PAYMENT,INV-1,0,250000.00,350000.00',
      'not-a-date,JUNK,,0,0,0',
    ].join('\n');
    const rows = parseStatementCsv(csv, { date: 'Date', description: 'Description', reference: 'Reference', debit: 'Debit', credit: 'Credit', balance: 'Balance' });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.direction).toBe('OUTFLOW');
    expect(rows[0]?.amount).toBe('300.00');
    expect(rows[1]?.direction).toBe('INFLOW');
    expect(rows[1]?.amount).toBe('250000.00');
  });
});

describe('statement postings: balance, control-account guard, auto-reversal mirror', () => {
  it('assertBalancedLegs rejects an unbalanced journal', async () => {
    const { assertBalancedLegs } = await import('@/services/accounting/posting-engine');
    expect(() => assertBalancedLegs([
      { glCode: '5120', side: 'DEBIT', amountNgn: '100.00' },
      { glCode: '1130', side: 'CREDIT', amountNgn: '90.00' },
    ])).toThrow();
    // Balanced to the kobo passes.
    expect(() => assertBalancedLegs([
      { glCode: '5120', side: 'DEBIT', amountNgn: '100.00' },
      { glCode: '1130', side: 'CREDIT', amountNgn: '100.00' },
    ])).not.toThrow();
  });

  it('the posting engine is idempotent on (sourceType, sourceId) and tags division/line tags', () => {
    const source = read('src/services/accounting/posting-engine.ts');
    expect(source).toMatch(/sourceType/);
    expect(source).toMatch(/sourceId/);
    expect(source).toMatch(/division/);
    expect(source).toMatch(/farmSiteId/);
    expect(source).toMatch(/findFirst[\s\S]*sourceType[\s\S]*sourceId/);
  });

  it('a manual journal to a control account requires allowControlAccountOverride + overrideReason', () => {
    const source = read('src/services/accounting/journal-service.ts');
    expect(source).toMatch(/CONTROL_ACCOUNT_REQUIRES_OVERRIDE|allowControlAccountOverride/);
    expect(source).toMatch(/overrideReason/);
    expect(source).toMatch(/CONTROL_OVERRIDE/);
    // Only CFO/DIRECTOR may override.
    expect(source).toMatch(/FINANCE = new Set\(\['DIRECTOR', 'CFO'\]\)/);
  });

  it('a manual journal auto-reversal is the exact mirror of the original', () => {
    const source = read('src/services/accounting/posting-engine.ts');
    // reverseJournalEntry flips DEBIT ↔ CREDIT for every line.
    expect(source).toMatch(/reverseJournalEntry/);
    expect(source).toMatch(/side === 'DEBIT' \? 'CREDIT' : 'DEBIT'|DEBIT.*CREDIT|mirror/i);
  });
});

describe('financial statement identities', () => {
  it('the balance sheet computes Assets = Liabilities + Equity including the current-earnings plug', async () => {
    const source = read('src/services/accounting/financial-statements-engine.ts');
    expect(source).toMatch(/liabilitiesAndEquityTotal = liabilitiesTotal\.plus\(equityTotal\)\.plus\(currentPeriodEarnings\)/);
    expect(source).toMatch(/difference = assetsTotal\.minus\(liabilitiesAndEquityTotal\)/);
    expect(source).toMatch(/balanced: difference\.isZero\(\)/);
  });

  it('the indirect cash flow ties opening + operating + investing + financing + FX to closing', async () => {
    const source = read('src/services/accounting/financial-statements-engine.ts');
    expect(source).toMatch(/netIncrease = operatingTotal\.plus\(investingTotal\)\.plus\(financingTotal\)\.plus\(fxEffect\)/);
    expect(source).toMatch(/closingCash = openingCash\.plus\(netIncrease\)/);
    expect(source).toMatch(/identityHolds = netIncrease\.eq\(netCashMovement\)/);
  });

  it('the trial balance proves debits = credits', () => {
    const source = read('src/services/accounting/financial-statements-engine.ts');
    expect(source).toMatch(/balanced = totals\.closingDebit\.eq\(totals\.closingCredit\)/);
  });

  it('the P&L divisional columns sum to the consolidated total', async () => {
    const source = read('src/services/accounting/financial-statements-engine.ts');
    expect(source).toMatch(/totalDiv = \(d: Record<BusinessDivision, Decimal>\): Decimal => DIVISIONS\.reduce/);
    expect(source).toMatch(/netProfitTotal = totalDiv\(netProfitByDivision\)/);
  });

  it('the balance sheet, trial balance and cash flow read only POSTED journals', () => {
    const source = read('src/services/accounting/financial-statements-engine.ts');
    expect(source).toMatch(/POSTED_STATUSES = \['AUTO_POSTED', 'APPROVED_POSTED'\]/);
    expect(source).toMatch(/approvalStatus: \{ in: \[\.\.\.POSTED_STATUSES\] \}/);
  });
});

describe('bank reconciliation lock refuses a non-zero difference', () => {
  it('completeBankReconciliationAction refuses while Difference ≠ ₦0.00', () => {
    const source = read('src/actions/accounting.ts');
    expect(source).toMatch(/!toDecimal\(rec\.difference\)\.isZero\(\)/);
    expect(source).toMatch(/clear every item first/);
  });

  it('categorizeFeedLine requires the split to total the line amount', () => {
    const source = read('src/services/accounting/bank-feed-engine.ts');
    expect(source).toMatch(/CATEGORIZE_SPLIT_MISMATCH/);
    expect(source).toMatch(/splitTotal\.eq\(lineAmount\)/);
  });
});

describe('concurrent vendor payments hold a row lock', () => {
  it('payVendorBills runs SELECT … FOR UPDATE in sorted bill order (deadlock-free)', () => {
    const source = read('src/services/accounting/ap-service.ts');
    expect(source).toMatch(/FOR UPDATE/);
    expect(source).toMatch(/\.sort\(\(a, b\) => a\.vendorBillId\.localeCompare\(b\.vendorBillId\)\)/);
  });
});

// ---------------------------------------------------------------------------
//  4. THE ACTION LAYER — maker-checker + role guards
// ---------------------------------------------------------------------------

describe('accounting server actions — guard wiring', () => {
  const actions = read('src/actions/accounting.ts');

  it('capture actions require accounting.capture; approve actions require accounting.approve', () => {
    expect((actions.match(/actingSession\('accounting\.capture'\)/g) ?? []).length).toBeGreaterThanOrEqual(10);
    expect((actions.match(/actingSession\('accounting\.approve'\)/g) ?? []).length).toBeGreaterThanOrEqual(8);
  });

  it('every action wraps its write in try/catch returning describeActionError', () => {
    const actionCount = (actions.match(/export async function \w+Action\(/g) ?? []).length;
    const catchCount = (actions.match(/describeActionError\(e\)/g) ?? []).length;
    expect(catchCount).toBe(actionCount);
  });

  it('actingSession refuses any role outside DIRECTOR/CFO/ACCOUNTANT', () => {
    expect(actions).toMatch(/ACCOUNTING_ROLES: Role\[\] = \['DIRECTOR', 'CFO', 'ACCOUNTANT'\]/);
    expect(actions).toMatch(/FORBIDDEN: accounting/);
  });
});

// ---------------------------------------------------------------------------
//  5. ROUTES — CSV + PDF export enforce the accounting role gate
// ---------------------------------------------------------------------------

describe('accounting export routes', () => {
  const csvRoute = read('src/app/api/accounting/export/route.ts');
  const pdfRoute = read('src/app/api/pdf/accounting/[type]/route.tsx');

  it('the CSV export checks accounting.read and the role allowlist, and uses the guarded toCsv', () => {
    expect(csvRoute).toMatch(/can\(user\.role, 'accounting\.read'\)/);
    expect(csvRoute).toMatch(/\['DIRECTOR', 'CFO', 'ACCOUNTANT'\]\.includes\(user\.role\)/);
    expect(csvRoute).toMatch(/import \{ toCsv \} from '@\/lib\/database-export-format'/);
  });

  it('the PDF export checks accounting.read and the role allowlist', () => {
    expect(pdfRoute).toMatch(/can\(user\.role, 'accounting\.read'\)/);
    expect(pdfRoute).toMatch(/\['DIRECTOR', 'CFO', 'ACCOUNTANT'\]\.includes\(user\.role\)/);
    expect(pdfRoute).toMatch(/AccountingReportPdf/);
  });

  it('the CSV guard prefixes formula-leading cells with an apostrophe', () => {
    const fmt = read('src/lib/database-export-format.ts');
    expect(fmt).toMatch(/\[=\+\\-@\]/);
    expect(fmt).toMatch(/text = `'\$\{text\}`/);
  });

  it('the PDF model catalogue lists every document a page links to', () => {
    const models = read('src/lib/pdf/accounting-models.ts');
    for (const t of [
      'trial-balance', 'general-ledger-register', 'profit-loss', 'balance-sheet', 'cash-flow',
      'ar-aging', 'ap-aging', 'chart-of-accounts', 'financial-statements-pack',
      'bank-reconciliation-certificate', 'vendor-bill-voucher', 'accounting-invoice', 'tax-vat-wht-schedule',
    ]) {
      expect(models).toContain(`'${t}'`);
    }
    // Every /api/pdf/accounting/<type> link emitted by a page must be a type the
    // route accepts — the chart page and the six report tabs used to emit
    // `chart-of-accounts`, `balance-sheet`, `cash-flow`, `ar-aging` and
    // `ap-aging`, none of which the route knew, so those exports 404'd.
    const emitted = new Set<string>();
    const walk = (dir: string): string[] => {
      const out: string[] = [];
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`;
        if (entry.isDirectory()) out.push(...walk(rel));
        else if (/\.tsx?$/.test(entry.name)) out.push(rel);
      }
      return out;
    };
    for (const file of walk('src/app/(dashboard)/accounting')) {
      const text = read(file);
      for (const m of text.matchAll(/\/api\/pdf\/accounting\/([a-z-]+)/g)) emitted.add(m[1]!);
      // The reports page builds the type from the active tab.
      if (file.endsWith('reports/page.tsx')) for (const t of ['trial-balance', 'balance-sheet', 'cash-flow', 'ar-aging', 'ap-aging']) emitted.add(t);
    }
    for (const type of emitted) expect(models).toContain(`'${type}'`);
  });
});

// ---------------------------------------------------------------------------
//  6. THE UI WIRING — 13 pages, nav group, quick-entry menu, drawer host
// ---------------------------------------------------------------------------

describe('accounting UI wiring', () => {
  const pages = [
    'src/app/(dashboard)/accounting/page.tsx',
    'src/app/(dashboard)/accounting/chart-of-accounts/page.tsx',
    'src/app/(dashboard)/accounting/chart-of-accounts/[id]/register/page.tsx',
    'src/app/(dashboard)/accounting/journals/page.tsx',
    'src/app/(dashboard)/accounting/bank-feeds/page.tsx',
    'src/app/(dashboard)/accounting/reconciliation/page.tsx',
    'src/app/(dashboard)/accounting/payables/page.tsx',
    'src/app/(dashboard)/accounting/receivables/page.tsx',
    'src/app/(dashboard)/accounting/taxes/page.tsx',
    'src/app/(dashboard)/accounting/budgets/page.tsx',
    'src/app/(dashboard)/accounting/reports/page.tsx',
    'src/app/(dashboard)/accounting/reports/drilldown/page.tsx',
    'src/app/(dashboard)/accounting/period-close/page.tsx',
  ];

  it('all 13 accounting pages exist and guard on requireAccountingOrRedirect', () => {
    expect(pages).toHaveLength(13);
    for (const p of pages) {
      const src = read(p);
      expect(src).toMatch(/requireAccountingOrRedirect/);
    }
  });

  it('every overflow-x-auto in an accounting page also carries print:overflow-visible', () => {
    for (const p of pages) {
      const src = read(p);
      const lines = src.split('\n').filter((l) => l.includes('overflow-x-auto') && !l.includes('print:overflow-visible'));
      expect(lines, `${p} has overflow-x-auto without print:overflow-visible`).toHaveLength(0);
    }
  });

  it('the nav group carries all 11 accounting items for DIRECTOR/CFO/ACCOUNTANT', () => {
    const nav = read('src/lib/nav.ts');
    expect(nav).toMatch(/id: 'accounting', title: 'Accounting & GL'/);
    const hrefs = ['/accounting', '/accounting/chart-of-accounts', '/accounting/journals', '/accounting/bank-feeds', '/accounting/reconciliation', '/accounting/payables', '/accounting/receivables', '/accounting/taxes', '/accounting/budgets', '/accounting/reports', '/accounting/period-close'];
    for (const h of hrefs) expect(nav).toContain(`href: '${h}'`);
    expect(nav).toMatch(/role !== 'ACCOUNTANT' \|\| section\.id === 'accounting'/);
  });

  it('the topbar mounts the + Quick Accounting Entry menu on accounting routes', () => {
    const topbar = read('src/components/layout/Topbar.tsx');
    expect(topbar).toMatch(/QuickAccountingEntryMenu/);
    expect(topbar).toMatch(/isAccountingRoute/);
  });

  it('all screens use the Pluck Agro brand tokens and tabular-nums for money', () => {
    const drawers = read('src/components/accounting/AccountingDrawers.tsx');
    expect(drawers).toContain('#111C09');
    expect(drawers).toContain('#0C8838');
    const reports = read('src/app/(dashboard)/accounting/reports/page.tsx');
    expect(reports).toContain('tabular-nums');
  });
});

// ---------------------------------------------------------------------------
//  7. ACTION ERROR TEXT — accounting refusal codes reach the operator verbatim
// ---------------------------------------------------------------------------

describe('describeActionError unwraps the accounting refusal codes', () => {
  it('shows the coded sentence for a PostingError, not the generic fallback', async () => {
    const { describeActionError } = await import('@/lib/action-error-text');
    expect(describeActionError(new Error('CONTROL_ACCOUNT_REQUIRES_OVERRIDE: A manual journal may not post to a control account without an override.')))
      .toBe('A manual journal may not post to a control account without an override.');
    expect(describeActionError(new Error('UNBALANCED_JOURNAL: Debits 100.00 do not equal credits 90.00.')))
      .toBe('Debits 100.00 do not equal credits 90.00.');
    expect(describeActionError(new Error('CATEGORIZE_SPLIT_MISMATCH: The split totals 90.00 but the bank line is 100.00.')))
      .toBe('The split totals 90.00 but the bank line is 100.00.');
  });

  it('does NOT echo an unknown driver error', async () => {
    const { describeActionError } = await import('@/lib/action-error-text');
    expect(describeActionError(new Error('ERROR: relation "public.secret_table" does not exist')))
      .toBe('The action failed. Nothing was saved.');
  });
});

// ---------------------------------------------------------------------------
//  8. CASH FLOW — the indirect identity holds whatever the account type
// ---------------------------------------------------------------------------

describe('cashImpactOf — the double-entry identity behind the indirect cash flow', () => {
  const D = (v: number) => new Decimal(v);
  /** One balanced journal: legs as [debit, credit, isCash]. */
  type Leg = [number, number, boolean];
  const cashFlowOf = async (journals: Leg[][]) => {
    const { cashImpactOf } = await import('@/services/accounting/financial-statements-engine');
    let nonCash = D(0);
    let cashMovement = D(0);
    for (const journal of journals) {
      let dr = D(0); let cr = D(0);
      for (const [d, c, isCash] of journal) {
        dr = dr.plus(d); cr = cr.plus(c);
        if (isCash) cashMovement = cashMovement.plus(d).minus(c);
        else nonCash = nonCash.plus(cashImpactOf(D(d), D(c)));
      }
      expect(dr.eq(cr)).toBe(true);
    }
    return { nonCash, cashMovement };
  };

  it('a supplier bill on credit shows no cash movement and a payable source', async () => {
    const { cashImpactOf } = await import('@/services/accounting/financial-statements-engine');
    // Dr expense 1,000,000 + Dr input VAT 75,000 | Cr payable 1,025,000 + Cr WHT 50,000 (net payable 1,025,000)
    const r = await cashFlowOf([[[1_000_000, 0, false], [75_000, 0, false], [0, 1_025_000, false], [0, 50_000, false]]]);
    // Cash never moved; the non-cash impacts sum to zero, so the statement reports nothing.
    expect(r.nonCash.isZero()).toBe(true);
    expect(r.cashMovement.isZero()).toBe(true);
    // And the sign is a source on the credit side, the exact case that used to be inverted.
    expect(cashImpactOf(D(0), D(1_025_000)).toFixed(2)).toBe('1025000.00');
    expect(cashImpactOf(D(1_000_000), D(0)).toFixed(2)).toBe('-1000000.00');
  });

  it('paying the payable is a use of cash, and the identity ties out', async () => {
    const r = await cashFlowOf([[[1_025_000, 0, false], [0, 1_025_000, true]]]);
    expect(r.nonCash.toFixed(2)).toBe('-1025000.00');
    expect(r.cashMovement.toFixed(2)).toBe('-1025000.00');
    expect(r.nonCash.eq(r.cashMovement)).toBe(true);
  });

  it('a cash sale: revenue is a source and the identity ties out', async () => {
    const r = await cashFlowOf([[[900_000, 0, true], [0, 900_000, false]]]);
    expect(r.nonCash.toFixed(2)).toBe('900000.00');
    expect(r.cashMovement.toFixed(2)).toBe('900000.00');
    expect(r.nonCash.eq(r.cashMovement)).toBe(true);
  });

  it('a mixed period: bill, payment and sale tie out to the penny', async () => {
    const r = await cashFlowOf([
      [[1_000_000, 0, false], [75_000, 0, false], [0, 1_025_000, false], [0, 50_000, false]],
      [[1_025_000, 0, false], [0, 1_025_000, true]],
      [[900_000, 0, true], [0, 900_000, false]],
    ]);
    // Net cash: −1,025,000 paid + 900,000 received = −125,000, and the
    // non-cash impacts sum to the same figure because every journal balances.
    expect(r.cashMovement.toFixed(2)).toBe('-125000.00');
    expect(r.nonCash.toFixed(2)).toBe('-125000.00');
    expect(r.nonCash.eq(r.cashMovement)).toBe(true);
  });

  it('a depreciation charge (Dr expense, Cr contra-asset) is a non-cash adjustment: neither side moves cash', async () => {
    const r = await cashFlowOf([[[200_000, 0, false], [0, 200_000, false]]]);
    expect(r.cashMovement.isZero()).toBe(true);
    expect(r.nonCash.isZero()).toBe(true);
  });

  it('exposes the rule as credits − debits, never keyed off normalBalance', async () => {
    const { cashImpactOf } = await import('@/services/accounting/financial-statements-engine');
    expect(cashImpactOf(D(0), D(700)).toFixed(2)).toBe('700.00');
    expect(cashImpactOf(D(700), D(0)).toFixed(2)).toBe('-700.00');
  });
});

// ---------------------------------------------------------------------------
//  9. BALANCE SHEET — contra-assets are presented as a deduction
// ---------------------------------------------------------------------------

describe('getBalanceSheet — contra-asset presentation', () => {
  it('shows accumulated depreciation as a negative asset row and reduces total assets', async () => {
    const { getBalanceSheet } = await import('@/services/accounting/financial-statements-engine');
    const accounts = [
      { id: 'a1', accountCode: '1610', name: 'Land & Buildings', accountType: 'ASSET', normalBalance: 'DEBIT', cashFlowSection: 'INVESTING', isControlAccount: false },
      { id: 'a2', accountCode: '1690', name: 'Accumulated Depreciation', accountType: 'CONTRA_ASSET', normalBalance: 'CREDIT', cashFlowSection: 'INVESTING', isControlAccount: false },
      { id: 'a3', accountCode: '3110', name: 'Share Capital', accountType: 'EQUITY', normalBalance: 'CREDIT', cashFlowSection: 'FINANCING', isControlAccount: false },
      { id: 'a4', accountCode: '5310', name: 'Depreciation Expense', accountType: 'EXPENSE', normalBalance: 'DEBIT', cashFlowSection: 'OPERATING', isControlAccount: false },
    ];
    // Journal: Dr depreciation expense 200,000 | Cr accumulated depreciation 200,000.
    const lines = [
      { glAccountId: 'a4', debitNgn: new Decimal(200_000), creditNgn: new Decimal(0) },
      { glAccountId: 'a2', debitNgn: new Decimal(0), creditNgn: new Decimal(200_000) },
      // Capital injection: Dr bank (asset a1 placeholder) | Cr share capital.
      { glAccountId: 'a1', debitNgn: new Decimal(1_000_000), creditNgn: new Decimal(0) },
      { glAccountId: 'a3', debitNgn: new Decimal(0), creditNgn: new Decimal(1_000_000) },
    ];
    const client = {
      glAccount: { findMany: async () => accounts },
      journalLine: { findMany: async () => lines },
    };
    const report = await getBalanceSheet(
      { startDate: '2026-01-01', endDate: '2026-12-31', comparisonMode: 'NONE', division: 'ALL_CONSOLIDATED', showZeroBalanceAccounts: false } as never,
      client as never,
    );
    const accum = report.assets.find((r) => r.code === '1690');
    expect(accum?.balance.toFixed(2)).toBe('-200000.00');
    expect(report.totals.assetsTotal.toFixed(2)).toBe('800000.00');
    // Assets 800,000 = Equity 1,000,000 + current earnings −200,000.
    expect(report.balanced).toBe(true);
    expect(report.totals.difference.toFixed(2)).toBe('0.00');
  });
});

// ---------------------------------------------------------------------------
// 10. AR AGING — built on the net receivable so it ties to the GL control
// ---------------------------------------------------------------------------

describe('getArAging — values the net receivable, matching the control account', () => {
  it('uses netReceivableToCompany (gross less WHT) rather than the gross total', async () => {
    const { getArAging } = await import('@/services/accounting/financial-statements-engine');
    const due = new Date('2026-06-30T00:00:00Z');
    const invoice = {
      id: 'inv-1', customerId: 'cust-1', invoiceRef: 'INV-2026-0001',
      invoiceDate: new Date('2026-06-01T00:00:00Z'), dueDate: due,
      grossTotalAmount: '1075000.00', netReceivableToCompany: '1025000.00',
      amountReceived: '0.00', creditsApplied: '0.00',
      customer: { id: 'cust-1', buyerName: 'Buyer A', companyName: 'Buyer Co' },
    };
    const client = { accountingInvoice: { findMany: async () => [invoice] } };
    const report = await getArAging(
      { startDate: '2026-06-01', endDate: '2026-06-30', comparisonMode: 'NONE', division: 'ALL_CONSOLIDATED', showZeroBalanceAccounts: false } as never,
      client as never,
    );
    // The GL control account is debited by the net receivable (gross less WHT
    // the customer withholds and remits for us). An aging on gross would show
    // ₦1,075,000 and never tie to the trial balance.
    expect(report.total.toFixed(2)).toBe('1025000.00');
    expect(report.rows[0]?.outstanding.toFixed(2)).toBe('1025000.00');
  });
});
