/**
 * ============================================================================
 *  DATA ACCESS — INVENTORY & WAREHOUSE
 *  ---------------------------------------------------------------------------
 *  All raw SQL goes through the single-query CTEs in `src/services/inventory-engine.ts`.
 *  Prisma `$queryRaw` is parameterised (never string-interpolated) — injection
 *  safe. Returned NUMERIC values come back as strings (pg driver) and are
 *  coerced through `toDecimal` at the call site.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';
import {
  CLEAN_MOVEMENTS_SQL,
  OPENING_BALANCE_SQL,
  RAW_MOVEMENTS_SQL,
  WASTE_MOVEMENTS_SQL,
  computeMovements,
  type MovementSummary,
  type StockMovement,
  type StockStage,
} from '@/services/inventory-engine';
import { AccountingException } from '@/services/errors';

interface RawMovementRow {
  movement_type: string;
  source_id: string;
  source_ref: string;
  movement_date: Date;
  product_id: string;
  product_legacy_code: string;
  product_name: string;
  product_grade: string;
  waste_grade: string | null;
  qty_kg: string;
}

interface OpeningRow {
  stage: string;
  product_id: string;
  waste_grade: string;
  opening_qty_kg: string;
}

export interface StageQueryResult {
  summary: MovementSummary;
  /** True when a physical deficit was detected (summary still populated). */
  hasDeficit: boolean;
  exceptionMessages: string[];
}

/** Opening balances for every stage as of `periodStart` (exclusive). */
export async function getOpeningBalances(
  periodStart: Date,
): Promise<Map<StockStage, Map<string, { qtyKg: string }>>> {
  const rows = await db.$queryRawUnsafe<OpeningRow[]>(OPENING_BALANCE_SQL, periodStart);
  const out = new Map<StockStage, Map<string, { qtyKg: string }>>([
    ['RAW', new Map()],
    ['CLEAN', new Map()],
    ['WASTE', new Map()],
  ]);
  for (const r of rows) {
    const stage = r.stage as StockStage;
    const key = stage === 'WASTE' ? `${r.product_id}::${r.waste_grade}` : r.product_id;
    out.get(stage)?.set(key, { qtyKg: r.opening_qty_kg });
  }
  return out;
}

const SQL_BY_STAGE: Record<StockStage, string> = {
  RAW: RAW_MOVEMENTS_SQL,
  CLEAN: CLEAN_MOVEMENTS_SQL,
  WASTE: WASTE_MOVEMENTS_SQL,
};

/** Raw movement rows for one stage in [periodStart, periodEnd). */
export async function getStageMovements(
  stage: StockStage,
  periodStart: Date,
  periodEnd: Date,
): Promise<StockMovement[]> {
  const rows = await db.$queryRawUnsafe<RawMovementRow[]>(
    SQL_BY_STAGE[stage],
    periodStart,
    periodEnd,
  );
  return rows.map((r) => ({
    movementType: r.movement_type,
    sourceId: r.source_id,
    sourceRef: r.source_ref,
    movementDate: r.movement_date,
    productId: r.product_id,
    productLegacyCode: r.product_legacy_code,
    productName: r.product_name,
    productGrade: r.product_grade,
    ...(r.waste_grade ? { wasteGrade: r.waste_grade } : {}),
    qtyKg: r.qty_kg,
  }));
}

/**
 * Full stage computation for a period: opening balances + in-period movements
 * reduced by the pure engine. A deficit raises `AccountingException` with the
 * summary attached; callers should surface it as an alert row, never zero.
 */
export async function getStageSummary(
  stage: StockStage,
  periodStart: Date,
  periodEnd: Date,
): Promise<StageQueryResult> {
  const [openings, movements] = await Promise.all([
    getOpeningBalances(periodStart),
    getStageMovements(stage, periodStart, periodEnd),
  ]);
  const opening = openings.get(stage) ?? new Map<string, { qtyKg: string }>();

  try {
    const summary = computeMovements(stage, opening, movements, { raiseOnDeficit: true });
    return { summary, hasDeficit: false, exceptionMessages: [] };
  } catch (err) {
    if (err instanceof AccountingException && err.details.length > 0) {
      const summary = computeMovements(stage, opening, movements, { raiseOnDeficit: false });
      return {
        summary,
        hasDeficit: true,
        exceptionMessages: err.details.map((d) => d.message),
      };
    }
    throw err;
  }
}

/** Convenience: all three stages for the period. */
export async function getAllStageSummaries(
  periodStart: Date,
  periodEnd: Date,
): Promise<Record<StockStage, StageQueryResult>> {
  const [raw, clean, waste] = await Promise.all([
    getStageSummary('RAW', periodStart, periodEnd),
    getStageSummary('CLEAN', periodStart, periodEnd),
    getStageSummary('WASTE', periodStart, periodEnd),
  ]);
  return { RAW: raw, CLEAN: clean, WASTE: waste };
}

/** Opening → Closing for a single product (for the expandable valuation ledger). */
export interface ProductMovementDetail {
  productId: string;
  legacyCode: string;
  name: string;
  grade: string;
  openingKg: Decimal;
  inflowKg: Decimal;
  outflowKg: Decimal;
  closingKg: Decimal;
  movements: StockMovement[];
}

export function productDetailFromSummary(
  summary: MovementSummary,
): ProductMovementDetail[] {
  return summary.byProduct.map((b) => ({
    productId: b.productId,
    legacyCode: b.productLegacyCode,
    name: b.productName,
    grade: b.productGrade,
    openingKg: b.openingKg,
    inflowKg: b.inflowKg,
    outflowKg: b.outflowKg,
    closingKg: b.closingKg,
    movements: b.movements,
  }));
}

/** Warehouse tonnage by stage in KG and MT for the Stock & Milling dashboard. */
export async function getWarehouseTonnage(periodStart: Date, periodEnd: Date) {
  const all = await getAllStageSummaries(periodStart, periodEnd);
  const rows: Array<{ stage: StockStage; label: string; qtyKg: Decimal; mt: Decimal; productId: string; legacyCode: string }> = [];

  for (const stage of ['RAW', 'CLEAN'] as const) {
    for (const b of all[stage].summary.byProduct) {
      rows.push({
        stage,
        label: b.productName || b.productLegacyCode,
        qtyKg: b.closingKg,
        mt: b.closingKg.div(1000),
        productId: b.productId,
        legacyCode: b.productLegacyCode,
      });
    }
  }
  for (const b of all.WASTE.summary.byProduct) {
    rows.push({
      stage: 'WASTE',
      label: b.wasteGrade ?? 'UNKNOWN',
      qtyKg: b.closingKg,
      mt: b.closingKg.div(1000),
      productId: b.productId,
      legacyCode: b.productLegacyCode,
    });
  }
  return { rows, all };
}

/** Raw AVCO per product: opening value + approved purchases → value/KG. */
export async function getRawAvcoByProduct(periodStart: Date, periodEnd: Date) {
  const rows = await db.$queryRawUnsafe<
    Array<{
      product_id: string;
      legacy_code: string;
      name: string;
      opening_qty_kg: string;
      opening_value_ngn: string;
      purchase_qty_kg: string;
      purchase_value_ngn: string;
      total_qty_kg: string;
      total_value_ngn: string;
      avco_per_kg: string;
    }>
  >(
    /* sql */ `
    WITH open AS (
      SELECT sp.product_id,
             SUM(sp.qty_kg) AS qty,
             SUM(sp.total_ngn) AS value
      FROM public.stock_purchases sp
      WHERE sp.status = 'APPROVED' AND sp.purchase_date < $1::date
      GROUP BY sp.product_id
    ),
    period AS (
      SELECT sp.product_id,
             SUM(sp.qty_kg) AS qty,
             SUM(sp.total_ngn) AS value
      FROM public.stock_purchases sp
      WHERE sp.status = 'APPROVED'
        AND sp.purchase_date >= $1::date AND sp.purchase_date < $2::date
      GROUP BY sp.product_id
    ),
    allp AS (
      SELECT p.id AS product_id FROM public.products p
      UNION SELECT product_id FROM open
      UNION SELECT product_id FROM period
    )
    SELECT
      p.id AS product_id,
      p.legacy_code,
      p.name,
      COALESCE(o.qty, 0)::text AS opening_qty_kg,
      COALESCE(o.value, 0)::text AS opening_value_ngn,
      COALESCE(pr.qty, 0)::text AS purchase_qty_kg,
      COALESCE(pr.value, 0)::text AS purchase_value_ngn,
      (COALESCE(o.qty, 0) + COALESCE(pr.qty, 0))::text AS total_qty_kg,
      (COALESCE(o.value, 0) + COALESCE(pr.value, 0))::text AS total_value_ngn,
      CASE WHEN (COALESCE(o.qty, 0) + COALESCE(pr.qty, 0)) > 0
        THEN ROUND((COALESCE(o.value, 0) + COALESCE(pr.value, 0)) / (COALESCE(o.qty, 0) + COALESCE(pr.qty, 0)), 4)
        ELSE 0 END::text AS avco_per_kg
    FROM allp
    JOIN public.products p ON p.id = allp.product_id
    LEFT JOIN open o ON o.product_id = p.id
    LEFT JOIN period pr ON pr.product_id = p.id
    ORDER BY p.legacy_code
    `,
    periodStart,
    periodEnd,
  );

  return rows.map((r) => ({
    productId: r.product_id,
    legacyCode: r.legacy_code,
    name: r.name,
    openingQtyKg: toDecimal(r.opening_qty_kg),
    openingValueNgn: toDecimal(r.opening_value_ngn),
    purchaseQtyKg: toDecimal(r.purchase_qty_kg),
    purchaseValueNgn: toDecimal(r.purchase_value_ngn),
    totalQtyKg: toDecimal(r.total_qty_kg),
    totalValueNgn: toDecimal(r.total_value_ngn),
    avcoPerKg: toDecimal(r.avco_per_kg),
  }));
}
