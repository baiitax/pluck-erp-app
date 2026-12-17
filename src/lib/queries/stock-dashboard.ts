/**
 * ============================================================================
 *  STOCK & MILLING DASHBOARD — data assembly (Phase 3, Module B)
 *  ---------------------------------------------------------------------------
 *  The HOD's landing page and the OPERATIONS_STAFF floor hub. Accessible to
 *  every authenticated role; DIRECTOR and CFO reach it from the sidebar.
 *
 *  Three grouped queries + the single inventory-position CTE:
 *    1. `getInventoryPosition` — RAW / CLEAN / WASTE physical balances
 *       including the full 8-grade by-product matrix, on the SEASON ledger
 *       (it opens at zero on 1 November and ignores everything earlier).
 *    2. Daily cleaning logs grouped by product — raw used, clean output,
 *       the eight by-product columns and the stored unseen figure.
 *    3. Per-row balance test — the runs whose stored `unseen_loss_kg` does
 *       not equal `raw − clean − Σ by-products`, so the page can name them.
 *
 *  The mass-balance arithmetic itself lives in `src/lib/milling-mass-balance.ts`
 *  so the dashboard, the capture form and the tests all share one definition.
 *
 *  PERIOD SCOPING — the two halves of this page deliberately use different
 *  windows and the page says so:
 *    · warehouse balances are the SEASON LEDGER as at `periodEnd` (the
 *      inventory engine's own cut-off — a season ledger opens at 0 kg on
 *      1 November and ignores everything earlier, so "opening" below is the
 *      season opening, not "1 Jan").
 *    · milling efficiency is the runs dated inside the selected period.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';
import { getInventoryPosition, seasonStartFor, type InventoryPosition } from '@/services/inventory-engine';
import { buildWasteMatrix, type WasteMatrixRow } from '@/lib/queries/control-center';
import {
  balanceCleanRow,
  summarizeMassBalance,
  sharesOfRaw,
  BYPRODUCT_KEYS,
  type MassBalanceSummary,
} from '@/lib/milling-mass-balance';

const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
const s3 = (v: Decimal | string) => toDecimal(v).toDecimalPlaces(3, Decimal.ROUND_HALF_UP).toFixed(3);

/** `12.34%` of `whole`, or `—` when the base is zero. */
function pctStr(part: Decimal, whole: Decimal): string {
  if (whole.lte(0)) return '—';
  return `${part.div(whole).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}%`;
}

export interface MillingRow {
  productId: string;
  legacyCode: string;
  productName: string;
  runs: number;
  rawUsedKg: string;
  cleanGeneratedKg: string;
  wasteGeneratedKg: string;
  unseenKg: string;
  cleanYieldPct: string;
  wastePct: string;
  unseenPct: string;
  cleanYieldAxis: number;
  wasteAxis: number;
  /** Signed: negative when by-products + clean exceed the raw used. */
  unseenAxis: number;
  /** Stored unseen vs the row-implied figure: 0.000 exactly on a clean set. */
  residualKg: string;
}

export interface MassBalanceIssue {
  key: string;
  label: string;
  rawUsedKg: string;
  cleanOutputKg: string;
  byProductKg: string;
  storedUnseenKg: string;
  impliedUnseenKg: string;
  residualKg: string;
  direction: 'OVER_OUTPUT' | 'UNEXPLAINED';
}

export interface StockDashboardData {
  warehouses: {
    raw: { openingKg: string; closingKg: string; closingMt: string; deficit: boolean };
    clean: { openingKg: string; closingKg: string; closingMt: string; deficit: boolean };
    waste: { openingKg: string; closingKg: string; closingMt: string; deficit: boolean };
  };
  /** The season the stock ledger belongs to (closing year) and its opening day. */
  ledger: { seasonYear: number; opensOn: string };
  wasteMatrix: WasteMatrixRow[];
  wasteTotals: { generatedKg: string; soldKg: string; closingKg: string };
  milling: MillingRow[];
  millingTotals: {
    runs: number;
    rawUsedKg: string;
    cleanGeneratedKg: string;
    wasteGeneratedKg: string;
    unseenKg: string;
    cleanYieldPct: string;
    wastePct: string;
    unseenPct: string;
  };
  massBalance: {
    runs: number;
    closes: boolean;
    residualKg: string;
    offCount: number;
    /** clean% + by-product% + unseen% − 100; 0.00 for a closed set. */
    shareSumGapPct: string;
    overOutputRuns: number;
    overOutputKg: string;
    issues: MassBalanceIssue[];
    issuesTruncated: boolean;
  };
  exceptions: Array<{ code: string; severity: string; message: string; entity?: string; entityId?: string }>;
}

interface MillingDbRow {
  product_id: string;
  legacy_code: string;
  name: string;
  runs: number;
  raw_used_kg: string;
  clean_output_kg: string;
  red_gum_kg: string;
  danger_kg: string;
  stone_gum_kg: string;
  tsaki_kg: string;
  dust_kg: string;
  grade_3_kg: string;
  powder_kg: string;
  grade_2_special_kg: string;
  unseen_kg: string;
}

interface BalanceDbRow {
  log_ref: string;
  legacy_code: string;
  raw_used_kg: string;
  clean_output_kg: string;
  red_gum_kg: string;
  danger_kg: string;
  stone_gum_kg: string;
  tsaki_kg: string;
  dust_kg: string;
  grade_3_kg: string;
  powder_kg: string;
  grade_2_special_kg: string;
  unseen_kg: string;
}

/** How many offending rows the page lists before it says "and N more". */
const MAX_ISSUE_ROWS = 25;

export async function getStockDashboardData(periodStart: Date, periodEnd: Date): Promise<StockDashboardData> {
  const start = utcDay(periodStart);
  const end = utcDay(periodEnd);

  const [position, millingRows, balanceRows] = await Promise.all([
    getInventoryPosition(start, end),
    db.$queryRawUnsafe<MillingDbRow[]>(
      `SELECT l.product_id, p.legacy_code, p.name,
              COUNT(*)::int AS runs,
              COALESCE(SUM(l.raw_used_kg), 0)::text AS raw_used_kg,
              COALESCE(SUM(l.clean_output_kg), 0)::text AS clean_output_kg,
              COALESCE(SUM(l.red_gum_kg), 0)::text AS red_gum_kg,
              COALESCE(SUM(l.danger_kg), 0)::text AS danger_kg,
              COALESCE(SUM(l.stone_gum_kg), 0)::text AS stone_gum_kg,
              COALESCE(SUM(l.tsaki_kg), 0)::text AS tsaki_kg,
              COALESCE(SUM(l.dust_kg), 0)::text AS dust_kg,
              COALESCE(SUM(l.grade_3_kg), 0)::text AS grade_3_kg,
              COALESCE(SUM(l.powder_kg), 0)::text AS powder_kg,
              COALESCE(SUM(l.grade_2_special_kg), 0)::text AS grade_2_special_kg,
              COALESCE(SUM(l.unseen_loss_kg), 0)::text AS unseen_kg
       FROM public.daily_cleaning_logs l
       JOIN public.products p ON p.id = l.product_id
       WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
         AND l.production_date >= $1::date AND l.production_date < $2::date
       GROUP BY l.product_id, p.legacy_code, p.name
       ORDER BY p.legacy_code`,
      start, end,
    ),
    // Runs whose stored unseen figure disagrees with their own quantities. The
    // database stores 3 dp so this is an exact comparison, not a tolerance.
    db.$queryRawUnsafe<BalanceDbRow[]>(
      `SELECT l.log_ref, p.legacy_code,
              l.raw_used_kg::text AS raw_used_kg, l.clean_output_kg::text AS clean_output_kg,
              l.red_gum_kg::text AS red_gum_kg, l.danger_kg::text AS danger_kg,
              l.stone_gum_kg::text AS stone_gum_kg, l.tsaki_kg::text AS tsaki_kg,
              l.dust_kg::text AS dust_kg, l.grade_3_kg::text AS grade_3_kg,
              l.powder_kg::text AS powder_kg, l.grade_2_special_kg::text AS grade_2_special_kg,
              l.unseen_loss_kg::text AS unseen_kg
       FROM public.daily_cleaning_logs l
       JOIN public.products p ON p.id = l.product_id
       WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
         AND l.production_date >= $1::date AND l.production_date < $2::date
         AND l.raw_used_kg - l.clean_output_kg
             - (l.red_gum_kg + l.danger_kg + l.stone_gum_kg + l.tsaki_kg
                + l.dust_kg + l.grade_3_kg + l.powder_kg + l.grade_2_special_kg)
             - l.unseen_loss_kg <> 0
       ORDER BY l.production_date DESC, l.log_ref DESC`,
      start, end,
    ),
  ]);

  const pos = position as InventoryPosition;

  const rawTotal = pos.products.reduce(
    (acc, p) => ({ opening: acc.opening.plus(p.rawOpeningKg), closing: acc.closing.plus(p.rawClosingKg) }),
    { opening: new Decimal(0), closing: new Decimal(0) },
  );
  const cleanTotal = pos.products.reduce(
    (acc, p) => ({ opening: acc.opening.plus(p.cleanOpeningKg), closing: acc.closing.plus(p.cleanClosingKg) }),
    { opening: new Decimal(0), closing: new Decimal(0) },
  );
  const wasteTotal = pos.products.reduce(
    (acc, p) => ({ opening: acc.opening.plus(p.wasteOpeningKg), closing: acc.closing.plus(p.wasteClosingKg) }),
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
  let runs = 0;

  const milling: MillingRow[] = millingRows.map((r) => {
    const raw = toDecimal(r.raw_used_kg);
    const clean = toDecimal(r.clean_output_kg);
    const waste = BYPRODUCT_KEYS.reduce((sum, key) => sum.plus(toDecimal(r[toSnake(key)])), new Decimal(0));
    const unseenKg = toDecimal(r.unseen_kg);
    rawUsed = rawUsed.plus(raw);
    cleanGen = cleanGen.plus(clean);
    wasteGen = wasteGen.plus(waste);
    unseen = unseen.plus(unseenKg);
    runs += r.runs;
    // The row set's residual: stored unseen vs the figure that would close the
    // set. Computed from the SAME identity the balance test uses, so the table
    // total and the exception count cannot disagree.
    const implied = raw.minus(clean).minus(waste);
    return {
      productId: r.product_id,
      legacyCode: r.legacy_code,
      productName: r.name,
      runs: r.runs,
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
      residualKg: s3(unseenKg.minus(implied)),
    };
  });

  const issues: MassBalanceIssue[] = balanceRows.map((r) => {
    const b = balanceCleanRow({
      rawUsedKg: r.raw_used_kg,
      cleanOutputKg: r.clean_output_kg,
      unseenLossKg: r.unseen_kg,
      redGumKg: r.red_gum_kg,
      dangerKg: r.danger_kg,
      stoneGumKg: r.stone_gum_kg,
      tsakiKg: r.tsaki_kg,
      dustKg: r.dust_kg,
      grade3Kg: r.grade_3_kg,
      powderKg: r.powder_kg,
      grade2SpecialKg: r.grade_2_special_kg,
    });
    return {
      key: r.log_ref,
      label: `${r.log_ref} · ${r.legacy_code}`,
      rawUsedKg: s3(b.rawKg),
      cleanOutputKg: s3(b.cleanKg),
      byProductKg: s3(b.byProductKg),
      storedUnseenKg: s3(b.storedUnseenKg),
      impliedUnseenKg: s3(b.impliedUnseenKg),
      residualKg: s3(b.residualKg),
      direction: b.impliedUnseenKg.lt(0) ? 'OVER_OUTPUT' : 'UNEXPLAINED',
    };
  });

  const perRowSummary: MassBalanceSummary = summarizeMassBalance(
    balanceRows.map((r) => ({
      key: r.log_ref,
      label: `${r.log_ref} · ${r.legacy_code}`,
      rawUsedKg: r.raw_used_kg,
      cleanOutputKg: r.clean_output_kg,
      unseenLossKg: r.unseen_kg,
      redGumKg: r.red_gum_kg,
      dangerKg: r.danger_kg,
      stoneGumKg: r.stone_gum_kg,
      tsakiKg: r.tsaki_kg,
      dustKg: r.dust_kg,
      grade3Kg: r.grade_3_kg,
      powderKg: r.powder_kg,
      grade2SpecialKg: r.grade_2_special_kg,
    })),
  );

  const shares = sharesOfRaw({ rawKg: rawUsed, cleanKg: cleanGen, byProductKg: wasteGen, unseenKg: unseen });
  const totalResidual = unseen.minus(rawUsed.minus(cleanGen).minus(wasteGen));

  return {
    warehouses: {
      raw: { openingKg: s3(rawTotal.opening), closingKg: s3(rawTotal.closing), closingMt: s3(rawTotal.closing.div(1000)), deficit: rawTotal.closing.lt(0) },
      clean: { openingKg: s3(cleanTotal.opening), closingKg: s3(cleanTotal.closing), closingMt: s3(cleanTotal.closing.div(1000)), deficit: cleanTotal.closing.lt(0) },
      waste: { openingKg: s3(wasteTotal.opening), closingKg: s3(wasteTotal.closing), closingMt: s3(wasteTotal.closing.div(1000)), deficit: wasteTotal.closing.lt(0) },
    },
    ledger: {
      seasonYear: seasonStartFor(start).getUTCFullYear() + 1,
      opensOn: seasonStartFor(start).toISOString().slice(0, 10),
    },
    wasteMatrix,
    wasteTotals: {
      generatedKg: s3(wasteTotals.generated),
      soldKg: s3(wasteTotals.sold),
      closingKg: s3(wasteTotals.closing),
    },
    milling,
    millingTotals: {
      runs,
      rawUsedKg: s3(rawUsed),
      cleanGeneratedKg: s3(cleanGen),
      wasteGeneratedKg: s3(wasteGen),
      unseenKg: s3(unseen),
      cleanYieldPct: pctStr(cleanGen, rawUsed),
      wastePct: pctStr(wasteGen, rawUsed),
      unseenPct: pctStr(unseen, rawUsed),
    },
    massBalance: {
      runs,
      closes: totalResidual.isZero() && perRowSummary.offCount === 0,
      residualKg: s3(totalResidual),
      offCount: perRowSummary.offCount,
      shareSumGapPct: shares.sumPct.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      overOutputRuns: perRowSummary.overOutputRuns,
      overOutputKg: s3(perRowSummary.overOutputKg),
      issues: issues.slice(0, MAX_ISSUE_ROWS),
      issuesTruncated: issues.length > MAX_ISSUE_ROWS,
    },
    exceptions: pos.exceptions.map((e) => ({ code: e.code, severity: e.severity, message: e.message, entity: e.entity, entityId: e.entityId })),
  };
}

/** `redGumKg` → `red_gum_kg` so the grouped SQL columns map back by name. */
function toSnake(key: string): keyof MillingDbRow {
  return key.replace(/[A-Z0-9]/g, (c) => `_${c.toLowerCase()}`) as keyof MillingDbRow;
}
