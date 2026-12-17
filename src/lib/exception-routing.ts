/**
 * ============================================================================
 *  EXCEPTION ROUTING — one destination that the reader can actually open
 *  ---------------------------------------------------------------------------
 *  `exceptionHref()` in `control-center.ts` answers "where is the record?" for
 *  a FINANCE reader: a NEGATIVE_STOCK or MASS_BALANCE_GAP card points at
 *  `/inventory/reconciliation`, which is a DIRECTOR/CFO page. The Stock &
 *  Milling dashboard is the HOD's landing page (and the floor hub for
 *  OPERATIONS_STAFF), so for those roles that link is a dead end: the route
 *  guard redirects them straight back to the page they clicked from.
 *
 *  This wraps the same resolver with the role's own route policy:
 *
 *    · a finance role gets the finance destination unchanged (with the record
 *      deep-link, because `/inventory/reconciliation` honours `?ref=`)
 *    · any other role is sent to the nearest page it MAY open — the stock-count
 *      register, which is where an HOD reads the count and raises the
 *      correction — and no `?ref=` is appended, since that page does not read
 *      one (a query string the target ignores is worse than none: it looks
 *      like the row was selected when it was not).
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
