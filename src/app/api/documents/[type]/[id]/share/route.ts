import { getRequestAttribution } from '@/lib/request-ip';
import { NextResponse } from 'next/server';

import { writeAudit } from '@/lib/audit';
import { db } from '@/lib/db';
import { findDoc } from '@/lib/documents/registry';
import { createDocumentSnapshot, snapshotConfigured } from '@/lib/documents/snapshot';
import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { sameOrigin } from '@/lib/request-origin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/documents/[type]/[id]/share
 *
 * Freezes the document exactly as the signed-in user sees it and files it in
 * R2, returning a public link that opens without a session, a database or the
 * app container. Permission is checked here, so a link can only ever be minted
 * by someone already allowed to read that document; once minted it is
 * unauthenticated by design (that is what makes it shareable).
 *
 * The archive is append-only: revoking a link means deleting the object.
 */
function originOf(request: Request): string | null {
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (!host || host.includes(',')) return null;
  const proto = request.headers.get('x-forwarded-proto') ?? (host.startsWith('localhost') || host.startsWith('127.0.0.1') ? 'http' : 'https');
  return `${proto}://${host}`;
}

export async function POST(request: Request, context: { params: Promise<{ type: string; id: string }> }): Promise<Response> {
  // Minting a public link is a state change on the strength of the session
  // cookie, so it must come from this origin (Server Actions get this check
  // from Next; Route Handlers must do it themselves).
  if (!sameOrigin(request)) return NextResponse.json({ ok: false, error: 'INVALID_ORIGIN' }, { status: 403 });

  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });

  const { type, id: rawId } = await context.params;
  const definition = findDoc(type);
  if (!definition) return NextResponse.json({ ok: false, error: 'UNKNOWN_DOCUMENT_TYPE' }, { status: 404 });
  if (!can(user.role, definition.permission)) {
    return NextResponse.json({ ok: false, error: `FORBIDDEN: ${definition.permission}` }, { status: 403 });
  }
  if (!snapshotConfigured()) {
    return NextResponse.json({ ok: false, error: 'SNAPSHOTS_NOT_CONFIGURED' }, { status: 503 });
  }

  const origin = originOf(request);
  if (!origin) return NextResponse.json({ ok: false, error: 'ORIGIN_UNKNOWN' }, { status: 400 });

  const id = decodeURIComponent(rawId);

  let result;
  try {
    result = await createDocumentSnapshot({
      origin,
      type: definition.type,
      id,
      title: definition.label,
      archivedBy: user.email,
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : 'ARCHIVE_FAILED' },
      { status: 502 },
    );
  }

  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: result.status >= 400 ? result.status : 502 });
  }

  // Record who minted which link: an unauthenticated URL still needs a name on it.
  try {
    await writeAudit(db, {
      actorId: user.userId,
      actorRole: user.role,
      entityType: 'DocumentSnapshot',
      entityId: result.token,
      action: 'DOCUMENT_SNAPSHOT_CREATED',
      after: {
        type: definition.type,
        ref: id,
        url: result.url,
        sha256: result.sha256,
        bytes: result.bytes,
      },
      ipAddress: getRequestAttribution(request.headers).ipAddress,
      requestId: getRequestAttribution(request.headers).requestId,
      countryCode: getRequestAttribution(request.headers).countryCode,
    });
  } catch (error) {
    console.warn('[documents] snapshot created but audit write failed', error);
  }

  return NextResponse.json(
    { ok: true, url: result.url, token: result.token, sha256: result.sha256, bytes: result.bytes, createdAt: result.createdAt },
    { status: 201 },
  );
}
