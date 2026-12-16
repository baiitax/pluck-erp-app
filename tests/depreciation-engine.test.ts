import { describe, expect, it } from 'vitest';

import {
  annualChargeNgn,
  chargeForMonth,
  monthKey,
  monthsElapsed,
  planCatchUpDepreciationRun,
  planDepreciationRun,
  type DepreciableAsset,
} from '@/services/depreciation-engine';

const asset = (over: Partial<DepreciableAsset> = {}): DepreciableAsset => ({
  id: 'a1',
  assetCode: 'ASSET-001',
  assetName: 'Factory Building',
  purchaseDate: new Date('2025-09-01T00:00:00Z'),
  acquisitionCostNgn: '494411307.00',
  accumulatedDepreciationNgn: '0.00',
  impairmentNgn: '0.00',
  netBookValueNgn: '494411307.00',
  usefulLifeMonths: 600,
  status: 'ACTIVE',
  disposalDate: null,
  ...over,
});

describe('depreciation — straight-line charge', () => {
  it('charges cost spread over the useful life, whole months', () => {
    // ₦494,411,307 over 600 months = ₦824,018.845 → rounds to ₦824,018.85
    const r = chargeForMonth(asset(), new Date('2026-10-31T00:00:00Z'));
    expect('skip' in r).toBe(false);
    if ('skip' in r) return;
    expect(r.amountNgn.toFixed(2)).toBe('824018.85');
    expect(r.netBookValueAfterNgn.toFixed(2)).toBe('493587288.15');
  });

  it('charges nothing before the acquisition month', () => {
    const r = chargeForMonth(asset(), new Date('2025-08-01T00:00:00Z'));
    expect('skip' in r && r.skip.reason).toBe('NOT_YET_IN_SERVICE');
  });

  it('skips an asset with no useful life rather than inventing one', () => {
    const r = chargeForMonth(asset({ usefulLifeMonths: null }), new Date('2026-10-01T00:00:00Z'));
    expect('skip' in r && r.skip.reason).toBe('NO_USEFUL_LIFE');
  });

  it('skips a disposed asset', () => {
    const r = chargeForMonth(asset({ status: 'DISPOSED' }), new Date('2026-10-01T00:00:00Z'));
    expect('skip' in r && r.skip.reason).toBe('DISPOSED');
  });

  it('never takes net book value below the impairment floor', () => {
    // One month from the end of life: the remainder, not a full monthly charge.
    const nearlyDone = asset({
      acquisitionCostNgn: '1200000.00',
      accumulatedDepreciationNgn: '1199000.00',
      netBookValueNgn: '1000.00',
      usefulLifeMonths: 12,
      purchaseDate: new Date('2025-11-01T00:00:00Z'),
    });
    const r = chargeForMonth(nearlyDone, new Date('2026-10-01T00:00:00Z'));
    expect('skip' in r).toBe(false);
    if ('skip' in r) return;
    expect(r.amountNgn.toFixed(2)).toBe('1000.00');
    expect(r.netBookValueAfterNgn.toFixed(2)).toBe('0.00');
  });

  it('stops charging once the useful life is elapsed', () => {
    const shortLife = asset({ usefulLifeMonths: 12, purchaseDate: new Date('2025-01-01T00:00:00Z') });
    const r = chargeForMonth(shortLife, new Date('2026-06-01T00:00:00Z'));
    expect('skip' in r && r.skip.reason).toBe('FULLY_DEPRECIATED');
  });
});

describe('depreciation — run planning', () => {
  it('plans one line per chargeable asset and totals them', () => {
    const assets = [
      asset(),
      asset({ id: 'a2', assetCode: 'ASSET-002', acquisitionCostNgn: '12000000.00', usefulLifeMonths: 120, purchaseDate: new Date('2025-03-25T00:00:00Z') }),
    ];
    const plan = planDepreciationRun(assets, new Date('2026-10-01T00:00:00Z'));
    expect(plan.lines).toHaveLength(2);
    expect(plan.lines.every((l) => l.month === '2026-10')).toBe(true);
    expect(Number(plan.totalNgn)).toBeCloseTo(824018.85 + 100000, 2);
  });

  it('does not double-charge a month already posted', () => {
    const plan = planDepreciationRun([asset()], new Date('2026-10-01T00:00:00Z'), new Set(['a1']));
    expect(plan.lines).toHaveLength(0);
    expect(plan.skipped[0]?.reason).toBe('ALREADY_POSTED');
    expect(plan.totalNgn).toBe('0.00');
  });

  it('catch-up posts every month from acquisition, carrying the balance forward', () => {
    const short = asset({ usefulLifeMonths: 6, acquisitionCostNgn: '600000.00', netBookValueNgn: '600000.00', purchaseDate: new Date('2026-01-01T00:00:00Z') });
    const plan = planCatchUpDepreciationRun([short], new Date('2026-10-01T00:00:00Z'));
    expect(plan.lines.map((l) => l.month)).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']);
    expect(plan.lines[5]?.netBookValueAfterNgn).toBe('0.00');
    expect(plan.totalNgn).toBe('600000.00');
  });

  it('annual charge is twelve monthly charges', () => {
    const a = asset({ acquisitionCostNgn: '1200000.00', usefulLifeMonths: 120 });
    expect(annualChargeNgn(a).toFixed(2)).toBe('120000.00');
  });

  it('counts whole months between two month-starts', () => {
    expect(monthsElapsed(new Date('2025-09-01T00:00:00Z'), new Date('2026-10-01T00:00:00Z'))).toBe(13);
    expect(monthKey(new Date('2026-01-31T00:00:00Z'))).toBe('2026-01');
  });
});
