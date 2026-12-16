import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(), findUnique: vi.fn(), verifyPassword: vi.fn(), backupConfigured: vi.fn(), createDatabaseBackup: vi.fn(),
  writeAudit: vi.fn(), transaction: vi.fn(), queryRaw: vi.fn(), executeRaw: vi.fn(), failureCount: vi.fn(), directConnect: vi.fn(), directQuery: vi.fn(), directEnd: vi.fn(), directConfig: vi.fn(),
  privileges: vi.fn(),
}));
vi.mock('@/lib/db-privilege-probe', () => ({ checkPublicPrivileges: mocks.privileges }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/auth', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/password', () => ({ verifyPassword: mocks.verifyPassword }));
vi.mock('@/lib/audit', () => ({ writeAudit: mocks.writeAudit }));
vi.mock('@/lib/database-backup', () => ({ backupConfigured: mocks.backupConfigured, createDatabaseBackup: mocks.createDatabaseBackup, directDatabaseUrl: () => process.env.DIRECT_DATABASE_URL }));
vi.mock('@/lib/db', () => ({ db: { user: { findUnique: mocks.findUnique }, $transaction: mocks.transaction, $queryRaw: mocks.queryRaw } }));
vi.mock('pg', () => ({ Client: class { constructor(config: unknown) { mocks.directConfig(config); } connect = mocks.directConnect; query = mocks.directQuery; end = mocks.directEnd; } }));
import { POST } from '@/app/api/director/database-backup/route';

function request(origin = 'https://erp.example') {
  return new Request('https://erp.example/api/director/database-backup', { method: 'POST', headers: { host: 'erp.example', origin, 'content-type': 'application/x-www-form-urlencoded' }, body: 'password=example-password' });
}

describe('director database backup endpoint', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('DIRECT_DATABASE_URL', 'postgresql://example.test/postgres?sslmode=require');
    mocks.privileges.mockResolvedValue({ anonLockedDown: true, viewsExposed: false, checkedAt: new Date().toISOString() });
    mocks.getCurrentUser.mockResolvedValue({ userId: 'u1', role: 'DIRECTOR', mustChangePassword: false });
    mocks.findUnique.mockResolvedValue({ passwordHash: 'stored-hash' });
    mocks.verifyPassword.mockResolvedValue(true);
    mocks.backupConfigured.mockReturnValue(true);
    mocks.queryRaw.mockResolvedValue([{ name: 'postgres' }]);
    mocks.directConnect.mockResolvedValue(undefined);
    mocks.directQuery.mockResolvedValue({ rows: [{ name: 'postgres', password_hash: 'stored-hash' }] });
    mocks.directEnd.mockResolvedValue(undefined);
    mocks.createDatabaseBackup.mockResolvedValue(Buffer.from('test dump'));
    mocks.writeAudit.mockResolvedValue(undefined);
    mocks.executeRaw.mockResolvedValue(0);
    mocks.failureCount.mockResolvedValue(0);
    mocks.transaction.mockImplementation(async fn => fn({ $queryRaw: mocks.executeRaw, auditLog: { count: mocks.failureCount }, user: { findUnique: mocks.findUnique } }));
  });
  it('blocks cross-origin, unauthenticated and non-director requests', async () => {
    expect((await POST(request('https://evil.example'))).status).toBe(403);
    mocks.getCurrentUser.mockResolvedValueOnce(null).mockResolvedValueOnce({ role: 'CFO' }).mockResolvedValueOnce({ role: 'DIRECTOR', mustChangePassword: true });
    expect((await POST(request())).status).toBe(401);
    expect((await POST(request())).status).toBe(403);
    expect((await POST(request())).status).toBe(403);
    expect(mocks.createDatabaseBackup).not.toHaveBeenCalled();
  });
  it('fails closed if not configured or password is wrong', async () => {
    mocks.backupConfigured.mockReturnValueOnce(false);
    expect((await POST(request())).status).toBe(503);
    mocks.verifyPassword.mockResolvedValueOnce(false);
    expect((await POST(request())).status).toBe(403);
    expect(mocks.createDatabaseBackup).not.toHaveBeenCalled();
  });
  it('limits repeated password failures across instances', async () => {
    mocks.failureCount.mockResolvedValueOnce(5);
    expect((await POST(request())).status).toBe(429);
    expect(mocks.verifyPassword).not.toHaveBeenCalled();
    expect(mocks.createDatabaseBackup).not.toHaveBeenCalled();
  });
  it('fails closed when direct database identity differs', async () => {
    mocks.directQuery.mockResolvedValueOnce({ rows: [{ name: 'other', password_hash: 'stored-hash' }] });
    expect((await POST(request())).status).toBe(503);
    expect(mocks.createDatabaseBackup).not.toHaveBeenCalled();
  });
  it('returns a private archive only after logging its checksum', async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.directConfig).toHaveBeenCalledWith(expect.objectContaining({ connectionString: 'postgresql://example.test/postgres?sslmode=verify-full' }));
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('x-backup-sha256')).toMatch(/^[a-f0-9]{64}$/);
    expect(await response.text()).toBe('test dump');
    expect(mocks.writeAudit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: 'DATABASE_BACKUP_GENERATED' }));
  });
  it('withholds the backup if dump or audit fails', async () => {
    mocks.createDatabaseBackup.mockRejectedValueOnce(new Error('database details'));
    const failed = await POST(request());
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain('database details');
    mocks.writeAudit.mockRejectedValueOnce(new Error('audit down'));
    expect((await POST(request())).status).toBe(503);
  });
});
