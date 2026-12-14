import { describe, expect, it } from 'vitest';
import { csvCell, isExportDataset, toCsv } from '../database-export-format';

describe('database export formatting', () => {
  it('restricts dataset names to a fixed list', () => {
    expect(isExportDataset('products')).toBe(true);
    expect(isExportDataset('users')).toBe(false);
    expect(isExportDataset('__proto__')).toBe(false);
  });
  it('quotes CSV cells and neutralizes spreadsheet formulas', () => {
    expect(csvCell('hello, "world"')).toBe('"hello, ""world"""');
    expect(csvCell('=1+2')).toBe('"\'=1+2"');
    expect(csvCell('  @SUM(A1)')).toBe('"\'  @SUM(A1)"');
    expect(csvCell('\tfoo')).toBe('"\'\tfoo"');
  });
  it('preserves decimal strings and writes deterministic column order', () => {
    expect(toCsv([{ amount: '9999999999999999.99', name: 'x' }])).toBe('"amount","name"\r\n"9999999999999999.99","x"\r\n');
    expect(toCsv([])).toBe('');
  });
});
