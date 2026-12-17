import { describe, expect, it } from 'vitest';

import { DOC_DEFINITIONS, docLabel, findDoc } from '@/lib/documents/registry';

describe('document catalogue', () => {
  it('publishes the fourteen documents exactly once each', () => {
    const types = DOC_DEFINITIONS.map((definition) => definition.type);
    expect(new Set(types).size).toBe(types.length);
    expect(types).toEqual([
      'po-invoice', 'po-terms', 'po-export-order', 'po-packing-slip',
      'grn', 'exit-permit', 'waybill', 'daily-log',
      'supplier-ledger', 'payable-ledger', 'investment-report',
      'farm-house-financial-pack', 'flock-batch-lifecycle', 'farm-gate-invoice-waybill',
    ]);
  });

  it('guards every document with a permission and a source record kind', () => {
    for (const definition of DOC_DEFINITIONS) {
      expect(definition.permission).toMatch(/^[a-z]+\.[a-z_.]+$/);
      expect(['po', 'dispatch', 'stockPurchase', 'supplier', 'date', 'farm']).toContain(definition.idKind);
      expect(definition.blurb.length).toBeGreaterThan(20);
    }
  });

  it('resolves a known type and reports an unknown one as missing', () => {
    expect(findDoc('grn')?.label).toBe('Goods received note');
    expect(findDoc('nope')).toBeUndefined();
    expect(docLabel('nope')).toBe('nope');
  });
});
