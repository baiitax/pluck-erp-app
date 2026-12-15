/**
 * ============================================================================
 *  STOCK RECONCILIATION ENGINE — "the store is right, the system follows"
 *  ---------------------------------------------------------------------------
 *  A reconciliation is how a physical store check overrides the ERP. The ERP
 *  balance is never edited: the difference is posted as a signed movement, so
 *  the original purchases, cleaning logs and dispatches stay exactly as they
 *  were and the correction sits beside them, attributable and reversible.
 *
 *      adjustment = counted − system
 *
 *  Positive adds stock (the store found more than the books said), negative
 *  removes it (shortage, shrinkage, unrecorded issue). Because every consumer
 *  in the app — inventory position, valuation, costing, dashboards, the
 *  supplier ledger's stock intake — already reads the same movement stream,
 *  one posted reconciliation flows through all of them.
 *
 *  The three stages the store can check:
 *      RAW    unprocessed gum          (one balance per product)
 *      CLEAN  finished clean grades    (one balance per product)
 *      WASTE  by-product grades        (one balance per product PER GRADE —
 *                                      8 grades, so the grade is mandatory)
 *
 *  Nothing here guesses: the system quantity is read from the live position,
 *  snapshotted onto the record, and never re-derived afterwards.
 * ============================================================================
 */

import Decimal from 'decimal.js';

import { getInventoryPosition } from '@/services/inventory-engine';

export type ReconStage = 'RAW' | 'CLEAN' | 'WASTE';

/** The eight by-product grades that carry their own WASTE balance. */
export const WASTE_GRADES = [
  'RED_GUM',
  'DANGER',
  'STONE_GUM',
  'TSAKI',
  'DUST',
  'GRADE_3',
  'POWDER',
  'GRADE_2_SPECIAL',
] as const;

export type WasteGradeCode = (typeof WASTE_GRADES)[number];

/** The eight grades are stored without their display spacing. */
export function wasteGradeLabel(grade: string): string {
  return grade
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * One stock cell: what the ERP holds for a product at one stage, optionally on
 * one by-product grade. This is what a store check is compared against.
 */
export interface StockCell {
  key: string;
  productId: string;
  legacyCode: string;
  productName: string;
  stage: ReconStage;
  wasteGrade: WasteGradeCode | null;
  /** Human label for the selector: "Gum Arabic — Grade II · Waste · Stone Gum". */
  label: string;
  onHandKg: Decimal;
}

/** Signed result of comparing a physical count with the books. */
export interface ReconciliationDelta {
  adjustmentKg: Decimal;
  direction: 'INCREASE' | 'DECREASE' | 'NONE';
}

/**
 * The whole arithmetic of a store check, in one place.
 *
 * `counted` is what the store saw; `systemOnHand` is what the ERP held at that
 * date. Anything else is presentation.
 */
export function computeReconciliationDelta(countedKg: Decimal, systemOnHandKg: Decimal): ReconciliationDelta {
  const adjustmentKg = countedKg.minus(systemOnHandKg);
  return {
    adjustmentKg,
    direction: adjustmentKg.gt(0) ? 'INCREASE' : adjustmentKg.lt(0) ? 'DECREASE' : 'NONE',
  };
}

/** A counted quantity can never be negative; a zero count is a legitimate "nothing left". */
export function validateCountedKg(countedKg: Decimal): string | null {
  if (!countedKg.isFinite()) return 'Enter a valid counted quantity.';
  if (countedKg.lt(0)) return 'A physical count cannot be negative. Enter 0 if the store is empty.';
  return null;
}

/** WASTE is held per grade, so a waste check without one is meaningless. */
export function validateGrade(stage: ReconStage, wasteGrade: string | null): string | null {
  if (stage === 'WASTE' && !wasteGrade) return 'Choose the by-product grade being counted.';
  if (stage === 'WASTE' && wasteGrade && !WASTE_GRADES.includes(wasteGrade as WasteGradeCode)) {
    return 'Unknown by-product grade.';
  }
  if (stage !== 'WASTE' && wasteGrade) return 'Raw and clean stock are held per product, not per grade.';
  return null;
}

/** Result of the separation-of-duties check that gates an override. */
export type OverrideDecision =
  | { allow: true; selfApproval: boolean }
  | { allow: false; code: 'SELF_APPROVAL_NOT_PERMITTED' | 'JUSTIFICATION_REQUIRED'; message: string };

/** Shortest written reason accepted when one person both captures and approves. */
export const MIN_SELF_APPROVAL_REASON = 12;

/** Minimum length of the written justification on a season opening balance. */
export const MIN_OPENING_REASON = 12;

/**
 * Separation of duties, as a rule rather than a comment.
 *
 * The person who captured a check states the variance; the person who approves
 * confirms it. One pair of hands must not do both — otherwise the control is a
 * single person telling themselves the stock is right.
 *
 * A DIRECTOR is allowed to do both, because a small company can have exactly one
 * of them, but only by writing down why, which is stored on the record and in the
 * audit trail. Nobody else may self-approve at any length.
 */
export function decideOverride(input: {
  role: string;
  isCapturer: boolean;
  justification: string;
}): OverrideDecision {
  if (!input.isCapturer) return { allow: true, selfApproval: false };
  if (input.role !== 'DIRECTOR') {
    return {
      allow: false,
      code: 'SELF_APPROVAL_NOT_PERMITTED',
      message:
        'You captured this check, so you cannot approve it. A second approver must post it — that separation is the point of the control.',
    };
  }
  if (input.justification.trim().length < MIN_SELF_APPROVAL_REASON) {
    return {
      allow: false,
      code: 'JUSTIFICATION_REQUIRED',
      message: `You captured this check as well as approving it. Write at least ${MIN_SELF_APPROVAL_REASON} characters explaining why no second approver was available — it is stored on the record.`,
    };
  }
  return { allow: true, selfApproval: true };
}

/** Earliest date the movement stream needs to reach back to. */
const EPOCH = new Date(Date.UTC(2000, 0, 1));

/**
 * What the ERP holds for every product × stage (× grade) as at `asOf`
 * (inclusive). Read straight from the inventory engine, so a store check is
 * always compared against exactly the number the dashboards show.
 */
export async function getStockOnHand(asOf: Date): Promise<StockCell[]> {
  const endExclusive = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate() + 1));
  const position = await getInventoryPosition(EPOCH, endExclusive);

  const cells: StockCell[] = [];
  for (const product of position.products) {
    const base = { productId: product.productId, legacyCode: product.legacyCode, productName: product.name };
    cells.push({
      ...base,
      key: `${product.productId}:RAW`,
      stage: 'RAW',
      wasteGrade: null,
      label: `${product.name} · Raw`,
      onHandKg: new Decimal(product.rawClosingKg.toString()),
    });
    cells.push({
      ...base,
      key: `${product.productId}:CLEAN`,
      stage: 'CLEAN',
      wasteGrade: null,
      label: `${product.name} · Clean`,
      onHandKg: new Decimal(product.cleanClosingKg.toString()),
    });
    for (const grade of product.wasteByGrade) {
      const code = String(grade.wasteGrade);
      if (!WASTE_GRADES.includes(code as WasteGradeCode)) continue;
      cells.push({
        ...base,
        key: `${product.productId}:WASTE:${code}`,
        stage: 'WASTE',
        wasteGrade: code as WasteGradeCode,
        label: `${product.name} · Waste · ${wasteGradeLabel(code)}`,
        onHandKg: new Decimal(grade.closingKg.toString()),
      });
    }
  }
  return cells;
}

/** The cell a check is being made against, or null when the product/grade is unknown. */
export function findStockCell(
  cells: StockCell[],
  productId: string,
  stage: ReconStage,
  wasteGrade: string | null,
): StockCell | null {
  return (
    cells.find(
      (c) =>
        c.productId === productId &&
        c.stage === stage &&
        (stage === 'WASTE' ? c.wasteGrade === wasteGrade : c.wasteGrade === null),
    ) ?? null
  );
}
