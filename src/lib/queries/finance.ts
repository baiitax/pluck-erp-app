/**
 * Finance queries: cost pool (DIRECT_FACTORY allocation base), payables,
 * expenses, fixed assets, investments, imprest.
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal } from '@/lib/money';

export interface CostPool {
  poolNgn: Decimal;
  periodCleanOutputKg: Decimal;
  perKg: Decimal;
  byCategory: Array<{ name: string; amountNgn: Decimal }>;
}

/**
 * DIRECT_FACTORY conversion cost pool for a period and the clean output it is
 * allocated over. `perKg` = pool / clean output (the conversion cost per KG).
 */
export async function getCostPool(
  periodStart: Date,
  periodEnd: Date,
  fallbackCleanOutputKg?: Decimal,
): Promise<CostPool> {
  const rows = await db.$queryRawUnsafe<Array<{ category: string; amount: string }>>(
    `SELECT ec.name AS category, COALESCE(SUM(e.amount_ngn),0)::text AS amount
     FROM public.expenses e JOIN public.expense_categories ec ON ec.id = e.category_id
     WHERE e.status IN ('APPROVED','PAID') AND e.cost_bucket = 'DIRECT_FACTORY'
       AND e.expense_date >= $1::date AND e.expense_date < $2::date
     GROUP BY ec.name ORDER BY SUM(e.amount_ngn) DESC`,
    periodStart, periodEnd,
  );
  const outRows = await db.$queryRawUnsafe<Array<{ kg: string }>>(
    `SELECT COALESCE(SUM(clean_output_kg),0)::text AS kg FROM public.daily_cleaning_logs
     WHERE status = 'APPROVED' AND is_reconciliation_adjustment = FALSE
       AND production_date >= $1::date AND production_date < $2::date`,
    periodStart, periodEnd,
  );
  const poolNgn = rows.reduce((a, r) => a.plus(toDecimal(r.amount)), new Decimal(0));
  const cleanKg = toDecimal(outRows[0]?.kg ?? '0');
  const denom = cleanKg.gt(0) ? cleanKg : fallbackCleanOutputKg ?? new Decimal(0);
  return {
    poolNgn: money(poolNgn),
    periodCleanOutputKg: cleanKg,
    perKg: denom.gt(0) ? poolNgn.div(denom) : new Decimal(0),
    byCategory: rows.map((r) => ({ name: r.category, amountNgn: money(toDecimal(r.amount)) })),
  };
}

export async function getExpenseBuckets(periodStart: Date, periodEnd: Date) {
  const rows = await db.$queryRawUnsafe<Array<{ month: string; cost_bucket: string; total: string; entries: number }>>(
    `SELECT to_char(date_trunc('month', expense_date), 'YYYY-MM') AS month, cost_bucket,
            COALESCE(SUM(amount_ngn),0)::text AS total, COUNT(*)::int AS entries
     FROM public.expenses WHERE status IN ('APPROVED','PAID') AND expense_date >= $1::date AND expense_date < $2::date
     GROUP BY 1, 2 ORDER BY 1, 2`,
    periodStart, periodEnd,
  );
  return rows.map((r) => ({ month: r.month, costBucket: r.cost_bucket, totalNgn: money(toDecimal(r.total)), entries: r.entries }));
}

export async function getCorporatePayables() {
  const rows = await db.$queryRawUnsafe<
    Array<{ id: string; payable_ref: string; creditor_name: string; status: string; due_date: string | null; principal_ngn: string; markup_ngn: string; total_obligation_ngn: string; total_settled_ngn: string; outstanding_ngn: string }>
  >(`SELECT id, payable_ref, creditor_name, status::text, due_date::text, principal_ngn::text, markup_ngn::text, total_obligation_ngn::text, total_settled_ngn::text, outstanding_ngn::text FROM public.v_corporate_payable_position ORDER BY (status IN ('SETTLED','WRITTEN_OFF','CANCELLED')), due_date NULLS LAST`);
  return rows.map((r) => ({
    id: r.id,
    payableRef: r.payable_ref,
    creditorName: r.creditor_name,
    status: r.status,
    dueDate: r.due_date,
    principalNgn: toDecimal(r.principal_ngn),
    markupNgn: toDecimal(r.markup_ngn),
    totalObligationNgn: toDecimal(r.total_obligation_ngn),
    totalSettledNgn: toDecimal(r.total_settled_ngn),
    outstandingNgn: toDecimal(r.outstanding_ngn),
  }));
}

export async function getFixedAssets() {
  return db.fixedAsset.findMany({ orderBy: { purchaseDate: 'asc' } });
}

export async function getInvestments() {
  return db.investment.findMany({ orderBy: [{ status: 'asc' }, { purchaseDate: 'desc' }] });
}

export async function getCustomerAging() {
  const rows = await db.$queryRawUnsafe<
    Array<{ customer_id: string; company_name: string; buyer_name: string; legacy_customer_code: string | null; currency: string; total_amount: string; received: string; outstanding: string; oldest_po_date: string }>
  >(`
    WITH pay AS (
      SELECT purchase_order_id,
             SUM(CASE WHEN currency = 'NGN' THEN amount ELSE amount * fx_rate_at_receipt END) AS ngn_received,
             SUM(amount) AS raw_amount
      FROM public.customer_payments GROUP BY purchase_order_id
    )
    SELECT c.id AS customer_id, COALESCE(c.company_name, c.buyer_name) AS company_name, c.buyer_name,
           c.legacy_customer_code, po.currency::text,
           SUM(po.total_amount)::text AS total_amount,
           COALESCE(SUM(COALESCE(pay.raw_amount, 0)),0)::text AS received,
           GREATEST(SUM(po.total_amount) - COALESCE(SUM(COALESCE(pay.raw_amount, 0)),0), 0)::text AS outstanding,
           MIN(po.po_date)::text AS oldest_po_date
    FROM public.purchase_orders po
    JOIN public.customers c ON c.id = po.customer_id
    LEFT JOIN pay ON pay.purchase_order_id = po.id
    WHERE po.status IN ('APPROVED','COMPLETED') AND po.payment_status <> 'PAID'
    GROUP BY c.id, c.company_name, c.buyer_name, c.legacy_customer_code, po.currency
    ORDER BY GREATEST(SUM(po.total_amount) - COALESCE(SUM(COALESCE(pay.raw_amount, 0)),0), 0) DESC
  `);
  return rows.map((r) => ({
    customerId: r.customer_id,
    name: r.company_name,
    legacyCode: r.legacy_customer_code ?? '—',
    currency: r.currency,
    totalAmount: toDecimal(r.total_amount),
    received: toDecimal(r.received),
    outstanding: toDecimal(r.outstanding),
    oldestPoDate: r.oldest_po_date,
  }));
}
