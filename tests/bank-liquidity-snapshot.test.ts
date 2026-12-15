import { describe, expect, it } from 'vitest';
import { bankLiquiditySnapshot } from '@/lib/bank-liquidity-snapshot';

describe('bank liquidity checkpoints', () => {
  it('uses decimal arithmetic for large and fractional values', () => {
    const result = bankLiquiditySnapshot([
      { currency: 'NGN', closingBalance: '9007199254740993.11' },
      { currency: 'NGN', closingBalance: '0.12' },
      { currency: 'USD', closingBalance: '10.11' },
    ], '1500.1234');
    expect(result.ngn?.toFixed(2)).toBe('9007199254740993.23');
    expect(result.convertedUsd?.toFixed(2)).toBe('15166.25');
    expect(result.totalNgn?.toFixed(2)).toBe('9007199254756159.48');
  });
  it('does not treat an unrecorded closing as zero', () => {
    const result = bankLiquiditySnapshot([{ currency: 'NGN', closingBalance: null }], null);
    expect(result.ngn).toBeNull();
    expect(result.totalNgn).toBeNull();
  });
  it('requires a positive FX rate for a nonzero USD total', () => {
    for (const fx of [null, '0', '-1']) {
      const result = bankLiquiditySnapshot([{ currency: 'USD', closingBalance: '1.00' }], fx);
      expect(result.totalNgn).toBeNull();
    }
    expect(bankLiquiditySnapshot([{ currency: 'USD', closingBalance: '0' }], null).totalNgn?.toFixed(2)).toBe('0.00');
  });
});
