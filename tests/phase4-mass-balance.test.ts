import { describe, expect, it } from 'vitest';
import { cleaningLogSchema } from '../src/schemas';

const base = {
  productId: 'af6c55a5-cbb2-4c74-9835-2b8a533742c4', productionDate: '2026-12-14',
  rawUsedKg: '100.000', cleanOutputKg: '80.000', redGumKg: '10.000',
  dangerKg: '10.000', stoneGumKg: '0', tsakiKg: '0', dustKg: '0',
  grade3Kg: '0', powderKg: '0', grade2SpecialKg: '0',
};
describe('physical mass balance', () => {
  it('accepts equality and loss', () => {
    expect(cleaningLogSchema.safeParse(base).success).toBe(true);
    expect(cleaningLogSchema.safeParse({ ...base, dangerKg: '9.999' }).success).toBe(true);
  });
  it('rejects a one-gram excess and identifies it', () => {
    const result = cleaningLogSchema.safeParse({ ...base, dangerKg: '10.001' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.some(i => i.message.includes('MASS_BALANCE_EXCEEDED'))).toBe(true);
  });
  it('rejects negative, over-precision and malformed values without throwing', () => {
    for (const v of ['-1', '1.0001', 'abc', '1000000000000'])
      expect(cleaningLogSchema.safeParse({ ...base, dustKg: v }).success).toBe(false);
  });
  it('does not trust a client supplied unseen loss', () => {
    const result = cleaningLogSchema.parse({ ...base, unseenLossKg: '999' });
    expect('unseenLossKg' in result).toBe(false);
  });
});
