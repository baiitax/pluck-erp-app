import { describe, expect, it, vi, beforeEach } from 'vitest';
const mock = vi.hoisted(() => ({ purchases: vi.fn(), cleaning: vi.fn(), stock: vi.fn(), expense: vi.fn(), tickets: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({ db: { stockPurchase: { aggregate: mock.purchases }, dailyCleaningLog: { aggregate: mock.cleaning }, stockCount: { count: mock.stock }, expense: { aggregate: mock.expense }, approvalTicket: { count: mock.tickets } } }));
import { getExecutiveActions } from '@/services/executive-actions';

describe('executive action queue', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mock.purchases.mockResolvedValue({ _count: { _all: 2 }, _sum: { totalNgn: '125.50', qtyKg: '50.125' } });
    mock.cleaning.mockResolvedValue({ _count: { _all: 1 }, _sum: { rawUsedKg: '12.500' } });
    mock.stock.mockResolvedValue(3);
    mock.expense.mockResolvedValue({ _count: { _all: 0 }, _sum: { amountNgn: null } });
    mock.tickets.mockResolvedValue(4);
  });
  it('serializes actual counts and decimal exposures', async () => {
    const actions = await getExecutiveActions();
    expect(actions[0]).toMatchObject({ count: 2, exposureNgn: '125.50', exposureKg: '50.125' });
    expect(actions[3]).toMatchObject({ count: 0, exposureNgn: '0' });
    expect(actions[4]?.count).toBe(4);
    expect(mock.cleaning).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'SUBMITTED' } }));
  });
  it('marks a failed source unavailable without suppressing other queues', async () => {
    mock.stock.mockRejectedValue(new Error('connection error'));
    const actions = await getExecutiveActions();
    expect(actions[2]).toMatchObject({ count: null, exposureNgn: null, exposureKg: null });
    expect(actions[0]?.count).toBe(2);
  });
  it('does not replace a missing sum on nonempty data with zero', async () => {
    mock.expense.mockResolvedValue({ _count: { _all: 1 }, _sum: { amountNgn: null } });
    expect((await getExecutiveActions())[3]?.exposureNgn).toBeNull();
  });
});
