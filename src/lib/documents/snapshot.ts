/**
 * Document snapshots — the persisted, shareable counterpart to a live document.
 *
 * A live document (`/documents/<type>/<id>`) is a read of the ledger behind a
 * session cookie: correct, current, and useless to anyone outside the company.
 * A snapshot is the same render, frozen, self-contained and served from R2 by
 * the `pluck-documents` Worker — no session, no database, no app container
 * required to open it.
 *
 * Rules that keep the two honest:
 *   • a snapshot is never silently updated; a new link means a new archive;
 *   • a snapshot that contains the fail-safe (DATA UNAVAILABLE) is refused;
 *   • the hash of the exact bytes archived is returned and recorded, so the
 *     recipient's copy can be proven identical to what was filed.
 */

import type { DocType } from '@/lib/documents/loaders';
import { renderDocumentHtml } from '@/lib/documents/render-html';
import { putObject, storageBackendKind } from '@/lib/storage/r2-storage';

const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const FAILSAFE_MARKERS = ['DATA UNAVAILABLE', 'SOURCE QUERY FAILED'];

export type SnapshotOutcome =
  | { ok: true; url: string; token: string; sha256: string; bytes: number; createdAt: string }
  | { ok: false; error: string; status: number };

export function snapshotConfigured(): boolean {
  // Direct R2 write (Cloudflare Workers runtime) OR the documents-Worker
  // HTTP path (Node runtime). Both land in the same physical bucket, so a
  // snapshot written either way is served by GET /d/:token on that Worker.
  return (
    storageBackendKind() === 'r2' ||
    Boolean(process.env.DOCUMENTS_WORKER_URL?.trim() && process.env.DOCUMENTS_ARCHIVE_SECRET?.trim())
  );
}

const TOKEN_ALPHABET = 'abcdefghijkmnopqrstuvwxyz23456789'; // no 0/1/l/o ambiguity

/** Same token shape the pluck-documents Worker mints (26 chars). */
function newSnapshotToken(): string {
  const bytes = new Uint8Array(26);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => TOKEN_ALPHABET[b % TOKEN_ALPHABET.length]).join('');
}

/**
 * POST the finished document to the documents Worker, which files it in R2 and
 * returns the permanent link.
 */
export async function createDocumentSnapshot(input: {
  origin: string;
  type: DocType;
  id: string;
  title: string;
  archivedBy: string;
}): Promise<SnapshotOutcome> {
  const workerUrl = process.env.DOCUMENTS_WORKER_URL?.trim();
  const secret = process.env.DOCUMENTS_ARCHIVE_SECRET?.trim();
  const directR2 = storageBackendKind() === 'r2';
  if (!directR2 && !(workerUrl && secret)) {
    return { ok: false, error: 'SNAPSHOTS_NOT_CONFIGURED', status: 503 };
  }

  const rendered = await renderDocumentHtml(input.origin, input.type, input.id);
  if (!rendered.ok) {
    return { ok: false, error: rendered.error, status: rendered.error === 'DOCUMENT_NOT_FOUND' ? 404 : 500 };
  }

  const selfContained = rendered.html;
  const upper = selfContained.toUpperCase();
  if (FAILSAFE_MARKERS.some((marker) => upper.includes(marker))) {
    return { ok: false, error: 'DOCUMENT_UNAVAILABLE', status: 409 };
  }

  const bytes = Buffer.byteLength(selfContained, 'utf8');
  if (bytes > MAX_SNAPSHOT_BYTES) return { ok: false, error: 'SNAPSHOT_TOO_LARGE', status: 413 };

  // Cloudflare path: write straight into R2 via the unified storage layer.
  // The pluck-documents Worker serves the same key at /d/:token, so the
  // public link shape is unchanged; without a Worker URL we fall back to
  // the authenticated in-app gateway.
  if (directR2) {
    const token = newSnapshotToken();
    const info = await putObject(`documents/${token}.html`, selfContained, {
      contentType: 'text/html; charset=utf-8',
      uploadedBy: input.archivedBy,
      entityType: input.type,
    });
    return {
      ok: true,
      url: workerUrl ? `${workerUrl.replace(/\/$/, '')}/d/${token}` : `${input.origin}/api/files/documents/${token}.html`,
      token,
      sha256: info.metadata.sha256 ?? '',
      bytes: info.size,
      createdAt: info.uploadedAt ?? new Date().toISOString(),
    };
  }

  const query = new URLSearchParams({ type: input.type, ref: input.id, title: input.title, by: input.archivedBy });
  const response = await fetch(`${workerUrl.replace(/\/$/, '')}/_internal/documents?${query}`, {
    method: 'POST',
    headers: { 'x-archive-secret': secret ?? '', 'content-type': 'text/html; charset=utf-8' },
    body: selfContained,
  });

  const payload = (await response.json().catch(() => null)) as
    | { ok?: boolean; url?: string; token?: string; sha256?: string; bytes?: number; createdAt?: string; error?: string }
    | null;

  if (!response.ok || !payload?.ok || !payload.url) {
    return { ok: false, error: payload?.error ?? `ARCHIVE_HTTP_${response.status}`, status: response.status };
  }

  return {
    ok: true,
    url: payload.url,
    token: payload.token ?? '',
    sha256: payload.sha256 ?? '',
    bytes: payload.bytes ?? bytes,
    createdAt: payload.createdAt ?? new Date().toISOString(),
  };
}
