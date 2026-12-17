/**
 * ============================================================================
 *  FARM MANAGER APPOINTMENT — which site is the primary one?
 *  ---------------------------------------------------------------------------
 *  A `FarmManager` row cannot exist without a `primaryFarmSiteId`, so the
 *  appointment is rejected when the form submits none. Two forms can create a
 *  Farm Manager: the dedicated "Appoint Farm Manager" drawer (which has a site
 *  picker) and the plain "Create User" form (which does not). This module is
 *  the single rule both of them go through.
 * ============================================================================
 */

export interface FarmSiteOption {
  id: string;
  siteCode: string;
}

export type PrimarySiteResolution =
  | { ok: true; siteId: string; source: 'FORM' | 'ONLY_ACTIVE_SITE' }
  | { ok: false; error: string };

/**
 * Resolve the primary farm site for a new Farm Manager.
 *
 * - A site chosen on the form wins, provided it is an active site.
 * - With exactly one active site the choice is unambiguous, so it is made for
 *   the caller — this is the path the plain "Create User" form takes.
 * - With several active sites and none chosen we refuse rather than guess:
 *   the primary site scopes which farm the manager can see.
 * - With no active site at all, the real problem is the missing site, so say so.
 */
export function resolvePrimaryFarmSite(
  chosen: string | null | undefined,
  activeSites: FarmSiteOption[],
): PrimarySiteResolution {
  if (activeSites.length === 0) {
    return {
      ok: false,
      error: 'No active farm site exists yet — create a farm site before appointing a Farm Manager.',
    };
  }
  const wanted = (chosen ?? '').trim();
  if (wanted !== '') {
    if (activeSites.some((site) => site.id === wanted)) {
      return { ok: true, siteId: wanted, source: 'FORM' };
    }
    return { ok: false, error: 'Invalid primary farm site.' };
  }
  if (activeSites.length === 1) {
    return { ok: true, siteId: activeSites[0]!.id, source: 'ONLY_ACTIVE_SITE' };
  }
  return {
    ok: false,
    error: 'A Farm Manager needs a primary farm site — pick one from the farm manager form.',
  };
}
