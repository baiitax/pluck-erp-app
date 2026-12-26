/**
 * Audit trail helper. Writes are append-only (a trigger rejects UPDATE and
 * DELETE on `audit_logs`). Every approval / financial mutation calls
 * `writeAudit` inside the same `prisma.$transaction` as the change itself so
 * the audit row and the mutation commit or roll back together.
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

export interface AuditEntryInput {
  actorId: string | null;
  actorRole: string | null;
  entityType: string;
  entityId: string;
  action: string;
  before?: unknown;
  after?: unknown;
  /** Request origin, when the caller can supply it (stock overrides record it). */
  ipAddress?: string | null;
  /** Cloudflare Ray ID (cf-ray) for cross-system correlation, when present. */
  requestId?: string | null;
  /** Client country (cf-ipcountry, ISO-2), when present. */
  countryCode?: string | null;
}

export async function writeAudit(db: Db, entry: AuditEntryInput): Promise<void> {
  await db.auditLog.create({
    data: {
      actorId: entry.actorId,
      actorRole: (entry.actorRole ?? undefined) as never,
      entityType: entry.entityType,
      entityId: entry.entityId,
      action: entry.action,
      beforeJson: (entry.before ?? undefined) as Prisma.InputJsonValue | undefined,
      afterJson: (entry.after ?? undefined) as Prisma.InputJsonValue | undefined,
      ipAddress: entry.ipAddress ?? null,
      ...(entry.requestId ? { requestId: entry.requestId.slice(0, 80) } : {}),
      ...(entry.countryCode ? { countryCode: entry.countryCode.slice(0, 2).toUpperCase() } : {}),
    },
  });
}
