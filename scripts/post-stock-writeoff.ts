/**
 * ============================================================================
 *  POST A STOCK-COUNT WRITE-OFF
 *  ---------------------------------------------------------------------------
 *  Turns the books-reset exception into a posted article of account.
 *
 *  Season 2026 closed by zeroing every stock cell on 31 Oct (posted 15 Dec).
 *  Those 25 reconciliations moved −61,223.1 kg with NO value on the row: the
 *  balance sheet lost ₦191.2 M of carrying value and no expense was ever
 *  posted, so the P&L disagreed with the balance sheet by exactly that amount.
 *
 *  This script is the other half of the entry:
 *
 *    1. It values every unvalued POSTED count in the period at the ledger's
 *       own unit cost for that product and stage (raw AVCO / clean IAS 2 unit
 *       cost / waste NRV) — the same unit the costing engine used to state the
 *       exception, so the two can never disagree.
 *    2. It posts ONE approved expense in the STOCK_WRITE_OFF bucket for the
 *       net carrying value destroyed, dated the period end.
 *    3. It writes an audit row for the expense and one per reconciliation.
 *
 *  Both the row values and the expense are signed consistently: a count that
 *  removed stock carries a negative value, a count that restored stock carries
 *  a positive one, and the sum of the row values equals the expense to the kobo.
 *
 *  IDEMPOTENT: refuses to post a second expense for the same period, and
 *  re-running --preview on a posted period shows zeros.
 *
 *    npx tsx scripts/post-stock-writeoff.ts --season 2026 --preview
 *    npx tsx scripts/post-stock-writeoff.ts --season 2026 --apply
 * ============================================================================
 */
import 'dotenv/config';

process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106'; // Musaddiq Talle — DIRECTOR
const CATEGORY = 'Stock Write-off — Count Reset';

function seasonWindow(year: number): { start: Date; end: Date; lastDay: Date } {
  // MAIN_SEASON: 1 November [year-1] → 1 November [year] exclusive.
  return {
    start: new Date(Date.UTC(year - 1, 10, 1)),
    end: new Date(Date.UTC(year, 10, 1)),
    lastDay: new Date(Date.UTC(year, 9, 31)),
  };
}

async function main() {
  const arg = (name: string, fallback: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
  };
  const year = Number(arg('season', String(new Date().getUTCFullYear())));
  const APPLY = process.argv.includes('--apply');
  const { start, end, lastDay } = seasonWindow(year);

  const { db } = await import('../src/lib/db');
  const { getPeriodCosting } = await import('../src/services/costing-engine');

  const costing = await getPeriodCosting(start, end);
  const costingByProduct = new Map(costing.products.map((p) => [p.productId, p]));

  const rows = await db.$queryRawUnsafe<
    Array<{
      id: string; reconciliation_ref: string; product_id: string; legacy_code: string;
      stage: string; waste_grade: string | null; kg: string; count_date: string | null;
      posted_at: string | null; reason: string;
    }>
  >(
    `SELECT r.id, r.reconciliation_ref, r.product_id, p.legacy_code, r.stage::text AS stage,
            r.waste_grade::text AS waste_grade, r.adjustment_qty_kg::text AS kg,
            r.count_date::text AS count_date, r.posted_at::text AS posted_at, r.reason
       FROM public.stock_reconciliations r
       JOIN public.products p ON p.id = r.product_id
      WHERE r.status = 'POSTED' AND r.is_opening_stock = FALSE
        AND r.adjustment_qty_kg <> 0
        AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) >= $1::date
        AND COALESCE(r.count_date, r.posted_at::date, r.created_at::date) <  $2::date
        AND (r.adjustment_value_ngn IS NULL OR r.adjustment_value_ngn = 0)
      ORDER BY r.count_date NULLS FIRST, r.reconciliation_ref`,
    start, end,
  );

  const already = await db.$queryRawUnsafe<Array<{ ref: string; amount: string; status: string }>>(
    `SELECT expense_ref AS ref, amount_ngn::text AS amount, status::text AS status
       FROM public.expenses
      WHERE cost_bucket = 'STOCK_WRITE_OFF'
        AND expense_date >= $1::date AND expense_date < $2::date`,
    start, end,
  );

  console.log(`Period  ${start.toISOString().slice(0, 10)} → ${lastDay.toISOString().slice(0, 10)}  (season ${year})`);
  console.log(`Unvalued POSTED count rows in period: ${rows.length}`);
  for (const a of already) console.log(`Already posted: ${a.ref} ₦${a.amount} (${a.status})`);
  console.log('');

  const plan = rows.map((r) => {
    const p = costingByProduct.get(r.product_id);
    const unit = !p
      ? 0
      : r.stage === 'RAW'
        ? Number(p.rawAvcoPerKg)
        : r.stage === 'CLEAN'
          ? Number(p.cleanUnitCostPerKg)
          : Number(p.wasteNrvPerKg);
    const kg = Number(r.kg);
    const value = Math.round(kg * unit * 100) / 100;
    return { ...r, kgNum: kg, unit, value };
  });

  let net = 0;
  for (const p of plan) {
    net += p.value;
    console.log(
      `${(p.count_date ?? '').slice(0, 10).padEnd(11)} ${p.reconciliation_ref.padEnd(22)} ` +
        `${p.legacy_code} ${p.stage.padEnd(6)} ${(p.waste_grade ?? '').padEnd(16)} ` +
        `${p.kgNum.toFixed(1).padStart(10)} kg × ${p.unit.toFixed(2).padStart(10)} = ${p.value.toFixed(2).padStart(15)}`,
    );
  }
  net = Math.round(net * 100) / 100;
  console.log(`\nNet carrying value destroyed: ₦${(-net).toFixed(2)}  (${plan.reduce((a, p) => a + p.kgNum, 0).toFixed(3)} kg)`);

  if (!APPLY) {
    console.log('\nPREVIEW ONLY — nothing written. Re-run with --apply to post.');
    process.exit(0);
  }

  if (already.length > 0) {
    console.log('\nABORT: a STOCK_WRITE_OFF expense already exists for this period. No second posting.');
    process.exit(1);
  }
  if (net >= 0 || plan.length === 0) {
    console.log('\nABORT: nothing to write off (no net loss).');
    process.exit(1);
  }

  const amount = (Math.round(-net * 100) / 100).toFixed(2);
  const refsJoined = plan.map((p) => p.reconciliation_ref).join(', ');

  await db.$transaction(async (tx) => {
    const cat = await tx.expenseCategory.findFirstOrThrow({ where: { name: CATEGORY } });

    // 1 — value each count row (signed, matching the direction of the kg move)
    for (const p of plan) {
      const updated = await tx.$executeRawUnsafe(
        `UPDATE public.stock_reconciliations SET adjustment_value_ngn = $1::numeric, updated_at = now() WHERE id = $2::uuid`,
        p.value.toFixed(2), p.id,
      );
      if (updated !== 1) throw new Error(`write-off valuation did not update ${p.reconciliation_ref}`);
      await tx.$executeRawUnsafe(
        `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
         SELECT gen_random_uuid(), $1::uuid, 'DIRECTOR', 'STOCK_RECONCILIATION', r.id::text, 'VALUATION_POSTED',
                jsonb_build_object('adjustmentValueNgn', NULL),
                jsonb_build_object('adjustmentValueNgn', $2::text, 'reconciliationRef', r.reconciliation_ref,
                                   'unitCostNgn', $3::text, 'source', 'post-stock-writeoff'),
                now()
           FROM public.stock_reconciliations r WHERE r.id = $4::uuid`,
        ACTOR, p.value.toFixed(2), p.unit.toFixed(2), p.id,
      );
    }

    // 2 — the expense: one approved line for the net carrying value destroyed
    const exp = await tx.expense.create({
      data: {
        expenseRef: `WO-${year}-0001`,
        categoryId: cat.id,
        costBucket: 'STOCK_WRITE_OFF',
        description:
          `Stock write-off — ${plan.length} stock-count reset posting(s) dated ${lastDay.toISOString().slice(0, 10)} ` +
          `removed ${plan.reduce((a, p) => a + p.kgNum, 0).toFixed(3)} kg net with no carrying value. ` +
          `Valued at the ledger's own unit cost (raw AVCO / clean IAS 2 cost / waste NRV) on: ${refsJoined}.`,
        amountNgn: amount,
        expenseDate: lastDay,
        status: 'APPROVED',
        notes:
          'Posted by scripts/post-stock-writeoff.ts. Each reconciliation row now carries its signed ' +
          'adjustment_value_ngn; the sum of those values equals this expense to the kobo.',
        expenseById: ACTOR,
        approvedById: ACTOR,
        approvedAt: new Date(),
      },
    });

    await tx.$executeRawUnsafe(
      `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
       VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'EXPENSE', $2::text, 'CREATE_WRITE_OFF',
               NULL,
               jsonb_build_object('expenseRef', $3::text, 'amountNgn', $4::text, 'costBucket', 'STOCK_WRITE_OFF',
                                  'expenseDate', $5::text, 'reconciliations', $6::text,
                                  'selfApproved', true, 'justification', 'books reset valued and posted by the Director'),
               now())`,
      ACTOR, exp.id, exp.expenseRef, amount, lastDay.toISOString().slice(0, 10), refsJoined,
    );
    console.log(`\nPOSTED ${exp.expenseRef} — ₦${amount} in STOCK_WRITE_OFF, dated ${lastDay.toISOString().slice(0, 10)}`);
    console.log(`Valued ${plan.length} reconciliation rows; audit rows written.`);
  }, { isolationLevel: 'Serializable', timeout: 120_000, maxWait: 30_000 });

  process.exit(0);
}

main();
