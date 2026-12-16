import { describe, expect, it } from 'vitest';

import { inventoryClosingNote } from '@/lib/inventory-close-note';

const base = {
  totalNgn: '0.00',
  countOnReportingDate: 10,
  netKgOnReportingDate: '-32916.700',
  reportingDateLabel: '31 Oct 2026',
};

describe('inventory closing note', () => {
  it('explains a zero inventory line when a count closed the period', () => {
    expect(inventoryClosingNote(base)).toBe(
      'Closed to zero by 10 posted stock counts on 31 Oct 2026 (net −32,916.7 kg).',
    );
  });

  it('says nothing when stock is held — the value speaks for itself', () => {
    expect(inventoryClosingNote({ ...base, totalNgn: '186908564.27' })).toBeNull();
  });

  it('says nothing when no count was posted on the reporting date', () => {
    // A zero with no count behind it is not explained, so it must not be dressed up.
    expect(inventoryClosingNote({ ...base, countOnReportingDate: 0 })).toBeNull();
  });

  it('uses the singular for a single count and drops the weight when it is unreadable', () => {
    expect(inventoryClosingNote({ ...base, countOnReportingDate: 1 })).toContain('1 posted stock count on');
    expect(inventoryClosingNote({ ...base, netKgOnReportingDate: 'n/a' })).toBe(
      'Closed to zero by 10 posted stock counts on 31 Oct 2026.',
    );
  });
});
