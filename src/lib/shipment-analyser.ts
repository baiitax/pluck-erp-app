/**
 * ============================================================================
 *  SHIPMENT ANALYSER — the cost calculator's arithmetic
 *  ---------------------------------------------------------------------------
 *  Answers the only two questions an exporter asks before buying gum:
 *
 *      1. At this export price, what is the most I can pay per ton of raw gum
 *         and still keep my profit target?   → MAXIMUM SAFE BUY PRICE
 *      2. At the price I am actually paying, what do I make — or lose?
 *
 *  The chain, per container:
 *
 *      clean kg      = bags per container × kg per bag
 *      raw kg        = clean kg ÷ clean yield
 *      variable cost = Σ(per-bag rates) × bags per container
 *      fixed cost    = Σ(per-container rates)
 *      overhead      = containers × (fixed + variable)
 *      material      = raw kg × buying price      less  waste kg × waste NRV
 *      finance       = (material + overhead) × finance %
 *      investment    = material − waste credit + overhead + finance
 *      revenue       = clean tons × export USD/t × FX
 *      profit        = revenue − investment
 *
 *  Solving `revenue = investment × (1 + target)` for the buying price gives the
 *  maximum safe buy price. With no yield loss, no waste credit and no finance
 *  cost this reduces exactly to the legacy calculator's rule
 *  (export ₦/t ÷ (1 + target) − overhead per ton), which is why the numbers on
 *  the old screen still reconcile to the kobo.
 *
 *  Pure: no I/O, no Prisma, safe to run in the browser so every keystroke
 *  recalculates without a round trip.
 * ============================================================================
 */

import { Decimal } from '@/lib/money';

const D = Decimal;
const money = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const num = (v: Decimal) => v.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);

export type RateBasis = 'PER_BAG' | 'PER_CONTAINER';

export interface RateLine {
  key: string;
  label: string;
  basis: RateBasis;
}

/**
 * The eleven overhead lines of the legacy cost calculator, in its order, with
 * the basis each one is charged on: six move with the bag count, five are per
 * container. Provenance: `legacy_mysql_archive.cost_calculator` — the per-bag
 * rates × 27 bags + the per-container rates reproduce the old screen's
 * ₦3,315,510 total for GR-II exactly.
 */
export const RATE_LINES: readonly RateLine[] = [
  { key: 'cleaning', label: 'Cleaning', basis: 'PER_BAG' },
  { key: 'grading', label: 'Grading', basis: 'PER_BAG' },
  { key: 'sack', label: 'Sack', basis: 'PER_BAG' },
  { key: 'innerBag', label: 'Inner bag', basis: 'PER_BAG' },
  { key: 'transport', label: 'Transport', basis: 'PER_CONTAINER' },
  { key: 'supervisor', label: 'Supervisor', basis: 'PER_CONTAINER' },
  { key: 'loading', label: 'Loading', basis: 'PER_BAG' },
  { key: 'exportCharges', label: 'Export charges', basis: 'PER_CONTAINER' },
  { key: 'carriageInward', label: 'Carriage inward', basis: 'PER_BAG' },
  { key: 'escort', label: 'Escort', basis: 'PER_CONTAINER' },
  { key: 'miscellaneous', label: 'Miscellaneous', basis: 'PER_CONTAINER' },
] as const;

export type RateKey = (typeof RATE_LINES)[number]['key'];

/** Legacy rate card, NGN, per bag or per container as the line basis says. */
export const RATE_CARD: Record<string, { label: string; rates: Record<RateKey, string> }> = {
  'Plck-Prd-0001': {
    label: 'GR-I',
    rates: {
      cleaning: '18000', grading: '2800', sack: '4050', innerBag: '1460', transport: '1200000',
      supervisor: '183500', loading: '920', exportCharges: '767650', carriageInward: '12500',
      escort: '60000', miscellaneous: '118800',
    },
  },
  'Plck-Prd-0002': {
    label: 'GR-II',
    rates: {
      cleaning: '18000', grading: '2200', sack: '3600', innerBag: '1460', transport: '1200000',
      supervisor: '183500', loading: '920', exportCharges: '767650', carriageInward: '12500',
      escort: '0', miscellaneous: '120000',
    },
  },
  'Plck-Prd-0003': {
    label: 'PP',
    rates: {
      cleaning: '18000', grading: '2200', sack: '3600', innerBag: '1460', transport: '1200000',
      supervisor: '183500', loading: '920', exportCharges: '767650', carriageInward: '12500',
      escort: '0', miscellaneous: '120000',
    },
  },
  'Plck-Prd-0004': {
    label: 'GR-II Special',
    rates: {
      cleaning: '18000', grading: '2200', sack: '97000', innerBag: '1460', transport: '1200000',
      supervisor: '183500', loading: '920', exportCharges: '767650', carriageInward: '12500',
      escort: '0', miscellaneous: '120000',
    },
  },
};

export interface AnalyserInput {
  productId: string;
  buyingPriceNgnPerTon: string;
  exportPriceUsdPerTon: string;
  profitTargetPct: string;
  fxNgnPerUsd: string;
  containers: string;
  bagsPerContainer: string;
  bagKg: string;
  cleanYieldPct: string;
  wasteRecoveryPct: string;
  wasteNrvNgnPerKg: string;
  financePct: string;
  rates: Record<string, string>;
}

export interface AnalyserLine {
  key: RateKey;
  label: string;
  basis: RateBasis;
  rateNgn: Decimal;
  /** Amount this line adds to one container. */
  perContainerNgn: Decimal;
  totalNgn: Decimal;
  sharePct: string;
}

export type Verdict = 'OVERPAYING' | 'SAFE' | 'AT_LIMIT' | 'NO_PRICE';

export interface AnalyserResult {
  ok: true;
  lines: AnalyserLine[];
  containers: Decimal;
  bagsPerContainer: Decimal;
  bagsTotal: Decimal;
  cleanKgPerContainer: Decimal;
  cleanKgTotal: Decimal;
  cleanTonsTotal: Decimal;
  rawKgTotal: Decimal;
  rawTonsTotal: Decimal;
  wasteKgTotal: Decimal;
  yieldPct: Decimal;
  /** Per-bag rates added up, × bags = one container's variable cost. */
  variablePerContainer: Decimal;
  fixedPerContainer: Decimal;
  overheadPerContainer: Decimal;
  overheadTotal: Decimal;
  rawMaterialTotal: Decimal;
  wasteCreditTotal: Decimal;
  netMaterialTotal: Decimal;
  financeTotal: Decimal;
  investmentTotal: Decimal;
  investmentPerContainer: Decimal;
  revenueTotal: Decimal;
  revenuePerContainer: Decimal;
  profitTotal: Decimal;
  profitPerContainer: Decimal;
  roiPct: string;
  marginPct: string;
  costNgnPerKg: Decimal;
  breakEvenUsdPerTon: Decimal;
  safeBuyPriceNgnPerTon: Decimal;
  buyingPriceNgnPerTon: Decimal;
  exportPriceUsdPerTon: Decimal;
  /** buying − safe. Positive means the buying price is above the safe one. */
  deltaNgnPerTon: Decimal;
  headroomPct: string;
  verdict: Verdict;
  targetPct: Decimal;
  sensitivity: Array<{ targetPct: string; safeBuyPriceNgnPerTon: Decimal }>;
  priceSensitivity: Array<{ changePct: string; profitTotalNgn: Decimal; roiPct: string }>;
}

export type AnalyserOutcome = AnalyserResult | { ok: false; error: string };

const parse = (value: string, label: string, optional = false): Decimal => {
  const raw = (value ?? '').toString().trim().replace(/,/g, '');
  if (optional && raw === '') return new D(0);
  if (!/^-?\d{1,15}(?:\.\d{1,6})?$/.test(raw)) throw new Error(`${label}: enter a number (up to six decimals).`);
  return new D(raw);
};

const nonNegative = (v: Decimal, label: string) => {
  if (v.lt(0)) throw new Error(`${label} cannot be negative.`);
  return v;
};

function safePriceFor(targetPct: Decimal, ctx: {
  revenueTotal: Decimal; rawKgTotal: Decimal; wasteCreditTotal: Decimal;
  overheadTotal: Decimal; financePct: Decimal;
}): Decimal {
  // revenue = investment × (1 + target%); investment = (material − credit + overhead) × (1 + finance%)
  // `targetPct` is a percentage, so it must be scaled before adding 1 — dividing
  // revenue by (target + 1) would divide by 21 for a 20% target.
  const investmentNeeded = ctx.revenueTotal.div(targetPct.div(100).plus(1));
  const subtotal = investmentNeeded.div(ctx.financePct.div(100).plus(1));
  const materialBudget = subtotal.plus(ctx.wasteCreditTotal).minus(ctx.overheadTotal);
  if (ctx.rawKgTotal.lte(0)) return new D(0);
  return moneyBudget(materialBudget.div(ctx.rawKgTotal).times(1000));
}

const moneyBudget = (v: Decimal) => v.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

export function analyseShipment(input: AnalyserInput): AnalyserOutcome {
  try {
    const buying = nonNegative(parse(input.buyingPriceNgnPerTon, 'Buying price', true), 'Buying price');
    const exportUsd = nonNegative(parse(input.exportPriceUsdPerTon, 'Export price', true), 'Export price');
    const target = nonNegative(parse(input.profitTargetPct, 'Profit target', true), 'Profit target');
    const fx = parse(input.fxNgnPerUsd, 'FX rate');
    const containers = parse(input.containers, 'Containers');
    const bagsPerContainer = parse(input.bagsPerContainer, 'Bags per container');
    const bagKg = parse(input.bagKg, 'Kg per bag');
    const yieldPct = parse(input.cleanYieldPct, 'Clean yield');
    const wastePct = nonNegative(parse(input.wasteRecoveryPct, 'Waste recovery', true), 'Waste recovery');
    const wasteNrv = nonNegative(parse(input.wasteNrvNgnPerKg, 'Waste value', true), 'Waste value');
    const financePct = nonNegative(parse(input.financePct, 'Finance cost', true), 'Finance cost');

    if (fx.lte(0)) throw new Error('FX rate must be greater than zero.');
    if (!containers.isInteger() || containers.lt(1)) throw new Error('Containers must be a whole number of at least 1.');
    if (bagsPerContainer.lte(0) || bagKg.lte(0)) throw new Error('Bags per container and kg per bag must be greater than zero.');
    if (yieldPct.lte(0) || yieldPct.gt(100)) throw new Error('Clean yield must be greater than 0 and at most 100%.');
    if (yieldPct.plus(wastePct).gt(100)) throw new Error('Clean yield plus waste recovery cannot exceed 100%.');
    if (target.gt(1000)) throw new Error('Profit target looks wrong — enter a percentage, not an amount.');
    if (financePct.gt(100)) throw new Error('Finance cost cannot exceed 100%.');

    const cleanKgPerContainer = bagsPerContainer.times(bagKg);
    const cleanKgTotal = cleanKgPerContainer.times(containers);
    if (cleanKgTotal.lte(0)) throw new Error('Clean tonnage must be greater than zero.');
    const cleanTonsTotal = cleanKgTotal.div(1000);
    const rawKgTotal = cleanKgTotal.times(100).div(yieldPct);
    const wasteKgTotal = rawKgTotal.times(wastePct).div(100);

    // Overhead: six per-bag lines move with the bag count, five are per container.
    const rawLines = RATE_LINES.map((line) => {
      const rateNgn = nonNegative(parse(input.rates[line.key] ?? '0', line.label, true), line.label);
      const perContainerNgn = line.basis === 'PER_BAG' ? rateNgn.times(bagsPerContainer) : rateNgn;
      return { ...line, rateNgn, perContainerNgn, totalNgn: perContainerNgn.times(containers) };
    });
    const overheadPerContainer = rawLines.reduce((acc, l) => acc.plus(l.perContainerNgn), new D(0));
    const overheadTotal = overheadPerContainer.times(containers);
    const lines: AnalyserLine[] = rawLines.map((l) => ({
      key: l.key as RateKey,
      label: l.label,
      basis: l.basis,
      rateNgn: l.rateNgn,
      perContainerNgn: money(l.perContainerNgn),
      totalNgn: money(l.totalNgn),
      sharePct: overheadPerContainer.isZero() ? '0.00' : l.perContainerNgn.div(overheadPerContainer).times(100).toDecimalPlaces(1).toFixed(1),
    }));

    const rawMaterialTotal = money(rawKgTotal.times(buying).div(1000));
    const wasteCreditTotal = money(wasteKgTotal.times(wasteNrv));
    const netMaterialTotal = rawMaterialTotal.minus(wasteCreditTotal);
    const financeTotal = money(netMaterialTotal.plus(overheadTotal).times(financePct).div(100));
    const investmentTotal = money(rawMaterialTotal.minus(wasteCreditTotal).plus(overheadTotal).plus(financeTotal));
    const investmentPerContainer = money(investmentTotal.div(containers));

    const revenueTotal = money(cleanTonsTotal.times(exportUsd).times(fx));
    const revenuePerContainer = money(revenueTotal.div(containers));
    const profitTotal = money(revenueTotal.minus(investmentTotal));
    const profitPerContainer = money(profitTotal.div(containers));
    const roiPct = investmentTotal.isZero() ? '0.00' : profitTotal.div(investmentTotal).times(100).toDecimalPlaces(2).toFixed(2);
    const marginPct = revenueTotal.isZero() ? '0.00' : profitTotal.div(revenueTotal).times(100).toDecimalPlaces(2).toFixed(2);
    const costNgnPerKg = money(investmentTotal.div(cleanKgTotal));
    const breakEvenUsdPerTon = money(investmentTotal.div(fx).div(cleanTonsTotal).times(1000));

    const ctx = { revenueTotal, rawKgTotal, wasteCreditTotal, overheadTotal, financePct };
    const safeBuyPriceNgnPerTon = revenueTotal.gt(0) ? safePriceFor(target, ctx) : new D(0).minus(overheadTotal.div(rawKgTotal.div(1000))).minus(0);
    // With no revenue the only honest safe price is one that spends nothing on
    // material: it equals the negative of what the overhead costs per raw ton.
    const delta = buying.minus(safeBuyPriceNgnPerTon);
    const headroomPct = safeBuyPriceNgnPerTon.isZero()
      ? '0.00'
      : buying.minus(safeBuyPriceNgnPerTon).div(safeBuyPriceNgnPerTon.abs()).times(100).toDecimalPlaces(2).toFixed(2);

    let verdict: Verdict = 'SAFE';
    if (exportUsd.isZero() || revenueTotal.isZero()) verdict = 'OVERPAYING';
    else if (delta.gt(0)) verdict = 'OVERPAYING';
    else if (delta.abs().div(safeBuyPriceNgnPerTon.abs().plus(1)).times(100).lt(2)) verdict = 'AT_LIMIT';

    const sensitivity = ['10', '15', '20', '25', '30'].map((t) => ({
      targetPct: t,
      safeBuyPriceNgnPerTon: revenueTotal.gt(0) ? safePriceFor(new D(t), ctx) : safeBuyPriceNgnPerTon,
    }));

    const priceSensitivity = ['-10', '-5', '0', '5', '10'].map((change) => {
      const factor = new D(1).plus(new D(change).div(100));
      const material = money(rawKgTotal.times(buying.times(factor)).div(1000));
      const netMat = material.minus(wasteCreditTotal);
      const fin = money(netMat.plus(overheadTotal).times(financePct).div(100));
      const inv = money(material.minus(wasteCreditTotal).plus(overheadTotal).plus(fin));
      const p = money(revenueTotal.minus(inv));
      return {
        changePct: change,
        profitTotalNgn: p,
        roiPct: inv.isZero() ? '0.00' : p.div(inv).times(100).toDecimalPlaces(2).toFixed(2),
      };
    });

    return {
      ok: true,
      lines,
      containers,
      bagsPerContainer,
      bagsTotal: bagsPerContainer.times(containers),
      cleanKgPerContainer: num(cleanKgPerContainer),
      cleanKgTotal: num(cleanKgTotal),
      cleanTonsTotal: num(cleanTonsTotal),
      rawKgTotal: num(rawKgTotal),
      rawTonsTotal: num(rawKgTotal.div(1000)),
      wasteKgTotal: num(wasteKgTotal),
      yieldPct,
      variablePerContainer: money(rawLines.filter((l) => l.basis === 'PER_BAG').reduce((a, l) => a.plus(l.perContainerNgn), new D(0))),
      fixedPerContainer: money(rawLines.filter((l) => l.basis === 'PER_CONTAINER').reduce((a, l) => a.plus(l.perContainerNgn), new D(0))),
      overheadPerContainer: money(overheadPerContainer),
      overheadTotal: money(overheadTotal),
      rawMaterialTotal,
      wasteCreditTotal,
      netMaterialTotal,
      financeTotal,
      investmentTotal,
      investmentPerContainer,
      revenueTotal,
      revenuePerContainer,
      profitTotal,
      profitPerContainer,
      roiPct,
      marginPct,
      costNgnPerKg,
      breakEvenUsdPerTon,
      safeBuyPriceNgnPerTon,
      buyingPriceNgnPerTon: buying,
      exportPriceUsdPerTon: exportUsd,
      deltaNgnPerTon: money(delta),
      headroomPct,
      verdict,
      targetPct: target,
      sensitivity,
      priceSensitivity,
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
