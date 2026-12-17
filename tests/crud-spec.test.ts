import { describe, expect, it } from 'vitest';

import { CRUD_SPECS, editableFields, hasEditableContent, toFormValues, type CrudEntity } from '@/lib/crud/spec';

const ENTITIES = Object.keys(CRUD_SPECS) as CrudEntity[];

describe('CRUD specs: what a screen may change', () => {
  it('describes every entity with at least one field and a retirement rule', () => {
    // 12 export-ledger entities + 7 poultry farm entities (3 master data, 4 farm
    // transactions) that the Director dashboard's CRUD console edits.
    expect(ENTITIES.length).toBe(19);
    for (const entity of ENTITIES) {
      const spec = CRUD_SPECS[entity];
      expect(spec.fields.length).toBeGreaterThan(0);
      expect(spec.auditType.length).toBeGreaterThan(0);
      expect(['flag', 'status', 'none']).toContain(spec.retirement.kind);
    }
  });

  it('never exposes a created-at, id or posted-financial column for editing', () => {
    const forbidden = ['id', 'createdAt', 'updatedAt', 'createdById', 'approvedById', 'approvedAt', 'totalNgn', 'totalAmount', 'totalAmountNgn', 'ngnValue'];
    for (const entity of ENTITIES) {
      for (const field of CRUD_SPECS[entity].fields) {
        expect(forbidden).not.toContain(field.name);
      }
    }
  });

  it('gates a pending-only document on its status', () => {
    // Money fields close the moment a purchase is posted; only prose stays open.
    const financial = ['purchaseDate', 'qtyKg', 'bagsCount', 'unitCostNgn'];
    const approved = editableFields('stockPurchase', 'APPROVED').map((field) => field.name);
    for (const name of financial) expect(approved).not.toContain(name);
    expect(approved).toContain('notes');
    expect(editableFields('stockPurchase', 'PENDING').length).toBeGreaterThan(approved.length);

    const poApproved = editableFields('purchaseOrder', 'APPROVED').map((field) => field.name);
    for (const name of ['qtyKg', 'unitPrice', 'freightAmount', 'incoterms', 'poDate']) expect(poApproved).not.toContain(name);
    expect(editableFields('purchaseOrder', 'PENDING').length).toBeGreaterThan(poApproved.length);
  });

  it('keeps a dispatch open for metadata only, whatever its milestone', () => {
    const fields = editableFields('dispatch', 'DELIVERED').map((field) => field.name);
    expect(fields).toContain('notes');
    expect(fields).not.toContain('qtyKg');
    expect(fields).not.toContain('dispatchDate');
  });

  it('refuses deletion where the ledger forbids it', () => {
    for (const entity of ['supplierAdvance', 'customerPayment', 'dispatch', 'wasteSale', 'fixedAsset'] as const) {
      expect(CRUD_SPECS[entity].retirement.kind).toBe('none');
    }
  });

  it('formats dates for a date input without shifting the day', () => {
    const values = toFormValues('fixedAsset', { disposalDate: new Date('2026-03-01T00:00:00.000Z'), assetName: 'Scale', disposalProceedsNgn: '1500.50' });
    expect(values.disposalDate).toBe('2026-03-01');
    expect(values.assetName).toBe('Scale');
    expect(String(values.disposalProceedsNgn)).toContain('1500.5');
  });
});
