/**
 * POST /api/accounting/bank-feeds/parse
 *   multipart `file`  — .xlsx / .xlsm / .csv (or JSON { csvText, fileName })
 *   optional `sheet`, `dateOrder`, `amountMode`, `headerRowNumber`,
 *   `strictBalance`, `priorClosingBalance`, `columnMap` (JSON)
 *
 * Reads the upload, DISCOVERS the header row (bank title blocks are common),
 * auto-maps the bank's own column names to the canonical 7-column arrangement,
 * parses every row with Decimal.js, proves the running-balance continuity and
 * reports every row it skipped or rejected with its Excel row number.
 *
 * Nothing is written to the database — the accountant reviews the preview and
 * the mapping, then submits `importBankStatementAction`. Re-reading the file
 * with a different mapping is free.
 */

import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { readXlsx, XlsxError } from '@/lib/xlsx-reader';
import {
  CANONICAL_STATEMENT_COLUMNS,
  STATEMENT_MAX_BYTES,
  STATEMENT_MAX_ROWS,
  csvToMatrix,
  isLegacyXls,
  parseStatementMatrixWithMap,
  parseStatementBuffer,
  discoverStatementHeader,
  sha256Hex,
  type StatementColumnMap,
  type HeaderDetection,
  type DateOrder,
  type AmountMode,
} from '@/services/accounting/excel-statement-parser';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export interface FileColumn {
  index: number;
  header: string;
  samples: string[];
}

export interface ParseResponseContinuity {
  checked: boolean;
  passed: boolean;
  breaks: number;
  firstBreak: { excelRowNumber: number; expected: string; actual: string; delta: string } | null;
  priorClosingBalance: string | null;
  impliedOpeningBalance: string | null;
  priorComparison: { status: string; message: string } | null;
}

export interface ParseResponse {
  ok: true;
  fileName: string;
  fileSha256: string;
  /** 'xlsx' | 'csv' */
  kind: 'xlsx' | 'csv';
  sheets: string[];
  /** Sheet actually parsed. */
  sheet: string;
  /** 1-based Excel row of the detected header. */
  headerRowNumber: number;
  /** 0-based for the legacy UI field name. */
  headerRowIndex: number;
  columns: FileColumn[];
  /** Canonical key → index in `columns`. */
  mapping: Record<string, number>;
  /** Canonical keys that could not be auto-mapped (but which the UI can map). */
  unmapped: string[];
  amountMode: AmountMode;
  dateOrderUsed: string;
  /** Every row the file offered (accepted + rejected + ignored). */
  totalRows: number;
  /** Accepted rows — exactly what the import will post. */
  rows: Array<{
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
    balanceCheckDelta: string;
    intraDaySeq: number;
    localFingerprint: string;
  }>;
  previewRows: ParseResponse['rows'];
  issues: Array<{
    excelRowNumber: number;
    kind: string;
    severity: 'error' | 'warning' | 'info';
    message: string;
  }>;
  totals: { inflow: string; outflow: string; net: string; openingBalance: string | null; closingBalance: string | null };
  counts: { considered: number; accepted: number; rejected: number; ignored: number; warnings: number };
  continuity: ParseResponseContinuity;
  /** Legacy field the old drawer read. */
  considered: number;
  accepted: number;
  rejected: number;
  balanceChecked: boolean;
  dateRange: { from: string; to: string } | null;
}

type ParseResponseWithContinuity = ParseResponse;

function err(code: string, message: string, status = 400, extra: Record<string, unknown> = {}): Response {
  return NextResponse.json({ ok: false, code, error: message, ...extra }, { status });
}

const CANONICAL_KEYS = ['transactionDate', 'valueDate', 'narration', 'reference', 'debit', 'credit', 'amount', 'drCrIndicator', 'runningBalance'] as const;

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return err('UNAUTHENTICATED', 'Sign in to import a statement.', 401);
  if (!can(user.role, 'accounting.read') || !can(user.role, 'accounting.capture')) {
    return err('FORBIDDEN', 'Your role cannot import bank statements.', 403);
  }
  if (!['DIRECTOR', 'CFO', 'ACCOUNTANT'].includes(user.role)) return err('FORBIDDEN', 'Accounting roles only.', 403);

  let fileName = 'statement';
  let fileFormat: 'XLSX' | 'CSV' = 'CSV';
  let buffer: Buffer;
  let wantSheet = '';
  let dateOrder: DateOrder = 'AUTO';
  let amountMode: AmountMode | undefined;
  let headerRowNumber: number | undefined;
  let strictBalance = false;
  let priorClosingBalance: string | null = null;
  let columnMapOverride: StatementColumnMap | undefined;

  const contentType = request.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      wantSheet = String(form.get('sheet') ?? '');
      dateOrder = (String(form.get('dateOrder') ?? 'AUTO') as DateOrder) || 'AUTO';
      const modeRaw = String(form.get('amountMode') ?? '');
      amountMode = modeRaw === 'DUAL' || modeRaw === 'SINGLE' ? modeRaw : undefined;
      const hdr = Number(form.get('headerRowNumber') ?? '');
      headerRowNumber = Number.isFinite(hdr) && hdr > 0 ? hdr : undefined;
      strictBalance = String(form.get('strictBalance') ?? '') === 'true';
      priorClosingBalance = String(form.get('priorClosingBalance') ?? '').trim() || null;
      const mapRaw = String(form.get('columnMap') ?? '');
      if (mapRaw) { try { columnMapOverride = JSON.parse(mapRaw) as StatementColumnMap; } catch { /* ignore malformed */ } }
      const file = form.get('file');
      if (!file || typeof file === 'string') return err('NO_FILE', 'Choose a statement file to upload.');
      if (file.size > STATEMENT_MAX_BYTES) {
        return err('TOO_LARGE', `That file is larger than ${Math.round(STATEMENT_MAX_BYTES / (1024 * 1024))} MB. Split the statement by month and upload again.`);
      }
      fileName = (file.name || 'statement').slice(0, 200);
      buffer = Buffer.from(await file.arrayBuffer());
      const lower = fileName.toLowerCase();
      if (isLegacyXls(buffer) || lower.endsWith('.xls')) {
        return err('LEGACY_XLS', 'Legacy .xls workbooks cannot be read. Open the file in Excel and choose File → Save As → "Excel Workbook (.xlsx)", then upload that file.');
      }
      if (!/\.(xlsx|xlsm|csv|txt)$/i.test(lower)) {
        return err('UNSUPPORTED_TYPE', 'Upload an .xlsx workbook or a .csv file.');
      }
      fileFormat = lower.endsWith('.csv') || lower.endsWith('.txt') ? 'CSV' : 'XLSX';
    } else {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body) return err('BAD_REQUEST', 'Send the file as multipart/form-data or a JSON body.');
      const csvText = String(body.csvText ?? '');
      if (!csvText.trim()) return err('NO_FILE', 'Paste the statement CSV first.');
      if (csvText.length > STATEMENT_MAX_BYTES) return err('TOO_LARGE', 'That statement text is larger than the limit.');
      fileName = String(body.fileName ?? 'pasted-statement.csv').slice(0, 200);
      buffer = Buffer.from(csvText, 'utf8');
      fileFormat = 'CSV';
      priorClosingBalance = body.priorClosingBalance ? String(body.priorClosingBalance) : null;
      strictBalance = body.strictBalance === true;
    }
  } catch (e) {
    if (e instanceof XlsxError) return err('XLSX_UNREADABLE', e.message);
    return err('UPLOAD_FAILED', 'The file could not be read. It may be damaged or password-protected.');
  }

  const fileSha256 = sha256Hex(buffer);

  // Full canonical parse (header discovery, aliases, Decimal maths, continuity).
  const parsed = await parseStatementBuffer(buffer, fileName, {
    sheetName: wantSheet || undefined,
    headerRowNumber,
    dateOrder,
    amountMode,
    columnMap: columnMapOverride,
    strictBalance,
    priorClosingBalance,
  });

  if (!parsed.ok && parsed.rows.length === 0) {
    // The header was not found — hand the UI the file's first rows so the
    // accountant can pick the header and map the columns by hand.
    let preview: string[] = [];
    let columns: FileColumn[] = [];
    let headerCells: string[] = [];
    try {
      let matrix: string[][] = [];
      if (fileFormat === 'CSV') matrix = csvToMatrix(buffer.toString('utf8'));
      else {
        const wb = await readXlsx(buffer);
        const sheet = (wantSheet && wb.sheets.find((s) => s.name === wantSheet)) || wb.sheets.find((s) => s.rows.length > 1) || wb.sheets[0];
        matrix = sheet?.rows ?? [];
      }
      preview = matrix.slice(0, 6).map((r) => r.join(' | ').slice(0, 200));
      // Offer each row that looks remotely like a header as a candidate.
      const bestGuess = discoverStatementHeader(matrix, 30);
      if (bestGuess) {
        headerCells = matrix[bestGuess.headerRowNumber - 1] ?? [];
      } else {
        // No automatic match — show the first row with >= 3 non-empty cells.
        const guess = matrix.find((r) => r.filter((c) => String(c ?? '').trim() !== '').length >= 3) ?? matrix[0] ?? [];
        headerCells = guess;
      }
      const guessRowIndex = matrix.findIndex((r) => r === headerCells);
      columns = headerCells.map((h, i) => ({
        index: i,
        header: String(h ?? '').trim() || `Column ${i + 1}`,
        samples: matrix.slice(guessRowIndex + 1, guessRowIndex + 6).map((r) => String(r?.[i] ?? '').trim()).filter(Boolean).slice(0, 3),
      }));
      const map = bestGuess?.columnMap ?? {};
      return NextResponse.json(
        {
          ok: false,
          code: 'NO_HEADER',
          error: parsed.error ?? 'Could not find a header row. Pick the row that carries the column names and map them below.',
          preview,
          templateHeaders: CANONICAL_STATEMENT_COLUMNS.map((c) => c.header),
          /** Everything the manual-mapping step needs. */
          manual: {
            fileName, fileSha256, kind: fileFormat === 'CSV' ? 'csv' : 'xlsx',
            sheets: parsed.sheets, sheet: parsed.sheetName,
            headerRowNumber: bestGuess?.headerRowNumber ?? 1,
            columns, mapping: map,
            amountMode: bestGuess?.amountMode ?? 'DUAL',
          },
        },
        { status: 422 },
      );
    } catch {
      return err('PARSE_FAILED', parsed.error ?? 'The file could not be read.');
    }
  }

  const header = parsed.headerRowNumber;
  // Rebuild the column metadata from the parsed map's indices.
  const mapIdx: Record<string, number> = {};
  for (const [k, v] of Object.entries(parsed.columnMap ?? {})) {
    if (typeof v === 'number') mapIdx[k] = v;
  }
  const maxCol = Math.max(-1, ...Object.values(mapIdx));
  // Get the header cells from the sheet we parsed: re-read cheaply from parsed data is not
  // available, so reconstruct the header row labels from the canonical column list
  // where the file's own header text was unmapped. The route degrades gracefully:
  // `columns` gives an index → label list for the mapping selects.
  let headerCells: string[] = [];
  try {
    if (fileFormat === 'CSV') headerCells = csvToMatrix(buffer.toString('utf8'))[header - 1] ?? [];
    else {
      const wb = await readXlsx(buffer);
      const sheet = wb.sheets.find((s) => s.name === parsed.sheetName) ?? wb.sheets[0];
      headerCells = sheet?.rows?.[header - 1] ?? [];
    }
  } catch { headerCells = []; }
  const width = Math.max(headerCells.length, maxCol + 1);
  const columns: FileColumn[] = Array.from({ length: width }, (_, i) => ({
    index: i,
    header: String(headerCells[i] ?? '').trim() || `Column ${i + 1}`,
    samples: [],
  }));

  const unmapped = CANONICAL_KEYS.filter((k) => mapIdx[k] === undefined);

  const issues = [
    ...parsed.ignoredRows,
    ...parsed.rejectedRows,
    ...parsed.warnings,
  ].map((i) => ({
    excelRowNumber: i.excelRowNumber,
    kind: i.kind,
    severity: i.severity,
    message: i.message,
  }));

  const payload: ParseResponseWithContinuity = {
    ok: true,
    fileName,
    fileSha256,
    kind: fileFormat === 'CSV' ? 'csv' : 'xlsx',
    sheets: parsed.sheets,
    sheet: parsed.sheetName,
    headerRowNumber: header,
    headerRowIndex: header - 1,
    columns,
    mapping: mapIdx,
    unmapped: [...unmapped],
    amountMode: parsed.amountMode,
    dateOrderUsed: parsed.dateOrderUsed,
    totalRows: parsed.counts.considered + parsed.counts.ignored,
    rows: parsed.rows,
    previewRows: parsed.rows.slice(0, 200),
    issues,
    totals: {
      inflow: parsed.totals.credits,
      outflow: parsed.totals.debits,
      net: parsed.totals.net,
      openingBalance: parsed.totals.openingBalance,
      closingBalance: parsed.totals.closingBalance,
    },
    counts: parsed.counts,
    continuity: parsed.continuity as ParseResponseContinuity,
    considered: parsed.counts.considered,
    accepted: parsed.counts.accepted,
    rejected: parsed.counts.rejected,
    balanceChecked: parsed.continuity.checked,
    dateRange: parsed.dateRange,
  };
  void STATEMENT_MAX_ROWS;
  void parseStatementMatrixWithMap;
  void (undefined as unknown as HeaderDetection);
  return NextResponse.json(payload);
}

/** GET — a lightweight description of the canonical template (the file itself is at /template). */
export async function GET(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return err('UNAUTHENTICATED', 'Sign in to view the template layout.', 401);
  return NextResponse.json({
    ok: true,
    templateHeaders: CANONICAL_STATEMENT_COLUMNS.map((c) => c.header),
    columns: CANONICAL_STATEMENT_COLUMNS,
    download: '/api/accounting/bank-feeds/template',
  });
}
