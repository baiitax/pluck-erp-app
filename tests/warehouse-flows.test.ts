import { describe, expect, it } from 'vitest';

import { warehouseCards } from '@/lib/warehouse-flows';
import { Decimal } from '@/lib/money';
import type { ProductStagePosition } from '@/services/inventory-engine';

/** A product position with only the fields the reducer reads. */
function pos(over: Partial<Record<string, string>> = {}): ProductStagePosition {
  const d = (k: string, def = '0') => new Decimal(over[k] ?? def);
  return {
    productId: 'p1', legacyCode: 'GR-I', name: 'Grade I', grade: 'I',
    rawOpeningKg: d('rawOpeningKg'), rawPurchasedKg: d('rawPurchasedKg'), rawUsedKg: d('rawUsedKg'),
    rawAdjustmentKg: d('rawAdjustmentKg'), rawClosingKg: d('rawClosingKg'),
    cleanOpeningKg: d('cleanOpeningKg'), cleanGeneratedKg: d('cleanGeneratedKg'), cleanTransferNetKg: d('cleanTransferNetKg'),
    cleanDispatchedKg: d('cleanDispatchedKg'), cleanAdjustmentKg: d('cleanAdjustmentKg'), cleanClosingKg: d('cleanClosingKg'),
    wasteOpeningKg: d('wasteOpeningKg'), wasteGeneratedKg: d('wasteGeneratedKg'), wasteSoldKg: d('wasteSoldKg'),
    wasteAdjustmentKg: d('wasteAdjustmentKg'), wasteClosingKg: d('wasteClosingKg'),
    wasteByGrade: [], yieldPct: '0.00%', wastePct: '0.00%', unaccountedPct: '0.00%', unaccountedKg: new Decimal(0),
    reconciliationCount: 0, exceptions: [],
  } as ProductStagePosition;
}

describe('warehouseCards', () => {
  it('reads RAW as opening + purchased − used + adjustment = closing', () => {
    const c = warehouseCards([pos({
      rawOpeningKg: '1000', rawPurchasedKg: '25000', rawUsedKg: '6000', rawAdjustmentKg: '-250', rawClosingKg: '19750',
    })]);
    expect(c.raw.openingKg).toBe('1000.000');
    expect(c.raw.inflowKg).toBe('25000.000');
    expect(c.raw.outflowKg).toBe('6000.000');
    expect(c.raw.adjustmentKg).toBe('-250.000');
    expect(c.raw.closingKg).toBe('19750.000');
    expect(c.raw.closingMt).toBe('19.750');
  });

  it('splits CLEAN transfer net onto the side its sign belongs', () => {
    const netIn = warehouseCards([pos({
      cleanOpeningKg: '0', cleanGeneratedKg: '10000', cleanTransferNetKg: '4000', cleanDispatchedKg: '6000', cleanClosingKg: '8000',
    })]);
    expect(netIn.clean.inflowKg).toBe('14000.000');
    expect(netIn.clean.outflowKg).toBe('6000.000');
    expect(netIn.clean.closingKg).toBe('8000.000');

    const netOut = warehouseCards([pos({
      cleanOpeningKg: '0', cleanGeneratedKg: '10000', cleanTransferNetKg: '-4000', cleanDispatchedKg: '6000', cleanClosingKg: '0',
    })]);
    expect(netOut.clean.inflowKg).toBe('10000.000');
    expect(netOut.clean.outflowKg).toBe('10000.000');
    expect(netOut.clean.closingKg).toBe('0.000');
  });

  it('reads WASTE as opening + generated − sold + adjustment = closing', () => {
    const c = warehouseCards([pos({
      wasteOpeningKg: '500', wasteGeneratedKg: '3200', wasteSoldKg: '1100', wasteAdjustmentKg: '75', wasteClosingKg: '2675',
    })]);
    expect(c.waste.closingKg).toBe('2675.000');
    expect(c.waste.deficit).toBe(false);
  });

  it('flags a deficit and NEVER clamps it', () => {
    const c = warehouseCards([pos({ cleanOpeningKg: '0', cleanGeneratedKg: '100', cleanDispatchedKg: '350', cleanAdjustmentKg: '-50', cleanClosingKg: '-300' })]);
    expect(c.clean.closingKg).toBe('-300.000');
    expect(c.clean.deficit).toBe(true);
    expect(c.clean.residualKg).toBe('0.000');
  });

  it('reports a non-zero residual when the engine closing disagrees with its own flows', () => {
    const c = warehouseCards([pos({ rawOpeningKg: '100', rawPurchasedKg: '50', rawUsedKg: '0', rawClosingKg: '200' })]);
    // 100 + 50 − 0 + 0 = 150, but the engine says 200: the proof catches the drift.
    expect(c.raw.closingKg).toBe('150.000');
    expect(c.raw.residualKg).toBe('50.000');
  });

  it('sums across products exactly and handles an empty position', () => {
    const c = warehouseCards([
      pos({ rawOpeningKg: '10.5', rawPurchasedKg: '0.25', rawClosingKg: '10.75' }),
      pos({ rawOpeningKg: '0.1', rawPurchasedKg: '0.2', rawClosingKg: '0.3' }),
    ]);
    expect(c.raw.openingKg).toBe('10.600');
    expect(c.raw.closingKg).toBe('11.050');

    const empty = warehouseCards([]);
    expect(empty.raw.closingKg).toBe('0.000');
    expect(empty.raw.deficit).toBe(false);
  });
});
