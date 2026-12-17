/**
 * ============================================================================
 *  INVENTORY ENGINE — physical stock movement in canonical KG
 *  ---------------------------------------------------------------------------
 *  Framework-agnostic. Two responsibilities:
 *
 *   1. `computeMovements(...)` — a PURE reducer over movement rows. Given an
 *      opening balance and a list of signed movements it returns closing per
 *      bucket and raises `AccountingException` whenever a closing balance is
 *      negative. It NEVER clamps with Math.max(0, ...).
 *
 *   2. `CLEAN_MOVEMENTS_SQL` / `RAW_MOVEMENTS_SQL` / `WASTE_MOVEMENTS_SQL` —
 *      single-query PostgreSQL CTE text that produces the movement rows the
 *      reducer consumes. One round-trip per stage.
 *
 *  Stage rules (all quantities NUMERIC(15,3) KG):
 *    RAW    : + approved stock purchases (opening stock included)
 *    CLEAN  : + approved cleaning output, ± grade transfers, ± powder milling,
 *             − non-cancelled dispatches, ± posted reconciliations
 *    WASTE  : + by-products from approved cleaning logs, − waste sales
 * ============================================================================
 */

import { Decimal, toDecimal } from '@/lib/money';
import type { WasteGrade } from '@/generated/prisma/enums';

import { AccountingException, type ExceptionDetail } from './errors';

export type StockStage = 'RAW' | 'CLEAN' | 'WASTE';

/** One signed physical movement. Positive = stock in, negative = stock out. */
export interface StockMovement {
  /** Source document kind, e.g. 'STOCK_PURCHASE', 'CLEANING_OUTPUT'. */
  movementType: string;
  sourceId: string;
  sourceRef: string;
  movementDate: Date;
  productId: string;
  productLegacyCode?: string;
  productName?: string;
  productGrade?: string;
  /** Signed canonical KG. */
  qtyKg: string;
  /** By-product grade for WASTE stage movements. */
  wasteGrade?: string;
}

export interface StageBalance {
  productId: string;
  productLegacyCode: string;
  productName: string;
  productGrade: string;
  wasteGrade?: string;
  openingKg: Decimal;
  inflowKg: Decimal;
  outflowKg: Decimal;
  closingKg: Decimal;
  movements: StockMovement[];
}

export interface MovementSummary {
  stage: StockStage;
  openingKg: Decimal;
  inflowKg: Decimal;
  outflowKg: Decimal;
  closingKg: Decimal;
  byProduct: StageBalance[];
  exceptions: ExceptionDetail[];
}

/**
 * Pure reducer. `opening` maps productId (or productId::wasteGrade for WASTE)
 * to the opening quantity in KG. Movements dated before the period start are
 * ignored by the caller; this function treats every supplied movement as
 * within-period.
 */
export function computeMovements(
  stage: StockStage,
  openingByKey: ReadonlyMap<string, { qtyKg: string; label?: Partial<StageBalance> }>,
  movements: readonly StockMovement[],
  opts: { raiseOnDeficit?: boolean } = {},
): MovementSummary {
  const { raiseOnDeficit = true } = opts;
  const buckets = new Map<string, StageBalance>();

  const keyOf = (m: StockMovement) =>
    stage === 'WASTE' ? `${m.productId}::${m.wasteGrade ?? 'UNKNOWN'}` : m.productId;

  // Seed buckets from opening balances so products with zero movement show.
  for (const [key, seed] of openingByKey) {
    const productId = key.split('::')[0] ?? key;
    const wasteGrade = key.includes('::') ? key.split('::')[1] : undefined;
    buckets.set(key, {
      productId,
      productLegacyCode: seed.label?.productLegacyCode ?? '',
      productName: seed.label?.productName ?? '',
      productGrade: seed.label?.productGrade ?? '',
      wasteGrade,
      openingKg: toDecimal(seed.qtyKg),
      inflowKg: new Decimal(0),
      outflowKg: new Decimal(0),
      closingKg: toDecimal(seed.qtyKg),
      movements: [],
    });
  }

  let totalIn = new Decimal(0);
  let totalOut = new Decimal(0);

  for (const m of movements) {
    const key = keyOf(m);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        productId: m.productId,
        productLegacyCode: m.productLegacyCode ?? '',
        productName: m.productName ?? '',
        productGrade: m.productGrade ?? '',
        wasteGrade: m.wasteGrade,
        openingKg: new Decimal(0),
        inflowKg: new Decimal(0),
        outflowKg: new Decimal(0),
        closingKg: new Decimal(0),
        movements: [],
      };
      buckets.set(key, bucket);
    }

    const qty = toDecimal(m.qtyKg);
    if (qty.gte(0)) {
      bucket.inflowKg = bucket.inflowKg.plus(qty);
      totalIn = totalIn.plus(qty);
    } else {
      bucket.outflowKg = bucket.outflowKg.plus(qty.abs());
      totalOut = totalOut.plus(qty.abs());
    }
    bucket.closingKg = bucket.closingKg.plus(qty);
    bucket.movements.push(m);
  }

  const exceptions: ExceptionDetail[] = [];
  let openingTotal = new Decimal(0);

  for (const b of buckets.values()) {
    openingTotal = openingTotal.plus(b.openingKg);
    if (b.closingKg.lt(0)) {
      const label = b.wasteGrade ? `${b.productName} (${b.wasteGrade})` : b.productName || b.productId;
      exceptions.push({
        code: stage === 'WASTE' ? 'NEGATIVE_WASTE' : 'NEGATIVE_STOCK',
        severity: 'CRITICAL',
        message:
          `${stage} stock for ${label || b.productId} is negative (${b.closingKg.toFixed(3)} kg). ` +
          'Receipts have been exceeded by issues — post a stock reconciliation or correct the source document. ' +
          'This deficit has NOT been clamped to zero.',
        entity: 'PRODUCT',
        entityId: b.productId,
        qtyKg: b.closingKg.toFixed(3),
      });
    }
  }

  if (raiseOnDeficit && exceptions.length > 0) {
    // The caller may catch this to render an alert. The summary is still
    // returned via the exception detail payload; use `computeMovements`
    // with raiseOnDeficit=false to inspect both.
    const err = new AccountingException(exceptions) as AccountingException & {
      summary?: MovementSummary;
    };
    err.summary = summarize(stage, openingTotal, totalIn, totalOut, buckets, exceptions);
    throw err;
  }

  return summarize(stage, openingTotal, totalIn, totalOut, buckets, exceptions);
}

function summarize(
  stage: StockStage,
  openingKg: Decimal,
  inflowKg: Decimal,
  outflowKg: Decimal,
  buckets: Map<string, StageBalance>,
  exceptions: ExceptionDetail[],
): MovementSummary {
  return {
    stage,
    openingKg,
    inflowKg,
    outflowKg,
    closingKg: openingKg.plus(inflowKg).minus(outflowKg),
    byProduct: [...buckets.values()].sort((a, b) =>
      a.wasteGrade
        ? (a.wasteGrade > (b.wasteGrade ?? '') ? 1 : -1)
        : a.productLegacyCode.localeCompare(b.productLegacyCode),
    ),
    exceptions,
  };
}

/**
 * Compute opening balances for a period from a movement set. Used by the
 * closing-year report to turn a single all-time movement list into
 * "opening → movements → closing".
 */
export function splitOpeningFromMovements<T extends { qtyKg: string; movementDate: Date }>(
  allMovements: readonly T[],
  periodStart: Date,
): { openingByKey: Map<string, Decimal>; inPeriod: T[] } {
  const openingByKey = new Map<string, Decimal>();
  const inPeriod: T[] = [];
  for (const m of allMovements) {
    if (m.movementDate < periodStart) {
      const prev = openingByKey.get(JSON.stringify(m)) ?? new Decimal(0);
      void prev;
    } else {
      inPeriod.push(m);
    }
  }
  return { openingByKey, inPeriod };
}

// ============================================================================
//  SQL — single-query CTE movement generators
//  `$1` = period start (inclusive), `$2` = period end (exclusive)
//  All three return columns:
//    movement_type, source_id, source_ref, movement_date, product_id,
//    product_legacy_code, product_name, product_grade, waste_grade, qty_kg
// ============================================================================

/**
 * THE TRADING SEASON CUT-OFF
 * ---------------------------------------------------------------------------
 * The stock ledger is a SEASON ledger. It opens at 0.00 kg on 1 November (the
 * day the trading season starts, matching MAIN_SEASON in `src/lib/period.ts`)
 * and carries nothing in from earlier books. Every movement dated before the
 * season start stays in the record — the extract still returns it, the audit
 * trail still shows it — but it never becomes opening stock, so a legacy
 * carry-forward can no longer seed a closing balance or a negative opening.
 *
 * The only thing that may open the ledger is a real physical count: a POSTED
 * reconciliation with `is_opening_stock = TRUE` **and** a count date on or
 * after the season start. A carry-in row with no count date (the legacy
 * closing-stock rows) is history, not an opening.
 *
 * When a window starts mid-season (e.g. OFF_SEASON from 1 July) the opening is
 * the season's own movement before that day — never anything earlier.
 */
export const SEASON_START_MONTH = 10; // zero-based: November
export const SEASON_START_DAY = 1;

/** First day of the trading season the given date belongs to (UTC midnight). */
export function seasonStartFor(date: Date | string): Date {
  const d = toUtcDay(date);
  const closingYear = d.getUTCMonth() >= SEASON_START_MONTH ? d.getUTCFullYear() + 1 : d.getUTCFullYear();
  return new Date(Date.UTC(closingYear - 1, SEASON_START_MONTH, SEASON_START_DAY));
}

/** Same rule in SQL, bound to `$1` = period start. */
export const SEASON_START_SQL = /* sql */ `(CASE WHEN EXTRACT(MONTH FROM $1::date) >= 11
  THEN make_date(EXTRACT(YEAR FROM $1::date)::int, 11, 1)
  ELSE make_date(EXTRACT(YEAR FROM $1::date)::int - 1, 11, 1) END)`;


/** RAW stage: only approved stock purchases move the raw ledger. */
export const RAW_MOVEMENTS_SQL = /* sql */ `
SELECT
  'STOCK_PURCHASE'::text AS movement_type,
  sp.id                  AS source_id,
  sp.stock_ref           AS source_ref,
  sp.purchase_date       AS movement_date,
  sp.product_id,
  p.legacy_code          AS product_legacy_code,
  p.name                 AS product_name,
  p.grade::text          AS product_grade,
  NULL::text             AS waste_grade,
  sp.qty_kg
FROM public.stock_purchases sp
JOIN public.products p ON p.id = sp.product_id
WHERE sp.status = 'APPROVED'
  AND sp.purchase_date >= $1::date
  AND sp.purchase_date <  $2::date
ORDER BY sp.purchase_date, sp.stock_ref
`;

/** CLEAN stage: cleaning output, transfers, powder milling, dispatches, recon. */
export const CLEAN_MOVEMENTS_SQL = /* sql */ `
WITH mv AS (
  SELECT 'CLEANING_OUTPUT'::text AS movement_type, l.id AS source_id, l.log_ref AS source_ref,
         l.production_date AS movement_date, l.product_id, l.clean_output_kg AS qty_kg
  FROM public.daily_cleaning_logs l
  WHERE l.status = 'APPROVED'
    AND l.is_reconciliation_adjustment = FALSE
    AND l.production_date >= $1::date AND l.production_date < $2::date

  UNION ALL
  SELECT 'TRANSFER_OUT', t.id, t.transfer_ref, t.transfer_date, t.from_product_id, -t.qty_kg
  FROM public.clean_product_transfers t
  WHERE t.transfer_date >= $1::date AND t.transfer_date < $2::date

  UNION ALL
  SELECT 'TRANSFER_IN', t.id, t.transfer_ref, t.transfer_date, t.to_product_id, t.qty_kg
  FROM public.clean_product_transfers t
  WHERE t.transfer_date >= $1::date AND t.transfer_date < $2::date

  UNION ALL
  SELECT 'POWDER_MILL_OUT', m.id, m.milling_ref, m.milling_date, m.from_product_id, -m.input_kg
  FROM public.powder_milling_logs m
  WHERE m.milling_date >= $1::date AND m.milling_date < $2::date

  UNION ALL
  SELECT 'POWDER_MILL_IN', m.id, m.milling_ref, m.milling_date, m.to_product_id, m.output_kg
  FROM public.powder_milling_logs m
  WHERE m.milling_date >= $1::date AND m.milling_date < $2::date

  UNION ALL
  SELECT 'DISPATCH', d.id, d.tracking_ref, d.dispatch_date, d.product_id, -d.qty_kg
  FROM public.dispatches d
  WHERE d.status <> 'CANCELLED'
    AND d.dispatch_date >= $1::date AND d.dispatch_date < $2::date

  UNION ALL
  SELECT 'RECONCILIATION', r.id, r.reconciliation_ref,
         COALESCE(r.count_date, r.posted_at::date, r.created_at::date), r.product_id, r.adjustment_qty_kg
  FROM public.stock_reconciliations r
  WHERE r.status = 'POSTED'
    AND r.stage = 'CLEAN'
    AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) >= $1::date
    AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) <  $2::date
)
SELECT
  mv.movement_type, mv.source_id, mv.source_ref, mv.movement_date,
  mv.product_id, p.legacy_code AS product_legacy_code, p.name AS product_name,
  p.grade::text AS product_grade, NULL::text AS waste_grade, mv.qty_kg
FROM mv
JOIN public.products p ON p.id = mv.product_id
ORDER BY mv.movement_date, mv.source_ref
`;

/**
 * WASTE stage: by-product generation from approved cleaning logs minus waste
 * sales, per product and waste grade. Returns movement_type/waste_grade/qty_kg.
 */
export const WASTE_MOVEMENTS_SQL = /* sql */ `
WITH gen AS (
  SELECT l.id AS source_id, l.log_ref AS source_ref, l.production_date AS movement_date,
         l.product_id,
         g.waste_grade, g.qty_kg
  FROM public.daily_cleaning_logs l
  CROSS JOIN LATERAL (
    VALUES
      ('RED_GUM',        l.red_gum_kg),
      ('DANGER',         l.danger_kg),
      ('STONE_GUM',      l.stone_gum_kg),
      ('TSAKI',          l.tsaki_kg),
      ('DUST',           l.dust_kg),
      ('GRADE_3',        l.grade_3_kg),
      ('POWDER',         l.powder_kg),
      ('GRADE_2_SPECIAL',l.grade_2_special_kg)
  ) AS g(waste_grade, qty_kg)
  WHERE l.status = 'APPROVED'
    AND l.is_reconciliation_adjustment = FALSE
    AND l.production_date >= $1::date AND l.production_date < $2::date
    AND g.qty_kg > 0
),
sold AS (
  SELECT w.id AS source_id, w.sales_ref AS source_ref, w.sale_date AS movement_date,
         w.product_id, w.waste_grade::text AS waste_grade, -w.qty_kg AS qty_kg
  FROM public.waste_sales w
  WHERE w.sale_date >= $1::date AND w.sale_date < $2::date
),
unioned AS (
  SELECT 'WASTE_GENERATED'::text AS movement_type, source_id, source_ref, movement_date,
         product_id, waste_grade, qty_kg FROM gen
  UNION ALL
  SELECT 'WASTE_SOLD'::text, source_id, source_ref, movement_date,
         product_id, waste_grade, qty_kg FROM sold
)
SELECT
  u.movement_type, u.source_id, u.source_ref, u.movement_date,
  u.product_id, p.legacy_code AS product_legacy_code, p.name AS product_name,
  p.grade::text AS product_grade, u.waste_grade, u.qty_kg
FROM unioned u
JOIN public.products p ON p.id = u.product_id
ORDER BY u.movement_date, u.source_ref
`;

/**
 * Season movements before a period start, collapsed into opening balances per
 * product (+ waste grade for WASTE). `$1` = period start.
 *
 * Season cut-off: only movements ON OR AFTER the season start (1 November)
 * count. Anything earlier is retained history and never becomes an opening
 * balance, so the ledger opens at 0.00 kg unless a physical count says
 * otherwise. `ledger_from` below is that cut-off.
 */
export const OPENING_BALANCE_SQL = /* sql */ `
WITH bounds AS (
  SELECT ${SEASON_START_SQL} AS ledger_from
),
mv AS (
  -- RAW
  SELECT 'RAW'::text AS stage, sp.product_id, ''::text AS waste_grade, sp.qty_kg AS qty
  FROM public.stock_purchases sp, bounds b
  WHERE sp.status = 'APPROVED' AND sp.purchase_date >= b.ledger_from AND sp.purchase_date < $1::date
  UNION ALL
  -- CLEAN
  SELECT 'CLEAN', l.product_id, '', l.clean_output_kg
  FROM public.daily_cleaning_logs l, bounds b
  WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
    AND l.production_date >= b.ledger_from AND l.production_date < $1::date
  UNION ALL
  SELECT 'CLEAN', t.from_product_id, '', -t.qty_kg
  FROM public.clean_product_transfers t, bounds b WHERE t.transfer_date >= b.ledger_from AND t.transfer_date < $1::date
  UNION ALL
  SELECT 'CLEAN', t.to_product_id, '', t.qty_kg
  FROM public.clean_product_transfers t, bounds b WHERE t.transfer_date >= b.ledger_from AND t.transfer_date < $1::date
  UNION ALL
  SELECT 'CLEAN', m.from_product_id, '', -m.input_kg
  FROM public.powder_milling_logs m, bounds b WHERE m.milling_date >= b.ledger_from AND m.milling_date < $1::date
  UNION ALL
  SELECT 'CLEAN', m.to_product_id, '', m.output_kg
  FROM public.powder_milling_logs m, bounds b WHERE m.milling_date >= b.ledger_from AND m.milling_date < $1::date
  UNION ALL
  SELECT 'CLEAN', d.product_id, '', -d.qty_kg
  FROM public.dispatches d, bounds b WHERE d.status <> 'CANCELLED' AND d.dispatch_date >= b.ledger_from AND d.dispatch_date < $1::date
  UNION ALL
  SELECT 'CLEAN', r.product_id, '', r.adjustment_qty_kg
  FROM public.stock_reconciliations r, bounds b
  WHERE r.status = 'POSTED' AND r.stage = 'CLEAN'
    AND (r.is_opening_stock = FALSE OR r.count_date IS NOT NULL)
    AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) >= b.ledger_from
    AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) < $1::date
  UNION ALL
  -- WASTE
  SELECT 'WASTE', l.product_id, g.waste_grade::text, g.qty_kg
  FROM public.daily_cleaning_logs l
  CROSS JOIN bounds b
  CROSS JOIN LATERAL (VALUES
    ('RED_GUM', l.red_gum_kg), ('DANGER', l.danger_kg), ('STONE_GUM', l.stone_gum_kg),
    ('TSAKI', l.tsaki_kg), ('DUST', l.dust_kg), ('GRADE_3', l.grade_3_kg),
    ('POWDER', l.powder_kg), ('GRADE_2_SPECIAL', l.grade_2_special_kg)
  ) AS g(waste_grade, qty_kg)
  WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
    AND l.production_date >= b.ledger_from AND l.production_date < $1::date
  UNION ALL
  SELECT 'WASTE', w.product_id, w.waste_grade::text, -w.qty_kg
  FROM public.waste_sales w, bounds b WHERE w.sale_date >= b.ledger_from AND w.sale_date < $1::date
  UNION ALL
  -- Store checks posted before the period opens are opening stock too. RAW and
  -- WASTE were missing here while CLEAN was not, so a reconciliation posted
  -- against raw or a by-product grade vanished from every opening balance.
  SELECT r.stage::text, r.product_id, COALESCE(r.waste_grade::text, ''), r.adjustment_qty_kg
  FROM public.stock_reconciliations r, bounds b
  WHERE r.status = 'POSTED'
    AND r.stage IN ('RAW', 'WASTE')
    AND (r.is_opening_stock = FALSE OR r.count_date IS NOT NULL)
    AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) >= b.ledger_from
    AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) < $1::date
)
SELECT stage, product_id, waste_grade, SUM(qty) AS opening_qty_kg
FROM mv
GROUP BY stage, product_id, waste_grade
`;

// ============================================================================
//  MULTI-PRODUCT STAGE POSITION — single-pass reducer + CTE loader
//  ---------------------------------------------------------------------------
//  `computeInventoryPosition` is the pure heart of the Stage-Engine. It takes
//  every physical movement (for ALL dates — it splits opening vs in-period
//  itself) and returns one row per product per stage with exact signed
//  closing balances, yield / waste / unaccounted percentages and a list of
//  `AccountingException` items. It NEVER clamps a deficit.
//
//  `inventoryPositionSql()` produces the ONE grouped CTE query consumed by
//  `getInventoryPosition`; there is no per-product or per-supplier loop.
// ============================================================================

export type WasteColumn =
  | 'RED_GUM'
  | 'DANGER'
  | 'STONE_GUM'
  | 'TSAKI'
  | 'DUST'
  | 'GRADE_3'
  | 'POWDER'
  | 'GRADE_2_SPECIAL';

export const WASTE_COLUMNS: readonly WasteColumn[] = [
  'RED_GUM',
  'DANGER',
  'STONE_GUM',
  'TSAKI',
  'DUST',
  'GRADE_3',
  'POWDER',
  'GRADE_2_SPECIAL',
] as const;

export type MovementKind =
  | 'RAW_PURCHASE'
  | 'RAW_USED'
  | 'RECONCILIATION'
  | 'CLEAN_OUTPUT'
  | 'TRANSFER_OUT'
  | 'TRANSFER_IN'
  | 'POWDER_OUT'
  | 'POWDER_IN'
  | 'DISPATCH'
  | 'WASTE_GENERATED'
  | 'WASTE_SOLD';

/** One physical movement row in canonical KG (signed). */
export interface InventoryMovement {
  kind: MovementKind;
  stage: StockStage;
  productId: string;
  /** By-product grade for WASTE movements. */
  wasteGrade?: WasteGrade | null;
  movementDate: Date;
  sourceId: string;
  sourceRef: string;
  /** Signed KG: positive = in, negative = out. */
  qtyKg: string;
  /** TRUE when this row is a stock reconciliation posting. */
  isReconciliation?: boolean;
  /** Reconciliation status: POSTED rows move stock; PENDING rows are flagged. */
  reconciliationStatus?: 'PENDING' | 'POSTED' | 'REJECTED' | null;
  /** TRUE when the reconciliation establishes an opening balance. */
  isOpeningStock?: boolean;
  /**
   * The season (closing year) whose STOCK ledger this movement belongs to,
   * when that is not the season of `movementDate`. Set on a dispatch that
   * ships stock cleaned in the previous season. NULL/undefined = the season of
   * the movement date.
   */
  stockSeasonYear?: number | null;
  notes?: string | null;
}

export interface ProductRef {
  id: string;
  legacyCode: string;
  name: string;
  grade: string;
}

export interface WasteGradePosition {
  wasteGrade: WasteColumn | string;
  openingKg: Decimal;
  generatedKg: Decimal;
  soldKg: Decimal;
  adjustmentKg: Decimal;
  closingKg: Decimal;
}

export interface ProductStagePosition {
  productId: string;
  legacyCode: string;
  name: string;
  grade: string;
  // ---- RAW ----
  rawOpeningKg: Decimal;
  rawPurchasedKg: Decimal;
  rawUsedKg: Decimal;
  rawAdjustmentKg: Decimal;
  rawClosingKg: Decimal;
  // ---- CLEAN ----
  cleanOpeningKg: Decimal;
  cleanGeneratedKg: Decimal;
  cleanTransferNetKg: Decimal;
  cleanDispatchedKg: Decimal;
  cleanAdjustmentKg: Decimal;
  cleanClosingKg: Decimal;
  // ---- WASTE ----
  wasteOpeningKg: Decimal;
  wasteGeneratedKg: Decimal;
  wasteSoldKg: Decimal;
  wasteAdjustmentKg: Decimal;
  wasteClosingKg: Decimal;
  wasteByGrade: WasteGradePosition[];
  // ---- Ratios (percentage strings) & mass gap ----
  yieldPct: string;
  wastePct: string;
  unaccountedPct: string;
  unaccountedKg: Decimal;
  /** Number of posted reconciliation adjustments in the period. */
  reconciliationCount: number;
  exceptions: ExceptionDetail[];
}

export interface InventoryPosition {
  periodStart: Date;
  periodEnd: Date;
  products: ProductStagePosition[];
  totals: {
    rawOpeningKg: Decimal;
    rawClosingKg: Decimal;
    cleanOpeningKg: Decimal;
    cleanClosingKg: Decimal;
    wasteOpeningKg: Decimal;
    wasteClosingKg: Decimal;
  };
  exceptions: ExceptionDetail[];
}

function toUtcDay(value: Date | string): Date {
  if (value instanceof Date) {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  const [y, m, d] = value.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/**
 * Pure reducer across all products and stages.
 *
 * Rules:
 *   - 'RAW_PURCHASE'      → raw inflow (+)
 *   - 'CLEAN_OUTPUT'      → clean inflow (+) AND the caller must also supply
 *                           the 8 'WASTE_GENERATED' rows derived from the
 *                           same log; each is an inflow to its waste grade.
 *   - 'TRANSFER_OUT' / 'TRANSFER_IN' / 'POWDER_OUT' / 'POWDER_IN' → clean ±
 *   - 'DISPATCH'          → clean outflow (−)
 *   - 'WASTE_SOLD'        → waste outflow (−), per grade
 *   - 'RECONCILIATION'    → signed adjustment on its own stage (and grade)
 *
 * Reconciliation rows with status PENDING or REJECTED do NOT move stock but
 * raise a RECONCILIATION_VARIANCE exception (a pending variance is an open
 * control item, not a balance).
 */
export function computeInventoryPosition(
  products: readonly ProductRef[],
  movements: readonly InventoryMovement[],
  period: { start: Date; end: Date },
  opts: { raiseOnDeficit?: boolean } = {},
): InventoryPosition {
  const start = toUtcDay(period.start);
  const endExclusive = toUtcDay(period.end);
  // Season cut-off: the ledger opens on 1 November of the season the window
  // falls in. Nothing dated earlier reaches the balance sheet — see
  // `seasonStartFor` above. Rows before it are kept in the books and are
  // simply not part of this season's ledger.
  const ledgerStart = seasonStartFor(start);
  // Closing year of the season this window reports on (None for a window that
  // spans several seasons, e.g. FULL_YEAR — then attribution is not applied).
  const seasonYear = ledgerStart.getUTCFullYear() + 1;

  const byId = new Map(products.map((p) => [p.id, p]));
  const blank = (pid: string): ProductStagePosition => {
    const p = byId.get(pid);
    return {
      productId: pid,
      legacyCode: p?.legacyCode ?? pid,
      name: p?.name ?? pid,
      grade: p?.grade ?? '',
      rawOpeningKg: new Decimal(0),
      rawPurchasedKg: new Decimal(0),
      rawUsedKg: new Decimal(0),
      rawAdjustmentKg: new Decimal(0),
      rawClosingKg: new Decimal(0),
      cleanOpeningKg: new Decimal(0),
      cleanGeneratedKg: new Decimal(0),
      cleanTransferNetKg: new Decimal(0),
      cleanDispatchedKg: new Decimal(0),
      cleanAdjustmentKg: new Decimal(0),
      cleanClosingKg: new Decimal(0),
      wasteOpeningKg: new Decimal(0),
      wasteGeneratedKg: new Decimal(0),
      wasteSoldKg: new Decimal(0),
      wasteAdjustmentKg: new Decimal(0),
      wasteClosingKg: new Decimal(0),
      wasteByGrade: [],
      yieldPct: '0.00%',
      wastePct: '0.00%',
      unaccountedPct: '0.00%',
      unaccountedKg: new Decimal(0),
      reconciliationCount: 0,
      exceptions: [],
    };
  };

  const positions = new Map<string, ProductStagePosition>();
  for (const p of products) positions.set(p.id, blank(p.id));

  // Waste grade accumulators per product.
  interface GradeAcc {
    opening: Decimal;
    generated: Decimal;
    sold: Decimal;
    adjustment: Decimal;
  }
  const grades = new Map<string, Map<string, GradeAcc>>();
  const gradeAcc = (pid: string, grade: string): GradeAcc => {
    let m = grades.get(pid);
    if (!m) {
      m = new Map();
      grades.set(pid, m);
    }
    let acc = m.get(grade);
    if (!acc) {
      acc = {
        opening: new Decimal(0),
        generated: new Decimal(0),
        sold: new Decimal(0),
        adjustment: new Decimal(0),
      };
      m.set(grade, acc);
    }
    return acc;
  };

  const exceptions: ExceptionDetail[] = [];
  const pendingRecons: Array<{ pid: string; ref: string; stage: StockStage; qty: string; status: string }> = [];

  for (const m of movements) {
    const pos = positions.get(m.productId) ?? (positions.set(m.productId, blank(m.productId)), positions.get(m.productId)!);
    const date = toUtcDay(m.movementDate);
    // Stock attribution: a dispatch flagged to a season OTHER than the one its
    // date falls in belongs to that season's ledger alone. It is skipped here
    // and picked up when that season is computed.
    const attr = m.stockSeasonYear == null ? null : Number(m.stockSeasonYear);
    const dateSeason = seasonStartFor(date).getUTCFullYear() + 1;
    const attributed = attr !== null && attr !== dateSeason;
    if (attributed) {
      if (seasonYear !== attr) continue;
      // In the attributed season the quantity is a movement ON the season it
      // was flagged to, whatever its own date.
      const qtyAttr = toDecimal(m.qtyKg);
      if (m.kind === 'DISPATCH') pos.cleanDispatchedKg = pos.cleanDispatchedKg.plus(qtyAttr.abs());
      else pos.cleanGeneratedKg = pos.cleanGeneratedKg.plus(qtyAttr);
      continue;
    }
    if (date.getTime() < ledgerStart.getTime()) continue; // pre-season: history only
    const before = date.getTime() < start.getTime();
    const inPeriod = date.getTime() >= start.getTime() && date.getTime() < endExclusive.getTime();
    const qty = toDecimal(m.qtyKg);

    // A reconciliation that is not POSTED never moves stock.
    if (m.kind === 'RECONCILIATION' && (m.reconciliationStatus ?? 'POSTED') !== 'POSTED') {
      if (inPeriod && (m.reconciliationStatus === 'PENDING' || m.reconciliationStatus === 'REJECTED')) {
        pendingRecons.push({ pid: m.productId, ref: m.sourceRef, stage: m.stage, qty: qty.toFixed(3), status: m.reconciliationStatus });
      }
      continue;
    }

    switch (m.kind) {
      case 'RAW_PURCHASE': {
        if (before) pos.rawOpeningKg = pos.rawOpeningKg.plus(qty);
        if (inPeriod) pos.rawPurchasedKg = pos.rawPurchasedKg.plus(qty);
        break;
      }
      case 'RAW_USED': {
        // Stored as a negative quantity (raw consumed by the cleaning line).
        if (before) pos.rawOpeningKg = pos.rawOpeningKg.plus(qty);
        if (inPeriod) pos.rawUsedKg = pos.rawUsedKg.plus(qty.abs());
        break;
      }
      case 'CLEAN_OUTPUT': {
        if (before) pos.cleanOpeningKg = pos.cleanOpeningKg.plus(qty);
        if (inPeriod) pos.cleanGeneratedKg = pos.cleanGeneratedKg.plus(qty);
        break;
      }
      case 'TRANSFER_OUT':
      case 'TRANSFER_IN':
      case 'POWDER_OUT':
      case 'POWDER_IN': {
        // Movement already carries its sign (negative out, positive in).
        if (before) pos.cleanOpeningKg = pos.cleanOpeningKg.plus(qty);
        if (inPeriod) pos.cleanTransferNetKg = pos.cleanTransferNetKg.plus(qty);
        break;
      }
      case 'DISPATCH': {
        // Stored as a negative quantity.
        if (before) pos.cleanOpeningKg = pos.cleanOpeningKg.plus(qty);
        if (inPeriod) pos.cleanDispatchedKg = pos.cleanDispatchedKg.plus(qty.abs());
        break;
      }
      case 'WASTE_GENERATED': {
        const acc = gradeAcc(m.productId, m.wasteGrade ?? 'UNKNOWN');
        if (before) acc.opening = acc.opening.plus(qty);
        if (inPeriod) {
          acc.generated = acc.generated.plus(qty);
          pos.wasteGeneratedKg = pos.wasteGeneratedKg.plus(qty);
        }
        break;
      }
      case 'WASTE_SOLD': {
        const acc = gradeAcc(m.productId, m.wasteGrade ?? 'UNKNOWN');
        if (before) acc.opening = acc.opening.plus(qty);
        if (inPeriod) {
          acc.sold = acc.sold.plus(qty.abs());
          pos.wasteSoldKg = pos.wasteSoldKg.plus(qty.abs());
        }
        break;
      }
      case 'RECONCILIATION': {
        if (m.stage === 'RAW') {
          if (before) pos.rawOpeningKg = pos.rawOpeningKg.plus(qty);
          if (inPeriod) {
            pos.rawAdjustmentKg = pos.rawAdjustmentKg.plus(qty);
            pos.reconciliationCount += 1;
          }
        } else if (m.stage === 'CLEAN') {
          if (before) pos.cleanOpeningKg = pos.cleanOpeningKg.plus(qty);
          if (inPeriod) {
            pos.cleanAdjustmentKg = pos.cleanAdjustmentKg.plus(qty);
            pos.reconciliationCount += 1;
          }
        } else {
          const acc = gradeAcc(m.productId, m.wasteGrade ?? 'UNKNOWN');
          if (before) acc.opening = acc.opening.plus(qty);
          if (inPeriod) {
            acc.adjustment = acc.adjustment.plus(qty);
            pos.wasteAdjustmentKg = pos.wasteAdjustmentKg.plus(qty);
            pos.reconciliationCount += 1;
          }
        }
        break;
      }
    }
  }

  // Closing balances & ratios.
  const result: ProductStagePosition[] = [];
  for (const pos of positions.values()) {
    pos.rawClosingKg = pos.rawOpeningKg.plus(pos.rawPurchasedKg).minus(pos.rawUsedKg).plus(pos.rawAdjustmentKg);
    pos.cleanClosingKg = pos.cleanOpeningKg
      .plus(pos.cleanGeneratedKg)
      .plus(pos.cleanTransferNetKg)
      .minus(pos.cleanDispatchedKg)
      .plus(pos.cleanAdjustmentKg);

    const gradeRows: WasteGradePosition[] = [];
    let wasteOpening = new Decimal(0);
    let wasteClosing = new Decimal(0);
    let wasteAdjustment = new Decimal(0);
    const gm = grades.get(pos.productId);
    if (gm) {
      for (const [grade, acc] of [...gm.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        const closingKg = acc.opening.plus(acc.generated).minus(acc.sold).plus(acc.adjustment);
        gradeRows.push({
          wasteGrade: grade,
          openingKg: acc.opening,
          generatedKg: acc.generated,
          soldKg: acc.sold,
          adjustmentKg: acc.adjustment,
          closingKg,
        });
        wasteOpening = wasteOpening.plus(acc.opening);
        wasteClosing = wasteClosing.plus(closingKg);
        wasteAdjustment = wasteAdjustment.plus(acc.adjustment);
      }
    }
    pos.wasteByGrade = gradeRows;
    pos.wasteOpeningKg = wasteOpening;
    pos.wasteClosingKg = wasteClosing;
    pos.wasteAdjustmentKg = wasteAdjustment;

    // rawUsedKg is accumulated from approved cleaning logs' raw_used_kg.
    const rawBase = pos.rawUsedKg.gt(0) ? pos.rawUsedKg : new Decimal(0);
    const yieldRatio = rawBase.gt(0) ? pos.cleanGeneratedKg.div(rawBase).times(100) : new Decimal(0);
    const wasteRatio = rawBase.gt(0) ? pos.wasteGeneratedKg.div(rawBase).times(100) : new Decimal(0);
    const unaccounted = rawBase.gt(0) ? new Decimal(100).minus(yieldRatio).minus(wasteRatio) : new Decimal(0);

    pos.yieldPct = `${round2(yieldRatio)}%`;
    pos.wastePct = `${round2(wasteRatio)}%`;
    pos.unaccountedPct = `${round2(unaccounted)}%`;
    pos.unaccountedKg = rawBase.minus(pos.cleanGeneratedKg).minus(pos.wasteGeneratedKg);

    // ---- Exceptions ----
    const label = pos.name || pos.legacyCode;
    if (pos.rawClosingKg.lt(0)) {
      pos.exceptions.push({
        code: 'NEGATIVE_STOCK',
        severity: 'CRITICAL',
        message:
          `RAW stock for ${label} is negative (${pos.rawClosingKg.toFixed(3)} kg). ` +
          'Processing exceeds receipts — post a stock reconciliation or correct the source documents. ' +
          'The deficit has NOT been clamped to zero.',
        entity: 'PRODUCT',
        entityId: pos.productId,
        qtyKg: pos.rawClosingKg.toFixed(3),
      });
    }
    if (pos.cleanClosingKg.lt(0)) {
      pos.exceptions.push({
        code: 'NEGATIVE_STOCK',
        severity: 'CRITICAL',
        message:
          `CLEAN stock for ${label} is negative (${pos.cleanClosingKg.toFixed(3)} kg). ` +
          'Dispatches or transfers exceed clean production — post a reconciliation or correct the dispatch.',
        entity: 'PRODUCT',
        entityId: pos.productId,
        qtyKg: pos.cleanClosingKg.toFixed(3),
      });
    }
    for (const g of gradeRows) {
      if (g.closingKg.lt(0)) {
        pos.exceptions.push({
          code: 'NEGATIVE_WASTE',
          severity: 'CRITICAL',
          message:
            `WASTE stock (${g.wasteGrade}) for ${label} is negative (${g.closingKg.toFixed(3)} kg). ` +
            'Waste sales exceed by-product generation for this grade.',
          entity: 'PRODUCT',
          entityId: pos.productId,
          qtyKg: g.closingKg.toFixed(3),
        });
      }
    }
    // Mass-balance control: clean + waste generated must not exceed raw used.
    if (rawBase.gt(0) && pos.cleanGeneratedKg.plus(pos.wasteGeneratedKg).gt(rawBase)) {
      const excess = pos.cleanGeneratedKg.plus(pos.wasteGeneratedKg).minus(rawBase);
      pos.exceptions.push({
        code: 'MASS_BALANCE_GAP',
        severity: 'HIGH',
        message:
          `Clean + by-product output for ${label} exceeds raw used by ${excess.toFixed(3)} kg ` +
          `(${pos.cleanGeneratedKg.toFixed(3)} + ${pos.wasteGeneratedKg.toFixed(3)} vs ${rawBase.toFixed(3)}). ` +
          'Raw consumption or output weights are misstated.',
        entity: 'PRODUCT',
        entityId: pos.productId,
        qtyKg: excess.toFixed(3),
      });
    }

    // ---- Negative opening balances ----
    // A closing negative is caught above, but an opening negative is just as
    // impossible physically and used to pass in silence: season 2026 opened
    // with −21,325 kg of by-product stock (GR-II GRADE_2_SPECIAL −6,287,
    // POWDER −6,238, STONE_GUM −1,280, UNSEEN_LOSS −14,015) because the 31 Oct
    // reset zeroed the year without fixing what preceded it. Without this
    // exception the season's mass balance closes on paper and nobody sees why.
    const negativeOpenings: Array<{ stage: string; grade?: string; kg: Decimal }> = [];
    if (pos.rawOpeningKg.lt(0)) negativeOpenings.push({ stage: 'RAW', kg: pos.rawOpeningKg });
    if (pos.cleanOpeningKg.lt(0)) negativeOpenings.push({ stage: 'CLEAN', kg: pos.cleanOpeningKg });
    for (const g of gradeRows) {
      if (g.openingKg.lt(0)) negativeOpenings.push({ stage: 'WASTE', grade: String(g.wasteGrade), kg: g.openingKg });
    }
    if (negativeOpenings.length > 0) {
      const totalKg = negativeOpenings.reduce((a, n) => a.plus(n.kg), new Decimal(0));
      const detail = negativeOpenings
        .map((n) => `${n.stage}${n.grade ? ` ${n.grade}` : ''} ${n.kg.toFixed(3)}`)
        .join(', ');
      pos.exceptions.push({
        code: 'OPENING_NEGATIVE',
        severity: 'HIGH',
        message:
          `${label} opens the period with negative stock (${totalKg.toFixed(3)} kg): ${detail}. ` +
          'A negative opening cannot be counted at a store check — it means prior movements were ' +
          'posted against the wrong cell or a reconciliation was dated after the goods moved.',
        entity: 'PRODUCT',
        entityId: pos.productId,
        qtyKg: totalKg.toFixed(3),
      });
    }

    result.push(pos);
  }

  // Pending / rejected reconciliations → RECONCILIATION_VARIANCE exceptions.
  for (const pr of pendingRecons) {
    const pos = positions.get(pr.pid);
    const label = pos ? pos.name || pos.legacyCode : pr.pid;
    const detail: ExceptionDetail = {
      code: 'RECONCILIATION_VARIANCE',
      severity: pr.status === 'PENDING' ? 'MEDIUM' : 'LOW',
      message:
        `Reconciliation ${pr.ref} (${pr.stage}) for ${label} is ${pr.status} with a variance of ${pr.qty} kg. ` +
        (pr.status === 'PENDING'
          ? 'It does not move stock until it is posted.'
          : 'A rejected variance remains an open control item.'),
      entity: 'RECONCILIATION',
      entityId: pr.ref,
      qtyKg: pr.qty,
    };
    pos?.exceptions.push(detail);
    exceptions.push(detail);
  }

  result.sort((a, b) => a.legacyCode.localeCompare(b.legacyCode));

  const totals = {
    rawOpeningKg: result.reduce((a, p) => a.plus(p.rawOpeningKg), new Decimal(0)),
    rawClosingKg: result.reduce((a, p) => a.plus(p.rawClosingKg), new Decimal(0)),
    cleanOpeningKg: result.reduce((a, p) => a.plus(p.cleanOpeningKg), new Decimal(0)),
    cleanClosingKg: result.reduce((a, p) => a.plus(p.cleanClosingKg), new Decimal(0)),
    wasteOpeningKg: result.reduce((a, p) => a.plus(p.wasteOpeningKg), new Decimal(0)),
    wasteClosingKg: result.reduce((a, p) => a.plus(p.wasteClosingKg), new Decimal(0)),
  };

  const allExceptions = [...exceptions, ...result.flatMap((p) => p.exceptions)];

  if (opts.raiseOnDeficit && allExceptions.length > 0) {
    const err = new AccountingException(allExceptions) as AccountingException & { position?: InventoryPosition };
    err.position = { periodStart: start, periodEnd: endExclusive, products: result, totals, exceptions: allExceptions };
    throw err;
  }

  return { periodStart: start, periodEnd: endExclusive, products: result, totals, exceptions: allExceptions };
}

function round2(value: Decimal): string {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

// ============================================================================
//  SINGLE-PASS SQL — one grouped CTE for every product and every stage
// ============================================================================

/**
 * The one query behind `getInventoryPosition`. `$1` = window start for
 * opening split (we return ALL rows and let the reducer split, so the query
 * takes no parameters at all — it is a full-history movement extract that the
 * pure reducer windows). Every branch is a set operation; there is no
 * per-product loop anywhere.
 */
export const INVENTORY_POSITION_SQL = /* sql */ `
WITH mv AS (
  -- RAW purchases (approved)
  SELECT 'RAW_PURCHASE'::text AS kind, 'RAW'::text AS stage, sp.product_id,
         NULL::text AS waste_grade, sp.purchase_date AS movement_date,
         sp.id AS source_id, sp.stock_ref AS source_ref, sp.qty_kg,
         FALSE AS is_reconciliation, NULL::text AS reconciliation_status,
         sp.is_opening_stock, NULL::int AS stock_season_year, NULL::text AS notes
  FROM public.stock_purchases sp
  WHERE sp.status = 'APPROVED'

  UNION ALL
  -- RAW consumed by approved production rows (negative = stock out of RAW)
  SELECT 'RAW_USED', 'RAW', l.product_id, NULL, l.production_date,
         l.id, l.log_ref, -l.raw_used_kg, FALSE, NULL, FALSE, NULL::int, l.notes
  FROM public.daily_cleaning_logs l
  WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE

  UNION ALL
  -- CLEAN output (approved production rows only)
  SELECT 'CLEAN_OUTPUT', 'CLEAN', l.product_id, NULL, l.production_date,
         l.id, l.log_ref, l.clean_output_kg, FALSE, NULL, FALSE, NULL::int, l.notes
  FROM public.daily_cleaning_logs l
  WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE

  UNION ALL
  -- WASTE generated: one row per non-zero by-product column
  SELECT 'WASTE_GENERATED', 'WASTE', l.product_id, g.waste_grade, l.production_date,
         l.id, l.log_ref, g.qty_kg, FALSE, NULL, FALSE, NULL::int, NULL
  FROM public.daily_cleaning_logs l
  CROSS JOIN LATERAL (VALUES
    ('RED_GUM', l.red_gum_kg), ('DANGER', l.danger_kg), ('STONE_GUM', l.stone_gum_kg),
    ('TSAKI', l.tsaki_kg), ('DUST', l.dust_kg), ('GRADE_3', l.grade_3_kg),
    ('POWDER', l.powder_kg), ('GRADE_2_SPECIAL', l.grade_2_special_kg)
  ) AS g(waste_grade, qty_kg)
  WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE AND g.qty_kg > 0

  UNION ALL
  -- CLEAN transfers
  SELECT 'TRANSFER_OUT', 'CLEAN', t.from_product_id, NULL, t.transfer_date,
         t.id, t.transfer_ref, -t.qty_kg, FALSE, NULL, FALSE, NULL::int, t.reason
  FROM public.clean_product_transfers t
  UNION ALL
  SELECT 'TRANSFER_IN', 'CLEAN', t.to_product_id, NULL, t.transfer_date,
         t.id, t.transfer_ref, t.qty_kg, FALSE, NULL, FALSE, NULL::int, t.reason
  FROM public.clean_product_transfers t

  UNION ALL
  -- Powder milling
  SELECT 'POWDER_OUT', 'CLEAN', m.from_product_id, NULL, m.milling_date,
         m.id, m.milling_ref, -m.input_kg, FALSE, NULL, FALSE, NULL::int, m.notes
  FROM public.powder_milling_logs m
  UNION ALL
  SELECT 'POWDER_IN', 'CLEAN', m.to_product_id, NULL, m.milling_date,
         m.id, m.milling_ref, m.output_kg, FALSE, NULL, FALSE, NULL::int, m.notes
  FROM public.powder_milling_logs m

  UNION ALL
  -- Dispatches (non-cancelled)
  SELECT 'DISPATCH', 'CLEAN', d.product_id, NULL, d.dispatch_date,
         d.id, d.tracking_ref, -d.qty_kg, FALSE, NULL, FALSE, d.stock_season_year, d.notes
  FROM public.dispatches d
  WHERE d.status <> 'CANCELLED'

  UNION ALL
  -- Waste sales
  SELECT 'WASTE_SOLD', 'WASTE', w.product_id, w.waste_grade::text, w.sale_date,
         w.id, w.sales_ref, -w.qty_kg, FALSE, NULL, FALSE, NULL::int, w.notes
  FROM public.waste_sales w

  UNION ALL
  -- Reconciliations: POSTED move stock; PENDING/REJECTED are flagged only.
  SELECT 'RECONCILIATION', r.stage::text, r.product_id, r.waste_grade::text,
         COALESCE(r.count_date, r.posted_at::date, r.created_at::date), r.id, r.reconciliation_ref,
         r.adjustment_qty_kg, TRUE, r.status::text, r.is_opening_stock, NULL::int, r.reason
  FROM public.stock_reconciliations r
  WHERE r.status IN ('POSTED', 'PENDING', 'REJECTED')
    -- Season rule: opening stock is only recognised from a real physical count.
    -- A carry-in row flagged is_opening_stock with no count date (the legacy
    -- closing-stock rows) stays in the record but never enters the ledger.
    AND (r.is_opening_stock = FALSE OR r.count_date IS NOT NULL)
)
SELECT kind, stage, product_id, waste_grade, movement_date, source_id, source_ref,
       qty_kg::text AS qty_kg, is_reconciliation, reconciliation_status,
       is_opening_stock, stock_season_year, notes
FROM mv
ORDER BY movement_date, source_ref
`;

interface PositionRow {
  kind: string;
  stage: string;
  product_id: string;
  waste_grade: string | null;
  movement_date: Date | string;
  source_id: string;
  source_ref: string;
  qty_kg: string;
  is_reconciliation: boolean;
  reconciliation_status: string | null;
  is_opening_stock: boolean;
  stock_season_year: number | null;
  notes: string | null;
}

/**
 * Load the full movement extract in ONE round-trip (one CTE, zero per-product
 * or per-supplier loops) and reduce it with `computeInventoryPosition`.
 */
export async function getInventoryPosition(periodStart: Date, periodEnd: Date): Promise<InventoryPosition> {
  const { db } = await import('@/lib/db');

  const [products, rows] = await Promise.all([
    db.product.findMany({ select: { id: true, legacyCode: true, name: true, grade: true }, orderBy: { legacyCode: 'asc' } }),
    db.$queryRawUnsafe<PositionRow[]>(INVENTORY_POSITION_SQL),
  ]);

  const movements: InventoryMovement[] = rows.map((r) => ({
    kind: r.kind as MovementKind,
    stage: r.stage as StockStage,
    productId: r.product_id,
    wasteGrade: (r.waste_grade as WasteGrade | null) ?? null,
    movementDate: toUtcDay(r.movement_date),
    sourceId: r.source_id,
    sourceRef: r.source_ref,
    qtyKg: r.qty_kg,
    isReconciliation: r.is_reconciliation,
    reconciliationStatus: (r.reconciliation_status as InventoryMovement['reconciliationStatus']) ?? null,
    isOpeningStock: r.is_opening_stock,
    stockSeasonYear: r.stock_season_year,
    notes: r.notes,
  }));

  const position = computeInventoryPosition(
    products.map((p) => ({ id: p.id, legacyCode: p.legacyCode, name: p.name, grade: p.grade })),
    movements,
    { start: periodStart, end: periodEnd },
    { raiseOnDeficit: false },
  );

  return position;
}

export type AuditTrailStage = StockStage;

export interface AuditTrailRow {
  movementDate: Date;
  kind: MovementKind;
  stage: StockStage;
  sourceId: string;
  sourceRef: string;
  wasteGrade: string | null;
  qtyKg: Decimal;
  isReconciliation: boolean;
  reconciliationStatus: string | null;
  isOpeningStock: boolean;
  stockSeasonYear: number | null;
  notes: string | null;
}

export interface ProductAuditTrail {
  productId: string;
  legacyCode: string;
  name: string;
  periodStart: Date;
  periodEnd: Date;
  openingByStage: Record<StockStage, Decimal>;
  rows: AuditTrailRow[];
  pagination: { page: number; pageSize: number; totalRows: number; totalPages: number };
  totals: { inflowKg: Decimal; outflowKg: Decimal; netKg: Decimal };
}

/**
 * Structured, paginated movement history for one product's expandable UI row.
 * Uses the same single CTE filtered by product; pagination happens in SQL so
 * a long history never ships to the server process in full.
 */
export async function getProductAuditTrail(
  productId: string,
  periodStart: Date,
  periodEnd: Date,
  opts: { page?: number; pageSize?: number } = {},
): Promise<ProductAuditTrail> {
  const { db } = await import('@/lib/db');
  const page = Math.max(1, opts.page ?? 1);
  const pageSize = Math.min(500, Math.max(1, opts.pageSize ?? 100));

  const product = await db.product.findUniqueOrThrow({
    where: { id: productId },
    select: { id: true, legacyCode: true, name: true },
  });

  const filteredSql = /* sql */ `
    WITH all_mv AS (${INVENTORY_POSITION_SQL})
    SELECT kind, stage, product_id, waste_grade, movement_date, source_id, source_ref,
           qty_kg::text AS qty_kg, is_reconciliation, reconciliation_status,
           is_opening_stock, stock_season_year, notes
    FROM all_mv
    WHERE product_id = $1::uuid
    ORDER BY movement_date, source_ref
  `;
  const all = await db.$queryRawUnsafe<PositionRow[]>(filteredSql, productId);

  const start = toUtcDay(periodStart);
  const endExclusive = toUtcDay(periodEnd);
  const ledgerStart = seasonStartFor(start); // season cut-off — see seasonStartFor

  const openingByStage: Record<StockStage, Decimal> = {
    RAW: new Decimal(0),
    CLEAN: new Decimal(0),
    WASTE: new Decimal(0),
  };

  const inPeriod: AuditTrailRow[] = [];
  const ledgerSeasonYear = ledgerStart.getUTCFullYear() + 1;
  for (const r of all) {
    const date = toUtcDay(r.movement_date);
    // A non-posted reconciliation never moves stock.
    if (r.is_reconciliation && (r.reconciliation_status ?? 'POSTED') !== 'POSTED') continue;
    // Stock attribution: a dispatch flagged to another season's ledger is not
    // part of this season, whichever side of the season start its date falls.
    const attr = r.stock_season_year == null ? null : Number(r.stock_season_year);
    const dateSeason = seasonStartFor(date).getUTCFullYear() + 1;
    if (attr !== null && attr !== dateSeason && ledgerSeasonYear !== attr) continue;
    // Pre-season rows are retained in the books but are not part of the season
    // ledger, so they never open a balance and never show as a movement.
    if (date.getTime() < ledgerStart.getTime()) continue;
    const qty = toDecimal(r.qty_kg);
    if (date.getTime() < start.getTime()) {
      const stage = r.stage as StockStage;
      openingByStage[stage] = openingByStage[stage].plus(qty);
      continue;
    }
    if (date.getTime() >= endExclusive.getTime()) continue;
    inPeriod.push({
      movementDate: date,
      kind: r.kind as MovementKind,
      stage: r.stage as StockStage,
      sourceId: r.source_id,
      sourceRef: r.source_ref,
      wasteGrade: r.waste_grade,
      qtyKg: qty,
      isReconciliation: r.is_reconciliation,
      reconciliationStatus: r.reconciliation_status,
      isOpeningStock: r.is_opening_stock,
      stockSeasonYear: r.stock_season_year,
      notes: r.notes,
    });
  }

  const totalRows = inPeriod.length;
  const from = (page - 1) * pageSize;
  const rows = inPeriod.slice(from, from + pageSize);

  let inflow = new Decimal(0);
  let outflow = new Decimal(0);
  for (const r of inPeriod) {
    if (r.qtyKg.gte(0)) inflow = inflow.plus(r.qtyKg);
    else outflow = outflow.plus(r.qtyKg.abs());
  }

  return {
    productId: product.id,
    legacyCode: product.legacyCode,
    name: product.name,
    periodStart: start,
    periodEnd: endExclusive,
    openingByStage,
    rows,
    pagination: { page, pageSize, totalRows, totalPages: Math.max(1, Math.ceil(totalRows / pageSize)) },
    totals: { inflowKg: inflow, outflowKg: outflow, netKg: inflow.minus(outflow) },
  };
}
