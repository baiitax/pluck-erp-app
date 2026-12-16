import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Per-section fail-safe: one engine failing must degrade that section only.
 *
 * Before this, `getControlCenterData` awaited every engine in one `Promise.all`,
 * so a single rejection (a bank account with no statement before the reporting
 * date) took all twelve sections down — MAIN_SEASON 2025 rendered nothing.
 */
const m = vi.hoisted(() => ({
  valuation: vi.fn(),
  inventory: vi.fn(),
  costing: vi.fn(),
  receivables: vi.fn(),
  payables: vi.fn(),
  suppliers: vi.fn(),
  raw: vi.fn(),
}));

vi.mock('@/lib/db', () => ({ db: { $queryRawUnsafe: m.raw } }));
vi.mock('@/lib/db-resilience', () => ({
  isTransientDbError: () => false,
  withReadRetry: async (fn: () => Promise<unknown>) => fn(),
}));
vi.mock('@/services/fx-engine', () => ({
  getClosingFxRate: vi.fn().mockResolvedValue({ rateNgnPerUsd: '1387', effectiveDate: new Date('2026-04-18') }),
  getPeriodAverageFxRate: vi.fn().mockResolvedValue('1392.42'),
}));
vi.mock('@/services/valuation-engine', () => ({ getValuationPayload: m.valuation }));
vi.mock('@/services/inventory-engine', () => ({ getInventoryPosition: m.inventory }));
vi.mock('@/services/costing-engine', () => ({ getPeriodCosting: m.costing }));
vi.mock('@/services/receivables-payables-engine', () => ({
  getReceivables: m.receivables,
  getCorporatePayablesPosition: m.payables,
}));
vi.mock('@/services/supplier-ledger-engine', () => ({ getSupplierPositions: m.suppliers }));

import { getControlCenterData } from '@/lib/queries/control-center';

import { Decimal } from 'decimal.js';

const d = (n: number | string = 0) => new Decimal(n);

const okValuation = (revenue = '1000') => ({
  period: { start: new Date(), end: new Date(), reportingDate: new Date(), season: 'MAIN_SEASON', label: 'x' },
  fx: { closing: d(1387), average: d(1392.42), closingDate: '2026-04-18' },
  balanceSheet: {
    bankBalances: [], bankBalancesNgn: d(), tradeReceivablesNgn: d(), receivablesUsd: d(), receivablesNgn: d(),
    inventories: { rawKg: d(), cleanKg: d(), wasteKg: d(), rawValueNgn: d(), cleanValueNgn: d(), wasteValueNgn: d(), totalNgn: d() },
    supplierAdvancesNgn: d(), investmentsNgn: d(), fixedAssetsNgn: d(), totalAssetsNgn: d(),
    corporatePayablesNgn: d(), corporatePayablesOverdueNgn: d(), corporatePayablesMaturing30Ngn: d(),
    tradeCreditorsNgn: d(), totalPayablesNgn: d(), netWorkingCapitalNgn: d(),
  },
  valuation: { enterpriseValueNgn: d(), totalAssetsNgn: d(), totalLiabilitiesNgn: d(), fixedAssetsNgn: d(), inventoriesNgn: d(), supplierCreditNgn: d(), bankBalancesNgn: d(), receivablesNgn: d(), investmentsNgn: d(), corporatePayablesNgn: d(), tradeCreditorsNgn: d() },
  bridge: [],
  bridgeCheck: { totalAssetsNgn: d(), totalPayablesNgn: d(), enterpriseValueNgn: d(), residualNgn: d(), bridgeGapNgn: d(), ties: true },
  incomeStatement: {
    revenueNgn: d(revenue), exportRevenueNgn: d(revenue), revenueSupported: true, unsupportedRevenueAmount: d(),
    wasteRevenueNgn: d(), netExportRevenueNgn: d(revenue), cogsNgn: d(), cogsRawNgn: d(), cogsConversionNgn: d(),
    cogsWasteNrvCreditNgn: d(), grossProfitNgn: d(), exportLogisticsNgn: d(), adminOverheadNgn: d(),
    depreciationNgn: d(), stockWriteOffNgn: d(), directorDrawNgn: d(), operatingProfitNgn: d(), netProfitNgn: d(),
  },
  monthly: [], aging: [], inventoryExceptions: [], exceptions: [],
});

const okReceivables = {
  asOf: new Date(), closingFxNgnPerUsd: d(), openReceivables: [], totalNgn: d(),
  totalByCurrency: { NGN: d(), USD: d() }, aging: [], poPipeline: [], pipelineTotalNgn: d(), exceptions: [],
};
const okPayables = { asOf: new Date(), positions: [], currentPayablesNgn: d(), overduePayablesNgn: d(), maturing30DaysNgn: d(), totalOutstandingNgn: d(), exceptions: [] };
const okSuppliers = { suppliers: [], totals: { prepaidAdvanceNgn: d(), tradeCreditorNgn: d(), totalDeliveredNgn: d(), totalAdvancesNetNgn: d() } };
const okPosition = {
  periodStart: new Date(), periodEnd: new Date(), products: [],
  totals: { rawOpeningKg: d(), rawClosingKg: d(), cleanOpeningKg: d(), cleanClosingKg: d(), wasteOpeningKg: d(), wasteClosingKg: d() },
  exceptions: [],
};
const okCosting = {
  periodStart: new Date(), periodEnd: new Date(), directFactoryPoolNgn: d(), totalRawConsumedKg: d(),
  totalCleanGeneratedKg: d(), totalDispatchedKg: d(), totalCogsNgn: d(), inventoryWriteOffNgn: d(),
  writeOffLines: [], unpostedWriteOffNgn: d(), postedWriteOffNgn: d(), postedWriteOffRefs: [],
  unlinkedDispatchKg: d(), unsupportedRevenueAmount: d(), unlinkedPoMonths: [], unsupportedPoMonths: [],
  products: [], exceptions: [],
};

describe('control center per-section fail-safe', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.valuation.mockResolvedValue(okValuation());
    m.inventory.mockResolvedValue(okPosition);
    m.costing.mockResolvedValue(okCosting);
    m.receivables.mockResolvedValue(okReceivables);
    m.payables.mockResolvedValue(okPayables);
    m.suppliers.mockResolvedValue(okSuppliers);
    m.raw.mockResolvedValue([]);
  });

  it('renders the page when every engine succeeds', async () => {
    const data = await getControlCenterData('MAIN_SEASON', 2026);
    expect(data.degraded).toBe(false);
    expect(data.summary.gaps).toEqual([]);
    expect(data.exceptions.some((e) => e.code === 'SECTION_UNAVAILABLE')).toBe(false);
  });

  it('degrades only the failed section and keeps the rest of the payload', async () => {
    m.suppliers.mockRejectedValueOnce(new Error('column suppliers.name does not exist'));
    const data = await getControlCenterData('MAIN_SEASON', 2026);
    expect(data.degraded).toBe(true);
    const gap = data.summary.gaps.find((g) => g.section === 'suppliers');
    expect(gap).toBeTruthy();
    expect(gap!.source).toBe('supplier-ledger-engine');
    // Never the raw driver message — it can carry connection details.
    expect(gap!.detail).not.toMatch(/suppliers\.name/);
    // The valuation section still loaded and still reported its revenue.
    expect(data.incomeStatement.netExportRevenueNgn).toBe('1000.00');
    // And the gap is visible on the exception grid, not only on the card.
    expect(data.exceptions.some((e) => e.code === 'SECTION_UNAVAILABLE')).toBe(true);
  });

  it('falls back to an empty receivables ledger rather than zeros that look real', async () => {
    m.receivables.mockRejectedValueOnce(new Error('boom'));
    const data = await getControlCenterData('MAIN_SEASON', 2026);
    expect(data.summary.gaps.some((g) => g.section === 'receivables')).toBe(true);
    expect(data.customers).toEqual([]);
  });

  it('does not let a prior-period failure poison the current period', async () => {
    // First call = current period (succeeds), second = prior period (fails).
    m.valuation.mockResolvedValueOnce(okValuation('500')).mockRejectedValueOnce(new Error('prior unavailable'));
    const data = await getControlCenterData('MAIN_SEASON', 2026);
    expect(data.priorPeriod.unavailable).toBe(true);
    expect(data.priorPeriod.unavailableReason).toBeTruthy();
    // The current period is intact and not marked degraded by the prior period.
    expect(data.degraded).toBe(false);
    expect(data.incomeStatement.netExportRevenueNgn).toBe('500.00');
  });

  it('sorts exceptions worst-first and counts them by severity in the summary', async () => {
    const v = okValuation();
    (v as { exceptions: unknown[] }).exceptions = [
      { code: 'STALE_CLOSING_FX', severity: 'MEDIUM', message: 'm' },
      { code: 'BOOKS_RESET', severity: 'CRITICAL', message: 'c' },
      { code: 'OPENING_NEGATIVE', severity: 'HIGH', message: 'h' },
    ];
    m.valuation.mockResolvedValueOnce(v);
    const data = await getControlCenterData('MAIN_SEASON', 2026);
    expect(data.exceptions[0]!.code).toBe('BOOKS_RESET');
    expect(data.exceptions[1]!.severity).toBe('DANGER');
    expect(data.summary.severity.danger).toBe(2);
    expect(data.summary.severity.warning).toBeGreaterThanOrEqual(1);
    expect(data.summary.top.length).toBeLessThanOrEqual(3);
    expect(data.summary.hasCritical).toBe(true);
  });
});
