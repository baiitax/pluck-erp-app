/**
 * ============================================================================
 *  PRE-SEASON CLEANING ROWS — MASS BALANCE ADJUDICATION
 *  ---------------------------------------------------------------------------
 *  Follow-up to the audit (audit/DAILY-LOG-DISPATCH-TRANSFER-AUDIT.md). The
 *  sheet recorded, for every cleaning row, the raw used, the clean output and
 *  the eight measured by-products — and then left the balancing figure blank
 *  (the `unseen` column is empty on 106 pre-season rows and only filled from
 *  row 120 onwards). 102 pre-season rows therefore do not add up:
 *
 *    · 94 rows have raw ABOVE the recorded outputs — 19,621.0 kg in total,
 *      every one below 20% of its batch (the normal swelling-loss band).
 *    · 8 rows have outputs ABOVE raw — 3,600.0 kg in total — which cannot
 *      physically happen. Row 96 (GR-II, 22 Jun 2025) is 2,655 kg over, with
 *      danger 3,001 kg against ~300 on every neighbouring run; row 30 is 678 kg
 *      over; the other six are 2–87 kg over.
 *
 *  The owner's decision (17 Dec 2026): book the gap as a NEGATIVE unseen loss
 *  on the row. `unseen_loss_kg` is the balancing figure the sheet itself uses
 *  that way (rows 119, 143, 167), so each row then nets to its raw used and
 *  the recorded outputs — clean output and the eight by-products — are left
 *  exactly as the sheet has them. Migration 0014 relaxed the by-product check
 *  for this column alone and added `unseen_loss_kg >= -raw_used_kg`.
 *
 *  Nothing here touches the season ledger: every row is dated before the
 *  1 Nov 2025 cut-off. It does change pre-season raw consumption and pre-season
 *  yields, so the season-2026 opening position is unchanged and no reset or
 *  write-off moves.
 *
 *  Idempotent: a row is only written when its unseen figure differs from
 *  raw − clean − Σ by-products.
 *
 *    npx tsx scripts/fix-preseason-mass-balance.ts            # preview
 *    npx tsx scripts/fix-preseason-mass-balance.ts --apply
 * ============================================================================
 */
import 'dotenv/config';
process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106';
const CUTOFF = '2025-11-01';
const STAMP = '[MASS BALANCE ADJUDICATION 2026-12-17]';

const BYP = ['red_gum_kg', 'danger_kg', 'stone_gum_kg', 'tsaki_kg', 'dust_kg', 'grade_3_kg', 'powder_kg', 'grade_2_special_kg'];
const SUM = BYP.map((c) => `l.${c}`).join(' + ');

async function main() {
  const APPLY = process.argv.includes('--apply');
  const { db } = await import('../src/lib/db');

  const rows = await db.$queryRawUnsafe<
    Array<{ id: string; log_ref: string; legacy_code: string; d: string; raw: string; clean: string; byp: string; unseen: string; resid: string }>
  >(
    `SELECT l.id, l.log_ref, p.legacy_code, to_char(l.production_date,'YYYY-MM-DD') AS d,
            l.raw_used_kg::text AS raw, l.clean_output_kg::text AS clean,
            (${SUM})::text AS byp, l.unseen_loss_kg::text AS unseen,
            (l.raw_used_kg - l.clean_output_kg - (${SUM}))::text AS resid
       FROM public.daily_cleaning_logs l JOIN public.products p ON p.id = l.product_id
      WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
        AND l.production_date < $1::date
      ORDER BY l.production_date, l.log_ref`,
    CUTOFF,
  );

  const todo = rows.filter((r) => Math.abs(Number(r.resid)) > 0.0005);
  const pos = todo.filter((r) => Number(r.resid) > 0);
  const neg = todo.filter((r) => Number(r.resid) < 0);
  const sum = (a: typeof todo) => a.reduce((s, r) => s + Number(r.resid), 0);

  console.log(`pre-season rows ${rows.length} · to balance ${todo.length}`);
  console.log(`  raw above outputs : ${pos.length} rows, ${sum(pos).toFixed(1)} kg  → unseen_loss_kg = +gap`);
  console.log(`  outputs above raw : ${neg.length} rows, ${sum(neg).toFixed(1)} kg  → unseen_loss_kg = negative`);
  console.log(`  net ${sum(todo).toFixed(1)} kg`);

  console.log(`\nthe ${neg.length} rows where outputs exceed raw:`);
  for (const r of neg) {
    console.log(
      `  ${r.log_ref.padStart(4)} ${r.legacy_code} ${r.d} raw ${Number(r.raw).toFixed(0).padStart(6)} clean ${Number(r.clean).toFixed(0).padStart(6)} ` +
        `byp ${Number(r.byp).toFixed(0).padStart(6)} → unseen ${Number(r.unseen).toFixed(1)} → ${Number(r.resid).toFixed(1)}`,
    );
  }
  console.log('\nlargest gaps where raw exceeds outputs:');
  for (const r of [...pos].sort((a, b) => Number(b.resid) - Number(a.resid)).slice(0, 8)) {
    console.log(
      `  ${r.log_ref.padStart(4)} ${r.legacy_code} ${r.d} raw ${Number(r.raw).toFixed(0).padStart(6)} clean ${Number(r.clean).toFixed(0).padStart(6)} ` +
        `byp ${Number(r.byp).toFixed(0).padStart(6)} → unseen ${Number(r.unseen).toFixed(1)} → ${Number(r.resid).toFixed(1)} (${((Number(r.resid) / Number(r.raw)) * 100).toFixed(1)}% of batch)`,
    );
  }

  // control: no negative unseen may exceed its own raw used
  const breach = todo.filter((r) => Number(r.resid) < -Number(r.raw));
  if (breach.length) throw new Error(`unseen would fall below -raw on ${breach.length} row(s)`);

  if (!APPLY) {
    console.log('\nPREVIEW ONLY — nothing written. Re-run with --apply.');
    process.exit(0);
  }

  await db.$transaction(async (tx) => {
    for (const r of todo) {
      const newUnseen = Number(r.resid);
      const note =
        `${STAMP} Row balanced on the owner's ruling of 17 Dec 2026: the sheet's ${Number(r.raw).toFixed(3)} kg raw, ` +
        `${Number(r.clean).toFixed(3)} kg clean output and ${Number(r.byp).toFixed(3)} kg of measured by-products leave ` +
        `${newUnseen.toFixed(3)} kg unaccounted, and \`unseen\` is the column the sheet uses for that balancing figure ` +
        `(it is filled from row 120 onwards). Unseen set to ${newUnseen.toFixed(3)} kg; no measured quantity touched.`;
      await tx.$executeRawUnsafe(
        `UPDATE public.daily_cleaning_logs
            SET unseen_loss_kg = $1::numeric,
                notes = CASE WHEN notes IS NULL OR notes = '' THEN $2::text ELSE notes || E'\\n' || $2::text END,
                updated_at = now()
          WHERE id = $3::uuid AND status = 'APPROVED'`,
        newUnseen.toFixed(3), note, r.id,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
         VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'DAILY_CLEANING_LOG', $2::text, 'MASS_BALANCE_ADJUDICATED',
                 jsonb_build_object('unseenLossKg', $3::text, 'rawUsedKg', $4::text, 'cleanOutputKg', $5::text, 'byProductsKg', $6::text),
                 jsonb_build_object('unseenLossKg', $7::text, 'baseline', 'procurement_sheet'),
                 now())`,
        ACTOR, r.id, r.unseen, r.raw, r.clean, r.byp, newUnseen.toFixed(3),
      );
    }
  }, { isolationLevel: 'Serializable', timeout: 120_000, maxWait: 30_000 });

  console.log(`\nAPPLIED: ${todo.length} pre-season rows balanced (${pos.length} positive, ${neg.length} negative).`);
  process.exit(0);
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
