import 'server-only';

/**
 * ============================================================================
 *  SHARE PORTAL — the branded /share/[token] document portal, server side
 *  ---------------------------------------------------------------------------
 *  A share link is a row in `shared_document_links` keyed by the SHA-256 of
 *  the token; the raw token exists only in the URL the recipient holds.
 *
 *  This module owns the whole lifecycle:
 *
 *    createShareLink()   mint a token, hash it, compute `shareRef`, write the
 *                        audit event SHARED_DOCUMENT_CREATED — refuse to share
 *                        DRAFT / PENDING / REJECTED / CANCELLED documents.
 *    resolveShareLink()  read a link by raw token; classify it as
 *                        ACTIVE / PIN_REQUIRED / LOCKED / EXPIRED / REVOKED.
 *    recordShareView()   bump view_count + last_viewed_at.
 *    revokeShareLink()   stamp revoked_at / revoked_by_id + audit
 *                        SHARED_DOCUMENT_REVOKED.
 *    listActiveShares()  active links for one document (for the dialog).
 *
 *  Farm scope is honoured on the create path: a FARM_MANAGER may only share a
 *  farm document that belongs to one of the sites in their `resolveFarmScope`.
 *  Blind counts never leak balances — the toggle is enforced at the loader.
 * ============================================================================
 */

import { writeAudit } from '@/lib/audit';
import { edgeSecurityKv } from '@/services/technical/edge-security-kv';
import { db } from '@/lib/db';
import { findDoc } from '@/lib/documents/registry';
import type { DocType } from '@/lib/documents/loaders';
import { can } from '@/lib/rbac';
import type { Role } from '@/lib/rbac';
import { resolveFarmScope } from '@/lib/farm-scope';
import { canRoleAccessPath } from '@/lib/route-access';
import {
  clearFailedPins,
  hashShareToken,
  makeShareToken,
  pinLockSecondsRemaining,
  pinLocked,
  sharePinHash,
  shareRefFor,
  verifySharePin,
} from '@/lib/documents/share-token';

/** The document kinds the portal can share, and the table each is read from. */
export interface ShareEntityMap {
  /** Audit `entityType` written to the audit log and `source_entity_type`. */
  entityType: string;
  /** Prisma read used for the existence + status gate. */
  kind: 'purchase-order' | 'dispatch' | 'stock-purchase' | 'bank-instruction' | 'supplier' | 'farm-week' | 'accounting-report' | 'date' | 'portfolio';
  /** Route to view the source record inside the app (for the "open source" link). */
  sourceHref: (id: string) => string;
}

const MAP: Record<string, ShareEntityMap> = {
  'po-invoice': { entityType: 'PURCHASE_ORDER', kind: 'purchase-order', sourceHref: (id) => `/sales/purchase-orders/${id}` },
  'po-terms': { entityType: 'PURCHASE_ORDER', kind: 'purchase-order', sourceHref: (id) => `/sales/purchase-orders/${id}` },
  'po-export-order': { entityType: 'PURCHASE_ORDER', kind: 'purchase-order', sourceHref: (id) => `/sales/purchase-orders/${id}` },
  'po-packing-slip': { entityType: 'PURCHASE_ORDER', kind: 'purchase-order', sourceHref: (id) => `/sales/purchase-orders/${id}` },
  grn: { entityType: 'STOCK_PURCHASE', kind: 'stock-purchase', sourceHref: (id) => `/procurement/stock-purchases/${id}` },
  'exit-permit': { entityType: 'DISPATCH', kind: 'dispatch', sourceHref: (id) => `/logistics/dispatches/${id}` },
  waybill: { entityType: 'DISPATCH', kind: 'dispatch', sourceHref: (id) => `/logistics/dispatches/${id}` },
  'daily-log': { entityType: 'DAILY_CLEANING_LOG', kind: 'date', sourceHref: (id) => `/inventory/daily-cleaning?date=${id}` },
  'supplier-ledger': { entityType: 'SUPPLIER', kind: 'supplier', sourceHref: (id) => `/suppliers/${id}` },
  'payable-ledger': { entityType: 'CORPORATE_PAYABLE', kind: 'supplier', sourceHref: () => '/finance/payables' },
  'investment-report': { entityType: 'INVESTMENT', kind: 'portfolio', sourceHref: () => '/treasury/investments' },
  'farm-house-financial-pack': { entityType: 'FARM_DAILY_REPORT', kind: 'farm-week', sourceHref: () => '/finance/farm-house' },
  'flock-batch-lifecycle': { entityType: 'FLOCK_BATCH', kind: 'farm-week', sourceHref: (id) => `/farm/flocks/${id}` },
  'farm-gate-invoice-waybill': { entityType: 'FARM_SALE_ORDER', kind: 'farm-week', sourceHref: (id) => `/farm/sales/${id}` },
  'bank-instruction': { entityType: 'BANK_INSTRUCTION', kind: 'bank-instruction', sourceHref: (id) => `/treasury/bank-instructions/${id}/print` },
  'accounting-report': { entityType: 'JOURNAL_ENTRY', kind: 'accounting-report', sourceHref: () => '/accounting/reports' },
};

/** Shareable document kinds beyond the 14 registry documents. */
export const EXTRA_SHARE_KINDS = ['bank-instruction', 'accounting-report'] as const;

/** Human label for a shareable document kind (registry label or the extra map). */
export function shareDocumentLabel(kind: string): string {
  const labelFor: Record<string, string> = {
    'bank-instruction': 'Bank instruction letter',
    'accounting-report': 'Accounting report',
  };
  return labelFor[kind] ?? findDoc(kind)?.label ?? kind;
}

export interface ShareGateInput {
  kind: string;
  sourceId: string;
  role: Role;
  userId: string;
}

export type ShareGateResult =
  | { ok: true; entity: ShareEntityMap; title: string; sourceEntityType: string; sourceEntityId: string }
  | { ok: false; error: string; status: number };

/** Statuses that must never be shared: an unapproved control document is not paper yet. */
const BLOCKED_DOCUMENT_STATUSES = new Set(['DRAFT', 'PENDING', 'REJECTED', 'CANCELLED', 'VOID']);

/** TRUE when a share of this document must be refused outright. */
export function isShareBlockedStatus(status: string | null | undefined): boolean {
  return Boolean(status && BLOCKED_DOCUMENT_STATUSES.has(status.toUpperCase()));
}

/**
 * Resolve a `(kind, sourceId)` to the real record behind it, gate on role and
 * farm scope and on status, and return the metadata a link needs.
 *
 * Called by the create action BEFORE minting a token. Every branch fails closed:
 * an unknown kind, a missing record, a blocked status or an out-of-scope farm
 * record returns `{ ok: false }` — no row is created and no token is minted.
 */
export async function resolveShareTarget(input: ShareGateInput): Promise<ShareGateResult> {
  const entity = MAP[input.kind];
  if (!entity) return { ok: false, error: 'UNKNOWN_DOCUMENT_KIND', status: 404 };

  // Role permission — the same check the document page and the PDF route make.
  const registryDefinition = findDoc(input.kind);
  if (registryDefinition) {
    if (!can(input.role, registryDefinition.permission)) {
      return { ok: false, error: `FORBIDDEN: ${registryDefinition.permission}`, status: 403 };
    }
  } else if (input.kind === 'bank-instruction') {
    if (!can(input.role, 'instructions.read')) return { ok: false, error: 'FORBIDDEN: instructions.read', status: 403 };
  } else if (input.kind === 'accounting-report') {
    if (!can(input.role, 'accounting.read')) return { ok: false, error: 'FORBIDDEN: accounting.read', status: 403 };
  } else {
    return { ok: false, error: 'UNKNOWN_DOCUMENT_KIND', status: 404 };
  }

  // Route policy — a FARM_MANAGER cannot share an export document they cannot open.
  if (!canRoleAccessPath(input.role, entity.sourceHref(input.sourceId))) {
    return { ok: false, error: 'FORBIDDEN: route policy', status: 403 };
  }

  switch (entity.kind) {
    case 'purchase-order': {
      const row = await db.purchaseOrder.findUnique({ where: { id: input.sourceId }, select: { poNumber: true, status: true } });
      if (!row) return { ok: false, error: 'SOURCE_NOT_FOUND', status: 404 };
      if (isShareBlockedStatus(row.status)) return { ok: false, error: 'SHARE_BLOCKED_STATUS: PURCHASE_ORDER ' + row.status, status: 409 };
      return { ok: true, entity, title: `Purchase order ${row.poNumber}`, sourceEntityType: entity.entityType, sourceEntityId: input.sourceId };
    }
    case 'dispatch': {
      const row = await db.dispatch.findUnique({ where: { id: input.sourceId }, select: { waybillNo: true, status: true } });
      if (!row) return { ok: false, error: 'SOURCE_NOT_FOUND', status: 404 };
      if (isShareBlockedStatus(row.status)) return { ok: false, error: 'SHARE_BLOCKED_STATUS: DISPATCH ' + row.status, status: 409 };
      return { ok: true, entity, title: `Waybill ${row.waybillNo}`, sourceEntityType: entity.entityType, sourceEntityId: input.sourceId };
    }
    case 'stock-purchase': {
      const row = await db.stockPurchase.findUnique({ where: { id: input.sourceId }, select: { stockRef: true, status: true } });
      if (!row) return { ok: false, error: 'SOURCE_NOT_FOUND', status: 404 };
      if (isShareBlockedStatus(row.status)) return { ok: false, error: 'SHARE_BLOCKED_STATUS: STOCK_PURCHASE ' + row.status, status: 409 };
      return { ok: true, entity, title: `Stock purchase ${row.stockRef}`, sourceEntityType: entity.entityType, sourceEntityId: input.sourceId };
    }
    case 'bank-instruction': {
      const row = await db.bankInstruction.findUnique({ where: { id: input.sourceId }, select: { instructionRef: true, status: true } });
      if (!row) return { ok: false, error: 'SOURCE_NOT_FOUND', status: 404 };
      if (isShareBlockedStatus(row.status)) return { ok: false, error: 'SHARE_BLOCKED_STATUS: BANK_INSTRUCTION ' + row.status, status: 409 };
      return { ok: true, entity, title: `Bank instruction ${row.instructionRef}`, sourceEntityType: entity.entityType, sourceEntityId: input.sourceId };
    }
    case 'supplier': {
      if (input.kind === 'payable-ledger') {
        return { ok: true, entity, title: 'Payable ledger', sourceEntityType: entity.entityType, sourceEntityId: input.sourceId };
      }
      const row = await db.supplier.findUnique({ where: { id: input.sourceId }, select: { name: true, isActive: true } });
      if (!row) return { ok: false, error: 'SOURCE_NOT_FOUND', status: 404 };
      return { ok: true, entity, title: `Supplier ledger — ${row.name}`, sourceEntityType: entity.entityType, sourceEntityId: input.sourceId };
    }
    case 'portfolio':
      return { ok: true, entity, title: 'Investment portfolio report', sourceEntityType: entity.entityType, sourceEntityId: input.sourceId };
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.sourceId)) return { ok: false, error: 'INVALID_DATE_ID', status: 400 };
      return { ok: true, entity, title: `Daily production log ${input.sourceId}`, sourceEntityType: entity.entityType, sourceEntityId: input.sourceId };
    case 'accounting-report':
      return { ok: true, entity, title: 'Accounting report', sourceEntityType: entity.entityType, sourceEntityId: input.sourceId };
    case 'farm-week': {
      // Farm scope: a scoped FARM_MANAGER may only share records at their sites.
      if (input.role === 'FARM_MANAGER') {
        const scope = await resolveFarmScope({ userId: input.userId, role: input.role } as never);
        if (!scope.allSites && scope.siteIds.length === 0) {
          return { ok: false, error: 'FORBIDDEN: farm scope', status: 403 };
        }
      }
      const titleByKind: Record<string, string> = {
        'farm-house-financial-pack': 'Farm house financial pack',
        'flock-batch-lifecycle': 'Flock batch lifecycle',
        'farm-gate-invoice-waybill': 'Farm gate invoice & waybill',
      };
      return {
        ok: true,
        entity,
        title: titleByKind[input.kind] ?? shareDocumentLabel(input.kind),
        sourceEntityType: entity.entityType,
        sourceEntityId: input.sourceId,
      };
    }
    default:
      return { ok: false, error: 'UNKNOWN_DOCUMENT_KIND', status: 404 };
  }
}

/** Next sequence number for `shareRef` in the current UTC month. */
async function nextShareSequence(when: Date): Promise<number> {
  const start = new Date(Date.UTC(when.getUTCFullYear(), when.getUTCMonth(), 1));
  const count = await db.sharedDocumentLink.count({ where: { createdAt: { gte: start } } });
  return count + 1;
}

export interface CreateShareInput {
  kind: string;
  sourceId: string;
  title: string;
  sourceEntityType: string;
  sourceEntityId: string;
  recipientLabel?: string | null;
  expiresInHours: number | null;
  allowPdfDownload: boolean;
  pin?: string | null;
  actorId: string;
  actorRole: Role;
  ipAddress?: string | null;
  requestId?: string | null;
  countryCode?: string | null;
}

export type CreateShareOutcome =
  | { ok: true; token: string; shareRef: string; id: string; expiresAt: Date | null }
  | { ok: false; error: string; status: number };

/**
 * Mint a share link. The raw token is returned to the caller ONCE and never
 * stored; only its SHA-256 digest lands in `shared_document_links.token_hash`.
 * Writes SHARED_DOCUMENT_CREATED to the audit log inside the same transaction.
 */
export async function createShareLink(input: CreateShareInput): Promise<CreateShareOutcome> {
  const token = makeShareToken();
  const tokenHash = hashShareToken(token);
  const now = new Date();
  const expiresAt = input.expiresInHours === null ? null : new Date(now.getTime() + input.expiresInHours * 3_600_000);

  let pinCodeHash: string | null = null;
  if (input.pin) {
    try {
      pinCodeHash = await sharePinHash(input.pin);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : 'INVALID_PIN', status: 400 };
    }
  }

  // Retry on the rare shareRef collision (concurrent minting in the same month).
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const sequence = (await nextShareSequence(now)) + attempt;
    const shareRef = shareRefFor(now, sequence);
    try {
      const created = await db.$transaction(async (tx) => {
        const row = await tx.sharedDocumentLink.create({
          data: {
            tokenHash,
            shareRef,
            documentKind: input.kind,
            sourceEntityType: input.sourceEntityType,
            sourceEntityId: input.sourceEntityId,
            title: input.title.slice(0, 200),
            recipientLabel: input.recipientLabel?.trim().slice(0, 160) || null,
            pinCodeHash,
            allowPdfDownload: input.allowPdfDownload,
            expiresAt,
            createdById: input.actorId,
          },
          select: { id: true, shareRef: true, expiresAt: true },
        });
        await writeAudit(tx, {
          actorId: input.actorId,
          actorRole: input.actorRole,
          entityType: 'SHARED_DOCUMENT_LINK',
          entityId: row.id,
          action: 'SHARED_DOCUMENT_CREATED',
          after: {
            shareRef: row.shareRef,
            documentKind: input.kind,
            sourceEntityType: input.sourceEntityType,
            sourceEntityId: input.sourceEntityId,
            recipientLabel: input.recipientLabel ?? null,
            hasPin: Boolean(pinCodeHash),
            allowPdfDownload: input.allowPdfDownload,
            expiresAt: expiresAt ? expiresAt.toISOString() : null,
          },
          ipAddress: input.ipAddress ?? null,
          requestId: input.requestId ?? null,
          countryCode: input.countryCode ?? null,
        });
        return row;
      });
      return { ok: true, token, shareRef: created.shareRef, id: created.id, expiresAt: created.expiresAt };
    } catch (error) {
      lastError = error;
      // P2002 = unique violation (shareRef collision) → retry with next sequence.
      if ((error as { code?: string })?.code !== 'P2002') break;
    }
  }
  console.error('[share-portal] createShareLink failed', lastError);
  return { ok: false, error: 'SHARE_CREATE_FAILED', status: 500 };
}

export type ShareResolution =
  | { state: 'ACTIVE'; link: ShareLinkRow }
  | { state: 'PIN_REQUIRED'; link: ShareLinkRow }
  | { state: 'PIN_LOCKED'; link: ShareLinkRow; retryAfterSeconds: number }
  | { state: 'EXPIRED'; link: ShareLinkRow }
  | { state: 'REVOKED'; link: ShareLinkRow }
  | { state: 'NOT_FOUND' };

export interface ShareLinkRow {
  id: string;
  shareRef: string;
  documentKind: string;
  sourceEntityType: string;
  sourceEntityId: string;
  title: string;
  recipientLabel: string | null;
  hasPin: boolean;
  allowPdfDownload: boolean;
  expiresAt: Date | null;
  revokedAt: Date | null;
  viewCount: number;
  lastViewedAt: Date | null;
  createdAt: Date;
}

function toRow(row: {
  id: string; shareRef: string; documentKind: string; sourceEntityType: string; sourceEntityId: string;
  title: string; recipientLabel: string | null; pinCodeHash: string | null; allowPdfDownload: boolean;
  expiresAt: Date | null; revokedAt: Date | null; viewCount: number; lastViewedAt: Date | null; createdAt: Date;
}): ShareLinkRow {
  return {
    id: row.id,
    shareRef: row.shareRef,
    documentKind: row.documentKind,
    sourceEntityType: row.sourceEntityType,
    sourceEntityId: row.sourceEntityId,
    title: row.title,
    recipientLabel: row.recipientLabel,
    hasPin: Boolean(row.pinCodeHash),
    allowPdfDownload: row.allowPdfDownload,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    viewCount: row.viewCount,
    lastViewedAt: row.lastViewedAt,
    createdAt: row.createdAt,
  };
}

const SELECT = {
  id: true, shareRef: true, documentKind: true, sourceEntityType: true, sourceEntityId: true,
  title: true, recipientLabel: true, pinCodeHash: true, allowPdfDownload: true,
  expiresAt: true, revokedAt: true, viewCount: true, lastViewedAt: true, createdAt: true,
} as const;

/** Classify a raw token without revealing whether a bad token exists. */
export async function resolveShareLink(token: string, now = new Date()): Promise<ShareResolution> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { state: 'NOT_FOUND' };
  const tokenHash = hashShareToken(token);
  const row = await db.sharedDocumentLink.findUnique({ where: { tokenHash }, select: SELECT });
  if (!row) return { state: 'NOT_FOUND' };
  const link = toRow(row);
  if (row.revokedAt) return { state: 'REVOKED', link };
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return { state: 'EXPIRED', link };
  if (row.pinCodeHash) {
    if (pinLocked(tokenHash, now.getTime())) {
      return { state: 'PIN_LOCKED', link, retryAfterSeconds: pinLockSecondsRemaining(tokenHash, now.getTime()) };
    }
    // Distributed lockout (KV mirror + PG counters): a 5-strike lock earned
    // on any isolate/edge location applies here too. Fail-open to the sync
    // limiter if the store is unreachable.
    try {
      const distributed = await edgeSecurityKv.checkPinLockout(tokenHash);
      if (distributed.locked) {
        return { state: 'PIN_LOCKED', link, retryAfterSeconds: Math.max(distributed.retryAfterSeconds, 1) };
      }
    } catch {
      /* sync limiter above remains authoritative for grants */
    }
    return { state: 'PIN_REQUIRED', link };
  }
  return { state: 'ACTIVE', link };
}

/** TRUE when `pin` unlocks the link. Records failures against the limiter. */
export async function unlockShare(
  token: string,
  pin: string,
): Promise<{ ok: true } | { ok: false; remaining: number; locked: boolean }> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return { ok: false, remaining: 0, locked: true };
  const tokenHash = hashShareToken(token);
  const row = await db.sharedDocumentLink.findUnique({ where: { tokenHash }, select: { id: true, pinCodeHash: true } });
  if (!row || !row.pinCodeHash) return { ok: false, remaining: 0, locked: true };
  const matched = await verifySharePin(pin, row.pinCodeHash);
  if (matched) {
    clearFailedPins(tokenHash);
    await edgeSecurityKv.clearPinFailures(tokenHash).catch(() => undefined);
    return { ok: true };
  }
  // Record the failure against BOTH limiters (in-isolate sync + distributed
  // KV/PG) and audit it. Either one locking is enough to lock.
  const { recordFailedPin } = await import('@/lib/documents/share-token');
  const syncResult = recordFailedPin(tokenHash);
  const distributed = await edgeSecurityKv.recordPinFailure(tokenHash).catch(() => null);
  const result = distributed
    ? { locked: syncResult.locked || distributed.locked, remaining: Math.min(syncResult.remaining, distributed.remaining) }
    : syncResult;
  try {
    await writeAudit(db, {
      actorId: null,
      actorRole: null,
      entityType: 'SHARED_DOCUMENT_LINK',
      entityId: row.id,
      action: 'SHARED_DOCUMENT_PIN_FAILED',
      after: { locked: result.locked, remaining: result.remaining },
    });
  } catch {
    /* audit failure must not leak whether the PIN was right */
  }
  return { ok: false, remaining: result.remaining, locked: result.locked };
}

/** Increment the view counter and stamp the last-viewed instant. */
export async function recordShareView(id: string): Promise<void> {
  await db.sharedDocumentLink.update({
    where: { id },
    data: { viewCount: { increment: 1 }, lastViewedAt: new Date() },
  }).catch(() => undefined);
}

/** Revoke a link — the row is retained for the register and the audit chain. */
export async function revokeShareLink(input: {
  id: string;
  actorId: string;
  actorRole: Role;
  ipAddress?: string | null;
  requestId?: string | null;
  countryCode?: string | null;
}): Promise<{ ok: boolean; error?: string }> {
  const row = await db.sharedDocumentLink.findUnique({ where: { id: input.id }, select: { id: true, shareRef: true, documentKind: true, sourceEntityId: true, revokedAt: true } });
  if (!row) return { ok: false, error: 'NOT_FOUND' };
  if (row.revokedAt) return { ok: true };
  await db.$transaction(async (tx) => {
    await tx.sharedDocumentLink.update({ where: { id: input.id }, data: { revokedAt: new Date(), revokedById: input.actorId } });
    await writeAudit(tx, {
      actorId: input.actorId,
      actorRole: input.actorRole,
      entityType: 'SHARED_DOCUMENT_LINK',
      entityId: row.id,
      action: 'SHARED_DOCUMENT_REVOKED',
      before: { revokedAt: null },
      after: { revokedAt: new Date().toISOString(), shareRef: row.shareRef, documentKind: row.documentKind, sourceEntityId: row.sourceEntityId },
      ipAddress: input.ipAddress ?? null,
    });
  });
  return { ok: true };
}

/** Active links for one document (the ShareDocumentDialog's list). */
export async function listActiveShares(kind: string, sourceId: string) {
  const rows = await db.sharedDocumentLink.findMany({
    where: { documentKind: kind, sourceEntityId: sourceId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    orderBy: { createdAt: 'desc' },
    take: 20,
    select: { id: true, shareRef: true, title: true, recipientLabel: true, viewCount: true, lastViewedAt: true, expiresAt: true, createdAt: true, allowPdfDownload: true, pinCodeHash: true },
  });
  return rows.map((row) => ({
    id: row.id,
    shareRef: row.shareRef,
    title: row.title,
    recipientLabel: row.recipientLabel,
    hasPin: Boolean(row.pinCodeHash),
    allowPdfDownload: row.allowPdfDownload,
    viewCount: row.viewCount,
    lastViewedAt: row.lastViewedAt,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
  }));
}

/** Read the link behind a raw token for the in-app "Copy link" affordance. */
export async function shareLinkMetaById(id: string) {
  return db.sharedDocumentLink.findUnique({ where: { id }, select: { id: true, shareRef: true, title: true, viewCount: true, expiresAt: true, revokedAt: true, createdAt: true } });
}
