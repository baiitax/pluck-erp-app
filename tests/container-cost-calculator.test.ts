import { describe, expect, it } from 'vitest';
import { calculateContainerCost, type CostInputs } from '@/lib/container-cost-calculator';
const base: CostInputs = { containers: '2', mtPerContainer: '10', bagKg: '25', yieldPct: '80', wastePct: '10', rawPrice: '100', wasteNrv: '20', fx: '1000', targetUsdMt: '200', financePct: '10', expenses: [
  { id: 'a', name: 'Cleaning', amount: '50', currency: 'NGN', basis: 'PER_MT' },
  { id: 'b', name: 'Bags', amount: '2', currency: 'NGN', basis: 'PER_BAG' },
  { id: 'c', name: 'Freight', amount: '1', currency: 'USD', basis: 'PER_CONTAINER' },
  { id: 'd', name: 'Handling', amount: '100', currency: 'NGN', basis: 'PER_SHIPMENT' },
] };
describe('shipment scenario calculator', () => {
  it('calculates mass, all expense bases, finance and margin using exact decimals', () => {
    const r = calculateContainerCost(base);
    expect(r).toMatchObject({ cleanKg: '20000.000', bags: '800', rawKg: '25000.000', wasteKg: '2500.000', rawCost: '2500000.00', wasteCredit: '50000.00', netMaterial: '2450000.00', expenseTotal: '4700.00', financeCost: '245470.00', totalNgn: '2700170.00', breakevenUsdMt: '135.01', revenueNgn: '4000000.00', profitNgn: '1299830.00', marginPct: '32.50' });
    expect(r.expenseLines.map(x => x.amountNgn)).toEqual(['1000.00', '1600.00', '2000.00', '100.00']);
  });
  it('rounds up partial bags and preserves kobo', () => {
    const r = calculateContainerCost({ ...base, containers: '1', mtPerContainer: '0.026', bagKg: '25', yieldPct: '100', wastePct: '', rawPrice: '0.1', wasteNrv: '', financePct: '', targetUsdMt: '', expenses: [{ id: '1', name: 'Bags', amount: '0.01', basis: 'PER_BAG', currency: 'NGN' }] });
    expect(r.bags).toBe('2'); expect(r.totalNgn).toBe('2.62'); expect(r.marginPct).toBeNull();
  });
  it('fails closed for missing FX, impossible yields and excessive waste credits', () => {
    expect(() => calculateContainerCost({ ...base, fx: '' })).toThrow(/FX/);
    expect(() => calculateContainerCost({ ...base, yieldPct: '0' })).toThrow(/yield/);
    expect(() => calculateContainerCost({ ...base, yieldPct: '90', wastePct: '20' })).toThrow(/cannot exceed/);
    expect(() => calculateContainerCost({ ...base, wasteNrv: '10000' })).toThrow(/exceeds raw/);
    expect(() => calculateContainerCost({ ...base, expenses: [{ ...base.expenses[0]!, amount: '-1' }] })).toThrow(/non-negative/);
  });
});
