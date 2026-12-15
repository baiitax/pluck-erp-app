import Decimal from 'decimal.js';

// Isolate scenario precision from global ERP configuration.
const CalcDecimal = Decimal.clone({ precision: 34, rounding: Decimal.ROUND_HALF_UP });
const money = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const kg = (value: Decimal) => value.toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
const rate = (value: Decimal) => value.toDecimalPlaces(4, Decimal.ROUND_HALF_UP);

export type ExpenseBasis = 'PER_SHIPMENT' | 'PER_CONTAINER' | 'PER_MT' | 'PER_BAG';
export type ExpenseLine = { id: string; name: string; amount: string; basis: ExpenseBasis; currency: 'NGN' | 'USD' };
export type CostInputs = { containers: string; mtPerContainer: string; bagKg: string; yieldPct: string; wastePct: string; rawPrice: string; wasteNrv: string; fx: string; targetUsdMt: string; financePct: string; expenses: ExpenseLine[] };
export type CostResult = { cleanKg: string; bags: string; rawKg: string; wasteKg: string; rawCost: string; wasteCredit: string; netMaterial: string; expenseLines: Array<{ id: string; name: string; amountNgn: string }>; expenseTotal: string; financeCost: string; totalNgn: string; costNgnKg: string; breakevenUsdMt: string; revenueNgn: string | null; profitNgn: string | null; marginPct: string | null };

/** Scenario estimates only. Expense lines are deliberately explicit: no
 * unallocated historical expenses or assumed template units are added. */
export function calculateContainerCost(input: CostInputs): CostResult {
  const parse = (value: string, label: string, optional = false): Decimal => {
    if (optional && value.trim() === '') return new CalcDecimal(0);
    if (!/^\d{1,14}(?:\.\d{1,6})?$/.test(value.trim())) throw new Error(`${label}: enter a non-negative number (up to six decimal places).`);
    return new CalcDecimal(value.trim());
  };
  const containers = parse(input.containers, 'Containers');
  const mt = parse(input.mtPerContainer, 'Clean MT per container');
  const bag = parse(input.bagKg, 'Bag size');
  const yieldPct = parse(input.yieldPct, 'Clean yield');
  const wastePct = parse(input.wastePct, 'Waste recovery', true);
  const rawPrice = parse(input.rawPrice, 'Raw price');
  const nrv = parse(input.wasteNrv, 'Waste value', true);
  const fx = parse(input.fx, 'FX rate');
  const financePct = parse(input.financePct, 'Finance percentage', true);
  if (!containers.isInteger() || containers.lt(1) || containers.gt(10000)) throw new Error('Containers must be a whole number between 1 and 10,000.');
  if (mt.lte(0) || bag.lte(0) || fx.lte(0) || yieldPct.lte(0) || yieldPct.gt(100)) throw new Error('Tonnage, bag size and FX must be positive; yield must be greater than 0 and at most 100%.');
  if (wastePct.gt(100) || yieldPct.plus(wastePct).gt(100)) throw new Error('Clean yield plus recovered waste cannot exceed 100% of raw input.');
  if (financePct.gt(100)) throw new Error('Finance percentage cannot exceed 100%.');
  const cleanKg = kg(containers.times(mt).times(1000));
  const bags = cleanKg.div(bag).ceil();
  const rawKg = kg(cleanKg.times(100).div(yieldPct));
  const wasteKg = kg(rawKg.times(wastePct).div(100));
  const rawCost = money(rawKg.times(rawPrice));
  const wasteCredit = money(wasteKg.times(nrv));
  if (wasteCredit.gt(rawCost)) throw new Error('Waste credit exceeds raw material cost. Review the assumptions; the model will not silently cap this value.');
  const lines = input.expenses.map((line, index) => {
    const amount = parse(line.amount, `Expense ${index + 1}`, true);
    if (amount.gt(0) && !line.name.trim()) throw new Error(`Expense ${index + 1}: enter a name.`);
    const factor = line.basis === 'PER_CONTAINER' ? containers : line.basis === 'PER_MT' ? cleanKg.div(1000) : line.basis === 'PER_BAG' ? bags : new CalcDecimal(1);
    const ngn = money(amount.times(factor).times(line.currency === 'USD' ? fx : 1));
    return { id: line.id, name: line.name.trim() || 'Unnamed expense', amountNgn: ngn.toFixed(2) };
  });
  const expenses = lines.reduce((sum, line) => sum.plus(line.amountNgn), new CalcDecimal(0));
  const netMaterial = rawCost.minus(wasteCredit);
  const subtotal = netMaterial.plus(expenses);
  const financeCost = money(subtotal.times(financePct).div(100));
  const total = money(subtotal.plus(financeCost));
  const target = input.targetUsdMt.trim() ? parse(input.targetUsdMt, 'Target price') : null;
  const revenue = target === null ? null : money(target.times(cleanKg.div(1000)).times(fx));
  const profit = revenue === null ? null : money(revenue.minus(total));
  const margin = revenue && revenue.gt(0) && profit ? profit.div(revenue).times(100).toFixed(2) : null;
  return { cleanKg: cleanKg.toFixed(3), bags: bags.toFixed(0), rawKg: rawKg.toFixed(3), wasteKg: wasteKg.toFixed(3), rawCost: rawCost.toFixed(2), wasteCredit: wasteCredit.toFixed(2), netMaterial: netMaterial.toFixed(2), expenseLines: lines, expenseTotal: expenses.toFixed(2), financeCost: financeCost.toFixed(2), totalNgn: total.toFixed(2), costNgnKg: rate(total.div(cleanKg)).toFixed(4), breakevenUsdMt: money(total.div(fx).div(cleanKg).times(1000)).toFixed(2), revenueNgn: revenue?.toFixed(2) ?? null, profitNgn: profit?.toFixed(2) ?? null, marginPct: margin };
}
