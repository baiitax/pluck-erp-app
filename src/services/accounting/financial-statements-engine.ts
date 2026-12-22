/**
 * ============================================================================
 *  FINANCIAL STATEMENTS ENGINE
 *  ---------------------------------------------------------------------------
 *  Read-only report layer over `journal_entries` / `journal_lines` /
 *  `gl_accounts`. Every statement accepts the same filter contract:
 *
 *    startDate, endDate     — inclusive report window (YYYY-MM-DD)
 *    comparisonMode         — NONE | PRIOR_PERIOD | PRIOR_YEAR | BUDGET
 *    division               — ALL_CONSOLIDATED | AGRO_EXPORT | POULTRY_FARM |
 *                             CORPORATE_HQ
 *    showZeroBalanceAccounts — include accounts with nil movement/balance
 *
 *  Statements:
 *    1. Trial Balance            — Dr = Cr, proving the ledger is balanced.
 *    2. GL & Account Register    — per-account movement + optional account filter.
 *    3. Profit & Loss            — divisional columns + monthly + budget vs actual.
 *    4. Balance Sheet            — Assets = Liabilities + Equity (to the kobo).
 *    5. Indirect Cash Flow       — Opening + Operating + Investing + Financing
 *                                  + FX = Closing.
 *    6. AR Aging                 — outstanding customer invoices by bucket.
 *    7. AP Aging                 — outstanding vendor bills by bucket.
 *    8. getAccountDrilldownLines — the register lines behind any clicked cell,
 *                                  with source-document links.
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

import { db as rootDb } from '@/lib/db';
import { Decimal, money, toDecimal } from '@/lib/money';
import { utcDate } from '@/services/accounting/posting-engine';
import type { BusinessDivision } from '@/services/accounting/types';
import { DIVISIONS } from '@/services/accounting/types';

type Db = PrismaClient | Prisma.TransactionClient;

export type ComparisonMode = 'NONE' | 'PRIOR_PERIOD' | 'PRIOR_YEAR' | 'BUDGET';
export type DivisionFilter = 'ALL_CONSOLIDATED' | BusinessDivision;

export interface StatementFilters {
  startDate: string;
  endDate: string;
  comparisonMode: ComparisonMode;
  division: DivisionFilter;
  showZeroBalanceAccounts: boolean;
}

/**
 * The ledger only ever carries journals that reached the books — a DRAFT,
 * REJECTED or REVERSED journal is not part of the numbers.
 */
export const POSTED_STATUSES = ['AUTO_POSTED', 'APPROVED_POSTED'] as const;

/** Inclusive [from, to] date window → Prisma filter on `entryDate`. */
export function dateWindow(startDate: string, endDate: string): Prisma.DateTimeFilter {
  return { gte: utcDate(startDate), lte: utcDate(endDate) };
}

/** Prior-period window of the same length, immediately before `startDate`. */
export function priorPeriodWindow(startDate: string, endDate: string): { startDate: string; endDate: string } {
  const s = utcDate(startDate);
  const e = utcDate(endDate);
  const days = Math.max(1, Math.round((e.getTime() - s.getTime()) / 86_400_000) + 1);
  const priorEnd = new Date(s.getTime() - 86_400_000);
  const priorStart = new Date(priorEnd.getTime() - (days - 1) * 86_400_000);
  return { startDate: priorStart.toISOString().slice(0, 10), endDate: priorEnd.toISOString().slice(0, 10) };
}

/** Prior-year window (same calendar dates, one year earlier). */
export function priorYearWindow(startDate: string, endDate: string): { startDate: string; endDate: string } {
  const shift = (d: string): string => { const dt = utcDate(d); dt.setUTCFullYear(dt.getUTCFullYear() - 1); return dt.toISOString().slice(0, 10); };
  return { startDate: shift(startDate), endDate: shift(endDate) };
}

/** Division predicate — `ALL_CONSOLIDATED` means no restriction. */
function divisionWhere(division: DivisionFilter): { division?: BusinessDivision } {
  return division === 'ALL_CONSOLIDATED' ? {} : { division };
}

// ---------------------------------------------------------------------------
//  Account rows (cached per call)
// ---------------------------------------------------------------------------

export interface AccountRow {
  id: string;
  code: string;
  name: string;
  type: string;
  normalBalance: 'DEBIT' | 'CREDIT';
  cashFlowSection: string;
  isControlAccount: boolean;
}

async function loadAccounts(client: Db): Promise<AccountRow[]> {
  const rows = await client.glAccount.findMany({
    orderBy: [{ accountCode: 'asc' }],
    select: { id: true, accountCode: true, name: true, accountType: true, normalBalance: true, cashFlowSection: true, isControlAccount: true },
  });
  return rows.map((r) => ({
    id: r.id, code: r.accountCode, name: r.name, type: r.accountType,
    normalBalance: r.normalBalance as 'DEBIT' | 'CREDIT',
    cashFlowSection: r.cashFlowSection, isControlAccount: r.isControlAccount,
  }));
}

export interface MovementRow {
  accountId: string; code: string; name: string; type: string;
  normalBalance: 'DEBIT' | 'CREDIT'; cashFlowSection: string;
  debit: Decimal; credit: Decimal;
  /** Signed by normal-balance side (positive = normal balance grows). */
  movement: Decimal;
}

async function aggregateMovements(
  client: Db,
  where: Prisma.JournalLineWhereInput,
  accounts: AccountRow[],
): Promise<Map<string, { debit: Decimal; credit: Decimal }>> {
  const grouped = await client.journalLine.groupBy({
    by: ['glAccountId'],
    where,
    _sum: { debitNgn: true, creditNgn: true },
  });
  const map = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const g of grouped) {
    map.set(g.glAccountId, { debit: toDecimal(g._sum.debitNgn ?? 0), credit: toDecimal(g._sum.creditNgn ?? 0) });
  }
  void accounts;
  return map;
}

function toMovementRow(acc: AccountRow, debit: Decimal, credit: Decimal): MovementRow {
  const movement = acc.normalBalance === 'DEBIT' ? debit.minus(credit) : credit.minus(debit);
  return { accountId: acc.id, code: acc.code, name: acc.name, type: acc.type, normalBalance: acc.normalBalance, cashFlowSection: acc.cashFlowSection, debit, credit, movement };
}

// ---------------------------------------------------------------------------
//  1. TRIAL BALANCE
// ---------------------------------------------------------------------------

export interface TrialBalanceRow {
  accountId: string; code: string; name: string; type: string;
  openingDebit: Decimal; openingCredit: Decimal;
  periodDebit: Decimal; periodCredit: Decimal;
  closingDebit: Decimal; closingCredit: Decimal;
}

export interface TrialBalanceReport {
  filters: StatementFilters;
  rows: TrialBalanceRow[];
  totals: { openingDebit: Decimal; openingCredit: Decimal; periodDebit: Decimal; periodCredit: Decimal; closingDebit: Decimal; closingCredit: Decimal };
  balanced: boolean;
}

export async function getTrialBalance(filters: StatementFilters, client: Db = rootDb): Promise<TrialBalanceReport> {
  const accounts = await loadAccounts(client);
  const div = divisionWhere(filters.division);
  const postedWhere = { journalEntry: { approvalStatus: { in: [...POSTED_STATUSES] }, ...div } };

  const beforeStart = new Date(utcDate(filters.startDate).getTime() - 86_400_000);
  const openingMap = await aggregateMovements(client, { ...postedWhere, journalEntry: { ...postedWhere.journalEntry, entryDate: { lte: beforeStart } } }, accounts);
  const periodMap = await aggregateMovements(client, { ...postedWhere, journalEntry: { ...postedWhere.journalEntry, entryDate: dateWindow(filters.startDate, filters.endDate) } }, accounts);

  const rows: TrialBalanceRow[] = [];
  const totals = { openingDebit: toDecimal(0), openingCredit: toDecimal(0), periodDebit: toDecimal(0), periodCredit: toDecimal(0), closingDebit: toDecimal(0), closingCredit: toDecimal(0) };

  for (const acc of accounts) {
    const o = openingMap.get(acc.id) ?? { debit: toDecimal(0), credit: toDecimal(0) };
    const p = periodMap.get(acc.id) ?? { debit: toDecimal(0), credit: toDecimal(0) };
    const openDr = o.debit.minus(o.credit);
    const closeDr = openDr.plus(p.debit).minus(p.credit);
    const hasActivity = !o.debit.isZero() || !o.credit.isZero() || !p.debit.isZero() || !p.credit.isZero();
    if (!hasActivity && !filters.showZeroBalanceAccounts) continue;

    const openingDebit = openDr.gt(0) ? openDr : toDecimal(0);
    const openingCredit = openDr.lt(0) ? openDr.abs() : toDecimal(0);
    const closingDebit = closeDr.gt(0) ? closeDr : toDecimal(0);
    const closingCredit = closeDr.lt(0) ? closeDr.abs() : toDecimal(0);
    rows.push({ accountId: acc.id, code: acc.code, name: acc.name, type: acc.type, openingDebit, openingCredit, periodDebit: p.debit, periodCredit: p.credit, closingDebit, closingCredit });
    totals.openingDebit = totals.openingDebit.plus(openingDebit); totals.openingCredit = totals.openingCredit.plus(openingCredit);
    totals.periodDebit = totals.periodDebit.plus(p.debit); totals.periodCredit = totals.periodCredit.plus(p.credit);
    totals.closingDebit = totals.closingDebit.plus(closingDebit); totals.closingCredit = totals.closingCredit.plus(closingCredit);
  }

  const balanced = totals.closingDebit.eq(totals.closingCredit) && totals.periodDebit.eq(totals.periodCredit) && totals.openingDebit.eq(totals.openingCredit);
  return { filters, rows, totals, balanced };
}

// ---------------------------------------------------------------------------
//  2. GENERAL LEDGER / ACCOUNT REGISTER
// ---------------------------------------------------------------------------

export interface RegisterLine {
  journalEntryId: string; entryRef: string; entryDate: Date; memo: string; sourceType: string; sourceId: string | null;
  accountId: string; accountCode: string; accountName: string;
  debit: Decimal; credit: Decimal; runningBalance: Decimal;
  lineMemo: string | null; division: string;
}

export async function getGeneralLedger(
  filters: StatementFilters & { accountId?: string | null },
  client: Db = rootDb,
): Promise<{ filters: StatementFilters; openingBalance: Decimal; lines: RegisterLine[]; periodDebit: Decimal; periodCredit: Decimal; closingBalance: Decimal }> {
  const accounts = await loadAccounts(client);
  const accFilter = filters.accountId ? accounts.filter((a) => a.id === filters.accountId) : accounts;
  const div = divisionWhere(filters.division);
  const beforeStart = new Date(utcDate(filters.startDate).getTime() - 86_400_000);

  const baseWhere: Prisma.JournalLineWhereInput = {
    glAccountId: { in: accFilter.map((a) => a.id) },
    journalEntry: { approvalStatus: { in: [...POSTED_STATUSES] }, ...div },
  };
  const openingAgg = await client.journalLine.aggregate({ where: { ...baseWhere, journalEntry: { ...baseWhere.journalEntry as object, entryDate: { lte: beforeStart } } }, _sum: { debitNgn: true, creditNgn: true } });
  let running = toDecimal(openingAgg._sum.debitNgn ?? 0).minus(toDecimal(openingAgg._sum.creditNgn ?? 0));
  const openingBalance = running;

  const lines = await client.journalLine.findMany({
    where: { ...baseWhere, journalEntry: { ...baseWhere.journalEntry as object, entryDate: dateWindow(filters.startDate, filters.endDate) } },
    orderBy: [{ journalEntry: { entryDate: 'asc' } }, { journalEntry: { entryRef: 'asc' } }, { lineNo: 'asc' }],
    include: { journalEntry: { select: { id: true, entryRef: true, entryDate: true, memo: true, sourceType: true, sourceId: true } }, glAccount: { select: { id: true, accountCode: true, name: true } } },
  });

  const out: RegisterLine[] = [];
  let periodDebit = toDecimal(0); let periodCredit = toDecimal(0);
  for (const l of lines) {
    const d = toDecimal(l.debitNgn); const c = toDecimal(l.creditNgn);
    running = running.plus(d).minus(c);
    periodDebit = periodDebit.plus(d); periodCredit = periodCredit.plus(c);
    out.push({
      journalEntryId: l.journalEntryId, entryRef: l.journalEntry.entryRef, entryDate: l.journalEntry.entryDate, memo: l.journalEntry.memo,
      sourceType: l.journalEntry.sourceType, sourceId: l.journalEntry.sourceId,
      accountId: l.glAccount.id, accountCode: l.glAccount.accountCode, accountName: l.glAccount.name,
      debit: d, credit: c, runningBalance: running, lineMemo: l.memo, division: l.division,
    });
  }
  return { filters, openingBalance, lines: out, periodDebit, periodCredit, closingBalance: running };
}

// ---------------------------------------------------------------------------
//  3. PROFIT & LOSS — divisional columns + monthly + budget vs actual
// ---------------------------------------------------------------------------

export interface PnlAccountRow {
  accountId: string; code: string; name: string; type: string;
  byDivision: Record<BusinessDivision, Decimal>;
  byMonth: Record<string, Decimal>;
  total: Decimal;
  budget: Decimal | null;
  variance: Decimal | null;
}

export interface ProfitAndLossReport {
  filters: StatementFilters;
  revenue: PnlAccountRow[]; cogs: PnlAccountRow[]; expenses: PnlAccountRow[];
  otherIncome: PnlAccountRow[]; otherExpenses: PnlAccountRow[];
  totals: {
    revenueByDivision: Record<BusinessDivision, Decimal>; revenueTotal: Decimal; revenueBudget: Decimal;
    cogsByDivision: Record<BusinessDivision, Decimal>; cogsTotal: Decimal;
    expenseByDivision: Record<BusinessDivision, Decimal>; expenseTotal: Decimal;
    grossProfitByDivision: Record<BusinessDivision, Decimal>; grossProfitTotal: Decimal;
    netProfitByDivision: Record<BusinessDivision, Decimal>; netProfitTotal: Decimal;
    netProfitBudget: Decimal; netProfitVariance: Decimal;
  };
  monthly: { month: string; revenue: Decimal; cogs: Decimal; expenses: Decimal; netProfit: Decimal }[];
}

function emptyByDivision(): Record<BusinessDivision, Decimal> {
  return { AGRO_EXPORT: toDecimal(0), POULTRY_FARM: toDecimal(0), CORPORATE_HQ: toDecimal(0) };
}

function classifyPnlAccount(acc: AccountRow): 'revenue' | 'cogs' | 'expenses' | 'otherIncome' | 'otherExpenses' | null {
  if (acc.type === 'REVENUE') {
    if (acc.code === '4190') return 'otherIncome';
    return 'revenue';
  }
  if (acc.type === 'EXPENSE') {
    if (acc.code === '7110') return 'otherExpenses';
    if (acc.code.startsWith('51')) return 'cogs';
    return 'expenses';
  }
  return null;
}

export async function getProfitAndLoss(filters: StatementFilters, client: Db = rootDb): Promise<ProfitAndLossReport> {
  const accounts = await loadAccounts(client);
  const div = divisionWhere(filters.division);

  const lines = await client.journalLine.findMany({
    where: { glAccountId: { in: accounts.map((a) => a.id) }, journalEntry: { approvalStatus: { in: [...POSTED_STATUSES] }, ...div, entryDate: dateWindow(filters.startDate, filters.endDate) } },
    select: { glAccountId: true, division: true, debitNgn: true, creditNgn: true, journalEntry: { select: { entryDate: true } } },
  });

  const aggregated = new Map<string, { byDivision: Record<BusinessDivision, Decimal>; byMonth: Record<string, Decimal>; total: Decimal }>();
  const monthly = new Map<string, { revenue: Decimal; cogs: Decimal; expenses: Decimal }>();
  const monthKeyOf = (d: Date): string => d.toISOString().slice(0, 7);

  for (const l of lines) {
    const acc = accounts.find((a) => a.id === l.glAccountId);
    if (!acc) continue;
    const kind = classifyPnlAccount(acc);
    if (!kind) continue;
    const d = toDecimal(l.debitNgn); const c = toDecimal(l.creditNgn);
    // Revenue/P&L presentation: revenue is credit-positive, expenses debit-positive.
    const signed = (kind === 'revenue' || kind === 'otherIncome') ? c.minus(d) : d.minus(c);
    let entry = aggregated.get(acc.id);
    if (!entry) { entry = { byDivision: emptyByDivision(), byMonth: {}, total: toDecimal(0) }; aggregated.set(acc.id, entry); }
    const dl = (l.division ?? 'CORPORATE_HQ') as BusinessDivision;
    entry.byDivision[dl] = entry.byDivision[dl].plus(signed);
    const mk = monthKeyOf(l.journalEntry.entryDate);
    entry.byMonth[mk] = (entry.byMonth[mk] ?? toDecimal(0)).plus(signed);
    entry.total = entry.total.plus(signed);

    const m = monthly.get(mk) ?? { revenue: toDecimal(0), cogs: toDecimal(0), expenses: toDecimal(0) };
    if (kind === 'revenue' || kind === 'otherIncome') m.revenue = m.revenue.plus(signed);
    else if (kind === 'cogs') m.cogs = m.cogs.plus(signed);
    else m.expenses = m.expenses.plus(signed);
    monthly.set(mk, m);
  }

  // Budget lookup — the LIVE budget for the fiscal year.
  //
  //  0028 introduced several budget statuses, and the partial unique index
  //  `uq_budget_headers_active_scope` guarantees at most ONE ACTIVE_APPROVED
  //  header per (fiscal_year, division_scope). The comparison therefore reads
  //  the ACTIVE_APPROVED (or LOCKED_CLOSED) budget where one exists and falls
  //  back to a DRAFT so a pre-approval what-if still renders. The line amount
  //  is the live REVISED figure (original + virement net), not the original.
  const year = utcDate(filters.endDate).getUTCFullYear();
  const budgetLines = filters.comparisonMode === 'BUDGET'
    ? await client.budgetLine.findMany({
        where: {
          budgetHeader: {
            fiscalYear: year,
            status: { in: ['ACTIVE_APPROVED', 'LOCKED_CLOSED', 'DRAFT'] },
            ...(filters.division === 'ALL_CONSOLIDATED' ? {} : { divisionScope: filters.division }),
          },
        },
        select: { glAccountId: true, division: true, budgetAmountNgn: true, revisedAmountNgn: true, budgetHeader: { select: { status: true } } },
      })
    : [];
  // Prefer the live approved budget; only when none exists, use the drafts.
  const hasLive = budgetLines.some((b) => b.budgetHeader.status === 'ACTIVE_APPROVED' || b.budgetHeader.status === 'LOCKED_CLOSED');
  const chosen = hasLive
    ? budgetLines.filter((b) => b.budgetHeader.status === 'ACTIVE_APPROVED' || b.budgetHeader.status === 'LOCKED_CLOSED')
    : budgetLines;
  const budgetByAccount = new Map<string, Decimal>();
  for (const b of chosen) {
    const original = toDecimal(b.budgetAmountNgn);
    const revised = toDecimal(b.revisedAmountNgn);
    const amount = revised.isZero() && !original.isZero() ? original : revised;
    budgetByAccount.set(b.glAccountId, (budgetByAccount.get(b.glAccountId) ?? toDecimal(0)).plus(amount));
  }

  const buckets: Record<'revenue' | 'cogs' | 'expenses' | 'otherIncome' | 'otherExpenses', PnlAccountRow[]> = { revenue: [], cogs: [], expenses: [], otherIncome: [], otherExpenses: [] };
  for (const acc of accounts) {
    const kind = classifyPnlAccount(acc);
    if (!kind) continue;
    const entry = aggregated.get(acc.id);
    if (!entry && !filters.showZeroBalanceAccounts) continue;
    const byDivision = entry?.byDivision ?? emptyByDivision();
    const byMonth = entry?.byMonth ?? {};
    const total = entry?.total ?? toDecimal(0);
    const budget = filters.comparisonMode === 'BUDGET' ? (budgetByAccount.get(acc.id) ?? toDecimal(0)) : null;
    buckets[kind].push({ accountId: acc.id, code: acc.code, name: acc.name, type: acc.type, byDivision, byMonth, total, budget, variance: budget === null ? null : total.minus(budget) });
  }
  for (const k of Object.keys(buckets) as Array<keyof typeof buckets>) buckets[k].sort((a, b) => a.code.localeCompare(b.code));

  const sumDiv = (rows: PnlAccountRow[]): Record<BusinessDivision, Decimal> => {
    const out = emptyByDivision();
    for (const r of rows) for (const d of DIVISIONS) out[d] = out[d].plus(r.byDivision[d]);
    return out;
  };
  const revenueByDivision = sumDiv(buckets.revenue);
  const otherIncomeByDivision = sumDiv(buckets.otherIncome);
  const cogsByDivision = sumDiv(buckets.cogs);
  const expenseByDivision = sumDiv(buckets.expenses);
  const otherExpenseByDivision = sumDiv(buckets.otherExpenses);
  const totalDiv = (d: Record<BusinessDivision, Decimal>): Decimal => DIVISIONS.reduce((s, k) => s.plus(d[k]), toDecimal(0));

  const grossProfitByDivision = emptyByDivision();
  const netProfitByDivision = emptyByDivision();
  for (const d of DIVISIONS) {
    grossProfitByDivision[d] = revenueByDivision[d].minus(cogsByDivision[d]);
    netProfitByDivision[d] = revenueByDivision[d].plus(otherIncomeByDivision[d]).minus(cogsByDivision[d]).minus(expenseByDivision[d]).minus(otherExpenseByDivision[d]);
  }
  const revenueTotal = totalDiv(revenueByDivision);
  const revenueBudget = buckets.revenue.reduce((s, r) => s.plus(r.budget ?? 0), toDecimal(0));
  const netProfitTotal = totalDiv(netProfitByDivision);
  const netProfitBudget = revenueBudget
    .minus(buckets.cogs.reduce((s, r) => s.plus(r.budget ?? 0), toDecimal(0)))
    .minus(buckets.expenses.reduce((s, r) => s.plus(r.budget ?? 0), toDecimal(0)));

  const monthlyRows = [...monthly.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([month, v]) => ({ month, revenue: v.revenue, cogs: v.cogs, expenses: v.expenses, netProfit: v.revenue.minus(v.cogs).minus(v.expenses) }));

  return {
    filters,
    revenue: buckets.revenue, cogs: buckets.cogs, expenses: buckets.expenses, otherIncome: buckets.otherIncome, otherExpenses: buckets.otherExpenses,
    totals: {
      revenueByDivision, revenueTotal, revenueBudget,
      cogsByDivision, cogsTotal: totalDiv(cogsByDivision),
      expenseByDivision, expenseTotal: totalDiv(expenseByDivision),
      grossProfitByDivision, grossProfitTotal: totalDiv(grossProfitByDivision),
      netProfitByDivision, netProfitTotal,
      netProfitBudget, netProfitVariance: netProfitTotal.minus(netProfitBudget),
    },
    monthly: monthlyRows,
  };
}

// ---------------------------------------------------------------------------
//  4. BALANCE SHEET — Assets = Liabilities + Equity, to the kobo
// ---------------------------------------------------------------------------

export interface BalanceSheetRow {
  accountId: string; code: string; name: string; type: string; normalBalance: 'DEBIT' | 'CREDIT';
  balance: Decimal;
}

export interface BalanceSheetReport {
  filters: StatementFilters;
  assets: BalanceSheetRow[];
  liabilities: BalanceSheetRow[];
  equity: BalanceSheetRow[];
  totals: {
    assetsTotal: Decimal; liabilitiesTotal: Decimal; equityTotal: Decimal;
    liabilitiesAndEquityTotal: Decimal;
    /** Retained earnings plug (current-period net profit not yet closed out). */
    currentPeriodEarnings: Decimal;
    difference: Decimal;
  };
  balanced: boolean;
}

/**
 * The balance sheet carries the closing balance of every asset/liability/equity
 * account as at `endDate`, plus the retained-earnings plug equal to the net P&L
 * movement from the earliest journal to `endDate` (a standard unclosed-books
 * presentation so Assets = Liabilities + Equity without a year-end close run).
 */
export async function getBalanceSheet(filters: StatementFilters, client: Db = rootDb): Promise<BalanceSheetReport> {
  const accounts = await loadAccounts(client);
  const div = divisionWhere(filters.division);

  const lines = await client.journalLine.findMany({
    where: { journalEntry: { approvalStatus: { in: [...POSTED_STATUSES] }, ...div, entryDate: { lte: utcDate(filters.endDate) } } },
    select: { glAccountId: true, debitNgn: true, creditNgn: true },
  });
  const byAccount = new Map<string, { debit: Decimal; credit: Decimal }>();
  for (const l of lines) {
    const cur = byAccount.get(l.glAccountId) ?? { debit: toDecimal(0), credit: toDecimal(0) };
    cur.debit = cur.debit.plus(toDecimal(l.debitNgn)); cur.credit = cur.credit.plus(toDecimal(l.creditNgn));
    byAccount.set(l.glAccountId, cur);
  }

  const assets: BalanceSheetRow[] = []; const liabilities: BalanceSheetRow[] = []; const equity: BalanceSheetRow[] = [];
  let assetsTotal = toDecimal(0); let liabilitiesTotal = toDecimal(0); let equityTotal = toDecimal(0);
  let currentPeriodEarnings = toDecimal(0);

  for (const acc of accounts) {
    const sums = byAccount.get(acc.id) ?? { debit: toDecimal(0), credit: toDecimal(0) };
    if (acc.type === 'REVENUE' || acc.type === 'EXPENSE') {
      // Net P&L (income − expense) becomes the retained-earnings plug.
      currentPeriodEarnings = currentPeriodEarnings.plus(sums.credit).minus(sums.debit);
      continue;
    }
    // The balance in the account's own normal-balance direction. A
    // CONTRA_ASSET (accumulated depreciation) is credit-normal, so this is
    // positive when the asset has been written down.
    const signed = acc.normalBalance === 'DEBIT' ? sums.debit.minus(sums.credit) : sums.credit.minus(sums.debit);
    if (signed.isZero() && !filters.showZeroBalanceAccounts) continue;
    // PRESENTATION sign: a contra-asset is shown in the asset block as a
    // deduction — `(₦200,000.00)` — and must reduce total assets. Adding it
    // made the sheet overstate assets by twice the accumulated depreciation
    // and broke Assets = Liabilities + Equity.
    const presented = acc.type === 'CONTRA_ASSET' ? signed.negated() : signed;
    const row: BalanceSheetRow = { accountId: acc.id, code: acc.code, name: acc.name, type: acc.type, normalBalance: acc.normalBalance, balance: presented };
    if (acc.type === 'ASSET' || acc.type === 'CONTRA_ASSET') { assets.push(row); assetsTotal = assetsTotal.plus(presented); }
    else if (acc.type === 'LIABILITY') { liabilities.push(row); liabilitiesTotal = liabilitiesTotal.plus(presented); }
    else if (acc.type === 'EQUITY') { equity.push(row); equityTotal = equityTotal.plus(presented); }
  }
  for (const arr of [assets, liabilities, equity]) arr.sort((a, b) => a.code.localeCompare(b.code));

  const liabilitiesAndEquityTotal = liabilitiesTotal.plus(equityTotal).plus(currentPeriodEarnings);
  const difference = assetsTotal.minus(liabilitiesAndEquityTotal);
  return {
    filters, assets, liabilities, equity,
    totals: { assetsTotal, liabilitiesTotal, equityTotal, liabilitiesAndEquityTotal, currentPeriodEarnings, difference },
    balanced: difference.isZero(),
  };
}

// ---------------------------------------------------------------------------
//  5. INDIRECT CASH FLOW — Opening + Operating + Investing + Financing + FX = Closing
// ---------------------------------------------------------------------------

export interface CashFlowLine { label: string; amount: Decimal; accountCode?: string; }

export interface CashFlowReport {
  filters: StatementFilters;
  openingCash: Decimal;
  operating: { lines: CashFlowLine[]; total: Decimal };
  investing: { lines: CashFlowLine[]; total: Decimal };
  financing: { lines: CashFlowLine[]; total: Decimal };
  fxEffect: Decimal;
  netIncrease: Decimal;
  closingCash: Decimal;
  identityHolds: boolean;
}

const CASH_CODES = ['1010', '1130', '1110'];

/**
 * The cash impact of a non-cash account's movement in a period: `credits −
 * debits` on that account, whatever its normal balance or statement section.
 *
 * That is the double-entry identity rather than a convention. Every debit in a
 * posted journal is matched by a credit, so summing `credits − debits` across
 * every non-cash account returns exactly the net debit that landed in cash.
 * Any rule keyed off `normalBalance` breaks it the moment a credit-normal
 * account moves: a payable credited by a supplier bill is a *source* of cash
 * (+), and inverting it would report the purchase as a cash outflow while the
 * change in the cash accounts reports none.
 */
export function cashImpactOf(debit: Decimal, credit: Decimal): Decimal {
  return toDecimal(credit).minus(toDecimal(debit));
}

export async function getIndirectCashFlow(filters: StatementFilters, client: Db = rootDb): Promise<CashFlowReport> {
  const accounts = await loadAccounts(client);
  const div = divisionWhere(filters.division);
  const cashAccounts = accounts.filter((a) => CASH_CODES.includes(a.code));
  const cashIds = new Set(cashAccounts.map((a) => a.id));
  const beforeStart = new Date(utcDate(filters.startDate).getTime() - 86_400_000);

  const openingAgg = await client.journalLine.aggregate({
    where: { glAccountId: { in: [...cashIds] }, journalEntry: { approvalStatus: { in: [...POSTED_STATUSES] }, ...div, entryDate: { lte: beforeStart } } },
    _sum: { debitNgn: true, creditNgn: true },
  });
  const openingCash = toDecimal(openingAgg._sum.debitNgn ?? 0).minus(toDecimal(openingAgg._sum.creditNgn ?? 0));

  const periodLines = await client.journalLine.findMany({
    where: { journalEntry: { approvalStatus: { in: [...POSTED_STATUSES] }, ...div, entryDate: dateWindow(filters.startDate, filters.endDate) } },
    select: { glAccountId: true, debitNgn: true, creditNgn: true },
  });

  const operatingLines: CashFlowLine[] = []; const investingLines: CashFlowLine[] = []; const financingLines: CashFlowLine[] = [];
  let operatingTotal = toDecimal(0); let investingTotal = toDecimal(0); let financingTotal = toDecimal(0);
  let netCashMovement = toDecimal(0); let fxEffect = toDecimal(0);

  for (const acc of accounts) {
    if (cashIds.has(acc.id)) continue;
    const sums = periodLines.filter((l) => l.glAccountId === acc.id).reduce((acc2, l) => ({ d: acc2.d.plus(toDecimal(l.debitNgn)), c: acc2.c.plus(toDecimal(l.creditNgn)) }), { d: toDecimal(0), c: toDecimal(0) });
    // The cash impact of a non-cash account is `credits − debits` on that
    // account, whatever its normal balance (see `cashImpactOf`). The sign is
    // NOT read off the normal balance: doing so inverted every liability and
    // equity account, so a payable built up by a bill came out as a use of
    // cash and the statement identity failed.
    if (sums.d.eq(sums.c)) continue;
    const cashImpact = cashImpactOf(sums.d, sums.c);
    const entry: CashFlowLine = { label: `${acc.code} ${acc.name}`, amount: cashImpact, accountCode: acc.code };
    if (acc.type === 'EXPENSE' || acc.type === 'REVENUE') {
      // Operating lines are carried through net profit; a revenue that rises
      // is a source of cash, an expense that rises a use.
      if (acc.code === '7110') { fxEffect = fxEffect.plus(cashImpact); continue; }
      operatingLines.push(entry); operatingTotal = operatingTotal.plus(cashImpact);
      continue;
    }
    switch (acc.cashFlowSection) {
      case 'INVESTING': investingLines.push(entry); investingTotal = investingTotal.plus(cashImpact); break;
      case 'FINANCING': financingLines.push(entry); financingTotal = financingTotal.plus(cashImpact); break;
      default: operatingLines.push(entry); operatingTotal = operatingTotal.plus(cashImpact); break;
    }
  }
  // Cash movement ties exactly to the change in the cash accounts.
  for (const l of periodLines) {
    if (cashIds.has(l.glAccountId)) netCashMovement = netCashMovement.plus(toDecimal(l.debitNgn)).minus(toDecimal(l.creditNgn));
  }

  const netIncrease = operatingTotal.plus(investingTotal).plus(financingTotal).plus(fxEffect);
  const closingCash = openingCash.plus(netIncrease);
  const identityHolds = netIncrease.eq(netCashMovement);

  return {
    filters, openingCash,
    operating: { lines: operatingLines, total: operatingTotal },
    investing: { lines: investingLines, total: investingTotal },
    financing: { lines: financingLines, total: financingTotal },
    fxEffect, netIncrease, closingCash, identityHolds,
  };
}

// ---------------------------------------------------------------------------
//  6. AR AGING   &   7. AP AGING
// ---------------------------------------------------------------------------

export type AgingBucket = 'CURRENT' | '1_30' | '31_60' | '61_90' | 'OVER_90';

export interface AgingRow {
  partyId: string; partyName: string; documentId: string; documentRef: string;
  documentDate: Date; dueDate: Date; outstanding: Decimal; daysOverdue: number; bucket: AgingBucket;
}

export interface AgingReport {
  filters: StatementFilters;
  asOf: string;
  rows: AgingRow[];
  buckets: Record<AgingBucket, Decimal>;
  total: Decimal;
}

function bucketFor(daysOverdue: number): AgingBucket {
  if (daysOverdue <= 0) return 'CURRENT';
  if (daysOverdue <= 30) return '1_30';
  if (daysOverdue <= 60) return '31_60';
  if (daysOverdue <= 90) return '61_90';
  return 'OVER_90';
}

function emptyBuckets(): Record<AgingBucket, Decimal> {
  return { CURRENT: toDecimal(0), '1_30': toDecimal(0), '31_60': toDecimal(0), '61_90': toDecimal(0), OVER_90: toDecimal(0) };
}

export async function getArAging(filters: StatementFilters, client: Db = rootDb): Promise<AgingReport> {
  const asOfDate = utcDate(filters.endDate);
  const invoices = await client.accountingInvoice.findMany({
    where: { status: { in: ['OPEN', 'PARTIALLY_PAID'] }, invoiceDate: { lte: asOfDate } },
    include: { customer: { select: { id: true, buyerName: true, companyName: true } } },
    orderBy: { dueDate: 'asc' },
  });
  const rows: AgingRow[] = [];
  const buckets = emptyBuckets();
  let total = toDecimal(0);
  for (const inv of invoices) {
    // NET RECEIVABLE, not gross. The GL control account is debited by
    // `net_receivable_to_company` (gross less the WHT the customer withholds and
    // remits on our behalf), so an aging built on gross would report more than
    // the ledger owes and would never tie to the trial balance. The AP aging
    // already reads `netPayableToVendor` for the same reason.
    const outstanding = toDecimal(inv.netReceivableToCompany).minus(toDecimal(inv.amountReceived)).minus(toDecimal(inv.creditsApplied));
    if (outstanding.lte(0)) continue;
    const daysOverdue = Math.max(0, Math.round((asOfDate.getTime() - inv.dueDate.getTime()) / 86_400_000));
    const bucket = bucketFor(daysOverdue);
    rows.push({ partyId: inv.customerId, partyName: inv.customer?.companyName ?? inv.customer?.buyerName ?? '—', documentId: inv.id, documentRef: inv.invoiceRef, documentDate: inv.invoiceDate, dueDate: inv.dueDate, outstanding, daysOverdue, bucket });
    buckets[bucket] = buckets[bucket].plus(outstanding);
    total = total.plus(outstanding);
  }
  return { filters, asOf: filters.endDate, rows, buckets, total };
}

export async function getApAging(filters: StatementFilters, client: Db = rootDb): Promise<AgingReport> {
  const asOfDate = utcDate(filters.endDate);
  const bills = await client.vendorBill.findMany({
    where: { status: { in: ['OPEN', 'PARTIALLY_PAID'] }, billDate: { lte: asOfDate } },
    include: { supplier: { select: { id: true, name: true } } },
    orderBy: { dueDate: 'asc' },
  });
  const rows: AgingRow[] = [];
  const buckets = emptyBuckets();
  let total = toDecimal(0);
  for (const bill of bills) {
    const outstanding = toDecimal(bill.netPayableToVendor).minus(toDecimal(bill.amountPaid)).minus(toDecimal(bill.creditsApplied));
    if (outstanding.lte(0)) continue;
    const daysOverdue = Math.max(0, Math.round((asOfDate.getTime() - bill.dueDate.getTime()) / 86_400_000));
    const bucket = bucketFor(daysOverdue);
    rows.push({ partyId: bill.supplierId, partyName: bill.supplier?.name ?? '—', documentId: bill.id, documentRef: bill.billRef, documentDate: bill.billDate, dueDate: bill.dueDate, outstanding, daysOverdue, bucket });
    buckets[bucket] = buckets[bucket].plus(outstanding);
    total = total.plus(outstanding);
  }
  return { filters, asOf: filters.endDate, rows, buckets, total };
}

// ---------------------------------------------------------------------------
//  8. ACCOUNT DRILLDOWN — the register lines behind any clicked cell
// ---------------------------------------------------------------------------

export interface DrilldownLine {
  journalEntryId: string; entryRef: string; entryDate: Date; memo: string;
  sourceType: string; sourceId: string | null; division: string;
  debit: Decimal; credit: Decimal; runningBalance: Decimal; lineMemo: string | null;
  documentHref: string | null;
}

/** Build the source-document link for a journal line's source entity. */
export function sourceDocumentHref(sourceType: string, sourceId: string | null, entryId: string): string | null {
  if (!sourceId) return null;
  switch (sourceType) {
    case 'VENDOR_BILL': return `/accounting/payables?bill=${sourceId}`;
    case 'ACCOUNTING_INVOICE': return `/accounting/receivables?invoice=${sourceId}`;
    case 'VENDOR_BILL_PAYMENT': return `/accounting/payables?payment=${sourceId}`;
    case 'ACCOUNTING_INVOICE_RECEIPT': return `/accounting/receivables?receipt=${sourceId}`;
    case 'BANK_FEED_LINE': return `/accounting/bank-feeds?line=${sourceId}`;
    case 'VENDOR_CREDIT_NOTE': return `/accounting/payables?credit=${sourceId}`;
    case 'CUSTOMER_CREDIT_NOTE': return `/accounting/receivables?credit=${sourceId}`;
    case 'JOURNAL_ENTRY':
    case 'MANUAL_JOURNAL': return `/accounting/journals?entry=${entryId}`;
    default: return `/accounting/journals?entry=${entryId}`;
  }
}

export async function getAccountDrilldownLines(
  params: { accountId: string; startDate: string; endDate: string; division: DivisionFilter },
  client: Db = rootDb,
): Promise<{ account: AccountRow | null; openingBalance: Decimal; lines: DrilldownLine[]; closingBalance: Decimal }> {
  const accounts = await loadAccounts(client);
  const account = accounts.find((a) => a.id === params.accountId) ?? null;
  if (!account) return { account: null, openingBalance: toDecimal(0), lines: [], closingBalance: toDecimal(0) };

  const div = divisionWhere(params.division);
  const beforeStart = new Date(utcDate(params.startDate).getTime() - 86_400_000);
  const baseWhere: Prisma.JournalLineWhereInput = { glAccountId: account.id, journalEntry: { approvalStatus: { in: [...POSTED_STATUSES] }, ...div } };
  const openingAgg = await client.journalLine.aggregate({ where: { ...baseWhere, journalEntry: { ...baseWhere.journalEntry as object, entryDate: { lte: beforeStart } } }, _sum: { debitNgn: true, creditNgn: true } });
  let running = toDecimal(openingAgg._sum.debitNgn ?? 0).minus(toDecimal(openingAgg._sum.creditNgn ?? 0));
  const openingBalance = running;

  const rows = await client.journalLine.findMany({
    where: { ...baseWhere, journalEntry: { ...baseWhere.journalEntry as object, entryDate: dateWindow(params.startDate, params.endDate) } },
    orderBy: [{ journalEntry: { entryDate: 'asc' } }, { journalEntry: { entryRef: 'asc' } }, { lineNo: 'asc' }],
    include: { journalEntry: { select: { id: true, entryRef: true, entryDate: true, memo: true, sourceType: true, sourceId: true } } },
  });
  const lines: DrilldownLine[] = rows.map((l) => {
    const d = toDecimal(l.debitNgn); const c = toDecimal(l.creditNgn);
    running = running.plus(d).minus(c);
    return {
      journalEntryId: l.journalEntryId, entryRef: l.journalEntry.entryRef, entryDate: l.journalEntry.entryDate, memo: l.journalEntry.memo,
      sourceType: l.journalEntry.sourceType, sourceId: l.journalEntry.sourceId, division: l.division,
      debit: d, credit: c, runningBalance: running, lineMemo: l.memo,
      documentHref: sourceDocumentHref(l.journalEntry.sourceType, l.journalEntry.sourceId, l.journalEntry.id),
    };
  });
  return { account, openingBalance, lines, closingBalance: running };
}

// ---------------------------------------------------------------------------
//  Formatting helpers used by pages and PDFs
// ---------------------------------------------------------------------------

export function moneyOrDash(v: Decimal | string | number): string {
  const d = money(v);
  return d.isZero() ? '—' : `₦${d.toFixed(2)}`;
}

export function percentOf(part: Decimal | string | number, whole: Decimal | string | number): string {
  const w = toDecimal(whole);
  if (w.isZero()) return '—';
  return `${toDecimal(part).div(w).times(100).toFixed(1)}%`;
}
