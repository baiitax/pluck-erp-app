/**
 * ============================================================================
 *  POULTRY ENGINE — the IAS 41 / IAS 2 arithmetic of the farm division
 *  ---------------------------------------------------------------------------
 *  Framework-agnostic. Every rule the poultry suite enforces on numbers lives
 *  here so the Server Actions, the console pages, the PDFs and the vitest
 *  suite cannot disagree:
 *
 *    · Brooding / growing feed + direct veterinary cost is CAPITALISED into
 *      the flock's biological asset:
 *
 *            Dr 1550 Immature biological assets   (feed + vet)
 *              Cr 1440 Feed & grain store                    (feed)
 *              Cr 1450 Vet pharmacy store                    (vet)
 *
 *    · Normal mortality is ABSORBED by the surviving birds — the carrying value
 *      is unchanged and is simply spread over fewer heads. Abnormal mortality
 *      (deaths above `ceil(openingBirds × dailyNormalMortalityCapPct / 100)`)
 *      is a LOSS, written off against the biological asset and charged to the
 *      P&L:
 *
 *            Dr 5140 Abnormal mortality loss      (excess × unit carrying value)
 *              Cr 1550 / 1560 (the flock's own asset account)
 *
 *      and escalated to the CFO/Director as an approval item.
 *
 *    · A pullet flock reaching point of lay moves 1550 → 1560 and FREEZES the
 *      capitalised total (`capitalizedPointOfLayTotalNgn`). Its monthly
 *      amortization is
 *
 *            min( maxRemainingAmortizable,
 *                 round2( (capitalizedPointOfLayTotal − currentLiveBirds × residualPerBird)
 *                         / expectedLayingMonths ) )
 *
 *      never below the residual floor: the flock is never written down to less
 *      than `currentLiveBirds × residualValuePerBirdNgn`.
 *
 *            Dr 5130 Flock amortization / feed COGS
 *              Cr 1569 Accumulated flock amortization
 *
 *    · A laying flock's DAILY running cost (feed, vet, direct labour) is
 *      transferred into egg-room inventory against the good salable eggs it
 *      produced, at a moving-average cost per egg (IAS 2). A day with no
 *      salable eggs transfers nothing — the cost is charged to 5130 instead
 *      rather than capitalised into nothing.
 *
 *    · Withdrawal lock: `withdrawalUntilDate = max(existing, logDate +
 *      withdrawalDays)`. While `saleDate <= withdrawalUntilDate` a sale of
 *      LIVE_BIRDS / DRESSED_BIRDS / SPENT_LAYERS — or of eggs from a
 *      medicated flock — is refused unless a CFO/Director override with a
 *      veterinary clearance reference is presented.
 *
 *  Units invariant: birds are exact `Int` heads; eggs are canonical INDIVIDUAL
 *  EGGS (`Int`) and are DISPLAYED as `floor(eggs/30)` crates + `eggs % 30`
 *  loose (8,425 eggs = 280 crates + 25 loose); kilograms and money go through
 *  decimal.js with ROUND_HALF_UP. There is no floating-point arithmetic on
 *  money or weight in this module.
 * ============================================================================
 */

import { Decimal, money, rate, roundTo, toDecimal, toMoneyString, toRateString } from '@/lib/money';

// ---------------------------------------------------------------------------
//  Constants
// ---------------------------------------------------------------------------

/** A crate is 30 eggs, everywhere, with no exceptions. */
export const EGGS_PER_CRATE = 30;

/** Poultry GL account codes used by every posting in this module. */
export const GL = {
  FARM_CASH: '1110',
  FARM_RECEIVABLE: '1120',
  FARM_PAYABLE: '2110',
  FEED_STORE: '1440',
  VET_STORE: '1450',
  EGG_ROOM: '1470',
  BIOLOGICAL_GROWING: '1550',
  BIOLOGICAL_LAYER: '1560',
  ACCUM_AMORTIZATION: '1569',
  EGG_REVENUE: '4130',
  BIRD_REVENUE: '4140',
  FARM_COGS: '5130',
  ABNORMAL_MORTALITY_LOSS: '5140',
  FARM_OVERHEAD: '6120',
} as const;

export type GlCode = (typeof GL)[keyof typeof GL];

/** One journal leg: a GL code, a side, and a positive amount in NGN. */
export interface JournalLeg {
  glCode: GlCode;
  side: 'DEBIT' | 'CREDIT';
  amountNgn: string;
  memo?: string;
}

// ---------------------------------------------------------------------------
//  Small numeric helpers — Decimal only. Never `Math.floor` a money value.
// ---------------------------------------------------------------------------

const ZERO = new Decimal(0);
const d = (v: Decimal | string | number | null | undefined): Decimal => toDecimal(v ?? 0);

/** Round to kobo using the library's ROUND_HALF_UP. */
export function round2(v: Decimal | string | number): Decimal {
  return money(v);
}

/** Round a physical mass to grams. */
export function roundKg(v: Decimal | string | number): Decimal {
  return roundTo(v, 3);
}

/** Ceil of a Decimal, returned as an exact JS integer. */
export function ceilInt(v: Decimal | string | number): number {
  return d(v).ceil().toNumber();
}

/** Floor of a Decimal, returned as an exact JS integer. */
export function floorInt(v: Decimal | string | number): number {
  return d(v).floor().toNumber();
}

// ---------------------------------------------------------------------------
//  EGGS: canonical integer eggs <-> crates + loose
// ---------------------------------------------------------------------------

export interface EggDisplay {
  /** Whole 30-egg crates. */
  crates: number;
  /** Leftover eggs, 0..29. */
  loose: number;
  /** Human line, e.g. "280 crates + 25 loose". */
  label: string;
}

/**
 * Present a canonical egg count the way a farm gate does: whole crates of 30
 * and the remainder loose. 8,425 eggs → 280 crates + 25 loose.
 */
export function eggsToCrates(totalEggs: number): EggDisplay {
  const n = Number.isFinite(totalEggs) ? Math.max(0, Math.trunc(totalEggs)) : 0;
  const crates = Math.floor(n / EGGS_PER_CRATE);
  const loose = n % EGGS_PER_CRATE;
  const label =
    crates === 0 ? `${loose} loose` : loose === 0 ? `${crates} crates` : `${crates} crates + ${loose} loose`;
  return { crates, loose, label };
}

/** Convert crates + loose back to canonical individual eggs. */
export function cratesToEggs(crates: number, loose = 0): number {
  return Math.trunc(crates) * EGGS_PER_CRATE + Math.trunc(loose);
}

/** Line total for eggs: `crates × 30 × pricePerEgg`, money-rounded. */
export function eggLineTotal(crates: number, loose: number, pricePerEggNgn: Decimal | string | number): Decimal {
  return round2(d(pricePerEggNgn).times(cratesToEggs(crates, loose)));
}

// ---------------------------------------------------------------------------
//  MORTALITY — normal vs abnormal, and the absorption arithmetic
// ---------------------------------------------------------------------------

export interface MortalityAssessment {
  openingBirds: number;
  mortalityCount: number;
  /** `ceil(openingBirds × cap% / 100)` — the most birds a normal day may lose. */
  normalCapBirds: number;
  isAbnormalMortality: boolean;
  /** Birds above the cap — the quantity that is written off. */
  excessDeadBirds: number;
  /** `closingBirds = openingBirds − mortality − culled`. */
  closingBirds: number;
  mortalityPct: string;
}

/**
 * Classify a day's mortality.
 *
 * The cap is `ceil(openingBirds × dailyNormalMortalityCapPct / 100)`. Anything
 * up to it is NORMAL: the cost already sunk into those birds stays on the
 * surviving birds' carrying value. Whatever exceeds it is abnormal and is
 * written off (see `abnormalMortalityWriteOff`).
 */
export function assessMortality(input: {
  openingBirds: number;
  mortalityCount: number;
  culledCount?: number;
  dailyNormalMortalityCapPct: Decimal | string | number;
}): MortalityAssessment {
  const opening = Math.max(0, Math.trunc(input.openingBirds));
  const mortality = Math.max(0, Math.trunc(input.mortalityCount));
  const culled = Math.max(0, Math.trunc(input.culledCount ?? 0));
  const capPct = d(input.dailyNormalMortalityCapPct);

  // ceil(opening × cap / 100) — a half-dead bird rounded UP, so a flock is
  // never pushed into "abnormal" by a rounding artefact.
  const capDecimal = d(opening).times(capPct).div(100);
  const normalCapBirds = capDecimal.isZero() ? 0 : ceilInt(capDecimal);

  const excessDeadBirds = Math.max(0, mortality - normalCapBirds);
  const mortalityPct = opening === 0 ? '0.00' : roundTo(d(mortality).div(opening).times(100), 2).toFixed(2);

  return {
    openingBirds: opening,
    mortalityCount: mortality,
    normalCapBirds,
    isAbnormalMortality: excessDeadBirds > 0,
    excessDeadBirds,
    closingBirds: opening - mortality - culled,
    mortalityPct,
  };
}

/**
 * The NGN written off for abnormal mortality:
 *
 *     round2( excessDeadBirds / openingBirds × carryingBiologicalValueNgn )
 *
 * The unit value is the flock's own carrying value per head, so the write-off
 * relieves the asset account by exactly what those dead birds were carried at
 * and charges it to 5140. Normal mortality is untouched by this function.
 */
export function abnormalMortalityWriteOff(input: {
  openingBirds: number;
  excessDeadBirds: number;
  carryingBiologicalValueNgn: Decimal | string | number;
}): Decimal {
  const opening = Math.max(0, Math.trunc(input.openingBirds));
  const excess = Math.max(0, Math.trunc(input.excessDeadBirds));
  if (opening === 0 || excess === 0) return round2(0);
  return round2(d(input.carryingBiologicalValueNgn).times(d(excess).div(opening)));
}

/**
 * The carrying value per bird after a day's normal mortality has been absorbed
 * by the survivors — the same total value, spread over fewer heads.
 */
export function carryingValuePerBird(carryingBiologicalValueNgn: Decimal | string | number, liveBirds: number): Decimal {
  const live = Math.max(0, Math.trunc(liveBirds));
  if (live === 0) return round2(0);
  return round2(d(carryingBiologicalValueNgn).div(d(live)));
}

// ---------------------------------------------------------------------------
//  CAPITALISATION — feed + vet into the biological asset (1550)
// ---------------------------------------------------------------------------

export interface CapitalisationResult {
  feedCostNgn: Decimal;
  vetCostNgn: Decimal;
  /** feed + vet, the amount added to the carrying value. */
  totalCapitalisedNgn: Decimal;
  /** Balanced journal: Dr 1550 / Cr 1440 (feed) + Cr 1450 (vet). */
  legs: JournalLeg[];
}

/**
 * Brooding / growing capitalisation for one day (or one receipt):
 * feed credits 1440, vet credits 1450, and both debit 1550.
 */
export function capitaliseGrowingCosts(input: {
  feedCostNgn: Decimal | string | number;
  vetCostNgn: Decimal | string | number;
  memo?: string;
}): CapitalisationResult {
  const feedCost = round2(d(input.feedCostNgn));
  const vetCost = round2(d(input.vetCostNgn));
  const total = round2(feedCost.plus(vetCost));
  const legs: JournalLeg[] = [];

  legs.push({ glCode: GL.BIOLOGICAL_GROWING, side: 'DEBIT', amountNgn: toMoneyString(total), memo: input.memo ?? 'Feed & vet capitalised to growing flock' });
  if (feedCost.gt(0)) {
    legs.push({ glCode: GL.FEED_STORE, side: 'CREDIT', amountNgn: toMoneyString(feedCost), memo: 'Feed issued to flock' });
  }
  if (vetCost.gt(0)) {
    legs.push({ glCode: GL.VET_STORE, side: 'CREDIT', amountNgn: toMoneyString(vetCost), memo: 'Vet / medication issued to flock' });
  }

  return { feedCostNgn: feedCost, vetCostNgn: vetCost, totalCapitalisedNgn: total, legs };
}

// ---------------------------------------------------------------------------
//  POINT OF LAY — move 1550 -> 1560 and freeze the amortizable base
// ---------------------------------------------------------------------------

export interface PointOfLayResult {
  /** The raw material: acquisition + capitalised feed + capitalised vet. */
  totalCapitalisedToLayNgn: Decimal;
  /** Balanced journal: Dr 1560 / Cr 1550. */
  legs: JournalLeg[];
}

/**
 * Reclassify a pullet flock from immature (1550) to producing layers (1560)
 * at the total it has accumulated. The total is what gets frozen into
 * `capitalizedPointOfLayTotalNgn` as the base for monthly amortization.
 */
export function transferToPointOfLay(input: {
  acquisitionTotalNgn: Decimal | string | number;
  capitalizedFeedCostNgn: Decimal | string | number;
  capitalizedVetDirectCostNgn: Decimal | string | number;
  memo?: string;
}): PointOfLayResult {
  const total = round2(
    d(input.acquisitionTotalNgn).plus(d(input.capitalizedFeedCostNgn)).plus(d(input.capitalizedVetDirectCostNgn)),
  );
  return {
    totalCapitalisedToLayNgn: total,
    legs: [
      { glCode: GL.BIOLOGICAL_LAYER, side: 'DEBIT', amountNgn: toMoneyString(total), memo: input.memo ?? 'Point of lay — flock reclassified to producing layers' },
      { glCode: GL.BIOLOGICAL_GROWING, side: 'CREDIT', amountNgn: toMoneyString(total), memo: 'Immature biological asset relieved at point of lay' },
    ],
  };
}

// ---------------------------------------------------------------------------
//  LAYER AMORTIZATION — the monthly layer charge with a residual floor
// ---------------------------------------------------------------------------

export interface AmortizationPlan {
  /** The frozen point-of-lay total the charge is spread over. */
  capitalizedPointOfLayTotalNgn: Decimal;
  elapsedMonths: number;
  expectedLayingMonths: number;
  liveBirds: number;
  residualValuePerBirdNgn: Decimal;
  /** `liveBirds × residualValuePerBirdNgn` — the floor the flock is never written below. */
  residualFloorNgn: Decimal;
  /** What remains to be amortized: capitalized total − accumulated so far. */
  maxRemainingAmortizableNgn: Decimal;
  /** The straight-line candidate, before the floor and the remainder cap. */
  straightLineNgn: Decimal;
  /** The charge to post: min(remaining, straight-line), floored at residual. */
  chargeNgn: Decimal;
  /** Carrying value the flock sits at AFTER this charge. */
  carryingValueAfterNgn: Decimal;
  /** TRUE when the residual floor (not the formula) decided the charge. */
  flooredAtResidual: boolean;
  /** TRUE when nothing further is amortizable (at or below floor). */
  fullyAmortized: boolean;
  /** Balanced journal: Dr 5130 / Cr 1569. */
  legs: JournalLeg[];
}

/**
 * Plan one month's layer-flock amortization.
 *
 * The formula, in full:
 *
 *   charge = min( maxRemainingAmortizable,
 *                 round2( (capitalizedPointOfLayTotal − liveBirds × residualPerBird)
 *                         / expectedLayingMonths ) )
 *
 * and then floored at the residual: if the resulting carrying value would
 * fall below `liveBirds × residualValuePerBirdNgn`, the charge is reduced to
 * exactly what takes it to the floor — never below it. A flock already at or
 * below the floor returns a zero charge (`fullyAmortized = true`).
 */
export function planLayerAmortization(input: {
  capitalizedPointOfLayTotalNgn: Decimal | string | number;
  accumulatedAmortizationNgn: Decimal | string | number;
  currentLiveBirds: number;
  residualValuePerBirdNgn: Decimal | string | number;
  expectedLayingMonths: number;
  elapsedMonths?: number;
  memo?: string;
}): AmortizationPlan {
  const pointOfLayTotal = round2(input.capitalizedPointOfLayTotalNgn);
  const accumulated = round2(input.accumulatedAmortizationNgn);
  const liveBirds = Math.max(0, Math.trunc(input.currentLiveBirds));
  const residualPerBird = d(input.residualValuePerBirdNgn);
  const months = Math.max(1, Math.trunc(input.expectedLayingMonths));
  const elapsedMonths = Math.max(0, Math.trunc(input.elapsedMonths ?? 0));

  const residualFloor = round2(d(liveBirds).times(residualPerBird));
  const carryingNow = round2(pointOfLayTotal.minus(accumulated));
  const maxRemaining = round2(Decimal.max(ZERO, carryingNow.minus(residualFloor)));

  // The governed candidate: (capitalised total − residual floor) / months.
  const straightLine = round2(Decimal.max(ZERO, pointOfLayTotal.minus(residualFloor)).div(months));

  // min(remaining amortizable, straight line) — never over-amortize.
  let charge = Decimal.min(maxRemaining, straightLine);

  // …and floored at the residual: the carrying value may not go below the
  // floor. (This is the case where the formula would over-run a flock that has
  // already been amortized most of the way down.)
  const carryingAfter = carryingNow.minus(charge);
  let flooredAtResidual = false;
  if (carryingAfter.lt(residualFloor)) {
    charge = Decimal.max(ZERO, carryingNow.minus(residualFloor));
    flooredAtResidual = true;
  }

  charge = round2(charge);
  const fullyAmortized = charge.lte(0);
  const carryingValueAfter = round2(carryingNow.minus(charge));

  const legs: JournalLeg[] =
    charge.gt(0)
      ? [
          { glCode: GL.FARM_COGS, side: 'DEBIT', amountNgn: toMoneyString(charge), memo: input.memo ?? 'Monthly layer-flock amortization' },
          { glCode: GL.ACCUM_AMORTIZATION, side: 'CREDIT', amountNgn: toMoneyString(charge), memo: 'Accumulated flock amortization' },
        ]
      : [];

  return {
    capitalizedPointOfLayTotalNgn: pointOfLayTotal,
    elapsedMonths,
    expectedLayingMonths: months,
    liveBirds,
    residualValuePerBirdNgn: residualPerBird,
    residualFloorNgn: residualFloor,
    maxRemainingAmortizableNgn: maxRemaining,
    straightLineNgn: straightLine,
    chargeNgn: charge,
    carryingValueAfterNgn: carryingValueAfter,
    flooredAtResidual,
    fullyAmortized,
    legs,
  };
}

// ---------------------------------------------------------------------------
//  LAYING FLOCK DAILY COST -> EGG-ROOM INVENTORY (IAS 2)
// ---------------------------------------------------------------------------

export interface EggCostTransfer {
  goodSalableEggs: number;
  /** The day's laying cost (feed + vet + direct labour) to be absorbed. */
  dailyLayingCostNgn: Decimal;
  /** `dailyCost / goodSalableEggs`, 4 dp. */
  unitCostPerEggNgn: Decimal;
  /** The full cost absorbed into the egg room. */
  totalTransferredNgn: Decimal;
  /** Balanced journal: Dr 1470 / Cr 5130 (a cost release from the flock). */
  legs: JournalLeg[];
  /** TRUE when no salable eggs exist and the cost falls straight to 5130. */
  chargedToPnl: boolean;
}

/**
 * Transfer a laying flock's daily running cost into egg-room inventory across
 * the good salable eggs collected.
 *
 * When the day produced no salable eggs there is nothing to capitalise into:
 * charging the cost to a zero-egg inventory would create a phantom asset at
 * an infinite unit cost. In that case the cost is left on the P&L (5130) and
 * `chargedToPnl` is flagged.
 */
export function transferEggProductionCost(input: {
  dailyLayingCostNgn: Decimal | string | number;
  goodSalableEggs: number;
  memo?: string;
}): EggCostTransfer {
  const dailyCost = round2(input.dailyLayingCostNgn);
  const goodEggs = Math.max(0, Math.trunc(input.goodSalableEggs));

  if (goodEggs === 0 || dailyCost.lte(0)) {
    return {
      goodSalableEggs: goodEggs,
      dailyLayingCostNgn: dailyCost,
      unitCostPerEggNgn: rate(0),
      totalTransferredNgn: round2(0),
      legs: [],
      chargedToPnl: true,
    };
  }

  const unitCost = rate(d(dailyCost).div(goodEggs));
  // The transferred amount is the eggs × the rounded unit cost, NOT the
  // original dailyCost: the unit cost is what the egg room carries, so the
  // journal has to agree with it to the kobo.
  const totalTransferred = round2(d(unitCost).times(goodEggs));

  return {
    goodSalableEggs: goodEggs,
    dailyLayingCostNgn: dailyCost,
    unitCostPerEggNgn: unitCost,
    totalTransferredNgn: totalTransferred,
    legs: [
      { glCode: GL.EGG_ROOM, side: 'DEBIT', amountNgn: toMoneyString(totalTransferred), memo: input.memo ?? 'Egg production transferred to egg-room inventory' },
      { glCode: GL.FARM_COGS, side: 'CREDIT', amountNgn: toMoneyString(totalTransferred), memo: 'Laying cost released to egg inventory' },
    ],
    chargedToPnl: false,
  };
}

// ---------------------------------------------------------------------------
//  WITHRAWAL LOCK
// ---------------------------------------------------------------------------

export interface WithdrawalWindow {
  /** The latest date the flock is locked until, or null when not locked. */
  withdrawalUntilDate: string | null;
  /** TRUE when the lock was extended (the new date is later than the old). */
  extended: boolean;
}

/** `YYYY-MM-DD` of a Date or ISO string. */
export function isoDay(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  if (typeof v === 'string') return v.slice(0, 10);
  return v.toISOString().slice(0, 10);
}

/** Add whole days to a `YYYY-MM-DD` date, UTC-safe. */
export function addDays(day: string, days: number): string {
  const base = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + Math.trunc(days));
  return base.toISOString().slice(0, 10);
}

/**
 * The withdrawal window after a treatment on `logDate` for `withdrawalDays`.
 * The lock only ever moves FORWARD: an existing later date is kept.
 */
export function extendWithdrawalWindow(input: {
  existingUntil: Date | string | null | undefined;
  logDate: Date | string;
  withdrawalDays: number;
}): WithdrawalWindow {
  const logDay = isoDay(input.logDate)!;
  const days = Math.max(0, Math.trunc(input.withdrawalDays));
  const candidate = days > 0 ? addDays(logDay, days) : null;
  const existing = isoDay(input.existingUntil);

  if (!candidate) return { withdrawalUntilDate: existing, extended: false };
  if (!existing) return { withdrawalUntilDate: candidate, extended: true };
  return candidate > existing
    ? { withdrawalUntilDate: candidate, extended: true }
    : { withdrawalUntilDate: existing, extended: false };
}

export type WithdrawalBlockReason =
  | 'WITHDRAWAL_LOCK_ACTIVE'
  | 'MEDICATED_EGGS_LOCKED';

export interface WithdrawalCheck {
  blocked: boolean;
  reason: WithdrawalBlockReason | null;
  withdrawalUntilDate: string | null;
  /** Human explanation for the gate clerk / the accounting officer. */
  message: string;
}

/**
 * Whether a sale may proceed.
 *
 * A sale dated ON or BEFORE `withdrawalUntilDate` is locked:
 *   · LIVE_BIRDS / DRESSED_BIRDS / SPENT_LAYERS — always locked;
 *   · EGGS — locked only when the flock was medicated in the window
 *     (`medicatedEggs` true);
 *   · POULTRY_MANURE / EMPTY_FEED_SACKS — never locked (not a food product).
 *
 * A CFO/Director override with a veterinary clearance reference unlocks it.
 */
export function checkWithdrawalLock(input: {
  saleDate: Date | string;
  withdrawalUntilDate: Date | string | null | undefined;
  lineType: 'EGG_CRATES' | 'LIVE_BIRDS' | 'DRESSED_BIRDS' | 'SPENT_LAYERS' | 'POULTRY_MANURE' | 'EMPTY_FEED_SACKS';
  medicatedEggs?: boolean;
  /** Elevates the block: only DIRECTOR/CFO may pass this. */
  override?: { role: 'DIRECTOR' | 'CFO'; clearanceRef: string } | null;
}): WithdrawalCheck {
  const until = isoDay(input.withdrawalUntilDate);
  const saleDay = isoDay(input.saleDate)!;
  if (!until) return { blocked: false, reason: null, withdrawalUntilDate: null, message: 'No withdrawal lock on this flock.' };

  // Past the window: never blocked.
  if (saleDay > until) return { blocked: false, reason: null, withdrawalUntilDate: until, message: 'Withdrawal period has elapsed.' };

  const eggSale = input.lineType === 'EGG_CRATES';
  const birdSale =
    input.lineType === 'LIVE_BIRDS' || input.lineType === 'DRESSED_BIRDS' || input.lineType === 'SPENT_LAYERS';

  if (eggSale && !input.medicatedEggs) {
    return { blocked: false, reason: null, withdrawalUntilDate: until, message: 'Eggs are clear — the flock was not medicated in the window.' };
  }
  if (!eggSale && !birdSale) {
    return { blocked: false, reason: null, withdrawalUntilDate: until, message: 'By-product sale is not subject to the withdrawal lock.' };
  }

  // It IS blocked unless a CFO/Director override with a clearance reference.
  if (input.override && input.override.role && input.override.clearanceRef.trim().length > 0) {
    return {
      blocked: false,
      reason: null,
      withdrawalUntilDate: until,
      message: `Withdrawal override by ${input.override.role}, vet clearance ${input.override.clearanceRef.trim()}.`,
    };
  }

  return {
    blocked: true,
    reason: eggSale ? 'MEDICATED_EGGS_LOCKED' : 'WITHDRAWAL_LOCK_ACTIVE',
    withdrawalUntilDate: until,
    message: eggSale
      ? `Eggs from a medicated flock cannot be sold until ${until}. A CFO/Director override with a veterinary clearance reference is required.`
      : `Birds cannot be sold until ${until}. A CFO/Director override with a veterinary clearance reference is required.`,
  };
}

// ---------------------------------------------------------------------------
//  KPIs — broiler FCR, layer feed/crate, feed cost/crate, hen-day %, runway
// ---------------------------------------------------------------------------

/** Broiler feed conversion ratio: kg of feed consumed per kg of liveweight gained. */
export function broilerFeedConversionRatio(feedConsumedKg: Decimal | string | number, liveweightGainedKg: Decimal | string | number): Decimal {
  const gained = d(liveweightGainedKg);
  if (gained.lte(0)) return rate(0);
  return roundTo(d(feedConsumedKg).div(gained), 2);
}

/**
 * Layer feed efficiency: kilograms of feed per 30-egg crate produced.
 * A day that produced no eggs returns 0 rather than an infinite number.
 */
export function layerFeedPerCrate(feedConsumedKg: Decimal | string | number, cratesProduced: Decimal | string | number): Decimal {
  const crates = d(cratesProduced);
  if (crates.lte(0)) return roundTo(0, 2);
  return roundTo(d(feedConsumedKg).div(crates), 2);
}

/** Feed cost per crate: feed cost NGN ÷ crates produced. */
export function feedCostPerCrate(feedCostNgn: Decimal | string | number, cratesProduced: Decimal | string | number): Decimal {
  const crates = d(cratesProduced);
  if (crates.lte(0)) return round2(0);
  return round2(d(feedCostNgn).div(crates));
}

/**
 * Hen-day production: `round2(totalEggsCollected / openingLiveHens × 100)`.
 * A zero-hen day is 0%, never NaN.
 */
export function henDayProductionPct(totalEggsCollected: number, openingLiveHens: number): Decimal {
  const hens = Math.max(0, Math.trunc(openingLiveHens));
  if (hens === 0) return roundTo(0, 2);
  return roundTo(d(totalEggsCollected).div(hens).times(100), 2);
}

/**
 * Feed runway: how many days the store's feed on hand lasts at the current
 * daily burn rate. Returns null when nothing is being consumed (undefined
 * runway, not infinite).
 */
export function feedRunwayDays(feedOnHandKg: Decimal | string | number, avgDailyConsumptionKg: Decimal | string | number): number | null {
  const consumption = d(avgDailyConsumptionKg);
  if (consumption.lte(0)) return null;
  return floorInt(Decimal.max(ZERO, d(feedOnHandKg)).div(consumption));
}

export interface PoultryKpiSet {
  fcr: Decimal | null;
  feedPerCrateKg: Decimal | null;
  feedCostPerCrateNgn: Decimal | null;
  henDayProductionPct: Decimal | null;
  feedRunwayDays: number | null;
}

// ---------------------------------------------------------------------------
//  JOURNAL BUILDER — let the database reject an unbalanced entry, not us
// ---------------------------------------------------------------------------

/**
 * Sum the legs and assert debits = credits to the kobo. The PostgreSQL
 * deferred constraint trigger (`trg_journal_lines_balanced`) is the backstop;
 * this is the early, readable failure.
 */
export function assertBalancedJournal(legs: readonly JournalLeg[]): { debitNgn: Decimal; creditNgn: Decimal } {
  let debit = ZERO;
  let credit = ZERO;
  for (const leg of legs) {
    if (leg.side === 'DEBIT') debit = debit.plus(d(leg.amountNgn));
    else credit = credit.plus(d(leg.amountNgn));
  }
  debit = round2(debit);
  credit = round2(credit);
  if (!debit.equals(credit)) {
    throw new Error(
      `[poultry-engine] Unbalanced journal: debits ${debit.toFixed(2)} ≠ credits ${credit.toFixed(2)} NGN.`,
    );
  }
  return { debitNgn: debit, creditNgn: credit };
}


// ---------------------------------------------------------------------------
//  FARM-GATE SALE — revenue split, settlement and COGS legs
// ---------------------------------------------------------------------------

export interface SaleRevenueSplit {
  /** Credit to 4130 — egg lines, net of their share of the sale discount. */
  eggRevenueNgn: Decimal;
  /** Credit to 4140 — birds, spent layers, manure and empties, net of discount. */
  otherRevenueNgn: Decimal;
  /** The order total the two credits sum to (to the kobo). */
  totalRevenueNgn: Decimal;
}

/**
 * Allocate a sale-level discount across the two revenue buckets in proportion
 * to their line subtotals. The residual of the proportional split lands on the
 * bird/by-product bucket, so `eggRevenueNgn + otherRevenueNgn` always equals
 * the order total to the kobo — the journal then balances without a plug.
 */
export function splitFarmSaleRevenue(input: {
  eggSubtotalNgn: Decimal | string | number;
  otherSubtotalNgn: Decimal | string | number;
  discountNgn?: Decimal | string | number;
}): SaleRevenueSplit {
  const eggSubtotal = round2(input.eggSubtotalNgn);
  const otherSubtotal = round2(input.otherSubtotalNgn);
  const discount = round2(input.discountNgn ?? 0);
  const lineSum = round2(eggSubtotal.plus(otherSubtotal));
  const total = round2(lineSum.minus(discount));

  if (discount.lte(0) || lineSum.lte(0)) {
    return { eggRevenueNgn: eggSubtotal, otherRevenueNgn: otherSubtotal, totalRevenueNgn: total };
  }
  const eggShare = round2(discount.times(eggSubtotal).div(lineSum));
  const otherShare = round2(discount.times(otherSubtotal).div(lineSum));
  const residual = round2(discount.minus(eggShare).minus(otherShare));
  return {
    eggRevenueNgn: round2(eggSubtotal.minus(eggShare)),
    otherRevenueNgn: round2(otherSubtotal.minus(otherShare).minus(residual)),
    totalRevenueNgn: total,
  };
}

export interface FarmSaleJournalInput {
  saleRef: string;
  eggRevenueNgn: Decimal | string | number;
  otherRevenueNgn: Decimal | string | number;
  amountPaidNgn: Decimal | string | number;
  eggCogsNgn: Decimal | string | number;
  birdCogsNgn: Decimal | string | number;
}

/**
 * The balanced journal for an approved farm-gate sale:
 *
 *   Dr 1110 Farm cash        (what was paid)
 *   Dr 1120 Farm receivable  (what is still owed)
 *   Cr 4130 Egg revenue      (egg lines, net of discount)
 *   Cr 4140 Bird revenue     (bird / by-product lines, net of discount)
 *   Dr 5130 COGS             (egg + bird relief)
 *   Cr 1470 Egg room         (egg relief)
 *   Cr 1560 Layer flock      (bird relief)
 *
 * Dr 1110/1120 + Dr 5130 = Cr 4130/4140 + Cr 1470/1560 because
 * `paid + unpaid = totalRevenue` (amountPaid is clamped to the order total)
 * and `eggCogs + birdCogs = cogsTotal`.
 */
export function farmSaleJournalLegs(input: FarmSaleJournalInput): JournalLeg[] {
  const eggRev = round2(input.eggRevenueNgn);
  const otherRev = round2(input.otherRevenueNgn);
  const totalRev = round2(eggRev.plus(otherRev));
  const rawPaid = round2(input.amountPaidNgn);
  // A payment recorded above the order total cannot create a negative
  // receivable — clamp it to the total and let the over-payment be a separate
  // refund / credit note.
  const paid = Decimal.min(rawPaid, totalRev);
  const unpaid = round2(totalRev.minus(paid));
  const eggCogs = round2(input.eggCogsNgn);
  const birdCogs = round2(input.birdCogsNgn);

  const legs: JournalLeg[] = [];
  if (eggRev.gt(0)) legs.push({ glCode: GL.EGG_REVENUE, side: 'CREDIT', amountNgn: toMoneyString(eggRev), memo: `Egg sales — ${input.saleRef}` });
  if (otherRev.gt(0)) legs.push({ glCode: GL.BIRD_REVENUE, side: 'CREDIT', amountNgn: toMoneyString(otherRev), memo: `Bird / by-product sales — ${input.saleRef}` });
  if (paid.gt(0)) legs.push({ glCode: GL.FARM_CASH, side: 'DEBIT', amountNgn: toMoneyString(paid), memo: `Farm gate sale proceeds — ${input.saleRef}` });
  if (unpaid.gt(0)) legs.push({ glCode: GL.FARM_RECEIVABLE, side: 'DEBIT', amountNgn: toMoneyString(unpaid), memo: `Farm gate sale on credit — ${input.saleRef}` });
  if (eggCogs.gt(0)) {
    legs.push({ glCode: GL.FARM_COGS, side: 'DEBIT', amountNgn: toMoneyString(eggCogs), memo: 'COGS relief — eggs sold' });
    legs.push({ glCode: GL.EGG_ROOM, side: 'CREDIT', amountNgn: toMoneyString(eggCogs), memo: 'Egg-room inventory relieved' });
  }
  if (birdCogs.gt(0)) {
    legs.push({ glCode: GL.FARM_COGS, side: 'DEBIT', amountNgn: toMoneyString(birdCogs), memo: 'COGS relief — birds sold' });
    legs.push({ glCode: GL.BIOLOGICAL_LAYER, side: 'CREDIT', amountNgn: toMoneyString(birdCogs), memo: 'Biological asset relieved on bird sale' });
  }
  return legs;
}

// ---------------------------------------------------------------------------
//  LAYING-FLOCK DAILY RUN — feed & vet expensed to COGS as consumed
// ---------------------------------------------------------------------------

/**
 * The daily run cost of a LAYING flock: feed and vet/medication issued that day
 * are a period cost of production — `Dr 5130 / Cr 1440` (feed) and
 * `Dr 5130 / Cr 1450` (vet). The day's egg collection then moves that cost from
 * 5130 into the egg-room inventory (1470) across the good salable eggs.
 *
 * A laying flock never capitalises its run cost (its biological asset is
 * already at the frozen point-of-lay total), and it must still be charged to
 * the P&L — otherwise the egg transfer's credit leaves 5130 negative.
 */
export function layingFlockRunLegs(input: {
  feedCostNgn: Decimal | string | number;
  vetCostNgn: Decimal | string | number;
  memo?: string;
}): JournalLeg[] {
  const feed = round2(input.feedCostNgn);
  const vet = round2(input.vetCostNgn);
  const legs: JournalLeg[] = [];
  if (feed.gt(0)) {
    legs.push({ glCode: GL.FARM_COGS, side: 'DEBIT', amountNgn: toMoneyString(feed), memo: input.memo ?? 'Laying feed consumed' });
    legs.push({ glCode: GL.FEED_STORE, side: 'CREDIT', amountNgn: toMoneyString(feed), memo: 'Feed issued to laying flock' });
  }
  if (vet.gt(0)) {
    legs.push({ glCode: GL.FARM_COGS, side: 'DEBIT', amountNgn: toMoneyString(vet), memo: input.memo ?? 'Laying vet / medication issued' });
    legs.push({ glCode: GL.VET_STORE, side: 'CREDIT', amountNgn: toMoneyString(vet), memo: 'Vet issued to laying flock' });
  }
  return legs;
}

// ---------------------------------------------------------------------------
//  SERIALISERS
// ---------------------------------------------------------------------------

export const moneyStr = (v: Decimal | string | number): string => toMoneyString(v);
export const rateStr = (v: Decimal | string | number): string => toRateString(v);

// ---------------------------------------------------------------------------
//  FEED MILLING — moving-average (AVCO) movement maths
// ---------------------------------------------------------------------------
//  Pure functions, no Prisma: the feed-milling-run approval applies the SAME
//  arithmetic the farm-input-transaction approval applies, so a store item's
//  quantity and carrying value depend only on its movements and not on which
//  workflow issued them. The route through a milling run is:
//
//    ingredients issued  → each at the ingredient's AVCO (qty −, value −)
//    finished feed made  → one receipt at the total absorbed cost (qty +, value +)
//
//  so the mill converts value INSIDE the store: what the ingredients were
//  worth at AVCO, plus the direct milling cost, is what the finished feed is
//  carried at.

export interface AvcoState {
  qty: Decimal;
  value: Decimal;
  avgCost: Decimal;
}

/** The moving-average state of a store item as it currently stands. */
export function avcoState(currentQty: Decimal | string, carryingValueNgn: Decimal | string): AvcoState {
  const qty = toDecimal(currentQty);
  const value = money(carryingValueNgn);
  const avgCost = qty.gt(0) ? roundTo(value.div(qty), 4) : toDecimal(0);
  return { qty, value, avgCost };
}

/**
 * Value a release of `qty` KG at the item's moving average. Rounded to kobo.
 * The release may not drive the store negative — the caller checks that.
 */
export function avcoReleaseValue(prevQty: Decimal | string, prevValue: Decimal | string, qtyAbs: Decimal | string): Decimal {
  const q = toDecimal(prevQty);
  const v = money(prevValue);
  const rel = toDecimal(qtyAbs);
  return money(rel.times(q.gt(0) ? v.div(q) : toDecimal(0)));
}

/** The new (qty, value, avg) after a movement: `qtyDelta` may be negative. */
export function avcoAfterMovement(
  prevQty: Decimal | string,
  prevValue: Decimal | string,
  qtyDelta: Decimal | string,
  valueDelta: Decimal | string,
): AvcoState {
  const qty = toDecimal(prevQty).plus(toDecimal(qtyDelta));
  const value = money(Decimal.max(0, money(prevValue).plus(toDecimal(valueDelta))));
  const avgCost = qty.gt(0) ? roundTo(value.div(qty), 4) : toDecimal(0);
  return { qty, value, avgCost };
}

export interface MillingBatchPlan {
  /** Total ingredient KG absorbed (the sum of the issued lines). */
  totalInputKg: Decimal;
  /** Total ingredient value absorbed at AVCO. */
  ingredientValueNgn: Decimal;
  /** Direct milling cost (power, labour, bags). */
  directCostNgn: Decimal;
  /** Total cost carried by the finished feed. */
  totalBatchCostNgn: Decimal;
  /** KG of finished feed produced. */
  outputKg: Decimal;
  /** Milling loss KG (input − output). */
  lossKg: Decimal;
  /** Unit cost of the finished feed (4-dp). */
  outputUnitCostNgn: Decimal;
}

/**
 * Plan a milling batch: what the finished feed costs.
 *
 *   totalBatchCost = sum(ingredient release values at AVCO) + directMillingCost
 *   lossKg         = totalInputKg − outputKg          (the DB CHECK pins this)
 *   outputUnitCost = totalBatchCost ÷ outputKg        (4-dp)
 *
 * Throws when the input/output masses are impossible so a bad run is refused
 * before a single row is written.
 */
export function planMillingBatch(input: {
  totalInputKg: Decimal | string;
  ingredientValueNgn: Decimal | string;
  directCostNgn: Decimal | string;
  outputKg: Decimal | string;
}): MillingBatchPlan {
  const totalInputKg = roundKg(input.totalInputKg);
  const outputKg = roundKg(input.outputKg);
  const ingredientValue = money(input.ingredientValueNgn);
  const directCost = money(input.directCostNgn);

  if (totalInputKg.lte(0)) throw new Error('A milling run needs a positive input mass.');
  if (outputKg.lte(0)) throw new Error('A milling run needs a positive finished-feed output.');
  if (outputKg.gt(totalInputKg)) {
    throw new Error(`Finished feed (${outputKg.toFixed(3)} kg) cannot exceed the ingredients issued (${totalInputKg.toFixed(3)} kg).`);
  }
  const totalBatchCost = money(ingredientValue.plus(directCost));
  return {
    totalInputKg,
    ingredientValueNgn: ingredientValue,
    directCostNgn: directCost,
    totalBatchCostNgn: totalBatchCost,
    outputKg,
    lossKg: roundKg(totalInputKg.minus(outputKg)),
    outputUnitCostNgn: roundTo(totalBatchCost.div(outputKg), 4),
  };
}

/**
 * The balanced journal for an approved milling run.
 *
 * The value moves between two GL codes inside the feed store:
 *
 *    Dr 1440  Finished feed received into the store   (total batch cost)
 *    Cr 1440  Raw ingredients consumed by the mill    (ingredient value at AVCO)
 *    Cr 1110  Direct milling cost paid in cash         (when > 0)
 *
 * — the conversion nets to nothing on the cost line and the feed store
 * carries the finished bags. The finished-feed receipt also posts this same
 * net leg, so the run's journal and the store's AVCO cannot drift.
 */
export function millingRunJournalLegs(input: {
  runRef: string;
  totalBatchCostNgn: Decimal | string;
  ingredientValueNgn: Decimal | string;
  directCostNgn: Decimal | string;
}): JournalLeg[] {
  const total = money(input.totalBatchCostNgn);
  const ingredient = money(input.ingredientValueNgn);
  const direct = money(input.directCostNgn);
  const legs: JournalLeg[] = [
    { glCode: GL.FEED_STORE, side: 'DEBIT', amountNgn: toMoneyString(total), memo: `Finished feed received from milling run ${input.runRef}` },
    { glCode: GL.FEED_STORE, side: 'CREDIT', amountNgn: toMoneyString(ingredient), memo: `Raw ingredients consumed — ${input.runRef}` },
  ];
  if (direct.gt(0)) {
    legs.push({
      glCode: GL.FARM_CASH,
      side: 'CREDIT',
      amountNgn: toMoneyString(direct),
      memo: `Direct milling cost — ${input.runRef}`,
    });
  }
  return legs;
}
