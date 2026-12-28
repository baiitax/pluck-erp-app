/**
 * ============================================================================
 *  CLOUDFLARE RUNTIME & R2 ADAPTER — migration verification suite
 * ----------------------------------------------------------------------------
 *  Behavioural tests (request-ip precedence, R2/local storage semantics,
 *  KV/L1/PG edge-security fallback logic) plus source-level contracts for
 *  the platform files (wrangler.jsonc, open-next.config.ts, db.ts request
 *  scoping, headers, backup pipeline, migration scripts). The suite runs
 *  entirely in Node: Workers-only paths are exercised through injected
 *  fakes that implement the same structural binding interfaces.
 * ============================================================================
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { isCloudflareRuntime } from '@/lib/cloudflare';
import { getClientIp, getRequestAttribution } from '@/lib/request-ip';
import {
  createLocalFsStorageBackend,
  createR2StorageBackend,
  safeStorageKey,
  type StorageBodyInput,
} from '@/lib/storage/r2-storage';
import { canAccessFileKey, rolesForFileKey } from '@/lib/storage/file-policy';
import {
  createEdgeSecurityService,
  type EdgeSecurityDb,
  type KvNamespaceLike,
} from '@/services/technical/edge-security-kv';
import type { R2BucketLike } from '@/lib/cloudflare';

const root = process.cwd();
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

// ---------------------------------------------------------------------------
//  Fakes
// ---------------------------------------------------------------------------

class FakeKv implements KvNamespaceLike {
  store = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

interface FakeDbInternals {
  blocks: Map<string, { ipAddress: string; reason: string; blockedBy: string | null; expiresAt: Date | null }>;
  events: Array<Record<string, unknown>>;
  flags: Map<string, unknown>;
  counters: Map<string, number>;
}

function makeFakeDb(): { db: EdgeSecurityDb; internals: FakeDbInternals } {
  const internals: FakeDbInternals = {
    blocks: new Map(),
    events: [],
    flags: new Map(),
    counters: new Map(),
  };
  const counterKey = (scope: string, key: string, win: string) => `${scope}|${key}|${win}`;
  const db = {
    securityIpBlock: {
      async findUnique({ where }: { where: { ipAddress: string } }) {
        return internals.blocks.get(where.ipAddress) ?? null;
      },
      async upsert({ where, create, update }: never) {
        const existing = internals.blocks.get(where.ipAddress);
        const row = existing ? { ...existing, ...update } : { ...create };
        internals.blocks.set(where.ipAddress, row);
        return row;
      },
      async delete({ where }: { where: { ipAddress: string } }) {
        if (!internals.blocks.delete(where.ipAddress)) throw new Error('P2025 record not found');
        return {};
      },
    },
    securityEvent: {
      async create({ data }: { data: Record<string, unknown> }) {
        internals.events.push(data);
        return data;
      },
    },
    edgeFlag: {
      async findUnique({ where }: { where: { key: string } }) {
        return internals.flags.has(where.key) ? { key: where.key, value: internals.flags.get(where.key) } : null;
      },
      async upsert({ where, create, update }: never) {
        internals.flags.set(where.key, internals.flags.has(where.key) ? update.value : create.value);
        return {};
      },
    },
    async $executeRawUnsafe(sql: string, ...params: unknown[]): Promise<number> {
      if (sql.includes('DELETE FROM public.rate_limit_counters')) {
        const [scope, key] = params as [string, string];
        for (const k of [...internals.counters.keys()]) {
          if (k.startsWith(`${scope}|${key}|`)) internals.counters.delete(k);
        }
      }
      return 0;
    },
    async $queryRawUnsafe<T>(sql: string, ...params: unknown[]): Promise<T> {
      const [scope, key, win] = params as [string, string, string];
      if (sql.includes('INSERT INTO public.rate_limit_counters')) {
        const k = counterKey(scope, key, win);
        const v = (internals.counters.get(k) ?? 0) + 1;
        internals.counters.set(k, v);
        return [{ count: v }] as T;
      }
      if (sql.includes('SELECT count FROM public.rate_limit_counters')) {
        return [{ count: internals.counters.get(counterKey(scope, key, win)) ?? 0 }] as T;
      }
      return [] as T;
    },
  } as unknown as EdgeSecurityDb;
  return { db, internals };
}

interface FakeR2Object {
  key: string;
  bytes: Uint8Array;
  contentType?: string;
  customMetadata: Record<string, string>;
  uploaded: Date;
}

function makeFakeBucket(): { bucket: R2BucketLike; objects: Map<string, FakeR2Object> } {
  const objects = new Map<string, FakeR2Object>();
  const toObject = (o: FakeR2Object) => ({
    key: o.key,
    size: o.bytes.byteLength,
    httpEtag: 'etag',
    uploaded: o.uploaded,
    httpMetadata: o.contentType ? { contentType: o.contentType } : undefined,
    customMetadata: o.customMetadata,
    body: new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(o.bytes);
        controller.close();
      },
    }),
  });
  const bucket: R2BucketLike = {
    async put(key, value, options) {
      const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value as ArrayBuffer);
      objects.set(key, {
        key,
        bytes,
        contentType: options?.httpMetadata?.contentType,
        customMetadata: { ...(options?.customMetadata ?? {}) },
        uploaded: new Date(),
      });
      return {};
    },
    async get(key) {
      const o = objects.get(key);
      return o ? toObject(o) : null;
    },
    async head(key) {
      const o = objects.get(key);
      return o ? { ...toObject(o), body: null } : null;
    },
    async delete(key) {
      objects.delete(key);
    },
    async list(options) {
      const prefix = options?.prefix ?? '';
      const start = options?.cursor ? Number(options.cursor) : 0;
      const limit = options?.limit ?? 1000;
      const all = [...objects.values()].filter((o) => o.key.startsWith(prefix)).sort((a, b) => a.key.localeCompare(b.key));
      const slice = all.slice(start, start + limit);
      return {
        objects: slice.map(toObject),
        truncated: start + limit < all.length,
        cursor: String(start + limit),
        delimitedPrefixes: [],
      };
    },
  };
  return { bucket, objects };
}

async function streamText(body: ReadableStream<Uint8Array>): Promise<string> {
  return new TextDecoder().decode(await new Response(body).arrayBuffer());
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
//  Request IP & attribution
// ---------------------------------------------------------------------------

describe('request-ip: Cloudflare-first attribution', () => {
  const originalEnv = process.env.NODE_ENV;
  afterEach(() => {
    process.env.NODE_ENV = originalEnv;
  });

  it('prefers cf-connecting-ip over forwarded headers', () => {
    const headers = new Headers({
      'cf-connecting-ip': '203.0.113.7',
      'x-forwarded-for': '198.51.100.9, 10.0.0.1',
      'x-real-ip': '192.0.2.1',
    });
    expect(getClientIp(headers)).toBe('203.0.113.7');
  });

  it('falls back to x-real-ip then x-forwarded-for only in local dev', () => {
    process.env.NODE_ENV = 'test';
    expect(getClientIp(new Headers({ 'x-forwarded-for': '198.51.100.9, 10.0.0.1' }))).toBe('198.51.100.9');
    expect(getClientIp(new Headers({ 'x-real-ip': '192.0.2.55', 'x-forwarded-for': '198.51.100.9' }))).toBe('192.0.2.55');
  });

  it('refuses spoofable forwarded headers in production', () => {
    process.env.NODE_ENV = 'production';
    expect(getClientIp(new Headers({ 'x-forwarded-for': '198.51.100.9' }))).toBe('unknown');
    expect(getClientIp(new Headers({ 'cf-connecting-ip': '203.0.113.7' }))).toBe('203.0.113.7');
  });

  it('maps cf-ray to requestId and normalises cf-ipcountry', () => {
    const headers = new Headers({
      'cf-connecting-ip': '203.0.113.7',
      'cf-ray': '8f1c2ab3d4e5f6a7-LOS',
      'cf-ipcountry': 'ng',
    });
    const attribution = getRequestAttribution(headers);
    expect(attribution.ipAddress).toBe('203.0.113.7');
    expect(attribution.cfRay).toBe('8f1c2ab3d4e5f6a7-LOS');
    expect(attribution.requestId).toBe('8f1c2ab3d4e5f6a7-LOS');
    expect(attribution.countryCode).toBe('NG');

    const bad = getRequestAttribution(new Headers({ 'cf-ipcountry': 'NGA', 'cf-connecting-ip': 'not-an-ip!' }));
    expect(bad.countryCode).toBeNull();
    expect(bad.requestId).toBeNull();
  });

  it('reports no Cloudflare runtime under Node/Vitest', () => {
    expect(isCloudflareRuntime()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
//  Storage keys & file policy
// ---------------------------------------------------------------------------

describe('safeStorageKey', () => {
  it('accepts ordinary namespaced keys', () => {
    expect(safeStorageKey('hr/cvs/ada.pdf')).toBe('hr/cvs/ada.pdf');
    expect(safeStorageKey('a//b')).toBe('a/b');
  });

  it('rejects traversal, backslashes, empty and sidecar-squatting keys', () => {
    expect(safeStorageKey('../etc/passwd')).toBeNull();
    expect(safeStorageKey('a/../../b')).toBeNull();
    expect(safeStorageKey('a\\b')).toBeNull();
    expect(safeStorageKey('')).toBeNull();
    expect(safeStorageKey('hr/cv.pdf.meta.json')).toBeNull();
  });
});

describe('file access policy', () => {
  it('restricts HR and finance prefixes', () => {
    expect(canAccessFileKey('HR_MANAGER', 'hr/cvs/a.pdf')).toBe(true);
    expect(canAccessFileKey('ACCOUNTANT', 'hr/cvs/a.pdf')).toBe(false);
    expect(canAccessFileKey('ACCOUNTANT', 'vendor-bills/BILL-1.pdf')).toBe(true);
    expect(canAccessFileKey('HOD', 'vendor-bills/BILL-1.pdf')).toBe(false);
    expect(canAccessFileKey('CFO', 'expenses/receipt.png')).toBe(true);
  });

  it('keeps documents off the operations desk and defaults to any signed-in role', () => {
    expect(canAccessFileKey('OPERATIONS_STAFF', 'documents/tok123.html')).toBe(false);
    expect(canAccessFileKey('HOD', 'documents/tok123.html')).toBe(true);
    expect(rolesForFileKey('misc/note.txt')).toBeNull();
    expect(canAccessFileKey('OPERATIONS_STAFF', 'misc/note.txt')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
//  R2 storage backend (fake bucket) + local fs fallback
// ---------------------------------------------------------------------------

describe('R2 storage backend', () => {
  it('round-trips put/get/head/list/delete with metadata + sha256', async () => {
    const { bucket } = makeFakeBucket();
    const backend = createR2StorageBackend(bucket);

    const info = await backend.putObject('hr/cvs/ada.pdf', 'fake-pdf-bytes', {
      contentType: 'application/pdf',
      uploadedBy: 'user-1',
      entityType: 'hr',
    });
    expect(info.size).toBeGreaterThan(0);
    expect(info.metadata.uploadedBy).toBe('user-1');
    expect(info.metadata.entityType).toBe('hr');
    expect(info.metadata.sha256).toBe(await sha256Hex('fake-pdf-bytes'));

    const fetched = await backend.getObject('hr/cvs/ada.pdf');
    expect(fetched).not.toBeNull();
    expect(await streamText(fetched!.body)).toBe('fake-pdf-bytes');
    expect(fetched!.contentType).toBe('application/pdf');

    expect((await backend.headObject('hr/cvs/ada.pdf'))?.key).toBe('hr/cvs/ada.pdf');
    expect(await backend.listObjects('hr/')).toHaveLength(1);
    expect(await backend.listObjects('expenses/')).toHaveLength(0);

    expect(await backend.deleteObject('hr/cvs/ada.pdf')).toBe(true);
    expect(await backend.headObject('hr/cvs/ada.pdf')).toBeNull();
    expect(await backend.deleteObject('hr/cvs/ada.pdf')).toBe(false);
  });

  it('rejects traversal keys before touching the bucket', async () => {
    const { bucket, objects } = makeFakeBucket();
    const backend = createR2StorageBackend(bucket);
    await expect(backend.putObject('../escape.txt', 'x')).rejects.toThrow(/unsafe object key/);
    expect(objects.size).toBe(0);
  });
});

describe('local filesystem storage fallback', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('mirrors R2 semantics on disk (dev/Vitest backend)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pluck-r2-'));
    dirs.push(dir);
    const backend = createLocalFsStorageBackend(dir);

    const body: StorageBodyInput = new TextEncoder().encode('local-bytes');
    const info = await backend.putObject('expenses/receipt-1.txt', body, {
      contentType: 'text/plain',
      uploadedBy: 'user-9',
      entityType: 'expenses',
    });
    expect(info.metadata.sha256).toBe(await sha256Hex('local-bytes'));

    // A fresh backend over the same root sees the object + metadata.
    const again = createLocalFsStorageBackend(dir);
    const fetched = await again.getObject('expenses/receipt-1.txt');
    expect(fetched).not.toBeNull();
    expect(await streamText(fetched!.body)).toBe('local-bytes');
    expect(fetched!.metadata.uploadedBy).toBe('user-9');
    expect((await again.listObjects('expenses/')).map((o) => o.key)).toEqual(['expenses/receipt-1.txt']);

    expect(await again.deleteObject('expenses/receipt-1.txt')).toBe(true);
    expect(await again.getObject('expenses/receipt-1.txt')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
//  Edge security KV: quarantine + counters + PIN lockout fallback logic
// ---------------------------------------------------------------------------

describe('edge-security-kv', () => {
  function setup() {
    let nowMs = 1_700_000_000_000;
    const kv = new FakeKv();
    const { db, internals } = makeFakeDb();
    const make = (useKv: boolean) =>
      createEdgeSecurityService({ kv: useKv ? kv : null, db, now: () => nowMs });
    return { kv, internals, make, advance: (ms: number) => { nowMs += ms; } };
  }

  it('quarantines an IP across isolates (L1 → KV → PG) and lifts on expiry', async () => {
    const { make, advance } = setup();
    const writer = make(true);
    const info = await writer.blockIp('203.0.113.9', {
      reason: 'login-ip-limit',
      ttlSeconds: 60,
      attribution: { ipAddress: '203.0.113.9', countryCode: 'NG', cfRay: 'ray-1' },
    });
    expect(info.reason).toBe('login-ip-limit');

    // Same isolate (L1), fresh isolate with KV, fresh isolate without KV (PG).
    expect((await writer.isIpBlocked('203.0.113.9'))?.reason).toBe('login-ip-limit');
    expect((await make(true).isIpBlocked('203.0.113.9'))?.reason).toBe('login-ip-limit');
    expect((await make(false).isIpBlocked('203.0.113.9'))?.reason).toBe('login-ip-limit');

    advance(61_000);
    expect(await make(true).isIpBlocked('203.0.113.9')).toBeNull();
    expect(await make(false).isIpBlocked('203.0.113.9')).toBeNull();
  });

  it('never quarantines the unattributed \'unknown\' bucket', async () => {
    const { make } = setup();
    await make(true).blockIp('unknown', { ttlSeconds: 60 });
    expect(await make(true).isIpBlocked('unknown')).toBeNull();
  });

  it('records security events with CF attribution', async () => {
    const { make, internals } = setup();
    await make(true).blockIp('198.51.100.4', {
      reason: 'manual',
      ttlSeconds: 900,
      attribution: { ipAddress: '198.51.100.4', countryCode: 'ng', cfRay: '8f00-LOS' },
      actorId: '11111111-2222-3333-4444-555555555555',
    });
    const event = internals.events.find((e) => e.eventType === 'IP_BLOCKED');
    expect(event).toBeDefined();
    expect(event?.countryCode).toBe('NG');
    expect(event?.cfRay).toBe('8f00-LOS');
    expect(event?.actorId).toBe('11111111-2222-3333-4444-555555555555');
  });

  it('unblocks durably (KV + PG + L1)', async () => {
    const { make } = setup();
    const svc = make(true);
    await svc.blockIp('192.0.2.8', { ttlSeconds: 900 });
    expect(await svc.isIpBlocked('192.0.2.8')).not.toBeNull();
    await svc.unblockIp('192.0.2.8');
    expect(await make(true).isIpBlocked('192.0.2.8')).toBeNull();
    expect(await make(false).isIpBlocked('192.0.2.8')).toBeNull();
  });

  it('mirrors counters to KV but keeps PG authoritative (incl. after reset)', async () => {
    const { make } = setup();
    const svc = make(true);
    await svc.hitCounter('login:ip', '203.0.113.1', 30, 900);
    const second = await svc.hitCounter('login:ip', '203.0.113.1', 30, 900);
    expect(second.count).toBe(2);

    // Fresh isolate reads the KV mirror; no-KV isolate reads PG. Both see 2.
    expect((await make(true).peekCounter('login:ip', '203.0.113.1', 30, 900)).count).toBe(2);
    expect((await make(false).peekCounter('login:ip', '203.0.113.1', 30, 900)).count).toBe(2);

    await svc.resetCounter('login:ip', '203.0.113.1');
    expect((await svc.peekCounter('login:ip', '203.0.113.1', 30, 900)).count).toBe(0);
    expect((await make(false).peekCounter('login:ip', '203.0.113.1', 30, 900)).count).toBe(0);
  });

  it('enforces the distributed 5-strike share PIN lockout', async () => {
    const { make } = setup();
    const svc = make(true);
    const tokenHash = 'a'.repeat(64);

    expect((await svc.checkPinLockout(tokenHash)).locked).toBe(false);
    let state = await svc.recordPinFailure(tokenHash);
    expect(state).toMatchObject({ locked: false, remaining: 4 });
    await svc.recordPinFailure(tokenHash);
    await svc.recordPinFailure(tokenHash);
    await svc.recordPinFailure(tokenHash);
    state = await svc.recordPinFailure(tokenHash);
    expect(state.locked).toBe(true);
    expect(state.remaining).toBe(0);

    // A different isolate sees the lock (KV mirror) and PG confirms it.
    expect((await make(true).checkPinLockout(tokenHash)).locked).toBe(true);
    expect((await make(false).checkPinLockout(tokenHash)).locked).toBe(true);

    await svc.clearPinFailures(tokenHash);
    expect((await svc.checkPinLockout(tokenHash)).locked).toBe(false);
    expect((await make(false).checkPinLockout(tokenHash)).locked).toBe(false);
  });

  it('persists flags (maintenance freeze) through KV and PG', async () => {
    const { make } = setup();
    const svc = make(true);
    expect(await svc.isMaintenanceFrozen()).toBe(false);
    await svc.setMaintenanceFrozen(true);
    expect(await make(true).isMaintenanceFrozen()).toBe(true);
    expect(await make(false).isMaintenanceFrozen()).toBe(true);
    await svc.setMaintenanceFrozen(false);
    expect(await make(true).isMaintenanceFrozen()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
//  Platform configuration contracts (source-level)
// ---------------------------------------------------------------------------

function parseJsonc(rel: string): Record<string, unknown> {
  const stripped = read(rel)
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n');
  return JSON.parse(stripped) as Record<string, unknown>;
}

describe('wrangler + OpenNext configuration', () => {
  it('declares every required binding with late-2026 compat', () => {
    const cfg = parseJsonc('wrangler.jsonc') as {
      main: string;
      compatibility_date: string;
      compatibility_flags: string[];
      assets: { binding: string };
      hyperdrive: Array<{ binding: string; id: string }>;
      r2_buckets: Array<{ binding: string; bucket_name: string }>;
      kv_namespaces: Array<{ binding: string; id: string }>;
      rules: Array<{ type: string }>;
    };
    expect(cfg.main).toBe('.open-next/worker.js');
    expect(cfg.compatibility_date >= '2026-06-01').toBe(true);
    expect(cfg.compatibility_flags).toContain('nodejs_compat');
    expect(cfg.assets.binding).toBe('ASSETS');
    expect(cfg.hyperdrive[0]?.binding).toBe('HYPERDRIVE');
    // The placeholder has been replaced with the provisioned Hyperdrive id.
    expect(cfg.hyperdrive[0]?.id).toMatch(/^[0-9a-f]{32}$/);
    expect(cfg.hyperdrive[0]?.id).not.toContain('REPLACE_WITH');
    expect(cfg.r2_buckets.map((b) => b.binding)).toEqual(expect.arrayContaining(['ERP_STORAGE_BUCKET', 'ERP_BACKUPS_BUCKET']));
    expect(cfg.kv_namespaces[0]?.binding).toBe('ERP_SECURITY_KV');
    expect(cfg.rules.some((r) => r.type === 'CompiledWasm')).toBe(true);
    // The provisioning commands that must accompany the placeholders.
    expect(read('wrangler.jsonc')).toContain('--caching-disabled');
    expect(read('wrangler.jsonc')).not.toContain('D1');
  });

  it('ships the OpenNext config + cf scripts and no Vercel/Supabase deps', () => {
    expect(read('open-next.config.ts')).toContain('defineCloudflareConfig');
    const pkg = JSON.parse(read('package.json')) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    expect(pkg.scripts['preview:cf']).toContain('opennextjs-cloudflare build');
    expect(pkg.scripts['deploy:cf']).toContain('opennextjs-cloudflare build');
    expect(pkg.scripts['cf:typegen']).toContain('wrangler types');
    expect(pkg.scripts['predeploy:cf']).toContain('cf:check');
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(deps['@opennextjs/cloudflare']).toBeDefined();
    expect(deps.wrangler).toMatch(/^[\\^~]?[4-9]/);
    expect(deps.pg).toBeDefined();
    expect(deps['@prisma/adapter-pg']).toBeDefined();
    expect(Object.keys(deps).some((n) => n.startsWith('@supabase/') || n.startsWith('@vercel/'))).toBe(false);
    expect(existsSync(join(root, 'vercel.json'))).toBe(false);
    expect(read('scripts/check-cloudflare-config.mjs')).toContain('--caching-disabled');
    expect(read('scripts/check-cloudflare-config.mjs')).toContain('CF_API_TOKEN');
  });

  it('has no @supabase/@vercel imports anywhere in src', () => {
    let out = '';
    try {
      out = execFileSync('git', ['grep', '-n', '-E', '@(supabase|vercel)/', '--', 'src'], { cwd: root, encoding: 'utf8' });
    } catch {
      out = ''; // git grep exits 1 when nothing matches.
    }
    expect(out.trim()).toBe('');
  });

  it('generated worker-configuration.d.ts is present for CloudflareEnv', () => {
    const body = read('worker-configuration.d.ts');
    expect(body).toContain('HYPERDRIVE');
    expect(body).toContain('ERP_STORAGE_BUCKET');
    expect(body).toContain('ERP_SECURITY_KV');
  });
});

describe('request-scoped Prisma (db.ts / prisma.ts)', () => {
  const dbSource = read('src/lib/db.ts');

  it('builds a per-request Hyperdrive pool and never caches it globally', () => {
    expect(dbSource).toContain('getCloudflareContextSafe()');
    expect(dbSource).toContain('HYPERDRIVE?.connectionString');
    expect(dbSource).toContain('max: 4');
    expect(dbSource).toContain('idleTimeoutMillis: 5000');
    expect(dbSource).toContain('connectionTimeoutMillis: 40000');
    expect(dbSource).toContain('WeakMap');
    expect(dbSource).toContain('waitUntil');
    expect(dbSource).toContain('pool.end()');
    const requestScoped = dbSource.slice(
      dbSource.indexOf('function requestScopedClient'),
      dbSource.indexOf('export function databaseRuntimeKind'),
    );
    expect(requestScoped).not.toContain('globalForPrisma');
    expect(requestScoped).toContain('new PrismaPg(pool)');
  });

  it('preserves the lazy Proxy export shape and FOR UPDATE transactions', () => {
    expect(dbSource).toContain('new Proxy(');
    expect(read('src/lib/prisma.ts')).toContain('export const prisma = db');
    expect(read('src/services/accounting/ap-service.ts')).toContain('FOR UPDATE');
    expect(read('src/lib/db.ts')).toContain('process.env.DATABASE_URL');
  });
});

describe('security headers (next.config + public/_headers)', () => {
  it('enforces HSTS/nosniff/SAMEORIGIN/no-referrer and robots on sensitive paths', async () => {
    const { default: nextConfig } = await import('@/..//next.config');
    const rules = (await nextConfig.headers!()) as Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
    const value = (rule: (typeof rules)[number], key: string) => rule.headers.find((h) => h.key === key)?.value;
    const catchAll = rules.find((r) => r.source === '/(.*)')!;
    expect(value(catchAll, 'Strict-Transport-Security')).toContain('max-age=');
    expect(value(catchAll, 'X-Content-Type-Options')).toBe('nosniff');
    expect(value(catchAll, 'X-Frame-Options')).toBe('SAMEORIGIN');
    expect(value(catchAll, 'Referrer-Policy')).toBe('no-referrer');
    for (const source of ['/share/:path*', '/api/reports/:path*']) {
      const rule = rules.find((r) => r.source === source)!;
      expect(value(rule, 'X-Robots-Tag')).toBe('noindex, nofollow, noarchive');
    }
    expect(read('next.config.ts')).not.toContain('vercel-insights');
    expect(read('next.config.ts')).toContain('serverExternalPackages');
    expect(read('next.config.ts')).toContain("'pg'");

    const edge = read('public/_headers');
    expect(edge).toContain('Strict-Transport-Security');
    expect(edge).toContain('X-Frame-Options: SAMEORIGIN');
    expect(edge).toContain('X-Robots-Tag: noindex, nofollow, noarchive');
  });
});

describe('file gateway + snapshot migration', () => {
  it('streams private files through the authenticated RBAC route', () => {
    const route = read('src/app/api/files/[...key]/route.ts');
    expect(route).toContain('getCurrentUser()');
    expect(route).toContain('canAccessFileKey');
    expect(route).toContain('private, no-store');
    expect(route).toContain('UNAUTHENTICATED');
    expect(route).toContain('FORBIDDEN');
    expect(route).toContain('safeStorageKey');
  });

  it('writes snapshots directly to R2 when the binding exists', () => {
    const snapshot = read('src/lib/documents/snapshot.ts');
    expect(snapshot).toContain('storageBackendKind() === \'r2\'');
    expect(snapshot).toContain('putObject(`documents/${token}.html`');
    expect(snapshot).toContain('/d/${token}');
  });
});

describe('technical pages on Workers', () => {
  it('database settings shows Hyperdrive health + backup ledger, no vault fs', () => {
    const page = read('src/app/(dashboard)/settings/database/page.tsx');
    expect(page).toContain('getEdgeDatabaseHealth');
    expect(page).toContain('backupArchiveRecord');
    expect(page).toContain('/api/director/backup-trigger');
    expect(page).toContain('wrangler hyperdrive update');
    expect(read('src/lib/db-health.ts')).toContain('pg_stat_activity');
    expect(read('src/lib/db-health.ts')).toContain('pg_locks');
    expect(read('src/lib/database-backup.ts')).toContain('BACKUP_RUNS_AS_CONTAINER');
  });
});

describe('migration 0029 + schema preservation', () => {
  const sql = read('prisma/migrations/0029_cloudflare_edge_security/migration.sql');

  it('is additive only and creates the edge/backup tables', () => {
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN|SCHEMA)/i);
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS pgcrypto');
    expect(sql).toContain('CREATE EXTENSION IF NOT EXISTS btree_gist');
    expect(sql).toContain('security_ip_blocks');
    expect(sql).toContain('security_events');
    expect(sql).toContain('backup_archive_records');
    expect(sql).toContain('restore_drill_runs');
    expect(sql).toContain('request_id');
  });

  it('preserves pgcrypto, btree_gist and both guard triggers across all migrations', () => {
    const dir = join(root, 'prisma/migrations');
    const all = readdirSync(dir)
      .map((name) => join(dir, name, 'migration.sql'))
      .filter((p) => existsSync(p))
      .map((p) => readFileSync(p, 'utf8'))
      .join('\n');
    expect(all).toContain('pgcrypto');
    expect(all).toContain('btree_gist');
    expect(all).toContain('trg_audit_logs_immutable');
    expect(all).toContain('trg_journal_lines_balanced');
    expect(read('prisma/schema.prisma')).toContain('provider = "postgresql"');
    expect(read('prisma/schema.prisma')).toContain('model SecurityIpBlock');
    expect(read('prisma/schema.prisma')).toContain('model BackupArchiveRecord');
  });
});

describe('backup pipeline + migration scripts', () => {
  const backupSh = read('ops/cloudflare-backup-container/backup.sh');

  it('container path: pg_dump → TOC filter → age → rclone → ledger', () => {
    expect(backupSh).toContain('pg_dump');
    expect(backupSh).toContain('pg_restore --list');
    expect(backupSh).toContain('--exclude-schema');
    expect(backupSh).toContain('supabase_functions');
    expect(backupSh).toContain('age -r');
    expect(backupSh).toContain('sha256sum');
    expect(backupSh).toContain('rclone copyto');
    expect(backupSh).toContain('backup_archive_records');
    expect(backupSh).toContain('restore_drill_runs');
    expect(backupSh).toContain('trg_audit_logs_immutable');
    expect(statSync(join(root, 'ops/cloudflare-backup-container/backup.sh')).mode & 0o111).toBeTruthy();
    expect(read('ops/cloudflare-backup-container/Dockerfile')).toContain('postgresql17-client');
    expect(read('ops/cloudflare-backup-container/wrangler.jsonc')).toContain('"0 */6 * * *"');
  });

  it('GitHub Actions twin runs the same script on the same schedule', () => {
    const workflow = read('.github/workflows/cloudflare-r2-encrypted-backup.yml');
    expect(workflow).toContain('0 */6 * * *');
    expect(workflow).toContain('ops/cloudflare-backup-container/backup.sh');
    expect(workflow).toContain('CF_BACKUP_ENABLED');
    expect(workflow).toContain('age');
    expect(workflow).toContain('rclone');
  });

  it('Supabase cutover script filters internal schemas and verifies the target', () => {
    const script = read('scripts/migrate-supabase-to-cloudflare.sh');
    expect(script).toContain('--no-owner --no-privileges');
    expect(script).toContain('--single-transaction --exit-on-error');
    for (const schema of ['auth', 'storage', 'realtime', 'supabase_functions', 'vault', 'graphql_public']) {
      expect(script).toContain(schema);
    }
    expect(script).toContain('pre-cutover-preflight.ts');
    expect(script).toContain('verify-financial-reconciliation.ts');
    expect(statSync(join(root, 'scripts/migrate-supabase-to-cloudflare.sh')).mode & 0o111).toBeTruthy();

    const preflight = read('scripts/pre-cutover-preflight.ts');
    expect(preflight).toContain('trg_audit_logs_immutable');
    expect(preflight).toContain('trg_journal_lines_balanced');
    expect(preflight).toContain('pgcrypto');
  });

  it('runbook documents every provisioning command', () => {
    const runbook = read('docs/CLOUDFLARE_MIGRATION_RUNBOOK.md');
    expect(runbook).toContain('wrangler r2 bucket create');
    expect(runbook).toContain('wrangler kv namespace create');
    expect(runbook).toContain('wrangler hyperdrive create');
    expect(runbook).toContain('--caching-disabled');
    expect(runbook).toContain('wrangler secret put');
    expect(runbook).toContain('wrangler hyperdrive update');
  });
});
