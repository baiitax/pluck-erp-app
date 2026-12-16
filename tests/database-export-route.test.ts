import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), writeAudit: vi.fn(), findMany: vi.fn(), transaction: vi.fn(), privileges: vi.fn() }));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/db-privilege-probe', () => ({ checkPublicPrivileges: mocks.privileges }));
vi.mock('@/lib/audit', () => ({ writeAudit: mocks.writeAudit }));
vi.mock('@/lib/db', () => ({ db: { $transaction: mocks.transaction } }));
import { POST } from '@/app/api/director/database-export/route';

function request(body = 'dataset=products&format=json', origin = 'https://erp.example') {
  return new Request('https://erp.example/api/director/database-export', { method: 'POST', headers: { host: 'erp.example', origin, 'content-type': 'application/x-www-form-urlencoded' }, body });
}

describe('director database export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.privileges.mockResolvedValue({ anonLockedDown: true, viewsExposed: false, checkedAt: new Date().toISOString() });
    mocks.getCurrentUser.mockResolvedValue({ userId: 'director-id', role: 'DIRECTOR', mustChangePassword: false });
    mocks.findMany.mockResolvedValue([{ id: '1', name: 'Example', price: '100.00' }]);
    mocks.writeAudit.mockResolvedValue(undefined);
    mocks.transaction.mockImplementation(async (fn) => fn({ product: { findMany: mocks.findMany } }));
  });
  it('fails closed while the anon privilege lockdown is not in force', async () => {
    mocks.privileges.mockResolvedValueOnce({ anonLockedDown: false, viewsExposed: false, checkedAt: new Date().toISOString() });
    expect((await POST(request())).status).toBe(503);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it('blocks cross-origin requests before session access', async () => {
    expect((await POST(request(undefined, 'https://evil.example'))).status).toBe(403);
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });
  it('blocks unauthenticated, non-director and password-rotation accounts', async () => {
    mocks.getCurrentUser.mockResolvedValueOnce(null).mockResolvedValueOnce({ role: 'CFO' }).mockResolvedValueOnce({ role: 'DIRECTOR', mustChangePassword: true });
    expect((await POST(request())).status).toBe(401);
    expect((await POST(request())).status).toBe(403);
    expect((await POST(request())).status).toBe(403);
    expect(mocks.transaction).not.toHaveBeenCalled();
  });
  it('creates a restricted JSON download and records its audit event', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toMatchObject({ dataset: 'products', rowCount: 1, rows: [{ price: '100.00' }] });
    expect(mocks.writeAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'DATA_EXPORT_GENERATED', actorId: 'director-id' }));
  });
  it('refuses to issue a download when auditing fails', async () => {
    mocks.writeAudit.mockRejectedValue(new Error('unavailable'));
    expect((await POST(request())).status).toBe(500);
  });
  it('rejects non-allowlisted datasets and oversized exports', async () => {
    expect((await POST(request('dataset=users&format=json'))).status).toBe(400);
    mocks.findMany.mockResolvedValue(Array.from({ length: 10001 }, () => ({ id: 'x' })));
    expect((await POST(request())).status).toBe(413);
    expect(mocks.writeAudit).not.toHaveBeenCalled();
  });
});
