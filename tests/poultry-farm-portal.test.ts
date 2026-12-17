import { describe, expect, it } from 'vitest';

import {
  abnormalMortalityWriteOff,
  addDays,
  assertBalancedJournal,
  assessMortality,
  broilerFeedConversionRatio,
  capitaliseGrowingCosts,
  carryingValuePerBird,
  ceilInt,
  checkWithdrawalLock,
  cratesToEggs,
  eggLineTotal,
  eggsToCrates,
  extendWithdrawalWindow,
  farmSaleJournalLegs,
  feedCostPerCrate,
  feedRunwayDays,
  GL,
  layingFlockRunLegs,
  splitFarmSaleRevenue,
  henDayProductionPct,
  layerFeedPerCrate,
  planLayerAmortization,
  transferEggProductionCost,
  transferToPointOfLay,
} from '@/services/poultry-engine';
import { can, ROLE_LABEL, ROLES, type Permission, type Role } from '@/lib/rbac';
import {
  canRoleAccessPath,
  decideAuthenticatedRoute,
  FARM_ROLES,
  ROLE_LANDING,
} from '@/lib/route-access';
import { visibleNavigation } from '@/lib/nav';

// ===========================================================================
//  1. RBAC — the Farm Manager is confined to the farm suite, server-side
// ===========================================================================

describe('FARM_MANAGER role isolation', () => {
  it('is a first-class role with a landing page on /farm', () => {
    expect(ROLES).toContain('FARM_MANAGER');
    expect(ROLE_LABEL.FARM_MANAGER).toBe('Farm Manager');
    expect(ROLE_LANDING.FARM_MANAGER).toBe('/farm');
    expect(FARM_ROLES).toEqual(['DIRECTOR', 'CFO', 'FARM_MANAGER']);
  });

  it('holds the farm permissions and nothing from the export/treasury matrix', () => {
    expect(can('FARM_MANAGER', 'farm.read')).toBe(true);
    expect(can('FARM_MANAGER', 'farm.capture')).toBe(true);
    expect(can('FARM_MANAGER', 'expenses.read')).toBe(true);
    expect(can('FARM_MANAGER', 'expenses.capture')).toBe(true);
    // No approval authority, no finance visibility, no appointment power.
    expect(can('FARM_MANAGER', 'farm.approve')).toBe(false);
    expect(can('FARM_MANAGER', 'farm.finance.view')).toBe(false);
    expect(can('FARM_MANAGER', 'farm.manage')).toBe(false);

    // The whole export matrix is refused.
    const exportPerms: Permission[] = [
      'master.read', 'stock.read', 'stock.capture', 'stock.approve',
      'advances.read', 'cleaning.read', 'transfers.read', 'reconciliation.read',
      'po.read', 'po.capture', 'po.approve', 'payments.read', 'payments.capture',
      'dispatches.read', 'waste.read', 'banks.read', 'banks.write',
      'fx.read', 'fx.write', 'instructions.read', 'instructions.create',
      'instructions.approve', 'imprest.read', 'payables.read', 'payables.write',
      'investments.read', 'assets.read', 'expenses.approve',
      'reports.audit_view', 'reports.export_audit', 'tickets.approve', 'users.manage',
    ];
    for (const perm of exportPerms) expect(can('FARM_MANAGER', perm)).toBe(false);
  });

  it('is refused every export-side route and allowed the farm suite + tickets', () => {
    const blocked = [
      '/', '/dashboard/executive', '/dashboard/stock', '/dashboard/liquidity',
      '/finance/farm-house', '/finance/expenses', '/finance/payables',
      '/sales/approve-po', '/sales/purchase-orders', '/sales/customer-payments',
      '/treasury/banks', '/treasury/fx-rates', '/treasury/investments', '/treasury/fixed-assets',
      '/procurement/stock-purchases', '/procurement/supplier-advances',
      '/suppliers', '/customers', '/inventory/daily-cleaning', '/inventory/stock-counts',
      '/logistics/dispatches', '/logistics/export-ledger', '/reports/management',
      '/reports/closing-year', '/settings/users', '/settings/database', '/documents',
      '/tools/cost-calculator', '/governance/approvals',
    ];
    for (const path of blocked) expect(canRoleAccessPath('FARM_MANAGER', path), path).toBe(false);

    const allowed = [
      '/farm', '/farm/flocks', '/farm/flocks/abc-123', '/farm/daily-logs',
      '/farm/eggs', '/farm/feed-vet', '/farm/health', '/farm/sales', '/farm/expenses',
      '/profile', '/governance/tickets',
    ];
    for (const path of allowed) expect(canRoleAccessPath('FARM_MANAGER', path), path).toBe(true);
  });

  it('redirects a FARM_MANAGER off the control center to /farm, server-side', () => {
    expect(decideAuthenticatedRoute({ role: 'FARM_MANAGER' }, '/')).toEqual({ action: 'REDIRECT', to: '/farm' });
    expect(decideAuthenticatedRoute({ role: 'FARM_MANAGER' }, '/dashboard/executive')).toEqual({ action: 'REDIRECT', to: '/farm' });
    expect(decideAuthenticatedRoute({ role: 'FARM_MANAGER' }, '/finance/farm-house')).toEqual({ action: 'REDIRECT', to: '/farm' });
    expect(decideAuthenticatedRoute({ role: 'FARM_MANAGER' }, '/farm/eggs')).toEqual({ action: 'ALLOW' });
  });

  it('keeps the export-side roles out of the farm suite and the farm-house pack', () => {
    for (const role of ['HOD', 'OPERATIONS_STAFF'] as Role[]) {
      expect(canRoleAccessPath(role, '/farm')).toBe(false);
      expect(canRoleAccessPath(role, '/farm/flocks')).toBe(false);
      expect(canRoleAccessPath(role, '/finance/farm-house')).toBe(false);
      expect(decideAuthenticatedRoute({ role }, '/farm').action).toBe('REDIRECT');
    }
  });

  it('grants DIRECTOR and CFO both the farm suite and /finance/farm-house', () => {
    for (const role of ['DIRECTOR', 'CFO'] as Role[]) {
      expect(canRoleAccessPath(role, '/farm')).toBe(true);
      expect(canRoleAccessPath(role, '/farm/eggs')).toBe(true);
      expect(canRoleAccessPath(role, '/finance/farm-house')).toBe(true);
      expect(can(role, 'farm.finance.view')).toBe(true);
      expect(can(role, 'farm.approve')).toBe(true);
      expect(can(role, 'farm.manage')).toBe(true);
    }
  });

  it('draws exactly the nine farm pages in the FARM_MANAGER sidebar and nothing else', () => {
    const sections = visibleNavigation('FARM_MANAGER');
    expect(sections).toHaveLength(1);
    expect(sections[0]!.id).toBe('farm');
    const hrefs = sections[0]!.items.map((i) => i.href);
    expect(hrefs).toEqual([
      '/farm', '/farm/flocks', '/farm/daily-logs', '/farm/eggs',
      '/farm/feed-vet', '/farm/health', '/farm/sales', '/farm/expenses',
      '/farm/daily-report',
    ]);
  });

  it('leaves the export-side roles with no farm navigation at all', () => {
    for (const role of ['HOD', 'OPERATIONS_STAFF'] as Role[]) {
      const hrefs = visibleNavigation(role).flatMap((s) => s.items.map((i) => i.href));
      expect(hrefs.some((h) => h.startsWith('/farm'))).toBe(false);
      expect(hrefs).not.toContain('/finance/farm-house');
    }
  });
});

// ===========================================================================
//  2. Mortality: 10,000 DOC − 15 normal deaths = 9,985, cost absorbed
// ===========================================================================

describe('daily mortality roll-forward and cost absorption', () => {
  it('absorbs 15 normal deaths: 10,000 → 9,985 with the carrying value unchanged', () => {
    const assessment = assessMortality({
      openingBirds: 10_000,
      mortalityCount: 15,
      culledCount: 0,
      dailyNormalMortalityCapPct: '0.50',
    });

    // ceil(10,000 × 0.50%) = ceil(50) = 50 — 15 is well inside the cap.
    expect(assessment.normalCapBirds).toBe(50);
    expect(assessment.isAbnormalMortality).toBe(false);
    expect(assessment.excessDeadBirds).toBe(0);
    expect(assessment.closingBirds).toBe(9_985);
    expect(assessment.mortalityPct).toBe('0.15');

    // The cost is absorbed: the total carrying value is the same and is simply
    // spread over the 9,985 survivors — a slightly higher cost per head.
    const carrying = 12_000_000;
    const perBirdBefore = carryingValuePerBird(carrying, 10_000);
    const perBirdAfter = carryingValuePerBird(carrying, 9_985);
    expect(perBirdBefore.toFixed(2)).toBe('1200.00');
    expect(perBirdAfter.gt(perBirdBefore)).toBe(true);
    // …and normal mortality writes nothing off to the P&L.
    expect(abnormalMortalityWriteOff({ openingBirds: 10_000, excessDeadBirds: 0, carryingBiologicalValueNgn: carrying }).toFixed(2)).toBe('0.00');
  });

  it('writes off 250 abnormal deaths at exactly the flock unit value to 5140', () => {
    const carrying = 12_000_000;
    const assessment = assessMortality({
      openingBirds: 10_000,
      mortalityCount: 250,
      culledCount: 0,
      dailyNormalMortalityCapPct: '0.50',
    });

    expect(assessment.normalCapBirds).toBe(50);
    expect(assessment.isAbnormalMortality).toBe(true);
    expect(assessment.excessDeadBirds).toBe(200); // 250 − 50 cap
    expect(assessment.closingBirds).toBe(9_750);

    // 200 / 10,000 × 12,000,000 = 240,000.00 exactly.
    const writeOff = abnormalMortalityWriteOff({
      openingBirds: 10_000,
      excessDeadBirds: assessment.excessDeadBirds,
      carryingBiologicalValueNgn: carrying,
    });
    expect(writeOff.toFixed(2)).toBe('240000.00');

    // And the journal is a balanced Dr 5140 / Cr 1550.
    const legs = [
      { glCode: GL.ABNORMAL_MORTALITY_LOSS, side: 'DEBIT' as const, amountNgn: writeOff.toFixed(2) },
      { glCode: GL.BIOLOGICAL_GROWING, side: 'CREDIT' as const, amountNgn: writeOff.toFixed(2) },
    ];
    const balanced = assertBalancedJournal(legs);
    expect(balanced.debitNgn.toFixed(2)).toBe('240000.00');
    expect(balanced.creditNgn.toFixed(2)).toBe('240000.00');
  });

  it('the abnormal cap rounds UP so a fractional bird never triggers a false abnormal', () => {
    // 9,985 × 0.50% = 49.925 → ceil = 50 birds allowed.
    expect(ceilInt(49.925)).toBe(50);
  });

  it('refuses an unbalanced journal at the kobo', () => {
    expect(() =>
      assertBalancedJournal([
        { glCode: GL.FARM_COGS, side: 'DEBIT', amountNgn: '100.00' },
        { glCode: GL.ACCUM_AMORTIZATION, side: 'CREDIT', amountNgn: '99.99' },
      ]),
    ).toThrow(/Unbalanced journal/);
  });
});

// ===========================================================================
//  3. Capitalisation: feed + vet → 1550, credits split across 1440 / 1450
// ===========================================================================

describe('brooding/growing feed + vet capitalisation', () => {
  it('debits 1550 and credits 1440 (feed) and 1450 (vet) in one balanced entry', () => {
    const cap = capitaliseGrowingCosts({ feedCostNgn: '845,000'.replace(/,/g, ''), vetCostNgn: '120000.00' });
    expect(cap.totalCapitalisedNgn.toFixed(2)).toBe('965000.00');
    expect(cap.legs.find((l) => l.glCode === GL.BIOLOGICAL_GROWING)?.side).toBe('DEBIT');
    expect(cap.legs.find((l) => l.glCode === GL.FEED_STORE)?.amountNgn).toBe('845000.00');
    expect(cap.legs.find((l) => l.glCode === GL.VET_STORE)?.amountNgn).toBe('120000.00');
    assertBalancedJournal(cap.legs);
  });
});

// ===========================================================================
//  4. Pullet → point of lay: 1550 → 1560, and the amortization residual floor
// ===========================================================================

describe('pullet point-of-lay reclassification and layer amortization', () => {
  it('moves the frozen capitalised total from 1550 to 1560', () => {
    const pol = transferToPointOfLay({
      acquisitionTotalNgn: '10000000.00',
      capitalizedFeedCostNgn: '4200000.00',
      capitalizedVetDirectCostNgn: '800000.00',
    });
    expect(pol.totalCapitalisedToLayNgn.toFixed(2)).toBe('15000000.00');
    expect(pol.legs[0]!.glCode).toBe(GL.BIOLOGICAL_LAYER);
    expect(pol.legs[0]!.side).toBe('DEBIT');
    expect(pol.legs[1]!.glCode).toBe(GL.BIOLOGICAL_GROWING);
    expect(pol.legs[1]!.side).toBe('CREDIT');
    assertBalancedJournal(pol.legs);
  });

  it('amortizes (frozen total − residual floor) over the laying life, monthly', () => {
    // 15,000,000 frozen; 9,000 live birds × ₦1,500 residual = 13,500,000 floor
    // → 1,500,000 amortizable over 12 months = 125,000.00 a month.
    const plan = planLayerAmortization({
      capitalizedPointOfLayTotalNgn: '15000000.00',
      accumulatedAmortizationNgn: '0.00',
      currentLiveBirds: 9_000,
      residualValuePerBirdNgn: '1500',
      expectedLayingMonths: 12,
    });
    expect(plan.residualFloorNgn.toFixed(2)).toBe('13500000.00');
    expect(plan.chargeNgn.toFixed(2)).toBe('125000.00');
    expect(plan.carryingValueAfterNgn.toFixed(2)).toBe('14875000.00');
    expect(plan.flooredAtResidual).toBe(false);
    expect(plan.legs[0]!.glCode).toBe(GL.FARM_COGS);
    expect(plan.legs[1]!.glCode).toBe(GL.ACCUM_AMORTIZATION);
    assertBalancedJournal(plan.legs);
  });

  it('never amortizes a flock below its residual floor', () => {
    // 11 months already taken (1,375,000 of the 1,500,000); only 125,000 left.
    const plan = planLayerAmortization({
      capitalizedPointOfLayTotalNgn: '15000000.00',
      accumulatedAmortizationNgn: '1375000.00',
      currentLiveBirds: 9_000,
      residualValuePerBirdNgn: '1500',
      expectedLayingMonths: 12,
    });
    expect(plan.maxRemainingAmortizableNgn.toFixed(2)).toBe('125000.00');
    expect(plan.chargeNgn.toFixed(2)).toBe('125000.00');
    expect(plan.carryingValueAfterNgn.toFixed(2)).toBe('13500000.00'); // exactly the floor
  });

  it('pins the charge to the floor when the straight line would overshoot the residual', () => {
    // A flock amortized nearly to the floor already, still mid-life: the
    // formula would charge 125,000 but only 30,000 sits above the residual.
    const plan = planLayerAmortization({
      capitalizedPointOfLayTotalNgn: '15000000.00',
      accumulatedAmortizationNgn: '1470000.00',
      currentLiveBirds: 9_000,
      residualValuePerBirdNgn: '1500',
      expectedLayingMonths: 12,
    });
    expect(plan.maxRemainingAmortizableNgn.toFixed(2)).toBe('30000.00');
    expect(plan.chargeNgn.toFixed(2)).toBe('30000.00');
    expect(plan.carryingValueAfterNgn.toFixed(2)).toBe('13500000.00');
    expect(plan.flooredAtResidual).toBe(false); // capped by remaining, not the floor
  });

  it('reports a fully-amortized flock (at the floor) with a zero charge', () => {
    const plan = planLayerAmortization({
      capitalizedPointOfLayTotalNgn: '15000000.00',
      accumulatedAmortizationNgn: '1500000.00',
      currentLiveBirds: 9_000,
      residualValuePerBirdNgn: '1500',
      expectedLayingMonths: 12,
    });
    expect(plan.fullyAmortized).toBe(true);
    expect(plan.chargeNgn.toFixed(2)).toBe('0.00');
    expect(plan.carryingValueAfterNgn.toFixed(2)).toBe('13500000.00');
    expect(plan.legs).toHaveLength(0);
  });

  it('recomputes the residual floor from live birds, so depletion lifts headroom', () => {
    // The flock has been depleted to 1,000 hens: the floor is now
    // 1,000 × ₦1,500 = ₦1,500,000 (not ₦13,500,000), so the straight line is
    // (15,000,000 − 1,500,000) / 12 = ₦1,125,000 a month — much larger than
    // the ₦125,000 the un-depleted flock amortized — and it is applied.
    const plan = planLayerAmortization({
      capitalizedPointOfLayTotalNgn: '15000000.00',
      accumulatedAmortizationNgn: '1000000.00',
      currentLiveBirds: 1_000,
      residualValuePerBirdNgn: '1500',
      expectedLayingMonths: 12,
    });
    expect(plan.residualFloorNgn.toFixed(2)).toBe('1500000.00');
    expect(plan.straightLineNgn.toFixed(2)).toBe('1125000.00');
    expect(plan.chargeNgn.toFixed(2)).toBe('1125000.00');
    // ₦15,000,000 frozen − ₦1,000,000 already amortized = ₦14,000,000, less
    // the ₦1,125,000 charge = ₦12,875,000 carried.
    expect(plan.carryingValueAfterNgn.toFixed(2)).toBe('12875000.00');
    expect(plan.carryingValueAfterNgn.gte(plan.residualFloorNgn)).toBe(true);
  });
});

// ===========================================================================
//  5. Eggs: 8,425 → 280 crates + 25 loose, hen-day %, IAS 2 transfer
// ===========================================================================

describe('egg canonical units and hen-day production', () => {
  it('presents 8,425 eggs as 280 crates + 25 loose', () => {
    const d = eggsToCrates(8_425);
    expect(d.crates).toBe(280);
    expect(d.loose).toBe(25);
    expect(d.label).toBe('280 crates + 25 loose');
    expect(cratesToEggs(280, 25)).toBe(8_425);
    expect(cratesToEggs(3)).toBe(90);
    expect(eggsToCrates(90).label).toBe('3 crates');
    expect(eggsToCrates(7).label).toBe('7 loose');
  });

  it('computes hen-day production as round2(totalEggs / openingHens × 100)', () => {
    // 8,425 eggs from 9,985 hens = 84.38%
    expect(henDayProductionPct(8_425, 9_985).toFixed(2)).toBe('84.38');
    expect(henDayProductionPct(0, 9_985).toFixed(2)).toBe('0.00');
    expect(henDayProductionPct(8_425, 0).toFixed(2)).toBe('0.00'); // never NaN
  });

  it('transfers the day’s laying cost into egg-room inventory across the good salable eggs (IAS 2)', () => {
    // ₦210,000 of laying cost over 8,425 good salable eggs = ₦24.9258/egg.
    const t = transferEggProductionCost({ dailyLayingCostNgn: '210000.00', goodSalableEggs: 8_425 });
    expect(t.unitCostPerEggNgn.toFixed(4)).toBe('24.9258');
    expect(t.totalTransferredNgn.toFixed(2)).toBe('209999.87'); // 8,425 × 24.9258, rounded to kobo
    expect(t.chargedToPnl).toBe(false);
    expect(t.legs[0]!.glCode).toBe(GL.EGG_ROOM);
    expect(t.legs[1]!.glCode).toBe(GL.FARM_COGS);
    assertBalancedJournal(t.legs);
  });

  it('charges the cost straight to P&L when a zero-egg day produces nothing to capitalise', () => {
    const t = transferEggProductionCost({ dailyLayingCostNgn: '50000.00', goodSalableEggs: 0 });
    expect(t.chargedToPnl).toBe(true);
    expect(t.totalTransferredNgn.toFixed(2)).toBe('0.00');
    expect(t.legs).toHaveLength(0);
  });

  it('prices an egg sale line on individual eggs, not crates', () => {
    // 280 crates + 25 loose = 8,425 eggs at ₦32.50/egg = ₦273,812.50
    expect(eggLineTotal(280, 25, '32.50').toFixed(2)).toBe('273812.50');
  });
});

// ===========================================================================
//  6. Withdrawal lock
// ===========================================================================

describe('vaccination withdrawal lock', () => {
  it('extends the window forward and never shortens an existing later date', () => {
    const first = extendWithdrawalWindow({ existingUntil: null, logDate: '2026-12-01', withdrawalDays: 7 });
    expect(first.withdrawalUntilDate).toBe('2026-12-08');
    expect(first.extended).toBe(true);

    const back = extendWithdrawalWindow({ existingUntil: '2026-12-08', logDate: '2026-12-02', withdrawalDays: 3 });
    expect(back.withdrawalUntilDate).toBe('2026-12-08'); // 5 Dec is EARLIER — ignored
    expect(back.extended).toBe(false);

    const forward = extendWithdrawalWindow({ existingUntil: '2026-12-08', logDate: '2026-12-05', withdrawalDays: 10 });
    expect(forward.withdrawalUntilDate).toBe('2026-12-15');
    expect(forward.extended).toBe(true);
  });

  it('blocks bird sales on or before the lock date, allows the day after', () => {
    const onLock = checkWithdrawalLock({ saleDate: '2026-12-08', withdrawalUntilDate: '2026-12-08', lineType: 'LIVE_BIRDS' });
    expect(onLock.blocked).toBe(true);
    expect(onLock.reason).toBe('WITHDRAWAL_LOCK_ACTIVE');

    const after = checkWithdrawalLock({ saleDate: '2026-12-09', withdrawalUntilDate: '2026-12-08', lineType: 'LIVE_BIRDS' });
    expect(after.blocked).toBe(false);
  });

  it('blocks eggs only when the flock was medicated in the window', () => {
    expect(checkWithdrawalLock({ saleDate: '2026-12-05', withdrawalUntilDate: '2026-12-08', lineType: 'EGG_CRATES' }).blocked).toBe(false);
    const medicated = checkWithdrawalLock({ saleDate: '2026-12-05', withdrawalUntilDate: '2026-12-08', lineType: 'EGG_CRATES', medicatedEggs: true });
    expect(medicated.blocked).toBe(true);
    expect(medicated.reason).toBe('MEDICATED_EGGS_LOCKED');
  });

  it('never locks manure or feed-sack sales', () => {
    for (const lineType of ['POULTRY_MANURE', 'EMPTY_FEED_SACKS'] as const) {
      expect(checkWithdrawalLock({ saleDate: '2026-12-05', withdrawalUntilDate: '2026-12-08', lineType }).blocked).toBe(false);
    }
  });

  it('locks spent layers until the window elapses', () => {
    expect(checkWithdrawalLock({ saleDate: '2026-12-05', withdrawalUntilDate: '2026-12-08', lineType: 'SPENT_LAYERS' }).blocked).toBe(true);
  });

  it('releases the lock only on a CFO/Director override with a vet clearance reference', () => {
    const overridden = checkWithdrawalLock({
      saleDate: '2026-12-05', withdrawalUntilDate: '2026-12-08', lineType: 'DRESSED_BIRDS',
      override: { role: 'CFO', clearanceRef: 'VET-CLR-2026-041' },
    });
    expect(overridden.blocked).toBe(false);
    expect(overridden.message).toContain('VET-CLR-2026-041');

    const blankRef = checkWithdrawalLock({
      saleDate: '2026-12-05', withdrawalUntilDate: '2026-12-08', lineType: 'DRESSED_BIRDS',
      override: { role: 'CFO', clearanceRef: '   ' },
    });
    expect(blankRef.blocked).toBe(true);
  });

  it('adds days UTC-safely across a month boundary', () => {
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
  });
});

// ===========================================================================
//  7. KPIs
// ===========================================================================

describe('poultry KPIs', () => {
  it('computes broiler FCR as feed kg per kg liveweight gained', () => {
    expect(broilerFeedConversionRatio('12500.000', '7000.000').toFixed(2)).toBe('1.79');
    expect(broilerFeedConversionRatio('1000.000', '0').toFixed(2)).toBe('0.00');
  });

  it('computes layer kg of feed per 30-egg crate and feed cost per crate', () => {
    // 3,000 kg feed over 280 crates = 10.71 kg/crate
    expect(layerFeedPerCrate('3000.000', 280).toFixed(2)).toBe('10.71');
    // ₦840,000 feed cost over 280 crates = ₦3,000.00/crate
    expect(feedCostPerCrate('840000.00', 280).toFixed(2)).toBe('3000.00');
    expect(layerFeedPerCrate('3000.000', 0).toFixed(2)).toBe('0.00');
    expect(feedCostPerCrate('840000.00', 0).toFixed(2)).toBe('0.00');
  });

  it('computes feed runway days and returns null when nothing is being consumed', () => {
    expect(feedRunwayDays('4500.000', '300.000')).toBe(15);
    expect(feedRunwayDays('4500.000', '0')).toBeNull();
    expect(feedRunwayDays('0', '300.000')).toBe(0);
  });
});


// ===========================================================================
//  7. POSTING LAYER — the journal each farm event writes is balanced and
//     classified correctly. These pin the four defects the live end-to-end
//     run exposed: DOC crediting the feed store, a laying flock's run cost
//     never reaching the P&L, egg revenue landing in bird revenue, and a sale
//     booked as overhead instead of cash/receivable.
// ===========================================================================

describe('laying-flock daily run cost reaches the P&L (Dr 5130 / Cr 1440 · 1450)', () => {
  it('expenses feed and vet to COGS and credits the stores they came from', () => {
    const legs = layingFlockRunLegs({ feedCostNgn: '260000.00', vetCostNgn: '40000.00' });
    const bal = assertBalancedJournal(legs);
    expect(bal.debitNgn.toFixed(2)).toBe('300000.00');

    // Two separate COGS debits — feed and vet are distinct run costs.
    const cogsDebits = legs.filter((l) => l.glCode === GL.FARM_COGS && l.side === 'DEBIT');
    expect(cogsDebits.map((l) => l.amountNgn)).toEqual(['260000.00', '40000.00']);
    expect(cogsDebits.reduce((a, l) => a + Number(l.amountNgn), 0)).toBe(300000);
    expect(legs.find((l) => l.glCode === GL.FEED_STORE)?.side).toBe('CREDIT');
    expect(legs.find((l) => l.glCode === GL.FEED_STORE)?.amountNgn).toBe('260000.00');
    expect(legs.find((l) => l.glCode === GL.VET_STORE)?.amountNgn).toBe('40000.00');
    // Never capitalised to the biological asset — a laying flock is at its
    // frozen point-of-lay total.
    expect(legs.some((l) => l.glCode === GL.BIOLOGICAL_LAYER || l.glCode === GL.BIOLOGICAL_GROWING)).toBe(false);
  });

  it('writes nothing for a zero-cost day', () => {
    expect(layingFlockRunLegs({ feedCostNgn: '0', vetCostNgn: '0' })).toHaveLength(0);
  });
});

describe('farm-gate sale revenue split and settlement legs', () => {
  it('credits egg lines to 4130 and everything else to 4140', () => {
    const split = splitFarmSaleRevenue({ eggSubtotalNgn: '250000.00', otherSubtotalNgn: '50000.00' });
    expect(split.eggRevenueNgn.toFixed(2)).toBe('250000.00');
    expect(split.otherRevenueNgn.toFixed(2)).toBe('50000.00');
    expect(split.totalRevenueNgn.toFixed(2)).toBe('300000.00');
  });

  it('allocates a discount pro-rata and still ties to the order total to the kobo', () => {
    // ₦10,000 discount on a ₦250,000 / ₦50,000 split → 5:1
    const split = splitFarmSaleRevenue({ eggSubtotalNgn: '250000.00', otherSubtotalNgn: '50000.00', discountNgn: '10000.00' });
    expect(split.eggRevenueNgn.toFixed(2)).toBe('241666.67');
    expect(split.otherRevenueNgn.toFixed(2)).toBe('48333.33');
    expect(split.eggRevenueNgn.plus(split.otherRevenueNgn).toFixed(2)).toBe('290000.00');
    expect(split.totalRevenueNgn.toFixed(2)).toBe('290000.00');
  });

  it('puts a rounding residual on the bird bucket so the credits sum exactly', () => {
    // ₦1 discount over a 1:1 split of ₦1,000 / ₦1,000 → 0.50 / 0.50 has no
    // residual; use ₦1 over ₦1,000 / ₦1,000 with an odd third party split.
    const split = splitFarmSaleRevenue({ eggSubtotalNgn: '1000.00', otherSubtotalNgn: '1000.00', discountNgn: '0.01' });
    expect(split.eggRevenueNgn.plus(split.otherRevenueNgn).toFixed(2)).toBe('1999.99');
    expect(split.totalRevenueNgn.toFixed(2)).toBe('1999.99');
  });

  it('debits cash received and the unpaid balance as a receivable — never overhead', () => {
    const legs = farmSaleJournalLegs({
      saleRef: 'FSO-2026-0001',
      eggRevenueNgn: '260000.00',
      otherRevenueNgn: '0.00',
      amountPaidNgn: '100000.00',
      eggCogsNgn: '273159.20',
      birdCogsNgn: '0.00',
    });
    assertBalancedJournal(legs);
    expect(legs.find((l) => l.glCode === GL.FARM_CASH)?.amountNgn).toBe('100000.00');
    expect(legs.find((l) => l.glCode === GL.FARM_RECEIVABLE)?.amountNgn).toBe('160000.00');
    expect(legs.find((l) => l.glCode === GL.EGG_REVENUE)?.amountNgn).toBe('260000.00');
    expect(legs.some((l) => l.glCode === GL.FARM_OVERHEAD)).toBe(false);
    expect(legs.find((l) => l.glCode === GL.EGG_ROOM)?.side).toBe('CREDIT');
  });

  it('clamps an over-payment so it cannot create a negative receivable', () => {
    const legs = farmSaleJournalLegs({
      saleRef: 'FSO-2026-0002', eggRevenueNgn: '1000.00', otherRevenueNgn: '0.00',
      amountPaidNgn: '1500.00', eggCogsNgn: '0.00', birdCogsNgn: '0.00',
    });
    assertBalancedJournal(legs);
    expect(legs.find((l) => l.glCode === GL.FARM_CASH)?.amountNgn).toBe('1000.00');
    expect(legs.some((l) => l.glCode === GL.FARM_RECEIVABLE)).toBe(false);
  });

  it('splits the COGS credit between the egg room and the layer flock', () => {
    const legs = farmSaleJournalLegs({
      saleRef: 'FSO-2026-0003', eggRevenueNgn: '100000.00', otherRevenueNgn: '80000.00',
      amountPaidNgn: '180000.00', eggCogsNgn: '60000.00', birdCogsNgn: '25000.00',
    });
    assertBalancedJournal(legs);
    const cogsDebits = legs.filter((l) => l.glCode === GL.FARM_COGS && l.side === 'DEBIT');
    expect(cogsDebits.reduce((a, l) => a + Number(l.amountNgn), 0)).toBe(85000);
    expect(legs.find((l) => l.glCode === GL.EGG_ROOM)?.amountNgn).toBe('60000.00');
    expect(legs.find((l) => l.glCode === GL.BIOLOGICAL_LAYER)?.amountNgn).toBe('25000.00');
    expect(legs.find((l) => l.glCode === GL.BIRD_REVENUE)?.amountNgn).toBe('80000.00');
  });
});

describe('the poultry GL carries the settlement accounts the journal needs', () => {
  it('names the cash, receivable and payable codes', () => {
    expect(GL.FARM_CASH).toBe('1110');
    expect(GL.FARM_RECEIVABLE).toBe('1120');
    expect(GL.FARM_PAYABLE).toBe('2110');
  });
});
