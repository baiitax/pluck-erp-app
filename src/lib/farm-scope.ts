/**
 * ============================================================================
 *  FARM SCOPE — which farm sites a signed-in user may read and write
 * ---------------------------------------------------------------------------
 *  A FARM_MANAGER is scoped to its assigned sites unless `canViewAllSites`.
 *  DIRECTOR and CFO see every site. This helper is the ONE place the scope is
 *  calculated, and every farm page and Server Action reads it — so a manager
 *  cannot widen its own view by editing a URL.
 * ============================================================================
 */

import 'server-only';

import { db } from '@/lib/db';
import type { Session } from '@/lib/session';

export interface FarmScope {
  /** Every site the user may see (id list). Empty = no access. */
  siteIds: string[];
  /** Unrestricted access (DIRECTOR / CFO / canViewAllSites). */
  allSites: boolean;
  /** The farm site the user lands on / the primary site. */
  primarySiteId: string | null;
  role: string;
}

export async function resolveFarmScope(session: Session): Promise<FarmScope> {
  if (session.role === 'DIRECTOR' || session.role === 'CFO') {
    const sites = await db.farmSite.findMany({ where: { isActive: true }, select: { id: true } });
    return { siteIds: sites.map((s) => s.id), allSites: true, primarySiteId: null, role: session.role };
  }

  const manager = await db.farmManager.findUnique({ where: { userId: session.userId } });
  if (!manager || !manager.isActive) {
    return { siteIds: [], allSites: false, primarySiteId: null, role: session.role };
  }

  if (manager.canViewAllSites) {
    const sites = await db.farmSite.findMany({ where: { isActive: true }, select: { id: true } });
    return { siteIds: sites.map((s) => s.id), allSites: true, primarySiteId: manager.primaryFarmSiteId, role: session.role };
  }

  // Assigned sites plus the primary site (deduped).
  const set = new Set<string>([manager.primaryFarmSiteId, ...manager.assignedSiteIds]);
  return { siteIds: [...set], allSites: false, primarySiteId: manager.primaryFarmSiteId, role: session.role };
}

/** Prisma `where` fragment limiting a site-scoped query to the user's scope. */
export function siteScopeWhere(scope: FarmScope): { farmSiteId?: { in: string[] } } {
  return scope.allSites ? {} : { farmSiteId: { in: scope.siteIds } };
}

/** TRUE when the user may act on `siteId`. */
export function scopeIncludes(scope: FarmScope, siteId: string): boolean {
  return scope.allSites || scope.siteIds.includes(siteId);
}
