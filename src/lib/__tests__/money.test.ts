import { describe, expect, it } from 'vitest';
import {
  Decimal,
  assertPositiveRate,
  kgFormat,
  kgToMt,
  lineTotal,
  money,
  moneyCompact,
  moneyNGN,
  moneyUSD,
  ngnToUsd,
  pct,
  toDecimal,
  toKgString,
  toMoneyString,
  usdToNgn,
  yieldPct,
} from '../money';

describe('toDecimal', () => {
  it('coerces strings, numbers, bigint and nullish safely', () => {
    expect(toDecimal('1234.567').toFixed(3)).toBe('1234.567');
    expect(toDecimal(null).toNumber()).toBe(0);
    expect(toDecimal(undefined).toNumber()).toBe(0);
    expect(toDecimal(0n).toNumber()).toBe(0);
    expect(toDecimal(NaN).toNumber()).toBe(0);
    expect(toDecimal(Infinity, '5').toNumber()).toBe(5);
  });

  it('throws on malformed numeric strings instead of silently zeroing', () => {
    expect(() => toDecimal('12,500')).toThrow(/Cannot coerce/);
    expect(() => toDecimal('12.5.3')).toThrow(/Cannot coerce/);
  });
});

describe('money rounding (ROUND_HALF_UP, no IEEE drift)', () => {
  it('0.1 + 0.2 is exactly 0.30', () => {
    const total = toDecimal('0.1').plus(toDecimal('0.2'));
    expect(money(total).toFixed(2)).toBe('0.30');
  });

  it('rounds half up at the kobo', () => {
    expect(money('0.005').toFixed(2)).toBe('0.01');
    expect(money('1.005').toFixed(2)).toBe('1.01');
    expect(money('2.675').toFixed(2)).toBe('2.68');
    expect(money('-0.005').toFixed(2)).toBe('-0.01');
  });

  it('formats NGN with separators and symbol', () => {
    expect(moneyNGN('1234567.894')).toBe('NGN 1,234,567.89');
    expect(moneyNGN('1234567.894', { code: false })).toBe('₦1,234,567.89');
    expect(moneyNGN('-45000')).toBe('NGN -45,000.00');
  });

  it('formats USD with separators and code', () => {
    expect(moneyUSD('12500.5')).toBe('USD 12,500.50');
    expect(moneyUSD('12500.5', { code: false })).toBe('$12,500.50');
  });

  it('compact notation', () => {
    expect(moneyCompact('1234567890')).toBe('NGN 1.23B');
    expect(moneyCompact('12500000')).toBe('NGN 12.50M');
    expect(moneyCompact('845000')).toBe('NGN 845.00K');
    expect(moneyCompact('950')).toBe('NGN 950.00');
    expect(moneyCompact('-2500000', 'USD')).toBe('-USD 2.50M');
  });
});

describe('FX conversion', () => {
  it('converts USD to NGN at an explicit rate', () => {
    expect(usdToNgn('12500.00', '1600.0000').toFixed(2)).toBe('20000000.00');
  });
  it('converts NGN to USD half-up', () => {
    expect(ngnToUsd('100', '1600').toFixed(2)).toBe('0.06');
  });
  it('rejects non-positive rates', () => {
    expect(() => usdToNgn(100, 0)).toThrow(/non-positive FX rate/);
    expect(() => assertPositiveRate('-1')).toThrow(/greater than zero/);
  });
});

describe('weights (canonical KG)', () => {
  it('formats kg to 3dp', () => {
    expect(kgFormat('12500')).toBe('12,500.000 kg');
    expect(kgFormat('12499.9996')).toBe('12,500.000 kg');
    expect(kgFormat('-12.5')).toBe('-12.500 kg');
    expect(kgFormat('12500', { unit: '' })).toBe('12,500.000');
  });
  it('converts to metric tonnes', () => {
    expect(kgToMt('24500').toFixed(3)).toBe('24.500');
  });
  it('serialises as strings', () => {
    expect(toKgString('12.3456')).toBe('12.346');
    expect(toMoneyString('10.005')).toBe('10.01');
  });
});

describe('percentages', () => {
  it('computes yield', () => {
    expect(yieldPct('8000', '6240', 2)).toBe('78.00%');
    expect(yieldPct('0', '6240')).toBe('0.00%');
  });
  it('supports signed variance', () => {
    expect(pct('120', '100', 1, { sign: true })).toBe('+120.0%');
    expect(pct('-5', '100', 1, { sign: true })).toBe('-5.0%');
  });
});

describe('line totals', () => {
  it('multiplies qty x price with money rounding', () => {
    const t = lineTotal('12500.125', '1234.5678');
    expect(t.toFixed(2)).toBe('15432251.82');
    expect(t).toBeInstanceOf(Decimal);
  });
});
