import { describe, expect, it } from 'vitest';

import { RATE_CARD, analyseShipment, type AnalyserInput } from '@/lib/shipment-analyser';

const base = (over: Partial<AnalyserInput> = {}): AnalyserInput => ({
  productId: 'Plck-Prd-0002',
  buyingPriceNgnPerTon: '0',
  exportPriceUsdPerTon: '0',
  profitTargetPct: '20',
  fxNgnPerUsd: '1387',
  containers: '1',
  bagsPerContainer: '27',
  bagKg: '1000',
  cleanYieldPct: '100',
  wasteRecoveryPct: '0',
  wasteNrvNgnPerKg: '0',
  financePct: '0',
  rates: RATE_CARD['Plck-Prd-0002']!.rates,
  ...over,
});

const must = (input: AnalyserInput) => {
  const r = analyseShipment(input);
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe('shipment analyser — legacy replay', () => {
  it('reproduces the old cost calculator kobo for kobo on its own inputs', () => {
    const r = must(base());
    // The screenshot: 27 bags × ₦... per bag plus five per-container lines.
    expect(r.overheadTotal.toFixed(2)).toBe('3315510.00');
    expect(r.overheadPerContainer.toFixed(2)).toBe('3315510.00');
    expect(r.safeBuyPriceNgnPerTon.toFixed(2)).toBe('-122796.67');
    expect(r.profitTotal.toFixed(2)).toBe('-3315510.00');
    expect(r.roiPct).toBe('-100.00');
    expect(r.verdict).toBe('OVERPAYING');
  });

  it('splits the card into per-bag variable and per-container fixed lines', () => {
    const r = must(base());
    // cleaning 486,000 + grading 59,400 + sack 97,200 + inner bag 39,420 + loading 24,840 + carriage 337,500
    expect(r.variablePerContainer.toFixed(2)).toBe('1044360.00');
    expect(r.fixedPerContainer.toFixed(2)).toBe('2271150.00'); // transport 1,200,000 + supervisor 183,500 + export 767,650 + escort 0 + misc 120,000
    expect(r.variablePerContainer.plus(r.fixedPerContainer).toFixed(2)).toBe('3315510.00');
  });
});

describe('shipment analyser — real grades', () => {
  it('prices GR-II from ₦5.3m/ton buying and $5,000/ton export', () => {
    const r = must(base({
      buyingPriceNgnPerTon: '5300000', exportPriceUsdPerTon: '5000',
      cleanYieldPct: '80.55', wasteRecoveryPct: '12', wasteNrvNgnPerKg: '432.87',
    }));
    // 27 t clean ÷ 80.55% = 33.522 t raw, 12% of that is waste at ₦432.87/kg.
    expect(r.rawTonsTotal.toFixed(3)).toBe('33.520');
    expect(r.wasteKgTotal.toFixed(0)).toBe('4022');
    expect(r.revenueTotal.toFixed(2)).toBe('187245000.00');
    expect(r.safeBuyPriceNgnPerTon.toFixed(2)).toBe('4608150.43');
    expect(r.verdict).toBe('OVERPAYING');
    expect(r.deltaNgnPerTon.toFixed(2)).toBe('691849.57');
    expect(r.breakEvenUsdPerTon.toFixed(0)).toBe('4785922');
  });

  it('calls a price under the safe price safe, and scales linearly by container', () => {
    const one = must(base({ buyingPriceNgnPerTon: '4000000', exportPriceUsdPerTon: '5000', cleanYieldPct: '80.55', wasteRecoveryPct: '12', wasteNrvNgnPerKg: '432.87' }));
    expect(one.verdict).toBe('SAFE');
    const four = must(base({ buyingPriceNgnPerTon: '4000000', exportPriceUsdPerTon: '5000', cleanYieldPct: '80.55', wasteRecoveryPct: '12', wasteNrvNgnPerKg: '432.87', containers: '4' }));
    expect(Number(four.profitTotal)).toBeCloseTo(Number(one.profitTotal) * 4, 0);
    expect(Number(four.roiPct)).toBeCloseTo(Number(one.roiPct), 6);
    expect(Number(four.safeBuyPriceNgnPerTon)).toBeCloseTo(Number(one.safeBuyPriceNgnPerTon), 2);
  });

  it('hits the profit target when the buying price is set to the safe price', () => {
    const probe = must(base({ buyingPriceNgnPerTon: '4000000', exportPriceUsdPerTon: '5000', cleanYieldPct: '80.55', wasteRecoveryPct: '12', wasteNrvNgnPerKg: '432.87', profitTargetPct: '35' }));
    const atSafe = must(base({
      buyingPriceNgnPerTon: probe.safeBuyPriceNgnPerTon.toFixed(2),
      exportPriceUsdPerTon: '5000', cleanYieldPct: '80.55', wasteRecoveryPct: '12', wasteNrvNgnPerKg: '432.87', profitTargetPct: '35',
    }));
    expect(Number(atSafe.roiPct)).toBeCloseTo(35, 1);
  });

  it('charges finance on material plus overhead', () => {
    const noFin = must(base({ buyingPriceNgnPerTon: '4000000', exportPriceUsdPerTon: '5000', cleanYieldPct: '80.55', wasteRecoveryPct: '12', wasteNrvNgnPerKg: '432.87' }));
    const fin = must(base({ buyingPriceNgnPerTon: '4000000', exportPriceUsdPerTon: '5000', cleanYieldPct: '80.55', wasteRecoveryPct: '12', wasteNrvNgnPerKg: '432.87', financePct: '5' }));
    const base_ = Number(noFin.netMaterialTotal) + Number(noFin.overheadTotal);
    expect(Number(fin.financeTotal)).toBeCloseTo(base_ * 0.05, 0);
    expect(fin.safeBuyPriceNgnPerTon.lt(noFin.safeBuyPriceNgnPerTon)).toBe(true);
  });
});

describe('shipment analyser — guards', () => {
  it('refuses nonsense instead of inventing a number', () => {
    expect(analyseShipment(base({ fxNgnPerUsd: '0' })).ok).toBe(false);
    expect(analyseShipment(base({ bagsPerContainer: '0' })).ok).toBe(false);
    expect(analyseShipment(base({ cleanYieldPct: '0' })).ok).toBe(false);
    expect(analyseShipment(base({ cleanYieldPct: '120' })).ok).toBe(false);
    expect(analyseShipment(base({ cleanYieldPct: '90', wasteRecoveryPct: '20' })).ok).toBe(false);
    expect(analyseShipment(base({ containers: '1.5' })).ok).toBe(false);
    expect(analyseShipment(base({ buyingPriceNgnPerTon: '5,300,000' })).ok).toBe(true); // formatted input tolerated
    expect(analyseShipment(base({ buyingPriceNgnPerTon: 'abc' })).ok).toBe(false);
  });
});
