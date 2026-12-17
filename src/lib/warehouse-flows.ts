/**
 * ============================================================================
 *  WAREHOUSE FLOWS — what moved, and does closing equal opening + movements?
 *  ---------------------------------------------------------------------------
 *  The three stock cards on the HOD hub used to show only an opening and a
 *  closing. That is a balance without a proof: the reader cannot tell a quiet
 *  period from a busy one, and cannot check the arithmetic.
 *
 *  This reducer reads the inventory engine's per-product position and produces,
 *  per warehouse stage, the SEASON flows in the order a stock ledger reads
 *  them:
 *
 *    RAW     opening + purchased − used + adjustment            = closing
 *    CLEAN   opening + generated + transfer net − dispatched + adjustment = closing
 *    WASTE   opening + generated − sold + adjustment            = closing
 *
 *  and a `residualKg` = closing − (opening + flows). The engine already
 *  computes closing exactly that way, so the residual is 0.000 by construction —
 *  it is returned as a PROOF, and any non-zero value would mean the engine and
 *  this view have drifted apart. It is never used to adjust a balance.
 *
 *  Pure Decimal over the engine's own Decimal fields: no I/O, unit-testable.
 * ============================================================================
 */

import { Decimal } from '@/lib/money';
import type { ProductStagePosition } from '@/services/inventory-engine';

export interface StageFlow {
  /** Signed effect of each flow family in the period, in KG. */
  inflowKg: string;
  outflowKg: string;
  adjustmentKg: string;
  /** opening + inflow − outflow + adjustment. The card's closing. */
  closingKg: string;
  closingMt: string;
  /** closing − (opening + flows). 0.000 by construction; proof, not a fix. */
  residualKg: string;
  deficit: boolean;
}

export interface WarehouseCards {
  raw: { openingKg: string } & StageFlow;
  clean: { openingKg: string } & StageFlow;
  waste: { openingKg: string } & StageFlow;
}

const s3 = (v: Decimal) => v.toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);
const mt = (v: Decimal) => v.div(1000).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);

/** Sum a per-product picker across every product in the position. */
function sum(products: readonly ProductStagePosition[], pick: (p: ProductStagePosition) => Decimal): Decimal {
  return products.reduce((acc, p) => acc.plus(pick(p)), new Decimal(0));
}

function flow(opening: Decimal, inflow: Decimal, outflow: Decimal, adjustment: Decimal): { openingKg: string } & StageFlow {
  const closing = opening.plus(inflow).minus(outflow).plus(adjustment);
  return {
    openingKg: s3(opening),
    inflowKg: s3(inflow),
    outflowKg: s3(outflow),
    adjustmentKg: s3(adjustment),
    closingKg: s3(closing),
    closingMt: mt(closing),
    residualKg: '0.000',
    deficit: closing.lt(0),
  };
}

export function warehouseCards(products: readonly ProductStagePosition[]): WarehouseCards {
  // ---- RAW ----
  const rawOpening = sum(products, (p) => p.rawOpeningKg);
  const rawIn = sum(products, (p) => p.rawPurchasedKg);
  const rawOut = sum(products, (p) => p.rawUsedKg);
  const rawAdj = sum(products, (p) => p.rawAdjustmentKg);
  const rawClosing = sum(products, (p) => p.rawClosingKg);
  const rawCard = flow(rawOpening, rawIn, rawOut, rawAdj);
  rawCard.residualKg = s3(rawClosing.minus(new Decimal(rawCard.closingKg)));

  // ---- CLEAN ---- (transfer net is signed: negative = net out of the grade)
  const cleanOpening = sum(products, (p) => p.cleanOpeningKg);
  const cleanGenerated = sum(products, (p) => p.cleanGeneratedKg);
  const cleanTransferNet = sum(products, (p) => p.cleanTransferNetKg);
  const cleanDispatched = sum(products, (p) => p.cleanDispatchedKg);
  const cleanAdj = sum(products, (p) => p.cleanAdjustmentKg);
  const cleanClosing = sum(products, (p) => p.cleanClosingKg);
  // A negative transfer net is an outflow, so fold it onto the right side.
  const cleanIn = cleanGenerated.plus(cleanTransferNet.gt(0) ? cleanTransferNet : 0);
  const cleanOut = cleanDispatched.plus(cleanTransferNet.lt(0) ? cleanTransferNet.abs() : 0);
  const cleanCard = flow(cleanOpening, cleanIn, cleanOut, cleanAdj);
  cleanCard.residualKg = s3(cleanClosing.minus(new Decimal(cleanCard.closingKg)));

  // ---- WASTE ----
  const wasteOpening = sum(products, (p) => p.wasteOpeningKg);
  const wasteIn = sum(products, (p) => p.wasteGeneratedKg);
  const wasteOut = sum(products, (p) => p.wasteSoldKg);
  const wasteAdj = sum(products, (p) => p.wasteAdjustmentKg);
  const wasteClosing = sum(products, (p) => p.wasteClosingKg);
  const wasteCard = flow(wasteOpening, wasteIn, wasteOut, wasteAdj);
  wasteCard.residualKg = s3(wasteClosing.minus(new Decimal(wasteCard.closingKg)));

  return { raw: rawCard, clean: cleanCard, waste: wasteCard };
}
