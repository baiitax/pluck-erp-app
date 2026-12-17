/**
 * ============================================================================
 *  SEASON-2026 CLEANING ROWS — RESTORE THE BALANCING `unseen_loss_kg`
 *  ---------------------------------------------------------------------------
 *  `unseen_loss_kg` is a DERIVED column: the capture screen computes it as
 *
 *      unseen = raw used − clean output − Σ eight by-products
 *
 *  and stores it. The season ledger does NOT read this column (the movement
 *  SQL never selects it), so nothing here moves stock, COGS or any statement.
 *  It is the per-run diagnostic the HOD dashboard reads, and 16 of the 42
 *  approved Main-Season-2026 runs carry a value that disagrees with their own
 *  quantities:
 *
 *    · 1 row (167, GR-II 2026-07-15) — the sheet's −2,926 kg was extracted to
 *      REC-ADJ-167 and the stored column zeroed, so the row now reads 0.000
 *      against an implied −2,926.000.
 *    · 1 row (143, GR-I 2026-02-04) — same, −1 kg, REC-ADJ-143.
 *    · 14 rows — the legacy sheet rounded `unseen` to a whole kg while raw and
 *      clean carry one decimal, so e.g. 10,220.600 − 9,813.000 − 377.000 =
 *      30.600 was recorded as 31. The sheet's own row does not add up either.
 *
 *  Every one of them is the same fix: set the derived column to the figure the
 *  row's own quantities require, exact to the gram — the same rule the owner
 *  gave for the pre-season rows (17 Dec 2026) and the same identity
 *  `lib/milling-mass-balance.ts` tests. After it, every run closes at 0.000 and
 *  clean % + by-products % + unseen % = 100.00 % of raw.
 *
 *  Idempotent: a row is only written when its stored figure differs from the
 *  implied one by any amount at all.
 *
 *    npx tsx scripts/fix-season-mass-balance.ts            # preview
 *    npx tsx scripts/fix-season-mass-balance.ts --apply
 * ============================================================================
 */
import 'dotenv/config';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106'; // Musaddiq Talle — DIRECTOR
const SEASON_START = '2025-11-01';
const SEASON_END = '2026-11-01';
const STAMP = '[SEASON MASS BALANCE CORRECTION 2026-12-17]';

const BYP = ['red_gum_kg', 'danger_kg', 'stone_gum_kg', 'tsaki_kg', 'dust_kg', 'grade_3_kg', 'powder_kg', 'grade_2_special_kg'];
const SUM = BYP.map((c) => `l.${c}`).join(' + ');

interface Row {
  id: string;
  log_ref: string;
  legacy_code: string;
  d: string;
  raw: string;
  clean: string;
  byp: string;
  unseen: string;
  implied: string;
  resid: string;
}

async function main() {
  const APPLY = process.argv.includes('--apply');
  const { db } = await import('../src/lib/db');

  const rows = await db.$queryRawUnsafe<Row[]>(
    `SELECT l.id, l.log_ref, p.legacy_code, to_char(l.production_date,'YYYY-MM-DD') AS d,
            l.raw_used_kg::text AS raw, l.clean_output_kg::text AS clean,
            (${SUM})::text AS byp, l.unseen_loss_kg::text AS unseen,
            (l.raw_used_kg - l.clean_output_kg - (${SUM}))::text AS implied,
            (l.unseen_loss_kg - (l.raw_used_kg - l.clean_output_kg - (${SUM})))::text AS resid
       FROM public.daily_cleaning_logs l JOIN public.products p ON p.id = l.product_id
      WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
        AND l.production_date >= $1::date AND l.production_date < $2::date
      ORDER BY l.production_date, l.log_ref`,
    SEASON_START,
    SEASON_END,
  );

  const todo = rows.filter((r) => Math.abs(Number(r.resid)) > 0.0005);
  const zeroed = todo.filter((r) => Number(r.unseen) === 0 && Number(r.implied) < -1);
  const rounded = todo.filter((r) => Math.abs(Number(r.resid)) <= 1 && Number(r.unseen) !== 0);
  const net = todo.reduce((s, r) => s + Number(r.resid), 0);

  console.log(`season rows ${rows.length} · out of balance ${todo.length}`);
  console.log(`  extracted-to-ADJ rows (stored 0 against a negative implied) : ${zeroed.length}`);
  console.log(`  sheet-rounded rows (|residual| <= 1 kg)                       : ${rounded.length}`);
  console.log(`  net residual across the set                                   : ${net.toFixed(3)} kg`);
  console.log('\nrows to correct (stored -> implied):');
  for (const r of todo) {
    console.log(
      `  ${r.log_ref.padStart(4)} ${r.legacy_code} ${r.d}  raw ${Number(r.raw).toFixed(3).padStart(10)} ` +
        `clean ${Number(r.clean).toFixed(3).padStart(10)} byp ${Number(r.byp).toFixed(3).padStart(9)}  ` +
        `unseen ${Number(r.unseen).toFixed(3).padStart(9)} -> ${Number(r.implied).toFixed(3).padStart(9)}`,
    );
  }

  // Control: the derived figure may never go below -raw (chk_cleaning_unseen_not_fabricated).
  const breach = todo.filter((r) => Number(r.implied) < -Number(r.raw));
  if (breach.length) throw new Error(`implied unseen would fall below -raw on ${breach.length} row(s)`);

  if (!APPLY) {
    console.log('\nPREVIEW ONLY — nothing written. Re-run with --apply.');
    process.exit(0);
  }

  await db.$transaction(
    async (tx) => {
      for (const r of todo) {
        const implied = Number(r.implied);
        const note =
          `${STAMP} The stored unseen figure disagreed with the row's own quantities. ` +
          `${Number(r.raw).toFixed(3)} kg raw − ${Number(r.clean).toFixed(3)} kg clean output − ` +
          `${Number(r.byp).toFixed(3)} kg of measured by-products = ${implied.toFixed(3)} kg unaccounted. ` +
          `Unseen set to ${implied.toFixed(3)} kg (was ${Number(r.unseen).toFixed(3)}); no measured quantity touched, no ledger movement.`;
        await tx.$executeRawUnsafe(
          `UPDATE public.daily_cleaning_logs
              SET unseen_loss_kg = $1::numeric,
                  notes = CASE WHEN notes IS NULL OR notes = '' THEN $2::text ELSE notes || E'\\n' || $2::text END,
                  updated_at = now()
            WHERE id = $3::uuid AND status = 'APPROVED'`,
          implied.toFixed(3),
          note,
          r.id,
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
           VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'DAILY_CLEANING_LOG', $2::text, 'MASS_BALANCE_CORRECTED',
                   jsonb_build_object('unseenLossKg', $3::text, 'rawUsedKg', $4::text, 'cleanOutputKg', $5::text, 'byProductsKg', $6::text),
                   jsonb_build_object('unseenLossKg', $7::text, 'basis', 'raw - clean - sum(8 by-products)'),
                   now())`,
          ACTOR,
          r.id,
          r.unseen,
          r.raw,
          r.clean,
          r.byp,
          implied.toFixed(3),
        );
      }
    },
    { isolationLevel: 'Serializable', timeout: 120_000, maxWait: 30_000 },
  );

  console.log(`\nAPPLIED: ${todo.length} rows corrected. Re-run the preview to confirm 0 remain.`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
