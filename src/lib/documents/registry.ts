import type { DocType } from '@/lib/documents/loaders';
import type { Permission } from '@/lib/rbac';

export type DocIdKind = 'po' | 'dispatch' | 'stockPurchase' | 'supplier' | 'date' | 'farm';

export interface DocDefinition {
  type: DocType;
  label: string;
  group: 'Purchase orders' | 'Logistics' | 'Production' | 'Ledgers & reports' | 'Poultry farm';
  blurb: string;
  idKind: DocIdKind;
  permission: Permission;
}

/**
 * The document catalogue. A document exists only if it is in this list: the
 * route validates against it, the hub renders from it, and the loader switch is
 * exhaustive over `DocType`, so adding one is a compile-checked change.
 */
export const DOC_DEFINITIONS: DocDefinition[] = [
  { type: 'po-invoice', label: 'Commercial invoice', group: 'Purchase orders', blurb: 'PO value, freight, buyer and receiving bank — the invoice the buyer files.', idKind: 'po', permission: 'po.read' },
  { type: 'po-terms', label: 'Payment terms & schedule', group: 'Purchase orders', blurb: 'Terms plus every receipt posted against the PO and what is still outstanding.', idKind: 'po', permission: 'po.read' },
  { type: 'po-export-order', label: 'Export order', group: 'Purchase orders', blurb: 'The order as shipped: product, packing, container, BL and milestones.', idKind: 'po', permission: 'po.read' },
  { type: 'po-packing-slip', label: 'Packing slip', group: 'Purchase orders', blurb: 'Bags × bag size, net weight and marks for the loaders.', idKind: 'po', permission: 'po.read' },
  { type: 'grn', label: 'Goods received note', group: 'Production', blurb: 'Supplier delivery at weighbridge: net kg, bags, unit cost and approval.', idKind: 'stockPurchase', permission: 'stock.read' },
  { type: 'exit-permit', label: 'Exit permit', group: 'Logistics', blurb: 'Gate authority for a dispatch: truck, driver, escort, quantity and destination.', idKind: 'dispatch', permission: 'dispatches.read' },
  { type: 'waybill', label: 'Waybill', group: 'Logistics', blurb: 'Carrier copy with driver, agent and receiver signature blocks.', idKind: 'dispatch', permission: 'dispatches.read' },
  { type: 'daily-log', label: 'Daily production log', group: 'Production', blurb: 'One day of cleaning logs with the full RAW → CLEAN mass balance.', idKind: 'date', permission: 'cleaning.read' },
  { type: 'supplier-ledger', label: 'Supplier ledger', group: 'Ledgers & reports', blurb: 'Advances against deliveries, with the prepaid and creditor position.', idKind: 'supplier', permission: 'advances.read' },
  { type: 'payable-ledger', label: 'Payable ledger', group: 'Ledgers & reports', blurb: 'Every corporate payable with principal, settlements and outstanding.', idKind: 'supplier', permission: 'payables.read' },
  { type: 'investment-report', label: 'Investment report', group: 'Ledgers & reports', blurb: 'Portfolio cost, current value and unrealised P&L by position.', idKind: 'supplier', permission: 'assets.read' },
  { type: 'farm-house-financial-pack', label: 'Farm house financial pack', group: 'Poultry farm', blurb: 'Poultry-division income statement, biological & egg inventory, and per-batch economics for a month.', idKind: 'farm', permission: 'farm.finance.view' },
  { type: 'flock-batch-lifecycle', label: 'Flock batch lifecycle', group: 'Poultry farm', blurb: 'One flock batch from DOC intake through capitalisation, point of lay and amortisation.', idKind: 'farm', permission: 'farm.read' },
  { type: 'farm-gate-invoice-waybill', label: 'Farm gate invoice & waybill', group: 'Poultry farm', blurb: 'A farm-gate sale as a combined invoice and waybill with settlement detail.', idKind: 'farm', permission: 'farm.read' },
];

export function findDoc(type: string): DocDefinition | undefined {
  return DOC_DEFINITIONS.find((definition) => definition.type === type);
}

/** Human label for a document type, falling back to the raw slug. */
export function docLabel(type: string): string {
  return findDoc(type)?.label ?? type;
}
