/**
 * ============================================================================
 *  UNIFIED OBJECT STORAGE — Cloudflare R2 (Workers) / local fs (dev & tests)
 * ----------------------------------------------------------------------------
 *  One API for every persisted file in the ERP: HR CVs and guarantor papers,
 *  vendor-bill attachments, export B/L and Form NXP scans, phytosanitary
 *  certificates, expense receipts, archived document snapshots.
 *
 *  Backends:
 *    • Cloudflare Workers — the `ERP_STORAGE_BUCKET` R2 binding
 *      (`put`/`get`/`head`/`delete`/`list`) with custom metadata
 *      (contentType, uploadedBy, entityType, sha256). The bucket is the same
 *      physical bucket the `pluck-documents` Worker serves public snapshot
 *      links from, so a direct write here is immediately servable there.
 *    • Local Node (dev / Vitest / scripts without Wrangler) — a plain
 *      directory (`.local-r2-dev/` by default, override with
 *      ERP_STORAGE_LOCAL_DIR) plus a `<key>.meta.json` sidecar per object.
 *      Behaviour (keys, metadata, sha256, listing) is identical, so tests
 *      exercise the real code path; only durability differs.
 *
 *  There is deliberately NO Supabase Storage and NO ad-hoc `fs.writeFile`
 *  persistence left in request paths: Workers have no writable disk, and
 *  anything that must survive must go through this module (or, for database
 *  backups, the pg_dump container — see ops/cloudflare-backup-container).
 *
 *  Bodies are bounded by callers (uploads are capped at 8 MiB in
 *  /api/files/[...key]) because a Worker isolate holds at most 128 MB and
 *  buffering a whole object twice (raw + parsed) is exactly what the memory
 *  audit in docs/CLOUDFLARE_MIGRATION_RUNBOOK.md forbids.
 * ============================================================================
 */

import { createReadStream } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';

import { getCloudflareBindings, type R2BucketLike } from '@/lib/cloudflare';

export interface StorageMetadata {
  contentType?: string;
  uploadedBy?: string;
  entityType?: string;
  sha256?: string;
  [key: string]: string | undefined;
}

export interface PutObjectOptions {
  contentType?: string;
  uploadedBy?: string;
  entityType?: string;
}

export interface StoredObjectInfo {
  key: string;
  size: number;
  etag: string | null;
  uploadedAt: string | null;
  contentType: string | null;
  metadata: StorageMetadata;
}

export interface StoredObjectBody extends StoredObjectInfo {
  body: ReadableStream<Uint8Array>;
}

export type StorageBodyInput = Uint8Array | ArrayBuffer | string | Blob;

export interface StorageBackend {
  kind: 'r2' | 'local-fs';
  putObject(key: string, body: StorageBodyInput, options?: PutObjectOptions): Promise<StoredObjectInfo>;
  getObject(key: string): Promise<StoredObjectBody | null>;
  headObject(key: string): Promise<StoredObjectInfo | null>;
  deleteObject(key: string): Promise<boolean>;
  listObjects(prefix?: string): Promise<StoredObjectInfo[]>;
}

/**
 * Validate/normalise an object key. Returns null for anything unsafe:
 * empty, over-long, absolute, backslashed, control-charred, containing
 * `.`/`..` segments, or squatting on the local backend's sidecar suffix.
 * Both backends enforce this so a key that is safe locally is safe in R2.
 */
export function safeStorageKey(key: string): string | null {
  if (!key || key.length > 512) return null;
  let decoded = key;
  try {
    decoded = decodeURIComponent(key);
  } catch {
    return null;
  }
  if (/[\\\u0000-\u001f\u007f]/.test(decoded)) return null;
  if (decoded.endsWith('.meta.json')) return null;
  const parts = decoded.split('/').filter((part) => part.length > 0);
  if (parts.length === 0) return null;
  if (parts.some((part) => part === '.' || part === '..')) return null;
  return parts.join('/');
}

function requireSafeKey(key: string): string {
  const safe = safeStorageKey(key);
  if (!safe) throw new Error(`[storage] unsafe object key: ${JSON.stringify(key.slice(0, 80))}`);
  return safe;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function toBytes(body: StorageBodyInput): Promise<Uint8Array> {
  if (typeof body === 'string') return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (typeof Blob !== 'undefined' && body instanceof Blob) return new Uint8Array(await body.arrayBuffer());
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  throw new Error('[storage] unsupported body type');
}

function cleanMetadata(metadata: StorageMetadata): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (typeof value === 'string' && value.length > 0) out[key] = value.slice(0, 1024);
  }
  return out;
}

function streamFromBytes(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

// ----------------------------------------------------------------------------
//  R2 backend
// ----------------------------------------------------------------------------

export function createR2StorageBackend(bucket: R2BucketLike): StorageBackend {
  const infoFrom = (object: {
    key: string;
    size: number;
    httpEtag?: string;
    etag?: string;
    uploaded?: Date | string;
    httpMetadata?: { contentType?: string };
    customMetadata?: Record<string, string>;
  }): StoredObjectInfo => ({
    key: object.key,
    size: object.size,
    etag: object.httpEtag ?? object.etag ?? null,
    uploadedAt: object.uploaded instanceof Date ? object.uploaded.toISOString() : (object.uploaded ?? null),
    contentType: object.httpMetadata?.contentType ?? object.customMetadata?.contentType ?? null,
    metadata: cleanMetadata(object.customMetadata ?? {}),
  });

  return {
    kind: 'r2',
    async putObject(key, body, options) {
      const safeKey = requireSafeKey(key);
      const bytes = await toBytes(body);
      const sha256 = await sha256Hex(bytes);
      const metadata = cleanMetadata({
        contentType: options?.contentType,
        uploadedBy: options?.uploadedBy,
        entityType: options?.entityType,
        sha256,
      });
      await bucket.put(safeKey, bytes, {
        httpMetadata: options?.contentType ? { contentType: options.contentType } : undefined,
        customMetadata: metadata,
      });
      return {
        key: safeKey,
        size: bytes.byteLength,
        etag: sha256,
        uploadedAt: new Date().toISOString(),
        contentType: options?.contentType ?? null,
        metadata,
      };
    },
    async getObject(key) {
      const safeKey = requireSafeKey(key);
      const object = await bucket.get(safeKey);
      if (!object || !object.body) return null;
      return { ...infoFrom(object), body: object.body as ReadableStream<Uint8Array> };
    },
    async headObject(key) {
      const safeKey = requireSafeKey(key);
      const object = await bucket.head(safeKey);
      return object ? infoFrom(object) : null;
    },
    async deleteObject(key) {
      const safeKey = requireSafeKey(key);
      const existing = await bucket.head(safeKey);
      if (!existing) return false;
      await bucket.delete(safeKey);
      return true;
    },
    async listObjects(prefix) {
      const out: StoredObjectInfo[] = [];
      let cursor: string | undefined;
      // Bounded pagination: a runaway listing must not exhaust isolate memory.
      for (let page = 0; page < 20; page += 1) {
        const result = await bucket.list({ prefix: prefix ? requireSafeKey(prefix) : undefined, limit: 1000, cursor });
        for (const object of result.objects) out.push(infoFrom(object));
        if (!result.truncated) break;
        cursor = result.cursor;
        if (!cursor) break;
      }
      return out.sort((a, b) => a.key.localeCompare(b.key));
    },
  };
}

// ----------------------------------------------------------------------------
//  Local filesystem backend (dev / Vitest / CLI) — mirrors R2 semantics
// ----------------------------------------------------------------------------

interface LocalMeta {
  metadata: StorageMetadata;
  size: number;
  uploadedAt: string;
  etag: string;
}

export function localStorageRoot(): string {
  return process.env.ERP_STORAGE_LOCAL_DIR?.trim() || path.join(process.cwd(), '.local-r2-dev');
}

export function createLocalFsStorageBackend(rootDir: string): StorageBackend {
  const fileFor = (key: string): string => {
    const resolved = path.join(rootDir, key);
    const rootResolved = path.resolve(rootDir);
    if (!path.resolve(resolved).startsWith(rootResolved + path.sep) && path.resolve(resolved) !== rootResolved) {
      throw new Error(`[storage] key escapes local root: ${key}`);
    }
    return resolved;
  };
  const metaFor = (key: string): string => `${fileFor(key)}.meta.json`;

  const readMeta = async (key: string): Promise<LocalMeta | null> => {
    try {
      return JSON.parse(await fs.readFile(metaFor(key), 'utf8')) as LocalMeta;
    } catch {
      return null;
    }
  };

  const infoFor = async (key: string): Promise<StoredObjectInfo | null> => {
    const meta = await readMeta(key);
    if (!meta) return null;
    return {
      key,
      size: meta.size,
      etag: meta.etag,
      uploadedAt: meta.uploadedAt,
      contentType: meta.metadata.contentType ?? null,
      metadata: meta.metadata,
    };
  };

  const walk = async (dir: string, prefixParts: string[]): Promise<string[]> => {
    let entries: Array<{ name: string; isDirectory(): boolean }>;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const keys: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory()) {
        keys.push(...(await walk(path.join(dir, entry.name), [...prefixParts, entry.name])));
      } else if (!entry.name.endsWith('.meta.json')) {
        keys.push([...prefixParts, entry.name].join('/'));
      }
    }
    return keys;
  };

  return {
    kind: 'local-fs',
    async putObject(key, body, options) {
      const safeKey = requireSafeKey(key);
      const bytes = await toBytes(body);
      const sha256 = await sha256Hex(bytes);
      const metadata = cleanMetadata({
        contentType: options?.contentType,
        uploadedBy: options?.uploadedBy,
        entityType: options?.entityType,
        sha256,
      });
      const target = fileFor(safeKey);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, bytes);
      const meta: LocalMeta = {
        metadata,
        size: bytes.byteLength,
        uploadedAt: new Date().toISOString(),
        etag: sha256,
      };
      await fs.writeFile(metaFor(safeKey), JSON.stringify(meta), 'utf8');
      return {
        key: safeKey,
        size: bytes.byteLength,
        etag: sha256,
        uploadedAt: meta.uploadedAt,
        contentType: options?.contentType ?? null,
        metadata,
      };
    },
    async getObject(key) {
      const safeKey = requireSafeKey(key);
      const info = await infoFor(safeKey);
      if (!info) return null;
      const target = fileFor(safeKey);
      // Stream from disk rather than buffering twice for large local reads.
      // Dynamic local path by design (dev/test backend only): opt out of
      // Turbopack whole-project tracing for this call.
      const nodeStream = createReadStream(/*turbopackIgnore: true*/ target);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          nodeStream.on('data', (chunk: unknown) => controller.enqueue(chunk instanceof Uint8Array ? chunk : new TextEncoder().encode(String(chunk))));
          nodeStream.on('end', () => controller.close());
          nodeStream.on('error', (error) => controller.error(error));
        },
        cancel() {
          nodeStream.destroy();
        },
      });
      return { ...info, body };
    },
    async headObject(key) {
      return infoFor(requireSafeKey(key));
    },
    async deleteObject(key) {
      const safeKey = requireSafeKey(key);
      const existed = (await infoFor(safeKey)) !== null;
      if (!existed) return false;
      await fs.rm(fileFor(safeKey), { force: true });
      await fs.rm(metaFor(safeKey), { force: true });
      return true;
    },
    async listObjects(prefix) {
      const safePrefix = prefix ? requireSafeKey(prefix) : '';
      const baseDir = safePrefix ? fileFor(safePrefix) : rootDir;
      const startParts = safePrefix ? safePrefix.split('/') : [];
      const keys = await walk(baseDir, startParts);
      const infos: StoredObjectInfo[] = [];
      for (const key of keys.sort()) {
        const info = await infoFor(key);
        if (info) infos.push(info);
      }
      return infos;
    },
  };
}

// ----------------------------------------------------------------------------
//  Default backend resolution + backups bucket accessor
// ----------------------------------------------------------------------------

/** The bucket bound to this Worker, or null outside Workers / unprovisioned. */
export function getStorageBucket(): R2BucketLike | null {
  return getCloudflareBindings()?.ERP_STORAGE_BUCKET ?? null;
}

/** The encrypted-backups bucket (pg_dump pipeline), or null when unbound. */
export function getBackupsBucket(): R2BucketLike | null {
  return getCloudflareBindings()?.ERP_BACKUPS_BUCKET ?? null;
}

/** Backend for the current runtime: R2 on Workers, local fs elsewhere. */
export function getStorageBackend(): StorageBackend {
  const bucket = getStorageBucket();
  return bucket ? createR2StorageBackend(bucket) : createLocalFsStorageBackend(localStorageRoot());
}

export function storageBackendKind(): 'r2' | 'local-fs' {
  return getStorageBucket() ? 'r2' : 'local-fs';
}

// ----------------------------------------------------------------------------
//  Unified API (delegates to the runtime backend on every call so the
//  Wrangler dev/platform-proxy bindings and test env overrides resolve live)
// ----------------------------------------------------------------------------

export function putObject(key: string, body: StorageBodyInput, options?: PutObjectOptions): Promise<StoredObjectInfo> {
  return getStorageBackend().putObject(key, body, options);
}

export function getObject(key: string): Promise<StoredObjectBody | null> {
  return getStorageBackend().getObject(key);
}

export function headObject(key: string): Promise<StoredObjectInfo | null> {
  return getStorageBackend().headObject(key);
}

export function deleteObject(key: string): Promise<boolean> {
  return getStorageBackend().deleteObject(key);
}

export function listObjects(prefix?: string): Promise<StoredObjectInfo[]> {
  return getStorageBackend().listObjects(prefix);
}

/**
 * List encrypted backup archives straight from ERP_BACKUPS_BUCKET.
 * Returns [] outside Workers or before the bucket is provisioned — the
 * BackupArchiveRecord ledger (PostgreSQL) remains the sortable source.
 */
export async function listBackupObjects(prefix = 'postgres/'): Promise<StoredObjectInfo[]> {
  const bucket = getBackupsBucket();
  if (!bucket) return [];
  return createR2StorageBackend(bucket).listObjects(prefix);
}
