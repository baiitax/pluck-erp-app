import { describe, expect, it } from 'vitest';

import { can, type Permission } from '@/lib/rbac';

/**
 * The HOD permission matrix, as written in docs/PHASE2_BLUEPRINT.md (the
 * 4-role × 54-permission table). Each entry is [permission, granted?].
 *
 * This pins the role so a drift is caught by the suite rather than by an
 * operator discovering a factory HOD can raise a bank instruction. The HOD is
 * a PRODUCTION role: it records, counts, cleans and approves factory-side
 * documents — it does not originate treasury instructions, approve payables,
 * or set FX.
 */
const HOD_EXPECTED: ReadonlyArray<[Permission, boolean]> = [
  // master — read only
  ['master.read', true],
  ['master.write', false],
  // stock — full
  ['stock.read', true], ['stock.capture', true], ['stock.approve', true],
  // advances — read + capture
  ['advances.read', true], ['advances.capture', true], ['advances.approve', false],
  // cleaning — full
  ['cleaning.read', true], ['cleaning.capture', true], ['cleaning.approve', true],
  // transfers — read + capture
  ['transfers.read', true], ['transfers.capture', true],
  // reconciliation — read-only, exactly as the blueprint's ✓·· row says. The
  // HOD's own stock-count form is gated on the `stock.*` family instead
  // (createStockCountAction → stock.capture, verifyStockCountAction →
  // stock.approve), so this row needs no deviation.
  ['reconciliation.read', true], ['reconciliation.capture', false], ['reconciliation.approve', false],
  // purchase orders — read + capture
  ['po.read', true], ['po.capture', true], ['po.approve', false],
  // payments — read only
  ['payments.read', true], ['payments.capture', false],
  // dispatches — read + capture
  ['dispatches.read', true], ['dispatches.capture', true],
  // waste — read + capture
  ['waste.read', true], ['waste.capture', true],
  // banks — read only
  ['banks.read', true], ['banks.write', false],
  // fx — read only
  ['fx.read', true], ['fx.write', false], ['fx.approve', false],
  // treasury instructions — read ONLY. The HOD may see an instruction, NOT raise one.
  ['instructions.read', true], ['instructions.create', false], ['instructions.approve', false],
  // imprest — read + capture
  ['imprest.read', true], ['imprest.capture', true],
  // investments — read only
  ['investments.read', true], ['investments.write', false],
  // assets — read only
  ['assets.read', true], ['assets.write', false],
  // expenses — full
  ['expenses.read', true], ['expenses.capture', true], ['expenses.approve', true],
  // payables — read only
  ['payables.read', true], ['settlements.capture', false], ['payables.write', false],
  // reports — view only (no export_audit / audit_view)
  ['reports.view', true],
  // tickets — create + approve
  ['tickets.create', true], ['tickets.approve', true],
  // master data writes — granted to the HOD per the blueprint
  ['customers.write', true],
  ['suppliers.write', true],
];

describe('HOD permission matrix (blueprint §role matrix)', () => {
  it.each(HOD_EXPECTED)('HOD %s → %s', (permission, expected) => {
    expect(can('HOD', permission)).toBe(expected);
  });

  it('HOD cannot originate a treasury instruction', () => {
    // The regression: instructions.create was granted to HOD in rbac.ts.
    expect(can('HOD', 'instructions.create')).toBe(false);
  });

  it('HOD cannot approve reconciliation (only read)', () => {
    expect(can('HOD', 'reconciliation.approve')).toBe(false);
  });

  it('DIRECTOR and CFO remain able to originate and approve instructions', () => {
    for (const role of ['DIRECTOR', 'CFO'] as const) {
      expect(can(role, 'instructions.create')).toBe(true);
      expect(can(role, 'instructions.approve')).toBe(true);
    }
  });
});
