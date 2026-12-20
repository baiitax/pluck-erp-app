/**
 * ============================================================================
 *  MILLING MASS BALANCE — one definition of "does the run add up?"
 *  ---------------------------------------------------------------------------
 *  A cleaning run books four things per product:
 *
 *      raw used        (input, debited from RAW)
 *      clean output    (credited to CLEAN)
 *      eight by-products (credited to WASTE, grade by grade)
 *      unseen loss     (the balancing figure — nothing is stored for it)
 *
 *  so the identity is, exactly and with no tolerance:
 *
 *      raw used  =  clean output  +  Σ eight by-products  +  unseen loss
 *
 *  `unseen_loss_kg` is a DERIVED column, not a measured one: the capture screen
 *  computes it as `raw − clean − Σ by-products` and stores it, and migration
 *  0014 lets it go negative so a sheet row whose outputs exceed its raw can
 *  still be balanced (rows 15, 30, 33, 55, 60, 67, 96, 101, 110).
 *
 *  Because it is derived, mass balance on a set of runs is decided by TWO
 *  different questions and the HOD dashboard used to confuse them:
 *
 *    1. DOES EACH ROW ADD UP?   residualᵢ = rawᵢ − cleanᵢ − Σbypᵢ − unseenᵢ
 *       Non-zero means the stored unseen figure disagrees with the row's
 *       own quantities — a data defect. Counted here, listed per row.
 *
 *    2. HOW MUCH OF THE RAW IS EXPLAINED?  yield + by-products + unseen = 100%
 *       Aggregating the three stored percentage columns is what the old
 *       "Factory Milling Efficiency" panel did, and it is not a control: when
 *       a row's unseen column was left at zero the three columns summed to
 *       < 100% with nothing to say what the missing share was, and a negative
 *       unseen (the nine rows above) pushed the stack past 100% into a bar
 *       the chart's `domain={[0,100]}` silently clipped.
 *
 *  Everything here is pure Decimal arithmetic over strings — no I/O, no
 *  rounding until the string comes out — so it is safe to unit-test and cannot
 *  drift from the engine (which uses the same identity in
 *  `inventory-engine.ts`: `unaccountedKg = raw − clean − waste`).
 * ============================================================================
 */

import { Decimal, toDecimal } from '@/lib/money';

/** The eight by-product columns, in sheet order. Unseen loss is NOT one of them. */
export const BYPRODUCT_KEYS = [
  'redGumKg',
  'dangerKg',
  'stoneGumKg',
  'tsakiKg',
  'dustKg',
  'grade3Kg',
  'powderKg',
  'grade2SpecialKg',
] as const;

export type ByProductKey = (typeof BYPRODUCT_KEYS)[number];

/** One cleaning row, as the columns are stored. Any Decimal-ish string. */
export interface CleanRow {
  rawUsedKg: string;
  cleanOutputKg: string;
  unseenLossKg: string;
  redGumKg?: string;
  dangerKg?: string;
  stoneGumKg?: string;
  tsakiKg?: string;
  dustKg?: string;
  grade3Kg?: string;
  powderKg?: string;
  grade2SpecialKg?: string;
}

export interface CleanRowBalance {
  rawKg: Decimal;
  cleanKg: Decimal;
  byProductKg: Decimal;
  /** The unseen figure as STORED on the row. */
  storedUnseenKg: Decimal;
  /** raw − clean − Σby-products: what unseen SHOULD be for the row to close. */
  impliedUnseenKg: Decimal;
  /** storedUnseen − impliedUnseen. 0 exactly ⇒ the row's unseen figure is right. */
  residualKg: Decimal;
  /** TRUE when the stored unseen figure agrees with the row to the gram. */
  closes: boolean;
}

/**
 * Balance ONE row. No tolerance: a gram is a gram, and the DB stores 3 dp.
 */
export function balanceCleanRow(row: CleanRow): CleanRowBalance {
  const rawKg = toDecimal(row.rawUsedKg);
  const cleanKg = toDecimal(row.cleanOutputKg);
  const byProductKg = BYPRODUCT_KEYS.reduce((sum, key) => sum.plus(toDecimal(row[key])), new Decimal(0));
  const storedUnseenKg = toDecimal(row.unseenLossKg);
  const impliedUnseenKg = rawKg.minus(cleanKg).minus(byProductKg);
  const residualKg = storedUnseenKg.minus(impliedUnseenKg);
  return {
    rawKg,
    cleanKg,
    byProductKg,
    storedUnseenKg,
    impliedUnseenKg,
    residualKg,
    closes: residualKg.isZero(),
  };
}

export interface MassBalanceSummary {
  /** Runs in scope. */
  runs: number;
  rawKg: Decimal;
  cleanKg: Decimal;
  byProductKg: Decimal;
  unseenKg: Decimal;
  /** clean + by-products + unseen − raw. 0 exactly when every row closes. */
  residualKg: Decimal;
  /** Rows whose own quantities do not close against their stored unseen figure. */
  offRows: Array<{ key: string; label: string; residualKg: Decimal }>;
  offCount: number;
  /** Runs where outputs exceed raw used (unseen is negative on those rows). */
  overOutputRuns: number;
  overOutputKg: Decimal;
  closes: boolean;
}

export interface LabelledCleanRow extends CleanRow {
  key: string;
  label: string;
}

/**
 * Balance a SET of rows and report on both questions.
 *
 * Aggregation is meaningful only because each row closes on its own: summing
 * residualᵢ gives 0 exactly when every row closed, so the total can never hide
 * a cancelling pair (one row +500, another −500) — `offRows` names both.
 */
export function summarizeMassBalance(rows: readonly LabelledCleanRow[]): MassBalanceSummary {
  let rawKg = new Decimal(0);
  let cleanKg = new Decimal(0);
  let byProductKg = new Decimal(0);
  let unseenKg = new Decimal(0);
  let residualKg = new Decimal(0);
  let overOutputKg = new Decimal(0);
  let overOutputRuns = 0;
  const offRows: MassBalanceSummary['offRows'] = [];

  for (const row of rows) {
    const b = balanceCleanRow(row);
    rawKg = rawKg.plus(b.rawKg);
    cleanKg = cleanKg.plus(b.cleanKg);
    byProductKg = byProductKg.plus(b.byProductKg);
    unseenKg = unseenKg.plus(b.storedUnseenKg);
    residualKg = residualKg.plus(b.storedUnseenKg.minus(b.impliedUnseenKg));
    if (!b.closes) offRows.push({ key: row.key, label: row.label, residualKg: b.residualKg });
    // "outputs exceed raw" is the clean+by-products vs raw test, which is the
    // same thing as a negative implied unseen — never a comparison of percentages.
    const excess = b.cleanKg.plus(b.byProductKg).minus(b.rawKg);
    if (excess.gt(0)) {
      overOutputRuns += 1;
      overOutputKg = overOutputKg.plus(excess);
    }
  }

  return {
    runs: rows.length,
    rawKg,
    cleanKg,
    byProductKg,
    unseenKg,
    residualKg,
    offRows,
    offCount: offRows.length,
    overOutputRuns,
    overOutputKg,
    closes: residualKg.isZero() && offRows.length === 0,
  };
}

/**
 * The three shares of raw used, as percentages of raw, for the stacked bar.
 *
 * `unseen` is passed in SIGNED so a negative (outputs above raw) is truthfully
 * rendered below the axis rather than clamped. The three always sum to exactly
 * 100 % of raw because `unseen` is the balancing figure.
 */
export interface ShareOfRaw {
  cleanPct: Decimal;
  byProductPct: Decimal;
  unseenPct: Decimal;
  /** cleanPct + byProductPct + unseenPct − 100. 0 for a closed set. */
  sumPct: Decimal;
}

export function sharesOfRaw(totals: { rawKg: Decimal; cleanKg: Decimal; byProductKg: Decimal; unseenKg: Decimal }): ShareOfRaw {
  const raw = totals.rawKg;
  if (raw.lte(0)) {
    return { cleanPct: new Decimal(0), byProductPct: new Decimal(0), unseenPct: new Decimal(0), sumPct: new Decimal(0) };
  }
  const pct = (v: Decimal) => v.div(raw).times(100);
  const cleanPct = pct(totals.cleanKg);
  const byProductPct = pct(totals.byProductKg);
  const unseenPct = pct(totals.unseenKg);
  return { cleanPct, byProductPct, unseenPct, sumPct: cleanPct.plus(byProductPct).plus(unseenPct).minus(100) };
}

/** `12.34%` — two decimals, or `—` when the base is zero. */
export function pctString(part: Decimal, whole: Decimal): string {
  if (whole.lte(0)) return '—';
  return `${part.div(whole).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}%`;
}

/**
 * ============================================================================
 *  WASTE BREAKDOWN — "where did the raw go?"
 *  ---------------------------------------------------------------------------
 *  Eight by-product grades plus the balancing unseen loss, listed in the sheet
 *  order the capture form uses. Every row carries THREE shares, because they
 *  answer different questions and only one of them is a control total:
 *
 *      % of waste    part ÷ Σ by-products   → which grade dominates the waste
 *      % of raw      part ÷ raw used        → how much of the feed became it
 *      mt            the weight in tonnes   → the unit the waste sales use
 *
 *  The unseen loss is NOT a by-product: it is the remainder after clean output
 *  and the eight grades, so it is reported as a balancing line, in its own
 *  signed column, and never inside the by-product total.
 * ============================================================================
 */

/** Display labels for the eight by-product grades, in sheet order. */
export const BYPRODUCT_LABELS: Record<ByProductKey, string> = {
  redGumKg: 'Red gum',
  dangerKg: 'Danger',
  stoneGumKg: 'Stone gum',
  tsakiKg: 'Tsaki',
  dustKg: 'Dust',
  grade3Kg: 'Grade 3',
  powderKg: 'Powder',
  grade2SpecialKg: 'Grade 2 Special',
};

/** `kg` → metric tonnes (2 dp), for the waste-sales unit. */
export function mtString(kg: Decimal): string {
  return `${kg.div(1000).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)} MT`;
}

export interface WasteGradeRow {
  key: ByProductKey;
  label: string;
  kg: Decimal;
  mt: string;
  /** Share of the by-product total (NOT of raw). `—` when nothing was generated. */
  sharePct: string;
  /** Share of raw used. `—` when no raw was consumed. */
  rawPct: string;
}

export interface WasteBreakdown {
  /** The eight grades in sheet order — zeros included, so the sheet never silently drops a grade. */
  rows: WasteGradeRow[];
  /** Grades with a positive weight, in the same order. */
  nonZeroRows: WasteGradeRow[];
  byProductKg: Decimal;
  byProductMt: string;
  /** Largest grade by weight, or null when no waste was generated. */
  dominant: WasteGradeRow | null;
  /** raw − clean − Σ by-products. Signed: negative when outputs exceed raw. */
  unseenKg: Decimal;
  unseenMt: string;
  unseenPct: string;
  /** Σ of every grade's `kg` — the identity the breakdown is built on. */
  sumOfRowsKg: Decimal;
  /** TRUE when the row weights sum to `byProductKg` (always, by construction). */
  sumsToTotal: boolean;
  /** TRUE when a grade's `sharePct` is undefined because nothing was generated. */
  empty: boolean;
}

/**
 * Break a set of cleaning rows down grade by grade.
 *
 * Takes the same row shape as `summarizeMassBalance`, so a screen, a PDF and a
 * shared link can all call it with the rows they already loaded — no second
 * query, no second definition of "waste".
 */
export function wasteBreakdown(rows: readonly CleanRow[]): WasteBreakdown {
  const totals = new Map<ByProductKey, Decimal>();
  for (const key of BYPRODUCT_KEYS) totals.set(key, new Decimal(0));
  let rawKg = new Decimal(0);
  let cleanKg = new Decimal(0);

  for (const row of rows) {
    rawKg = rawKg.plus(toDecimal(row.rawUsedKg));
    cleanKg = cleanKg.plus(toDecimal(row.cleanOutputKg));
    for (const key of BYPRODUCT_KEYS) {
      totals.set(key, totals.get(key)!.plus(toDecimal(row[key])));
    }
  }

  const byProductKg = BYPRODUCT_KEYS.reduce((sum, key) => sum.plus(totals.get(key)!), new Decimal(0));
  const unseenKg = rawKg.minus(cleanKg).minus(byProductKg);

  const rowsOut: WasteGradeRow[] = BYPRODUCT_KEYS.map((key) => {
    const kg = totals.get(key)!;
    return {
      key,
      label: BYPRODUCT_LABELS[key],
      kg,
      mt: mtString(kg),
      sharePct: byProductKg.gt(0) ? pctString(kg, byProductKg) : '—',
      rawPct: rawKg.gt(0) ? pctString(kg, rawKg) : '—',
    };
  });

  const nonZeroRows = rowsOut.filter((row) => row.kg.gt(0));
  const dominant = nonZeroRows.reduce<WasteGradeRow | null>(
    (max, row) => (max === null || row.kg.gt(max.kg) ? row : max),
    null,
  );
  const sumOfRowsKg = rowsOut.reduce((sum, row) => sum.plus(row.kg), new Decimal(0));

  return {
    rows: rowsOut,
    nonZeroRows,
    byProductKg,
    byProductMt: mtString(byProductKg),
    dominant,
    unseenKg,
    unseenMt: mtString(unseenKg),
    unseenPct: rawKg.gt(0) ? pctString(unseenKg, rawKg) : '—',
    sumOfRowsKg,
    sumsToTotal: sumOfRowsKg.eq(byProductKg),
    empty: nonZeroRows.length === 0,
  };
}
