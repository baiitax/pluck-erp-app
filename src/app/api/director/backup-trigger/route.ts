import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { writeAudit } from '@/lib/audit';
import { db } from '@/lib/db';
import { verifyPassword } from '@/lib/password';
import { getRequestAttribution } from '@/lib/request-ip';
import { sameOrigin } from '@/lib/request-origin';

/**
 * ============================================================================
 *  DIRECTOR BACKUP TRIGGER — POST /api/director/backup-trigger
 * ----------------------------------------------------------------------------
 *  Cloudflare Workers cannot spawn `pg_dump`, so a backup is EXECUTED by the
 *  pg_dump container (ops/cloudflare-backup-container, cron-triggered every
 *  6h) or by its GitHub Actions twin. This route is the manual Director
 *  trigger: re-authenticate by password, then wake the configured webhook
 *  (`BACKUP_TRIGGER_WEBHOOK_URL`, secret `CRON_SECRET`). The container/
 *  workflow does the dump → age encryption → R2 upload and writes the
 *  BackupArchiveRecord + RestoreDrillRun rows itself; this route only
 *  records the request in the audit trail and redirects back with ?backup=.
 * ============================================================================
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function back(request: Request, status: string): Response {
  return NextResponse.redirect(new URL(`/settings/database?backup=${status}`, request.url), 303);
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return back(request, 'invalid-origin');

  const user = await getCurrentUser();
  if (!user || user.role !== 'DIRECTOR' || user.mustChangePassword) return back(request, 'denied');

  const webhookUrl = process.env.BACKUP_TRIGGER_WEBHOOK_URL?.trim();
  const secret = process.env.CRON_SECRET?.trim();
  if (!webhookUrl || !secret) return back(request, 'unconfigured');

  const form = await request.formData().catch(() => null);
  const password = String(form?.get('password') ?? '');
  if (!password || password.length > 1024) return back(request, 'password-failed');

  const account = await db.user.findUnique({ where: { id: user.userId }, select: { passwordHash: true } });
  if (!account?.passwordHash || !(await verifyPassword(password, account.passwordHash))) {
    const attribution = getRequestAttribution(request.headers);
    await writeAudit(db, {
      actorId: user.userId,
      actorRole: user.role,
      entityType: 'DATABASE_BACKUP',
      entityId: 'postgresql',
      action: 'DATABASE_BACKUP_TRIGGER_PASSWORD_FAILED',
      ipAddress: attribution.ipAddress,
      requestId: attribution.requestId,
      countryCode: attribution.countryCode,
    }).catch(() => undefined);
    return back(request, 'password-failed');
  }

  const attribution = getRequestAttribution(request.headers);
  await writeAudit(db, {
    actorId: user.userId,
    actorRole: user.role,
    entityType: 'DATABASE_BACKUP',
    entityId: 'postgresql',
    action: 'DATABASE_BACKUP_TRIGGER_REQUESTED',
    after: { webhookConfigured: true },
    ipAddress: attribution.ipAddress,
    requestId: attribution.requestId,
    countryCode: attribution.countryCode,
  }).catch(() => undefined);

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-backup-secret': secret,
        authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({ requestedBy: user.userId, requestedAt: new Date().toISOString() }),
      signal: AbortSignal.timeout(10_000),
    });
    return back(request, response.ok ? 'triggered' : 'failed');
  } catch {
    return back(request, 'failed');
  }
}
