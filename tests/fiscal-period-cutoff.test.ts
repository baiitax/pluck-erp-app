/**
 * ============================================================================
 *  FISCAL PERIOD CUTOFF — migration 0021, its service and its lifecycle
 *  ----------------------------------------------------------------------------
 *  Three layers, each pinned separately:
 *
 *    1. THE DATABASE — the real trigger + exclusion constraint, executed
 *       against an in-process PGlite PostgreSQL (btree_gist contrib) with the
 *       function text lifted verbatim from `0021_fiscal_period_cutoff`.
 *    2. THE SERVICE — `allowedTransitions` / `mayTransition` / `fiscalPeriodPill`
 *       pure rules, plus `transitionFiscalPeriod` and `withSoftClosedOverride`
 *       refusals with a mocked client.
 *    3. THE WIRING — the 14 dated-table triggers exist in the migration, the
 *       Topbar resolves the period from the register, and the pill labels are
 *       in the design system.
 * ============================================================================
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

// --- mocked server deps (imported by the service) --------------------------
const mocks = vi.hoisted(() => ({
  transaction: vi.fn(),
  executeRawUnsafe: vi.fn(),
  queryRaw: vi.fn(),
  findUnique: vi.fn(),
  update: vi.fn(),
  findMany: vi.fn(),
  audit: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({
  db: {
    $transaction: mocks.transaction,
    $queryRaw: mocks.queryRaw,
    fiscalPeriod: { findMany: mocks.findMany, findUnique: mocks.findUnique, update: mocks.update },
  },
}));
vi.mock('@/services/audit-service', () => ({ recordAuditLog: mocks.audit }));

import {
  allowedTransitions,
  FiscalPeriodTransitionError,
  fiscalPeriodPill,
  mayTransition,
  overrideAuditFields,
  transitionFiscalPeriod,
  withSoftClosedOverride,
  type FiscalPeriodRow,
} from '@/services/fiscal-period';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');
const migration = read('prisma/migrations/0021_fiscal_period_cutoff/migration.sql');

// ---------------------------------------------------------------------------
//  1. THE DATABASE — trigger behaviour on a real PostgreSQL
// ---------------------------------------------------------------------------

describe('0021 fiscal period trigger (real PostgreSQL via PGlite)', () => {
  it('seeds the calendar, refuses writes into a closed period, and honours only the soft override', async () => {
    const { PGlite } = await import('@electric-sql/pglite');
    const { btree_gist } = await import('@electric-sql/pglite/contrib/btree_gist');
    const pg = new PGlite({ extensions: { btree_gist } });

    await pg.exec(`
      CREATE EXTENSION IF NOT EXISTS btree_gist;
      CREATE TYPE "FiscalPeriodStatus" AS ENUM ('OPEN','SOFT_CLOSED','HARD_LOCKED');
      CREATE TABLE public.fiscal_periods (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        period_code varchar(10) NOT NULL UNIQUE,
        name varchar(80) NOT NULL,
        fiscal_year integer NOT NULL,
        start_date date NOT NULL,
        end_date date NOT NULL,
        status "FiscalPeriodStatus" NOT NULL DEFAULT 'OPEN',
        soft_closed_by_id uuid, soft_closed_at timestamptz(6),
        hard_locked_by_id uuid, hard_locked_at timestamptz(6),
        closing_notes text, version integer NOT NULL DEFAULT 1,
        CONSTRAINT chk_fiscal_period_bounds CHECK (end_date >= start_date)
      );
      ALTER TABLE public.fiscal_periods
        ADD CONSTRAINT excl_fiscal_periods_no_overlap
        EXCLUDE USING gist (daterange(start_date, end_date, '[]') WITH &&);
      INSERT INTO public.fiscal_periods (period_code, name, fiscal_year, start_date, end_date) VALUES
        ('2026-11','November 2026',2026,'2026-11-01','2026-11-30'),
        ('2026-12','December 2026',2026,'2026-12-01','2026-12-31');
      CREATE TABLE public.journal_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), entry_date date NOT NULL);
    `);

    // The overlap constraint is real: a period that straddles two others fails.
    await expect(
      pg.exec(`INSERT INTO public.fiscal_periods (period_code,name,fiscal_year,start_date,end_date)
               VALUES ('2026-13','Straddle',2026,'2026-12-15','2027-01-10')`),
    ).rejects.toThrow(/excl_fiscal_periods_no_overlap|conflicting key/i);

    // Lift the trigger function verbatim from the migration.
    const fn = migration.match(/CREATE OR REPLACE FUNCTION public\.enforce_open_fiscal_period[\s\S]*?\$\$;/);
    expect(fn, 'enforce_open_fiscal_period must be defined in the migration').not.toBeNull();
    await pg.exec(fn![0]);
    await pg.exec(`
      CREATE TRIGGER trg_journal_entries_open_period
        BEFORE INSERT OR UPDATE ON public.journal_entries
        FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('entry_date','ANY');
    `);
    const insert = (day: string) =>
      pg.exec(`INSERT INTO public.journal_entries (entry_date) VALUES ('${day}')`);

    // OPEN — allowed.
    await expect(insert('2026-12-10')).resolves.toBeDefined();

    // SOFT_CLOSED — refused with the published code...
    await pg.exec(`UPDATE public.fiscal_periods SET status='SOFT_CLOSED' WHERE period_code='2026-12'`);
    await expect(insert('2026-12-11')).rejects.toThrow(/FISCAL_PERIOD_LOCKED/);

    // ...until the DIRECTOR/CFO override is set LOCAL for the transaction.
    await pg.exec(`BEGIN`);
    await pg.exec(`SET LOCAL app.allow_soft_closed_override = 'true'`);
    await insert('2026-12-11');
    await pg.exec(`COMMIT`);

    // HARD_LOCKED — refused even WITH the override.
    await pg.exec(`UPDATE public.fiscal_periods SET status='HARD_LOCKED' WHERE period_code='2026-12'`);
    await pg.exec(`BEGIN`);
    await pg.exec(`SET LOCAL app.allow_soft_closed_override = 'true'`);
    await expect(insert('2026-12-12')).rejects.toThrow(/FISCAL_PERIOD_LOCKED/);
    await pg.exec(`ROLLBACK`);

    // An adjacent OPEN period is unaffected — the trigger resolves by date.
    await expect(insert('2026-11-15')).resolves.toBeDefined();

    // A date outside every period is refused with NOT_OPEN, not silently written.
    await expect(insert('2030-01-01')).rejects.toThrow(/FISCAL_PERIOD_NOT_OPEN/);

    await pg.close();
  }, 60_000);

  it('installs the open-period trigger on the 14 core dated tables', () => {
    const tables = [
      'journal_entries',
      'stock_purchases',
      'daily_cleaning_logs',
      'clean_product_transfers',
      'stock_reconciliations',
      'purchase_orders',
      'customer_payments',
      'dispatches',
      'waste_sales',
      'supplier_advances',
      'expenses',
      'payable_settlements',
      'bank_closing_balances',
      'imprest_transactions',
    ];
    for (const t of tables) {
      expect(migration, `${t} trigger`).toContain(`trg_${t}_open_period`);
    }
    expect(migration).toContain('excl_fiscal_periods_no_overlap');
    expect(migration).toContain('chk_fiscal_period_bounds');
  });
});

// ---------------------------------------------------------------------------
//  2. THE SERVICE — lifecycle rules
// ---------------------------------------------------------------------------

describe('fiscal period lifecycle (audit 3.9)', () => {
  it('is finance-only: only DIRECTOR and CFO may transition', () => {
    expect(mayTransition('DIRECTOR')).toBe(true);
    expect(mayTransition('CFO')).toBe(true);
    for (const r of ['HOD', 'MANAGER', 'SALES', 'FARM_MANAGER', 'ADMIN']) {
      expect(mayTransition(r), r).toBe(false);
      expect(allowedTransitions('OPEN', r)).toEqual([]);
    }
  });

  it('allows forward transitions only, with no direct OPEN → HARD_LOCKED', () => {
    expect(allowedTransitions('OPEN', 'CFO')).toEqual(['SOFT_CLOSED']);
    expect(allowedTransitions('SOFT_CLOSED', 'CFO')).toEqual(['HARD_LOCKED', 'OPEN']);
    expect(allowedTransitions('OPEN', 'CFO')).not.toContain('HARD_LOCKED');
  });

  it('lets a DIRECTOR reopen a HARD_LOCKED period, but never the CFO', () => {
    expect(allowedTransitions('HARD_LOCKED', 'DIRECTOR')).toEqual(['OPEN']);
    expect(allowedTransitions('HARD_LOCKED', 'CFO')).toEqual([]);
  });

  it('refuses a non-finance actor before touching the database', async () => {
    await expect(
      transitionFiscalPeriod({ periodId: 'p', to: 'SOFT_CLOSED', actor: { userId: 'u', role: 'HOD' } }),
    ).rejects.toBeInstanceOf(FiscalPeriodTransitionError);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });

  it('refuses an illegal transition with the published code', async () => {
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({
      $queryRaw: mocks.queryRaw,
      fiscalPeriod: {
        findUnique: vi.fn().mockResolvedValue({ id: 'p', periodCode: '2026-12', status: 'OPEN', version: 1 }),
        update: mocks.update,
      },
    }));
    await expect(
      transitionFiscalPeriod({ periodId: 'p', to: 'HARD_LOCKED', actor: { userId: 'u', role: 'CFO' } }),
    ).rejects.toThrow(/FISCAL_PERIOD_INVALID_TRANSITION/);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('refuses a no-op transition', async () => {
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({
      $queryRaw: mocks.queryRaw,
      fiscalPeriod: {
        findUnique: vi.fn().mockResolvedValue({ id: 'p', periodCode: '2026-12', status: 'OPEN', version: 1 }),
        update: mocks.update,
      },
    }));
    await expect(
      transitionFiscalPeriod({ periodId: 'p', to: 'OPEN', actor: { userId: 'u', role: 'CFO' } }),
    ).rejects.toThrow(/FISCAL_PERIOD_NO_CHANGE/);
  });

  it('locks the period row BEFORE reading it (concurrency-locks invariant)', () => {
    const src = read('src/services/fiscal-period.ts');
    const start = src.indexOf('export async function transitionFiscalPeriod');
    const body = src.slice(start, src.indexOf('\nexport ', start + 1));
    const lockAt = body.indexOf('FOR UPDATE');
    const readAt = body.indexOf('findUnique');
    expect(lockAt).toBeGreaterThan(-1);
    expect(readAt).toBeGreaterThan(lockAt);
  });

  it('writes a PERIOD_<TARGET> audit row inside the same transaction', async () => {
    mocks.audit.mockClear();
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({
      $queryRaw: mocks.queryRaw,
      fiscalPeriod: {
        findUnique: vi.fn().mockResolvedValue({ id: 'p', periodCode: '2026-12', status: 'OPEN', version: 1, softClosedById: null, softClosedAt: null, hardLockedById: null, hardLockedAt: null, closingNotes: null }),
        update: vi.fn().mockResolvedValue({
          id: 'p', periodCode: '2026-12', name: 'December 2026', fiscalYear: 2026,
          startDate: new Date('2026-12-01T00:00:00Z'), endDate: new Date('2026-12-31T00:00:00Z'),
          status: 'SOFT_CLOSED', softClosedById: 'u', softClosedAt: new Date(), softClosedBy: { fullName: 'CFO' },
          hardLockedById: null, hardLockedAt: null, hardLockedBy: null, closingNotes: 'note', version: 2,
        }),
      },
    }));
    const row = await transitionFiscalPeriod({
      periodId: 'p', to: 'SOFT_CLOSED', actor: { userId: 'u', role: 'CFO' }, notes: 'note',
    });
    expect(row.status).toBe('SOFT_CLOSED');
    expect(mocks.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      entityType: 'FISCAL_PERIOD', action: 'PERIOD_SOFT_CLOSED',
    }));
  });

  it('withSoftClosedOverride refuses a non-finance actor and sets SET LOCAL for finance', async () => {
    await expect(
      withSoftClosedOverride({ userId: 'u', role: 'HOD' }, async () => 1),
    ).rejects.toThrow(/FORBIDDEN/);

    mocks.transaction.mockReset();
    mocks.transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn({ $executeRawUnsafe: mocks.executeRawUnsafe }));
    await withSoftClosedOverride({ userId: 'u', role: 'CFO' }, async () => 'ok');
    expect(mocks.executeRawUnsafe).toHaveBeenCalledWith(
      expect.stringMatching(/SET LOCAL app\.allow_soft_closed_override = 'true'/),
    );
    // The override is issued from exactly one call site in the whole codebase.
    expect(read('src/services/fiscal-period.ts').match(/SET LOCAL app\.allow_soft_closed_override/g)?.length).toBe(1);
    expect(mocks.executeRawUnsafe.mock.calls.filter((c) => String(c[0]).includes('allow_soft_closed_override')).length).toBe(1);
  });

  it('builds attributable override audit fields', () => {
    expect(overrideAuditFields('2026-12', 'accrual correction')).toEqual({
      softClosedOverride: true, fiscalPeriod: '2026-12', overrideReason: 'accrual correction',
    });
  });

  it('maps the register status to the Topbar pill', () => {
    const base: FiscalPeriodRow = {
      id: 'p', periodCode: '2026-12', name: 'December 2026', fiscalYear: 2026,
      startDate: '2026-12-01', endDate: '2026-12-31', status: 'OPEN',
      softClosedAt: null, softClosedById: null, softClosedByName: null,
      hardLockedAt: null, hardLockedById: null, hardLockedByName: null,
      closingNotes: null, version: 1,
    };
    expect(fiscalPeriodPill(null)).toBeNull();
    expect(fiscalPeriodPill(base)).toMatchObject({ status: 'OPEN', label: 'Period OPEN · 2026-12' });
    expect(fiscalPeriodPill({ ...base, status: 'SOFT_CLOSED' })).toMatchObject({ status: 'CLOSED', label: 'Period SOFT-CLOSED · 2026-12' });
    expect(fiscalPeriodPill({ ...base, status: 'HARD_LOCKED' })).toMatchObject({ status: 'CLOSED', label: 'Period HARD-LOCKED · 2026-12' });
  });
});

// ---------------------------------------------------------------------------
//  3. THE WIRING
// ---------------------------------------------------------------------------

describe('fiscal period wiring', () => {
  it('the Topbar reads the period from the register, not only the date window', () => {
    const layout = read('src/app/(dashboard)/layout.tsx');
    expect(layout).toMatch(/currentFiscalPeriod|fiscalPeriodPill/);
  });

  it('the close register page exists and is finance-only', () => {
    expect(read('src/app/(dashboard)/finance/periods/page.tsx')).toContain('listFiscalPeriods');
    expect(read('src/lib/route-access.ts')).toMatch(/\/finance\/periods/);
  });

  it('the nav carries Fiscal Periods for the finance roles', () => {
    const nav = read('src/lib/nav.ts');
    expect(nav).toContain('/finance/periods');
    expect(nav).toContain('Fiscal Periods');
  });

  it('Pill knows the two closed states with distinct tones', () => {
    const pill = read('src/components/ui/Pill.tsx');
    expect(pill).toMatch(/SOFT_CLOSED[\s\S]*Soft Closed/);
    expect(pill).toMatch(/HARD_LOCKED[\s\S]*Hard Locked/);
  });

  it('the period codes are in the known-code allowlist so they never echo raw SQL', () => {
    const src = read('src/lib/action-error-text.ts');
    expect(src).toContain('FISCAL_PERIOD_LOCKED');
    expect(src).toContain('FISCAL_PERIOD_NOT_OPEN');
  });
});
