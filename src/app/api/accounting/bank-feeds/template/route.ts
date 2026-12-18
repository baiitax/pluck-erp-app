/**
 * GET /api/accounting/bank-feeds/template
 *
 * Streams the Pluck Agro canonical bank-statement template as an .xlsx
 * workbook:
 *   Sheet 1 "Bank_Statement_Upload" — the 7-column canonical arrangement
 *     (Transaction Date, Value Date, Narration / Description, Reference /
 *      Session ID, Debit (Money Out), Credit (Money In), Running Balance)
 *     with a styled, frozen header row and three illustrative rows.
 *   Sheet 2 "Instructions" — how to export from a Nigerian bank portal, the
 *     date/amount formats accepted, and what the uploader will reject.
 *
 * Auth: ACCOUNTANT | CFO | DIRECTOR only, matching the upload route.
 * Built in-process with the zero-dep writer (no external download link, no
 * static asset that can drift from CANONICAL_STATEMENT_COLUMNS).
 */

import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { buildXlsx, type XlsxCell } from '@/lib/xlsx-writer';
import { CANONICAL_STATEMENT_COLUMNS, STATEMENT_MAX_BYTES, STATEMENT_MAX_ROWS } from '@/services/accounting/excel-statement-parser';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_ROLES = new Set(['ACCOUNTANT', 'CFO', 'DIRECTOR']);

// Style palette mirrors the brand tokens: #111C09 ink, #2C4418 deep green.
const HEADER_STYLE = 0;
const SAMPLE_STYLE = 1;
const TITLE_STYLE = 2;
const NOTE_STYLE = 3;

const uploadStyles = [
  { bold: true, fontSize: 11, color: 'FFFFFFFF', fill: 'FF2C4418', align: 'left' as const, border: true, wrap: true },
  { fontSize: 11, color: 'FF111C09', fill: 'FFF5F7F4' },
  { bold: true, fontSize: 14, color: 'FF2C4418' },
  { fontSize: 10, color: 'FF5C6B52', wrap: true },
];

const instructionStyles = [
  { bold: true, fontSize: 11, color: 'FFFFFFFF', fill: 'FF2C4418', align: 'left' as const, border: true, wrap: true },
  { fontSize: 11, color: 'FF111C09', wrap: true },
  { fontSize: 10, color: 'FF5C6B52', wrap: true },
];

export async function GET() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: 'Sign in to download the template.' }, { status: 401 });
  }
  if (!ALLOWED_ROLES.has(user.role) || !can(user.role, 'accounting.read')) {
    return NextResponse.json({ error: 'Your role cannot download the statement template.' }, { status: 403 });
  }

  // The canonical header row is the parser's own column list — the template
  // can never drift from what the parser expects.
  const headerRow: XlsxCell[] = CANONICAL_STATEMENT_COLUMNS.map((c) => ({ value: c.header, style: HEADER_STYLE }));

  const samples: XlsxCell[][] = [
    [
      { value: '01/04/2026', style: SAMPLE_STYLE },
      { value: '01/04/2026', style: SAMPLE_STYLE },
      { value: 'NIP CHARGE — TRANSFER FEE', style: SAMPLE_STYLE },
      { value: 'NIP-88213', style: SAMPLE_STYLE },
      { value: 52.5, type: 'number', style: SAMPLE_STYLE },
      { value: '', style: SAMPLE_STYLE },
      { value: 7249895, type: 'number', style: SAMPLE_STYLE },
    ],
    [
      { value: '02/04/2026', style: SAMPLE_STYLE },
      { value: '02/04/2026', style: SAMPLE_STYLE },
      { value: 'TRANSFER FROM BAIWA AGRO', style: SAMPLE_STYLE },
      { value: 'NIP-99001', style: SAMPLE_STYLE },
      { value: '', style: SAMPLE_STYLE },
      { value: 2500000, type: 'number', style: SAMPLE_STYLE },
      { value: 9749895, type: 'number', style: SAMPLE_STYLE },
    ],
    [
      { value: '03-Apr-2026', style: SAMPLE_STYLE },
      { value: '03-Apr-2026', style: SAMPLE_STYLE },
      { value: 'FREIGHT PAYMENT — LAGOS PORT', style: SAMPLE_STYLE },
      { value: 'FRT-77', style: SAMPLE_STYLE },
      { value: 45000, type: 'number', style: SAMPLE_STYLE },
      { value: '', style: SAMPLE_STYLE },
      { value: 9704895, type: 'number', style: SAMPLE_STYLE },
    ],
  ];

  const workbook = buildXlsx([
    {
      name: 'Bank_Statement_Upload',
      rows: [headerRow, ...samples],
      columnWidths: [16, 14, 46, 24, 20, 20, 20],
      freezeRows: 1,
      styles: uploadStyles,
    },
    {
      name: 'Instructions',
      rows: [
        [
          { value: 'Pluck Agro — Bank Statement Upload Template', style: 0 },
          { value: '', style: 0 },
        ],
        [{ value: 'How to use this template', style: 1 }, { value: '' }],
        [{ value: '1. Replace the three sample rows on the Bank_Statement_Upload sheet with the transactions from your bank statement.', style: 1 }, { value: '' }],
        [{ value: '2. Keep the header row exactly as it is — the uploader auto-detects these column names, and also recognises common bank aliases (Particulars, Withdrawal, Deposit, Balance, etc.).', style: 1 }, { value: '' }],
        [{ value: '3. You do not need to delete the title block at the top of a bank export; the uploader scans the first 30 rows for the header. But do delete opening/closing balance and total footer lines, or leave them — they are skipped automatically.', style: 1 }, { value: '' }],
        [{ value: `4. One transaction per row. Put the outflow in Debit (Money Out) and the inflow in Credit (Money In) — never both on one row.`, style: 1 }, { value: '' }],
        [{ value: '5. Leave Running Balance blank if your statement does not show one; otherwise copy the running balance column exactly so the uploader can prove continuity line by line.', style: 1 }, { value: '' }],
        [{ value: 'Accepted date formats', style: 0 }, { value: '' }],
        [{ value: 'DD/MM/YYYY  ·  YYYY-MM-DD  ·  DD-MMM-YYYY  ·  Excel date cells  ·  DD.MM.YYYY', style: 1 }, { value: '' }],
        [{ value: 'Accepted amount formats', style: 0 }, { value: '' }],
        [{ value: '1,250,400.50  ·  ₦1,250,400.50  ·  NGN 1,250,400.50  ·  USD 213,365.00  ·  (45,000.00) for a debit  ·  1,250.00 DR / 1,250.00 CR', style: 1 }, { value: '' }],
        [{ value: 'Limits', style: 0 }, { value: '' }],
        [{ value: `Maximum file size ${Math.round(STATEMENT_MAX_BYTES / (1024 * 1024))} MB · maximum ${STATEMENT_MAX_ROWS.toLocaleString()} rows per upload · .xlsx and .csv accepted (.xls must be re-saved as .xlsx)`, style: 1 }, { value: '' }],
        [{ value: 'What gets rejected', style: 0 }, { value: '' }],
        [{ value: 'A row with an unreadable date or amount is rejected and reported by Excel row number — it is never silently dropped. A row carrying both a Debit and a Credit is rejected so nothing is double-counted.', style: 1 }, { value: '' }],
        [{ value: 'What gets skipped (and listed)', style: 0 }, { value: '' }],
        [{ value: 'Rows whose first cell starts with Opening Balance, Closing Balance, Balance B/F, Total, Sub-Total, Carried Forward, or similar summary text.', style: 1 }, { value: '' }],
        [{ value: 'Important', style: 0 }, { value: '' }],
        [{ value: 'Approved formulas are disabled on upload: text that starts with =, +, @ or a tab is stored as plain text. Formulas in numeric cells cannot execute.', style: 3 }, { value: '' }],
      ],
      columnWidths: [110],
      styles: instructionStyles,
    },
  ]);

  const fileName = 'Pluck-Agro-Bank-Statement-Template.xlsx';
  return new NextResponse(new Uint8Array(workbook), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Content-Length': String(workbook.length),
      'Cache-Control': 'no-store',
    },
  });
}
