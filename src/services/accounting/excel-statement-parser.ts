/**
 * ============================================================================
 *  EXCEL BANK STATEMENT PARSER — Pluck Agro canonical statement engine
 *  ---------------------------------------------------------------------------
 *  Turns a bank's .xlsx / .xls / .csv statement into canonical, Decimal-safe
 *  rows with row-level provenance and a running-balance continuity proof.
 *
 *  Design contract:
 *    · ZERO floating-point arithmetic on money. Every amount travels as a
 *      cleaned string and enters Decimal.js (`toDecimal`), ROUND_HALF_UP, 2dp.
 *    · Excel numeric dates are decoded in UTC — never via `new Date(serial)`
 *      in local time, which shifts a date by a day for half the planet.
 *    · Everything the importer *skips* is reported, never silently dropped:
 *      pre-header summary lines, "Opening Balance B/F", "Closing Balance",
 *      "Total" footers, blank rows, unparseable dates, both-sided rows.
 *    · Fully deterministic: parse(parse(x)) produces identical rows and
 *      fingerprints, which is what makes re-upload dedupe exact.
 *
 *  Canonical 7-column arrangement (sheet `Bank_Statement_Upload`):
 *    1 Transaction Date   2 Value Date   3 Narration / Description
 *    4 Reference / Session ID   5 Debit (Money Out)   6 Credit (Money In)
 *    7 Running Balance
 *  plus Single Signed Amount Mode (one `Amount` column, optionally with a
 *  DR/CR indicator column).
 * ============================================================================
 */

import { createHash } from 'node:crypto';

import { Decimal, toDecimal, money } from '@/lib/money';
import { readXlsx, XlsxError } from '@/lib/xlsx-reader';

// ---------------------------------------------------------------------------
//  0. Constants & canonical shapes
// ---------------------------------------------------------------------------

export const STATEMENT_MAX_BYTES = 10 * 1024 * 1024; // 10 MB
export const STATEMENT_MAX_ROWS = 10_000;

/** The canonical column arrangement the template ships with. */
export const CANONICAL_STATEMENT_COLUMNS = [
  { key: 'transactionDate', header: 'Transaction Date', required: true, hint: 'DD/MM/YYYY or YYYY-MM-DD' },
  { key: 'valueDate', header: 'Value Date', required: false, hint: 'Optional; defaults to the transaction date' },
  { key: 'narration', header: 'Narration / Description', required: true, hint: 'Bank transaction particulars' },
  { key: 'reference', header: 'Reference / Session ID', required: false, hint: 'NIP Session ID / Cheque / SWIFT Ref' },
  { key: 'debit', header: 'Debit (Money Out)', required: false, hint: 'Outflow amount — dual-column mode' },
  { key: 'credit', header: 'Credit (Money In)', required: false, hint: 'Inflow amount — dual-column mode' },
  { key: 'runningBalance', header: 'Running Balance', required: false, hint: 'Closing balance after this line' },
] as const;

export type CanonicalKey = (typeof CANONICAL_STATEMENT_COLUMNS)[number]['key'] | 'amount' | 'drCrIndicator';

/** A user-confirmed (or auto-detected) mapping from spreadsheet column → canonical role. */
export interface StatementColumnMap {
  transactionDate?: number;
  valueDate?: number;
  narration?: number;
  reference?: number;
  debit?: number;
  credit?: number;
  amount?: number;
  drCrIndicator?: number;
  runningBalance?: number;
}

export type DateOrder = 'AUTO' | 'DD_MM_YYYY' | 'YYYY_MM_DD' | 'MM_DD_YYYY';
export type ExcludeDateOrder = Exclude<DateOrder, 'AUTO'>;
export type AmountMode = 'DUAL' | 'SINGLE';

export interface StatementParseOptions {
  /** Sheet name to read (default: the first sheet with rows). */
  sheetName?: string;
  /** 1-based header row override; when omitted the discovery scan decides. */
  headerRowNumber?: number;
  /** Date-order preference (AUTO probes DD/MM then MM/DD then ISO). */
  dateOrder?: DateOrder;
  /** Dual Debit/Credit columns vs a single signed Amount column. */
  amountMode?: AmountMode;
  /** Explicit column map override (wizard "column mapping"). */
  columnMap?: StatementColumnMap;
  /** When true, a running-balance break rejects the row instead of warning. */
  strictBalance?: boolean;
  /** Prior statement closing balance, to detect a gap/overlap. */
  priorClosingBalance?: string | null;
  priorClosingDate?: string | null;
}

export type StatementRowStatus = 'NEW' | 'DUPLICATE' | 'MATH_WARNING' | 'INVALID_ROW';

export interface ParsedStatementLine {
  /** 1-based Excel row the line was read from. */
  excelRowNumber: number;
  txDate: string; // ISO yyyy-mm-dd
  valueDate: string | null;
  rawDateText: string;
  description: string;
  reference: string | null;
  direction: 'INFLOW' | 'OUTFLOW';
  debitAmount: string;
  creditAmount: string;
  amount: string;
  runningBalance: string | null;
  /** actual minus expected running balance (0.00 when it reconciles). */
  balanceCheckDelta: string;
  /** Deterministic de-dupe sequence within the file for identical signatures. */
  intraDaySeq: number;
  /** Deterministic fingerprint key (no bankAccountId — applied at import). */
  localFingerprint: string;
}

export interface StatementRowIssue {
  excelRowNumber: number;
  kind: 'INFORMATIONAL' | 'INVALID_DATE' | 'INVALID_AMOUNT' | 'BOTH_SIDED' | 'ZERO_AMOUNT' | 'NO_AMOUNT' | 'BALANCE_BREAK' | 'OUT_OF_ORDER' | 'IGNORED_NON_TRANSACTION';
  severity: 'error' | 'warning' | 'info';
  message: string;
  raw?: string[];
}

export interface ParsedStatement {
  ok: boolean;
  error?: string;
  /** Which sheet rows came from, and every sheet present in the workbook. */
  sheetName: string;
  sheets: string[];
  /** 1-based row the header was found on. */
  headerRowNumber: number;
  detectedHeaderRow: number;
  columnMap: StatementColumnMap;
  amountMode: AmountMode;
  dateOrderUsed: Exclude<DateOrder, 'AUTO'>;
  /** Rows scanned before the header (bank title block). */
  preambleRows: number;
  /** Non-transaction rows intentionally skipped (Opening/Closing/Total/blank). */
  ignoredRows: StatementRowIssue[];
  /** Rejected rows (invalid date/amount, both-sided, zero). */
  rejectedRows: StatementRowIssue[];
  /** Warnings on accepted rows (balance break, ordering). */
  warnings: StatementRowIssue[];
  rows: ParsedStatementLine[];
  counts: {
    considered: number;
    accepted: number;
    rejected: number;
    ignored: number;
    warnings: number;
  };
  totals: {
    debits: string;
    credits: string;
    net: string;
    openingBalance: string | null;
    closingBalance: string | null;
  };
  dateRange: { from: string; to: string } | null;
  /** Chronological direction of the spreadsheet (ascending oldest-first, or descending). */
  ordering: 'ASC' | 'DESC' | 'UNKNOWN';
  /** Running-balance proof. */
  continuity: {
    checked: boolean;
    passed: boolean;
    breaks: number;
    firstBreak: { excelRowNumber: number; expected: string; actual: string; delta: string } | null;
    /** Prior-upload comparison (gap/overlap detection). */
    priorClosingBalance: string | null;
    impliedOpeningBalance: string | null;
    priorComparison:
      | null
      | { status: 'CONTINUES'; message: string }
      | { status: 'GAP_OR_OVERLAP'; message: string }
      | { status: 'NO_PRIOR_STATEMENT'; message: string };
  };
}

// ---------------------------------------------------------------------------
//  1. Cell normalisation — dates, amounts, DR/CR
// ---------------------------------------------------------------------------

/** Excel serial → ISO date, UTC, zero timezone shift. Serial 25569 = 1970-01-01. */
export function excelSerialToIsoUtc(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2958465) return null;
  // Excel's 1900 system carries a phantom 1900-02-29; for dates after that the
  // 25569 epoch (1970-01-01) is correct. Serial 60 is the phantom itself.
  if (serial === 60) return null;
  const dayMs = 86_400_000;
  const ms = Math.round((serial - 25569) * dayMs);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;

function validIso(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  // Round-trip through UTC proves it is a real calendar day (e.g. 31/02 fails).
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export interface DateParseResult {
  iso: string | null;
  /** Order this string was interpreted in, when ambiguous. */
  order: Exclude<DateOrder, 'AUTO'> | null;
}

/**
 * Parse a date cell. Accepts: ISO (2026-04-01), DD/MM/YYYY, DD-MM-YYYY,
 * DD.MM.YYYY, DD-MMM-YYYY (01-Apr-2026), DD MMM YYYY, Excel serial numbers
 * (numeric or numeric-as-text), and ISO datetime strings ("2026-04-01T00:00:00").
 *
 * `preferred` disambiguates a slash date: 03/04/2026 is 3 April under
 * DD_MM_YYYY and 4 March under MM_DD_YYYY. Under AUTO a day-part > 12 settles
 * the order; a fully ambiguous string is read DD/MM (the Nigerian convention).
 */
export function parseStatementDateCell(raw: string | number | undefined | null, preferred: DateOrder = 'AUTO'): DateParseResult {
  if (raw === undefined || raw === null) return { iso: null, order: null };
  const s = String(raw).trim();
  if (s === '') return { iso: null, order: null };

  // Excel serial — numeric, or a numeric string in the modern serial range.
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n >= 20000 && n <= 60000) {
      const iso = excelSerialToIsoUtc(n);
      if (iso) return { iso, order: null };
    }
  }

  // ISO date or datetime: 2026-04-01 or 2026-04-01T00:00:00Z
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (iso) {
    const v = validIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (v) return { iso: v, order: 'YYYY_MM_DD' };
  }

  // Numeric slash/dash/dot date: could be DD/MM/YYYY or MM/DD/YYYY.
  const num = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(s);
  if (num) {
    const a = Number(num[1]);
    const b = Number(num[2]);
    let y = Number(num[3]);
    if (num[3]!.length === 2) y += y >= 70 ? 1900 : 2000;
    // Year-first handled above; here the year is last.
    // A part > 12 settles the order unambiguously: b>12 means the first part is
    // the day (DD/MM), a>12 means the first part is the month (MM/DD). Return
    // the order actually attempted even when the day is invalid, so the caller
    // can name the right convention in the error.
    // The first part is the day when the first part itself is > 12 (13/04 is
    // 13 April), and the second part is the day when the second part is > 12
    // (04/13 is 13 April). Getting this backwards turned every 13 April into
    // an invalid date.
    // a > 12 ⇒ the first part can only be a day (DD/MM); b > 12 ⇒ the second
    // part can only be a day (MM/DD). validIso takes (year, month, day).
    if (a > 12) return { iso: validIso(y, b, a), order: 'DD_MM_YYYY' };
    if (b > 12) return { iso: validIso(y, a, b), order: 'MM_DD_YYYY' };
    if (preferred === 'MM_DD_YYYY') return { iso: validIso(y, a, b), order: 'MM_DD_YYYY' };
    if (preferred === 'DD_MM_YYYY') return { iso: validIso(y, b, a), order: 'DD_MM_YYYY' };
    // AUTO with both parts <= 12: ambiguous. Prefer the interpretation that
    // yields a real calendar day; both usually do, then DD/MM (Nigeria/UK).
    const dmy = validIso(y, b, a);
    if (dmy) return { iso: dmy, order: 'DD_MM_YYYY' };
    const mdy = validIso(y, a, b);
    if (mdy) return { iso: mdy, order: 'MM_DD_YYYY' };
    return { iso: null, order: 'DD_MM_YYYY' };
  }

  // DD-MMM-YYYY / DD MMM YYYY / DD/MMM/YYYY — "01-Apr-2026"
  const named = /^(\d{1,2})[\s\-/.]?([A-Za-z]{3,9})[\s\-/.]?(\d{2,4})$/.exec(s)
    ?? /^([A-Za-z]{3,9})[\s\-/.]?(\d{1,2}),?[\s\-/.]?(\d{2,4})$/.exec(s);
  if (named) {
    let d: number; let mon: string; let yy: number;
    if (/^\d/.test(named[1]!)) {
      d = Number(named[1]); mon = named[2]!; yy = Number(named[3]);
    } else {
      mon = named[1]!; d = Number(named[2]); yy = Number(named[3]);
    }
    const mi = MONTHS.indexOf(mon.slice(0, 3).toLowerCase() as (typeof MONTHS)[number]);
    if (mi >= 0) {
      if (String(yy).length === 2) yy += yy >= 70 ? 1900 : 2000;
      return { iso: validIso(yy, mi + 1, d), order: null };
    }
  }

  return { iso: null, order: null };
}

export interface AmountParseResult {
  /** Cleaned decimal string ("-1250.00"), or null when the cell is blank. */
  value: string | null;
  /** DR/CR suffix or sign hint found in the cell, if any. */
  indicator: 'DR' | 'CR' | null;
  /** A bare "DR"/"CR" cell (indicator column), with no number. */
  bareIndicator: 'DR' | 'CR' | null;
  ok: boolean;
}

/**
 * Clean a money cell into a Decimal-safe string. Handles:
 *   ₦1,250,400.50   NGN 1,250,400.50   USD 213,400.00   $213,400.00
 *   (45,000.00)  → -45000.00     1,250.00 DR → -1250.00     1,250.00 CR → +1250.00
 *   1.250,50 (Euro-style)  not expected in Nigerian exports and left to fail loud.
 */
export function parseStatementAmountCell(raw: string | number | undefined | null): AmountParseResult {
  if (raw === undefined || raw === null) return { value: null, indicator: null, bareIndicator: null, ok: true };
  const s = String(raw).trim();
  if (s === '' || s === '-' || s === '--' || s === '–' || s.toLowerCase() === 'nil' || s.toLowerCase() === 'n/a') {
    return { value: null, indicator: null, bareIndicator: null, ok: true };
  }
  const upper = s.toUpperCase();
  if (upper === 'DR' || upper === 'D' || upper === 'DEBIT') return { value: null, indicator: 'DR', bareIndicator: 'DR', ok: true };
  if (upper === 'CR' || upper === 'C' || upper === 'CREDIT') return { value: null, indicator: 'CR', bareIndicator: 'CR', ok: true };

  let indicator: 'DR' | 'CR' | null = null;
  let body = s;

  // Trailing or leading DR / CR token.
  const trail = /\b(DR|CR)\.?\s*$/i.exec(body);
  if (trail) { indicator = trail[1]!.toUpperCase() as 'DR' | 'CR'; body = body.slice(0, trail.index); }
  const lead = /^\s*(DR|CR)\.?\s+/i.exec(body);
  if (!indicator && lead) { indicator = lead[1]!.toUpperCase() as 'DR' | 'CR'; body = body.slice(lead[0].length); }

  // Accounting parentheses → negative.
  let negative = false;
  const paren = /^\((.*)\)$/.exec(body.trim());
  if (paren) { negative = true; body = paren[1]!; }

  // Strip currency words/symbols and thousands separators.
  body = body
    .replace(/\b(NGN|NGN\.|USD|US\$|GBP|EUR|N|₦|\\$|£|€)\b/gi, '')
    .replace(/[₦$£€]/g, '')
    .replace(/,/g, '')
    .replace(/\s/g, '')
    .trim();

  if (body === '' || body === '-' || body === '+' || body === '.') {
    if (indicator) return { value: null, indicator, bareIndicator: indicator, ok: true };
    return { value: null, indicator: null, bareIndicator: null, ok: false };
  }
  if (!/^[+-]?\d*\.?\d+$/.test(body)) {
    return { value: null, indicator, bareIndicator: null, ok: false };
  }
  if (negative) body = `-${body.replace(/^[+-]/, '')}`;

  // Any real number → Decimal → fixed(2), ROUND_HALF_UP. No float arithmetic.
  // A trailing decimal point ("52.") is read as a whole number of naira.
  const dec = toDecimal(body.replace(/\.$/, ''));
  if (indicator === 'DR' && dec.gt(0)) body = `-${dec.abs().toFixed(2)}`;
  else if (indicator === 'CR' && dec.lt(0)) body = dec.abs().toFixed(2);
  else body = dec.toFixed(2);

  return { value: body, indicator, bareIndicator: null, ok: true };
}

/** Strip spreadsheet formula-injection prefixes from a text cell. */
export function stripFormulaInjection(text: string): string {
  const s = String(text ?? '');
  return /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d/.test(s) ? s.replace(/^[=+\-@\t\r]+/, '') : s;
}

// ---------------------------------------------------------------------------
//  2. Header discovery & alias auto-mapping
// ---------------------------------------------------------------------------

const HEADER_ALIASES: Record<CanonicalKey, string[]> = {
  transactionDate: ['transaction date', 'txn date', 'trans date', 'posting date', 'posted date', 'date', 'entry date', 'trans date time', 'transaction dt'],
  valueDate: ['value date', 'val date', 'effective date', 'value dt'],
  narration: ['narration', 'description', 'particulars', 'remarks', 'details', 'narrative', 'transaction details', 'transaction description', 'narration details', 'memo'],
  reference: ['reference', 'ref', 'ref no', 'reference number', 'session id', 'tran id', 'transaction id', 'transaction reference', 'trans ref', 'instrument', 'instrument no', 'cheque no', 'cheque number', 'document number'],
  debit: ['debit', 'debit amount', 'withdrawal', 'withdrawals', 'money out', 'dr', 'dr amount', 'debit ngn', 'outflow', 'paid out', 'payments'],
  credit: ['credit', 'credit amount', 'deposit', 'deposits', 'money in', 'cr', 'cr amount', 'credit ngn', 'inflow', 'paid in', 'receipts', 'lodgement'],
  amount: ['amount', 'transaction amount', 'amount ngn', 'amount naira', 'amt', 'value'],
  drCrIndicator: ['dr/cr', 'drcr', 'dr cr', 'debit/credit', 'type', 'cr/dr'],
  runningBalance: ['balance', 'running balance', 'closing balance', 'ledger balance', 'available balance', 'bal', 'balance ngn'],
};

export function normaliseStatementHeader(h: string): string {
  return String(h ?? '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ') // strip "(Money Out)", "(₦)"
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface HeaderDetection {
  headerRowNumber: number; // 1-based
  columnMap: StatementColumnMap;
  headerCells: string[];
  score: number;
  amountMode: AmountMode;
  /** Every canonical key that a header cell mapped to. */
  mappedKeys: CanonicalKey[];
}

/**
 * Score how well one row works as a bank-statement header. A usable header
 * needs a transaction-date column plus either debit+credit or an amount.
 */
export function scoreStatementHeaderRow(cells: string[]): { map: StatementColumnMap; score: number; usable: boolean; keys: CanonicalKey[] } {
  const norm = cells.map(normaliseStatementHeader);
  const map: StatementColumnMap = {};
  const keys: CanonicalKey[] = [];
  // valueDate is claimed right after the transaction date, before the generic
  // amount aliases: "Value Date" must never be mistaken for an Amount column.
  const order: CanonicalKey[] = ['transactionDate', 'valueDate', 'narration', 'reference', 'debit', 'credit', 'amount', 'drCrIndicator', 'runningBalance'];

  const taken = new Set<number>();
  for (const key of order) {
    const aliases = HEADER_ALIASES[key];
    let hit = -1;
    // exact match first, in alias priority order
    for (const a of aliases) {
      const i = norm.findIndex((n, idx) => n === a && !taken.has(idx));
      if (i >= 0) { hit = i; break; }
    }
    if (hit < 0) {
      for (const a of aliases) {
        if (a.length < 4) continue;
        const i = norm.findIndex((n, idx) => n.includes(a) && !taken.has(idx));
        if (i >= 0) { hit = i; break; }
      }
    }
    // Each canonical header often carries a trailing clarification in brackets
    // or after a slash ("Reference / Session ID", "Debit (Money Out)"). If the
    // alias appears as a whole word inside the cell, accept it — otherwise the
    // template's own header row would not map.
    if (hit < 0) {
      for (const a of aliases) {
        if (a.length < 3) continue;
        const i = norm.findIndex((n, idx) => !taken.has(idx) && new RegExp(`(^| )${a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(n));
        if (i >= 0) { hit = i; break; }
      }
    }
    if (hit >= 0) {
      (map as Record<string, number>)[key] = hit;
      taken.add(hit);
      keys.push(key);
    }
  }
  const hasDate = map.transactionDate !== undefined;
  const hasDual = map.debit !== undefined || map.credit !== undefined;
  const hasAmount = map.amount !== undefined;
  const usable = hasDate && (hasDual || hasAmount);
  const score = keys.length + (hasDual ? 2 : 0) + (hasAmount ? 1 : 0);
  return { map, score, usable, keys };
}

/** Scan up to 30 pre-header rows (bank title blocks) for the best header row. */
export function discoverStatementHeader(matrix: string[][], maxScan = 30): HeaderDetection | null {
  let best: HeaderDetection | null = null;
  for (let i = 0; i < Math.min(matrix.length, maxScan); i += 1) {
    const cells = matrix[i] ?? [];
    const { map, score, usable, keys } = scoreStatementHeaderRow(cells);
    if (!usable) continue;
    if (!best || score > best.score) {
      const dual = map.debit !== undefined || map.credit !== undefined;
      best = {
        headerRowNumber: i + 1,
        columnMap: map,
        headerCells: cells,
        score,
        amountMode: dual ? 'DUAL' : (map.amount !== undefined ? 'SINGLE' : 'DUAL'),
        mappedKeys: keys,
      };
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
//  3. Non-transaction row detection (Opening / Closing / Total footers)
// ---------------------------------------------------------------------------

const NON_TXN_PATTERNS = [
  /^opening balance/i,
  /^bal(ance)? (b\/?f|brought forward|c\/?f|carried forward)/i,
  /^closing balance/i,
  /^b\/?f\b/i,
  /^c\/?f\b/i,
  /^total(\s+(debit|credit|transaction|amount|withdrawal|deposit))?s?:?\s*$/i,
  /^sub\s*-?total/i,
  /^grand total/i,
  /^statement summary/i,
  /^carried forward/i,
  /^brought forward/i,
  /^end of statement/i,
  /^account (name|number|no)\b/i,
  /^statement (period|of account|date)\b/i,
  /^balance as at/i,
];

function looksNonTransaction(cells: string[]): boolean {
  const trimmed = cells.map((c) => String(c ?? '').trim());
  const joined = trimmed.filter(Boolean).join(' ');
  if (joined === '') return true;
  // Banks write the opening balance on a dated line ("01/04/2026 | OPENING
  // BALANCE B/F | 7,249,947.50"), so the footer/opening words sit in the
  // narration cell — not in the first cell. Test every cell on its own
  // (anchored), so a genuine narration like "Total Energies fuel purchase"
  // is not mistaken for a footer.
  return trimmed.some((c) => c !== '' && NON_TXN_PATTERNS.some((re) => re.test(c)));
}

// ---------------------------------------------------------------------------
//  4. Fingerprint — deterministic, collision-safe within a file
// ---------------------------------------------------------------------------

function normaliseNarration(desc: string): string {
  return String(desc ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 120);
}
function normaliseRef(ref: string | null): string {
  return String(ref ?? '').toLowerCase().replace(/\s+/g, '').trim().slice(0, 80);
}

/** Local fingerprint: no bankAccountId yet — that is folded in at import. */
export function statementLocalFingerprint(input: {
  txDate: string; direction: string; amount: string; narration: string; reference: string | null; intraDaySeq: number;
}): string {
  const key = [
    input.txDate, input.direction, input.amount,
    normaliseNarration(input.narration), normaliseRef(input.reference), String(input.intraDaySeq),
  ].join('|');
  return createHash('sha256').update(key).digest('hex');
}

// ---------------------------------------------------------------------------
//  5. The parse pipeline
// ---------------------------------------------------------------------------

function buildMatrix(workbook: { sheets: Array<{ name: string; rows: string[][] }> }, sheetName?: string) {
  const sheets = workbook.sheets.map((s: { name: string }) => s.name);
  const chosen =
    (sheetName && workbook.sheets.find((s) => s.name === sheetName)) ||
    workbook.sheets.find((s) => s.rows.length > 1) ||
    workbook.sheets[0];
  return { chosen, sheets };
}

/** Orient a matrix chronologically ascending (oldest first); returns the direction found. */
function chronologicalOrder(dates: string[]): 'ASC' | 'DESC' | 'UNKNOWN' {
  let asc = 0; let desc = 0;
  for (let i = 1; i < dates.length; i += 1) {
    if (dates[i]! > dates[i - 1]!) asc += 1;
    else if (dates[i]! < dates[i - 1]!) desc += 1;
  }
  if (asc === 0 && desc === 0) return 'UNKNOWN';
  return asc >= desc ? 'ASC' : 'DESC';
}
function isChronological(dates: string[]): 'ASC' | 'DESC' | 'UNKNOWN' {
  let asc = 0; let desc = 0;
  for (let i = 1; i < dates.length; i += 1) {
    if (dates[i]! > dates[i - 1]!) asc += 1;
    else if (dates[i]! < dates[i - 1]!) desc += 1;
  }
  if (asc === 0 && desc === 0) return 'UNKNOWN';
  return asc >= desc ? 'ASC' : 'DESC';
}
void chronologicalOrder;

/**
 * Parse a cell matrix with a confirmed header + column map. Pure; no I/O.
 */
export function parseStatementMatrixWithMap(
  matrix: string[][],
  header: HeaderDetection,
  options: StatementParseOptions = {},
): ParsedStatement {
  const map = options.columnMap ?? header.columnMap;
  const amountMode: AmountMode = options.amountMode ?? header.amountMode;
  const preferredOrder: DateOrder = options.dateOrder ?? 'AUTO';
  const strictBalance = options.strictBalance === true;

  const ignoredRows: StatementRowIssue[] = [];
  const rejectedRows: StatementRowIssue[] = [];
  const warnings: StatementRowIssue[] = [];

  interface Working {
    excelRowNumber: number;
    txDate: string;
    valueDate: string | null;
    rawDateText: string;
    description: string;
    reference: string | null;
    direction: 'INFLOW' | 'OUTFLOW';
    debitAmount: string;
    creditAmount: string;
    amount: string;
    runningBalance: string | null;
  }
  const working: Working[] = [];
  let dateOrderUsed: Exclude<DateOrder, 'AUTO'> = preferredOrder === 'AUTO' ? 'DD_MM_YYYY' : preferredOrder;
  let hardRejects = 0;

  for (let r = header.headerRowNumber; r < matrix.length; r += 1) {
    const cells = matrix[r] ?? [];
    const excelRowNumber = r + 1;
    if (!cells.some((c) => String(c ?? '').trim() !== '')) continue;

    if (looksNonTransaction(cells)) {
      ignoredRows.push({ excelRowNumber, kind: 'IGNORED_NON_TRANSACTION', severity: 'info', message: 'Non-transaction row (opening/closing/total/summary) skipped.', raw: cells });
      continue;
    }

    // --- date ---
    const dateCell = map.transactionDate !== undefined ? cells[map.transactionDate] : undefined;
    const dateParsed = parseStatementDateCell(dateCell, preferredOrder);
    if (!dateParsed.iso) {
      hardRejects += 1;
      rejectedRows.push({ excelRowNumber, kind: 'INVALID_DATE', severity: 'error', message: `Date "${String(dateCell ?? '').trim() || '(blank)'}" could not be read as DD/MM/YYYY, YYYY-MM-DD or 01-MMM-YYYY.`, raw: cells });
      continue;
    }
    if (dateParsed.order) dateOrderUsed = dateParsed.order;

    const valueDateRaw = map.valueDate !== undefined ? cells[map.valueDate] : undefined;
    const valueDate = valueDateRaw ? parseStatementDateCell(valueDateRaw, dateOrderUsed).iso : null;

    // --- narration / reference ---
    const narrationCell = map.narration !== undefined ? cells[map.narration] : '';
    const description = stripFormulaInjection(String(narrationCell ?? '').trim()).slice(0, 400);
    const refCell = map.reference !== undefined ? cells[map.reference] : '';
    const reference = String(refCell ?? '').trim() ? stripFormulaInjection(String(refCell ?? '').trim()).slice(0, 120) : null;

    // --- debit / credit / amount ---
    let debit = toDecimal(0);
    let credit = toDecimal(0);
    let badAmount: AmountParseResult | null = null;

    if (amountMode === 'DUAL' || (map.debit !== undefined || map.credit !== undefined)) {
      const dCell = map.debit !== undefined ? cells[map.debit] : undefined;
      const cCell = map.credit !== undefined ? cells[map.credit] : undefined;
      const dRes = parseStatementAmountCell(dCell);
      const cRes = parseStatementAmountCell(cCell);
      if (!dRes.ok) badAmount = dRes;
      else if (!cRes.ok) badAmount = cRes;
      if (badAmount) {
        hardRejects += 1;
        rejectedRows.push({ excelRowNumber, kind: 'INVALID_AMOUNT', severity: 'error', message: `The debit or credit cell could not be read as an amount ("${String(dCell ?? cCell ?? '').trim()}").`, raw: cells });
        continue;
      }
      const dVal = dRes.value !== null ? toDecimal(dRes.value).abs() : toDecimal(0);
      const cVal = cRes.value !== null ? toDecimal(cRes.value).abs() : toDecimal(0);
      if (dVal.gt(0) && cVal.gt(0)) {
        hardRejects += 1;
        rejectedRows.push({ excelRowNumber, kind: 'BOTH_SIDED', severity: 'error', message: `Both Debit (${dVal.toFixed(2)}) and Credit (${cVal.toFixed(2)}) are populated — a single line must carry exactly one.`, raw: cells });
        continue;
      }
      debit = dVal; credit = cVal;
    } else {
      const aCell = map.amount !== undefined ? cells[map.amount] : undefined;
      const aRes = parseStatementAmountCell(aCell);
      if (!aRes.ok) {
        hardRejects += 1;
        rejectedRows.push({ excelRowNumber, kind: 'INVALID_AMOUNT', severity: 'error', message: `The amount cell could not be read as a number ("${String(aCell ?? '').trim()}").`, raw: cells });
        continue;
      }
      if (aRes.value !== null) {
        let signed = toDecimal(aRes.value);
        // Optional DR/CR indicator column flips the sign when the bank writes
        // absolute values with a separate DR/CR column.
        if (map.drCrIndicator !== undefined) {
          const ind = parseStatementAmountCell(cells[map.drCrIndicator]);
          const code = ind.bareIndicator ?? ind.indicator;
          if (code === 'DR') signed = signed.abs().neg();
          else if (code === 'CR') signed = signed.abs();
        }
        if (signed.lt(0)) debit = signed.abs();
        else if (signed.gt(0)) credit = signed;
      }
    }

    if (debit.isZero() && credit.isZero()) {
      hardRejects += 1;
      rejectedRows.push({ excelRowNumber, kind: 'ZERO_AMOUNT', severity: 'error', message: 'Debit and Credit are both zero on this line.', raw: cells });
      continue;
    }

    const direction: 'INFLOW' | 'OUTFLOW' = credit.gt(0) ? 'INFLOW' : 'OUTFLOW';
    const amount = credit.gt(0) ? credit : debit;

    // --- running balance ---
    let runningBalance: string | null = null;
    if (map.runningBalance !== undefined) {
      const bRes = parseStatementAmountCell(cells[map.runningBalance]);
      if (bRes.ok && bRes.value !== null) runningBalance = toDecimal(bRes.value).toFixed(2);
    }

    working.push({
      excelRowNumber,
      txDate: dateParsed.iso,
      valueDate,
      rawDateText: String(dateCell ?? '').trim().slice(0, 40),
      description,
      reference,
      direction,
      debitAmount: debit.toFixed(2),
      creditAmount: credit.toFixed(2),
      amount: amount.toFixed(2),
      runningBalance,
    });
  }

  // --- ordering & chronological continuity proof -------------------------
  const ordering = isChronological(working.map((w) => w.txDate));
  // Sort canonically (chronological, then by the order they appeared) so the
  // continuity walk is always oldest → newest regardless of how the bank
  // exported the file.
  const chrono = [...working].sort((a, b) => (a.txDate === b.txDate ? a.excelRowNumber - b.excelRowNumber : a.txDate < b.txDate ? -1 : 1));

  let breaks = 0;
  let firstBreak: { excelRowNumber: number; expected: string; actual: string; delta: string } | null = null;
  const drop = new Set<number>();
  let priorBal: Decimal | null = null;

  for (const row of chrono) {
    if (row.runningBalance === null) {
      // No balance on this row: keep the previous anchor, if any.
      continue;
    }
    const actual = toDecimal(row.runningBalance);
    let delta = toDecimal(0);
    if (priorBal !== null) {
      const expected = row.direction === 'INFLOW' ? priorBal.plus(row.creditAmount) : priorBal.minus(row.debitAmount);
      delta = actual.minus(expected);
      if (!delta.isZero()) {
        breaks += 1;
        if (!firstBreak) {
          firstBreak = { excelRowNumber: row.excelRowNumber, expected: expected.toFixed(2), actual: actual.toFixed(2), delta: delta.toFixed(2) };
        }
        if (strictBalance) {
          drop.add(row.excelRowNumber);
          rejectedRows.push({ excelRowNumber: row.excelRowNumber, kind: 'BALANCE_BREAK', severity: 'error', message: `Running balance ${actual.toFixed(2)} does not follow from the previous line (expected ${expected.toFixed(2)}, out by ${delta.toFixed(2)}). Strict mode rejects this row.`, raw: [] });
          priorBal = actual;
          continue;
        }
        warnings.push({ excelRowNumber: row.excelRowNumber, kind: 'BALANCE_BREAK', severity: 'warning', message: `Running balance ${actual.toFixed(2)} does not follow from the previous line (expected ${expected.toFixed(2)}, out by ${delta.toFixed(2)}).`, raw: [] });
      }
    }
    (row as Working & { balanceCheckDelta?: string }).balanceCheckDelta = delta.toFixed(2);
    priorBal = actual;
  }

  const kept = chrono.filter((r) => !drop.has(r.excelRowNumber));

  // --- intra-day sequence & deterministic fingerprint -------------------
  const seqBySig = new Map<string, number>();
  const out: ParsedStatementLine[] = kept.map((row) => {
    const sig = `${row.txDate}|${row.direction}|${row.amount}|${normaliseNarration(row.description)}|${normaliseRef(row.reference)}`;
    const seq = seqBySig.get(sig) ?? 0;
    seqBySig.set(sig, seq + 1);
    const line: ParsedStatementLine = {
      excelRowNumber: row.excelRowNumber,
      txDate: row.txDate,
      valueDate: row.valueDate,
      rawDateText: row.rawDateText,
      description: row.description || '(no description)',
      reference: row.reference,
      direction: row.direction,
      debitAmount: row.debitAmount,
      creditAmount: row.creditAmount,
      amount: row.amount,
      runningBalance: row.runningBalance,
      balanceCheckDelta: (row as Working & { balanceCheckDelta?: string }).balanceCheckDelta ?? '0.00',
      intraDaySeq: seq,
      localFingerprint: statementLocalFingerprint({
        txDate: row.txDate, direction: row.direction, amount: row.amount,
        narration: row.description, reference: row.reference, intraDaySeq: seq,
      }),
    };
    return line;
  });

  const totalDebits = out.reduce((s, r) => s.plus(r.debitAmount), toDecimal(0));
  const totalCredits = out.reduce((s, r) => s.plus(r.creditAmount), toDecimal(0));

  // Implied opening balance: first row's running balance − its movement.
  let impliedOpening: string | null = null;
  const firstWithBalance = kept.find((r) => r.runningBalance !== null);
  if (firstWithBalance?.runningBalance) {
    const rb = toDecimal(firstWithBalance.runningBalance);
    const opening = firstWithBalance.direction === 'INFLOW'
      ? rb.minus(firstWithBalance.creditAmount).plus(firstWithBalance.debitAmount)
      : rb.plus(firstWithBalance.debitAmount).minus(firstWithBalance.creditAmount);
    impliedOpening = opening.toFixed(2);
  }
  const lastWithBalance = [...kept].reverse().find((r) => r.runningBalance !== null);
  const closingBalance = lastWithBalance?.runningBalance ?? null;

  // Prior-upload comparison — gap / overlap detection.
  let priorComparison: ParsedStatement['continuity']['priorComparison'] = null;
  const prior = options.priorClosingBalance ?? null;
  if (prior === null || prior === '') {
    priorComparison = { status: 'NO_PRIOR_STATEMENT', message: 'This is the first statement uploaded for this account — no prior closing balance to compare.' };
  } else if (impliedOpening !== null) {
    const gap = toDecimal(impliedOpening).minus(toDecimal(prior));
    if (gap.isZero()) {
      priorComparison = { status: 'CONTINUES', message: `Opening balance ${toDecimal(impliedOpening).toFixed(2)} continues exactly from the previous statement's closing balance.` };
    } else {
      const dir = gap.gt(0) ? 'higher' : 'lower';
      const overlapOrGap = gap.abs().gt(toDecimal(totalDebits.plus(totalCredits))) ? 'This looks like a gap or a different account.' : 'Check for an overlapping or missing statement period.';
      priorComparison = {
        status: 'GAP_OR_OVERLAP',
        message: `Implied opening balance ${toDecimal(impliedOpening).toFixed(2)} is ${gap.abs().toFixed(2)} ${dir} than the previous statement's closing balance ${toDecimal(prior).toFixed(2)}. ${overlapOrGap}`,
      };
    }
  }

  const dates = out.map((r) => r.txDate).sort();
  const continuityPassed = breaks === 0;

  return {
    ok: out.length > 0,
    error: out.length === 0 ? (hardRejects > 0 ? 'No readable transaction rows — every candidate row failed validation. Check the column mapping and date order.' : 'No transaction rows were found below the header.') : undefined,
    sheetName: '',
    sheets: [],
    headerRowNumber: header.headerRowNumber,
    detectedHeaderRow: header.headerRowNumber,
    columnMap: map,
    amountMode,
    dateOrderUsed,
    preambleRows: Math.max(0, header.headerRowNumber - 1),
    ignoredRows,
    rejectedRows,
    warnings,
    rows: out,
    counts: {
      considered: out.length + hardRejects,
      accepted: out.length,
      rejected: hardRejects,
      ignored: ignoredRows.length,
      warnings: warnings.length,
    },
    totals: {
      debits: totalDebits.toFixed(2),
      credits: totalCredits.toFixed(2),
      net: totalCredits.minus(totalDebits).toFixed(2),
      openingBalance: impliedOpening,
      closingBalance,
    },
    dateRange: dates.length ? { from: dates[0]!, to: dates[dates.length - 1]! } : null,
    ordering,
    continuity: {
      checked: breaks > 0 || kept.some((r) => r.runningBalance !== null),
      passed: continuityPassed,
      breaks,
      firstBreak,
      priorClosingBalance: prior,
      impliedOpeningBalance: impliedOpening,
      priorComparison,
    },
  };
}

// ---------------------------------------------------------------------------
//  6. File-level entry points (.xlsx via the zero-dep reader, .csv, .xls)
// ---------------------------------------------------------------------------

/** Read a CSV buffer into a cell matrix. RFC-4180-ish, BOM-tolerant. */
export function csvToMatrix(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let cur: string[] = []; let cell = ''; let inQuotes = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]!;
    if (ch === '"') {
      if (inQuotes && clean[i + 1] === '"') { cell += '"'; i += 1; }
      else inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) { cur.push(cell.trim()); cell = ''; }
    else if ((ch === '\n' || ch === '\r') && !inQuotes) {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      cur.push(cell.trim());
      if (cur.some((c) => c !== '')) rows.push(cur);
      cur = []; cell = '';
    } else cell += ch;
  }
  cur.push(cell.trim());
  if (cur.some((c) => c !== '')) rows.push(cur);
  const width = rows.reduce((m, r) => Math.max(m, r.length), 0);
  for (const r of rows) while (r.length < width) r.push('');
  return rows;
}

/** `.xls` is legacy binary — this engine reads OOXML and CSV only and says so. */
export function isLegacyXls(buffer: Buffer): boolean {
  return buffer.length >= 8 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0;
}

export interface ParsedWorkbookResult extends ParsedStatement {
  /** Which sheet was chosen and what all the sheets were called. */
}

/**
 * Parse an uploaded statement buffer end-to-end. Auto-discovers the header and
 * the column mapping unless overrides are supplied.
 */
export async function parseStatementBuffer(
  buffer: Buffer,
  fileName: string,
  options: StatementParseOptions = {},
): Promise<ParsedWorkbookResult> {
  if (buffer.length === 0) {
    return emptyResult('The uploaded file is empty.');
  }
  if (buffer.length > STATEMENT_MAX_BYTES) {
    return emptyResult(`The file is larger than ${Math.round(STATEMENT_MAX_BYTES / (1024 * 1024))} MB. Split the statement and upload in parts.`);
  }
  if (isLegacyXls(buffer)) {
    return emptyResult('Legacy .xls workbooks are not supported by this reader. In Excel choose File → Save As → "Excel Workbook (.xlsx)" and upload that file.');
  }

  const lower = fileName.toLowerCase();
  let workbookSheets: Array<{ name: string; rows: string[][] }>;
  let sheets: string[] = [];
  try {
    if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
      workbookSheets = [{ name: 'CSV', rows: csvToMatrix(buffer.toString('utf8')) }];
      sheets = ['CSV'];
    } else {
      const wb = await readXlsx(buffer);
      workbookSheets = wb.sheets.map((s) => ({ name: s.name, rows: s.rows }));
      sheets = wb.sheets.map((s) => s.name);
    }
  } catch (e) {
    if (e instanceof XlsxError) return emptyResult(e.message);
    return emptyResult('The workbook could not be read. It may be corrupt or password-protected.');
  }

  const { chosen } = buildMatrix({ sheets: workbookSheets.map((sh) => ({ name: sh.name, rows: sh.rows })) }, options.sheetName);
  // A header-only workbook (the empty template, or a statement with no
  // transactions yet) still has a discoverable header row — report it so the
  // wizard can show "header found on row N, 0 transactions" instead of
  // claiming the file is unreadable.
  if (!chosen || chosen.rows.length < 1) {
    return emptyResult('The workbook contains no readable rows.');
  }
  const matrix = chosen.rows;
  if (matrix.length > STATEMENT_MAX_ROWS + 200) {
    return emptyResult(`The statement has more than ${STATEMENT_MAX_ROWS.toLocaleString()} rows. Split it by month and upload in parts.`);
  }

  let header: HeaderDetection | null;
  if (options.headerRowNumber && options.columnMap) {
    header = {
      headerRowNumber: options.headerRowNumber,
      columnMap: options.columnMap,
      headerCells: matrix[options.headerRowNumber - 1] ?? [],
      score: 0,
      amountMode: options.amountMode ?? 'DUAL',
      mappedKeys: [],
    };
  } else if (options.headerRowNumber) {
    const discovered = discoverStatementHeader(matrix.slice(options.headerRowNumber - 1), 1);
    header = discovered
      ? { ...discovered, headerRowNumber: options.headerRowNumber }
      : null;
  } else {
    header = discoverStatementHeader(matrix);
  }

  if (!header) {
    return {
      ...emptyResult('No header row found. The wizard can map the columns manually — pick the row that contains Transaction Date, Narration and Debit/Credit or Amount.'),
      sheets,
      sheetName: chosen.name,
    };
  }

  const parsed = parseStatementMatrixWithMap(matrix, header, options);
  parsed.sheets = sheets;
  parsed.sheetName = chosen.name;
  parsed.columnMap = options.columnMap ?? header.columnMap;
  parsed.headerRowNumber = header.headerRowNumber;

  if (parsed.rows.length > STATEMENT_MAX_ROWS) {
    return { ...parsed, ok: false, error: `The statement has more than ${STATEMENT_MAX_ROWS.toLocaleString()} rows. Split it by month and upload in parts.`, rows: [] };
  }
  return parsed;
}

function emptyResult(error: string): ParsedWorkbookResult {
  return {
    ok: false,
    error,
    sheetName: '',
    sheets: [],
    headerRowNumber: 0,
    detectedHeaderRow: 0,
    columnMap: {},
    amountMode: 'DUAL',
    dateOrderUsed: 'DD_MM_YYYY',
    preambleRows: 0,
    ignoredRows: [],
    rejectedRows: [],
    warnings: [],
    rows: [],
    counts: { considered: 0, accepted: 0, rejected: 0, ignored: 0, warnings: 0 },
    totals: { debits: '0.00', credits: '0.00', net: '0.00', openingBalance: null, closingBalance: null },
    dateRange: null,
    ordering: 'UNKNOWN',
    continuity: { checked: false, passed: true, breaks: 0, firstBreak: null, priorClosingBalance: null, impliedOpeningBalance: null, priorComparison: null },
  };
}

// ---------------------------------------------------------------------------
//  7. SHA-256 + the template payload
// ---------------------------------------------------------------------------

export function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Row count helper used by the dry-run preview scorecard. */
export function summariseParsedStatement(p: ParsedStatement) {
  return {
    validRows: p.counts.accepted,
    totalCredits: p.totals.credits,
    totalDebits: p.totals.debits,
    duplicatesToSkip: 0, // filled in by the route when it has the DB
    ignoredNonTransactionRows: p.counts.ignored,
    rejectedRows: p.counts.rejected,
    balanceContinuityPassed: p.continuity.passed,
    firstBalanceBreak: p.continuity.firstBreak,
  };
}

void money;
