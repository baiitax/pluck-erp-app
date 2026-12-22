/**
 * ============================================================================
 *  PRE-SPEND QUEUE — batch budget-guard evaluation for approval queues
 *  ---------------------------------------------------------------------------
 *  The approval queues (/finance/expenses, /accounting/payables, /hr/recruitment,
 *  /finance/farm-house) show a request BEFORE it is approved. This module
 *  annotates each pending item with the budget guard's verdict (OK, WATCH, WARN,
 *  BLOCK, NO_BUDGET) against the ACTIVATE_APPROVED budget for the fiscal year, so
 *  an approver can see "this will take Admin Overhead to 103% of budget" on the
 *  row itself rather than discovering it in a report.
 *
 *  The evaluation is read-only: it never writes a `budget_override_logs` row
 *  (that is the action's job on the actual spend attempt). It is a best-effort
 *  annotation — a missing budget yields NO_BUDGET, never an error that breaks
 *  the queue.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, toDecimal } from '@/lib/money';
import { evaluatePreSpendBudgetGuard, type EnforcementMode, type PreSpendGuardResult } from '@/services/fpa/enterprise-budget-engine';
import type { BusinessDivision } from '@/generated/prisma/enums';

/** Map an expense `costBucket` onto the GL account the budget guards. */
export const COST_BUCKET_TO_GL_CODE: Record<string, string> = {
  DIRECT_FACTORY: '5110',
  EXPORT_LOGISTICS: '5120',
  ADMIN_OVERHEAD: '5210',
  STOCK_WRITE_OFF: '5140',
  DEPRECIATION: '5310',
  TRAVEL_AND_ENTERTAINMENT: '6230',
  SELLING_DISTRIBUTION: '6230',
  POULTRY_OPERATIONS: '5130',
  BIOLOGICAL_ASSET: '5130',
  BIOLOGICAL: '5130',
};

export interface GuardContext {
  fiscalYear: number;
  headerId: string | null;
  enforcementMode: EnforcementMode;
  watchUtilizationPct: Decimal;
  /** (glAccountId|division) → live budget (original + virement). */
  budgetByKey: Map<string, Decimal>;
  /** (glAccountId|division) → actual spend to date (journal movement). */
  actualByKey: Map<string, Decimal>;
  /** accountCode → glAccountId. */
  glIdByCode: Map<string, string>;
}

/**
 * Load the guard context for a fiscal year: the ACTIVE_APPROVED budget header,
 * its line budgets and the posted actuals per account+division for the year.
 * An empty database returns an empty context (all guards resolve to NO_BUDGET).
 */
export async function loadGuardContext(fiscalYear: number): Promise<GuardContext> {
  const header = await db.budgetHeader.findFirst({
    where: { fiscalYear, status: 'ACTIVE_APPROVED' },
    orderBy: [{ divisionScope: 'asc' }],
    select: { id: true, enforcementMode: true, watchUtilizationPct: true },
  });
  const gls = await db.glAccount.findMany({ select: { id: true, accountCode: true } });
  const glIdByCode = new Map(gls.map((g) => [g.accountCode, g.id]));
  const idByCode = new Map(gls.map((g) => [g.id, g.accountCode]));

  const budgetByKey = new Map<string, Decimal>();
  if (header) {
    const lines = await db.budgetLine.findMany({ where: { budgetHeaderId: header.id }, select: { glAccountId: true, division: true, budgetAmountNgn: true, revisedAmountNgn: true } });
    for (const l of lines) {
      const original = toDecimal(l.budgetAmountNgn);
      const revised = toDecimal(l.revisedAmountNgn);
      const amount = revised.isZero() && !original.isZero() ? original : revised;
      const key = `${l.glAccountId}|${l.division}`;
      budgetByKey.set(key, (budgetByKey.get(key) ?? toDecimal(0)).plus(amount));
    }
  }

  const actualByKey = new Map<string, Decimal>();
  try {
    const rows = await db.$queryRawUnsafe<Array<{ gl_account_id: string; division: string; amount: string }>>(
      `SELECT jl.gl_account_id::text AS gl_account_id, jl.division::text AS division,
              COALESCE(SUM(jl.debit_ngn - jl.credit_ngn), 0)::text AS amount
         FROM public.journal_lines jl
         JOIN public.journal_entries je ON je.id = jl.journal_entry_id
        WHERE EXTRACT(YEAR FROM je.entry_date)::int = $1
        GROUP BY jl.gl_account_id, jl.division`,
      fiscalYear,
    );
    for (const r of rows) actualByKey.set(`${r.gl_account_id}|${r.division}`, toDecimal(r.amount));
  } catch {
    // An unreadable ledger leaves actuals at zero — the guard still runs.
  }

  void idByCode;
  return {
    fiscalYear,
    headerId: header?.id ?? null,
    enforcementMode: (header?.enforcementMode ?? 'ADVISORY_WARNING') as EnforcementMode,
    watchUtilizationPct: toDecimal(header?.watchUtilizationPct ?? 85),
    budgetByKey,
    actualByKey,
    glIdByCode,
  };
}

/**
 * Evaluate the guard for one pending request given a loaded context.
 *
 * `glAccountCode` may be null (an expense whose category maps to no account) —
 * in that case the guard reports NO_BUDGET rather than inventing a budget.
 */
export function guardForRequest(
  ctx: GuardContext,
  input: {
    glAccountCode: string | null;
    division: BusinessDivision;
    amountNgn: Decimal | string | number;
    cfoOverrideGranted?: boolean;
  },
): PreSpendGuardResult {
  const glAccountId = input.glAccountCode ? ctx.glIdByCode.get(input.glAccountCode) ?? null : null;
  if (!glAccountId) {
    return evaluatePreSpendBudgetGuard({
      requestedAmountNgn: input.amountNgn,
      budgetNgn: 0,
      enforcementMode: ctx.enforcementMode,
      cfoOverrideGranted: input.cfoOverrideGranted ?? false,
    });
  }
  const key = `${glAccountId}|${input.division}`;
  const budget = ctx.budgetByKey.get(key) ?? toDecimal(0);
  const actual = ctx.actualByKey.get(key) ?? toDecimal(0);
  return evaluatePreSpendBudgetGuard({
    requestedAmountNgn: input.amountNgn,
    budgetNgn: budget,
    actualToDateNgn: actual.abs(),
    enforcementMode: ctx.enforcementMode,
    watchUtilizationPct: ctx.watchUtilizationPct,
    cfoOverrideGranted: input.cfoOverrideGranted ?? false,
  });
}

/** Guard status badge colour. */
export function guardTone(status: string): 'green' | 'amber' | 'red' | 'slate' {
  if (status === 'OK') return 'green';
  if (status === 'WATCH' || status === 'WARN') return 'amber';
  if (status === 'BLOCK') return 'red';
  return 'slate';
}
