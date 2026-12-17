import { describe, expect, it } from 'vitest';
import { ROLES } from '@/lib/rbac';
import { NAV_SECTIONS, visibleNavigation } from '@/lib/nav';
import { canRoleAccessPath, decideAuthenticatedRoute, ROLE_LANDING, safeCallbackUrl } from '@/lib/route-access';

const hrefs = (role: (typeof ROLES)[number]) => visibleNavigation(role).flatMap(s => s.items.map(i => i.href));

describe('role-based navigation', () => {
  it.each(ROLES)('%s can reach its own landing and each displayed link passes the route policy', role => {
    expect(hrefs(role)).toContain(ROLE_LANDING[role]);
    expect(new Set(hrefs(role)).size).toBe(hrefs(role).length);
    for (const href of hrefs(role)) expect(canRoleAccessPath(role, href)).toBe(true);
  });
  it.each(['HOD', 'OPERATIONS_STAFF'] as const)('%s does not see finance-only pages', role => {
    for (const href of ['/', '/dashboard/liquidity', '/reports/management', '/reports/closing-year', '/sales/customer-payments', '/treasury/investments', '/settings/users']) expect(hrefs(role)).not.toContain(href);
  });
  it('opens the reconciliation register to HOD and floor staff read-only (blueprint reconciliation.read)', () => {
    for (const role of ['HOD', 'OPERATIONS_STAFF'] as const) {
      expect(hrefs(role)).toContain('/inventory/reconciliation');
      expect(canRoleAccessPath(role, '/inventory/reconciliation')).toBe(true);
      expect(decideAuthenticatedRoute({ role }, '/inventory/reconciliation').action).toBe('ALLOW');
    }
  });
  it('restricts the executive dashboard to finance roles in navigation and routing', () => {
    for (const role of ['DIRECTOR', 'CFO'] as const) {
      expect(hrefs(role)).toContain('/dashboard/executive');
      expect(canRoleAccessPath(role, '/dashboard/executive')).toBe(true);
    }
    for (const role of ['HOD', 'OPERATIONS_STAFF'] as const) {
      expect(hrefs(role)).not.toContain('/dashboard/executive');
      expect(canRoleAccessPath(role, '/dashboard/executive')).toBe(false);
      expect(decideAuthenticatedRoute({ role }, '/dashboard/executive').action).toBe('REDIRECT');
    }
  });
  it('exposes action pages only to appropriate roles', () => {
    expect(hrefs('HOD')).toContain('/procurement/stock-purchases/approve');
    expect(hrefs('OPERATIONS_STAFF')).not.toContain('/procurement/stock-purchases/approve');
    expect(hrefs('OPERATIONS_STAFF')).not.toContain('/inventory/daily-cleaning/approve');
    expect(hrefs('CFO')).toContain('/sales/approve-po');
    expect(hrefs('HOD')).not.toContain('/sales/approve-po');
    expect(NAV_SECTIONS.flatMap(s => s.items).find(i => i.href === '/governance/tickets')?.permission).toBe('tickets.create');
  });
  it('allows forced password rotation only through profile', () => {
    expect(decideAuthenticatedRoute({ role: 'HOD', mustChangePassword: true }, '/profile').action).toBe('ALLOW');
    expect(decideAuthenticatedRoute({ role: 'HOD', mustChangePassword: true }, '/dashboard/stock')).toEqual({ action: 'REDIRECT', to: '/profile?forcePasswordReset=1' });
  });
  it('lists the Poultry Farm section directly below Procurement & Suppliers', () => {
    const ids = NAV_SECTIONS.map((section) => section.id);
    expect(ids.indexOf('farm')).toBe(ids.indexOf('procurement') + 1);
    // the farm block is still the Farm Manager's whole workspace
    expect(visibleNavigation('FARM_MANAGER').map((section) => section.id)).toEqual(['farm']);
  });
  it('rejects external or malformed callbacks', () => {
    for (const path of ['//evil.example', '/\\evil.example', 'https://evil.example', '/\nevil']) expect(safeCallbackUrl(path, '/dashboard/stock')).toBe('/dashboard/stock');
    expect(safeCallbackUrl('/suppliers?x=1')).toBe('/suppliers?x=1');
  });
});
