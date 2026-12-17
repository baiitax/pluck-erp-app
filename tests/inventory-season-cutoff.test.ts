import { describe, expect, it } from 'vitest';

import {
  computeInventoryPosition,
  seasonStartFor,
  type InventoryMovement,
  type ProductRef,
} from '@/services/inventory-engine';
import { resolvePeriod } from '@/lib/period';

/**
 * THE SEASON CUT-OFF
 * ---------------------------------------------------------------------------
 * The stock ledger is a season ledger. It opens at 0.00 kg on 1 November and
 * counts only what was bought and cleaned on or after that date. History is
 * kept in full — it simply never becomes opening stock, so a legacy
 * carry-forward can no longer seed a closing balance or a negative opening.
 * The only thing that may open the ledger is a posted opening-stock count with
 * a real count date on or after the season start.
 */

const GR1: ProductRef = { id: 'p-gr1', legacyCode: 'Plck-Prd-0001', name: 'Gum Arabic — Grade I', grade: 'GR_I' };
const PRODUCTS: ProductRef[] = [GR1];
const DAY = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const positionOf = (position: ReturnType<typeof computeInventoryPosition>, ref: ProductRef) => {
  const row = position.products.find((p) => p.productId === ref.id);
  if (!row) throw new Error(`Product ${ref.legacyCode} missing`);
  return row;
};
const SEASON_2026 = { start: DAY('2025-11-01'), end: DAY('2026-11-01') };

let seq = 0;
function mv(
  kind: InventoryMovement['kind'],
  qtyKg: string,
  date: string,
  opts: Partial<InventoryMovement> = {},
): InventoryMovement {
  seq += 1;
  return {
    kind,
    stage: kind === 'RAW_PURCHASE' || kind === 'RAW_USED' ? 'RAW' : kind.startsWith('WASTE') ? 'WASTE' : 'CLEAN',
    productId: GR1.id,
    movementDate: DAY(date),
    sourceId: `src-${seq}`,
    sourceRef: `REF-${seq}`,
    qtyKg,
    ...opts,
  };
}

describe('season cut-off — the ledger opens at zero', () => {
  it('moves the season start to 1 November of the season the date falls in', () => {
    expect(seasonStartFor('2025-11-01').toISOString().slice(0, 10)).toBe('2025-11-01');
    expect(seasonStartFor('2026-10-31').toISOString().slice(0, 10)).toBe('2025-11-01');
    expect(seasonStartFor('2026-11-01').toISOString().slice(0, 10)).toBe('2026-11-01');
    expect(seasonStartFor('2026-03-15').toISOString().slice(0, 10)).toBe('2025-11-01');
  });

  it('agrees with the fiscal calendar MAIN_SEASON window', () => {
    const p = resolvePeriod('MAIN_SEASON', 2026);
    expect(seasonStartFor(p.start).getTime()).toBe(p.start.getTime());
  });

  it('pre-season purchases never become opening stock', () => {
    const position = computeInventoryPosition(
      PRODUCTS,
      [
        mv('RAW_PURCHASE', '177886', '2025-08-12', { sourceRef: 'OLD-BOOK' }), // history, before the season
        mv('RAW_PURCHASE', '144563', '2026-01-20', { sourceRef: 'SEASON-BUY' }),
        mv('RAW_USED', '-144867.7', '2026-06-10', { sourceRef: 'SEASON-CLEAN' }),
      ],
      SEASON_2026,
      { raiseOnDeficit: false },
    );
    const p = position.products[0]!;
    expect(p.rawOpeningKg.toFixed(3)).toBe('0.000');
    expect(p.rawPurchasedKg.toFixed(3)).toBe('144563.000');
    expect(p.rawClosingKg.toFixed(3)).toBe('-304.700');
    expect(position.totals.rawOpeningKg.toFixed(3)).toBe('0.000');
  });

  it('pre-season cleaning and dispatch never reach the season ledger', () => {
    const position = computeInventoryPosition(
      PRODUCTS,
      [
        mv('CLEAN_OUTPUT', '152532', '2025-09-01', { sourceRef: 'OLD-CLEAN' }),
        mv('DISPATCH', '-154000', '2025-09-15', { sourceRef: 'OLD-DSP' }),
        mv('CLEAN_OUTPUT', '133832.8', '2026-02-01', { sourceRef: 'SEASON-CLEAN' }),
      ],
      SEASON_2026,
      { raiseOnDeficit: false },
    );
    const p = position.products[0]!;
    expect(p.cleanOpeningKg.toFixed(3)).toBe('0.000');
    expect(p.cleanGeneratedKg.toFixed(3)).toBe('133832.800');
    expect(p.cleanClosingKg.toFixed(3)).toBe('133832.800');
  });

  it('a legacy opening-stock carry-in with no count date is ignored', () => {
    const position = computeInventoryPosition(
      PRODUCTS,
      [
        mv('RECONCILIATION', '4000', '2025-12-31', {
          sourceRef: 'REC-CS-CLEAN-GRII',
          isReconciliation: true,
          reconciliationStatus: 'POSTED',
          isOpeningStock: true,
        }),
      ],
      { start: DAY('2025-12-31'), end: DAY('2026-11-01') },
      { raiseOnDeficit: false },
    );
    // No count date was supplied, so it is history — the ledger stays at 0.00.
    const p = position.products[0]!;
    expect(p.cleanOpeningKg.toFixed(3)).toBe('0.000');
    expect(p.cleanClosingKg.toFixed(3)).toBe('4000.000'); // it is still in the record as a movement
  });

  it('a real physical count posted at the season start opens the ledger', () => {
    const position = computeInventoryPosition(
      PRODUCTS,
      [
        mv('RECONCILIATION', '21000', '2025-11-01', {
          sourceRef: 'OPENING-COUNT',
          isReconciliation: true,
          reconciliationStatus: 'POSTED',
          isOpeningStock: true,
        }),
        mv('CLEAN_OUTPUT', '5000', '2026-01-10'),
      ],
      { start: DAY('2026-01-01'), end: DAY('2026-11-01') },
      { raiseOnDeficit: false },
    );
    const p = position.products[0]!;
    expect(p.cleanOpeningKg.toFixed(3)).toBe('21000.000');
    expect(p.cleanClosingKg.toFixed(3)).toBe('26000.000');
  });
});

describe('stock attribution — a dispatch that ships the previous season\'s stock', () => {
  const season2026 = { start: DAY('2025-11-01'), end: DAY('2026-11-01') };
  const season2027 = { start: DAY('2026-11-01'), end: DAY('2027-11-01') };

  const flagged = (date: string, seasonYear: number): InventoryMovement =>
    mv('DISPATCH', '-21000', date, {
      sourceRef: 'Plck-Log-791-277',
      stage: 'CLEAN',
      stockSeasonYear: seasonYear,
    });

  it('draws on the season it was flagged to, not the season of its date', () => {
    const movements = [
      mv('CLEAN_OUTPUT', '131000', '2026-04-01', { sourceRef: 'SEASON-CLEAN' }),
      flagged('2026-11-01', 2026), // 1 Nov 2026 — first day of season 2027
    ];
    const s26 = positionOf(computeInventoryPosition(PRODUCTS, movements, season2026), GR1);
    const s27 = positionOf(computeInventoryPosition(PRODUCTS, movements, season2027), GR1);

    expect(s26.cleanDispatchedKg.toFixed(3)).toBe('21000.000');
    expect(s26.cleanClosingKg.toFixed(3)).toBe('110000.000'); // 131,000 − 21,000
    expect(s27.cleanDispatchedKg.toFixed(3)).toBe('0.000');
    expect(s27.cleanClosingKg.toFixed(3)).toBe('0.000'); // the new season opens flat
  });

  it('a dispatch with no flag stays in the season of its date', () => {
    const movements = [mv('DISPATCH', '-21000', '2026-11-01', { stage: 'CLEAN' })];
    const s26 = positionOf(computeInventoryPosition(PRODUCTS, movements, season2026), GR1);
    const s27 = positionOf(computeInventoryPosition(PRODUCTS, movements, season2027), GR1);
    expect(s26.cleanDispatchedKg.toFixed(3)).toBe('0.000');
    expect(s27.cleanDispatchedKg.toFixed(3)).toBe('21000.000');
  });

  it('the default year is the season in progress on the real date', () => {
    // 17 Dec 2026 is inside Main Season 2027 (1 Nov 2026 → 31 Oct 2027).
    expect(resolvePeriod('MAIN_SEASON', 2027).start.toISOString().slice(0, 10)).toBe('2026-11-01');
  });
});
