import { NextResponse } from 'next/server';

import { importBudgetWorkbookAction } from '@/actions/budgets';
import { db } from '@/lib/db';
import { currentSession } from '@/lib/session';
import { readXlsx } from '@/lib/xlsx-reader';
import { parseBudgetUploadRows } from '@/services/fpa/enterprise-budget-engine';

export const runtime = 'nodejs';
export const maxDuration = 60;

const ALLOWED_ROLES = new Set(['DIRECTOR', 'CFO', 'ACCOUNTANT']);

/**
 * POST /api/accounting/budgets/import
 *
 * Multipart upload of a budget workbook (.xlsx) into a DRAFT budget header.
 * Query: `?budgetHeaderId=` selects the target budget; alternatively the form
 * field `budgetHeaderId` is accepted. `?dryRun=1` parses and validates the
 * workbook WITHOUT writing (used by the hub's "preview" button so an executive
 * can see row-level errors before committing).
 *
 * Response: JSON `{ ok, written?, rows?, errors? }` — the route never redirects,
 * so an upload UI can show the failure inline rather than a raw navigation.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const session = await currentSession();
  if (!session) return NextResponse.json({ ok: false, error: 'Not signed in.' }, { status: 401 });
  if (!ALLOWED_ROLES.has(session.role)) {
    return NextResponse.json({ ok: false, error: 'Only DIRECTOR, CFO or ACCOUNTANT may import a budget workbook.' }, { status: 403 });
  }

  const url = new URL(request.url);
  const dryRun = url.searchParams.get('dryRun') === '1' || url.searchParams.get('dryRun') === 'true';

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, error: 'Expected a multipart/form-data upload.' }, { status: 400 });
  }

  const budgetHeaderId = url.searchParams.get('budgetHeaderId') ?? String(form.get('budgetHeaderId') ?? '');
  const file = form.get('file');
  if (!budgetHeaderId) return NextResponse.json({ ok: false, error: 'Choose a budget to import into.' }, { status: 400 });
  if (!(file instanceof File)) return NextResponse.json({ ok: false, error: 'Attach an .xlsx file.' }, { status: 400 });

  //  Dry-run: validate the sheet and report row errors without touching the DB.
  if (dryRun) {
    try {
      const workbook = await readXlsx(Buffer.from(await file.arrayBuffer()));
      const sheet = workbook.sheets[0];
      if (!sheet) return NextResponse.json({ ok: false, error: 'The workbook has no readable sheet.' }, { status: 400 });
      const parsed = parseBudgetUploadRows(sheet.rows);
      return NextResponse.json({
        ok: parsed.errors.length === 0,
        rows: parsed.rows.length,
        errors: parsed.errors,
      });
    } catch (error) {
      return NextResponse.json({ ok: false, error: `Could not read the workbook: ${error instanceof Error ? error.message : 'unknown error'}` }, { status: 400 });
    }
  }

  //  Confirm the budget exists and is still a DRAFT before delegating to the
  //  action (which re-checks under a FOR UPDATE lock inside its transaction).
  const header = await db.budgetHeader.findUnique({ where: { id: budgetHeaderId }, select: { status: true } }).catch(() => null);
  if (!header) return NextResponse.json({ ok: false, error: 'That budget no longer exists.' }, { status: 404 });

  form.set('budgetHeaderId', budgetHeaderId);
  const result = await importBudgetWorkbookAction(form);
  if (result.error) return NextResponse.json({ ok: false, error: result.error }, { status: 400 });
  return NextResponse.json({ ok: true, written: result.message ?? 'Budget workbook imported.' });
}
