/**
 * ============================================================================
 *  CRUD SPEC — what may be edited on each ledger, and when
 *  ---------------------------------------------------------------------------
 *  Pure data: imported by both the server action and the client drawer, so it
 *  contains no functions, no Prisma and no dates.
 *
 *  The rule that keeps the books credible:
 *
 *    • A stored financial amount is never typed over after it has posted. The
 *      editable window is the record's own status — a PENDING purchase can be
 *      corrected, an APPROVED one cannot.
 *    • `notes` / `bankReference` / transport metadata stay editable forever,
 *      because they carry no ledger weight and are the fields operators
 *      genuinely need to fix.
 *    • Nothing is deleted. Masters are deactivated; pending documents are
 *      cancelled; anything already in the ledger must be reversed, not removed.
 * ============================================================================
 */

export type CrudEntity =
  | 'supplier'
  | 'customer'
  | 'product'
  | 'bankAccount'
  | 'stockPurchase'
  | 'supplierAdvance'
  | 'purchaseOrder'
  | 'customerPayment'
  | 'dispatch'
  | 'exportLedger'
  | 'wasteSale'
  | 'fixedAsset'
  // ---- Poultry farm (Director dashboard CRUD) ----
  | 'farmSite'
  | 'poultryHouse'
  | 'farmInputItem'
  | 'flockBatch'
  | 'dailyFlockLog'
  | 'eggCollection'
  | 'farmSaleOrder';

export type FieldKind = 'text' | 'textarea' | 'number' | 'date' | 'select';

export interface FieldSpec {
  name: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  step?: string;
  min?: string;
  hint?: string;
  options?: ReadonlyArray<{ value: string; label: string }>;
  /** Statuses in which this field may be edited. Absent = editable in any. */
  editableWhen?: readonly string[];
}

export interface EntitySpec {
  label: string;
  /** Audit `entity_type`. */
  auditType: string;
  fields: readonly FieldSpec[];
  /** How the record can be retired. */
  retirement:
    | { kind: 'flag'; on: string; off: string; label: string; reactivateLabel: string }
    | { kind: 'status'; field: string; value: string; from: readonly string[]; label: string }
    | { kind: 'none'; reason: string };
}

const CURRENCY_OPTIONS = [
  { value: 'USD', label: 'USD' },
  { value: 'NGN', label: 'NGN' },
] as const;

const INCOTERM_OPTIONS = [
  { value: 'FOB', label: 'FOB' },
  { value: 'CIF', label: 'CIF' },
  { value: 'CFR', label: 'CFR' },
  { value: 'EXW', label: 'EXW' },
] as const;

const EXPORT_STATUS = [
  { value: 'OPEN', label: 'Open' },
  { value: 'SHIPPED', label: 'Shipped' },
  { value: 'CLOSED', label: 'Closed' },
  { value: 'CANCELLED', label: 'Cancelled' },
] as const;

const ASSET_STATUS = [
  { value: 'ACTIVE', label: 'Active' },
  { value: 'IMPAIRED', label: 'Impaired' },
  { value: 'FULLY_DEPRECIATED', label: 'Fully depreciated' },
  { value: 'DISPOSED', label: 'Disposed' },
] as const;

const PENDING = ['PENDING'] as const;

const HOUSE_TYPE_OPTIONS = [
  { value: 'BROODER', label: 'Brooder' },
  { value: 'LAYER_PEN', label: 'Layer pen' },
  { value: 'BROILER_PEN', label: 'Broiler pen' },
  { value: 'BREEDER_PEN', label: 'Breeder pen' },
  { value: 'ISOLATION', label: 'Isolation' },
] as const;

const BIOSECURITY_OPTIONS = [
  { value: 'EMPTY_CLEAN', label: 'Empty · clean' },
  { value: 'ACTIVE_FLOCK', label: 'Active flock' },
  { value: 'SANITIZING', label: 'Sanitizing' },
  { value: 'QUARANTINE', label: 'Quarantine' },
  { value: 'MAINTENANCE', label: 'Maintenance' },
] as const;

const FARM_INPUT_CATEGORY_OPTIONS = [
  { value: 'FINISHED_FEED', label: 'Finished feed' },
  { value: 'RAW_FEED_INGREDIENT', label: 'Raw feed ingredient' },
  { value: 'VACCINE', label: 'Vaccine' },
  { value: 'MEDICATION', label: 'Medication' },
  { value: 'DISINFECTANT', label: 'Disinfectant' },
  { value: 'PACKAGING_CRATES', label: 'Packaging / crates' },
  { value: 'BEDDING_LITTER', label: 'Bedding / litter' },
] as const;

const FLOCK_TYPE_OPTIONS = [
  { value: 'LAYER', label: 'Layer' },
  { value: 'PULLET', label: 'Pullet' },
  { value: 'BROILER', label: 'Broiler' },
  { value: 'COCKEREL', label: 'Cockerel' },
  { value: 'BREEDER', label: 'Breeder' },
] as const;

export const CRUD_SPECS: Record<CrudEntity, EntitySpec> = {
  supplier: {
    label: 'Supplier',
    auditType: 'SUPPLIER',
    retirement: { kind: 'flag', on: 'deactivate', off: 'reactivate', label: 'Deactivate supplier', reactivateLabel: 'Reactivate supplier' },
    fields: [
      { name: 'name', label: 'Supplier name', kind: 'text', required: true },
      { name: 'contactName', label: 'Contact person', kind: 'text' },
      { name: 'phone', label: 'Phone', kind: 'text' },
      { name: 'email', label: 'Email', kind: 'text' },
      { name: 'addressLine1', label: 'Address line 1', kind: 'text' },
      { name: 'addressLine2', label: 'Address line 2', kind: 'text' },
      { name: 'city', label: 'City', kind: 'text' },
      { name: 'state', label: 'State', kind: 'text' },
      { name: 'country', label: 'Country', kind: 'text' },
      { name: 'bankName', label: 'Bank name', kind: 'text' },
      { name: 'bankAccountName', label: 'Account name', kind: 'text' },
      { name: 'bankAccountNumber', label: 'Account number', kind: 'text' },
      { name: 'bankSortCode', label: 'Sort code', kind: 'text' },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  customer: {
    label: 'Customer',
    auditType: 'CUSTOMER',
    retirement: { kind: 'flag', on: 'deactivate', off: 'reactivate', label: 'Deactivate customer', reactivateLabel: 'Reactivate customer' },
    fields: [
      { name: 'buyerName', label: 'Buyer name', kind: 'text', required: true },
      { name: 'companyName', label: 'Company', kind: 'text' },
      { name: 'email', label: 'Email', kind: 'text' },
      { name: 'phone', label: 'Phone', kind: 'text' },
      { name: 'addressLine1', label: 'Address line 1', kind: 'text' },
      { name: 'addressLine2', label: 'Address line 2', kind: 'text' },
      { name: 'city', label: 'City', kind: 'text' },
      { name: 'state', label: 'State', kind: 'text' },
      { name: 'country', label: 'Country', kind: 'text' },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  product: {
    label: 'Product',
    auditType: 'PRODUCT',
    retirement: { kind: 'flag', on: 'deactivate', off: 'reactivate', label: 'Deactivate product', reactivateLabel: 'Reactivate product' },
    fields: [
      { name: 'name', label: 'Product name', kind: 'text', required: true },
      { name: 'description', label: 'Description', kind: 'textarea' },
      { name: 'defaultWasteNrvPerKg', label: 'Default waste NRV per kg (₦)', kind: 'number', step: '0.01', min: '0', hint: 'Feeds the IAS 2 by-product credit.' },
      { name: 'isActive', label: 'Active', kind: 'select', options: [{ value: 'true', label: 'Active' }, { value: 'false', label: 'Inactive' }] },
    ],
  },

  bankAccount: {
    label: 'Bank account',
    auditType: 'BANK_ACCOUNT',
    retirement: { kind: 'flag', on: 'deactivate', off: 'reactivate', label: 'Deactivate account', reactivateLabel: 'Reactivate account' },
    fields: [
      { name: 'bankName', label: 'Bank name', kind: 'text', required: true },
      { name: 'accountName', label: 'Account name', kind: 'text', required: true },
      { name: 'accountNumber', label: 'Account number', kind: 'text', required: true },
      { name: 'currency', label: 'Currency', kind: 'select', options: CURRENCY_OPTIONS },
      { name: 'swiftCode', label: 'SWIFT / BIC', kind: 'text' },
      { name: 'sortCode', label: 'Sort code', kind: 'text' },
      { name: 'intermediaryBank', label: 'Intermediary bank', kind: 'text' },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  stockPurchase: {
    label: 'Stock purchase',
    auditType: 'STOCK_PURCHASE',
    retirement: { kind: 'status', field: 'status', value: 'CANCELLED', from: ['PENDING'], label: 'Cancel purchase' },
    fields: [
      { name: 'purchaseDate', label: 'Purchase date', kind: 'date', editableWhen: PENDING },
      { name: 'qtyKg', label: 'Quantity (kg)', kind: 'number', step: '0.001', min: '0.001', editableWhen: PENDING },
      { name: 'bagsCount', label: 'Bags', kind: 'number', step: '1', min: '1', editableWhen: PENDING },
      { name: 'unitCostNgn', label: 'Unit cost (₦/kg)', kind: 'number', step: '0.0001', min: '0.0001', editableWhen: PENDING },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  supplierAdvance: {
    label: 'Supplier advance',
    auditType: 'SUPPLIER_ADVANCE',
    retirement: { kind: 'none', reason: 'Advances are prepaid assets. Post a refund or an adjustment to correct one.' },
    fields: [
      { name: 'transactionDate', label: 'Transaction date', kind: 'date' },
      { name: 'description', label: 'Description', kind: 'textarea' },
    ],
  },

  purchaseOrder: {
    label: 'Purchase order',
    auditType: 'PURCHASE_ORDER',
    retirement: { kind: 'status', field: 'status', value: 'CANCELLED', from: ['PENDING'], label: 'Cancel PO' },
    fields: [
      { name: 'poDate', label: 'PO date', kind: 'date', editableWhen: PENDING },
      { name: 'qtyKg', label: 'Quantity (kg)', kind: 'number', step: '0.001', min: '0.001', editableWhen: PENDING },
      { name: 'bagsCount', label: 'Bags', kind: 'number', step: '1', min: '1', editableWhen: PENDING },
      { name: 'bagSizeKg', label: 'Bag size (kg)', kind: 'number', step: '0.001', min: '0.001', editableWhen: PENDING },
      { name: 'unitPrice', label: 'Unit price', kind: 'number', step: '0.0001', min: '0.0001', editableWhen: PENDING },
      { name: 'currency', label: 'Currency', kind: 'select', options: CURRENCY_OPTIONS, editableWhen: PENDING },
      { name: 'incoterms', label: 'Incoterms', kind: 'select', options: INCOTERM_OPTIONS, editableWhen: PENDING },
      { name: 'freightAmount', label: 'Freight', kind: 'number', step: '0.01', min: '0', editableWhen: PENDING },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  customerPayment: {
    label: 'Customer payment',
    auditType: 'CUSTOMER_PAYMENT',
    retirement: { kind: 'none', reason: 'A receipt already moved a bank balance and a receivable. Reverse it with a new entry — never delete it.' },
    fields: [
      { name: 'bankReference', label: 'Bank reference', kind: 'text' },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  dispatch: {
    label: 'Dispatch',
    auditType: 'DISPATCH',
    retirement: { kind: 'none', reason: 'A dispatch has already reduced CLEAN stock at AVCO. Its lifecycle is the milestone stepper, not deletion.' },
    fields: [
      { name: 'containerNo', label: 'Container no.', kind: 'text' },
      { name: 'batchNo', label: 'Batch no.', kind: 'text' },
      { name: 'waybillNo', label: 'Waybill no.', kind: 'text' },
      { name: 'truckNo', label: 'Truck no.', kind: 'text' },
      { name: 'agentName', label: 'Agent name', kind: 'text' },
      { name: 'agentPhone', label: 'Agent phone', kind: 'text' },
      { name: 'driverName', label: 'Driver name', kind: 'text' },
      { name: 'driverPhone', label: 'Driver phone', kind: 'text' },
      { name: 'escortName', label: 'Escort name', kind: 'text' },
      { name: 'escortPhone', label: 'Escort phone', kind: 'text' },
      { name: 'expectedArrivalDate', label: 'Expected arrival', kind: 'date' },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  exportLedger: {
    label: 'Export container',
    auditType: 'EXPORT_LEDGER',
    retirement: { kind: 'status', field: 'status', value: 'CANCELLED', from: ['OPEN'], label: 'Cancel container' },
    fields: [
      { name: 'containerNo', label: 'Container no.', kind: 'text', required: true },
      { name: 'sealNo', label: 'Seal no.', kind: 'text' },
      { name: 'vesselName', label: 'Vessel', kind: 'text' },
      { name: 'billOfLadingNo', label: 'Bill of lading', kind: 'text' },
      { name: 'portOfLoading', label: 'Port of loading', kind: 'text' },
      { name: 'portOfDischarge', label: 'Port of discharge', kind: 'text' },
      { name: 'shipmentDate', label: 'Shipment date', kind: 'date' },
      { name: 'qtyKg', label: 'Quantity (kg)', kind: 'number', step: '0.001', min: '0.001' },
      { name: 'usdValue', label: 'USD value', kind: 'number', step: '0.01', min: '0' },
      { name: 'fxRate', label: 'FX (₦ per $)', kind: 'number', step: '0.0001', min: '0.0001', hint: 'NGN value is recomputed from this.' },
      { name: 'status', label: 'Status', kind: 'select', options: EXPORT_STATUS },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  wasteSale: {
    label: 'Waste sale',
    auditType: 'WASTE_SALE',
    retirement: { kind: 'none', reason: 'A waste sale relieved inventory and booked revenue. Reverse it with a correcting entry.' },
    fields: [
      { name: 'saleDate', label: 'Sale date', kind: 'date' },
      { name: 'qtyKg', label: 'Quantity (kg)', kind: 'number', step: '0.001', min: '0.001' },
      { name: 'unitPriceNgn', label: 'Unit price (₦/kg)', kind: 'number', step: '0.0001', min: '0.0001' },
      { name: 'customerName', label: 'Customer name', kind: 'text', required: true },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  fixedAsset: {
    label: 'Fixed asset',
    auditType: 'FIXED_ASSET',
    retirement: { kind: 'none', reason: 'Retire an asset by setting its status to Disposed with the disposal date and proceeds.' },
    fields: [
      { name: 'assetName', label: 'Asset name', kind: 'text', required: true },
      { name: 'category', label: 'Category', kind: 'text' },
      // Revaluation. These three are the inputs to net book value and NBV is
      // recomputed from them server-side (see `recompute` in
      // src/lib/crud/service.ts) — an operator sets them, they are never typed
      // over directly. Editable while the asset is still on the register; a
      // disposed asset is history and stops there.
      { name: 'acquisitionCostNgn', label: 'Revalued cost (₦)', kind: 'number', step: '0.01', min: '0.01', editableWhen: ['ACTIVE', 'IMPAIRED', 'FULLY_DEPRECIATED'], hint: 'Revaluation of the asset: NBV is recomputed as cost − accumulated depreciation − impairment.' },
      { name: 'accumulatedDepreciationNgn', label: 'Accumulated depreciation (₦)', kind: 'number', step: '0.01', min: '0', editableWhen: ['ACTIVE', 'IMPAIRED', 'FULLY_DEPRECIATED'] },
      { name: 'impairmentNgn', label: 'Impairment (₦)', kind: 'number', step: '0.01', min: '0', editableWhen: ['ACTIVE', 'IMPAIRED', 'FULLY_DEPRECIATED'] },
      { name: 'usefulLifeMonths', label: 'Useful life (months)', kind: 'number', step: '1', min: '1', editableWhen: ['ACTIVE', 'IMPAIRED', 'FULLY_DEPRECIATED'] },
      { name: 'status', label: 'Status', kind: 'select', options: ASSET_STATUS },
      { name: 'disposalDate', label: 'Disposal date', kind: 'date', hint: 'Required when status is Disposed.' },
      { name: 'disposalProceedsNgn', label: 'Disposal proceeds (₦)', kind: 'number', step: '0.01', min: '0' },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  // ==========================================================================
  //  POULTRY FARM — the Director dashboard's CRUD
  //  --------------------------------------------------------------------------
  //  Masters (site, house, input item) are deactivated, never deleted: the
  //  flock and the pen log that point at them must keep resolving. Posted
  //  transactions (a capitalised flock, an approved pen log, an approved sale)
  //  lock their money and take prose only; a PENDING one can still be
  //  corrected, and can be cancelled/rejected but not deleted.
  // ==========================================================================

  farmSite: {
    label: 'Farm site',
    auditType: 'FARM_SITE',
    retirement: { kind: 'flag', on: 'deactivate', off: 'reactivate', label: 'Deactivate site', reactivateLabel: 'Reactivate site' },
    fields: [
      { name: 'name', label: 'Site name', kind: 'text', required: true },
      { name: 'location', label: 'Location', kind: 'text', required: true },
      { name: 'imprestFloatLimitNgn', label: 'Imprest float limit (₦)', kind: 'number', step: '0.01', min: '0', hint: 'Daily cash float the site may hold.' },
    ],
  },

  poultryHouse: {
    label: 'Poultry house',
    auditType: 'POULTRY_HOUSE',
    retirement: { kind: 'flag', on: 'deactivate', off: 'reactivate', label: 'Deactivate house', reactivateLabel: 'Reactivate house' },
    fields: [
      { name: 'name', label: 'House name', kind: 'text', required: true },
      { name: 'houseType', label: 'House type', kind: 'select', required: true, options: HOUSE_TYPE_OPTIONS },
      { name: 'birdCapacity', label: 'Bird capacity', kind: 'number', step: '1', min: '1' },
      { name: 'biosecurityStatus', label: 'Biosecurity status', kind: 'select', required: true, options: BIOSECURITY_OPTIONS },
      { name: 'lastSanitizedDate', label: 'Last sanitized', kind: 'date' },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  farmInputItem: {
    label: 'Farm input item',
    auditType: 'FARM_INPUT_ITEM',
    retirement: { kind: 'flag', on: 'deactivate', off: 'reactivate', label: 'Deactivate item', reactivateLabel: 'Reactivate item' },
    // Quantities and carrying value are the store ledger's own arithmetic (AVCO
    // on every movement) — an operator sets the catalogue, never the balance.
    fields: [
      { name: 'name', label: 'Item name', kind: 'text', required: true },
      { name: 'category', label: 'Category', kind: 'select', required: true, options: FARM_INPUT_CATEGORY_OPTIONS },
      { name: 'unitOfMeasure', label: 'Unit of measure', kind: 'text', required: true, hint: 'e.g. kg, litre, dose, crate' },
      { name: 'bagSizeKg', label: 'Bag size (kg)', kind: 'number', step: '0.001', min: '0' },
      { name: 'reorderLevel', label: 'Reorder level', kind: 'number', step: '0.001', min: '0' },
      { name: 'defaultWithdrawalDays', label: 'Default withdrawal days', kind: 'number', step: '1', min: '0' },
    ],
  },

  flockBatch: {
    label: 'Flock batch',
    auditType: 'FLOCK_BATCH',
    retirement: {
      kind: 'status', field: 'status', value: 'REJECTED', from: ['PENDING_APPROVAL'],
      label: 'Reject intake',
    },
    fields: [
      { name: 'breedName', label: 'Breed', kind: 'text', required: true, editableWhen: ['PENDING_APPROVAL'] },
      { name: 'flockType', label: 'Flock type', kind: 'select', required: true, options: FLOCK_TYPE_OPTIONS, editableWhen: ['PENDING_APPROVAL'] },
      { name: 'hatchDate', label: 'Hatch date', kind: 'date', editableWhen: ['PENDING_APPROVAL'] },
      { name: 'expectedLayingMonths', label: 'Expected laying months', kind: 'number', step: '1', min: '1', editableWhen: ['PENDING_APPROVAL'] },
      // The capitalisation rate is a cost input; once the CFO has capitalised
      // the intake it is posted and cannot be re-typed, only re-stated.
      { name: 'residualValuePerBirdNgn', label: 'Residual value per bird (₦)', kind: 'number', step: '0.0001', min: '0', editableWhen: ['PENDING_APPROVAL'] },
      { name: 'dailyNormalMortalityCapPct', label: 'Daily normal mortality cap (%)', kind: 'number', step: '0.01', min: '0' },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  dailyFlockLog: {
    label: 'Daily pen log',
    auditType: 'DAILY_FLOCK_LOG',
    retirement: {
      kind: 'status', field: 'status', value: 'CANCELLED', from: ['PENDING'],
      label: 'Cancel pen log',
    },
    fields: [
      // Counts feed the closing identity (closing = opening − mortality − culled)
      // and post to 5130/5140 on approval — the record stays with the approver,
      // the prose is what a manager may still fix.
      { name: 'mortalityCause', label: 'Mortality cause', kind: 'text', editableWhen: ['PENDING'] },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  eggCollection: {
    label: 'Egg collection',
    auditType: 'DAILY_EGG_COLLECTION',
    retirement: {
      kind: 'status', field: 'status', value: 'CANCELLED', from: ['PENDING'],
      label: 'Cancel collection',
    },
    fields: [
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },

  farmSaleOrder: {
    label: 'Farm gate sale',
    auditType: 'FARM_SALE_ORDER',
    retirement: {
      kind: 'status', field: 'approvalStatus', value: 'CANCELLED', from: ['PENDING'],
      label: 'Cancel sale',
    },
    fields: [
      { name: 'buyerName', label: 'Buyer name', kind: 'text', required: true, editableWhen: ['PENDING'] },
      { name: 'buyerPhone', label: 'Buyer phone', kind: 'text', editableWhen: ['PENDING'] },
      { name: 'gatePassWaybillNo', label: 'Gate pass / waybill no.', kind: 'text' },
      { name: 'notes', label: 'Notes', kind: 'textarea' },
    ],
  },
};

/** Fields the operator may actually touch for a record in this status. */
export function editableFields(entity: CrudEntity, status: string): readonly FieldSpec[] {
  return CRUD_SPECS[entity].fields.filter((field) => !field.editableWhen || field.editableWhen.includes(status));
}

/** True when the record has at least one field that can still change. */
export function hasEditableContent(entity: CrudEntity, status: string): boolean {
  return editableFields(entity, status).length > 0;
}

const asDate = (value: unknown): string => {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

const asText = (value: unknown): string => (value === null || value === undefined ? '' : String(value));

/**
 * Build the drawer's initial values from a Prisma record.
 * Dates are normalised to `yyyy-mm-dd` so a native date input accepts them.
 */
export function toFormValues(entity: CrudEntity, record: Record<string, unknown>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of CRUD_SPECS[entity].fields) {
    const raw = record[field.name];
    values[field.name] = field.kind === 'date' ? asDate(raw) : asText(raw);
  }
  return values;
}
