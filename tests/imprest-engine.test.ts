import { describe, expect, it } from 'vitest';

import { Decimal } from '@/lib/money';
import { computeImprestPosition } from '@/services/imprest-engine';

// ---------------------------------------------------------------------------
//  The imprest rule the owner set on 2026-12-15:
//      available = disbursed − repaid to the office − general expenses paid
//  with every approved expense charged to the float, director drawings included.
// ---------------------------------------------------------------------------

const d = (v: string | number) => new Decimal(v);

describe('computeImprestPosition', () => {
  it('subtracts both the repayments and the expenses the float paid for', () => {
    const p = computeImprestPosition({
      disbursedNgn: d(32_450_000),
      repaidNgn: d(2_224_390),
      expensesNgn: d(41_917_905),
      expenseCount: 2297,
    });
    // 32,450,000 − 2,224,390 − 41,917,905
    expect(p.availableNgn.toFixed(2)).toBe('-11692295.00');
    expect(p.overspent).toBe(true);
  });

  it('is positive when the float still holds cash', () => {
    const p = computeImprestPosition({
      disbursedNgn: d(10_000_000),
      repaidNgn: d(500_000),
      expensesNgn: d(4_000_000),
      expenseCount: 10,
    });
    expect(p.availableNgn.toFixed(2)).toBe('5500000.00');
    expect(p.overspent).toBe(false);
    expect(p.utilisedPct).toBe('45.00');
  });

  it('never clamps a negative balance to zero', () => {
    const p = computeImprestPosition({
      disbursedNgn: d(0),
      repaidNgn: d(0),
      expensesNgn: d(250_000),
      expenseCount: 1,
    });
    expect(p.availableNgn.toFixed(2)).toBe('-250000.00');
    expect(p.overspent).toBe(true);
  });

  it('carries the expense count through for the audit line', () => {
    const p = computeImprestPosition({
      disbursedNgn: d(1),
      repaidNgn: d(0),
      expensesNgn: d(0),
      expenseCount: 2297,
    });
    expect(p.expenseCount).toBe(2297);
  });
});

describe('computeImprestPosition — ADJUSTMENT entries', () => {
  it('adds a positive adjustment to the float and a negative one reduces it', () => {
    const up = computeImprestPosition({
      disbursedNgn: d(1_000_000), repaidNgn: d(0), adjustmentNgn: d(250_000), expensesNgn: d(0), expenseCount: 0,
    });
    expect(up.availableNgn.toFixed(2)).toBe('1250000.00');

    const down = computeImprestPosition({
      disbursedNgn: d(1_000_000), repaidNgn: d(0), adjustmentNgn: d(-250_000), expensesNgn: d(0), expenseCount: 0,
    });
    expect(down.availableNgn.toFixed(2)).toBe('750000.00');
  });

  it('treats a missing adjustment as zero, so old callers are unchanged', () => {
    const p = computeImprestPosition({ disbursedNgn: d(500), repaidNgn: d(100), expensesNgn: d(50), expenseCount: 3 });
    expect(p.availableNgn.toFixed(2)).toBe('350.00');
    expect(p.adjustmentNgn.toFixed(2)).toBe('0.00');
  });

  it('keeps utilisedPct consistent with the adjustment', () => {
    // 1,000 disbursed + 0 adjustment − 200 repaid − 300 expenses = 500 left → 50% used
    const p = computeImprestPosition({
      disbursedNgn: d(1000), repaidNgn: d(200), adjustmentNgn: d(0), expensesNgn: d(300), expenseCount: 1,
    });
    expect(p.availableNgn.toFixed(2)).toBe('500.00');
    expect(p.utilisedPct).toBe('50.00');
  });
});
