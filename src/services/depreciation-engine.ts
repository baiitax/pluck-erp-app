/**
 * ============================================================================
 *  FIXED-ASSET DEPRECIATION — straight-line charge, posted as real entries
 *  ---------------------------------------------------------------------------
 *  All seven fixed assets on the register carried zero accumulated
 *  depreciation and no useful life, so net book value equalled gross cost
 *  (₦698,371,857) and the P&L had no depreciation charge at all. Book net
 *  assets were overstated by the depreciation that should have been charged
 *  since each asset was acquired.
 *
 *  The rule here is deliberately plain — straight line, whole months, floored
 *  at the residual value:
 *
 *      monthly charge   = (cost − residual) ÷ useful life in months
 *      chargeable months = months elapsed since acquisition, capped at life
 *      charge for a month = min(monthly charge, cost − impairment − accumulated)
 *
 *  The charge can never take NBV below `impairment` (i.e. below zero NBV plus
 *  whatever impairment has already been recognised). `cost − accumulated −
 *  impairment ≥ 0` is a database CHECK as well, so a rounding error that would
 *  breach it raises instead of writing a negative book value.
 *
 *  Posting, never deriving: a run writes `fixed_asset_depreciations` rows and
 *  raises `accumulated_depreciation_ngn` in ONE transaction, plus one expense
 *  row under the DEPRECIATION bucket so the charge appears on the P&L. A
 *  display-only number that nobody posted is what got us here.
 *
 *  Idempotent by construction: `(fixed_asset_id, period_month)` is unique, so
 *  re-running a month posts nothing for an asset already charged for it.
 * ============================================================================
 */

import { Decimal, money, toDecimal } from '@/lib/money';

export const DEPRECIATION_METHOD = 'STRAIGHT_LINE' as const;

export interface DepreciableAsset {
  id: string;
  assetCode: string;
  assetName: string;
  /** Date the asset entered service (UTC day). */
  purchaseDate: Date;
  acquisitionCostNgn: string;
  accumulatedDepreciationNgn: string;
  impairmentNgn: string;
  netBookValueNgn: string;
  usefulLifeMonths: number | null;
  status: string;
  disposalDate: Date | null;
}

export interface DepreciationScheduleLine {
  assetId: string;
  assetCode: string;
  assetName: string;
  /** Month the charge belongs to, as yyyy-mm (first day of month). */
  month: string;
  amountNgn: string;
  accumulatedAfterNgn: string;
  netBookValueAfterNgn: string;
}

export interface DepreciationSkip {
  assetId: string;
  assetCode: string;
  assetName: string;
  reason: 'NO_USEFUL_LIFE' | 'DISPOSED' | 'FULLY_DEPRECIATED' | 'NOT_YET_IN_SERVICE' | 'ALREADY_POSTED';
  detail: string;
}

export interface DepreciationRunResult {
  lines: DepreciationScheduleLine[];
  skipped: DepreciationSkip[];
  totalNgn: string;
  month: string;
}

/** First day of a UTC month, which is how `period_month` is stored. */
export function monthStart(value: Date | string): Date {
  const d = typeof value === 'string' ? new Date(`${value.slice(0, 10)}T00:00:00Z`) : value;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

export function monthKey(value: Date): string {
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Whole months between two UTC month-starts (b − a). */
export function monthsElapsed(from: Date, to: Date): number {
  const a = monthStart(from);
  const b = monthStart(to);
  return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
}

/**
 * One straight-line charge for one asset for one month.
 *
 * Returns null when the asset cannot be charged for that month, with the
 * reason, rather than a zero line — a zero-charge row would clutter the ledger
 * and hide the fact that the asset was skipped.
 */
export function chargeForMonth(
  asset: DepreciableAsset,
  month: Date,
): { amountNgn: Decimal; accumulatedAfterNgn: Decimal; netBookValueAfterNgn: Decimal } | { skip: DepreciationSkip } {
  const target = monthStart(month);
  const skip = (reason: DepreciationSkip['reason'], detail: string) => ({
    skip: { assetId: asset.id, assetCode: asset.assetCode, assetName: asset.assetName, reason, detail },
  });

  if (asset.status === 'DISPOSED') {
    return skip('DISPOSED', 'Disposed assets are no longer depreciated.');
  }
  if (!asset.usefulLifeMonths || asset.usefulLifeMonths <= 0) {
    return skip('NO_USEFUL_LIFE', 'No useful life recorded — set one on the register before depreciating.');
  }

  const cost = toDecimal(asset.acquisitionCostNgn);
  const accumulated = toDecimal(asset.accumulatedDepreciationNgn);
  const impairment = toDecimal(asset.impairmentNgn);
  const depreciableBase = cost.minus(impairment);

  // The month of acquisition is the first chargeable month; a month before it
  // has nothing to charge.
  const elapsed = monthsElapsed(asset.purchaseDate, target);
  if (elapsed < 0) {
    return skip('NOT_YET_IN_SERVICE', `Acquired ${asset.purchaseDate.toISOString().slice(0, 10)} — after the month being depreciated.`);
  }
  // Whole months of life consumed by the end of the target month.
  if (elapsed >= asset.usefulLifeMonths) {
    return skip('FULLY_DEPRECIATED', `Useful life of ${asset.usefulLifeMonths} months is fully elapsed.`);
  }

  const remaining = depreciableBase.minus(accumulated);
  if (remaining.lte(0)) {
    return skip('FULLY_DEPRECIATED', 'Net book value has reached the depreciable floor.');
  }

  const monthly = depreciableBase.div(asset.usefulLifeMonths);
  // Never charge past the depreciable base — the last month takes the remainder.
  const amount = Decimal.min(monthly, remaining).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  if (amount.lte(0)) {
    return skip('FULLY_DEPRECIATED', 'Monthly charge rounds to zero.');
  }

  const accumulatedAfter = accumulated.plus(amount);
  const netBookValueAfter = cost.minus(accumulatedAfter).minus(impairment);

  return { amountNgn: amount, accumulatedAfterNgn: accumulatedAfter, netBookValueAfterNgn: netBookValueAfter };
}

/**
 * Plan a run for one month across the register. Pure: no database, so the rule
 * is tested directly. `alreadyPosted` is the set of asset ids that already
 * carry a charge for this month — those are skipped, never double-charged.
 */
export function planDepreciationRun(
  assets: readonly DepreciableAsset[],
  month: Date,
  alreadyPosted: ReadonlySet<string> = new Set(),
): DepreciationRunResult {
  const target = monthStart(month);
  const key = monthKey(target);
  const lines: DepreciationScheduleLine[] = [];
  const skipped: DepreciationSkip[] = [];
  let total = new Decimal(0);

  for (const asset of assets) {
    if (alreadyPosted.has(asset.id)) {
      skipped.push({
        assetId: asset.id,
        assetCode: asset.assetCode,
        assetName: asset.assetName,
        reason: 'ALREADY_POSTED',
        detail: `A charge for ${key} is already posted for this asset.`,
      });
      continue;
    }
    const outcome = chargeForMonth(asset, target);
    if ('skip' in outcome) {
      skipped.push(outcome.skip);
      continue;
    }
    total = total.plus(outcome.amountNgn);
    lines.push({
      assetId: asset.id,
      assetCode: asset.assetCode,
      assetName: asset.assetName,
      month: key,
      amountNgn: money(outcome.amountNgn).toFixed(2),
      accumulatedAfterNgn: money(outcome.accumulatedAfterNgn).toFixed(2),
      netBookValueAfterNgn: money(outcome.netBookValueAfterNgn).toFixed(2),
    });
  }

  return { lines, skipped, totalNgn: money(total).toFixed(2), month: key };
}

/**
 * Catch-up: every unposted month from the month after the last posted charge
 * (or the acquisition month) up to and including `throughMonth`. Used to bring
 * a register that has never been depreciated onto a correct footing — one
 * ledger row per asset per month, so the history is auditable rather than a
 * single unexplained lump.
 */
export function planCatchUpDepreciationRun(
  assets: readonly DepreciableAsset[],
  throughMonth: Date,
  alreadyPosted: ReadonlySet<string> = new Set(),
): DepreciationRunResult {
  const through = monthStart(throughMonth);
  const lines: DepreciationScheduleLine[] = [];
  const skipped: DepreciationSkip[] = [];
  let total = new Decimal(0);

  for (const asset of assets) {
    if (alreadyPosted.has(asset.id)) {
      skipped.push({
        assetId: asset.id,
        assetCode: asset.assetCode,
        assetName: asset.assetName,
        reason: 'ALREADY_POSTED',
        detail: 'A charge already exists in the catch-up window — run the months individually.',
      });
      continue;
    }

    const start = monthStart(asset.purchaseDate);
    let working: DepreciableAsset = { ...asset };
    let chargedAny = false;

    for (let cursor = start; monthsElapsed(cursor, through) >= 0; cursor = monthStart(new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1)))) {
      const outcome = chargeForMonth(working, cursor);
      if ('skip' in outcome) {
        if (!chargedAny) skipped.push(outcome.skip);
        break;
      }
      total = total.plus(outcome.amountNgn);
      lines.push({
        assetId: asset.id,
        assetCode: asset.assetCode,
        assetName: asset.assetName,
        month: monthKey(cursor),
        amountNgn: money(outcome.amountNgn).toFixed(2),
        accumulatedAfterNgn: money(outcome.accumulatedAfterNgn).toFixed(2),
        netBookValueAfterNgn: money(outcome.netBookValueAfterNgn).toFixed(2),
      });
      // Carry the running balance into the next month.
      working = {
        ...working,
        accumulatedDepreciationNgn: outcome.accumulatedAfterNgn.toFixed(2),
        netBookValueNgn: outcome.netBookValueAfterNgn.toFixed(2),
      };
      chargedAny = true;
    }
  }

  return { lines, skipped, totalNgn: money(total).toFixed(2), month: monthKey(through) };
}

/** Annual charge on the straight-line basis, for disclosure on the register. */
export function annualChargeNgn(asset: DepreciableAsset): Decimal {
  if (!asset.usefulLifeMonths || asset.usefulLifeMonths <= 0) return new Decimal(0);
  const base = toDecimal(asset.acquisitionCostNgn).minus(toDecimal(asset.impairmentNgn));
  return money(base.div(asset.usefulLifeMonths).times(12));
}
