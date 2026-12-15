import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { cookies } from 'next/headers';

import DashboardShell from '@/components/layout/DashboardShell';
import { requireProfileSessionOrRedirect } from '@/lib/session';
import { visibleNavigation } from '@/lib/nav';
import { ROLE_LABEL } from '@/lib/rbac';
import { readSidebarRail } from '@/lib/sidebar-preference';
import { getSidebarPendingCounts } from '@/lib/sidebar-pending';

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

  return (
    <DashboardShell
      userName={user.fullName}
      userRole={ROLE_LABEL[user.role]}
      roleKey={user.role}
      allowedHrefs={allowedHrefs}
      initialRail={rail}
      pendingCounts={pendingCounts}
    >
      {children}
    </DashboardShell>
  );
}
