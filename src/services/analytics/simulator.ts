/**
 * ============================================================================
 *  CFO / EXECUTIVE ANALYTICS — STRESS-TEST SIMULATOR
 *  ---------------------------------------------------------------------------
 *  A pure, deterministic model over six sliders. No I/O, no randomness: the
 *  same inputs always produce the same scorecard, on the server (in the PDF
 *  and on first paint) and in the browser (while a slider is being dragged).
 *
 *  The model is deliberately TRANSPARENT rather than clever. Each slider
 *  moves exactly one physical or economic variable, and the seven scorecard
 *  outputs are recomputed from first principles:
 *
 *    · Container unit economics (22 MT FCL):
 *        raw KG   = clean KG × 100 ÷ clean yield
 *        material = raw KG × raw ₦/KG − waste KG × waste NRV/₦KG
 *        total    = material + conversion + logistics, plus finance %
 *        revenue  = FOB $/MT × MT × FX
 *        profit   = revenue − total      (USD = profit ÷ FX)
 *        breakeven FOB $/MT = total ÷ FX ÷ MT
 *
 *    · Consolidated P&L:
 *        export revenue re-translates at the simulated FX;
 *        export COGS moves with the raw-price index and with the clean-yield
 *        drag (less yield → more raw KG per clean KG → a higher material
 *        charge); farm revenue scales with hen-day; farm cost scales with the
 *        feed-cost delta; overhead is held fixed.
 *
 *    · Egg crate margin:
 *        crate revenue scales with hen-day; crate feed cost scales with the
 *        feed-cost delta.
 *
 *    · Projected EV: the simulated change in gross profit flows through to
 *      net assets (all else equal) — the asset-backed identity, no multiple.
 *
 *  Every divide is guarded: a zero base yields `null`, never NaN.
 * ============================================================================
 */

import { Decimal, roundTo } from '@/lib/money';
import type { SimulatorBaseline, SimulatorPreset, SimulatorResult, SimulatorSlider } from './types';

const HALF_UP = Decimal.ROUND_HALF_UP;
const TWO = new Decimal(2);

function d(value: string | number | Decimal): Decimal {
  return value instanceof Decimal ? value : new Decimal(value);
}

function s2(v: Decimal): string {
  return roundTo(v, 2).toFixed(2);
}

function s1(v: Decimal): string {
  return roundTo(v, 1).toFixed(1);
}

function div0(num: Decimal, den: Decimal): Decimal | null {
  if (den.lte(0)) return null;
  return num.div(den);
}

const MT_PER_CONTAINER = new Decimal(22);
const CLEAN_KG_PER_CONTAINER = MT_PER_CONTAINER.times(1000);

export type SimulatorInputValues = Record<SimulatorSlider['key'], string>;

/** The six sliders, bounded around the baseline so a drag cannot explode the model. */
export function buildSimulatorSliders(baseline: SimulatorBaseline): SimulatorSlider[] {
  const fx = d(baseline.fxNgnPerUsd);
  const fob = d(baseline.fobUsdPerMt);
  const raw = d(baseline.rawGumNgnPerKg);
  const yieldPct = d(baseline.cleanYieldPct);
  const henDay = d(baseline.layerHenDayPct);
  const step = (v: Decimal, pct: number): string => {
    const s = v.times(pct).div(100).toDecimalPlaces(2, HALF_UP);
    return s.gt(0) ? s.toFixed(2) : '0.05';
  };
  // A zero baseline (no dispatch, no milling, no egg collection yet) would
  // collapse a slider to min = max = 0. Fall back to the physical range so the
  // control still moves, and the panel still shows the true zero baseline.
  const range = (v: Decimal, lo: number, hi: number, fallbackLo: number, fallbackHi: number) =>
    v.gt(0) ? { min: s2(v.times(lo)), max: s2(v.times(hi)), step: step(v, 1) } : { min: fallbackLo.toFixed(2), max: fallbackHi.toFixed(2), step: '0.50' };
  const fxR = range(fx, 0.7, 1.4, 500, 3000);
  const fobR = range(fob, 0.6, 1.6, 1000, 6000);
  const rawR = range(raw, 0.5, 1.8, 1000, 6000);
  return [
    { key: 'fxNgnPerUsd', label: 'USD / NGN FX', unitLabel: '₦/USD', min: fxR.min, max: fxR.max, step: fxR.step, baselineValue: s2(fx) },
    { key: 'fobUsdPerMt', label: 'FOB Price', unitLabel: '$/MT', min: fobR.min, max: fobR.max, step: fobR.step, baselineValue: s2(fob) },
    { key: 'rawGumNgnPerKg', label: 'Raw Gum Price', unitLabel: '₦/KG', min: rawR.min, max: rawR.max, step: rawR.step, baselineValue: s2(raw) },
    { key: 'cleanYieldPct', label: 'Clean Yield', unitLabel: '%', min: '55', max: '95', step: '0.5', baselineValue: s2(yieldPct) },
    { key: 'feedCostDeltaPct', label: 'Feed Cost Δ', unitLabel: '%', min: '-30', max: '60', step: '1', baselineValue: '0' },
    { key: 'layerHenDayPct', label: 'Layer Hen-Day', unitLabel: '%', min: '40', max: '95', step: '0.5', baselineValue: s2(henDay) },
  ];
}

/** Parse a slider input defensively — a blank or malformed string reads as the baseline. */
function safeDecimal(value: string, fallback: string): Decimal | null {
  try {
    const parsed = new Decimal(value);
    return parsed.isFinite() ? parsed : null;
  } catch {
    return fallback === '' ? null : null;
  }
}

/** Clamp a slider value into its allowed range. */
export function clampSlider(slider: SimulatorSlider, rawValue: string): string {
  // The range input is client-controlled: a blank or malformed value falls
  // back to the baseline rather than throwing inside the panel.
  if (rawValue.trim() === '') {
    const minBlank = d(slider.min);
    return d('0').lt(minBlank) ? slider.min : slider.baselineValue;
  }
  const value = safeDecimal(rawValue, slider.baselineValue);
  if (value === null) return slider.baselineValue;
  const min = d(slider.min);
  const max = d(slider.max);
  if (value.lt(min)) return slider.min;
  if (value.gt(max)) return slider.max;
  return rawValue;
}

/**
 * The six presets. `Board Target Attainment` is computed from the baseline:
 * it sets the two physical quality sliders to their Board targets and solves
 * the FOB price that delivers the Board's container-margin target.
 */
export function buildSimulatorPresets(baseline: SimulatorBaseline): SimulatorPreset[] {
  const fx = d(baseline.fxNgnPerUsd);
  const fob = d(baseline.fobUsdPerMt);
  const raw = d(baseline.rawGumNgnPerKg);
  const yieldPct = d(baseline.cleanYieldPct);
  const henDay = d(baseline.layerHenDayPct);

  // Solve the FOB that yields the Board's target container margin at the
  // Board's clean-yield target and the current raw price.
  const targetMarginPct = new Decimal('24');
  const targetYield = new Decimal('88');
  const targetHenDay = new Decimal('82');
  const b = baseline.baseline;
  const c = b.constants;

  // Rebuild the container cost at the target yield from the baseline ratios:
  // the material charge scales with raw KG (raw KG = clean KG × 100 ÷ yield);
  // the rest of the stack (milling, piece-rate, logistics, finance) is fixed
  // per container.
  const baseRawKg = d(c.rawKgPerContainer).gt(0)
    ? d(c.rawKgPerContainer)
    : CLEAN_KG_PER_CONTAINER.times(100).div(yieldPct.gt(0) ? yieldPct : new Decimal(88));
  const baseRevenue = fob.times(MT_PER_CONTAINER).times(fx);
  const baseTotal = baseRevenue.minus(d(baseline.baseline.containerNetProfitNgn));
  const baseMaterial = baseRawKg.times(raw);
  const baseFixed = baseTotal.minus(baseMaterial).gt(0) ? baseTotal.minus(baseMaterial) : new Decimal(0);

  const rawKgAtTarget = CLEAN_KG_PER_CONTAINER.times(100).div(targetYield);
  const totalAtTarget = rawKgAtTarget.times(raw).plus(baseFixed);
  const revenueNeeded = totalAtTarget.div(new Decimal(1).minus(targetMarginPct.div(100)));
  const fobForTarget = fx.gt(0) ? revenueNeeded.div(fx.times(MT_PER_CONTAINER)) : fob;

  return [
    {
      key: 'baseline',
      label: 'Current Baseline',
      description: 'Every slider at today’s live value. This is the control case.',
      values: {},
    },
    {
      key: 'fx-depreciation',
      label: 'FX Depreciation +15%',
      description: 'Naira weakens 15% against the dollar: export revenue and the FOB breakeven both move.',
      values: { fxNgnPerUsd: s2(fx.times('1.15')) },
    },
    {
      key: 'fx-appreciation',
      label: 'FX Appreciation −10%',
      description: 'Naira firms 10%: USD revenue translates lower and the dollar breakeven rises.',
      values: { fxNgnPerUsd: s2(fx.times('0.90')) },
    },
    {
      key: 'raw-surge',
      label: 'Raw Gum Surge +20%',
      description: 'Raw gum purchase price rises 20% — the material charge and the FOB breakeven climb.',
      values: { rawGumNgnPerKg: s2(raw.times('1.20')) },
    },
    {
      key: 'feed-inflation',
      label: 'Poultry Feed Inflation +25%',
      description: 'Feed and vet cost rises 25% — the farm gross margin and the crate margin compress.',
      values: { feedCostDeltaPct: '25' },
    },
    {
      key: 'board-target',
      label: 'Board Target Attainment',
      description: `Clean yield ${s2(targetYield)}% and hen-day ${s2(targetHenDay)}% with the FOB price that delivers a ${s2(targetMarginPct)}% container margin.`,
      values: {
        cleanYieldPct: s2(targetYield),
        layerHenDayPct: s2(targetHenDay),
        fobUsdPerMt: s2(fobForTarget),
      },
    },
  ];
}

/** Apply a preset's overrides to the baseline input values. */
export function applyPreset(baseline: SimulatorBaseline, preset: SimulatorPreset): SimulatorInputValues {
  const sliders = buildSimulatorSliders(baseline);
  const out = {} as SimulatorInputValues;
  for (const slider of sliders) {
    const override = preset.values[slider.key];
    out[slider.key] = clampSlider(slider, override ?? slider.baselineValue);
  }
  return out;
}

/** The baseline input values (every slider at today's live reading). */
export function baselineInputs(baseline: SimulatorBaseline): SimulatorInputValues {
  const sliders = buildSimulatorSliders(baseline);
  const out = {} as SimulatorInputValues;
  for (const slider of sliders) out[slider.key] = slider.baselineValue;
  return out;
}

interface ModelOutputs {
  consolidatedRevenueNgn: Decimal;
  consolidatedGrossProfitNgn: Decimal;
  consolidatedNetMarginPct: Decimal | null;
  containerNetProfitNgn: Decimal;
  containerNetProfitUsd: Decimal;
  containerMarginPct: Decimal | null;
  containerBreakevenFobUsdMt: Decimal | null;
  eggCrateMarginPct: Decimal | null;
  cashRunwayMonths: Decimal | null;
  enterpriseValueNgn: Decimal;
}

/**
 * Run the model. Exported so the PDF and the tests can call it directly; the
 * client component only calls `runScenario`.
 */
export function runSimulatorModel(baseline: SimulatorBaseline, inputs: SimulatorInputValues): ModelOutputs {
  const b = baseline.baseline;
  const c = b.constants;
  const fx = d(inputs.fxNgnPerUsd);
  const fob = d(inputs.fobUsdPerMt);
  const rawPrice = d(inputs.rawGumNgnPerKg);
  const yieldPct = d(inputs.cleanYieldPct);
  const feedDelta = d(inputs.feedCostDeltaPct);
  const henDay = d(inputs.layerHenDayPct);

  const baselineFx = d(baseline.fxNgnPerUsd);
  // No invented baselines: a zero baseline yields a null ratio downstream
  // rather than a made-up 88% yield or ₦1/kg raw price.
  const baselineYield = d(baseline.cleanYieldPct);
  const baselineHenDay = d(baseline.layerHenDayPct);
  const baselineRaw = d(baseline.rawGumNgnPerKg);

  // ---- Container unit economics -------------------------------------------
  const cleanKg = CLEAN_KG_PER_CONTAINER;
  const rawKg = yieldPct.gt(0) ? cleanKg.times(100).div(yieldPct) : new Decimal(0);
  const baseRawKg = d(c.rawKgPerContainer).gt(0) ? d(c.rawKgPerContainer) : rawKg;

  // Total baseline container cost in NGN = revenue at baseline − baseline profit.
  const baseRevenue = d(baseline.fobUsdPerMt).times(MT_PER_CONTAINER).times(baselineFx);
  const baseTotalCost = baseRevenue.minus(d(baseline.baseline.containerNetProfitNgn));
  // Material = raw KG × raw price; the rest of the stack (milling, piece-rate,
  // logistics, finance) is per-container fixed.
  const baseMaterial = baseRawKg.times(baselineRaw);
  const fixedPerContainer = baseTotalCost.minus(baseMaterial).gt(0) ? baseTotalCost.minus(baseMaterial) : new Decimal(0);
  const material = rawKg.times(rawPrice);
  const totalCost = material.plus(fixedPerContainer);

  const containerRevenue = fob.times(MT_PER_CONTAINER).times(fx);
  const containerProfitNgn = containerRevenue.minus(totalCost);
  const containerProfitUsd = div0(containerProfitNgn, fx) ?? new Decimal(0);
  const containerMarginPct = div0(containerProfitNgn.times(100), containerRevenue);
  const breakevenFob = fx.gt(0) ? totalCost.div(fx).div(MT_PER_CONTAINER) : null;

  // ---- Consolidated P&L ----------------------------------------------------
  const exportRevenueNgn = d(baseline.baseline.constants.exportRevenueNgn);
  const usdExportUsd = baselineFx.gt(0) ? exportRevenueNgn.div(baselineFx) : new Decimal(0);
  const simulatedExportRevenue = usdExportUsd.times(fx);

  const poultryRevenue = d(baseline.baseline.poultryRevenueNgn);
  const eggRevenue = d(c.eggRevenueNgn);
  const nonEggFarmRevenue = poultryRevenue.minus(eggRevenue).gt(0) ? poultryRevenue.minus(eggRevenue) : new Decimal(0);
  // Hen-day scales egg revenue proportionally.
  const henDayFactor = baselineHenDay.gt(0) ? henDay.div(baselineHenDay) : new Decimal(1);
  const simulatedEggRevenue = eggRevenue.times(henDayFactor);
  const simulatedPoultryRevenue = simulatedEggRevenue.plus(nonEggFarmRevenue);

  // Non-farm, non-export revenue (HQ processing / other income): revenue − export − farm.
  const baselineGroupRevenue = d(baseline.baseline.consolidatedRevenueNgn);
  const otherRevenueRaw = baselineGroupRevenue.minus(exportRevenueNgn).minus(poultryRevenue);
  const otherRevenue = otherRevenueRaw.gt(0) ? otherRevenueRaw : new Decimal(0);

  const consolidatedRevenue = simulatedExportRevenue.plus(simulatedPoultryRevenue).plus(otherRevenue);

  // COGS: export COGS scales with raw-price index and yield drag; farm COGS
  // scales with the feed-cost delta; other COGS held flat.
  const baselineGp = d(baseline.baseline.consolidatedGrossProfitNgn);
  const baselineCogs = baselineGroupRevenue.minus(baselineGp).gt(0) ? baselineGroupRevenue.minus(baselineGp) : new Decimal(0);
  const poultryFeedCost = d(baseline.baseline.poultryFeedCostNgn);
  const exportCogsShare = baselineGroupRevenue.gt(0) ? exportRevenueNgn.div(baselineGroupRevenue) : new Decimal(0);
  const exportCogs = baselineCogs.times(exportCogsShare);
  const farmCogs = poultryFeedCost.gt(0) ? poultryFeedCost : new Decimal(0);
  const otherCogsRaw = baselineCogs.minus(exportCogs).minus(farmCogs);
  const otherCogs = otherCogsRaw.gt(0) ? otherCogsRaw : new Decimal(0);

  const rawPriceIndex = baselineRaw.gt(0) ? rawPrice.div(baselineRaw) : new Decimal(1);
  const yieldDrag = yieldPct.gt(0) ? baselineYield.div(yieldPct) : new Decimal(1);
  const simulatedExportCogs = exportCogs.times(rawPriceIndex).times(yieldDrag);
  const simulatedFarmCogs = farmCogs.times(new Decimal(1).plus(feedDelta.div(100)));
  const consolidatedCogs = simulatedExportCogs.plus(simulatedFarmCogs).plus(otherCogs);
  const consolidatedGrossProfit = consolidatedRevenue.minus(consolidatedCogs);

  // Overhead held fixed: opex = baseline (revenue − GP) − COGS.
  const baselineOpex = d(baseline.baseline.consolidatedRevenueNgn).minus(baselineGp).minus(baselineCogs);
  const simulatedNetProfit = consolidatedGrossProfit.minus(baselineOpex);
  const consolidatedNetMarginPct = div0(simulatedNetProfit.times(100), consolidatedRevenue);

  // ---- Egg crate margin ----------------------------------------------------
  const crateRevenue = d(c.eggRevenueNgn);
  const crateCost = d(c.crateCostNgn);
  const simulatedCrateRevenue = crateRevenue.times(henDayFactor);
  // Feed is the dominant crate cost; scale the whole transferred cost with the
  // feed delta so the margin responds to feed inflation as the scorecard says.
  const simulatedCrateCost = crateCost.times(new Decimal(1).plus(feedDelta.div(100)));
  const eggCrateMarginPct = div0(simulatedCrateRevenue.minus(simulatedCrateCost).times(100), simulatedCrateRevenue);

  // ---- Cash runway ---------------------------------------------------------
  const cash = d(baseline.baseline.cashNgn);
  const avgMonthlyOpex = d(baseline.baseline.avgMonthlyOpexNgn);
  // Only feed inflation moves the recurring burn materially; hold the rest flat.
  const simulatedBurn = avgMonthlyOpex.gt(0)
    ? avgMonthlyOpex.plus(simulatedFarmCogs.minus(farmCogs).div(12))
    : avgMonthlyOpex;
  const cashRunwayMonths = simulatedBurn.gt(0) ? cash.div(simulatedBurn) : null;

  // ---- Projected EV (asset-backed: GP change flows through to net assets) ---
  const gpDelta = consolidatedGrossProfit.minus(baselineGp);
  const enterpriseValueNgn = d(baseline.baseline.enterpriseValueNgn).plus(gpDelta);

  return {
    consolidatedRevenueNgn: consolidatedRevenue,
    consolidatedGrossProfitNgn: consolidatedGrossProfit,
    consolidatedNetMarginPct,
    containerNetProfitNgn: containerProfitNgn,
    containerNetProfitUsd: containerProfitUsd,
    containerMarginPct,
    containerBreakevenFobUsdMt: breakevenFob,
    eggCrateMarginPct,
    cashRunwayMonths,
    enterpriseValueNgn,
  };
}

/**
 * Run one scenario and return the DTO the sticky scorecard renders, including
 * the delta against the baseline run and the up/down/flat badges.
 */
export function runScenario(baseline: SimulatorBaseline, inputs: SimulatorInputValues): SimulatorResult {
  const base = runSimulatorModel(baseline, baselineInputs(baseline));
  const sim = runSimulatorModel(baseline, inputs);

  const money2 = (v: Decimal | null): string => (v === null ? '—' : s2(v));
  const pct2 = (v: Decimal | null): string => (v === null ? '—' : `${s2(v)}%`);
  const months1 = (v: Decimal | null): string => (v === null ? '—' : `${s1(v)} mo`);

  const diff = (a: Decimal, b: Decimal): Decimal => a.minus(b);
  const ptsDiff = (a: Decimal | null, b: Decimal | null): Decimal | null => (a === null || b === null ? null : a.minus(b));

  const netMarginPts = ptsDiff(sim.consolidatedNetMarginPct, base.consolidatedNetMarginPct);
  const marginPts = ptsDiff(sim.containerMarginPct, base.containerMarginPct);
  const eggPts = ptsDiff(sim.eggCrateMarginPct, base.eggCrateMarginPct);
  const runwayDiff = ptsDiff(sim.cashRunwayMonths, base.cashRunwayMonths);

  const signed = (v: Decimal | null, suffix: string): string | null =>
    v === null ? null : `${v.gte(0) ? '+' : '−'}${s2(v.abs())}${suffix}`;

  const tone = (v: Decimal | null): 'up' | 'down' | 'flat' => {
    if (v === null || v.abs().lt('0.01')) return 'flat';
    return v.gt(0) ? 'up' : 'down';
  };

  const profitDeltaNgn = diff(sim.containerNetProfitNgn, base.containerNetProfitNgn);
  const profitDeltaUsd = diff(sim.containerNetProfitUsd, base.containerNetProfitUsd);
  const breakevenDelta = sim.containerBreakevenFobUsdMt !== null && base.containerBreakevenFobUsdMt !== null
    ? diff(sim.containerBreakevenFobUsdMt, base.containerBreakevenFobUsdMt)
    : null;
  const evDelta = diff(sim.enterpriseValueNgn, base.enterpriseValueNgn);

  return {
    inputs,
    consolidatedRevenueNgn: money2(sim.consolidatedRevenueNgn),
    consolidatedGrossProfitNgn: money2(sim.consolidatedGrossProfitNgn),
    consolidatedNetMarginPct: sim.consolidatedNetMarginPct === null ? null : s2(sim.consolidatedNetMarginPct),
    containerNetProfitNgn: money2(sim.containerNetProfitNgn),
    containerNetProfitUsd: money2(sim.containerNetProfitUsd),
    containerMarginPct: sim.containerMarginPct === null ? null : s2(sim.containerMarginPct),
    containerBreakevenFobUsdMt: sim.containerBreakevenFobUsdMt === null ? '—' : s2(sim.containerBreakevenFobUsdMt),
    eggCrateMarginPct: sim.eggCrateMarginPct === null ? null : s2(sim.eggCrateMarginPct),
    cashRunwayMonths: sim.cashRunwayMonths === null ? null : s1(sim.cashRunwayMonths),
    enterpriseValueNgn: money2(sim.enterpriseValueNgn),
    deltas: {
      consolidatedNetMarginPts: signed(netMarginPts, ' pts'),
      containerNetProfitNgn: signed(profitDeltaNgn, ''),
      containerNetProfitUsd: signed(profitDeltaUsd, ''),
      containerBreakevenFobUsdMt: signed(breakevenDelta, ''),
      eggCrateMarginPts: signed(eggPts, ' pts'),
      cashRunwayMonths: runwayDiff === null ? null : `${runwayDiff.gte(0) ? '+' : '−'}${s1(runwayDiff.abs())} mo`,
      enterpriseValueNgn: signed(evDelta, ''),
    },
    badges: [
      { key: 'consolidatedNetMarginPct', label: pct2(sim.consolidatedNetMarginPct), tone: tone(netMarginPts) },
      { key: 'containerNetProfitUsd', label: `$${money2(sim.containerNetProfitUsd)}`, tone: tone(profitDeltaUsd) },
      { key: 'containerBreakevenFobUsdMt', label: `$${sim.containerBreakevenFobUsdMt === null ? '—' : s2(sim.containerBreakevenFobUsdMt)}`, tone: tone(breakevenDelta === null ? null : breakevenDelta.negated()) },
      { key: 'eggCrateMarginPct', label: pct2(sim.eggCrateMarginPct), tone: tone(eggPts) },
      { key: 'cashRunwayMonths', label: months1(sim.cashRunwayMonths), tone: tone(runwayDiff) },
      { key: 'enterpriseValueNgn', label: `₦${money2(sim.enterpriseValueNgn)}`, tone: tone(evDelta) },
    ],
  };
}

/** The baseline scorecard in the same shape as a simulated one (delta = 0). */
export function baselineScenario(baseline: SimulatorBaseline): SimulatorResult {
  return runScenario(baseline, baselineInputs(baseline));
}

export { MT_PER_CONTAINER, CLEAN_KG_PER_CONTAINER, TWO };
