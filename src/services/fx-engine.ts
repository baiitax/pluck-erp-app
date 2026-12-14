/**
 * ============================================================================
 *  FX ENGINE — spot, closing, period-average and realised gains/losses
 *  ---------------------------------------------------------------------------
 *  All rates are NGN per USD, stored NUMERIC(15,4). Pure functions.
 *
 *  Rate roles:
 *    - SPOT     : latest rate effective on or before "today" (memo posting).
 *    - CLOSING  : rate effective on or before the reporting date (balance
 *                 sheet revaluation of USD bank balances & receivables).
 *    - AVERAGE  : simple average of daily rates inside the period (P&L
 *                 translation of USD revenue and cost).
 *    - TRANSACTION: the rate locked at the moment of receipt or shipment
 *                 (customer_payments.fx_rate_at_receipt / export_ledger.fx_rate).
 *
 *  Realised FX gain/loss on settlement:
 *    invoice booked at invoiceBookedFx; cash received at receiptFx.
 *    For a USD receivable of `amountUsd`:
 *      ngnBooked   = amountUsd × invoiceBookedFx
 *      ngnReceived = amountUsd × receiptFx
 *      realisedGain = ngnReceived − ngnBooked   (+ gain, − loss)
 * ============================================================================
 */

import { Decimal, money, rate as roundRate, toDecimal, usdToNgn } from '@/lib/money';

import { AccountingException, DataUnavailableException } from './errors';

export interface FxRateRow {
  id: string;
  rateNgnPerUsd: string;
  effectiveDate: Date;
  createdAt?: Date;
}

export interface FxBundle {
  spot: Decimal | null;
  closing: Decimal | null;
  average: Decimal | null;
  /** The row each rate came from, for audit citation. */
  spotRow?: FxRateRow;
  closingRow?: FxRateRow;
}

/**
 * Resolve spot / closing / period-average rates from a rate history.
 * `rates` may be in any order; sorting happens inside.
 */
export function resolveFx(
  rates: readonly FxRateRow[],
  opts: { reportingDate: Date; periodStart: Date; periodEnd: Date; today?: Date },
): FxBundle {
  const { reportingDate, periodStart, periodEnd } = opts;
  const today = opts.today ?? new Date();

  const sorted = [...rates].sort(
    (a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime(),
  );

  const latestOnOrBefore = (d: Date): FxRateRow | undefined => {
    let found: FxRateRow | undefined;
    for (const r of sorted) {
      if (r.effectiveDate.getTime() <= d.getTime()) found = r;
      else break;
    }
    return found;
  };

  const spotRow = latestOnOrBefore(today);
  const closingRow = latestOnOrBefore(reportingDate);

  // Average over rates whose effective_date falls inside [periodStart, periodEnd].
  const inPeriod = sorted.filter(
    (r) =>
      r.effectiveDate.getTime() >= periodStart.getTime() &&
      r.effectiveDate.getTime() <= periodEnd.getTime(),
  );

  let average: Decimal | null = null;
  if (inPeriod.length > 0) {
    let sum = new Decimal(0);
    for (const r of inPeriod) sum = sum.plus(toDecimal(r.rateNgnPerUsd));
    average = roundRate(sum.div(inPeriod.length));
  }

  return {
    spot: spotRow ? toDecimal(spotRow.rateNgnPerUsd) : null,
    closing: closingRow ? toDecimal(closingRow.rateNgnPerUsd) : null,
    average,
    spotRow,
    closingRow,
  };
}

/**
 * Closing rate with a hard guard: if no rate exists on or before the reporting
 * date the caller must not silently treat USD as 1. This raises an exception.
 */
export function requireClosingFx(bundle: FxBundle): Decimal {
  if (!bundle.closing) {
    throw new AccountingException({
      code: 'FX_RATE_MISSING',
      severity: 'HIGH',
      message:
        'No FX rate is effective on or before the reporting date. ' +
        'Record a USD/NGN rate in the FX registry before revaluing USD balances.',
      entity: 'FX',
    });
  }
  return bundle.closing;
}

/** NGN book value of a USD amount at the closing rate. */
export function revalueUsdAtClosing(amountUsd: string, bundle: FxBundle): Decimal {
  return usdToNgn(amountUsd, requireClosingFx(bundle));
}

/**
 * Realised FX gain/loss on a USD settlement.
 *   gain = amountUsd × receiptFx − amountUsd × bookedFx
 */
export function realisedFxGainLoss(
  amountUsd: string,
  bookedFx: string,
  receiptFx: string,
): { ngnBooked: Decimal; ngnReceived: Decimal; gainLossNgn: Decimal } {
  const usd = toDecimal(amountUsd);
  const ngnBooked = money(usd.times(toDecimal(bookedFx)));
  const ngnReceived = money(usd.times(toDecimal(receiptFx)));
  return {
    ngnBooked,
    ngnReceived,
    gainLossNgn: ngnReceived.minus(ngnBooked),
  };
}

/**
 * Unrealised FX revaluation of a USD balance between period-start and
 * period-end closing rates:  balanceUsd × (closingFx − priorFx).
 */
export function unrealisedFxRevaluation(
  balanceUsd: string,
  priorFx: string,
  closingFx: string,
): { priorNgn: Decimal; closingNgn: Decimal; gainLossNgn: Decimal } {
  const usd = toDecimal(balanceUsd);
  const priorNgn = money(usd.times(toDecimal(priorFx)));
  const closingNgn = money(usd.times(toDecimal(closingFx)));
  return { priorNgn, closingNgn, gainLossNgn: closingNgn.minus(priorNgn) };
}

/** Simple FX delta summary for the treasury screen: latest vs. prior. */
export function fxDeltaPct(latest: string, prior: string): Decimal {
  const p = toDecimal(prior);
  if (p.lte(0)) return new Decimal(0);
  return toDecimal(latest).minus(p).div(p).times(100);
}

// ============================================================================
//  DB-BACKED RATE RESOLUTION
//  ---------------------------------------------------------------------------
//  The pure helpers above operate on a pre-loaded rate history. The functions
//  below query `fx_rates` directly. `@/lib/db` is imported LAZILY so that
//  importing this module for pure unit tests never constructs a Prisma client
//  or requires DATABASE_URL.
// ============================================================================

/** Normalise a DATE column (string | Date) to a UTC-midnight Date. */
function toUtcDate(value: Date | string): Date {
  if (value instanceof Date) {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  const [y, m, d] = value.slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
}

/**
 * Time-weighted average FX across `[startDate, endDate]`, using the latest
 * rate effective on or before each day. This is the correct "average rate"
 * for translating flows spread across a period: a rate that stands for 20
 * days carries 20× the weight of a rate that stands for 1 day.
 *
 * Pure — exported for unit tests. Rates may be in any order.
 */
export function timeWeightedAverageFx(
  rates: readonly FxRateRow[],
  startDate: Date,
  endDate: Date,
): { average: Decimal | null; coveredDays: number; periodDays: number } {
  const start = toUtcDate(startDate);
  const end = toUtcDate(endDate);
  const periodDays = Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;
  if (periodDays <= 0) return { average: null, coveredDays: 0, periodDays: 0 };

  const sorted = [...rates]
    .map((r) => ({ ...r, effectiveDate: toUtcDate(r.effectiveDate) }))
    .sort((a, b) => a.effectiveDate.getTime() - b.effectiveDate.getTime());

  // The rate in force at period start is the latest one effective <= start.
  let carried: FxRateRow | undefined;
  const inWindow: FxRateRow[] = [];
  for (const r of sorted) {
    if (r.effectiveDate.getTime() <= start.getTime()) carried = r;
    else if (r.effectiveDate.getTime() <= end.getTime()) inWindow.push(r);
  }

  // Nothing effective on or before period start and nothing inside → unmeasurable.
  if (!carried && inWindow.length === 0) return { average: null, coveredDays: 0, periodDays };

  const timeline: Array<{ from: Date; rate: FxRateRow }> = [];
  if (carried) timeline.push({ from: start, rate: carried });
  for (const r of inWindow) timeline.push({ from: r.effectiveDate, rate: r });

  let weightedSum = new Decimal(0);
  let coveredDays = 0;
  for (let i = 0; i < timeline.length; i += 1) {
    const seg = timeline[i]!;
    const next = timeline[i + 1];
    const segStart = seg.from;
    const segEndExclusive = next ? next.from : new Date(end.getTime() + 86_400_000);
    const days = Math.max(
      0,
      Math.min(periodDays, Math.round((segEndExclusive.getTime() - start.getTime()) / 86_400_000)),
    ) - Math.round((segStart.getTime() - start.getTime()) / 86_400_000);
    if (days <= 0) continue;
    weightedSum = weightedSum.plus(toDecimal(seg.rate.rateNgnPerUsd).times(days));
    coveredDays += days;
  }

  if (coveredDays === 0) return { average: null, coveredDays: 0, periodDays };
  return { average: roundRate(weightedSum.div(coveredDays)), coveredDays, periodDays };
}

/**
 * Latest FX rate effective on or before `asOfDate`.
 *
 * NEVER falls back to 1: if no rate exists on or before the date a typed
 * `DataUnavailableException` is thrown so the UI renders "DATA UNAVAILABLE"
 * instead of silently booking USD at parity.
 */
export async function getClosingFxRate(asOfDate: Date): Promise<FxRateRow> {
  const { db } = await import('@/lib/db');
  const row = await db.fxRate.findFirst({
    where: { effectiveDate: { lte: toUtcDate(asOfDate) } },
    orderBy: [{ effectiveDate: 'desc' }, { createdAt: 'desc' }],
    select: { id: true, rateNgnPerUsd: true, effectiveDate: true, createdAt: true },
  });

  if (!row) {
    throw new DataUnavailableException(
      `No USD/NGN rate is effective on or before ${asOfDate.toISOString().slice(0, 10)}. ` +
        'Record a rate in the FX registry before revaluing USD exposures.',
      'FX_RATE',
    );
  }

  return {
    id: row.id,
    rateNgnPerUsd: row.rateNgnPerUsd.toString(),
    effectiveDate: row.effectiveDate,
    createdAt: row.createdAt,
  };
}

/**
 * Time-weighted average FX across `[startDate, endDate]`, falling back to the
 * closing rate at `endDate` when no rate was logged inside the window.
 */
export async function getPeriodAverageFxRate(startDate: Date, endDate: Date): Promise<Decimal> {
  const { db } = await import('@/lib/db');
  const rows = await db.fxRate.findMany({
    orderBy: { effectiveDate: 'asc' },
    select: { id: true, rateNgnPerUsd: true, effectiveDate: true },
  });

  const tw = timeWeightedAverageFx(
    rows.map((r) => ({ id: r.id, rateNgnPerUsd: r.rateNgnPerUsd.toString(), effectiveDate: r.effectiveDate })),
    startDate,
    endDate,
  );
  if (tw.average) return tw.average;

  const closing = await getClosingFxRate(endDate);
  return toDecimal(closing.rateNgnPerUsd);
}
