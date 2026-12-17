/**
 * ============================================================================
 *  EXCEPTION ROUTING — one destination that the reader can actually open
 *  ---------------------------------------------------------------------------
 *  `exceptionHref()` in `control-center.ts` answers "where is the record?" for
 *  a FINANCE reader: a NEGATIVE_STOCK or MASS_BALANCE_GAP card points at
 *  `/inventory/reconciliation`, which the blueprint opens read-only to all
 *  four roles (`reconciliation.read`), so HOD and floor staff may follow it.
 *  A destination that IS finance-only (customer payments, investments, the
 *  reports) would still bounce them back to their landing page.
 *
 *  This wraps the same resolver with the role's own route policy:
 *
 *    · a destination the role may open is returned unchanged, record deep-link
 *      included (`/inventory/reconciliation` honours `?ref=`)
 *    · a finance-only destination is re-routed to the nearest page the role MAY
 *      open — the stock-count register — and no `?ref=` is appended, since that
 *      page does not read one (a query string the target ignores is worse than
 *      none: it looks like the row was selected when it was not).
 *
 *  Pure, no I/O — safe to unit-test and to call from a Server Component.
 * ============================================================================
 */

import { exceptionHref } from '@/lib/queries/control-center';
import { canRoleAccessPath, isFinanceOnlyPath, FINANCE_ROLES } from '@/lib/route-access';
import type { Role } from '@/lib/rbac';

/** Where a non-finance reader is sent instead of a finance-only control page. */
export const FLOOR_CONTROL_HREF = '/inventory/stock-counts';

export function exceptionHrefForRole(code: string, role: Role, entityId?: string): string {
  const target = exceptionHref(code, entityId);
  const financeReader = FINANCE_ROLES.includes(role);
  if (financeReader) return target;

  // Strip the query when re-routing: the floor page cannot resolve a `ref`.
  const path = target.split('?')[0] ?? target;
  if (isFinanceOnlyPath(path) || !canRoleAccessPath(role, path)) return FLOOR_CONTROL_HREF;
  return target;
}
