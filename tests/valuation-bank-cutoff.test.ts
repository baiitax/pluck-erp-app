import { describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ banks: vi.fn(), costing: vi.fn(), suppliers: vi.fn(), receivables: vi.fn(), payables: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { bankAccount: { findMany: m.banks }, fixedAsset: { aggregate: vi.fn().mockResolvedValue({}) }, investment: { findMany: vi.fn().mockResolvedValue([]) }, stockReconciliation: { count: vi.fn().mockResolvedValue(0) } } }));
vi.mock('@/services/fx-engine', () => ({ getClosingFxRate: vi.fn().mockResolvedValue({ rateNgnPerUsd: '1500' }), getPeriodAverageFxRate: vi.fn().mockResolvedValue('1500') }));
vi.mock('@/services/costing-engine', () => ({ getPeriodCosting: m.costing }));
vi.mock('@/services/supplier-ledger-engine', () => ({ getSupplierPositions: m.suppliers }));
vi.mock('@/services/receivables-payables-engine', () => ({ getReceivables: m.receivables, getCorporatePayablesPosition: m.payables }));
import { getValuationPayload } from '@/services/valuation-engine';

describe('valuation bank historical cutoff', () => {
  it('selects the latest bank checkpoint on or before the reporting date, without a lower bound', async () => {
    m.banks.mockResolvedValue([]); m.costing.mockRejectedValue(new Error('stop after queries'));
    m.suppliers.mockResolvedValue({}); m.receivables.mockResolvedValue({}); m.payables.mockResolvedValue({});
    await expect(getValuationPayload(new Date('2025-11-01T00:00:00Z'), new Date('2026-07-01T00:00:00Z'), new Date('2026-06-30T00:00:00Z'))).rejects.toThrow('stop after queries');
    expect(m.suppliers).toHaveBeenCalledWith(new Date('2026-06-30T00:00:00Z'));
    expect(m.banks).toHaveBeenCalledWith(expect.objectContaining({ select: expect.objectContaining({ closingBalances: { where: { weekEnding: { lte: new Date('2026-06-30T00:00:00Z') } }, orderBy: { weekEnding: 'desc' }, take: 1, select: { closingBalance: true } } }) }));
  });
  it('fails rather than valuing an account without a historical closing at zero', async () => {
    m.banks.mockResolvedValue([{ id: 'bank', bankName: 'Example', currency: 'NGN', closingBalances: [] }]);
    m.costing.mockResolvedValue({}); m.suppliers.mockResolvedValue({}); m.receivables.mockResolvedValue({}); m.payables.mockResolvedValue({});
    await expect(getValuationPayload(new Date('2025-11-01T00:00:00Z'), new Date('2026-07-01T00:00:00Z'), new Date('2026-06-30T00:00:00Z'))).rejects.toThrow('no closing balance');
  });
});
