/**
 * ============================================================================
 *  DOCUMENT LOADERS — every shareable PDF is a pure read of the ledger
 *  ---------------------------------------------------------------------------
 *  Each loader returns the same `DocumentPayload`, so one A4 shell renders all
 *  of them and a new document type costs one function, not a new template.
 *
 *  Every payload carries `source`: the exact tables and columns behind its
 *  figures. If a number cannot be traced to a column, it does not belong on the
 *  document.
 * ============================================================================
 */

import { Decimal, kgFormat, moneyNGN, moneyUSD, pct, toDecimal } from '@/lib/money';
import { db } from '@/lib/db';
import { computePayableLedger, type CorporatePayableRow } from '@/services/receivables-payables-engine';
import { computeSupplierLedger } from '@/services/supplier-ledger-engine';

export type DocType =
  | 'po-invoice'
  | 'po-terms'
  | 'po-export-order'
  | 'po-packing-slip'
  | 'grn'
  | 'exit-permit'
  | 'waybill'
  | 'daily-log'
  | 'supplier-ledger'
  | 'payable-ledger'
  | 'investment-report';

export interface DocRow { label: string; value: string; strong?: boolean }
export interface DocSection { title: string; rows: DocRow[] }
export interface DocTableSpec {
  columns: Array<{ key: string; header: string; num?: boolean }>;
  rows: Array<Record<string, string>>;
}

export interface DocumentPayload {
  title: string;
  reference: string;
  subtitle?: string;
  meta: Array<{ label: string; value: string }>;
  sections: DocSection[];
  table?: DocTableSpec;
  source: string;
  signatures?: string[];
}

const dmy = (date: Date | null | undefined) => (date ? date.toLocaleDateString('en-GB') : '—');
const dateOrDash = (value: string) => value || '—';

/** Shared header block for anything anchored on a purchase order. */
async function loadPurchaseOrder(id: string) {
  const po = await db.purchaseOrder.findUniqueOrThrow({
    where: { id },
    select: {
      id: true, poNumber: true, poDate: true, currency: true, qtyKg: true, bagsCount: true, bagSizeKg: true,
      unitPrice: true, freightAmount: true, totalAmount: true, incoterms: true, status: true, paymentStatus: true,
      fulfillmentStatus: true, notes: true,
      customer: { select: { buyerName: true, companyName: true, country: true, city: true, email: true, phone: true, addressLine1: true } },
      product: { select: { legacyCode: true, name: true, grade: true } },
      receivingBank: { select: { bankName: true, accountName: true, accountNumber: true, swiftCode: true, currency: true } },
      customerPayments: { orderBy: { receiptDate: 'asc' }, select: { paymentRef: true, receiptDate: true, amount: true, currency: true, bankReference: true } },
      dispatches: { orderBy: { dispatchDate: 'desc' }, select: { trackingRef: true, waybillNo: true, dispatchDate: true, qtyKg: true, bagsCount: true, containerNo: true, truckNo: true, driverName: true, status: true } },
      exportLedgerEntries: { orderBy: { shipmentDate: 'desc' }, select: { containerNo: true, sealNo: true, vesselName: true, billOfLadingNo: true, portOfDischarge: true, shipmentDate: true } },
    },
  });
  const paid = po.customerPayments.reduce((total, payment) => total.plus(toDecimal(payment.amount.toString())), new Decimal(0));
  return { po, paid };
}

const money = (value: Decimal | string, currency: 'NGN' | 'USD') =>
  currency === 'USD' ? moneyUSD(typeof value === 'string' ? value : value.toFixed(2)) : moneyNGN(typeof value === 'string' ? value : value.toFixed(2));

export async function loadDocument(type: DocType, id: string): Promise<DocumentPayload> {
  switch (type) {
    /* ------------------------------------------------------------------ */
    case 'po-invoice': {
      const { po, paid } = await loadPurchaseOrder(id);
      const currency = po.currency as 'NGN' | 'USD';
      const outstanding = toDecimal(po.totalAmount.toString()).minus(paid);
      return {
        title: 'Commercial invoice',
        reference: po.poNumber,
        subtitle: `${currency} contract · ${po.incoterms}`,
        meta: [
          { label: 'Invoice date', value: dmy(po.poDate) },
          { label: 'Invoice no.', value: po.poNumber },
          { label: 'Currency', value: currency },
          { label: 'Incoterms', value: po.incoterms },
        ],
        sections: [
          {
            title: 'Seller',
            rows: [
              { label: 'PLUCK AGRO ALLIED LIMITED', value: 'Lagos, Nigeria' },
              { label: 'Receiving bank', value: po.receivingBank ? `${po.receivingBank.bankName} · ${po.receivingBank.accountNumber}` : '—' },
              { label: 'SWIFT', value: po.receivingBank?.swiftCode ?? '—' },
            ],
          },
          {
            title: 'Buyer',
            rows: [
              { label: 'Buyer', value: po.customer.companyName ?? po.customer.buyerName },
              { label: 'Address', value: [po.customer.addressLine1, po.customer.city, po.customer.country].filter(Boolean).join(', ') || '—' },
              { label: 'Contact', value: [po.customer.email, po.customer.phone].filter(Boolean).join(' · ') || '—' },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'desc', header: 'Description' },
            { key: 'qty', header: 'Quantity', num: true },
            { key: 'unit', header: 'Unit price', num: true },
            { key: 'amount', header: 'Amount', num: true },
          ],
          rows: [
            {
              desc: `${po.product.legacyCode} · ${po.product.name} (${po.product.grade})${po.bagsCount ? ` — ${po.bagsCount} bags` : ''}`,
              qty: kgFormat(po.qtyKg),
              unit: money(po.unitPrice.toString(), currency),
              amount: money(toDecimal(po.qtyKg.toString()).times(toDecimal(po.unitPrice.toString())), currency),
            },
            { desc: `Freight (${po.incoterms})`, qty: '—', unit: '—', amount: money(po.freightAmount.toString(), currency) },
          ],
        },
        signatures: ['For Pluck Agro Allied Ltd', 'For the buyer'],
        source: 'purchase_orders · customers · products · bank_accounts (receiving_bank_id)',
      };
    }

    /* ------------------------------------------------------------------ */
    case 'po-terms': {
      const { po, paid } = await loadPurchaseOrder(id);
      const currency = po.currency as 'NGN' | 'USD';
      const total = toDecimal(po.totalAmount.toString());
      const outstanding = total.minus(paid);
      return {
        title: 'Payment terms & schedule',
        reference: po.poNumber,
        subtitle: `${currency} · ${po.incoterms} · terms as recorded`,
        meta: [
          { label: 'PO date', value: dmy(po.poDate) },
          { label: 'Contract value', value: money(total, currency) },
          { label: 'Received', value: money(paid, currency) },
          { label: 'Payment status', value: po.paymentStatus.replaceAll('_', ' ') },
        ],
        sections: [
          {
            title: 'Terms',
            rows: [
              { label: 'Incoterms', value: po.incoterms },
              { label: 'Currency', value: currency },
              { label: 'Freight included', value: money(po.freightAmount.toString(), currency) },
              { label: 'Receiving account', value: po.receivingBank ? `${po.receivingBank.bankName} (${po.receivingBank.currency}) · ${po.receivingBank.accountNumber}` : '—' },
            ],
          },
          {
            title: 'Settlement position',
            rows: [
              { label: 'Contract value', value: money(total, currency), strong: true },
              { label: 'Received to date', value: money(paid, currency) },
              { label: 'Outstanding', value: money(outstanding, currency), strong: true },
              { label: 'Collected', value: total.gt(0) ? pct(paid, total, 1) : '—' },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'ref', header: 'Receipt' },
            { key: 'date', header: 'Date' },
            { key: 'bank', header: 'Bank reference' },
            { key: 'amount', header: 'Amount', num: true },
          ],
          rows: po.customerPayments.map((payment) => ({
            ref: payment.paymentRef,
            date: dmy(payment.receiptDate),
            bank: payment.bankReference ?? '—',
            amount: money(payment.amount.toString(), currency),
          })),
        },
        source: 'purchase_orders · customer_payments (amount, receipt_date, bank_reference)',
        signatures: ['For Pluck Agro Allied Ltd', 'Acknowledged by the buyer'],
      };
    }

    /* ------------------------------------------------------------------ */
    case 'po-export-order': {
      const { po } = await loadPurchaseOrder(id);
      const currency = po.currency as 'NGN' | 'USD';
      const container = po.exportLedgerEntries[0];
      return {
        title: 'Export order',
        reference: po.poNumber,
        subtitle: `${po.product.legacyCode} · ${po.incoterms} · ${po.customer.country ?? 'destination on file'}`,
        meta: [
          { label: 'Order date', value: dmy(po.poDate) },
          { label: 'Status', value: po.status },
          { label: 'Fulfilment', value: po.fulfillmentStatus.replaceAll('_', ' ') },
          { label: 'Contract value', value: money(po.totalAmount.toString(), currency) },
        ],
        sections: [
          {
            title: 'Order',
            rows: [
              { label: 'Buyer', value: po.customer.companyName ?? po.customer.buyerName },
              { label: 'Product', value: `${po.product.legacyCode} · ${po.product.name} (${po.product.grade})` },
              { label: 'Quantity', value: kgFormat(po.qtyKg) },
              { label: 'Packing', value: po.bagsCount && po.bagSizeKg ? `${po.bagsCount} bags × ${kgFormat(po.bagSizeKg)}` : '—' },
              { label: 'Incoterms', value: po.incoterms },
            ],
          },
          {
            title: 'Logistics',
            rows: [
              { label: 'Container', value: container?.containerNo ?? '—' },
              { label: 'Seal', value: container?.sealNo ?? '—' },
              { label: 'Vessel', value: container?.vesselName ?? '—' },
              { label: 'Bill of lading', value: container?.billOfLadingNo ?? '—' },
              { label: 'Port of discharge', value: container?.portOfDischarge ?? '—' },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'waybill', header: 'Waybill' },
            { key: 'date', header: 'Dispatched' },
            { key: 'qty', header: 'Quantity', num: true },
            { key: 'truck', header: 'Truck' },
            { key: 'status', header: 'Milestone' },
          ],
          rows: po.dispatches.map((dispatch) => ({
            waybill: dispatch.waybillNo,
            date: dmy(dispatch.dispatchDate),
            qty: kgFormat(dispatch.qtyKg),
            truck: dispatch.truckNo,
            status: dispatch.status.replaceAll('_', ' '),
          })),
        },
        source: 'purchase_orders · dispatches · export_ledger',
        signatures: ['For Pluck Agro Allied Ltd', 'Shipping agent'],
      };
    }

    /* ------------------------------------------------------------------ */
    case 'po-packing-slip': {
      const { po } = await loadPurchaseOrder(id);
      const latest = po.dispatches[0];
      return {
        title: 'Packing slip',
        reference: po.poNumber,
        subtitle: latest ? `Waybill ${latest.waybillNo}` : 'Awaiting dispatch',
        meta: [
          { label: 'PO date', value: dmy(po.poDate) },
          { label: 'Bags', value: po.bagsCount ? String(po.bagsCount) : '—' },
          { label: 'Bag size', value: po.bagSizeKg ? kgFormat(po.bagSizeKg) : '—' },
          { label: 'Container', value: latest?.containerNo ?? '—' },
        ],
        sections: [
          {
            title: 'Consignment',
            rows: [
              { label: 'Buyer', value: po.customer.companyName ?? po.customer.buyerName },
              { label: 'Product', value: `${po.product.legacyCode} · ${po.product.name}` },
              { label: 'Total net weight', value: kgFormat(po.qtyKg), strong: true },
              { label: 'Bags × bag size', value: po.bagsCount && po.bagSizeKg ? `${po.bagsCount} × ${kgFormat(po.bagSizeKg)}` : '—' },
              { label: 'Marks', value: `${po.poNumber} · ${po.product.grade} · made in Nigeria` },
            ],
          },
          {
            title: 'Handling',
            rows: [
              { label: 'Truck', value: latest?.truckNo ?? '—' },
              { label: 'Driver', value: latest?.driverName ?? '—' },
              { label: 'Waybill', value: latest?.waybillNo ?? '—' },
              { label: 'Dispatched', value: dmy(latest?.dispatchDate ?? null) },
            ],
          },
        ],
        source: 'purchase_orders (bags_count, bag_size_kg, qty_kg) · dispatches',
        signatures: ['Loader', 'Driver', 'Receiver'],
      };
    }

    /* ------------------------------------------------------------------ */
    case 'grn': {
      const purchase = await db.stockPurchase.findUniqueOrThrow({
        where: { id },
        select: {
          stockRef: true, purchaseDate: true, qtyKg: true, bagsCount: true, unitCostNgn: true, totalNgn: true, status: true, notes: true,
          supplier: { select: { name: true, phone: true, city: true } },
          product: { select: { legacyCode: true, name: true, grade: true } },
          createdBy: { select: { fullName: true } },
          approvedBy: { select: { fullName: true } },
        },
      });
      return {
        title: 'Goods received note',
        reference: purchase.stockRef,
        subtitle: purchase.status === 'APPROVED' ? 'Received into RAW stock at AVCO' : `Status ${purchase.status} — not yet posted`,
        meta: [
          { label: 'Date', value: dmy(purchase.purchaseDate) },
          { label: 'Supplier', value: purchase.supplier?.name ?? '—' },
          { label: 'Product', value: purchase.product.legacyCode },
          { label: 'Status', value: purchase.status },
        ],
        sections: [
          {
            title: 'Receipt',
            rows: [
              { label: 'Product', value: `${purchase.product.legacyCode} · ${purchase.product.name} (${purchase.product.grade})` },
              { label: 'Net weight', value: kgFormat(purchase.qtyKg), strong: true },
              { label: 'Bags', value: purchase.bagsCount ? String(purchase.bagsCount) : '—' },
              { label: 'Unit cost', value: moneyNGN(purchase.unitCostNgn) },
              { label: 'Total cost', value: moneyNGN(purchase.totalNgn), strong: true },
            ],
          },
          {
            title: 'Authorisation',
            rows: [
              { label: 'Captured by', value: purchase.createdBy.fullName },
              { label: 'Approved by', value: purchase.approvedBy?.fullName ?? '—' },
              { label: 'Notes', value: purchase.notes ?? '—' },
            ],
          },
        ],
        source: 'stock_purchases (qty_kg, unit_cost_ngn, total_ngn, status) · suppliers · products',
        signatures: ['Weighbridge', 'Store keeper', 'Approved by'],
      };
    }

    /* ------------------------------------------------------------------ */
    case 'exit-permit':
    case 'waybill': {
      const dispatch = await db.dispatch.findUniqueOrThrow({
        where: { id },
        select: {
          trackingRef: true, waybillNo: true, dispatchDate: true, expectedArrivalDate: true, status: true, qtyKg: true, bagsCount: true,
          containerNo: true, batchNo: true, truckNo: true, agentName: true, agentPhone: true, driverName: true, driverPhone: true,
          escortName: true, escortPhone: true, notes: true,
          product: { select: { legacyCode: true, name: true, grade: true } },
          customer: { select: { buyerName: true, companyName: true, city: true, country: true } },
          purchaseOrder: { select: { poNumber: true } },
        },
      });
      const isPermit = type === 'exit-permit';
      return {
        title: isPermit ? 'Exit permit' : 'Waybill',
        reference: isPermit ? dispatch.trackingRef : dispatch.waybillNo,
        subtitle: `${dispatch.product.legacyCode} · ${kgFormat(dispatch.qtyKg)} · ${dispatch.status.replaceAll('_', ' ')}`,
        meta: [
          { label: 'Dispatch date', value: dmy(dispatch.dispatchDate) },
          { label: 'Expected arrival', value: dmy(dispatch.expectedArrivalDate) },
          { label: 'Waybill', value: dispatch.waybillNo },
          { label: 'PO', value: dispatch.purchaseOrder?.poNumber ?? '—' },
        ],
        sections: [
          {
            title: 'Consignment',
            rows: [
              { label: 'Product', value: `${dispatch.product.legacyCode} · ${dispatch.product.name} (${dispatch.product.grade})` },
              { label: 'Quantity', value: kgFormat(dispatch.qtyKg), strong: true },
              { label: 'Bags', value: String(dispatch.bagsCount) },
              { label: 'Batch', value: dispatch.batchNo },
              { label: 'Container', value: dispatch.containerNo ?? '—' },
            ],
          },
          {
            title: 'Destination & carrier',
            rows: [
              { label: 'Customer', value: dispatch.customer.companyName ?? dispatch.customer.buyerName },
              { label: 'City / country', value: [dispatch.customer.city, dispatch.customer.country].filter(Boolean).join(', ') || '—' },
              { label: 'Truck', value: dispatch.truckNo },
              { label: 'Driver', value: `${dispatch.driverName} · ${dispatch.driverPhone}` },
              { label: 'Agent', value: `${dispatch.agentName} · ${dispatch.agentPhone}` },
              { label: 'Escort', value: dispatch.escortName ? `${dispatch.escortName} · ${dispatch.escortPhone ?? ''}` : '—' },
            ],
          },
        ],
        source: 'dispatches (qty_kg, truck_no, driver_*, agent_*, escort_*) · customers · products · purchase_orders',
        signatures: isPermit ? ['Gate security', 'Weighbridge', 'Authorised by'] : ['Loader', 'Driver', 'Receiver'],
      };
    }

    /* ------------------------------------------------------------------ */
    case 'daily-log': {
      const date = new Date(`${dateOrDash(id)}T00:00:00.000Z`);
      const logs = await db.dailyCleaningLog.findMany({
        where: { productionDate: date },
        orderBy: { createdAt: 'asc' },
        select: {
          logRef: true, status: true, rawUsedKg: true, cleanOutputKg: true, redGumKg: true, dangerKg: true, stoneGumKg: true,
          tsakiKg: true, dustKg: true, powderKg: true, unseenLossKg: true, notes: true,
          product: { select: { legacyCode: true, name: true } },
          recordedBy: { select: { fullName: true } },
        },
      });
      const totalRaw = logs.reduce((total, log) => total.plus(toDecimal(log.rawUsedKg.toString())), new Decimal(0));
      const totalClean = logs.reduce((total, log) => total.plus(toDecimal(log.cleanOutputKg.toString())), new Decimal(0));
      const wasteKeys = ['redGumKg', 'dangerKg', 'stoneGumKg', 'tsakiKg', 'dustKg', 'powderKg', 'unseenLossKg'] as const;
      const totalWaste = logs.reduce(
        (total, log) => wasteKeys.reduce((inner, key) => inner.plus(toDecimal(log[key].toString())), total),
        new Decimal(0),
      );
      return {
        title: 'Daily production log',
        reference: dmy(date),
        subtitle: `${logs.length} log(s) · RAW → CLEAN`,
        meta: [
          { label: 'Date', value: dmy(date) },
          { label: 'Raw consumed', value: kgFormat(totalRaw) },
          { label: 'Clean produced', value: kgFormat(totalClean) },
          { label: 'Yield', value: totalRaw.gt(0) ? pct(totalClean, totalRaw, 2) : '—' },
        ],
        sections: [
          {
            title: 'Mass balance',
            rows: [
              { label: 'RAW consumed', value: kgFormat(totalRaw), strong: true },
              { label: 'CLEAN produced', value: kgFormat(totalClean), strong: true },
              { label: 'Waste generated', value: kgFormat(totalWaste) },
              { label: 'Explained', value: kgFormat(totalClean.plus(totalWaste)) },
              {
                label: 'Unexplained',
                value: kgFormat(totalRaw.minus(totalClean).minus(totalWaste)),
                strong: true,
              },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'ref', header: 'Log' },
            { key: 'product', header: 'Product' },
            { key: 'raw', header: 'Raw kg', num: true },
            { key: 'clean', header: 'Clean kg', num: true },
            { key: 'yield', header: 'Yield', num: true },
            { key: 'status', header: 'Status' },
          ],
          rows: logs.map((log) => ({
            ref: log.logRef,
            product: log.product.legacyCode,
            raw: kgFormat(log.rawUsedKg),
            clean: kgFormat(log.cleanOutputKg),
            yield: toDecimal(log.rawUsedKg.toString()).gt(0) ? pct(log.cleanOutputKg.toString(), log.rawUsedKg.toString(), 2) : '—',
            status: log.status,
          })),
        },
        source: 'daily_cleaning_logs (raw_used_kg, clean_output_kg, waste grade kg, production_date)',
        signatures: ['Production supervisor', 'HOD milling'],
      };
    }

    /* ------------------------------------------------------------------ */
    case 'supplier-ledger': {
      const supplier = await db.supplier.findUniqueOrThrow({
        where: { id },
        select: {
          name: true, phone: true, city: true, state: true, isActive: true,
          supplierAdvances: { orderBy: { transactionDate: 'asc' }, select: { transactionRef: true, entryType: true, amountNgn: true, transactionDate: true, description: true } },
          stockPurchases: { orderBy: { purchaseDate: 'asc' }, select: { stockRef: true, purchaseDate: true, totalNgn: true, qtyKg: true, status: true } },
        },
      });
      const ledger = computeSupplierLedger(
        supplier.supplierAdvances.map((advance) => ({ ...advance, id: advance.transactionRef, amountNgn: advance.amountNgn.toString() })),
        supplier.stockPurchases.map((purchase) => ({ ...purchase, id: purchase.stockRef, totalNgn: purchase.totalNgn.toString(), qtyKg: purchase.qtyKg.toString() })),
      );
      return {
        title: 'Supplier ledger',
        reference: supplier.name,
        subtitle: `Advances and deliveries · ${supplier.isActive ? 'active' : 'inactive'}`,
        meta: [
          { label: 'Supplier', value: supplier.name },
          { label: 'Location', value: [supplier.city, supplier.state].filter(Boolean).join(', ') || '—' },
          { label: 'Prepaid advance', value: moneyNGN(ledger.prepaidAdvanceNgn) },
          { label: 'Trade creditor', value: moneyNGN(ledger.tradeCreditorNgn) },
        ],
        sections: [
          {
            title: 'Position',
            rows: [
              { label: 'Advances paid (net)', value: moneyNGN(ledger.totalAdvancesNetNgn), strong: true },
              { label: 'Deliveries approved', value: moneyNGN(ledger.totalDeliveredNgn), strong: true },
              { label: 'Delivered weight', value: kgFormat(ledger.totalDeliveredKg) },
              { label: 'Prepaid advance remaining', value: moneyNGN(ledger.prepaidAdvanceNgn) },
              { label: 'Unsettled trade creditor', value: moneyNGN(ledger.tradeCreditorNgn) },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'ref', header: 'Reference' },
            { key: 'date', header: 'Date' },
            { key: 'kind', header: 'Type' },
            { key: 'amount', header: 'Amount', num: true },
            { key: 'status', header: 'Status' },
          ],
          rows: [
            ...supplier.supplierAdvances.map((advance) => ({
              ref: advance.transactionRef,
              date: dmy(advance.transactionDate),
              kind: advance.entryType,
              amount: moneyNGN(advance.amountNgn),
              status: '—',
            })),
            ...supplier.stockPurchases.map((purchase) => ({
              ref: purchase.stockRef,
              date: dmy(purchase.purchaseDate),
              kind: `Delivery ${kgFormat(purchase.qtyKg)}`,
              amount: moneyNGN(purchase.totalNgn),
              status: purchase.status,
            })),
          ],
        },
        source: 'supplier_advances · stock_purchases · supplier-ledger-engine',
        signatures: ['Finance', 'Supplier acknowledgement'],
      };
    }

    /* ------------------------------------------------------------------ */
    case 'payable-ledger': {
      // The ledger is a read of the payable register through the same pure
      // function the Corporate Payables page and the tests use: obligation =
      // principal + markup, less settlements to the day, floored at zero, with
      // cancelled/written-off obligations kept on the table but out of totals.
      const asOf = new Date();
      const payables = await db.corporatePayable.findMany({
        orderBy: [{ status: 'asc' }, { dueDate: 'asc' }],
        select: {
          id: true, payableRef: true, creditorName: true, principalNgn: true, markupNgn: true, dueDate: true, status: true,
          settlements: { orderBy: { settlementDate: 'desc' }, select: { settlementRef: true, amountNgn: true, settlementDate: true } },
        },
      });
      const ledger = computePayableLedger(
        payables.map((p) => ({
          id: p.id,
          payableRef: p.payableRef,
          creditorName: p.creditorName,
          principalNgn: p.principalNgn.toString(),
          markupNgn: p.markupNgn.toString(),
          dueDate: p.dueDate,
          status: p.status as CorporatePayableRow['status'],
          settlements: p.settlements.map((s) => ({ amountNgn: s.amountNgn.toString(), settlementDate: s.settlementDate })),
        })),
        asOf,
      );

      return {
        title: 'Payable ledger',
        reference: 'Live corporate obligations',
        subtitle: `${ledger.openCount} open obligation(s) · ${payables.length} on the register · ${dmy(asOf)}`,
        meta: [
          { label: 'Obligation', value: moneyNGN(ledger.obligationNgn) },
          { label: 'Settled', value: moneyNGN(ledger.settledNgn) },
          { label: 'Outstanding', value: moneyNGN(ledger.outstandingNgn) },
          { label: 'Open obligations', value: String(ledger.openCount) },
        ],
        sections: [
          {
            title: 'Position — live obligations only (NGN)',
            rows: [
              { label: 'Total principal', value: moneyNGN(ledger.principalNgn) },
              { label: 'Total markup', value: moneyNGN(ledger.markupNgn) },
              { label: 'Total obligation (principal + markup)', value: moneyNGN(ledger.obligationNgn), strong: true },
              { label: 'Total settled', value: moneyNGN(ledger.settledNgn) },
              { label: 'Outstanding', value: moneyNGN(ledger.outstandingNgn), strong: true },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'ref', header: 'Payable' },
            { key: 'creditor', header: 'Creditor' },
            { key: 'obligation', header: 'Obligation', num: true },
            { key: 'settled', header: 'Settled', num: true },
            { key: 'outstanding', header: 'Outstanding', num: true },
            { key: 'due', header: 'Due' },
            { key: 'status', header: 'Status' },
          ],
          // Naira glyph only — the section states the currency once, and a
          // 7-column ledger has no room for "NGN" on every cell.
          rows: ledger.lines.map((line) => ({
            ref: line.payableRef,
            creditor: line.creditorName,
            obligation: moneyNGN(line.obligationNgn, { code: false }),
            settled: moneyNGN(line.settledNgn, { code: false }),
            outstanding: moneyNGN(line.outstandingNgn, { code: false }),
            due: dmy(line.dueDate),
            status: line.status.replaceAll('_', ' '),
          })),
        },
        source: 'corporate_payables (principal_ngn + markup_ngn) − payable_settlements (amount_ngn) · cancelled and written-off obligations excluded from totals',
        signatures: ['Finance manager', 'CFO'],
      };
    }

    /* ------------------------------------------------------------------ */
    case 'investment-report': {
      const investments = await db.investment.findMany({
        orderBy: [{ status: 'asc' }, { purchaseDate: 'desc' }],
        select: {
          assetName: true, assetType: true, currency: true, quantity: true, purchaseDate: true, purchaseUnitPrice: true,
          purchaseCost: true, currentUnitPrice: true, currentValue: true, status: true, description: true,
        },
      });
      const active = investments.filter((investment) => investment.status === 'ACTIVE');
      const cost = active.reduce((total, investment) => total.plus(toDecimal(investment.purchaseCost.toString())), new Decimal(0));
      const value = active.reduce((total, investment) => total.plus(toDecimal(investment.currentValue.toString())), new Decimal(0));
      return {
        title: 'Investment report',
        reference: 'Portfolio as at today',
        subtitle: `${active.length} active position(s)`,
        meta: [
          { label: 'Positions', value: String(investments.length) },
          { label: 'Active cost', value: moneyNGN(cost) },
          { label: 'Current value', value: moneyNGN(value) },
          { label: 'Unrealised P&L', value: moneyNGN(value.minus(cost)) },
        ],
        sections: [
          {
            title: 'Portfolio',
            rows: [
              { label: 'Cost of active positions', value: moneyNGN(cost), strong: true },
              { label: 'Current value', value: moneyNGN(value), strong: true },
              { label: 'Unrealised gain / (loss)', value: moneyNGN(value.minus(cost)) },
              { label: 'Return', value: cost.gt(0) ? pct(value.minus(cost), cost, 2) : '—' },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'asset', header: 'Asset' },
            { key: 'type', header: 'Type' },
            { key: 'units', header: 'Units', num: true },
            { key: 'cost', header: 'Cost', num: true },
            { key: 'value', header: 'Current value', num: true },
            { key: 'pnl', header: 'P&L', num: true },
            { key: 'status', header: 'Status' },
          ],
          rows: investments.map((investment) => ({
            asset: investment.assetName,
            type: investment.assetType.replaceAll('_', ' '),
            units: investment.quantity ? toDecimal(investment.quantity.toString()).toFixed(2) : '—',
            cost: moneyNGN(investment.purchaseCost),
            value: moneyNGN(investment.currentValue),
            pnl: moneyNGN(toDecimal(investment.currentValue.toString()).minus(toDecimal(investment.purchaseCost.toString()))),
            status: investment.status,
          })),
        },
        source: 'investments (quantity, purchase_cost, current_value, current_unit_price)',
        signatures: ['Treasury', 'Director'],
      };
    }
  }
}
