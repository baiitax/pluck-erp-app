import { createHash, timingSafeEqual } from 'node:crypto';
import { Client } from 'pg';
import { getCurrentUser } from '@/lib/auth';
import { db } from '@/lib/db';
import { verifyPassword } from '@/lib/password';
import { writeAudit } from '@/lib/audit';
import { backupConfigured, createDatabaseBackup, directDatabaseUrl } from '@/lib/database-backup';
import { explicitPgTlsMode } from '@/lib/database-url';
import { sameOrigin } from '@/lib/request-origin';
import { checkPublicPrivileges } from '@/lib/db-privilege-probe';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';


/** Check basic runtime/direct identity before allowing a sensitive backup.
 * Matching names and user rows do not prove two databases are the same: the
 * deployment owner must separately configure the verified direct endpoint. */
async function directMatchesRuntime(userId: string, hash: string): Promise<boolean> {
  const runtime = await db.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  const directUrl = directDatabaseUrl();
  if (!directUrl) return false;
  const direct = new Client({ connectionString: explicitPgTlsMode(directUrl), connectionTimeoutMillis: 8_000 });
  try {
    await direct.connect();
    const result = await direct.query<{ name: string; password_hash: string }>(
      'SELECT current_database() AS name, password_hash FROM public.users WHERE id = $1 AND is_active = true', [userId],
    );
    const row = result.rows[0];
    if (!row || row.name !== runtime[0]?.name) return false;
    const a = Buffer.from(hash); const b = Buffer.from(row.password_hash);
    return a.length === b.length && timingSafeEqual(a, b);
  } finally { await direct.end().catch(() => undefined); }
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return new Response('Invalid request origin.', { status: 403 });
  const user = await getCurrentUser();
  if (!user) return new Response('Authentication required.', { status: 401 });
  if (user.role !== 'DIRECTOR' || user.mustChangePassword) return new Response('Access denied.', { status: 403 });
  // FAIL CLOSED — no full-database dump while the anon lockdown is not in force.
  const privileges = await checkPublicPrivileges();
  if (!privileges.anonLockedDown || privileges.viewsExposed) {
    return new Response('Database privileges are not locked down. Apply migration 0008 before backing up.', { status: 503 });
  }
  if (!backupConfigured()) return new Response('Backup download is not configured. Ask your administrator to configure a verified direct connection and pg_dump.', { status: 503 });
  const form = await request.formData();
  const password = String(form.get('password') ?? '');
  if (!password || password.length > 1024) return new Response('Password verification failed.', { status: 403 });
  try {
    // Serialize password attempts across app instances and persist failures in
    // the append-only audit trail. Do not trust an in-memory serverless limit.
    const auth = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`backup-password:${user.userId}`}, 0))::text`;
      const failures = await tx.auditLog.count({ where: { actorId: user.userId, action: 'DATABASE_BACKUP_PASSWORD_FAILED', createdAt: { gte: new Date(Date.now() - 15 * 60 * 1000) } } });
      if (failures >= 5) return { status: 'limited' as const };
      const account = await tx.user.findUnique({ where: { id: user.userId }, select: { passwordHash: true } });
      if (!account || !await verifyPassword(password, account.passwordHash)) {
        await writeAudit(tx, { actorId: user.userId, actorRole: user.role, entityType: 'DATABASE_BACKUP', entityId: 'postgresql', action: 'DATABASE_BACKUP_PASSWORD_FAILED' });
        return { status: 'denied' as const };
      }
      return { status: 'ok' as const, passwordHash: account.passwordHash };
    });
    if (auth.status === 'limited') return new Response('Too many attempts. Try again later.', { status: 429 });
    if (auth.status === 'denied') return new Response('Password verification failed.', { status: 403 });
    if (!await directMatchesRuntime(user.userId, auth.passwordHash)) return new Response('Direct database identity check failed. No backup was created.', { status: 503 });
    const backup = await createDatabaseBackup();
    const sha256 = createHash('sha256').update(backup).digest('hex');
    await db.$transaction(async (tx) => writeAudit(tx, {
      actorId: user.userId, actorRole: user.role, entityType: 'DATABASE_BACKUP', entityId: 'postgresql',
      action: 'DATABASE_BACKUP_GENERATED', after: { format: 'postgres-custom', bytes: backup.length, sha256, restoreVerified: false },
    }));
    const date = new Date().toISOString().replace(/[:.]/g, '-');
    return new Response(new Uint8Array(backup), { headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="pluck-postgres-${date}.dump"`,
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'X-Backup-SHA256': sha256,
    } });
  } catch {
    // Do not expose PostgreSQL connection strings, dump output or passwords.
    return new Response('Backup failed or is unavailable. No download was issued.', { status: 503 });
  }
}
