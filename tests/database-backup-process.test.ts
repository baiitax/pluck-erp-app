import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
vi.mock('server-only', () => ({}));
import { backupConfigured, createDatabaseBackup } from '@/lib/database-backup';

const original = { ...process.env };
let dir = '';

describe('pg_dump backup process', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'pluck-backup-test-'));
    process.env.ENABLE_DATABASE_BACKUP_DOWNLOAD = 'true';
    process.env.DIRECT_DATABASE_URL = 'postgresql://testuser:testpass@db.example:5432/testdb?sslmode=require';
    process.env.PATH = `${dir}:${original.PATH}`;
  });
  afterEach(async () => { process.env = { ...original }; await rm(dir, { recursive: true, force: true }); });
  async function program(body: string) {
    const p = join(dir, 'pg_dump'); await writeFile(p, '#!/bin/sh\n' + body + '\n'); await chmod(p, 0o700);
  }
  it('requires an explicit opt-in and direct URL', () => {
    expect(backupConfigured()).toBe(true);
    delete process.env.ENABLE_DATABASE_BACKUP_DOWNLOAD;
    expect(backupConfigured()).toBe(false);
  });
  it('runs a shell-free dump with connection values in the environment', async () => {
    await program('[ "$PGHOST" = db.example ] && [ "$PGUSER" = testuser ] && [ "$PGDATABASE" = testdb ] && [ "$1" = --format=custom ] && printf PGDMP');
    expect((await createDatabaseBackup()).toString()).toBe('PGDMP');
  });
  it('withholds failed, empty and oversized results', async () => {
    await program('exit 2'); await expect(createDatabaseBackup()).rejects.toThrow('BACKUP_PROCESS_FAILED');
    await program('exit 0'); await expect(createDatabaseBackup()).rejects.toThrow('BACKUP_PROCESS_FAILED');
    await program('head -c 3145729 /dev/zero'); await expect(createDatabaseBackup()).rejects.toThrow('BACKUP_TOO_LARGE');
  });
  it('rejects unencrypted and unsupported direct URLs', async () => {
    process.env.DIRECT_DATABASE_URL = 'postgresql://u:p@db.example/db?sslmode=disable';
    await expect(createDatabaseBackup()).rejects.toThrow('BACKUP_SSL_REQUIRED');
    process.env.DIRECT_DATABASE_URL = 'postgresql://u:p@db.example/db?sslmode=require&schema=public';
    await expect(createDatabaseBackup()).rejects.toThrow('BACKUP_CONNECTION_OPTIONS_UNSUPPORTED');
  });
});
