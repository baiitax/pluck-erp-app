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

// ---------------------------------------------------------------------------
//  Column aliases — matched case/space/punctuation-insensitively
// ---------------------------------------------------------------------------

export type CanonicalColumn = 'date' | 'description' | 'reference' | 'debit' | 'credit' | 'amount' | 'balance';

/** Normalise a header so "Transaction  Date (₦)" and "transaction_date" collide. */
export function normaliseHeader(h: string): string {
  return h
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ALIASES: Record<CanonicalColumn, string[]> = {
  date: ['date', 'txn date', 'transaction date', 'value date', 'posting date', 'posted date', 'trans date', 'entry date', 'trans date time'],
  description: ['description', 'narration', 'particulars', 'details', 'transaction details', 'remark', 'remarks', 'memo', 'narrative', 'transaction description', 'narration details'],
  reference: ['reference', 'ref', 'reference number', 'ref no', 'transaction reference', 'trans ref', 'instrument', 'instrument no', 'cheque no', 'cheque number', 'document number'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'dr', 'debit amount', 'money out', 'outflow', 'payments', 'payment'],
  credit: ['credit', 'deposit', 'deposits', 'cr', 'credit amount', 'money in', 'inflow', 'receipts', 'receipt'],
  amount: ['amount', 'transaction amount', 'value', 'amt', 'amount ngn', 'amount naira'],
  balance: ['balance', 'running balance', 'closing balance', 'ledger balance', 'available balance', 'bal'],
};

/** Words that must NOT be taken as a canonical column (e.g. "Balance" beats "Available Balance" only if exact). */
const POISON: Record<CanonicalColumn, string[]> = {
  date: ['value date'], // handled: exact match wins, then alias order
  description: [],
  reference: [],
  debit: [],
  credit: [],
  amount: [],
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

const CANONICAL_ORDER: CanonicalColumn[] = ['date', 'description', 'reference', 'debit', 'credit', 'amount', 'balance'];

/**
 * Score how well one row works as a header row. A usable header needs a date
 * column plus either (debit|credit) or amount.
 */
export function scoreHeaderRow(cells: string[]): { mapping: HeaderMapping; usable: boolean } {
  const norm = cells.map((c) => normaliseHeader(c));
  const columns: Record<CanonicalColumn, number> = {
    date: -1, description: -1, reference: -1, debit: -1, credit: -1, amount: -1, balance: -1,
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
  if (s === '' || s === '-' || s === '--' || s === 'N/A') return { value: null, ok: true };
  const cleaned = s.replace(/[^0-9.\-]/g, '');
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return { value: null, ok: false };
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return { value: null, ok: false };
  return { value: n.toFixed(2), ok: true };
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
  | 'DUPLICATE_IN_FILE';

export interface RowIssue {
  /** Zero-based index of the row inside the uploaded file's data rows. */
  rowIndex: number;
  /** 1-based line number as a spreadsheet shows it (header offset applied). */
  sheetRow: number;
  code: IssueCode;
  severity: 'error' | 'warning';
  message: string;
  cells?: string[];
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
}

export interface ParseStatementOptions {
  /** Keep rows only inside this range (ISO dates). */
  dateFrom?: string;
  dateTo?: string;
  /** Reject rows whose running balance does not follow from the previous line. */
  strictBalance?: boolean;
}

/**
 * Parse a matrix of cells (from CSV or XLSX) into canonical statement rows.
 * The header row is `headerRowIndex`; every non-blank row below it is a
 * candidate. Each rejected row produces a `RowIssue` so the UI can show the
 * accountant exactly what to fix in the spreadsheet.
 */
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

  for (let r = detected.headerRowIndex + 1; r < matrix.length; r += 1) {
    const cells = matrix[r] ?? [];
    if (!cells.some((c) => String(c ?? '').trim() !== '')) continue;
    considered += 1;
    const sheetRow = r + 1;
    const dataRowIndex = considered - 1;

    const rawDate = idx.date >= 0 ? cells[idx.date] : undefined;
    const txDate = parseCellDate(rawDate ?? '');
    if (!txDate) {
      issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BAD_DATE', severity: 'error', message: `Date "${String(rawDate ?? '').trim() || '(blank)'}" could not be read. Use DD/MM/YYYY or YYYY-MM-DD.`, cells: [String(rawDate ?? '')] });
      continue;
    }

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
        issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BAD_AMOUNT_CELL', severity: 'error', message: 'The debit or credit cell is not a number.', cells });
        continue;
      }
      const debit = toDecimal(dRes.value ?? '0').abs();
      const credit = toDecimal(cRes.value ?? '0').abs();
      if (credit.gt(0) && debit.gt(0)) {
        issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BOTH_DEBIT_AND_CREDIT', severity: 'error', message: `Both Debit (${debit.toFixed(2)}) and Credit (${credit.toFixed(2)}) are filled — one line must carry exactly one of them.`, cells });
        continue;
      }
      if (credit.gt(0)) { direction = 'INFLOW'; amount = credit.toFixed(2); }
      else if (debit.gt(0)) { direction = 'OUTFLOW'; amount = debit.toFixed(2); }
    } else if (idx.amount >= 0) {
      const aRes = parseNullableAmount(String(cells[idx.amount] ?? ''));
      if (!aRes.ok) {
        issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BAD_AMOUNT_CELL', severity: 'error', message: 'The amount cell is not a number.', cells });
        continue;
      }
      if (aRes.value !== null) {
        const signed = toDecimal(aRes.value);
        if (!signed.isZero()) {
          direction = signed.lt(0) ? 'OUTFLOW' : 'INFLOW';
          amount = signed.abs().toFixed(2);
        }
      }
    }

    if (direction === null) {
      const isZeroRow = hasDc || idx.amount >= 0;
      issues.push({
        rowIndex: dataRowIndex, sheetRow,
        code: isZeroRow ? 'ZERO_AMOUNT' : 'NO_AMOUNT',
        severity: 'error',
        message: isZeroRow ? 'Debit, Credit and Amount are all zero — nothing to import on this line.' : 'No amount column was mapped, so this line has no value.',
        cells,
      });
      continue;
    }
    void amount;
    if (!direction || toDecimal(amount).lte(0)) {
      issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'ZERO_AMOUNT', severity: 'error', message: 'The amount on this line is zero.', cells });
      continue;
    }

    // --- date window -------------------------------------------------------
    if (options.dateFrom && txDate < options.dateFrom) {
      issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BEFORE_STATEMENT_START', severity: 'warning', message: `Dated ${txDate}, before the statement start ${options.dateFrom}. Skipped.`, cells });
      continue;
    }
    if (options.dateTo && txDate > options.dateTo) {
      issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'BEFORE_STATEMENT_START', severity: 'warning', message: `Dated ${txDate}, after the statement end ${options.dateTo}. Skipped.`, cells });
      continue;
    }

    // --- duplicate inside the file ----------------------------------------
    const sig = `${txDate}|${direction}|${amount}|${(reference ?? description).toLowerCase()}`;
    const firstSeen = seen.get(sig);
    if (firstSeen !== undefined) {
      // A genuine repeat is legal (two identical NIP fees) — the importer's
      // same-day sequence keeps both. Flag it as a warning so the reviewer can
      // confirm the second one really exists.
      issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'DUPLICATE_IN_FILE', severity: 'warning', message: `Identical to an earlier line in this file (row ${firstSeen + 1}). It will be imported as a separate line.`, cells });
    } else {
      seen.set(sig, dataRowIndex);
    }

    // --- running balance continuity ---------------------------------------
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
            issues.push({
              rowIndex: dataRowIndex, sheetRow, code: 'BALANCE_DISCONTINUITY',
              severity: options.strictBalance ? 'error' : 'warning',
              message: `Running balance ${toDecimal(runningBalance).toFixed(2)} does not follow from the previous line (expected ${expected.toFixed(2)}, out by ${diff.toFixed(2)}).`,
              cells,
            });
            if (options.strictBalance) { prevBalance = { value: runningBalance, txDate }; continue; }
          }
        }
        prevBalance = { value: runningBalance, txDate };
      }
    }

    if (!description) {
      issues.push({ rowIndex: dataRowIndex, sheetRow, code: 'MISSING_DESCRIPTION', severity: 'warning', message: 'No description on this line — it will import as "(no description)".', cells });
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
  return {
    rows,
    issues,
    considered,
    accepted: rows.length,
    rejected: issues.filter((i) => i.severity === 'error').length,
    totals: { inflow: inflow.toFixed(2), outflow: outflow.toFixed(2), net: inflow.minus(outflow).toFixed(2) },
    dateRange: dates.length ? { from: dates[0]!, to: dates[dates.length - 1]! } : null,
    balanceChecked,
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
