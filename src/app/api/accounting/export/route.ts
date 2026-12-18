import { NextResponse } from 'next/server';

import { getCurrentUser } from '@/lib/auth';
import { toCsv } from '@/lib/database-export-format';
import { can } from '@/lib/rbac';
import {
  getApAging, getArAging, getBalanceSheet, getGeneralLedger, getIndirectCashFlow, getProfitAndLoss, getTrialBalance,
  type DivisionFilter, type StatementFilters,
} from '@/services/accounting/financial-statements-engine';
import { getVatReturnSummary, getWhtSchedule } from '@/services/accounting/tax-engine';
import { db } from '@/lib/db';
import { toDecimal } from '@/lib/money';
import { monthEndIso, monthStartIso, todayIso, dateParam } from '@/lib/dates';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/accounting/export?report=<type>&… — CSV download for every
 * accounting report. Cells pass through `csvCell` in `toCsv`, which prefixes
 * any value starting with = + - @ with an apostrophe (spreadsheet formula
 * injection guard) and quotes every field.
 *
 * Role policy: DIRECTOR, CFO and ACCOUNTANT only — `accounting.read`.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: 'UNAUTHENTICATED' }, { status: 401 });
  if (!can(user.role, 'accounting.read')) return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting.read' }, { status: 403 });
  if (!['DIRECTOR', 'CFO', 'ACCOUNTANT'].includes(user.role)) return NextResponse.json({ ok: false, error: 'FORBIDDEN: accounting' }, { status: 403 });

  const url = new URL(request.url);
  const report = url.searchParams.get('report') ?? '';
  const today = todayIso();
  const startDate = dateParam(url.searchParams.get('startDate') ?? undefined, monthStartIso(today));
  const endDate = dateParam(url.searchParams.get('endDate') ?? undefined, monthEndIso(today));
  const division = (['ALL_CONSOLIDATED', 'AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'].includes(url.searchParams.get('division') ?? '') ? url.searchParams.get('division')! : 'ALL_CONSOLIDATED') as DivisionFilter;
  const filters: StatementFilters = { startDate, endDate, division, comparisonMode: 'NONE', showZeroBalanceAccounts: url.searchParams.get('showZero') === '1' };

  let rows: Record<string, unknown>[] = [];
  switch (report) {
    case 'trial-balance': {
      const r = await getTrialBalance(filters);
      rows = r.rows.map((x) => ({ Code: x.code, Account: x.name, Type: x.type, OpeningDr: x.openingDebit.toFixed(2), OpeningCr: x.openingCredit.toFixed(2), PeriodDr: x.periodDebit.toFixed(2), PeriodCr: x.periodCredit.toFixed(2), ClosingDr: x.closingDebit.toFixed(2), ClosingCr: x.closingCredit.toFixed(2) }));
      break;
    }
    case 'profit-loss': {
      const r = await getProfitAndLoss(filters);
      const all = [...r.revenue, ...r.otherIncome, ...r.cogs, ...r.expenses, ...r.otherExpenses];
      rows = all.map((x) => ({ Code: x.code, Account: x.name, AgroExport: x.byDivision.AGRO_EXPORT.toFixed(2), PoultryFarm: x.byDivision.POULTRY_FARM.toFixed(2), CorporateHQ: x.byDivision.CORPORATE_HQ.toFixed(2), Consolidated: x.total.toFixed(2), Budget: x.budget === null ? '' : x.budget.toFixed(2) }));
      break;
    }
    case 'balance-sheet': {
      const r = await getBalanceSheet(filters);
      rows = [
        ...r.assets.map((x) => ({ Section: 'ASSET', Code: x.code, Account: x.name, Balance: x.balance.toFixed(2) })),
        ...r.liabilities.map((x) => ({ Section: 'LIABILITY', Code: x.code, Account: x.name, Balance: x.balance.toFixed(2) })),
        ...r.equity.map((x) => ({ Section: 'EQUITY', Code: x.code, Account: x.name, Balance: x.balance.toFixed(2) })),
        { Section: 'EQUITY', Code: '3120', Account: 'Current period earnings (unclosed)', Balance: r.totals.currentPeriodEarnings.toFixed(2) },
      ];
      break;
    }
    case 'cash-flow': {
      const r = await getIndirectCashFlow(filters);
      rows = [
        { Section: 'OPENING', Label: 'Opening cash', Amount: r.openingCash.toFixed(2) },
        ...r.operating.lines.map((l) => ({ Section: 'OPERATING', Label: l.label, Amount: l.amount.toFixed(2) })),
        ...r.investing.lines.map((l) => ({ Section: 'INVESTING', Label: l.label, Amount: l.amount.toFixed(2) })),
        ...r.financing.lines.map((l) => ({ Section: 'FINANCING', Label: l.label, Amount: l.amount.toFixed(2) })),
        { Section: 'FX', Label: 'FX effect', Amount: r.fxEffect.toFixed(2) },
        { Section: 'CLOSING', Label: 'Closing cash', Amount: r.closingCash.toFixed(2) },
      ];
      break;
    }
    case 'ar-aging': {
      const r = await getArAging(filters);
      rows = r.rows.map((x) => ({ Party: x.partyName, Document: x.documentRef, Date: x.documentDate.toISOString().slice(0, 10), Due: x.dueDate.toISOString().slice(0, 10), DaysOverdue: x.daysOverdue, Outstanding: x.outstanding.toFixed(2), Bucket: x.bucket }));
      break;
    }
    case 'ap-aging': {
      const r = await getApAging(filters);
      rows = r.rows.map((x) => ({ Party: x.partyName, Document: x.documentRef, Date: x.documentDate.toISOString().slice(0, 10), Due: x.dueDate.toISOString().slice(0, 10), DaysOverdue: x.daysOverdue, Outstanding: x.outstanding.toFixed(2), Bucket: x.bucket }));
      break;
    }
    case 'gl-register': {
      const accountId = url.searchParams.get('accountId') ?? '';
      const r = await getGeneralLedger({ ...filters, accountId: accountId || null });
      rows = r.lines.map((l) => ({ Date: l.entryDate.toISOString().slice(0, 10), Journal: l.entryRef, Account: `${l.accountCode} ${l.accountName}`, Source: l.sourceType, Memo: l.lineMemo ?? l.memo, Division: l.division, Debit: l.debit.toFixed(2), Credit: l.credit.toFixed(2), Running: l.runningBalance.toFixed(2) }));
      break;
    }
    case 'chart-of-accounts': {
      const accounts = await db.glAccount.findMany({ where: { ...(division !== 'ALL_CONSOLIDATED' ? { division } : {}) }, orderBy: { accountCode: 'asc' } });
      rows = accounts.map((a) => ({ Code: a.accountCode, Account: a.name, Type: a.accountType, Division: a.division, NormalBalance: a.normalBalance, ControlAccount: a.isControlAccount ? 'YES' : 'NO', Active: a.isActive ? 'YES' : 'NO' }));
      break;
    }
    case 'tax-vat-wht': {
      const taxFilters = { startDate, endDate, division };
      const [vat, wht] = await Promise.all([getVatReturnSummary(taxFilters), getWhtSchedule(taxFilters)]);
      rows = [
        ...vat.outputVat.map((l) => ({ Flow: 'VAT_OUTPUT', Party: '', Document: l.taxCode, Base: l.taxableBase.toFixed(2), Tax: l.taxAmount.toFixed(2) })),
        ...vat.inputVat.map((l) => ({ Flow: 'VAT_INPUT', Party: '', Document: l.taxCode, Base: l.taxableBase.toFixed(2), Tax: l.taxAmount.toFixed(2) })),
        ...wht.payableRows.map((r) => ({ Flow: 'WHT_PAYABLE', Party: r.partyName, Document: r.documentRef, Base: r.taxableBase.toFixed(2), Tax: r.whtAmount.toFixed(2) })),
        ...wht.receivableRows.map((r) => ({ Flow: 'WHT_RECEIVABLE', Party: r.partyName, Document: r.documentRef, Base: r.taxableBase.toFixed(2), Tax: r.whtAmount.toFixed(2) })),
      ];
      break;
    }
    default:
      return NextResponse.json({ ok: false, error: 'UNKNOWN_REPORT' }, { status: 404 });
  }

  if (rows.length === 0) {
    // A CSV of a header-only report still needs a header row; emit a single
    // zero row so a spreadsheet opens cleanly rather than as an empty file.
    rows = [{ Report: report, Note: 'No data for the selected window' }];
  }
  const csv = toCsv(rows);
  const safeName = report.replace(/[^a-z0-9-]/gi, '-');
  return new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeName}-${startDate}-to-${endDate}.csv"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
