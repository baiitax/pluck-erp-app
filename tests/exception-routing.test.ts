import { describe, expect, it } from 'vitest';

import { exceptionHrefForRole, FLOOR_CONTROL_HREF } from '@/lib/exception-routing';
import { canRoleAccessPath, FINANCE_ROLES } from '@/lib/route-access';
import { ROLES } from '@/lib/rbac';

describe('exceptionHrefForRole', () => {
  it('leaves the finance destination untouched for DIRECTOR and CFO, record link included', () => {
    for (const role of FINANCE_ROLES) {
      expect(exceptionHrefForRole('NEGATIVE_STOCK', role, 'prod-1')).toBe('/inventory/reconciliation');
      expect(exceptionHrefForRole('BOOKS_RESET', role, 'REC-261031-CLOSE-02')).toBe('/inventory/reconciliation?ref=REC-261031-CLOSE-02');
      expect(exceptionHrefForRole('DISPATCH_REVENUE_MISMATCH', role, 'po-9')).toBe('/sales/purchase-orders?po=po-9');
    }
  });

  it('keeps the reconciliation deep link for HOD and floor staff now that the blueprint opens the register to them', () => {
    for (const role of ['HOD', 'OPERATIONS_STAFF'] as const) {
      expect(exceptionHrefForRole('NEGATIVE_STOCK', role, 'prod-1')).toBe('/inventory/reconciliation');
      expect(exceptionHrefForRole('BOOKS_RESET', role, 'REC-261031-CLOSE-02')).toBe('/inventory/reconciliation?ref=REC-261031-CLOSE-02');
    }
  });

  it('never sends an HOD or floor operator to a page the route policy denies', () => {
    for (const role of ['HOD', 'OPERATIONS_STAFF'] as const) {
      for (const code of ['NEGATIVE_STOCK', 'NEGATIVE_WASTE', 'MASS_BALANCE_GAP', 'OPENING_NEGATIVE', 'RECONCILIATION_VARIANCE', 'BOOKS_RESET', 'DISPATCH_EXCEEDS_CLEAN', 'WORKING_CAPITAL_SHORTFALL', 'PAYABLE_MATURITY']) {
        const href = exceptionHrefForRole(code, role, 'entity-1');
        const path = href.split('?')[0]!;
        expect(canRoleAccessPath(role, path)).toBe(true);
      }
    }
  });

  it('re-routes a finance-only destination to the floor control register and drops the ignored record query', () => {
    expect(exceptionHrefForRole('WORKING_CAPITAL_SHORTFALL', 'HOD', 'entity-1')).toBe(FLOOR_CONTROL_HREF);
    expect(exceptionHrefForRole('WORKING_CAPITAL_SHORTFALL', 'HOD', 'entity-1')).not.toContain('?');
  });

  it('keeps a destination the floor role may open, with its deep link', () => {
    const href = exceptionHrefForRole('DISPATCH_EXCEEDS_CLEAN', 'HOD', 'dsp-9');
    expect(href).toBe('/logistics/dispatches?dispatch=dsp-9');
    expect(canRoleAccessPath('HOD', '/logistics/dispatches')).toBe(true);
  });

  it('resolves for every role without throwing', () => {
    for (const role of ROLES) {
      expect(typeof exceptionHrefForRole('NEGATIVE_STOCK', role)).toBe('string');
    }
  });
});
