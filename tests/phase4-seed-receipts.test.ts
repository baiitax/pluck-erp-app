import { describe, expect, it } from 'vitest';
import { boundedSeedFollowup } from '../src/services/seed-receipts';
import { contractTotal } from '../src/services/commercial-controls';

describe('synthetic receipt seed safety', () => {
  it('never adds a second receipt to a paid invoice', () => {
    expect(boundedSeedFollowup('112867.36', '112867.36', '48189.24').toFixed(2)).toBe('0.00');
  });
  it('caps a rounded follow-up at the remaining invoice balance', () => {
    expect(boundedSeedFollowup('100.00', '69.99', '45.00').toFixed(2)).toBe('30.01');
    expect(boundedSeedFollowup('100.00', '69.99', '10.00').toFixed(2)).toBe('10.00');
  });
  it('calculates contract totals from stored prices and freight', () => {
    expect(contractTotal('23000.000', '3.6375', '29204.00').toFixed(2)).toBe('112866.50');
  });
});
