import 'server-only';
import { spawn } from 'node:child_process';

import { isCloudflareRuntime } from '@/lib/cloudflare';

// Deliberately bounded for serverless response limits. A failed or truncated
// dump is never offered as a valid backup. Provision a dedicated backup service
// for databases that do not fit these limits.
export const BACKUP_MAX_BYTES = 3 * 1024 * 1024;
const BACKUP_TIMEOUT_MS = 30_000;

/**
 * The verified direct (session-mode) endpoint for pg_dump.
 *
 * `v1.1`... the deployment defines this as `DIRECT_DATABASE_URL`, while the
 * Supabase/Vercel integration supplies the non-pooling URL as `DIRECT_URL`
 * (and `POSTGRES_URL_NON_POOLING`). Runbook said the two were configured but
 * the backup route only read the first, so it answered 503 while the direct
 * URL sat right there in the environment. Accept the aliases, in the order of
 * preference the deployment documents.
 */
export function directDatabaseUrl(): string | undefined {
  return (
    process.env.DIRECT_DATABASE_URL?.trim() ||
    process.env.DIRECT_URL?.trim() ||
    process.env.POSTGRES_URL_NON_POOLING?.trim() ||
    undefined
  );
}

export function backupConfigured(): boolean {
  // Workers cannot spawn pg_dump and have no writable disk: in the
  // Cloudflare runtime backups run in the pg_dump container (or the GitHub
  // workflow twin) and land encrypted in R2 — see /settings/database ledger.
  if (isCloudflareRuntime()) return false;
  return process.env.ENABLE_DATABASE_BACKUP_DOWNLOAD === 'true' && !!directDatabaseUrl();
}

/** Return a complete custom-format pg_dump, or fail without returning bytes. */
export async function createDatabaseBackup(): Promise<Buffer> {
  if (isCloudflareRuntime()) throw new Error('BACKUP_RUNS_AS_CONTAINER');
  if (!backupConfigured()) throw new Error('BACKUP_NOT_CONFIGURED');
  const url = new URL(directDatabaseUrl()!);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || !url.username || !url.pathname.slice(1)) throw new Error('BACKUP_CONNECTION_INVALID');
  const sslmode = url.searchParams.get('sslmode') ?? 'verify-full';
  if (!['verify-full', 'verify-ca', 'require'].includes(sslmode)) throw new Error('BACKUP_SSL_REQUIRED');
  // Reject connection parameters instead of silently connecting differently.
  for (const key of url.searchParams.keys()) {
    if (key !== 'sslmode') throw new Error('BACKUP_CONNECTION_OPTIONS_UNSUPPORTED');
  }
  const env = {
    NODE_ENV: process.env.NODE_ENV, PATH: process.env.PATH, HOME: process.env.HOME,
    PGHOST: url.hostname, PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)), PGSSLMODE: sslmode,
    PGCONNECT_TIMEOUT: '8',
  } as unknown as NodeJS.ProcessEnv;
  return new Promise((resolve, reject) => {
    const child = spawn('pg_dump', ['--format=custom', '--no-owner', '--no-acl'], { env, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    const chunks: Buffer[] = [];
    let size = 0;
    let reason: string | null = null;
    const timer = setTimeout(() => { reason = 'BACKUP_TIMEOUT'; child.kill('SIGKILL'); }, BACKUP_TIMEOUT_MS);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > BACKUP_MAX_BYTES) { reason = 'BACKUP_TOO_LARGE'; child.kill('SIGKILL'); return; }
      chunks.push(chunk);
    });
    // Drain stderr without returning connection details or credentials.
    child.stderr.resume();
    child.on('error', () => { clearTimeout(timer); reject(new Error('BACKUP_PROCESS_UNAVAILABLE')); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (reason || code !== 0 || !size) { reject(new Error(reason ?? 'BACKUP_PROCESS_FAILED')); return; }
      resolve(Buffer.concat(chunks, size));
    });
  });
}
