/**
 * ============================================================================
 *  EXPORT SHEETS — the letterhead layouts of the four customer-facing documents
 *  ---------------------------------------------------------------------------
 *  Invoice, packing slip, wire-transfer letter and shipment acknowledgment all
 *  print on the company's export letterhead. Each one is described here as a
 *  plain data object — every string already computed from the ledger by the
 *  loader — so the renderer is a pure function of the sheet and a snapshot can
 *  never disagree with the screen.
 *
 *  Nothing in this file reads the database. Numbers arrive pre-formatted: the
 *  loader owns rounding, this file owns wording.
 *
 *  The descriptions in GRADE_FAMILY and EXPORT_TERMS mirror the company's
 *  standard export paperwork as issued on its own sample documents. They are
 *  company policy text, not ledger facts, and are the only strings on these
 *  sheets that do not come from a column.
 * ============================================================================
 */

/** Standard shipping-bag tare. Gross weight = net + bags × tare. */
export const BAG_TARE_KG = 0.12;

/** Trade description per product grade, as printed on the commercial invoice. */
export const GRADE_FAMILY: Record<string, string> = {
  GR_I: 'NIGERIAN GUM ARABIC',
  GR_II: 'NIGERIAN GUM ARABIC',
  GR_II_SPECIAL: 'NIGERIAN GUM ARABIC',
  PP: 'NIGERIAN GUM ARABIC POWDER',
};

/** Standard export terms printed on the commercial invoice. */
export const EXPORT_TERMS: readonly string[] = [
  'Payment Terms: 100% against scan of shipping documents.',
  'Goods are of Nigerian origin.',
  'Bank charges outside the sending country are for the account of the buyer.',
  'Documentation includes Bill of Lading, Certificate of Origin, and Phytosanitary Certificate.',
];

/** Documents that accompany every shipment, per the acknowledgment letter. */
export const EXPORT_DOCUMENTS: readonly string[] = [
  'Original Clean Shipped on Board Bill of Lading',
  'Certificate of Origin (Nigerian Chamber of Commerce)',
  'Phytosanitary Certificate',
  'Commercial Invoice & Packing List',
];

export const EXPORT_CONTACT_EMAIL = 'hello@pluckagroallied.com';

/**
 * `GR_I` → `GR-I`, `GR_II` → `GR-II`, `GR_II_SPECIAL` → `GR-II Special`,
 * `PP` → `PP`.
 *
 * The catalogue encodes grades with underscores: the leading letter pair and the
 * Roman numeral are hyphenated, and any trailing qualifier is a plain word after
 * a space. Roman numerals are kept upper-case; the qualifier is title-cased.
 */
export function gradeLabel(grade: string): string {
  const parts = grade.split('_').filter(Boolean);
  if (parts.length === 0) return grade;
  const head = parts[0] ?? grade;
  const numeral = parts[1];
  const rest = parts.slice(2);
  const core = numeral ? `${head}-${numeral}` : head;
  const qualifier = rest.map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`).join(' ');
  return qualifier ? `${core} ${qualifier}` : core;
}

/** `NIGERIAN GR-I` — the consignment line on the packing slip. */
export function consignmentDescription(grade: string): string {
  return `NIGERIAN ${gradeLabel(grade)}`;
}

/** `01 Apr, 2026` — the invoice date style. */
export function dateCompact(date: Date): string {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${day} ${months[date.getUTCMonth()]}, ${date.getUTCFullYear()}`;
}

/** `01 April, 2026` — the letter date style. */
export function dateLong(date: Date): string {
  const months = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${day} ${months[date.getUTCMonth()]}, ${date.getUTCFullYear()}`;
}

export interface ExportParty {
  name: string;
  lines: string[];
}

export interface ExportSignatory {
  /** `FOR: PLUCK AGRO ALLIED LIMITED` */
  forLine: string;
  name: string;
  role: string;
}

interface SheetBase {
  signatory: ExportSignatory;
  /** Provenance, shown on screen but kept off the printed sheet. */
  source: string;
}

export interface InvoiceSheet extends SheetBase {
  kind: 'invoice';
  heading: 'INVOICE';
  billTo: ExportParty;
  shipTo: ExportParty;
  details: Array<{ label: string; value: string }>;
  line: {
    /** Description cell, one line per row: name, category, packaging, container volume. */
    description: string[];
    quantity: string;
    unitPrice: string;
    amount: string;
  };
  totals: Array<{ label: string; value: string; emphasis?: 'strong' | 'grand' }>;
  /** Grand total spelled out, e.g. "TWO HUNDRED ... US DOLLARS ONLY". */
  totalInWords: string;
  /** Currency ISO code, for the words line and the PDF header. */
  currency: string;
  terms: readonly string[];
}

export interface PackingSlipSheet extends SheetBase {
  kind: 'packing-slip';
  heading: 'EXPORT PACKING SLIP';
  reference: string;
  consignee: ExportParty;
  summary: Array<{ label: string; value: string }>;
  narrative: string;
  columns: readonly string[];
  rows: string[][];
  /** Spanning footer row: metric-ton totals under the weight columns. */
  tonnageTotals: { label: string; net: string; gross: string };
}

export interface WireTransferSheet extends SheetBase {
  kind: 'wire-transfer';
  heading: string;
  dateline: Array<{ label: string; value: string }>;
  addressee: ExportParty;
  subject: string;
  salutation: string;
  paragraphs: string[];
  coordinates: Array<{ label: string; value: string }>;
}

export interface ShipmentAcknowledgmentSheet extends SheetBase {
  kind: 'export-order';
  dateLine: string;
  consignee: ExportParty;
  subject: string;
  salutation: string;
  paragraphs: string[];
  documentsHeading: string;
  documents: readonly string[];
  closing: string[];
  pageFooter: string;
}

export type ExportSheet = InvoiceSheet | PackingSlipSheet | WireTransferSheet | ShipmentAcknowledgmentSheet;
