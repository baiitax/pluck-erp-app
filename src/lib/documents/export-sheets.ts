/**
 * ============================================================================
 *  EXPORT SHEET BUILDERS — the four PO documents, from the ledger
 *  ---------------------------------------------------------------------------
 *  Invoice, packing slip, wire-transfer letter and shipment acknowledgment are
 *  built here from one read of the purchase order and everything attached to
 *  it. Each returns an `ExportSheet` (see export-sheet.ts) whose strings are
 *  already formatted, so the renderer only lays them out.
 *
 *  Rules this file keeps:
 *    • A figure is only printed if a column holds it. Bags come from the PO's
 *      bag count when recorded, else the sum of its dispatches' bags; where
 *      neither exists the packing line is omitted rather than guessed.
 *    • Two things are policy, not ledger: the shipping-bag tare (GROSS = net +
 *      bags × tare) and the standard terms text. Both are named constants in
 *      export-sheet.ts so a change is a visible one-line edit.
 *    • The customer's address is printed from their record. Norevo's country is
 *      stored as "Nigeria" — a data fault fixed separately; the document prints
 *      what the record holds and never "corrects" it silently.
 * ============================================================================
 */

import { amountInWords } from '@/lib/amount-in-words';
import { Decimal, kgFormat, moneyUSD, toDecimal } from '@/lib/money';
import { db } from '@/lib/db';
import {
  BAG_TARE_KG,
  EXPORT_DOCUMENTS,
  EXPORT_TERMS,
  GRADE_FAMILY,
  consignmentDescription,
  dateCompact,
  dateLong,
  gradeLabel,
  type ExportParty,
  type ExportSheet,
  type ExportSignatory,
  type InvoiceSheet,
  type PackingSlipSheet,
  type ShipmentAcknowledgmentSheet,
  type WireTransferSheet,
} from '@/lib/documents/export-sheet';

const CURRENCY_SYMBOL: Record<string, string> = { USD: '$', NGN: '₦' };

/** `$213,400.00` — plain, with the symbol, no ISO code. */
function moneyPlain(value: Decimal | string, currency: string): string {
  const body = moneyUSD(typeof value === 'string' ? value : value.toFixed(2), { code: false });
  return `${CURRENCY_SYMBOL[currency] ?? ''}${body.replace(/^\$/, '')}`;
}

/** `44,000.00 kg` → `44,000.00 KG`. */
function kgUpper(value: Decimal | string, decimals = 2): string {
  return kgFormat(value, { unit: '', decimals }).replace(/,/g, ',') + ' KG';
}

/** Metric tonnes, three decimals: `44.000 MT`. */
function mt(value: Decimal | string): string {
  return `${toDecimal(value).div(1000).toFixed(3)} MT`;
}

function partyLines(customer: {
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
}): string[] {
  return [customer.addressLine1, customer.addressLine2, customer.city, customer.state, customer.country]
    .map((line) => (line ?? '').trim())
    .filter(Boolean);
}

async function readPurchaseOrder(id: string) {
  const po = await db.purchaseOrder.findUniqueOrThrow({
    where: { id },
    select: {
      id: true, poNumber: true, poDate: true, currency: true, qtyKg: true, bagsCount: true, bagSizeKg: true,
      unitPrice: true, freightAmount: true, totalAmount: true, incoterms: true, status: true,
      customer: {
        select: {
          buyerName: true, companyName: true, addressLine1: true, addressLine2: true,
          city: true, state: true, country: true,
        },
      },
      product: { select: { legacyCode: true, name: true, grade: true } },
      receivingBank: {
        select: { bankName: true, accountName: true, accountNumber: true, swiftCode: true, sortCode: true, intermediaryBank: true, bankAddress: true, currency: true, notes: true },
      },
      dispatches: { select: { bagsCount: true, qtyKg: true, containerNo: true } },
      approvedBy: { select: { fullName: true, role: true } },
    },
  });

  // Bags: the PO's own count first, else what the dispatches loaded. Never a
  // computed guess — a shipment with no recorded bag count prints no packing.
  const dispatchBags = po.dispatches.reduce((total, dispatch) => total + dispatch.bagsCount, 0);
  const bags = po.bagsCount ?? (dispatchBags > 0 ? dispatchBags : null);
  // Bag size: the column when set, else the net weight spread over the bags
  // (44,000 kg over 1,760 bags is 25 kg per bag — arithmetic, not a guess).
  const bagSizeKg = po.bagSizeKg
    ? toDecimal(po.bagSizeKg.toString())
    : bags
      ? toDecimal(po.qtyKg.toString()).div(bags)
      : null;
  // Containers: one per dispatch. A dispatch is one truck load to one container
  // slot and the container number itself is not recorded on any dispatch here,
  // so the container count is the dispatch count — never a de-duplicated guess.
  const containers = po.dispatches.length > 0 ? po.dispatches.length : null;

  return { po, bags, bagSizeKg, containers };
}

function signatoryFor(approvedBy: { fullName: string; role: string } | null): ExportSignatory {
  return {
    forLine: 'FOR: PLUCK AGRO ALLIED LIMITED',
    name: approvedBy?.fullName ?? 'Musaddiq Ado Bala Talle',
    role: 'Managing Director',
  };
}

/** `NIGERIAN GUM ARABIC` family, with a safe fallback to the product name. */
function familyFor(grade: string, productName: string): string {
  return GRADE_FAMILY[grade] ?? productName.toUpperCase();
}

export async function buildInvoiceSheet(id: string): Promise<InvoiceSheet> {
  const { po, bags, bagSizeKg, containers } = await readPurchaseOrder(id);
  const currency = po.currency;
  const qty = toDecimal(po.qtyKg.toString());
  const unitPrice = toDecimal(po.unitPrice.toString());
  const amount = qty.times(unitPrice);
  const freight = toDecimal(po.freightAmount.toString());
  const total = toDecimal(po.totalAmount.toString());
  const customer = po.customer;
  const grade = String(po.product.grade);

  const description: string[] = [familyFor(grade, po.product.name), `Category: ${gradeLabel(grade)}`];
  if (bags && bagSizeKg) description.push(`Packaging: ${bags} Bags x ${bagSizeKg.toFixed(0)}kg`);
  if (containers) description.push(`Volume: ${containers} x 20ft Container`);

  const name = (customer.companyName ?? customer.buyerName).toUpperCase();
  const billTo: ExportParty = { name, lines: partyLines(customer) };

  return {
    kind: 'invoice',
    heading: 'INVOICE',
    billTo,
    shipTo: { name, lines: ['Same as Billing Address'] },
    details: [
      { label: 'Invoice No:', value: `PLC-${po.poNumber}` },
      { label: 'Date:', value: dateCompact(po.poDate) },
      { label: 'PO Ref:', value: po.poNumber },
    ],
    line: {
      description,
      quantity: `${kgFormat(qty, { unit: '', decimals: 2 })} Kg`,
      unitPrice: moneyPlain(unitPrice, currency),
      amount: moneyPlain(amount, currency),
    },
    totals: [
      { label: 'Sub Total', value: moneyPlain(amount, currency) },
      { label: 'Freight/Ins', value: moneyPlain(freight, currency) },
      { label: 'GRAND TOTAL', value: moneyPlain(total, currency), emphasis: 'grand' },
    ],
    totalInWords: amountInWords(total, currency),
    currency,
    terms: EXPORT_TERMS,
    signatory: signatoryFor(po.approvedBy),
    source: 'purchase_orders (qty_kg, unit_price, freight_amount, total_amount) · customers · products · dispatches (bags_count)',
  };
}

export async function buildPackingSlipSheet(id: string): Promise<PackingSlipSheet> {
  const { po, bags, bagSizeKg, containers } = await readPurchaseOrder(id);
  const qty = toDecimal(po.qtyKg.toString());
  const gross = bags ? qty.plus(BAG_TARE_KG * bags) : null;
  const customer = po.customer;
  const grade = String(po.product.grade);

  const consignee: ExportParty = { name: (customer.companyName ?? customer.buyerName).toUpperCase(), lines: partyLines(customer) };

  const bagText = bags ? `${bags.toLocaleString('en-US')} bags` : 'the consignment';
  const bagSizeText = bagSizeKg ? `Each bag has a net weight of ${bagSizeKg.toFixed(0)} KG.` : '';
  // The parenthetical names the trade family. The product's own name is the
  // grade code on this catalogue ("GR-I"), which would read "NIGERIAN GR-I
  // (GR-I)", so the family word is used when the name adds nothing.
  const gradeInText = consignmentDescription(grade);
  // GRADE_FAMILY holds the trade description in Title Case where the invoice
  // prints it in capitals; the narrative sits in running text.
  const familyWord = (GRADE_FAMILY[grade] ?? 'GUM ARABIC').toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const narrative = [
    `This shipment consists of ${bagText} of ${gradeInText} (${familyWord}).`,
    `Total Net Weight is exactly ${kgFormat(qty, { unit: '', decimals: 2 })} KG${containers ? `, loaded into ${containers} maritime containers.` : '.'}`,
    bagSizeText,
  ]
    .filter(Boolean)
    .join(' ');

  const summary = [
    { label: 'Date', value: dateCompact(po.poDate) },
    { label: 'PO Number', value: po.poNumber },
    { label: 'Total Volume', value: containers ? `${containers} x 20FT FCL` : '—' },
    { label: 'Incoterms', value: po.incoterms },
  ];

  const rows = [
    [
      '1',
      consignmentDescription(grade),
      bags ? bags.toLocaleString('en-US') : '—',
      kgFormat(qty, { unit: '', decimals: 2 }),
      gross ? kgFormat(gross, { unit: '', decimals: 2 }) : '—',
    ],
  ];

  return {
    kind: 'packing-slip',
    heading: 'EXPORT PACKING SLIP',
    reference: `PLC-EXP-${po.poNumber}`,
    consignee,
    summary,
    narrative,
    columns: ['S/N', 'DESCRIPTION', 'QTY/BAGS', 'NET WT (KG)', 'GROSS WT (KG)'],
    rows,
    tonnageTotals: {
      label: 'TOTAL WEIGHT IN METRIC TONS (MT)',
      net: mt(qty),
      gross: gross ? mt(gross) : '—',
    },
    signatory: { ...signatoryFor(po.approvedBy), role: 'Managing Director / Authorized Signatory' },
    source: 'purchase_orders (qty_kg, bags_count, bag_size_kg, incoterms) · dispatches (bags_count) · customers · products',
  };
}

export async function buildWireTransferSheet(id: string): Promise<WireTransferSheet> {
  const { po, bags, bagSizeKg, containers } = await readPurchaseOrder(id);
  const customer = po.customer;
  const currency = po.currency;
  const qty = toDecimal(po.qtyKg.toString());
  const total = toDecimal(po.totalAmount.toString());
  const grade = String(po.product.grade);
  const bank = po.receivingBank;

  const mtText = qty.div(1000).toFixed(2);
  const containerText = containers ? `${containers} x 20ft FCL` : 'full container load';
  const packText = bags && bagSizeKg ? `, ${bags.toLocaleString('en-US')} bags of ${bagSizeKg.toFixed(0)} kg` : '';

  const coordinates = [
    { label: 'CORRESPONDENT BANK', value: bank?.intermediaryBank?.trim() || '—' },
    { label: 'BENEFICIARY BANK', value: bank?.bankName ?? '—' },
    { label: 'BANK ADDRESS', value: bank?.bankAddress?.trim() || '—' },
    { label: 'ACCOUNT NAME', value: bank?.accountName ?? '—' },
    { label: 'ACCOUNT NUMBER', value: bank?.accountNumber ?? '—' },
    { label: 'SWIFT / BIC CODE', value: bank?.swiftCode ?? '—' },
    { label: 'IBAN / SORT CODE', value: bank?.sortCode ?? '—' },
    { label: 'TOTAL INVOICE VALUE', value: `${moneyPlain(total, currency)} ${currency}` },
  ];

  return {
    kind: 'wire-transfer',
    heading: 'WIRE TRANSFER INSTRUCTIONS',
    dateline: [
      { label: 'Date', value: dateLong(po.poDate) },
      { label: 'Ref', value: `PLC/BANK/PO-${po.poNumber}` },
    ],
    addressee: { name: (customer.companyName ?? customer.buyerName).toUpperCase(), lines: partyLines(customer) },
    subject: `SUBJECT: WIRE TRANSFER INSTRUCTIONS FOR ORDER #${po.poNumber}`,
    salutation: `Dear ${customer.buyerName},`,
    paragraphs: [
      `Please find the official banking coordinates for the settlement of your order of ${familyFor(grade, po.product.name)} (${gradeLabel(grade)}).`,
      `Total shipment volume is approximately ${mtText} Metric Tons (${containerText})${packText}.`,
    ],
    coordinates,
    signatory: signatoryFor(po.approvedBy),
    source: 'purchase_orders (total_amount, qty_kg) · bank_accounts (receiving_bank_id: account_*, swift_code, sort_code, bank_address, intermediary_bank) · customers',
  };
}

export async function buildShipmentAcknowledgmentSheet(id: string): Promise<ShipmentAcknowledgmentSheet> {
  const { po, bags, bagSizeKg, containers } = await readPurchaseOrder(id);
  const customer = po.customer;
  const currency = po.currency;
  const qty = toDecimal(po.qtyKg.toString());
  const total = toDecimal(po.totalAmount.toString());
  const grade = String(po.product.grade);

  const consignee: ExportParty = { name: (customer.companyName ?? customer.buyerName).toUpperCase(), lines: partyLines(customer) };

  const kgText = kgFormat(qty, { unit: '', decimals: 0 }).replace(/,/g, ',') + ' Kg';
  const containerText = containers ? `${containers} x 20ft Full Container Load(s)` : 'full container load(s)';
  const bagText = bags && bagSizeKg ? `${bagSizeKg.toFixed(0)}kg high-density bags` : 'export-grade bags';

  const paragraphs = [
    'We are pleased to confirm the processing and readiness of your export order. Pluck Agro Allied Limited adheres to the highest international phytosanitary and quality standards for Nigerian agricultural products.',
    `The consignment consists of ${familyFor(grade, po.product.name)} (${gradeLabel(grade)}), totaling ${kgText}. This load is optimized for approximately ${containerText}. The total agreed value for this shipment is ${currency} ${moneyPlain(total, currency)}.`,
    `All products have been packaged in ${bagText} suitable for maritime transit to ensure product integrity upon arrival at your port of discharge.`,
  ];

  return {
    kind: 'export-order',
    dateLine: dateLong(po.poDate),
    consignee,
    subject: `RE: SHIPMENT ACKNOWLEDGMENT - ORDER REF: PLC-EXP-${po.poNumber}`,
    salutation: 'Dear Sir/Madam,',
    paragraphs,
    documentsHeading: 'DOCUMENTATION ENCLOSED:',
    documents: EXPORT_DOCUMENTS,
    closing: [],
    pageFooter: 'Pluck Agro Allied Limited - Official Export Document - Page 1/1',
    signatory: signatoryFor(po.approvedBy),
    source: 'purchase_orders (qty_kg, total_amount, bags_count, bag_size_kg, incoterms) · customers · products · dispatches',
  };
}

/** Dispatch by document type. Returns null for a type that is not an export sheet. */
export async function buildExportSheet(type: string, id: string): Promise<ExportSheet | null> {
  switch (type) {
    case 'po-invoice': return buildInvoiceSheet(id);
    case 'po-packing-slip': return buildPackingSlipSheet(id);
    case 'po-terms': return buildWireTransferSheet(id);
    case 'po-export-order': return buildShipmentAcknowledgmentSheet(id);
    default: return null;
  }
}
