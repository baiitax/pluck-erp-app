/**
 * GET /api/accounting/budgets/export?budgetHeaderId=&format=xlsx|csv
 *
 * Formula-safe export of a budget's line-level detail (the workbench Lines
 * tab and the variance schedule). Every text cell is sanitised against
 * spreadsheet formula injection: a value starting with = + - @ (or a leading
 * tab/CR/LF) is prefixed with an apostrophe so it opens as plain text.
 *
 *   format=csv  → text/csv, built by `toCsv` (the same guard the accounting
 *                 export endpoint uses)
 *   format=xlsx → in-process workbook built by `buildXlsx` (zero npm dep)
 *
 * Auth: DIRECTOR | CFO | ACCOUNTANT (`accounting.read`).
 */

import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { can } from '@/lib/rbac';
import { db } from '@/lib/db';
import { toDecimal } from '@/lib/money';
import { toCsv } from '@/lib/database-export-format';
import { buildXlsx, type XlsxCell } from '@/lib/xlsx-writer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_ROLES = new Set(['DIRECTOR', 'CFO', 'ACCOUNTANT']);

/** Prefix a leading formula-trigger character with an apostrophe. */
function safeText(value: string | null | undefined): string {
  const text = value === null || value === undefined ? '' : String(value);
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) return `'${text}`;
  return text;
}

export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  if (!can(user.role, 'accounting.read')) return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting.read' }, { status: 403 });
  if (!ALLOWED_ROLES.has(user.role)) return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting roles only' }, { status: 403 });

  const url = new URL(request.url);
  const budgetHeaderId = url.searchParams.get('budgetHeaderId');
  const format = url.searchParams.get('format') === 'csv' ? 'csv' : 'xlsx';
  if (!budgetHeaderId) return NextResponse.json({ ok: false, error: 'MISSING_BUDGET_HEADER_ID' }, { status: 400 });

  const header = await db.budgetHeader.findUnique({ where: { id: budgetHeaderId } });
  if (!header) return NextResponse.json({ ok: false, error: 'BUDGET_NOT_FOUND' }, { status: 404 });

  const lines = await db.budgetLine.findMany({
    where: { budgetHeaderId: header.id },
    orderBy: [{ division: 'asc' }, { glAccountId: 'asc' }, { fiscalPeriodId: 'asc' }],
    include: { glAccount: { select: { accountCode: true, name: true, accountType: true } }, fiscalPeriod: { select: { periodCode: true } } },
  });

  const rows = lines.map((l) => {
    const original = toDecimal(l.budgetAmountNgn);
    const revised = toDecimal(l.revisedAmountNgn);
    const live = revised.isZero() && !original.isZero() ? original : revised;
    return {
      Budget: header.budgetCode,
      GLCode: l.glAccount.accountCode,
      Account: l.glAccount.name,
      Type: l.glAccount.accountType,
      Division: l.division,
      Period: l.fiscalPeriod.periodCode,
      Original: original.toFixed(2),
      VirementNet: toDecimal(l.virementNetNgn).toFixed(2),
      Revised: live.toFixed(2),
      SpreadMethod: l.spreadMethod,
      Notes: safeText(l.notes ?? ''),
    };
  });

  const safeBase = header.budgetCode.replace(/[^A-Za-z0-9_-]/g, '-');

  if (format === 'csv') {
    const data = rows.length > 0 ? rows : [{ Budget: header.budgetCode, GLCode: '', Account: 'No budget lines', Type: '', Division: '', Period: '', Original: '', VirementNet: '', Revised: '', SpreadMethod: '', Notes: '' }];
    const csv = toCsv(data);
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="budget-${safeBase}.csv"`,
        'Cache-Control': 'private, no-store',
      },
    });
  }

  const head = { bold: true, fontSize: 11, color: 'FFFFFFFF', fill: 'FF2C4418', align: 'left' as const, border: true, wrap: true };
  const body = { fontSize: 11, color: 'FF111C09' };
  const columns = ['Budget', 'GLCode', 'Account', 'Type', 'Division', 'Period', 'Original', 'VirementNet', 'Revised', 'SpreadMethod', 'Notes'];
  const headerRow: XlsxCell[] = columns.map((c) => ({ value: c, style: 0 }));
  const bodyRows: XlsxCell[][] = rows.map((r) => [
    { value: r.Budget, style: 1 },
    { value: r.GLCode, style: 1 },
    { value: r.Account, style: 1 },
    { value: r.Type, style: 1 },
    { value: r.Division, style: 1 },
    { value: r.Period, style: 1 },
    { value: Number(r.Original), type: 'number', style: 1 },
    { value: Number(r.VirementNet), type: 'number', style: 1 },
    { value: Number(r.Revised), type: 'number', style: 1 },
    { value: r.SpreadMethod, style: 1 },
    { value: r.Notes, style: 1 },
  ]);

  const workbook = buildXlsx([
    {
      name: 'Budget_Lines',
      rows: [headerRow, ...bodyRows],
      columnWidths: [16, 10, 40, 14, 16, 12, 16, 14, 16, 18, 40],
      freezeRows: 1,
      styles: [head, body],
    },
  ]);

  return new NextResponse(new Uint8Array(workbook), {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="budget-${safeBase}.xlsx"`,
      'Content-Length': String(workbook.length),
      'Cache-Control': 'private, no-store',
    },
  });
}
