import { describe, expect, it } from 'vitest';

import { ROLES, can } from '@/lib/rbac';
import { canRoleAccessPath, decideAuthenticatedRoute } from '@/lib/route-access';
import { visibleNavigation } from '@/lib/nav';

/**
 * The blueprint's reconciliation row is `read / capture / approve`:
 *
 *   DIRECTOR ✓✓✓   CFO ✓✓✓   HOD ✓··   OPS ✓··
 *
 * Read is granted to every role, so the register at /inventory/reconciliation
 * is not a finance-only page; its capture and approval controls stay gated on
 * their own permissions. A physical stock count is NOT part of this family —
 * it belongs to the `stock.*` row (✓✓✓ ✓✓✓ ✓✓✓ ✓✓·), which is what gates
 * createStockCountAction (stock.capture) and verifyStockCountAction
 * (stock.approve).
 */
describe('reconciliation register access (blueprint §5.1)', () => {
  it.each(ROLES)('%s holds reconciliation.read and can reach the register route', (role) => {
    expect(can(role, 'reconciliation.read')).toBe(true);
    expect(canRoleAccessPath(role, '/inventory/reconciliation')).toBe(true);
    expect(decideAuthenticatedRoute({ role }, '/inventory/reconciliation').action).toBe('ALLOW');
    expect(visibleNavigation(role).flatMap((s) => s.items.map((i) => i.href))).toContain('/inventory/reconciliation');
  });

  it.each(['HOD', 'OPERATIONS_STAFF'] as const)('%s cannot capture or approve a reconciliation adjustment', (role) => {
    expect(can(role, 'reconciliation.capture')).toBe(false);
    expect(can(role, 'reconciliation.approve')).toBe(false);
  });

  it.each(['DIRECTOR', 'CFO'] as const)('%s keeps capture and approval', (role) => {
    expect(can(role, 'reconciliation.capture')).toBe(true);
    expect(can(role, 'reconciliation.approve')).toBe(true);
  });

  it('gates the physical count on the stock family, not on reconciliation.capture', () => {
    // The floor counter records the count; a supervisor verifies it.
    expect(can('OPERATIONS_STAFF', 'stock.capture')).toBe(true);
    expect(can('OPERATIONS_STAFF', 'stock.approve')).toBe(false);
    for (const role of ['DIRECTOR', 'CFO', 'HOD'] as const) {
      expect(can(role, 'stock.capture')).toBe(true);
      expect(can(role, 'stock.approve')).toBe(true);
    }
  });
});
