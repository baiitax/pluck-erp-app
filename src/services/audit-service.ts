/**
 * ============================================================================
 *  AUDIT SERVICE — immutable, transaction-scoped audit trail
 *  ---------------------------------------------------------------------------
 *  `recordAuditLog(tx, entry)` MUST be called with the Prisma transaction
 *  client that also performs the financial mutation, so the audit row and the
 *  change commit or roll back together. The `audit_logs` table is append-only
 *  (BEFORE UPDATE/DELETE + BEFORE TRUNCATE triggers raise in
 *  prisma/migrations/0003_phase2_constraints/migration.sql), so an audit row can never
 *  be rewritten after the fact.
 *
 *  `src/lib/audit.ts#writeAudit` is the thin internal wrapper used by the
 *  Server Actions; this service is the public, typed entry point for engines
 *  and scripts. Both write the same rows to the same table.
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import type { Role } from '@/lib/rbac';

/** Either the root client or an interactive transaction client. */
export type AuditDb = PrismaClient | Prisma.TransactionClient;

export interface RecordAuditLogInput {
  /** Acting user id. NULL only for system/ETL postings. */
  actorId: string | null;
  /** Acting role at the time of the action. Defaults to the user's role. */
  actorRole?: Role | null;
  /** Domain entity type, e.g. 'STOCK_PURCHASE', 'PURCHASE_ORDER'. */
  entityType: string;
  /** Entity primary key or natural ref. */
  entityId: string;
  /** Verb, e.g. 'CREATE', 'APPROVE', 'POST', 'ETL_IMPORT'. */
  action: string;
  /** State before the change (serialised to JSON). */
  before?: unknown;
  /** State after the change (serialised to JSON). */
  after?: unknown;
  /** Optional request origin for network-level forensics. */
  ipAddress?: string | null;
  /** Cloudflare Ray ID (cf-ray); stored as audit_logs.request_id. */
  requestId?: string | null;
  /** Client country (cf-ipcountry ISO-2); stored as audit_logs.country_code. */
  countryCode?: string | null;
}

/**
 * Append one immutable audit row inside the caller's transaction.
 *
 * The JSON payloads are normalised through `JSON.parse(JSON.stringify(...))`
 * so that `Decimal` instances, `Date`s and Prisma records serialise
 * deterministically (Decimal → string) instead of tripping the JSON encoder.
 */
export async function recordAuditLog(
  tx: AuditDb,
  entry: RecordAuditLogInput,
): Promise<{ id: string; createdAt: Date }> {
  const beforeJson = toJsonValue(entry.before);
  const afterJson = toJsonValue(entry.after);

  const row = await tx.auditLog.create({
    data: {
      actorId: entry.actorId,
      actorRole: (entry.actorRole ?? undefined) as never,
      entityType: entry.entityType.slice(0, 60),
      entityId: String(entry.entityId).slice(0, 80),
      action: entry.action.slice(0, 60),
      ...(beforeJson !== undefined ? { beforeJson } : {}),
      ...(afterJson !== undefined ? { afterJson } : {}),
      ...(entry.ipAddress ? { ipAddress: entry.ipAddress.slice(0, 64) } : {}),
      ...(entry.requestId ? { requestId: entry.requestId.slice(0, 80) } : {}),
      ...(entry.countryCode ? { countryCode: entry.countryCode.slice(0, 2).toUpperCase() } : {}),
    },
    select: { id: true, createdAt: true },
  });

  return row;
}

/** Record many audit rows in one round-trip (batch ETL / bulk approvals). */
export async function recordAuditLogMany(
  tx: AuditDb,
  entries: readonly RecordAuditLogInput[],
): Promise<number> {
  if (entries.length === 0) return 0;

  const rows = entries.map((entry) => ({
    actorId: entry.actorId,
    actorRole: (entry.actorRole ?? undefined) as never,
    entityType: entry.entityType.slice(0, 60),
    entityId: String(entry.entityId).slice(0, 80),
    action: entry.action.slice(0, 60),
    beforeJson: toJsonValue(entry.before) ?? undefined,
    afterJson: toJsonValue(entry.after) ?? undefined,
    ipAddress: entry.ipAddress ? entry.ipAddress.slice(0, 64) : null,
    requestId: entry.requestId ? entry.requestId.slice(0, 80) : null,
    countryCode: entry.countryCode ? entry.countryCode.slice(0, 2).toUpperCase() : null,
  }));

  const result = await tx.auditLog.createMany({ data: rows });
  return result.count;
}

/**
 * Normalise an arbitrary value into a `Prisma.InputJsonValue`. `undefined`
 * stays `undefined` (column omitted); `null` is preserved as JSON null.
 */
function toJsonValue(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined) return undefined;
  const serialised: unknown = JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => {
      if (v instanceof Date) return v.toISOString();
      // Prisma Decimal exposes toFixed and a string-y toJSON; normalise to string.
      if (typeof v === 'object' && v !== null && 'toFixed' in v && typeof (v as { toFixed?: unknown }).toFixed === 'function') {
        return String(v);
      }
      return v;
    }),
  );
  return serialised as Prisma.InputJsonValue;
}
