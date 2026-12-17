/**
 * ============================================================================
 *  IMPREST / PETTY-CASH ENGINE — "what is left in the custodian's hand"
 *  ---------------------------------------------------------------------------
 *  The float is a closed purse: money goes in, money comes out, and the balance
 *  available is what has not been spent or handed back.
 *
 *      cash in   FUNDING                    (withdrawals that create the float)
 *      cash out  WASTE_SALE_REPAYMENT       (cash returned to the office)
 *                REPAYMENT_TO_OFFICE
 *                general expenses paid out of the float
 *
 *      available = disbursed − repaid − expenses
 *
 *  Owner's rule (2026-12-15): the expenses charged against the float are the
 *  general-expense ledger in full — every approved cost bucket, director
 *  drawings included. The legacy ledger never recorded *which* purse paid a
 *  given expense (`general_expenses` carries no bank or float column, and all
 *  2,297 rows migrated with no bank account), so attributing a subset would be
 *  an invention. Charging all of it is the conservative reading: it can only
 *  understate what is left with the custodian, never overstate it.
 *
 *  A negative balance is a real answer, not an error: it says the float paid
 *  out more than it received, and the difference was funded from somewhere the
 *  petty-cash sheet does not name. It is never clamped to zero.
 * ============================================================================
 */

import { Decimal, toDecimal } from '@/lib/money';

export interface ImprestMovementTotals {
  /** FUNDING entries: cash withdrawn into the float. */
  disbursedNgn: Decimal;
  /** WASTE_SALE_REPAYMENT + REPAYMENT_TO_OFFICE: cash handed back to the office. */
  repaidNgn: Decimal;
  /**
   * ADJUSTMENT entries, signed. An adjustment moves the float either way, so it
   * is carried separately rather than folded into disbursed or repaid. Optional
   * so existing callers that predate the adjustment column still compile.
   */
  adjustmentNgn?: Decimal;
  /** Approved general expenses paid out of the float. */
  expensesNgn: Decimal;
  /** How many expense rows make up `expensesNgn` (for the audit line). */
  expenseCount: number;
}

export interface ImprestPosition extends ImprestMovementTotals {
  /** Signed ADJUSTMENT entries, always present on a computed position. */
  adjustmentNgn: Decimal;
  /** disbursed + adjustment − repaid − expenses. Negative means the float is overspent. */
  availableNgn: Decimal;
  overspent: boolean;
  /** Share of the disbursed float that has left the purse, as a percentage. */
  utilisedPct: string;
}

/** Pure imprest arithmetic — no I/O, so the rule is testable on its own. */
export function computeImprestPosition(totals: ImprestMovementTotals): ImprestPosition {
  const disbursed = toDecimal(totals.disbursedNgn);
  const repaid = toDecimal(totals.repaidNgn);
  const adjustment = toDecimal(totals.adjustmentNgn ?? 0);
  const expenses = toDecimal(totals.expensesNgn);
  // available = funding + signed adjustments − repaid − expenses paid
  const available = disbursed.plus(adjustment).minus(repaid).minus(expenses);

  const spent = repaid.plus(expenses).minus(adjustment);
  const utilisedPct = disbursed.isZero()
    ? '0.00'
    : spent.div(disbursed).times(100).toDecimalPlaces(2).toFixed(2);

  return {
    disbursedNgn: disbursed,
    repaidNgn: repaid,
    adjustmentNgn: adjustment,
    expensesNgn: expenses,
    expenseCount: totals.expenseCount,
    availableNgn: available,
    overspent: available.isNegative(),
    utilisedPct,
  };
}

interface ImprestAccountRow {
  account_code: string;
  custodian_name: string;
  location: string | null;
  float_ceiling_ngn: string | null;
  status: string;
  disbursed_ngn: string;
  repaid_ngn: string;
  adjustment_ngn: string;
  entries: string;
  last_movement: Date | string | null;
}

interface ExpenseTotalRow {
  expenses_ngn: string;
  expense_count: string;
  first_expense: Date | string | null;
  last_expense: Date | string | null;
}

export interface ImprestAccountPosition {
  code: string;
  custodian: string;
  location: string | null;
  floatCeilingNgn: string;
  status: string;
  disbursedNgn: string;
  repaidNgn: string;
  adjustmentNgn: string;
  /** Float cash still with the custodian, before charging expenses to it. */
  cashWithCustodianNgn: string;
  entries: number;
  lastMovement: string | null;
}

export interface ImprestBridge extends ImprestPosition {
  asOf: string;
  accounts: ImprestAccountPosition[];
  firstExpense: string | null;
  lastExpense: string | null;
}

function isoDay(v: Date | string | null): string | null {
  if (v === null) return null;
  return typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10);
}

/**
 * The float's position at a date, read from `imprest_transactions` (the purse)
 * and `expenses` (what the purse paid for). Expenses carry no float id, so they
 * are charged at the float level, not per custodian.
 */
export async function getImprestBridge(asOf: Date): Promise<ImprestBridge> {
  const { db } = await import('@/lib/db');
  const day = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate()));

  const [accountRows, expenseRows] = await Promise.all([
    db.$queryRawUnsafe<ImprestAccountRow[]>(
      `SELECT ia.account_code, ia.custodian_name, ia.location,
              ia.float_ceiling_ngn::text AS float_ceiling_ngn, ia.status::text AS status,
              COALESCE(SUM(CASE WHEN t.entry_type::text = 'FUNDING' THEN t.amount_ngn ELSE 0 END), 0)::text AS disbursed_ngn,
              COALESCE(SUM(CASE WHEN t.entry_type::text IN ('WASTE_SALE_REPAYMENT','REPAYMENT_TO_OFFICE') THEN t.amount_ngn ELSE 0 END), 0)::text AS repaid_ngn,
              COALESCE(SUM(CASE WHEN t.entry_type::text = 'ADJUSTMENT' THEN t.amount_ngn ELSE 0 END), 0)::text AS adjustment_ngn,
              COUNT(t.id)::text AS entries,
              MAX(t.transaction_date) AS last_movement
         FROM public.imprest_accounts ia
         LEFT JOIN public.imprest_transactions t
                ON t.imprest_account_id = ia.id AND t.transaction_date <= $1::date
        GROUP BY ia.account_code, ia.custodian_name, ia.location, ia.float_ceiling_ngn, ia.status
        ORDER BY ia.account_code`,
      day,
    ),
    db.$queryRawUnsafe<ExpenseTotalRow[]>(
      `SELECT COALESCE(SUM(amount_ngn), 0)::text AS expenses_ngn,
              COUNT(*)::text AS expense_count,
              MIN(expense_date) AS first_expense,
              MAX(expense_date) AS last_expense
         FROM public.expenses
        WHERE status = 'APPROVED' AND expense_date <= $1::date`,
      day,
    ),
  ]);

  const accounts: ImprestAccountPosition[] = accountRows.map((r) => {
    const disbursed = toDecimal(r.disbursed_ngn);
    const repaid = toDecimal(r.repaid_ngn);
    const adjustment = toDecimal(r.adjustment_ngn);
    return {
      code: r.account_code,
      custodian: r.custodian_name,
      location: r.location,
      floatCeilingNgn: toDecimal(r.float_ceiling_ngn ?? '0').toFixed(2),
      status: r.status,
      disbursedNgn: disbursed.toFixed(2),
      repaidNgn: repaid.toFixed(2),
      adjustmentNgn: adjustment.toFixed(2),
      cashWithCustodianNgn: disbursed.plus(adjustment).minus(repaid).toFixed(2),
      entries: Number(r.entries),
      lastMovement: isoDay(r.last_movement),
    };
  });

  const disbursed = accounts.reduce((acc, a) => acc.plus(toDecimal(a.disbursedNgn)), new Decimal(0));
  const repaid = accounts.reduce((acc, a) => acc.plus(toDecimal(a.repaidNgn)), new Decimal(0));
  const adjustment = accounts.reduce((acc, a) => acc.plus(toDecimal(a.adjustmentNgn)), new Decimal(0));
  const expense = expenseRows[0];

  const position = computeImprestPosition({
    disbursedNgn: disbursed,
    repaidNgn: repaid,
    adjustmentNgn: adjustment,
    expensesNgn: toDecimal(expense?.expenses_ngn ?? '0'),
    expenseCount: Number(expense?.expense_count ?? 0),
  });

  return {
    ...position,
    asOf: day.toISOString().slice(0, 10),
    accounts,
    firstExpense: isoDay(expense?.first_expense ?? null),
    lastExpense: isoDay(expense?.last_expense ?? null),
  };
}
