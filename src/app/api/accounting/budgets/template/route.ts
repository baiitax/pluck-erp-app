/**
 * GET /api/accounting/budgets/template
 *
 * Streams the canonical budget upload template as an .xlsx workbook built in
 * process with the zero-dep writer.
 *
 *   Sheet 1 "Budget_Upload" — the 7-column arrangement matching
 *     `BUDGET_TEMPLATE_COLUMNS` (GL Account Code, GL Account Name, Division,
 *     Fiscal Period (YYYY-MM), Annual Budget (NGN), Spread Method, Notes)
 *     with a frozen header row and two illustrative rows.
 *   Sheet 2 "Instructions" — how to fill it in and what the importer rejects.
 *
 * Auth: ACCOUNTANT | CFO | DIRECTOR (accounting.read) — the same set that can
 * open the budget workbench.
 */

import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { buildXlsx, type XlsxCell } from '@/lib/xlsx-writer';
import { BUDGET_TEMPLATE_COLUMNS } from '@/services/fpa/enterprise-budget-engine';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_ROLES = new Set(['ACCOUNTANT', 'CFO', 'DIRECTOR']);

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
  if (!user) return NextResponse.json({ error: 'Sign in to download the template.' }, { status: 401 });
  if (!ALLOWED_ROLES.has(user.role) || !can(user.role, 'accounting.read')) {
    return NextResponse.json({ error: 'Your role cannot download the budget template.' }, { status: 403 });
  }

  const headerRow: XlsxCell[] = BUDGET_TEMPLATE_COLUMNS.map((c) => ({ value: c, style: HEADER_STYLE }));

  const samples: XlsxCell[][] = [
    [
      { value: '4110', style: SAMPLE_STYLE },
      { value: 'Export Sales — Gum Arabic', style: SAMPLE_STYLE },
      { value: 'AGRO_EXPORT', style: SAMPLE_STYLE },
      { value: '2026-01', style: SAMPLE_STYLE },
      { value: 12500000, type: 'number', style: SAMPLE_STYLE },
      { value: 'EVEN_12', style: SAMPLE_STYLE },
      { value: 'Sample row — replace with your own', style: SAMPLE_STYLE },
    ],
    [
      { value: '5130', style: SAMPLE_STYLE },
      { value: 'Poultry Feed / Vet / Amortization COGS', style: SAMPLE_STYLE },
      { value: 'POULTRY_FARM', style: SAMPLE_STYLE },
      { value: '2026-02', style: SAMPLE_STYLE },
      { value: 4200000, type: 'number', style: SAMPLE_STYLE },
      { value: 'GUM_SEASONAL_CURVE', style: SAMPLE_STYLE },
      { value: 'Sample row — replace with your own', style: SAMPLE_STYLE },
    ],
  ];

  const workbook = buildXlsx([
    {
      name: 'Budget_Upload',
      rows: [headerRow, ...samples],
      columnWidths: [16, 44, 16, 22, 22, 22, 40],
      freezeRows: 1,
      styles: uploadStyles,
    },
    {
      name: 'Instructions',
      rows: [
        [{ value: 'Pluck Agro — Budget Upload Template', style: 0 }, { value: '', style: 0 }],
        [{ value: 'How to use this template', style: 1 }, { value: '' }],
        [{ value: '1. Replace the two sample rows with your budget lines. One row = one account, one division, one fiscal period.', style: 1 }, { value: '' }],
        [{ value: '2. Keep the header row exactly as it is — the importer reads columns by name, so a re-ordered export still imports.', style: 1 }, { value: '' }],
        [{ value: '3. GL Account Code must be a 4-digit code that exists in the Chart of Accounts.', style: 1 }, { value: '' }],
        [{ value: '4. Fiscal Period must be YYYY-MM and belong to the budget header\'s fiscal year.', style: 1 }, { value: '' }],
        [{ value: '5. Annual Budget (NGN) is a plain number — no currency symbols or thousands separators needed (both are tolerated).', style: 1 }, { value: '' }],
        [{ value: '6. Division is AGRO_EXPORT, POULTRY_FARM or CORPORATE_HQ (defaults to CORPORATE_HQ if blank).', style: 1 }, { value: '' }],
        [{ value: '7. Spread Method (optional): EVEN_12, GUM_SEASONAL_CURVE, FRONT_LOADED, BACK_LOADED.', style: 1 }, { value: '' }],
        [{ value: 'What gets rejected', style: 0 }, { value: '' }],
        [{ value: 'A row with an unreadable GL code, an unknown fiscal period, or an unreadable amount aborts the whole import and is reported by Excel row number — nothing is silently dropped.', style: 1 }, { value: '' }],
        [{ value: 'Important', style: 0 }, { value: '' }],
        [{ value: 'Import writes only into a DRAFT budget. Formulas in cells are stored as plain text and never execute.', style: 3 }, { value: '' }],
      ],
      columnWidths: [120],
      styles: instructionStyles,
    },
  ]);

  const fileName = 'Pluck-Agro-Budget-Template.xlsx';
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
