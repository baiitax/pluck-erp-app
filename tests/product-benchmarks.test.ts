import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ session: vi.fn(), transaction: vi.fn(), lock: vi.fn(), product: vi.fn(), find: vi.fn(), duplicate: vi.fn(), create: vi.fn(), update: vi.fn(), audit: vi.fn(), revalidate: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { $transaction: m.transaction } }));
vi.mock('@/lib/session', () => ({ requireActionSession: m.session }));
vi.mock('@/services/audit-service', () => ({ recordAuditLog: m.audit }));
vi.mock('next/cache', () => ({ revalidatePath: m.revalidate }));
import { saveProductBenchmarkAction } from '@/actions/product-benchmarks';

const productId = 'd2fd5e8f-084a-4ce3-9d30-0b3f55ca12de';
const priceId = 'b2fd5e8f-084a-4ce3-9d30-0b3f55ca12de';
function form(overrides: Record<string, string> = {}) {
  const f = new FormData();
  for (const [key, value] of Object.entries({ productId, priceId: '', currency: 'NGN', pricePerKg: '123.1234', effectiveDate: '2026-12-01', sourceNote: 'Market bulletin', ...overrides })) f.set(key, value);
  return f;
}

describe('product benchmark actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.session.mockResolvedValue({ role: 'CFO', userId: 'cfo' });
    m.product.mockResolvedValue({ id: productId, isActive: true });
    m.find.mockResolvedValue(null); m.duplicate.mockResolvedValue(null);
    m.lock.mockResolvedValue([]); m.audit.mockResolvedValue({ id: 'audit' });
    m.create.mockImplementation(async ({ data }) => ({ id: priceId, ...data }));
    m.update.mockImplementation(async ({ data }) => ({ id: priceId, productId, ...data }));
    m.transaction.mockImplementation(async (fn) => fn({ $queryRaw: m.lock, product: { findUnique: m.product }, productCleanPrice: { findUnique: m.find, findFirst: m.duplicate, create: m.create, update: m.update } }));
  });
  it('only permits finance roles and validates before touching the database', async () => {
    m.session.mockResolvedValueOnce({ role: 'HOD', userId: 'hod' });
    expect((await saveProductBenchmarkAction({}, form())).error).toMatch(/Only the CFO or Director/);
    expect((await saveProductBenchmarkAction({}, form({ pricePerKg: '1.00001' }))).error).toBeTruthy();
    expect((await saveProductBenchmarkAction({}, form({ effectiveDate: '2026-02-30' }))).error).toBeTruthy();
    expect(m.transaction).not.toHaveBeenCalled();
  });
  it('creates a price with product lock and transactional audit, retaining decimal precision', async () => {
    expect((await saveProductBenchmarkAction({}, form())).ok).toBe(true);
    expect(m.lock).toHaveBeenCalledOnce();
    expect(m.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ pricePerKg: '123.1234' }) }));
    expect(m.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ entityType: 'PRODUCT_CLEAN_PRICE', action: 'CREATE' }));
  });
  it('requires an edit reason and records full before and after', async () => {
    expect((await saveProductBenchmarkAction({}, form({ priceId }))).error).toMatch(/explanation/);
    const before = { id: priceId, productId, pricePerKg: '10.0000' };
    m.find.mockResolvedValue(before);
    expect((await saveProductBenchmarkAction({}, form({ priceId, changeReason: 'Corrected source' }))).ok).toBe(true);
    expect(m.audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'UPDATE', before, after: expect.objectContaining({ changeReason: 'Corrected source' }) }));
  });
  it('rejects duplicates, inactive products and mismatched records', async () => {
    m.duplicate.mockResolvedValueOnce({ id: priceId });
    expect((await saveProductBenchmarkAction({}, form())).error).toMatch(/already exists/);
    m.product.mockResolvedValueOnce({ id: productId, isActive: false });
    expect((await saveProductBenchmarkAction({}, form())).error).toMatch(/active product/);
    m.find.mockResolvedValueOnce({ id: priceId, productId: 'different' });
    expect((await saveProductBenchmarkAction({}, form({ priceId, changeReason: 'Correction' }))).error).toMatch(/not found/);
    expect(m.create).not.toHaveBeenCalled(); expect(m.update).not.toHaveBeenCalled();
  });
  it('fails closed when the audit cannot be written', async () => {
    m.audit.mockRejectedValueOnce(new Error('sensitive internal detail'));
    const result = await saveProductBenchmarkAction({}, form());
    expect(result.error).toBe('The benchmark could not be saved. No changes were committed.');
    expect(m.revalidate).not.toHaveBeenCalled();
  });
});
