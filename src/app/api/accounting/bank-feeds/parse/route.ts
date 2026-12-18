import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { readXlsx, XlsxError } from '@/lib/xlsx-reader';
import { parseStatementCells, mappingToColumnMap, STATEMENT_TEMPLATE_HEADERS } from '@/services/accounting/bank-statement-parser';
import { parseStatementCsv, splitCsvLine } from '@/services/accounting/bank-feed-engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** A column the file contained, with a sample value so the mapping UI can show it. */
export interface FileColumn {
  index: number;
  header: string;
  samples: string[];
}

export interface ParseResponse {
  ok: true;
  fileName: string;
  kind: 'xlsx' | 'csv';
  sheets: string[];
  /** Sheet actually parsed. */
  sheet: string;
  headerRowIndex: number;
  columns: FileColumn[];
  mapping: Partial<Record<string, number>>;
  /** Canonical columns that could not be auto-mapped. */
  unmapped: string[];
  /** Distinct dates found — used to seed the statement period. */
  dateRange: { from: string; to: string } | null;
  /** Every accepted row — this is what the import posts. */
  rows: Array<{
    txDate: string;
    description: string;
    reference: string | null;
    direction: 'INFLOW' | 'OUTFLOW';
    amount: string;
    runningBalance: string | null;
  }>;
  /** First 200 rows, for the preview table only. */
  previewRows: Array<{
    txDate: string; description: string; reference: string | null;
    direction: 'INFLOW' | 'OUTFLOW'; amount: string; runningBalance: string | null;
  }>;
  issues: Array<{ sheetRow: number; code: string; severity: string; message: string }>;
  totals: { inflow: string; outflow: string; net: string };
  considered: number;
  accepted: number;
  rejected: number;
  balanceChecked: boolean;
  /** Rows in the sheet, for the "showing x of y" hint. */
  totalRows: number;
}

const MAX_BYTES = 8 * 1024 * 1024;

function err(code: string, message: string, status = 400): Response {
  return NextResponse.json({ ok: false, code, error: message }, { status });
}

function emptyTemplate(): Response {
  return NextResponse.json({
    ok: true,
    template: {
      headers: STATEMENT_TEMPLATE_HEADERS,
      rows: [
        ['01/11/2026', 'NIP TRANSFER FROM BAIWA GUM ARABIC LTD', 'NIP-88213', '', '2500000.00', '7250000.00'],
        ['01/11/2026', 'NIP CHARGE — TRANSFER FEE', 'FEE-00121', '52.50', '', '7249947.50'],
        ['02/11/2026', 'VAT ON BANK CHARGES', 'VAT-00982', '3.94', '', '7249943.56'],
      ],
    },
  });
}

/**
 * POST /api/accounting/bank-feeds/parse
 *   multipart `file`  — .xlsx / .xlsm / .csv
 *   OR JSON { csvText }
 *   optional `sheet`, `dateFrom`, `dateTo`, `strictBalance`
 *
 * Reads the upload, detects the header row and auto-maps the columns to the
 * canonical shape. Nothing is written to the database — the accountant reviews
 * the preview and the mapping, then submits `importBankStatementAction`.
 */
export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return err('UNAUTHENTICATED', 'Sign in to import a statement.', 401);
  if (!can(user.role, 'accounting.read') || !can(user.role, 'accounting.capture')) {
    return err('FORBIDDEN', 'Your role cannot import bank statements.', 403);
  }
  if (!['DIRECTOR', 'CFO', 'ACCOUNTANT'].includes(user.role)) return err('FORBIDDEN', 'Accounting roles only.', 403);

  let fileName = 'statement';
  let kind: 'xlsx' | 'csv' = 'csv';
  let matrix: string[][] = [];
  let sheets: string[] = [];
  let sheetName = '';
  let wantSheet = '';
  let csvText = '';
  let dateFrom = '';
  let dateTo = '';
  let strictBalance = false;

  const contentType = request.headers.get('content-type') ?? '';
  try {
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      wantSheet = String(form.get('sheet') ?? '');
      dateFrom = String(form.get('dateFrom') ?? '');
      dateTo = String(form.get('dateTo') ?? '');
      strictBalance = String(form.get('strictBalance') ?? '') === 'true';
      const file = form.get('file');
      if (!file || typeof file === 'string') return err('NO_FILE', 'Choose a statement file to upload.');
      if (file.size > MAX_BYTES) return err('TOO_LARGE', 'That file is larger than 8 MB. Split the statement by month and upload again.');
      fileName = (file.name || 'statement').slice(0, 200);
      const buf = Buffer.from(await file.arrayBuffer());
      const lower = fileName.toLowerCase();
      const isXlsx = lower.endsWith('.xlsx') || lower.endsWith('.xlsm');
      const isCsv = lower.endsWith('.csv') || lower.endsWith('.txt');
      if (!isXlsx && !isCsv) {
        if (lower.endsWith('.xls')) {
          return err('LEGACY_XLS', 'Legacy .xls workbooks cannot be read. Open the file in Excel and save it as .xlsx (File → Save As → Excel Workbook), then upload again.');
        }
        return err('UNSUPPORTED_TYPE', 'Upload an .xlsx workbook or a .csv file.');
      }
      if (isXlsx) {
        kind = 'xlsx';
        const wb = await readXlsx(buf);
        sheets = wb.sheets.map((s) => s.name);
        const chosen = (wantSheet && wb.sheets.find((s) => s.name === wantSheet)) || wb.sheets.find((s) => s.rows.length > 1) || wb.sheets[0]!;
        sheetName = chosen.name;
        matrix = chosen.rows;
      } else {
        kind = 'csv';
        csvText = buf.toString('utf8').replace(/^\uFEFF/, ''); // strip BOM
        matrix = csvText.split(/\r?\n/).filter((l) => l.trim() !== '').map(splitCsvLine);
      }
    } else {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      if (!body) return err('BAD_REQUEST', 'Send the file as multipart/form-data or a JSON body.');
      csvText = String(body.csvText ?? '');
      fileName = String(body.fileName ?? 'pasted-statement.csv').slice(0, 200);
      dateFrom = String(body.dateFrom ?? '');
      dateTo = String(body.dateTo ?? '');
      strictBalance = body.strictBalance === true;
      if (!csvText.trim()) return err('NO_FILE', 'Paste the statement CSV first.');
      if (csvText.length > MAX_BYTES) return err('TOO_LARGE', 'That statement text is larger than 8 MB.');
      matrix = csvText.split(/\r?\n/).filter((l) => l.trim() !== '').map(splitCsvLine);
      sheets = [];
      sheetName = 'Pasted CSV';
    }
  } catch (e) {
    if (e instanceof XlsxError) return err('XLSX_UNREADABLE', e.message);
    return err('UPLOAD_FAILED', 'The file could not be read. It may be corrupted or password-protected.');
  }

  if (matrix.length < 2) {
    return err('EMPTY_FILE', 'The file has no rows below its header. Check that you exported the full statement.');
  }
  if (matrix.length > 20_000) {
    return err('TOO_MANY_ROWS', 'That statement has more than 20,000 rows. Split it by month and upload in parts.');
  }

  const { detected, result } = parseStatementCells(matrix, {
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
    strictBalance,
  });
  if (!detected || !result) {
    // Give the accountant the file's actual first rows so they can see why.
    const preview = matrix.slice(0, 3).map((r) => r.join(' | ').slice(0, 160));
    return NextResponse.json(
      {
        ok: false,
        code: 'NO_HEADER',
        error: 'Could not find a header row with a Date column plus Debit/Credit or Amount. Rename the headers to match the template, or map the columns manually.',
        preview,
        templateHeaders: STATEMENT_TEMPLATE_HEADERS,
      },
      { status: 422 },
    );
  }

  const mappingIdx = detected.mapping.columns;
  const columns: FileColumn[] = (detected.headerCells ?? []).map((h, i) => ({
    index: i,
    header: String(h ?? '').trim() || `Column ${i + 1}`,
    samples: matrix
      .slice(detected.headerRowIndex + 1, detected.headerRowIndex + 6)
      .map((r) => String(r?.[i] ?? '').trim())
      .filter(Boolean)
      .slice(0, 3),
  }));

  const mapped = Object.fromEntries(Object.entries(mappingIdx).filter(([, v]) => v >= 0)) as Record<string, number>;
  const unmapped = (['date', 'description', 'reference', 'debit', 'credit', 'amount', 'balance'] as const).filter((k) => mappingIdx[k] < 0);

  const payload: ParseResponse = {
    ok: true,
    fileName,
    kind,
    sheets,
    sheet: sheetName,
    headerRowIndex: detected.headerRowIndex,
    columns,
    mapping: mapped,
    unmapped: [...unmapped],
    dateRange: result.dateRange,
    rows: result.rows,
    previewRows: result.rows.slice(0, 200),
    issues: result.issues.slice(0, 200).map((i) => ({ sheetRow: i.sheetRow, code: i.code, severity: i.severity, message: i.message })),
    totals: result.totals,
    considered: result.considered,
    accepted: result.accepted,
    rejected: result.rejected,
    balanceChecked: result.balanceChecked,
    totalRows: matrix.length,
  };
  void csvText;
  void mappingToColumnMap;
  void parseStatementCsv;
  return NextResponse.json(payload);
}

/** GET — the canonical template, so the browser can download a ready-to-fill file. */
export async function GET(): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return err('UNAUTHENTICATED', 'Sign in to download the template.', 401);
  return emptyTemplate();
}
