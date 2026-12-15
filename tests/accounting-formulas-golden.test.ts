import { describe, expect, it } from 'vitest';
import { Decimal } from '@/lib/money';
import { contractTotal, receiptsInPoCurrency } from '@/services/commercial-controls';
import { computeReceivables, computeCorporatePayables } from '@/services/receivables-payables-engine';

describe('golden ledger: audited formula slice', () => {
  it('rounds the rate and each contract component at the defined boundaries', () => {
    // subtotal 1.005 -> 1.01; freight 0.005 -> 0.01; total 1.02.
    expect(contractTotal('1', '1.0050', '0.005').toFixed(2)).toBe('1.02');
    expect(contractTotal('10000', '1.23456', '0').toFixed(2)).toBe('12346.00');
  });
  it('uses the same exact receipt conversion for controls and receivables', () => {
    const payments = [{ amount: '240000.00', currency: 'NGN' as const, fxRateAtReceipt: '1600.0000' }];
    const result = computeReceivables([{ id: 'p', poNumber: 'PO-1', poDate: new Date('2026-01-01T00:00:00Z'), currency: 'USD', totalAmount: '1000.00', status: 'APPROVED', payments }], new Date('2026-06-30T00:00:00Z'), new Decimal('1500'));
    expect(receiptsInPoCurrency(payments, 'USD').toFixed(2)).toBe('150.00');
    expect(result.openReceivables[0]?.outstandingInPoCurrency.toFixed(2)).toBe('850.00');
    expect(result.totalNgn.toFixed(2)).toBe('1275000.00');
    expect(result.aging.reduce((sum, row) => sum.plus(row.amountNgn), new Decimal(0)).toFixed(2)).toBe('1275000.00');
  });
  it('fails closed for missing or nonpositive FX on cross-currency receipts', () => {
    const row = { id: 'p', poNumber: 'PO-1', poDate: new Date('2026-01-01T00:00:00Z'), currency: 'USD' as const, totalAmount: '1000.00', status: 'APPROVED' as const, payments: [{ amount: '240000', currency: 'NGN' as const, fxRateAtReceipt: '0' }] };
    expect(() => computeReceivables([row], new Date('2026-06-30T00:00:00Z'), new Decimal('1500'))).toThrow('INVALID_HISTORICAL_FX_RATE');
  });
  it('does not subtract settlements dated after the reporting cutoff', () => {
    const payable = { id: 'a', payableRef: 'PAY-1', creditorName: 'Creditor', principalNgn: '1000.00', markupNgn: '100.00', dueDate: null, status: 'SETTLED' as const, settlements: [{ amountNgn: '1100.00', settlementDate: new Date('2026-07-15T00:00:00Z') }] };
    expect(computeCorporatePayables([payable], new Date('2026-06-30T00:00:00Z')).totalOutstandingNgn.toFixed(2)).toBe('1100.00');
  });
});
