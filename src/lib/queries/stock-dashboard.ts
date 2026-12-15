/**
 * ============================================================================
 *  STOCK & MILLING DASHBOARD — data assembly (Phase 3, Module B)
 *  ---------------------------------------------------------------------------
 *  Accessible to ALL authenticated roles (DIRECTOR, CFO, HOD, OPERATIONS).
 *
 *  Two grouped queries + the single inventory-position CTE:
 *    1. `getInventoryPosition` — RAW / CLEAN / WASTE physical balances
 *       including the full 8-grade by-product matrix.
 *    2. Daily cleaning logs grouped by product — raw used, clean output,
 *       per-grade waste columns and unseen loss → milling efficiency.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';
import { getInventoryPosition, type InventoryPosition } from '@/services/inventory-engine';
import { buildWasteMatrix, type WasteMatrixRow } from '@/lib/queries/control-center';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s3 = (v: Decimal | string) => toDecimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);

function pctStr(part: Decimal, whole: Decimal): string {
  if (whole.lte(0)) return '0.00%';
  return `${part.div(whole).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}%`;
}

export interface MillingRow {
  productId: string;
  legacyCode: string;
  productName: string;
  rawUsedKg: string;
  cleanGeneratedKg: string;
  wasteGeneratedKg: string;
  unseenKg: string;
  cleanYieldPct: string;
  wastePct: string;
  unseenPct: string;
  cleanYieldAxis: number;
  wasteAxis: number;
  unseenAxis: number;
}

export interface StockDashboardData {
  warehouses: {
    raw: { openingKg: string; closingKg: string; closingMt: string; deficit: boolean };
    clean: { openingKg: string; closingKg: string; closingMt: string; deficit: boolean };
    waste: { openingKg: string; closingKg: string; closingMt: string; deficit: boolean };
  };
  wasteMatrix: WasteMatrixRow[];
  wasteTotals: { generatedKg: string; soldKg: string; closingKg: string };
  milling: MillingRow[];
  millingTotals: {
    rawUsedKg: string;
    cleanGeneratedKg: string;
    wasteGeneratedKg: string;
    unseenKg: string;
    cleanYieldPct: string;
    wastePct: string;
    unseenPct: string;
  };
  exceptions: Array<{ code: string; severity: string; message: string }>;
}

interface MillingDbRow {
  product_id: string;
  legacy_code: string;
  name: string;
  raw_used_kg: string;
  clean_output_kg: string;
  waste_kg: string;
  unseen_kg: string;
}

export async function getStockDashboardData(periodStart: Date, periodEnd: Date): Promise<StockDashboardData> {
  const start = utcDay(periodStart);
  const end = utcDay(periodEnd);

  const [position, millingRows] = await Promise.all([
    getInventoryPosition(start, end),
    db.$queryRawUnsafe<MillingDbRow[]>(
      `SELECT l.product_id, p.legacy_code, p.name,
              COALESCE(SUM(l.raw_used_kg), 0)::text AS raw_used_kg,
              COALESCE(SUM(l.clean_output_kg), 0)::text AS clean_output_kg,
              COALESCE(SUM(l.red_gum_kg + l.danger_kg + l.stone_gum_kg + l.tsaki_kg
                         + l.dust_kg + l.grade_3_kg + l.powder_kg + l.grade_2_special_kg), 0)::text AS waste_kg,
              COALESCE(SUM(l.unseen_loss_kg), 0)::text AS unseen_kg
       FROM public.daily_cleaning_logs l
       JOIN public.products p ON p.id = l.product_id
       WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
         AND l.production_date >= $1::date AND l.production_date < $2::date
       GROUP BY l.product_id, p.legacy_code, p.name
       ORDER BY p.legacy_code`,
      start, end,
    ),
  ]);

  const pos = position as InventoryPosition;

  const rawTotal = pos.products.reduce(
    (acc, p) => ({
      opening: acc.opening.plus(p.rawOpeningKg),
      closing: acc.closing.plus(p.rawClosingKg),
    }),
    { opening: new Decimal(0), closing: new Decimal(0) },
  );
  const cleanTotal = pos.products.reduce(
    (acc, p) => ({
      opening: acc.opening.plus(p.cleanOpeningKg),
      closing: acc.closing.plus(p.cleanClosingKg),
    }),
    { opening: new Decimal(0), closing: new Decimal(0) },
  );
  const wasteTotal = pos.products.reduce(
    (acc, p) => ({
      opening: acc.opening.plus(p.wasteOpeningKg),
      closing: acc.closing.plus(p.wasteClosingKg),
    }),
    { opening: new Decimal(0), closing: new Decimal(0) },
  );

  const wasteMatrix = buildWasteMatrix(pos);
  const wasteTotals = wasteMatrix.reduce(
    (acc, r) => ({
      generated: acc.generated.plus(toDecimal(r.generatedKg)),
      sold: acc.sold.plus(toDecimal(r.soldKg)),
      closing: acc.closing.plus(toDecimal(r.closingKg)),
    }),
    { generated: new Decimal(0), sold: new Decimal(0), closing: new Decimal(0) },
  );

  let rawUsed = new Decimal(0);
  let cleanGen = new Decimal(0);
  let wasteGen = new Decimal(0);
  let unseen = new Decimal(0);

  const milling: MillingRow[] = millingRows.map((r) => {
    const raw = toDecimal(r.raw_used_kg);
    const clean = toDecimal(r.clean_output_kg);
    const waste = toDecimal(r.waste_kg);
    const unseenKg = toDecimal(r.unseen_kg);
    rawUsed = rawUsed.plus(raw);
    cleanGen = cleanGen.plus(clean);
    wasteGen = wasteGen.plus(waste);
    unseen = unseen.plus(unseenKg);
    return {
      productId: r.product_id,
      legacyCode: r.legacy_code,
      productName: r.name,
      rawUsedKg: s3(raw),
      cleanGeneratedKg: s3(clean),
      wasteGeneratedKg: s3(waste),
      unseenKg: s3(unseenKg),
      cleanYieldPct: pctStr(clean, raw),
      wastePct: pctStr(waste, raw),
      unseenPct: pctStr(unseenKg, raw),
      cleanYieldAxis: raw.gt(0) ? clean.div(raw).times(100).toDecimalPlaces(2).toNumber() : 0,
      wasteAxis: raw.gt(0) ? waste.div(raw).times(100).toDecimalPlaces(2).toNumber() : 0,
      unseenAxis: raw.gt(0) ? unseenKg.div(raw).times(100).toDecimalPlaces(2).toNumber() : 0,
    };
  });

  return {
    warehouses: {
      raw: {
        openingKg: s3(rawTotal.opening),
        closingKg: s3(rawTotal.closing),
        closingMt: s3(rawTotal.closing.div(1000)),
        deficit: rawTotal.closing.lt(0),
      },
      clean: {
        openingKg: s3(cleanTotal.opening),
        closingKg: s3(cleanTotal.closing),
        closingMt: s3(cleanTotal.closing.div(1000)),
        deficit: cleanTotal.closing.lt(0),
      },
      waste: {
        openingKg: s3(wasteTotal.opening),
        closingKg: s3(wasteTotal.closing),
        closingMt: s3(wasteTotal.closing.div(1000)),
        deficit: wasteTotal.closing.lt(0),
      },
    },
    wasteMatrix,
    wasteTotals: {
      generatedKg: s3(wasteTotals.generated),
      soldKg: s3(wasteTotals.sold),
      closingKg: s3(wasteTotals.closing),
    },
    milling,
    millingTotals: {
      rawUsedKg: s3(rawUsed),
      cleanGeneratedKg: s3(cleanGen),
      wasteGeneratedKg: s3(wasteGen),
      unseenKg: s3(unseen),
      cleanYieldPct: pctStr(cleanGen, rawUsed),
      wastePct: pctStr(wasteGen, rawUsed),
      unseenPct: pctStr(unseen, rawUsed),
    },
    exceptions: pos.exceptions.map((e) => ({ code: e.code, severity: e.severity, message: e.message })),
  };
}
