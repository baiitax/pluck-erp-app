import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';

import {
  MIN_SELF_APPROVAL_REASON,
  WASTE_GRADES,
  computeReconciliationDelta,
  decideOverride,
  findStockCell,
  validateCountedKg,
  validateGrade,
  wasteGradeLabel,
  type StockCell,
} from '@/services/stock-reconciliation-engine';

const kg = (v: string | number) => new Decimal(v);

// ---------------------------------------------------------------------------
//  The adjustment is the whole arithmetic: counted − system.
// ---------------------------------------------------------------------------

describe('computeReconciliationDelta', () => {
  it('store finds more than the books → positive adjustment (adds stock)', () => {
    const d = computeReconciliationDelta(kg('4000'), kg('3665'));
    expect(d.adjustmentKg.toFixed(3)).toBe('335.000');
    expect(d.direction).toBe('INCREASE');
  });

  it('store finds less than the books → negative adjustment (removes stock)', () => {
    const d = computeReconciliationDelta(kg('900'), kg('1200'));
    expect(d.adjustmentKg.toFixed(3)).toBe('-300.000');
    expect(d.direction).toBe('DECREASE');
  });

  it('a matching count is a real record with a zero adjustment', () => {
    const d = computeReconciliationDelta(kg('1500'), kg('1500'));
    expect(d.adjustmentKg.isZero()).toBe(true);
    expect(d.direction).toBe('NONE');
  });

  it('a store that is empty against a positive book removes the whole balance', () => {
    const d = computeReconciliationDelta(kg('0'), kg('1852.300'));
    expect(d.adjustmentKg.toFixed(3)).toBe('-1852.300');
    expect(d.direction).toBe('DECREASE');
  });

  it('corrects a negative book balance back to zero', () => {
    // the GR-II deficit case: books say −335, the store counts nothing.
    const d = computeReconciliationDelta(kg('0'), kg('-335'));
    expect(d.adjustmentKg.toFixed(3)).toBe('335.000');
    expect(d.direction).toBe('INCREASE');
  });

  it('keeps three-decimal precision (canonical KG)', () => {
    const d = computeReconciliationDelta(kg('1234.567'), kg('1000.001'));
    expect(d.adjustmentKg.toFixed(3)).toBe('234.566');
  });
});

// ---------------------------------------------------------------------------
//  Validation
// ---------------------------------------------------------------------------

describe('validateCountedKg', () => {
  it('accepts zero — an empty store is a legitimate count', () => {
    expect(validateCountedKg(kg('0'))).toBeNull();
  });

  it('rejects a negative count', () => {
    expect(validateCountedKg(kg('-1'))).toMatch(/cannot be negative/i);
  });

  it('accepts a decimal count', () => {
    expect(validateCountedKg(kg('1852.3'))).toBeNull();
  });
});

describe('validateGrade', () => {
  it('a waste count must name its grade', () => {
    expect(validateGrade('WASTE', null)).toMatch(/by-product grade/i);
  });

  it('every one of the eight grades is accepted', () => {
    for (const g of WASTE_GRADES) expect(validateGrade('WASTE', g)).toBeNull();
  });

  it('an unknown grade is rejected', () => {
    expect(validateGrade('WASTE', 'UNSEEN_LOSS')).toMatch(/unknown/i);
  });

  it('raw and clean carry no grade', () => {
    expect(validateGrade('RAW', null)).toBeNull();
    expect(validateGrade('CLEAN', null)).toBeNull();
    expect(validateGrade('RAW', 'DUST')).toMatch(/per product, not per grade/i);
  });

  it('grades render as readable labels', () => {
    expect(wasteGradeLabel('STONE_GUM')).toBe('Stone Gum');
    expect(wasteGradeLabel('GRADE_2_SPECIAL')).toBe('Grade 2 Special');
  });
});

// ---------------------------------------------------------------------------
//  Cell resolution — a check targets exactly one balance
// ---------------------------------------------------------------------------

const cells: StockCell[] = [
  { key: 'p1:RAW', productId: 'p1', legacyCode: 'Plck-Prd-0001', productName: 'GR-I', stage: 'RAW', wasteGrade: null, label: 'GR-I · Raw', onHandKg: kg('1852.3') },
  { key: 'p1:CLEAN', productId: 'p1', legacyCode: 'Plck-Prd-0001', productName: 'GR-I', stage: 'CLEAN', wasteGrade: null, label: 'GR-I · Clean', onHandKg: kg('5008') },
  { key: 'p1:WASTE:DUST', productId: 'p1', legacyCode: 'Plck-Prd-0001', productName: 'GR-I', stage: 'WASTE', wasteGrade: 'DUST', label: 'GR-I · Waste · Dust', onHandKg: kg('120') },
];

describe('findStockCell', () => {
  it('resolves raw and clean per product', () => {
    expect(findStockCell(cells, 'p1', 'RAW', null)?.onHandKg.toFixed(1)).toBe('1852.3');
    expect(findStockCell(cells, 'p1', 'CLEAN', null)?.onHandKg.toFixed(1)).toBe('5008.0');
  });

  it('resolves waste per grade, not per product', () => {
    expect(findStockCell(cells, 'p1', 'WASTE', 'DUST')?.onHandKg.toFixed(1)).toBe('120.0');
    expect(findStockCell(cells, 'p1', 'WASTE', 'TSAKI')).toBeNull();
  });

  it('a raw check resolves the raw balance and ignores a stray grade', () => {
    // validateGrade() rejects RAW+grade before this is called; here the resolver
    // must still never wander into a by-product balance.
    const cell = findStockCell(cells, 'p1', 'RAW', 'DUST');
    expect(cell?.stage).toBe('RAW');
    expect(cell?.onHandKg.toFixed(1)).toBe('1852.3');
  });

  it('an unknown product resolves to nothing', () => {
    expect(findStockCell(cells, 'p9', 'RAW', null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
//  Security protocol — who may authorise an override
// ---------------------------------------------------------------------------

describe('decideOverride (separation of duties)', () => {
  it('a second person may always approve', () => {
    for (const role of ['DIRECTOR', 'CFO', 'HOD', 'OPERATIONS_STAFF']) {
      const d = decideOverride({ role, isCapturer: false, justification: '' });
      expect(d.allow).toBe(true);
      expect(d.allow && d.selfApproval).toBe(false);
    }
  });

  it('the capturer cannot approve their own check, whatever their password', () => {
    for (const role of ['CFO', 'HOD', 'OPERATIONS_STAFF']) {
      const d = decideOverride({ role, isCapturer: true, justification: 'a very long and sincere justification' });
      expect(d.allow).toBe(false);
      expect(!d.allow && d.code).toBe('SELF_APPROVAL_NOT_PERMITTED');
    }
  });

  it('a director may self-approve only with a written reason', () => {
    const silent = decideOverride({ role: 'DIRECTOR', isCapturer: true, justification: '   ' });
    expect(silent.allow).toBe(false);
    expect(!silent.allow && silent.code).toBe('JUSTIFICATION_REQUIRED');

    const short = decideOverride({ role: 'DIRECTOR', isCapturer: true, justification: 'a'.repeat(MIN_SELF_APPROVAL_REASON - 1) });
    expect(short.allow).toBe(false);

    const written = decideOverride({
      role: 'DIRECTOR',
      isCapturer: true,
      justification: 'Only director on site during harvest; no second approver available.',
    });
    expect(written.allow).toBe(true);
    expect(written.allow && written.selfApproval).toBe(true);
  });

  it('the refusal message tells the user what to do next', () => {
    const d = decideOverride({ role: 'CFO', isCapturer: true, justification: '' });
    expect(!d.allow && d.message).toMatch(/second approver/i);
  });
});
