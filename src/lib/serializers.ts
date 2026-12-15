/**
 * ============================================================================
 *  RSC → CLIENT DTO SERIALIZERS
 *  ---------------------------------------------------------------------------
 *  React Server Components can only pass plain, structured-cloneable values
 *  to `'use client'` components. A `Decimal.js` instance is a class object
 *  with internal fields — crossing that boundary either throws or silently
 *  degrades to `{}` depending on the bundler, and a raw JS `number` would
 *  reintroduce binary floating-point error on money.
 *
 *  Every client component in Phase 3 therefore receives these DTOs:
 *    - `value`   exact decimal string  ("14523000.50") — for charts & maths
 *    - `display` pre-formatted string   ("NGN 14.52M")  — for labels
 *    - optional `raw` full-precision string ("NGN 14,523,000.50")
 *
 *  All formatting routes through `@/lib/money` so the money tests cover the
 *  entire UI surface.
 * ============================================================================
 */

import {
  Decimal,
  kgFormat,
  moneyCompact,
  moneyNGN,
  moneyUSD,
  pct,
  toDecimal,
  type DecimalInput,
} from '@/lib/money';

/** Generic money DTO — exact string + pre-formatted display strings. */
export interface MoneyDto {
  /** Exact decimal string, 2dp (NGN) — safe for recharts `dataKey`. */
  value: string;
  /** Compact executive string, e.g. `NGN 14.52M`. */
  display: string;
  /** Full-precision string, e.g. `NGN 14,523,000.50`. */
  full: string;
}

/** Generic mass DTO (canonical KG). */
export interface MassDto {
  /** Exact decimal string, 3dp. */
  value: string;
  /** e.g. `12,500.000 kg`. */
  display: string;
  /** e.g. `12.500 MT`. */
  mt: string;
}

export function moneyDto(input: DecimalInput, currency: 'NGN' | 'USD' = 'NGN'): MoneyDto {
  const d = toDecimal(input);
  return {
    value: d.toFixed(2),
    display: moneyCompact(d, currency),
    full: currency === 'USD' ? moneyUSD(d) : moneyNGN(d),
  };
}

export function massDto(input: DecimalInput): MassDto {
  const d = toDecimal(input);
  return {
    value: d.toFixed(3),
    display: kgFormat(d),
    mt: toDecimal(d).div(1000).toFixed(3),
  };
}

/** Percentage DTO — string only, never a float. */
export interface PctDto {
  /** e.g. `78.42%`. */
  display: string;
  /** Numeric value for chart axes only (display still uses `display`). */
  axisValue: number;
}

export function pctDto(part: DecimalInput, whole: DecimalInput, decimals = 2): PctDto {
  const w = toDecimal(whole);
  const ratio = w.isZero() ? toDecimal(0) : toDecimal(part).div(w).times(100);
  return {
    display: pct(part, whole, decimals),
    axisValue: ratio.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
  };
}

// ---------------------------------------------------------------------------
//  Chart DTOs — plain arrays of primitives for `recharts`
// ---------------------------------------------------------------------------

export interface ProfitTrendPoint {
  month: string;
  revenue: number;
  cogs: number;
  grossProfit: number;
  revenueLabel: string;
  cogsLabel: string;
  grossProfitLabel: string;
}

export interface ProfitTrendSourceRow {
  month: string;
  label: string;
  revenueNgn: string;
  cogsNgn: string;
  grossProfitNgn: string;
}

/**
 * Convert the valuation engine's monthly rows into recharts-safe points.
 * `number` is used ONLY as a chart coordinate (recharts requires numeric
 * axes) — every label shown to the user is generated from the exact
 * `Decimal` before conversion, and money arithmetic never happens in the
 * client: the server already computed the values.
 */
export function toProfitTrendDto(rows: readonly ProfitTrendSourceRow[]): ProfitTrendPoint[] {
  return rows.map((r) => ({
    month: r.label,
    revenue: Number(toDecimal(r.revenueNgn).toFixed(2)),
    cogs: Number(toDecimal(r.cogsNgn).toFixed(2)),
    grossProfit: Number(toDecimal(r.grossProfitNgn).toFixed(2)),
    revenueLabel: moneyCompact(r.revenueNgn, 'NGN'),
    cogsLabel: moneyCompact(r.cogsNgn, 'NGN'),
    grossProfitLabel: moneyCompact(r.grossProfitNgn, 'NGN'),
  }));
}

export interface DonutSlice {
  name: string;
  value: number;
  display: string;
}

export interface CompositionSourceRow {
  name: string;
  amountNgn: string;
}

export function toDonutDto(rows: readonly CompositionSourceRow[]): DonutSlice[] {
  return rows
    .map((r) => ({
      name: r.name,
      value: Number(toDecimal(r.amountNgn).toFixed(2)),
      display: moneyCompact(r.amountNgn, 'NGN'),
    }))
    .filter((r) => r.value > 0);
}

export interface MillingEfficiencyPoint {
  product: string;
  cleanYieldPct: number;
  recoverableWastePct: number;
  unseenLossPct: number;
  cleanYieldLabel: string;
  wasteLabel: string;
  unseenLabel: string;
}

export interface MillingEfficiencySourceRow {
  product: string;
  rawUsedKg: string;
  cleanOutputKg: string;
  wasteKg: string;
  unseenKg: string;
}

export function toMillingEfficiencyDto(rows: readonly MillingEfficiencySourceRow[]): MillingEfficiencyPoint[] {
  return rows.map((r) => {
    const raw = toDecimal(r.rawUsedKg);
    const clean = toDecimal(r.cleanOutputKg);
    const waste = toDecimal(r.wasteKg);
    const unseen = toDecimal(r.unseenKg);
    const pctOf = (part: typeof clean) => (raw.gt(0) ? part.div(raw).times(100).toDecimalPlaces(2).toNumber() : 0);
    return {
      product: r.product,
      cleanYieldPct: pctOf(clean),
      recoverableWastePct: pctOf(waste),
      unseenLossPct: pctOf(unseen),
      cleanYieldLabel: pct(clean, raw, 2),
      wasteLabel: pct(waste, raw, 2),
      unseenLabel: pct(unseen, raw, 2),
    };
  });
}

// ---------------------------------------------------------------------------
//  Table DTOs (expandable inventory ledger + audit drawer)
// ---------------------------------------------------------------------------

export interface InventoryLedgerStageRow {
  /** Stable React key: `${productId}:${stage}`. */
  key: string;
  productId: string;
  productName: string;
  legacyCode: string;
  stage: 'RAW' | 'CLEAN' | 'WASTE';
  openingKg: string;
  openingDisplay: string;
  inflowKg: string;
  inflowDisplay: string;
  inflowCaption: string;
  outflowKg: string;
  outflowDisplay: string;
  outflowCaption: string;
  closingKg: string;
  closingDisplay: string;
  unitCostNgnPerKg: string;
  unitCostDisplay: string;
  carryingValueNgn: string;
  carryingValueDisplay: string;
  controlStatus: string;
  controlTone: 'ok' | 'warn' | 'danger';
}

export interface InventoryLedgerProduct {
  productId: string;
  legacyCode: string;
  productName: string;
  yieldPct: string;
  wastePct: string;
  unaccountedPct: string;
  stages: InventoryLedgerStageRow[];
  hasException: boolean;
}

export interface AuditDrawerTabRow {
  cells: string[];
  tone?: 'default' | 'danger' | 'muted';
  mono?: boolean;
}

export interface AuditDrawerPayload {
  productId: string;
  productName: string;
  tabs: Array<{
    id: 'purchases' | 'cleaning' | 'transfers' | 'dispatches' | 'wasteSales';
    label: string;
    columns: string[];
    rows: AuditDrawerTabRow[];
    emptyMessage: string;
  }>;
}
