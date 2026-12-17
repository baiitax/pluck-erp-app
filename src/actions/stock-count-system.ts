/**
 * ============================================================================
 *  STOCK COUNT — the system quantity comes from the ledger, not the keyboard
 *  ---------------------------------------------------------------------------
 *  A physical count is only a control when the VARIANCE is authoritative:
 *
 *      variance = counted (read off the store) − system (read off the ledger)
 *
 *  The capture form used to ask the counter to TYPE the system quantity
 *  (`systemQtyKg` in the schema), and the action trusted what was typed. That
 *  makes the variance whatever the counter believed rather than a measurement
 *  of the difference, and it is not a blind count: an operator who can see or
 *  guess the book figure can land the count on it.
 *
 *  So the action takes the system figure from the same inventory engine every
 *  dashboard reads — `getStockOnHand(countDate)`, snapshotted at the count date
 *  — and ignores any `systemQtyKg` the form posts (it stays in the schema as an
 *  optional field so existing callers and tests keep working). WASTE counts
 *  carry a `wasteGrade`, which the stock_count row cannot store: the grade is
 *  folded onto the notes so the cell that was counted is recoverable, and the
 *  system figure is the balance for THAT grade.
 *
 *  Pure helpers are exported separately so the rule can be unit-tested without
 *  a database.
 * ============================================================================
 */

import Decimal from 'decimal.js';

import { getStockOnHand, findStockCell, type ReconStage } from '@/services/stock-reconciliation-engine';

export interface SystemQuantity {
  systemKg: Decimal;
  /** Human label of the cell the system figure was read from, for the audit note. */
  cellLabel: string;
}

/**
 * Read the ledger balance for one product × stage (× waste grade) as at a date.
 * Throws when the cell does not exist — a count against a cell that is not in
 * the ledger is a data-entry error, not a zero.
 */
export async function readSystemQuantity(input: {
  productId: string;
  stage: ReconStage;
  wasteGrade?: string | null;
  countDate: Date;
}): Promise<SystemQuantity> {
  const cells = await getStockOnHand(input.countDate);
  const cell = findStockCell(cells, input.productId, input.stage, input.stage === 'WASTE' ? input.wasteGrade ?? null : null);
  if (!cell) {
    throw new Error(
      input.stage === 'WASTE'
        ? 'Choose the by-product grade being counted — the system balance is held per grade.'
        : 'That product and stage have no balance in the ledger, so there is nothing to compare the count against.',
    );
  }
  return { systemKg: new Decimal(cell.onHandKg.toString()), cellLabel: cell.label };
}

/** Variance = counted − system, exact to the gram. */
export function countVariance(countedKg: Decimal | string, systemKg: Decimal | string): Decimal {
  return new Decimal(countedKg.toString()).minus(new Decimal(systemKg.toString()));
}

/**
 * Note text that keeps the counted cell recoverable: the stock_count row has no
 * waste_grade column, so a WASTE count would otherwise lose which grade it was.
 */
export function withGradeNote(notes: string | null | undefined, stage: ReconStage, wasteGrade: string | null | undefined): string | null {
  const base = (notes ?? '').trim();
  if (stage !== 'WASTE' || !wasteGrade) return base || null;
  const tag = `Counted cell: WASTE · ${wasteGrade}`;
  return base ? `${base} | ${tag}` : tag;
}
