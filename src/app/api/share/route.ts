import { NextResponse } from 'next/server';
import { z } from 'zod';

import { getCurrentUser } from '@/lib/auth';
import { sameOrigin } from '@/lib/request-origin';
import { getRequestAttribution } from '@/lib/request-ip';
import {
  createShareLink,
  revokeShareLink,
  resolveShareTarget,
} from '@/lib/documents/share-portal';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/share — mint a branded /share/[token] link.
 * DELETE /api/share?id=<uuid> — revoke one.
 *
 * The token is returned ONCE in the POST response and never stored in clear:
 * `shared_document_links` keeps only its SHA-256 digest. Both verbs are state
 * changes on the strength of the session cookie, so both require a same-origin
 * request (Route Handlers do not get Next's Server Action CSRF check).
 */
const CreateInput = z.object({
  kind: z.string().trim().min(2).max(60),
  sourceId: z.string().trim().min(1).max(80),
  recipientLabel: z.string().trim().max(160).optional().or(z.literal('')),
  expiresInHours: z.union([z.literal(24), z.literal(168), z.literal(720), z.number().int().min(1).max(24 * 90)]).nullable(),
  allowPdfDownload: z.boolean().default(true),
  pin: z.string().trim().regex(/^\d{6}$/).optional().or(z.literal('')),
});

export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return NextResponse.json({ ok: false, error: 'INVALID_ORIGIN' }, { status: 403 });

  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'INVALID_JSON' }, { status: 400 });
  }
  const parsed = CreateInput.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'INVALID_INPUT' }, { status: 400 });
  }
  const data = parsed.data;

  // Gate: role, route policy, farm scope, record existence and document status.
  const gate = await resolveShareTarget({
    kind: data.kind,
    sourceId: data.sourceId,
    role: user.role,
    userId: user.userId,
  });
  if (!gate.ok) return NextResponse.json({ ok: false, error: gate.error }, { status: gate.status });

  const outcome = await createShareLink({
    kind: data.kind,
    sourceId: data.sourceId,
    title: gate.title,
    sourceEntityType: gate.sourceEntityType,
    sourceEntityId: gate.sourceEntityId,
    recipientLabel: data.recipientLabel || null,
    expiresInHours: data.expiresInHours,
    allowPdfDownload: data.allowPdfDownload,
    pin: data.pin || null,
    actorId: user.userId,
    actorRole: user.role,
    ipAddress: getRequestAttribution(request.headers).ipAddress,
    requestId: getRequestAttribution(request.headers).requestId,
    countryCode: getRequestAttribution(request.headers).countryCode,
  });
  if (!outcome.ok) return NextResponse.json({ ok: false, error: outcome.error }, { status: outcome.status });

  const origin = request.headers.get('x-forwarded-proto') && request.headers.get('x-forwarded-host')
    ? `${request.headers.get('x-forwarded-proto')}://${request.headers.get('x-forwarded-host')}`
    : new URL(request.url).origin;
  const url = `${origin}/share/${outcome.token}`;

  return NextResponse.json(
    {
      ok: true,
      url,
      shareRef: outcome.shareRef,
      id: outcome.id,
      expiresAt: outcome.expiresAt ? outcome.expiresAt.toISOString() : null,
      requiresPin: Boolean(data.pin),
    },
    { status: 201 },
  );
}

export async function DELETE(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return NextResponse.json({ ok: false, error: 'INVALID_ORIGIN' }, { status: 403 });

  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });

  const id = new URL(request.url).searchParams.get('id')?.trim();
  if (!id) return NextResponse.json({ ok: false, error: 'MISSING_SHARE_ID' }, { status: 400 });

  const result = await revokeShareLink({
    id,
    actorId: user.userId,
    actorRole: user.role,
    ipAddress: getRequestAttribution(request.headers).ipAddress,
    requestId: getRequestAttribution(request.headers).requestId,
    countryCode: getRequestAttribution(request.headers).countryCode,
  });
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error ?? 'REVOKE_FAILED' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
