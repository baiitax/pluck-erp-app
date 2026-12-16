import { describe, expect, it } from 'vitest';

import {
  BAG_TARE_KG,
  EXPORT_TERMS,
  consignmentDescription,
  dateCompact,
  dateLong,
  gradeLabel,
} from '@/lib/documents/export-sheet';

describe('export sheet formatting', () => {
  it('writes grades the way the trade does', () => {
    expect(gradeLabel('GR_I')).toBe('GR-I');
    expect(gradeLabel('GR_II')).toBe('GR-II');
    expect(gradeLabel('GR_II_SPECIAL')).toBe('GR-II Special');
    expect(gradeLabel('PP')).toBe('PP');
  });

  it('builds the consignment line from the grade', () => {
    expect(consignmentDescription('GR_I')).toBe('NIGERIAN GR-I');
    expect(consignmentDescription('GR_II_SPECIAL')).toBe('NIGERIAN GR-II Special');
  });

  it('formats dates in the two document styles', () => {
    const d = new Date('2026-04-01T00:00:00Z');
    expect(dateCompact(d)).toBe('01 Apr, 2026');
    expect(dateLong(d)).toBe('01 April, 2026');
  });

  it('pads single-digit days', () => {
    expect(dateCompact(new Date('2026-01-05T00:00:00Z'))).toBe('05 Jan, 2026');
    expect(dateLong(new Date('2026-01-05T00:00:00Z'))).toBe('05 January, 2026');
  });

  it('keeps the bag tare and the standard terms as named constants', () => {
    expect(BAG_TARE_KG).toBe(0.12);
    expect(EXPORT_TERMS.length).toBe(4);
    expect(EXPORT_TERMS[0]).toMatch(/^Payment Terms: 100% against scan of shipping documents\.$/);
  });

  it('derives the 44.211 MT gross weight the sample shows from the tare', () => {
    // 44,000 kg net + 1,760 bags × 0.12 kg = 44,211.20 kg = 44.211 MT
    const net = 44000;
    const bags = 1760;
    const gross = net + bags * BAG_TARE_KG;
    expect(gross).toBe(44211.2);
    expect((gross / 1000).toFixed(3)).toBe('44.211');
  });
});
