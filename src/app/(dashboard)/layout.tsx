import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import DashboardShell from '@/components/layout/DashboardShell';
import { requireUserOrRedirect } from '@/lib/session';
import { NAV_SECTIONS } from '@/lib/nav';
import { can, ROLE_LABEL } from '@/lib/rbac';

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
  const user = await requireUserOrRedirect();
  const allowedHrefs = NAV_SECTIONS.flatMap((s) => s.items)
    .filter((i) => !i.permission || can(user.role, i.permission))
    .map((i) => i.href);

  return (
    <DashboardShell
      userName={user.fullName}
      userRole={ROLE_LABEL[user.role]}
      roleKey={user.role}
      allowedHrefs={allowedHrefs}
    >
      {children}
    </DashboardShell>
  );
}
