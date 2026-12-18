/**
 * ============================================================================
 *  BANK STATEMENT PARSER — header detection, alias mapping, row validation
 *  ---------------------------------------------------------------------------
 *  Banks export statements in whatever shape their core banking system likes:
 *  three title rows before the header, "Transaction Date" instead of "Date",
 *  "Narration" instead of "Description", "Withdrawal"/"Deposit" instead of
 *  "Debit"/"Credit", a signed "Amount" column, sometimes with ₦ and thousands
 *  separators. This module turns that into one canonical row shape, and — more
 *  importantly — tells the accountant exactly which rows it could not read and
 *  why, instead of silently dropping them.
 *
 *  Canonical columns (in the order the import template ships):
 *    1. Date          — transaction date
 *    2. Description   — narration
 *    3. Reference     — bank reference / instrument number (optional)
 *    4. Debit         — money OUT, or …
 *    5. Credit        — money IN, or …
 *    6. Amount        — a single signed amount (negative = money out)
 *    7. Balance       — running balance (optional)
 *
 *  Either Debit+Credit or a single signed Amount must be present.
 * ============================================================================
 */

import { toDecimal } from '@/lib/money';
import type { CsvColumnMap, ParsedStatementRow } from '@/services/accounting/bank-feed-engine';
import {
  parseStatementDateCell,
  parseStatementAmountCell,
  discoverStatementHeader,
  CANONICAL_STATEMENT_COLUMNS,
  type StatementColumnMap,
  type HeaderDetection as CanonicalHeaderDetection,
  type ExcludeDateOrder,
} from '@/services/accounting/excel-statement-parser';

// ---------------------------------------------------------------------------
//  Column aliases — matched case/space/punctuation-insensitively
// ---------------------------------------------------------------------------

export type CanonicalColumn = 'date' | 'valueDate' | 'description' | 'reference' | 'debit' | 'credit' | 'amount' | 'drCrIndicator' | 'balance';

/** Normalise a header so "Transaction  Date (₦)" and "transaction_date" collide. */
export function normaliseHeader(h: string): string {
  return h
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ALIASES: Record<CanonicalColumn, string[]> = {
  date: ['date', 'txn date', 'transaction date', 'posting date', 'posted date', 'trans date', 'entry date', 'trans date time'],
  valueDate: ['value date', 'val date', 'effective date', 'value dt'],
  description: ['description', 'narration', 'particulars', 'details', 'transaction details', 'remark', 'remarks', 'memo', 'narrative', 'transaction description', 'narration details'],
  reference: ['reference', 'ref', 'reference number', 'ref no', 'transaction reference', 'trans ref', 'instrument', 'instrument no', 'cheque no', 'cheque number', 'document number'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'dr', 'debit amount', 'money out', 'outflow', 'payments', 'payment'],
  credit: ['credit', 'deposit', 'deposits', 'cr', 'credit amount', 'money in', 'inflow', 'receipts', 'receipt'],
  amount: ['amount', 'transaction amount', 'value', 'amt', 'amount ngn', 'amount naira'],
  drCrIndicator: ['dr/cr', 'drcr', 'dr cr', 'debit/credit', 'cr/dr'],
  balance: ['balance', 'running balance', 'closing balance', 'ledger balance', 'available balance', 'bal'],
};

/** Words that must NOT be taken as a canonical column (e.g. "Balance" beats "Available Balance" only if exact). */
const POISON: Record<CanonicalColumn, string[]> = {
  date: [],
  valueDate: [],
  description: [],
  reference: [],
  debit: [],
  credit: [],
  amount: [],
  drCrIndicator: [],
  balance: [],
};

export interface HeaderMapping {
  /** Zero-based index of each canonical column, or -1 when absent. */
  columns: Record<CanonicalColumn, number>;
  /** Original header text for each mapped column. */
  headers: Partial<Record<CanonicalColumn, string>>;
  /** Number of canonical columns found. */
  score: number;
}

const CANONICAL_ORDER: CanonicalColumn[] = ['date', 'valueDate', 'description', 'reference', 'debit', 'credit', 'amount', 'drCrIndicator', 'balance'];

/**
 * Score how well one row works as a header row. A usable header needs a date
 * column plus either (debit|credit) or amount.
 */
export function scoreHeaderRow(cells: string[]): { mapping: HeaderMapping; usable: boolean } {
  const norm = cells.map((c) => normaliseHeader(c));
  const columns: Record<CanonicalColumn, number> = {
    date: -1, valueDate: -1, description: -1, reference: -1, debit: -1, credit: -1, amount: -1, drCrIndicator: -1, balance: -1,
  };
  const headers: Partial<Record<CanonicalColumn, string>> = {};

  for (const col of CANONICAL_ORDER) {
    const alias = ALIASES[col];
    const poisons = POISON[col];
    // 1) exact normalised match, in alias priority order
    let hit = -1;
    for (const a of alias) {
      const i = norm.findIndex((n) => n === a);
      if (i >= 0) { hit = i; break; }
    }
    // 2) substring match — "Transaction Description" hits "description"
    if (hit < 0) {
      for (const a of alias) {
        if (a.length < 4) continue;
        const i = norm.findIndex((n) => n.includes(a) && !poisons.some((p) => n === p));
        if (i >= 0) { hit = i; break; }
      }
    }
    if (hit >= 0 && !Object.values(columns).includes(hit)) {
      columns[col] = hit;
      headers[col] = cells[hit]!.trim();
    }
  }
  const score = Object.values(columns).filter((i) => i >= 0).length;
  const hasDate = columns.date >= 0;
  const hasValue = columns.debit >= 0 || columns.credit >= 0 || columns.amount >= 0;
  return { mapping: { columns, headers, score }, usable: hasDate && hasValue };
}

export interface DetectedHeader {
  /** Zero-based index of the header row inside `rows`. */
  headerRowIndex: number;
  mapping: HeaderMapping;
  /** Cells of the header row as they appear in the file. */
  headerCells: string[];
}

/**
 * Scan the first `maxScan` rows for the row that looks most like a header.
 * Statements routinely carry a bank name, account number and "Statement of
 * Account" title block above the real header.
 */
export function detectHeader(rows: string[][], maxScan = 20): DetectedHeader | null {
  let best: { idx: number; mapping: HeaderMapping } | null = null;
  for (let i = 0; i < Math.min(rows.length, maxScan); i += 1) {
    const { mapping, usable } = scoreHeaderRow(rows[i] ?? []);
    if (!usable) continue;
    if (!best || mapping.score > best.mapping.score) best = { idx: i, mapping };
  }
  if (!best) return null;
  return { headerRowIndex: best.idx, mapping: best.mapping, headerCells: rows[best.idx] ?? [] };
}

/** Turn a detected mapping into the legacy `CsvColumnMap` the importer expects. */
export function mappingToColumnMap(d: DetectedHeader): CsvColumnMap {
  const h = d.mapping.headers;
  return {
    date: h.date ?? '',
    description: h.description ?? '',
    reference: h.reference,
    debit: h.debit,
    credit: h.credit,
    amount: h.amount,
    balance: h.balance,
  };
}

// ---------------------------------------------------------------------------
//  Cell parsing
// ---------------------------------------------------------------------------

import { parseAmountCell, parseStatementDate } from '@/services/accounting/bank-feed-engine';

/**
 * Excel can hand us a serial number or a pre-formatted ISO string. The xlsx
 * reader already converts date-formatted cells to ISO; this catches the rest
 * (e.g. "1/11/2026", "2026-11-01 00:00:00", "01-Nov-2026").
 */
export function parseCellDate(raw: string): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  // Excel serial smuggled through as plain text
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (n > 20000 && n < 60000) {
      const d = new Date(Math.round((n - 25569) * 86_400_000));
      if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
    }
  }
  const iso = parseStatementDate(s);
  if (iso) return iso;
  // "01-Nov-2026" / "1 Nov 2026"
  const m = /^(\d{1,2})[\s-]([A-Za-z]{3,})[\s-](\d{2,4})$/.exec(s);
  if (m) {
    const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const mi = months.indexOf(m[2]!.slice(0, 3).toLowerCase());
    if (mi >= 0) {
      const year = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
      return `${year}-${String(mi + 1).padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
    }
  }
  return null;
}

/** Parse a balance/debit/credit cell; blank → null, junk → NaN marker via null + issue. */
function parseNullableAmount(raw: string): { value: string | null; ok: boolean } {
  const s = String(raw ?? '').trim();
  if (s === '' || s === '-' || s === '--' || s === 'N/A' || s.toLowerCase() === 'nil') return { value: null, ok: true };
  // Delegate to the Decimal-safe canonical cleaner: it understands ₦/NGN/$,
  // parentheses negatives, thousands separators and trailing DR/CR flags.
  const res = parseStatementAmountCell(s);
  if (!res.ok) return { value: null, ok: false };
  if (res.value === null) return { value: null, ok: true };
  return { value: toDecimal(res.value).toFixed(2), ok: true };
}

// ---------------------------------------------------------------------------
//  Row validation
// ---------------------------------------------------------------------------

export type IssueCode =
  | 'BAD_DATE'
  | 'NO_AMOUNT'
  | 'ZERO_AMOUNT'
  | 'BOTH_DEBIT_AND_CREDIT'
  | 'BAD_AMOUNT_CELL'
  | 'MISSING_DESCRIPTION'
  | 'BALANCE_DISCONTINUITY'
  | 'BEFORE_STATEMENT_START'
  | 'AFTER_STATEMENT_END'
  | 'DUPLICATE_IN_FILE'
  | 'PRIOR_BALANCE_GAP'
  | 'NON_TRANSACTION_ROW';

export interface RowIssue {
  /** Zero-based index of the row inside the uploaded file's data rows. */
  rowIndex: number;
  /** 1-based line number as a spreadsheet shows it (header offset applied). */
  sheetRow: number;
  code: IssueCode;
  severity: 'error' | 'warning' | 'info';
  message: string;
  cells?: string[];
  /** Transaction date as parsed, when the row had one. */
  txDate?: string;
  /** Value date, when the sheet had a Value Date column. */
  valueDate?: string | null;
  /** The date exactly as it was written in the sheet. */
  rawDateText?: string;
  /** For BALANCE_DISCONTINUITY: actual − expected, to the kobo. */
  balanceCheckDelta?: string;
}

export interface ParseStatementResult {
  rows: ParsedStatementRow[];
  issues: RowIssue[];
  /** Rows considered (data rows below the header, blanks excluded). */
  considered: number;
  /** Rows accepted into `rows`. */
  accepted: number;
  /** Rows rejected (severity error). */
  rejected: number;
  totals: { inflow: string; outflow: string; net: string };
  dateRange: { from: string; to: string } | null;
  /** True when the running-balance column exists and one or more lines break it. */
  balanceChecked: boolean;
  /** True when a running balance is present and every gap is zero (or no balance column). */
  balanceContinuityPassed: boolean;
  firstBalanceBreak: { sheetRow: number; expected: string; actual: string; delta: string } | null;
  /** Opening balance implied by the first balance-bearing line (balance − movement). */
  impliedOpeningBalance: string | null;
  closingBalance: string | null;
  /** Rows deliberately skipped as non-transaction (opening/closing/total lines). */
  ignoredNonTransactionRows: number;
  /** Per-row extra provenance for the row that produced each accepted row. */
}

export interface ParseStatementOptions {
  /** Keep rows only inside this range (ISO dates). */
  dateFrom?: string;
  dateTo?: string;
  /** Reject rows whose running balance does not follow from the previous line. */
  strictBalance?: boolean;
  /** Preferred date convention for ambiguous slash dates. */
  dateOrder?: 'AUTO' | 'DD_MM_YYYY' | 'YYYY_MM_DD' | 'MM_DD_YYYY';
  /** Use the canonical 7-column detector (Value Date column, DR/CR indicator). */
  canonical?: boolean;
  /** Prior statement's closing balance — enables the gap/overlap comparison. */
  priorClosingBalance?: string | null;
}

/**
 * Parse a matrix of cells (from CSV or XLSX) into canonical statement rows.
 * The header row is `headerRowIndex`; every non-blank row below it is a
 * candidate. Each rejected row produces a `RowIssue` so the UI can show the
 * accountant exactly what to fix in the spreadsheet.
 */
// ---------------------------------------------------------------------------
//  Non-transaction rows (bank summaries, opening/closing balances, totals)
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
  /^currency\s*:/i,
];

/**
 * True for rows that are a bank's own summary furniture rather than a
 * movement: Opening Balance B/F, Closing Balance, TOTAL footers, account
 * captions. These are skipped as `info` (never as errors) so the accountant
 * can see they were recognised and deliberately left out.
 */
export function isNonTransactionRow(firstCell: string, cells: string[] = []): boolean {
  const first = String(firstCell ?? '').trim();
  if (first === '') return false;
  const joined = cells.map((c) => String(c ?? '').trim()).filter(Boolean).join(' ').trim();
  return NON_TXN_PATTERNS.some((re) => re.test(first)) || NON_TXN_PATTERNS.some((re) => re.test(joined));
}

export function parseStatementMatrix(
  matrix: string[][],
  detected: DetectedHeader,
  options: ParseStatementOptions = {},
): ParseStatementResult {
  const idx = detected.mapping.columns;
  const issues: RowIssue[] = [];
  const rows: ParsedStatementRow[] = [];
  const seen = new Map<string, number>();
  let considered = 0;
  let prevBalance: { value: string; txDate: string } | null = null;
  let balanceChecked = false;
  let balanceContinuityPassed = true;
  let firstBalanceBreak: ParseStatementResult['firstBalanceBreak'] = null;
  let ignoredNonTransactionRows = 0;
  let errorCount = 0;
  const priorClosing = options.priorClosingBalance ?? null;

  for (let r = detected.headerRowIndex + 1; r < matrix.length; r += 1) {
    const cells = matrix[r] ?? [];
    if (!cells.some((c) => String(c ?? '').trim() !== '')) continue;
    const sheetRow = r + 1;

    // --- non-transaction boilerplate: Opening B/F, Closing, Total, etc. ---
    const firstCell = String(cells.find((c) => String(c ?? '').trim() !== '') ?? '').trim();
    if (isNonTransactionRow(firstCell, cells)) {
      ignoredNonTransactionRows += 1;
      issues.push({
        rowIndex: considered - 1, sheetRow, code: 'NON_TRANSACTION_ROW', severity: 'info',
        message: `Skipped as a non-transaction line ("${firstCell.slice(0, 60)}").`, cells,
      });
      continue;
    }

    considered += 1;
    const dataRowIndex = considered - 1;

    const rawDate = idx.date >= 0 ? cells[idx.date] : undefined;
    const rawDateText = String(rawDate ?? '').trim().slice(0, 60);
    const dateParsed = parseStatementDateCell(rawDate ?? '', options.dateOrder ?? 'AUTO');
    const txDate = dateParsed.iso ?? parseCellDate(rawDate ?? '');
    if (!txDate) {
      errorCount += 1;
      issues.push({
        rowIndex: dataRowIndex, sheetRow, code: 'BAD_DATE', severity: 'error',
        message: `Date "${rawDateText || '(blank)'}" could not be read as DD/MM/YYYY, YYYY-MM-DD or 01-MMM-YYYY.`,
        cells: [String(rawDate ?? '')], rawDateText,
      });
      continue;
    }

    const valueDateRaw = idx.valueDate !== undefined && idx.valueDate >= 0 ? cells[idx.valueDate] : undefined;
    const valueDate = valueDateRaw ? parseStatementDateCell(valueDateRaw, dateParsed.order ?? options.dateOrder ?? 'AUTO').iso : null;

    const description = idx.description >= 0 ? String(cells[idx.description] ?? '').trim().slice(0, 400) : '';
    const reference = idx.reference >= 0 ? String(cells[idx.reference] ?? '').trim().slice(0, 120) || null : null;

    // --- direction & amount ------------------------------------------------
    let direction: 'INFLOW' | 'OUTFLOW' | null = null;
    let amount = '0';
    const hasDc = idx.debit >= 0 || idx.credit >= 0;
    if (hasDc) {
      const dRes = idx.debit >= 0 ? parseNullableAmount(String(cells[idx.debit] ?? '')) : { value: null, ok: true };
      const cRes = idx.credit >= 0 ? parseNullableAmount(String(cells[idx.credit] ?? '')) : { value: null, ok: true };
      if (!dRes.ok || !cRes.ok) {
        errorCount += 1;
        issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BAD_AMOUNT_CELL', severity: 'error', message: 'The debit or credit cell is not a number.', cells, txDate, valueDate, rawDateText });
        continue;
      }
      const debit = toDecimal(dRes.value ?? '0').abs();
      const credit = toDecimal(cRes.value ?? '0').abs();
      if (credit.gt(0) && debit.gt(0)) {
        errorCount += 1;
        issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BOTH_DEBIT_AND_CREDIT', severity: 'error', message: `Both Debit (${debit.toFixed(2)}) and Credit (${credit.toFixed(2)}) are filled — one line must carry exactly one of them.`, cells, txDate, valueDate, rawDateText });
        continue;
      }
      if (credit.gt(0)) { direction = 'INFLOW'; amount = credit.toFixed(2); }
      else if (debit.gt(0)) { direction = 'OUTFLOW'; amount = debit.toFixed(2); }
    } else if (idx.amount >= 0) {
      const aRes = parseNullableAmount(String(cells[idx.amount] ?? ''));
      if (!aRes.ok) {
        errorCount += 1;
        issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BAD_AMOUNT_CELL', severity: 'error', message: 'The amount cell is not a number.', cells, txDate, valueDate, rawDateText });
        continue;
      }
      if (aRes.value !== null) {
        let signed = toDecimal(aRes.value);
        // A DR/CR indicator column overrides the sign when the bank writes
        // absolute values and flags direction separately.
        if (idx.drCrIndicator !== undefined && idx.drCrIndicator >= 0) {
          const ind = parseStatementAmountCell(String(cells[idx.drCrIndicator] ?? ''));
          const code = ind.bareIndicator ?? ind.indicator;
          if (code === 'DR') signed = signed.abs().neg();
          else if (code === 'CR') signed = signed.abs();
        }
        if (!signed.isZero()) {
          direction = signed.lt(0) ? 'OUTFLOW' : 'INFLOW';
          amount = signed.abs().toFixed(2);
        }
      }
    }

    if (direction === null) {
      errorCount += 1;
      const isZeroRow = hasDc || idx.amount >= 0;
      issues.push({
        rowIndex: dataRowIndex, sheetRow,
        code: isZeroRow ? 'ZERO_AMOUNT' : 'NO_AMOUNT',
        severity: 'error',
        message: isZeroRow ? 'Debit, Credit and Amount are all zero — nothing to import on this line.' : 'No amount column was mapped, so this line has no value.',
        cells, txDate, valueDate, rawDateText,
      });
      continue;
    }

    // --- optional date window ---------------------------------------------
    if (options.dateFrom && txDate < options.dateFrom) {
      issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BEFORE_STATEMENT_START', severity: 'warning', message: `Row dated ${txDate} is earlier than the statement period start (${options.dateFrom}) and was not imported.`, cells, txDate, valueDate, rawDateText });
      continue;
    }
    if (options.dateTo && txDate > options.dateTo) {
      issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'AFTER_STATEMENT_END', severity: 'warning', message: `Row dated ${txDate} is later than the statement period end (${options.dateTo}) and was not imported.`, cells, txDate, valueDate, rawDateText });
      continue;
    }

    // --- duplicate in-file detection --------------------------------------
    const dupKey = `${txDate}|${direction}|${amount}|${(reference ?? description).toLowerCase()}`;
    const dupCount = seen.get(dupKey) ?? 0;
    seen.set(dupKey, dupCount + 1);
    if (dupCount > 0) {
      issues.push({
        rowIndex: dataRowIndex, sheetRow, code: 'DUPLICATE_IN_FILE', severity: 'warning',
        message: 'This line repeats an earlier line exactly (same date, direction, amount and reference). It is still imported, with a sequence suffix so both survive.',
        cells, txDate, valueDate, rawDateText,
      });
    }

    // --- running balance ---------------------------------------------------
    let runningBalance: string | null = null;
    if (idx.balance >= 0) {
      const bRes = parseNullableAmount(String(cells[idx.balance] ?? ''));
      if (bRes.ok && bRes.value !== null) {
        runningBalance = bRes.value;
        balanceChecked = true;
        if (prevBalance) {
          const expected = direction === 'INFLOW'
            ? toDecimal(prevBalance.value).plus(amount)
            : toDecimal(prevBalance.value).minus(amount);
          if (!expected.eq(toDecimal(runningBalance))) {
            const diff = toDecimal(runningBalance).minus(expected);
            balanceContinuityPassed = false;
            if (!firstBalanceBreak) {
              firstBalanceBreak = { sheetRow, expected: expected.toFixed(2), actual: toDecimal(runningBalance).toFixed(2), delta: diff.toFixed(2) };
            }
            issues.push({
              rowIndex: dataRowIndex, sheetRow, code: 'BALANCE_DISCONTINUITY',
              severity: options.strictBalance ? 'error' : 'warning',
              message: `Running balance ${toDecimal(runningBalance).toFixed(2)} does not follow from the previous line (expected ${expected.toFixed(2)}, out by ${diff.toFixed(2)}).`,
              cells, txDate, valueDate, rawDateText, balanceCheckDelta: diff.toFixed(2),
            });
            if (options.strictBalance) { prevBalance = { value: runningBalance, txDate }; errorCount += 1; continue; }
          }
        }
        prevBalance = { value: runningBalance, txDate };
      }
    }

    if (!description) {
      issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'MISSING_DESCRIPTION', severity: 'warning', message: 'No description on this line — it will import as "(no description)".', cells, txDate, valueDate, rawDateText });
    }

    rows.push({
      txDate,
      description: description || '(no description)',
      reference,
      direction,
      amount,
      runningBalance,
    });
  }

  const inflow = rows.filter((r) => r.direction === 'INFLOW').reduce((s, r) => s.plus(toDecimal(r.amount)), toDecimal(0));
  const outflow = rows.filter((r) => r.direction === 'OUTFLOW').reduce((s, r) => s.plus(toDecimal(r.amount)), toDecimal(0));
  const dates = rows.map((r) => r.txDate).sort();

  // Implied opening: first balance-bearing line minus its own movement.
  let impliedOpeningBalance: string | null = null;
  let closingBalance: string | null = null;
  const firstBal = rows.find((r) => r.runningBalance !== null);
  if (firstBal && firstBal.runningBalance !== null) {
    const rb = toDecimal(firstBal.runningBalance);
    impliedOpeningBalance = (firstBal.direction === 'INFLOW' ? rb.minus(firstBal.amount) : rb.plus(firstBal.amount)).toFixed(2);
  }
  const lastBal = [...rows].reverse().find((r) => r.runningBalance !== null);
  if (lastBal?.runningBalance != null) closingBalance = lastBal.runningBalance;

  // Prior-statement comparison (gap / overlap) surfaces as an informational line.
  if (priorClosing !== null && priorClosing !== '' && impliedOpeningBalance !== null) {
    const gap = toDecimal(impliedOpeningBalance).minus(toDecimal(priorClosing));
    if (!gap.isZero()) {
      issues.push({
        rowIndex: -1, sheetRow: detected.headerRowIndex + 1, code: 'PRIOR_BALANCE_GAP', severity: 'warning',
        message: `Implied opening balance ${toDecimal(impliedOpeningBalance).toFixed(2)} is ${gap.abs().toFixed(2)} ${gap.gt(0) ? 'higher' : 'lower'} than the previous statement's closing balance ${toDecimal(priorClosing).toFixed(2)}. Check for an overlapping or missing period.`,
        balanceCheckDelta: gap.toFixed(2),
      });
    }
  }

  return {
    rows,
    issues,
    considered,
    accepted: rows.length,
    rejected: errorCount || issues.filter((i) => i.severity === 'error').length,
    totals: { inflow: inflow.toFixed(2), outflow: outflow.toFixed(2), net: inflow.minus(outflow).toFixed(2) },
    dateRange: dates.length ? { from: dates[0]!, to: dates[dates.length - 1]! } : null,
    balanceChecked,
    balanceContinuityPassed,
    firstBalanceBreak,
    impliedOpeningBalance,
    closingBalance,
    ignoredNonTransactionRows,
  };
}

/** Convenience: run detection + parsing over a raw cell matrix. */
export function parseStatementCells(
  matrix: string[][],
  options: ParseStatementOptions = {},
): { detected: DetectedHeader | null; result: ParseStatementResult | null } {
  const detected = detectHeader(matrix);
  if (!detected) return { detected: null, result: null };
  return { detected, result: parseStatementMatrix(matrix, detected, options) };
}

/** The template we hand the user: one header row in the exact canonical order. */
export const STATEMENT_TEMPLATE_HEADERS = ['Date', 'Description', 'Reference', 'Debit', 'Credit', 'Balance'] as const;
export const STATEMENT_TEMPLATE_SAMPLE = [
  ['01/11/2026', 'NIP TRANSFER FROM BAIITA GUM ARABIC LTD', 'NIP-88213', '', '2500000.00', '7250000.00'],
  ['01/11/2026', 'NIP CHARGE — TRANSFER FEE', 'FEE-00121', '52.50', '', '7249947.50'],
  ['02/11/2026', 'VAT ON BANK CHARGES', 'VAT-00982', '3.94', '', '7249943.56'],
] as const;
