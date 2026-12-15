import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ stock: vi.fn(), cleaning: vi.fn(), po: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({ db: { stockPurchase: { count: mocks.stock }, dailyCleaningLog: { count: mocks.cleaning }, purchaseOrder: { count: mocks.po } } }));
import { getSidebarPendingCounts } from '@/lib/sidebar-pending';

describe('sidebar approval counts', () => {
  beforeEach(() => { vi.clearAllMocks(); mocks.stock.mockResolvedValue(4); mocks.cleaning.mockResolvedValue(2); mocks.po.mockResolvedValue(3); });
  it('queries only links authorized for the user', async () => {
    const result = await getSidebarPendingCounts(['/procurement/stock-purchases/approve']);
    expect(result).toEqual({ '/procurement/stock-purchases/approve': 4 });
    expect(mocks.stock).toHaveBeenCalledOnce();
    expect(mocks.cleaning).not.toHaveBeenCalled();
    expect(mocks.po).not.toHaveBeenCalled();
  });
  it('marks query failures unavailable, never as zero', async () => {
    mocks.cleaning.mockRejectedValueOnce(new Error('database unavailable'));
    const result = await getSidebarPendingCounts(['/inventory/daily-cleaning/approve', '/sales/approve-po']);
    expect(result).toEqual({ '/inventory/daily-cleaning/approve': null, '/sales/approve-po': 3 });
  });
});
