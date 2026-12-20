'server-only';

/**
 * ============================================================================
 *  PORTAL MODE — the CFO / DIRECTOR Executive ⇄ Accounting workspace switch
 *  ---------------------------------------------------------------------------
 *  Three roles share the same person's day: the Director and CFO run the
 *  business from the executive dashboards, then drop into the Accounting & GL
 *  suite to review bank feeds, reconcile and sign journals. This module owns:
 *
 *    · the cookie read (`pluck_portal_mode` → 'EXECUTIVE' | 'ACCOUNTING'),
 *      defaulting to whichever surface the current route is NOT;
 *    · the badge total for the Accounting mode: `forReviewFeedLines +
 *      draftReconciliations + pendingManualJournals`.
 *
 *  The toggle itself is ONLY for DIRECTOR and CFO. It is absent for
 *  ACCOUNTANT (already accounting-only), HOD, OPERATIONS_STAFF and
 *  FARM_MANAGER (none of them can open the accounting suite at all).
 * ============================================================================
 */

import { cookies } from 'next/headers';

import { db } from '@/lib/db';

export type PortalMode = 'EXECUTIVE' | 'ACCOUNTING';

export const PORTAL_MODE_COOKIE = 'pluck_portal_mode';

/** The roles that see the Executive ⇄ Accounting toggle. */
export const PORTAL_TOGGLE_ROLES = ['DIRECTOR', 'CFO'] as const;

export function canUsePortalToggle(role: string): boolean {
  return (PORTAL_TOGGLE_ROLES as readonly string[]).includes(role);
}

/** Where the Executive mode lands for each role that has the toggle. */
export function executiveLanding(role: string): string {
  return role === 'DIRECTOR' ? '/dashboard/executive' : '/';
}

/** The accounting suite landing for the Accounting mode. */
export const ACCOUNTING_LANDING = '/accounting';

/**
 * Read the mode from the cookie. A missing or malformed cookie resolves to
 * `fallback` — the caller passes the surface implied by the route, so the
 * toggle never lies about where the user actually is.
 */
export function readPortalMode(fallback: PortalMode = 'EXECUTIVE'): PortalMode {
  // `cookies()` is async in Next 16; callers await `resolvePortalMode` instead.
  return fallback;
}

/** Async cookie read — the one the layout uses. */
export async function resolvePortalMode(routePath: string): Promise<PortalMode> {
  const store = await cookies();
  const value = store.get(PORTAL_MODE_COOKIE)?.value;
  if (value === 'ACCOUNTING' || value === 'EXECUTIVE') return value;
  return routePath.startsWith('/accounting') ? 'ACCOUNTING' : 'EXECUTIVE';
}

export interface PortalBadges {
  /** Bank-feed lines still FOR_REVIEW. */
  forReviewFeedLines: number;
  /** Bank reconciliations still DRAFT. */
  draftReconciliations: number;
  /** Manual journals sitting PENDING_APPROVAL. */
  pendingManualJournals: number;
  /** Sum of the three. */
  total: number;
}

/**
 * The Accounting-mode badge total, computed once server-side in the dashboard
 * layout. Each count is independently fault-tolerant: a failed query reports
 * the whole badge as 0 rather than failing the layout.
 */
export async function getPortalBadges(allowedHrefs: readonly string[]): Promise<PortalBadges> {
  const canReadAccounting = allowedHrefs.some((href) => href === '/accounting' || href.startsWith('/accounting/'));
  if (!canReadAccounting) return { forReviewFeedLines: 0, draftReconciliations: 0, pendingManualJournals: 0, total: 0 };
  const [feed, recon, journals] = await Promise.allSettled([
    db.bankStatementFeedLine.count({ where: { status: 'FOR_REVIEW' } }),
    db.bankReconciliation.count({ where: { status: 'DRAFT' } }),
    db.journalEntry.count({ where: { approvalStatus: 'PENDING_APPROVAL', sourceType: 'MANUAL_JOURNAL' } }),
  ]);
  const forReviewFeedLines = feed.status === 'fulfilled' ? feed.value : 0;
  const draftReconciliations = recon.status === 'fulfilled' ? recon.value : 0;
  const pendingManualJournals = journals.status === 'fulfilled' ? journals.value : 0;
  return {
    forReviewFeedLines,
    draftReconciliations,
    pendingManualJournals,
    total: forReviewFeedLines + draftReconciliations + pendingManualJournals,
  };
}
