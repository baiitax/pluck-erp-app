import { beforeEach, describe, expect, it, vi } from 'vitest';
const count = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db', () => ({ db: { stockCount: { count } } }));
import { operationsBalanceVisibility } from '@/services/operations-blind-count';

describe('operations blind-count visibility', () => {
  beforeEach(() => { count.mockReset(); });
  it('hides balances from floor staff for unfinished counts', async () => {
    count.mockResolvedValue(1);
    expect(await operationsBalanceVisibility('OPERATIONS_STAFF')).toBe('blind');
    expect(count).toHaveBeenCalledWith({ where: { status: { in: ['DRAFT', 'COUNTED', 'SUBMITTED'] } } });
  });
  it('fails closed on database errors', async () => {
    count.mockRejectedValue(new Error('unavailable'));
    expect(await operationsBalanceVisibility('OPERATIONS_STAFF')).toBe('unavailable');
  });
  it('permits supervisors without consulting count state', async () => {
    expect(await operationsBalanceVisibility('HOD')).toBe('visible');
    expect(count).not.toHaveBeenCalled();
  });
  it('permits floor balances if no count is open', async () => {
    count.mockResolvedValue(0);
    expect(await operationsBalanceVisibility('OPERATIONS_STAFF')).toBe('visible');
  });
});
