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

const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const FAILSAFE_MARKERS = ['DATA UNAVAILABLE', 'SOURCE QUERY FAILED'];

export type SnapshotOutcome =
  | { ok: true; url: string; token: string; sha256: string; bytes: number; createdAt: string }
  | { ok: false; error: string; status: number };

export function snapshotConfigured(): boolean {
  return Boolean(process.env.DOCUMENTS_WORKER_URL?.trim() && process.env.DOCUMENTS_ARCHIVE_SECRET?.trim());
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
  if (!workerUrl || !secret) {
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

  const query = new URLSearchParams({ type: input.type, ref: input.id, title: input.title, by: input.archivedBy });
  const response = await fetch(`${workerUrl.replace(/\/$/, '')}/_internal/documents?${query}`, {
    method: 'POST',
    headers: { 'x-archive-secret': secret, 'content-type': 'text/html; charset=utf-8' },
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
