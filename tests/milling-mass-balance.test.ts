import { describe, expect, it } from 'vitest';

import {
  BYPRODUCT_KEYS,
  balanceCleanRow,
  sharesOfRaw,
  summarizeMassBalance,
  pctString,
  type LabelledCleanRow,
} from '@/lib/milling-mass-balance';
import { Decimal } from '@/lib/money';

const row = (over: Partial<LabelledCleanRow> = {}): LabelledCleanRow => ({
  key: 'L-1',
  label: 'L-1 · GR-I',
  rawUsedKg: '1000',
  cleanOutputKg: '800',
  redGumKg: '100',
  dangerKg: '50',
  stoneGumKg: '0',
  tsakiKg: '0',
  dustKg: '0',
  grade3Kg: '0',
  powderKg: '0',
  grade2SpecialKg: '0',
  unseenLossKg: '50',
  ...over,
});

describe('balanceCleanRow', () => {
  it('closes exactly when stored unseen equals raw − clean − Σby-products', () => {
    const b = balanceCleanRow(row());
    expect(b.closes).toBe(true);
    expect(b.impliedUnseenKg.toFixed(3)).toBe('50.000');
    expect(b.residualKg.toFixed(3)).toBe('0.000');
  });

  it('names the residual when the stored unseen is wrong', () => {
    const b = balanceCleanRow(row({ unseenLossKg: '0' }));
    expect(b.closes).toBe(false);
    expect(b.impliedUnseenKg.toFixed(3)).toBe('50.000');
    expect(b.residualKg.toFixed(3)).toBe('-50.000');
  });

  it('accepts a negative unseen on a row whose outputs exceed its raw', () => {
    // Row 30 of the legacy sheet: raw 2350, clean 1927, by-products 1101 → −678.
    const b = balanceCleanRow(row({
      rawUsedKg: '2350', cleanOutputKg: '1927',
      redGumKg: '400', dangerKg: '300', stoneGumKg: '401',
      unseenLossKg: '-678',
    }));
    expect(b.closes).toBe(true);
    expect(b.impliedUnseenKg.toFixed(3)).toBe('-678.000');
  });

  it('treats a missing by-product column as zero', () => {
    const b = balanceCleanRow({ rawUsedKg: '100', cleanOutputKg: '90', unseenLossKg: '10' });
    expect(b.byProductKg.toFixed(3)).toBe('0.000');
    expect(b.closes).toBe(true);
  });

  it('is exact to the gram — no tolerance', () => {
    const b = balanceCleanRow(row({ unseenLossKg: '50.001' }));
    expect(b.closes).toBe(false);
    expect(b.residualKg.toFixed(3)).toBe('0.001');
  });
});

describe('summarizeMassBalance', () => {
  it('closes on a set where every row closes', () => {
    const s = summarizeMassBalance([
      row(),
      row({ key: 'L-2', label: 'L-2', rawUsedKg: '500', cleanOutputKg: '400', redGumKg: '60', dangerKg: '0', unseenLossKg: '40' }),
    ]);
    expect(s.closes).toBe(true);
    expect(s.runs).toBe(2);
    expect(s.offCount).toBe(0);
    expect(s.rawKg.toFixed(3)).toBe('1500.000');
    expect(s.unseenKg.toFixed(3)).toBe('90.000');
  });

  it('does not let a cancelling pair of bad rows hide — both are named', () => {
    const s = summarizeMassBalance([
      row({ key: 'A', unseenLossKg: '60' }), // +10 residual
      row({ key: 'B', unseenLossKg: '40' }), // −10 residual
    ]);
    expect(s.residualKg.isZero()).toBe(true);
    expect(s.offCount).toBe(2);
    expect(s.offRows.map((r) => r.key).sort()).toEqual(['A', 'B']);
    expect(s.closes).toBe(false);
  });

  it('counts runs whose outputs exceed their raw, and the kg of excess', () => {
    const s = summarizeMassBalance([
      row(), // closes
      row({ key: 'OVER', rawUsedKg: '2350', cleanOutputKg: '1927', redGumKg: '400', dangerKg: '300', stoneGumKg: '401', unseenLossKg: '-678' }),
    ]);
    expect(s.overOutputRuns).toBe(1);
    expect(s.overOutputKg.toFixed(3)).toBe('678.000');
    expect(s.closes).toBe(true);
  });

  it('handles an empty set', () => {
    const s = summarizeMassBalance([]);
    expect(s.runs).toBe(0);
    expect(s.closes).toBe(true);
    expect(s.offCount).toBe(0);
  });
});

describe('sharesOfRaw', () => {
  it('sums to exactly 100% because unseen is the balancing figure', () => {
    const shares = sharesOfRaw({
      rawKg: new Decimal(1000), cleanKg: new Decimal(800),
      byProductKg: new Decimal(150), unseenKg: new Decimal(50),
    });
    expect(shares.cleanPct.toFixed(2)).toBe('80.00');
    expect(shares.byProductPct.toFixed(2)).toBe('15.00');
    expect(shares.unseenPct.toFixed(2)).toBe('5.00');
    expect(shares.sumPct.isZero()).toBe(true);
  });

  it('carries a negative unseen through as a negative share', () => {
    const shares = sharesOfRaw({
      rawKg: new Decimal(2350), cleanKg: new Decimal(1927),
      byProductKg: new Decimal(1101), unseenKg: new Decimal(-678),
    });
    expect(shares.unseenPct.toFixed(2)).toBe('-28.85');
    expect(shares.sumPct.abs().lt('0.0001')).toBe(true);
  });

  it('returns zeros for a zero base instead of dividing', () => {
    const shares = sharesOfRaw({ rawKg: new Decimal(0), cleanKg: new Decimal(1), byProductKg: new Decimal(1), unseenKg: new Decimal(1) });
    expect(shares.cleanPct.isZero()).toBe(true);
    expect(shares.sumPct.isZero()).toBe(true);
  });
});

describe('pctString', () => {
  it('prints two decimals and dashes on a zero base', () => {
    expect(pctString(new Decimal(800), new Decimal(1000))).toBe('80.00%');
    expect(pctString(new Decimal(1), new Decimal(0))).toBe('—');
  });
});

describe('the eight by-product keys', () => {
  it('excludes unseen loss (it is the balancing figure, not a by-product)', () => {
    expect(BYPRODUCT_KEYS).toHaveLength(8);
    expect(BYPRODUCT_KEYS).not.toContain('unseenLossKg');
  });
});
