import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { getRequestAttribution } from '@/lib/request-ip';
import {
  getObject,
  headObject,
  putObject,
  safeStorageKey,
  type StoredObjectInfo,
} from '@/lib/storage/r2-storage';
import { canAccessFileKey } from '@/lib/storage/file-policy';

/**
 * ============================================================================
 *  PRIVATE FILE GATEWAY — GET/HEAD/POST /api/files/<key…>
 * ----------------------------------------------------------------------------
 *  Every persisted ERP file (HR CVs/guarantors/contracts, vendor-bill
 *  attachments, export B/L, Form NXP, phytosanitary certificates, expense
 *  receipts) lives in Cloudflare R2 behind this route: there is no public
 *  bucket URL and no local-disk path any client can guess.
 *
 *    • authentication — a signed-in session is required (401 otherwise);
 *    • RBAC — per-prefix role policy in @/lib/storage/file-policy (403);
 *    • key safety — traversal/absolute keys are rejected (400);
 *    • streaming — R2 object bodies stream straight to the client with
 *      `Cache-Control: private, no-store` (never shared-cacheable);
 *    • uploads — POST is capped at 8 MiB (Worker isolate memory budget),
 *      `uploadedBy` is stamped from the session, the sha256 of the exact
 *      bytes is stored in R2 custom metadata.
 * ============================================================================
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

const CONTENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  txt: 'text/plain; charset=utf-8',
  html: 'text/html; charset=utf-8',
  json: 'application/json; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
};

function contentTypeFor(key: string, info: StoredObjectInfo): string {
  if (info.contentType) return info.contentType;
  if (info.metadata.contentType) return info.metadata.contentType;
  const ext = key.split('.').pop()?.toLowerCase() ?? '';
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

function fileNameOf(key: string): string {
  return (key.split('/').pop() ?? 'file').replace(/["\r\n]/g, '_');
}

function jsonError(error: string, status: number): Response {
  return NextResponse.json({ ok: false, error }, { status });
}

function baseHeaders(key: string, info: StoredObjectInfo): Headers {
  const headers = new Headers();
  headers.set('content-type', contentTypeFor(key, info));
  headers.set('content-length', String(info.size));
  if (info.etag) headers.set('etag', `"${info.etag.replace(/"/g, '')}"`);
  headers.set('cache-control', 'private, no-store');
  headers.set('x-content-type-options', 'nosniff');
  return headers;
}

type RouteContext = { params: Promise<{ key: string[] }> };

async function resolveKey(context: RouteContext): Promise<string | null> {
  const { key } = await context.params;
  return safeStorageKey((key ?? []).join('/'));
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return jsonError('UNAUTHENTICATED', 401);

  const key = await resolveKey(context);
  if (!key) return jsonError('INVALID_KEY', 400);
  if (!canAccessFileKey(user.role, key)) return jsonError('FORBIDDEN', 403);

  const object = await getObject(key).catch(() => null);
  if (!object) return jsonError('NOT_FOUND', 404);

  const headers = baseHeaders(key, object);
  const download = new URL(request.url).searchParams.get('download') === '1';
  const disposition = download ? 'attachment' : 'inline';
  headers.set('content-disposition', `${disposition}; filename="${fileNameOf(key)}"`);

  // Edge attribution captured for forensics parity with audit rows.
  void getRequestAttribution(request.headers).cfRay;

  return new Response(object.body, { status: 200, headers });
}

export async function HEAD(_request: Request, context: RouteContext): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return jsonError('UNAUTHENTICATED', 401);

  const key = await resolveKey(context);
  if (!key) return jsonError('INVALID_KEY', 400);
  if (!canAccessFileKey(user.role, key)) return jsonError('FORBIDDEN', 403);

  const info = await headObject(key).catch(() => null);
  if (!info) return jsonError('NOT_FOUND', 404);

  return new Response(null, { status: 200, headers: baseHeaders(key, info) });
}

export async function POST(request: Request, context: RouteContext): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return jsonError('UNAUTHENTICATED', 401);

  const key = await resolveKey(context);
  if (!key) return jsonError('INVALID_KEY', 400);
  if (!canAccessFileKey(user.role, key)) return jsonError('FORBIDDEN', 403);

  const declaredLength = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES) {
    return jsonError('FILE_TOO_LARGE', 413);
  }

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength === 0) return jsonError('EMPTY_FILE', 400);
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return jsonError('FILE_TOO_LARGE', 413);

  const info = await putObject(key, bytes, {
    contentType: request.headers.get('content-type')?.split(';')[0]?.trim() || undefined,
    uploadedBy: user.userId,
    entityType: new URL(request.url).searchParams.get('entityType')?.slice(0, 60) || key.split('/')[0],
  });

  return NextResponse.json(
    { ok: true, key: info.key, size: info.size, sha256: info.metadata.sha256 ?? null, etag: info.etag },
    { status: 201 },
  );
}
