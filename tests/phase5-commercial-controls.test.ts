import { describe, expect, it } from 'vitest';
import { contractTotal, paymentState, receiptsInPoCurrency } from '../src/services/commercial-controls';
import { customerPaymentSchema, dispatchSchema, purchaseOrderSchema } from '../src/schemas';
import { Decimal } from '../src/lib/money';

const id = 'af6c55a5-cbb2-4c74-9835-2b8a533742c4';
describe('Phase 5 commercial controls', () => {
  it('calculates contract totals and rounds only the final result', () => {
    expect(contractTotal('22000.000', '1.2345', '100.00').toFixed(2)).toBe('27259.00');
    expect(contractTotal('0.001', '5.0000', '0').toFixed(2)).toBe('0.01');
  });
  it('converts legacy cross-currency receipts in the correct direction', () => {
    expect(receiptsInPoCurrency([{ amount: '160000', currency: 'NGN', fxRateAtReceipt: '1600' }], 'USD').toFixed(2)).toBe('100.00');
    expect(receiptsInPoCurrency([{ amount: '100', currency: 'USD', fxRateAtReceipt: '1600' }], 'NGN').toFixed(2)).toBe('160000.00');
    expect(() => receiptsInPoCurrency([{ amount: '1', currency: 'USD', fxRateAtReceipt: '0' }], 'NGN')).toThrow('INVALID_HISTORICAL_FX_RATE');
  });
  it('classifies receipt state', () => {
    const total = new Decimal('10');
    expect(paymentState(new Decimal('0'), total)).toBe('UNPAID');
    expect(paymentState(new Decimal('9.99'), total)).toBe('PARTIALLY_PAID');
    expect(paymentState(new Decimal('10'), total)).toBe('PAID');
  });
  it('requires a real PO id and exact quantity precision for dispatch', () => {
    const data = { productId:id, customerId:id, purchaseOrderId:'', qtyKg:'1.000', bagsCount:'1', batchNo:'b', waybillNo:'w', truckNo:'t', agentName:'a', agentPhone:'a', driverName:'d', driverPhone:'d', dispatchDate:'2026-12-14' };
    expect(dispatchSchema.safeParse(data).success).toBe(false);
    expect(dispatchSchema.safeParse({ ...data, purchaseOrderId:id, qtyKg:'1.0001' }).success).toBe(false);
    expect(dispatchSchema.safeParse({ ...data, purchaseOrderId:id }).success).toBe(true);
  });
  it('rejects prices, weights and receipts beyond DB precision before rounding', () => {
    const po = { poNumber:'TEST-01', poDate:'2026-12-14', customerId:id, productId:id, qtyKg:'1.0001', unitPrice:'1.00', currency:'USD', freightAmount:'0', incoterms:'FOB' };
    expect(purchaseOrderSchema.safeParse(po).success).toBe(false);
    const receipt = { purchaseOrderId:id, bankAccountId:id, amount:'1.001', currency:'USD', fxRateAtReceipt:'1600.0000', receiptDate:'2026-12-14' };
    expect(customerPaymentSchema.safeParse(receipt).success).toBe(false);
  });
});
