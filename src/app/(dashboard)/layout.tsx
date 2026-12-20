import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { cookies } from 'next/headers';

import DashboardShell from '@/components/layout/DashboardShell';
import { db } from '@/lib/db';
import { requireProfileSessionOrRedirect } from '@/lib/session';
import { visibleNavigation } from '@/lib/nav';
import { ROLE_LABEL } from '@/lib/rbac';
import { readSidebarRail } from '@/lib/sidebar-preference';
import { getSidebarPendingCounts } from '@/lib/sidebar-pending';
import { getPortalBadges } from '@/lib/portal-mode';
import { defaultYearFor, parseSeason, periodStatus, resolvePeriod } from '@/lib/period';
import { currentFiscalPeriod, fiscalPeriodPill } from '@/services/fiscal-period';

export const metadata: Metadata = {
  title: { default: 'Pluck Agro Allied Limited — Executive ERP', template: '%s · Pluck Agro ERP' },
  description: 'Audit-grade ERP for Pluck Agro Allied Limited — Gum Arabic processing, commodity export, treasury and IAS 2 costing.',
};

/**
 * (dashboard) layout guard — the rendered edge that backs up `src/proxy.ts`.
 *
 *   - no signed cookie, or the user row is inactive → /login
 *   - `must_change_password = true`                 → /profile?forcePasswordReset=1
 *   - otherwise the sidebar is filtered to the role's permitted routes.
 *
 * The database row is authoritative: a deactivated or re-roled account loses
 * access on the next render even while an old signed cookie is still valid.
 */
export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const user = await requireProfileSessionOrRedirect();
  const rail = readSidebarRail((await cookies()).get('pluck_sidebar_rail')?.value);
  // Each protected page enforces the rotation flag using its own server guard.
  const allowedHrefs = user.mustChangePassword ? [] : visibleNavigation(user.role).flatMap((s) => s.items.map((i) => i.href));
  const pendingCounts = await getSidebarPendingCounts(allowedHrefs);
  // Accounting-mode badge total for the CFO/DIRECTOR portal toggle:
  // forReviewFeedLines + draftReconciliations + pendingManualJournals.
  const portalBadges = await getPortalBadges(allowedHrefs);
  // Closing FX for the header ticker — read only, never invented: if there is no
  // rate on or before today the pill simply does not render.
  const fx = await db.fxRate
    .findFirst({ orderBy: { effectiveDate: 'desc' }, select: { rateNgnPerUsd: true, effectiveDate: true } })
    .catch(() => null);

  // The header used to print a hard-coded "Period OPEN" chip on every page — it
  // said the same thing about a season that closed on 31 October. The status is
  // now resolved from the canonical period windows, the same source `/dashboard`
  // uses, so the chrome and the dashboard cannot disagree.
  const season = parseSeason(undefined);
  const dateDerived = periodStatus(resolvePeriod(season, defaultYearFor(season)));
  // The close register (`fiscal_periods`) is the authority now: the pill shows
  // the real OPEN / SOFT-CLOSED / HARD-LOCKED state of the month the date sits
  // in, and only falls back to the date-derived window when the register has no
  // row for today.
  const registerPeriod = await currentFiscalPeriod().catch(() => null);
  const periodInfo = fiscalPeriodPill(registerPeriod) ?? dateDerived;

  return (
    <DashboardShell
      userName={user.fullName}
      userRole={ROLE_LABEL[user.role]}
      roleKey={user.role}
      allowedHrefs={allowedHrefs}
      initialRail={rail}
      pendingCounts={pendingCounts}
      portalBadges={portalBadges}
      fx={fx ? { rate: Number(fx.rateNgnPerUsd).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), asOf: fx.effectiveDate.toISOString().slice(0, 10) } : null}
      pendingApprovals={Object.values(pendingCounts).reduce<number>((sum, value) => sum + (value ?? 0), 0)}
      periodStatus={periodInfo}
    >
      {children}
    </DashboardShell>
  );
}
