import { beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ session: vi.fn(), transaction: vi.fn(), create: vi.fn(), audit: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { $transaction: m.transaction } }));
vi.mock('@/lib/session', () => ({ requireActionSession: m.session }));
vi.mock('@/lib/audit', () => ({ writeAudit: m.audit }));
vi.mock('next/cache', () => ({ revalidatePath: m.revalidate }));
import { createExpenseCategoryAction } from '@/actions/factory';

function form() { const f = new FormData(); f.set('name', 'Factory Fuel'); f.set('costBucket', 'DIRECT_FACTORY'); f.set('description', 'Verified fuel costs'); return f; }

describe('expense category audit transaction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.session.mockResolvedValue({ userId: 'director', role: 'DIRECTOR' });
    m.create.mockResolvedValue({ id: 'id', name: 'Factory Fuel', costBucket: 'DIRECT_FACTORY', description: 'Verified fuel costs' });
    m.audit.mockResolvedValue(undefined);
    m.transaction.mockImplementation(async fn => fn({ expenseCategory: { create: m.create } }));
  });
  it('writes the category and audit using the same transaction client', async () => {
    expect((await createExpenseCategoryAction({}, form())).ok).toBe(true);
    expect(m.session).toHaveBeenCalledWith('master.write');
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ expenseCategory: expect.anything() }), expect.objectContaining({ entityType: 'EXPENSE_CATEGORY', action: 'CREATE' }));
  });
  it('rejects duplicate names and audit failures without disclosing internal errors', async () => {
    m.create.mockRejectedValueOnce(Object.assign(new Error('private'), { code: 'P2002' }));
    expect((await createExpenseCategoryAction({}, form())).error).toMatch(/already exists/);
    m.audit.mockRejectedValueOnce(new Error('private'));
    expect((await createExpenseCategoryAction({}, form())).error).toBe('Category could not be created. No changes were committed.');
    expect(m.revalidate).not.toHaveBeenCalled();
  });
});
