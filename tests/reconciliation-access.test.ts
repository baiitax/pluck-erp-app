import { describe, expect, it } from 'vitest';

import { can, type Role } from '@/lib/rbac';
import { canRoleAccessPath, decideAuthenticatedRoute } from '@/lib/route-access';
import { visibleNavigation } from '@/lib/nav';

/**
 * The four export-side roles the blueprint's matrix was written for. The
 * poultry Farm Manager (added later) is deliberately NOT one of them: it is an
 * allow-listed role confined to `/farm/*`, so the blueprint's reconciliation
 * row does not describe it. It is asserted separately below.
 */
const BLUEPRINT_ROLES: readonly Role[] = ['DIRECTOR', 'CFO', 'HOD', 'OPERATIONS_STAFF'];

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
  it.each(BLUEPRINT_ROLES)('%s holds reconciliation.read and can reach the register route', (role) => {
    expect(can(role, 'reconciliation.read')).toBe(true);
    expect(canRoleAccessPath(role, '/inventory/reconciliation')).toBe(true);
    expect(decideAuthenticatedRoute({ role }, '/inventory/reconciliation').action).toBe('ALLOW');
    expect(visibleNavigation(role).flatMap((s) => s.items.map((i) => i.href))).toContain('/inventory/reconciliation');
  });

  it('the poultry Farm Manager is outside this matrix and cannot reach the register', () => {
    expect(can('FARM_MANAGER', 'reconciliation.read')).toBe(false);
    expect(canRoleAccessPath('FARM_MANAGER', '/inventory/reconciliation')).toBe(false);
    expect(decideAuthenticatedRoute({ role: 'FARM_MANAGER' }, '/inventory/reconciliation')).toEqual({
      action: 'REDIRECT',
      to: '/farm',
    });
    expect(visibleNavigation('FARM_MANAGER').flatMap((s) => s.items.map((i) => i.href))).not.toContain('/inventory/reconciliation');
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
