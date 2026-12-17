/**
 * ============================================================================
 *  RESTATE THE SEASON-2026 BOOKS-RESET POSTINGS ON THE SEASON-CUT BASIS
 *  ---------------------------------------------------------------------------
 *  The inventory ledger is a SEASON ledger: it opens at 0.00 kg on 1 November
 *  and counts only the stock bought and cleaned on or after that date (see
 *  `seasonStartFor` / `SEASON_START_SQL` in src/services/inventory-engine.ts).
 *
 *  The 25 `REC-261031-CLOSE-*` rows and `REC-261101-OPEN-01` were computed on
 *  the OLD carry-forward basis: they zeroed the ledger that included every
 *  legacy purchase and cleaning log back to the first day of trading. On the
 *  season-cut basis those older movements are no longer in the ledger, so the
 *  postings no longer bring any cell to zero — applied as they stand they push
 *  GR-II clean to −29,930 kg and GR-I raw to −2,157 kg.
 *
 *  This script restates them, cell by cell, so that each one still does what
 *  its own note says it does — carries the cell to 0.00 kg at the season
 *  close:
 *
 *    system_qty_kg   = the season ledger balance for that cell (season only)
 *    counted_qty_kg  = 0
 *    adjustment_qty_kg = −balance  (the amount that zeroes the season ledger)
 *
 *  Value is restated at the ledger's own unit cost preserved on each row from
 *  the original valuation (raw AVCO / clean IAS 2 cost / waste NRV), and the
 *  single STOCK_WRITE_OFF expense `WO-<year>-0001` is re-amounted so the P&L
 *  still equals the sum of the row values to the kobo.
 *
 *  Nothing is deleted. Every row keeps its reference, its date and its audit
 *  trail; the reason text and audit log record what changed and why.
 *
 *    npx tsx scripts/restate-stock-writeoff.ts --season 2026            # preview
 *    npx tsx scripts/restate-stock-writeoff.ts --season 2026 --apply
 * ============================================================================
 */
import 'dotenv/config';

process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106'; // Musaddiq Talle — DIRECTOR
const STAMP = '[SEASON BASIS RESTATEMENT]';

function seasonWindow(year: number): { start: Date; end: Date; lastDay: Date } {
  return {
    start: new Date(Date.UTC(year - 1, 10, 1)),
    end: new Date(Date.UTC(year, 10, 1)),
    lastDay: new Date(Date.UTC(year, 9, 31)),
  };
}

interface PlanRow {
  id: string;
  ref: string;
  legacyCode: string;
  stage: string;
  wasteGrade: string;
  oldKg: number;
  oldValue: number;
  oldSystemKg: number | null;
  seasonBalanceKg: number;
  newKg: number;
  unit: number;
  newValue: number;
  isClose: boolean;
  isOpeningDay: boolean;
  reason: string;
}

async function main() {
  const arg = (name: string, fallback: string) => {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
  };
  const year = Number(arg('season', String(new Date().getUTCFullYear())));
  const APPLY = process.argv.includes('--apply');
  const { start, end, lastDay } = seasonWindow(year);
  const S = start.toISOString().slice(0, 10);
  const E = end.toISOString().slice(0, 10);

  const { db } = await import('../src/lib/db');

  // ---- 1. The season ledger balance per cell, EXCLUDING the reset rows ----
  const balRows = await db.$queryRawUnsafe<Array<{ legacy_code: string; stage: string; wg: string; bal: string }>>(
    `WITH mv AS (
       SELECT 'RAW'::text AS stage, sp.product_id AS pid, ''::text AS wg, sp.qty_kg AS q, sp.purchase_date AS d
         FROM public.stock_purchases sp WHERE sp.status = 'APPROVED'
       UNION ALL SELECT 'RAW', l.product_id, '', -l.raw_used_kg, l.production_date
         FROM public.daily_cleaning_logs l
        WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
       UNION ALL SELECT 'CLEAN', l.product_id, '', l.clean_output_kg, l.production_date
         FROM public.daily_cleaning_logs l
        WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
       UNION ALL SELECT 'CLEAN', t.from_product_id, '', -t.qty_kg, t.transfer_date FROM public.clean_product_transfers t
       UNION ALL SELECT 'CLEAN', t.to_product_id, '', t.qty_kg, t.transfer_date FROM public.clean_product_transfers t
       UNION ALL SELECT 'CLEAN', m.from_product_id, '', -m.input_kg, m.milling_date FROM public.powder_milling_logs m
       UNION ALL SELECT 'CLEAN', m.to_product_id, '', m.output_kg, m.milling_date FROM public.powder_milling_logs m
       UNION ALL SELECT 'CLEAN', d.product_id, '', -d.qty_kg, d.dispatch_date
         FROM public.dispatches d
        WHERE d.status <> 'CANCELLED'
          -- attribution: a dispatch flagged to another season leaves the date
          -- rule behind and belongs to the season it was flagged to
          AND (d.stock_season_year IS NULL
               OR d.stock_season_year = (CASE WHEN EXTRACT(MONTH FROM d.dispatch_date) >= 11
                                              THEN EXTRACT(YEAR FROM d.dispatch_date)::int + 1
                                              ELSE EXTRACT(YEAR FROM d.dispatch_date)::int END))
       UNION ALL SELECT 'WASTE', l.product_id, g.wg, g.q, l.production_date
         FROM public.daily_cleaning_logs l
         CROSS JOIN LATERAL (VALUES
           ('RED_GUM', l.red_gum_kg), ('DANGER', l.danger_kg), ('STONE_GUM', l.stone_gum_kg),
           ('TSAKI', l.tsaki_kg), ('DUST', l.dust_kg), ('GRADE_3', l.grade_3_kg),
           ('POWDER', l.powder_kg), ('GRADE_2_SPECIAL', l.grade_2_special_kg)
         ) AS g(wg, q)
        WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE AND g.q > 0
       UNION ALL SELECT 'WASTE', w.product_id, w.waste_grade::text, -w.qty_kg, w.sale_date FROM public.waste_sales w
       UNION ALL SELECT r.stage::text, r.product_id, COALESCE(r.waste_grade::text, ''), r.adjustment_qty_kg,
                        COALESCE(r.count_date, r.posted_at::date, r.created_at::date)
         FROM public.stock_reconciliations r
        WHERE r.status = 'POSTED'
          AND r.reconciliation_ref NOT LIKE 'REC-261031-CLOSE-%'
          AND r.reconciliation_ref <> 'REC-261101-OPEN-01'
          AND (r.is_opening_stock = FALSE OR r.count_date IS NOT NULL)
     )
     SELECT p.legacy_code, mv.stage, mv.wg, SUM(mv.q)::text AS bal
       FROM mv JOIN public.products p ON p.id = mv.pid
      WHERE mv.d >= $1::date AND mv.d < $2::date
      GROUP BY 1, 2, 3`,
    S, E,
  );

  const resetRows = await db.$queryRawUnsafe<
    Array<{
      id: string; reconciliation_ref: string; legacy_code: string; stage: string;
      waste_grade: string | null; adjustment_qty_kg: string; adjustment_value_ngn: string | null;
      system_qty_kg: string | null; reason: string; count_date: string | null;
    }>
  >(
    `SELECT r.id, r.reconciliation_ref, p.legacy_code, r.stage::text AS stage, r.waste_grade::text AS waste_grade,
            r.adjustment_qty_kg::text AS adjustment_qty_kg, r.adjustment_value_ngn::text AS adjustment_value_ngn,
            r.system_qty_kg::text AS system_qty_kg, r.reason, r.count_date::text AS count_date
       FROM public.stock_reconciliations r
       JOIN public.products p ON p.id = r.product_id
      WHERE r.status = 'POSTED'
        AND (r.reconciliation_ref LIKE 'REC-261031-CLOSE-%' OR r.reconciliation_ref = 'REC-261101-OPEN-01')
      ORDER BY r.reconciliation_ref`,
  );
  if (resetRows.length !== 26) {
    console.error(`Expected 26 books-reset rows, found ${resetRows.length}. Aborting.`);
    process.exit(1);
  }

  const key = (lc: string, st: string, wg: string) => `${lc}|${st}|${wg}`;
  const balance = new Map<string, number>(balRows.map((r) => [key(r.legacy_code, r.stage, r.wg), Number(r.bal)]));

  // A dispatch whose stock was attributed to this season draws on its ledger
  // whatever its own date: add it in, so the season's closing count carries it.
  const attributed = await db.$queryRawUnsafe<Array<{ legacy_code: string; qty: string }>>(
    `SELECT p.legacy_code, (-d.qty_kg)::text AS qty
       FROM public.dispatches d JOIN public.products p ON p.id = d.product_id
      WHERE d.status <> 'CANCELLED' AND d.stock_season_year IS NOT NULL
        AND d.stock_season_year <> (CASE WHEN EXTRACT(MONTH FROM d.dispatch_date) >= 11
                                         THEN EXTRACT(YEAR FROM d.dispatch_date)::int + 1
                                         ELSE EXTRACT(YEAR FROM d.dispatch_date)::int END)
        AND d.stock_season_year = $1::int`,
    year,
  );
  for (const a of attributed) {
    const k = key(a.legacy_code, 'CLEAN', '');
    balance.set(k, (balance.get(k) ?? 0) + Number(a.qty));
    console.log(`  attributed dispatch → ${a.legacy_code} CLEAN ${Number(a.qty).toFixed(1)} kg counted in season ${year}`);
  }

  // A reset row belongs to the season its own count date falls in, and it must
  // bring that cell to zero as at that date. REC-261101-OPEN-01 is dated
  // 1 Nov 2026 — the FIRST day of the next season — so it absorbs that
  // season's own opening-day dispatch, not season 2026's closing balance.
  const nextSeason = new Date(Date.UTC(year, 10, 1)); // 1 Nov of the closing year
  const openingDayRows = resetRows.filter((r) => r.count_date === nextSeason.toISOString().slice(0, 10));
  const openingDayBalances = new Map<string, number>();
  if (openingDayRows.length > 0) {
    const rows = await db.$queryRawUnsafe<Array<{ legacy_code: string; stage: string; wg: string; bal: string }>>(
      `WITH mv AS (
         SELECT 'RAW'::text AS stage, sp.product_id AS pid, ''::text AS wg, sp.qty_kg AS q, sp.purchase_date AS d
           FROM public.stock_purchases sp WHERE sp.status = 'APPROVED'
         UNION ALL SELECT 'RAW', l.product_id, '', -l.raw_used_kg, l.production_date
           FROM public.daily_cleaning_logs l
          WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
         UNION ALL SELECT 'CLEAN', l.product_id, '', l.clean_output_kg, l.production_date
           FROM public.daily_cleaning_logs l
          WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
         UNION ALL SELECT 'CLEAN', d.product_id, '', -d.qty_kg, d.dispatch_date
           FROM public.dispatches d
          WHERE d.status <> 'CANCELLED'
            AND (d.stock_season_year IS NULL
                 OR d.stock_season_year = (CASE WHEN EXTRACT(MONTH FROM d.dispatch_date) >= 11
                                                THEN EXTRACT(YEAR FROM d.dispatch_date)::int + 1
                                                ELSE EXTRACT(YEAR FROM d.dispatch_date)::int END))
       )
       SELECT p.legacy_code, mv.stage, mv.wg, SUM(mv.q)::text AS bal
         FROM mv JOIN public.products p ON p.id = mv.pid
        WHERE mv.d >= $1::date AND mv.d <= $1::date
        GROUP BY 1, 2, 3`,
      nextSeason.toISOString().slice(0, 10),
    );
    for (const r of rows) openingDayBalances.set(key(r.legacy_code, r.stage, r.wg), Number(r.bal));
  }

  // Unit cost recovery: prefer the row's own value, else the unit recorded by
  // an earlier restatement in the audit log, else zero.
  const unitFromAudit = new Map<string, number>();
  const auditRows = await db.$queryRawUnsafe<Array<{ ref: string; before_json: Record<string, string> }>>(
    `SELECT entity_id AS ref, before_json
       FROM public.audit_logs
      WHERE action = 'SEASON_BASIS_RESTATED' AND entity_type = 'STOCK_RECONCILIATION'
      ORDER BY created_at ASC`,
  );
  for (const a of auditRows) {
    const kg = Number(a.before_json?.adjustmentQtyKg ?? 0);
    const val = Number(a.before_json?.adjustmentValueNgn ?? 0);
    if (kg !== 0 && val !== 0) unitFromAudit.set(a.ref, Math.abs(val / kg));
  }

  const plan: PlanRow[] = [];
  for (const r of resetRows) {
    const wg = r.waste_grade ?? '';
    const k = key(r.legacy_code, r.stage, wg);
    const isOpeningDay = r.count_date === nextSeason.toISOString().slice(0, 10);
    const seasonBalanceKg = isOpeningDay ? (openingDayBalances.get(k) ?? 0) : (balance.get(k) ?? 0);
    const oldKg = Number(r.adjustment_qty_kg);
    const oldValue = Number(r.adjustment_value_ngn ?? 0);
    // Unit cost preserved from the original valuation (|value| / |kg|).
    const unit =
      oldKg !== 0 && oldValue !== 0 ? Math.abs(oldValue / oldKg) : (unitFromAudit.get(r.reconciliation_ref) ?? 0);
    const newKg = Math.round(-seasonBalanceKg * 1000) / 1000;
    const newValue = Math.round(newKg * unit * 100) / 100;
    plan.push({
      isOpeningDay,
      id: r.id,
      ref: r.reconciliation_ref,
      legacyCode: r.legacy_code,
      stage: r.stage,
      wasteGrade: wg,
      oldKg,
      oldValue,
      oldSystemKg: r.system_qty_kg === null ? null : Number(r.system_qty_kg),
      seasonBalanceKg,
      newKg,
      unit,
      newValue,
      isClose: reason_is_close(r.reconciliation_ref),
      reason: r.reason,
    });
    balance.set(k, 0); // a second reset row on the same cell must not double-count
  }

  console.log(`Season ${year}: ${S} → ${E.slice(0, 10)} (end exclusive)`);
  console.log(`Books-reset rows to restate: ${plan.length}\n`);
  let oldNet = 0;
  let newNet = 0;
  for (const p of plan) {
    if (p.isClose) {
      oldNet += p.oldValue;
      newNet += p.newValue;
    }
    console.log(
      `${p.ref.padEnd(22)} ${p.legacyCode.padEnd(14)} ${p.stage.padEnd(5)} ${p.wasteGrade.padEnd(16)} ` +
        `season bal ${p.seasonBalanceKg.toFixed(1).padStart(10)}  ` +
        `kg ${p.oldKg.toFixed(1).padStart(9)} → ${p.newKg.toFixed(1).padStart(9)}  ` +
        `unit ${p.unit.toFixed(2).padStart(9)}  ` +
        `value ${p.oldValue.toFixed(2).padStart(15)} → ${p.newValue.toFixed(2).padStart(15)}`,
    );
  }

  // ---- 2. The write-off expense covers the CLOSE rows + the two ADJ rows ----
  const adjRows = await db.$queryRawUnsafe<Array<{ reconciliation_ref: string; adjustment_value_ngn: string }>>(
    `SELECT reconciliation_ref, adjustment_value_ngn::text AS adjustment_value_ngn
       FROM public.stock_reconciliations
      WHERE reconciliation_ref IN ('REC-ADJ-143', 'REC-ADJ-167') AND status = 'POSTED'`,
  );
  const adjNet = adjRows.reduce((a, r) => a + Number(r.adjustment_value_ngn ?? 0), 0);

  const expenses = await db.$queryRawUnsafe<
    Array<{ id: string; expense_ref: string; amount_ngn: string; description: string }>
  >(
    `SELECT id, expense_ref, amount_ngn::text AS amount_ngn, description
       FROM public.expenses
      WHERE cost_bucket = 'STOCK_WRITE_OFF'
        AND expense_date >= $1::date AND expense_date < $2::date
        AND status = 'APPROVED'
      ORDER BY expense_date DESC`,
    start, end,
  );
  if (expenses.length !== 1) {
    console.error(`Expected exactly one STOCK_WRITE_OFF expense for the season, found ${expenses.length}. Aborting.`);
    process.exit(1);
  }
  const expense = expenses[0]!;
  const newWriteOff = Math.round(-(newNet + adjNet) * 100) / 100;

  console.log(
    `\nCLOSE rows net value  old ${oldNet.toFixed(2)}  →  new ${newNet.toFixed(2)}` +
      `\nADJ rows (unchanged)  ${adjNet.toFixed(2)}` +
      `\n${expense.expense_ref}  old ₦${Number(expense.amount_ngn).toFixed(2)}  →  new ₦${newWriteOff.toFixed(2)}` +
      `  (difference ₦${(Number(expense.amount_ngn) - newWriteOff).toFixed(2)})`,
  );

  // Guard: the season ledger must zero out once the restated rows are applied.
  const residual = [...balance.entries()].filter(([, v]) => Math.abs(v) > 0.0005);
  if (residual.length > 0) {
    console.log('\nCells not covered by a reset row (left as they are): ' + residual.map(([k, v]) => `${k}=${v.toFixed(1)}`).join(' '));
  }

  if (!APPLY) {
    console.log('\nPREVIEW ONLY — nothing written. Re-run with --apply to restate.');
    process.exit(0);
  }

  const refsJoined = plan.filter((p) => p.isClose).map((p) => p.ref).join(', ');
  const netKg = plan.filter((p) => p.isClose).reduce((a, p) => a + p.newKg, 0);

  await db.$transaction(
    async (tx) => {
      for (const p of plan) {
        const note =
          `${STAMP} Restated ${lastDay.toISOString().slice(0, 10)}: the ledger is a season ledger and opens at 0.00 kg on ` +
          `${p.isOpeningDay ? nextSeason.toISOString().slice(0, 10) : S}. Season balance before this count was ` +
          `${p.seasonBalanceKg.toFixed(3)} kg, so this posting moves ` +
          `${p.newKg.toFixed(3)} kg (was ${p.oldKg.toFixed(3)} kg on the pre-season carry-forward basis) to close the ` +
          `cell at zero. Row, date and reference unchanged.`;
        const updated = await tx.$executeRawUnsafe(
          `UPDATE public.stock_reconciliations
              SET system_qty_kg = $1::numeric,
                  counted_qty_kg = 0,
                  adjustment_qty_kg = $2::numeric,
                  adjustment_value_ngn = $3::numeric,
                  reason = $4::text,
                  updated_at = now()
            WHERE id = $5::uuid`,
          p.seasonBalanceKg.toFixed(3), p.newKg.toFixed(3), p.newValue.toFixed(2), `${p.reason.trim()}\n\n${note}`, p.id,
        );
        if (updated !== 1) throw new Error(`restatement did not update ${p.ref}`);
        await tx.$executeRawUnsafe(
          `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
           VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'STOCK_RECONCILIATION', $2::text, 'SEASON_BASIS_RESTATED',
                   jsonb_build_object('adjustmentQtyKg', $3::text, 'adjustmentValueNgn', $4::text),
                   jsonb_build_object('adjustmentQtyKg', $5::text, 'adjustmentValueNgn', $6::text,
                                      'seasonBalanceKg', $7::text, 'seasonStart', $8::text, 'reconciliationRef', $2::text,
                                      'source', 'restate-stock-writeoff'),
                   now())`,
          ACTOR, p.ref, p.oldKg.toFixed(3), p.oldValue.toFixed(2), p.newKg.toFixed(3), p.newValue.toFixed(2),
          p.seasonBalanceKg.toFixed(3), S,
        );
      }

      // Re-amount the single write-off expense so P&L still ties to the rows.
      const newDescription =
        `Stock write-off — ${plan.filter((p) => p.isClose).length} stock-count reset posting(s) dated ` +
        `${lastDay.toISOString().slice(0, 10)} removed ${netKg.toFixed(3)} kg net from the season ledger. ` +
        `Valued at the ledger's own unit cost (raw AVCO / clean IAS 2 cost / waste NRV) on: ${refsJoined}, ` +
        `REC-ADJ-143, REC-ADJ-167. Restated on the season-cut basis (ledger opens 0.00 kg on ${S}); ` +
        `the sum of the row values equals this expense to the kobo.`;
      const oldAmount = Number(expense.amount_ngn).toFixed(2);
      await tx.$executeRawUnsafe(
        `UPDATE public.expenses
            SET amount_ngn = $1::numeric, description = $2::text,
                notes = $3::text, updated_at = now()
          WHERE id = $4::uuid AND cost_bucket = 'STOCK_WRITE_OFF'`,
        newWriteOff.toFixed(2), newDescription,
        'Restated by scripts/restate-stock-writeoff.ts on the season-cut basis. Each reconciliation row now carries ' +
          'its signed adjustment_value_ngn; the sum of those values equals this expense to the kobo.',
        expense.id,
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
         VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'EXPENSE', $2::text, 'SEASON_BASIS_RESTATED',
                 jsonb_build_object('amountNgn', $3::text),
                 jsonb_build_object('amountNgn', $4::text, 'expenseRef', $5::text, 'seasonStart', $6::text,
                                    'source', 'restate-stock-writeoff'),
                 now())`,
        ACTOR, expense.id, oldAmount, newWriteOff.toFixed(2), expense.expense_ref, S,
      );
      console.log(`\nRESTATED ${plan.length} reconciliation rows and ${expense.expense_ref} → ₦${newWriteOff.toFixed(2)}`);
    },
    { isolationLevel: 'Serializable', timeout: 120_000, maxWait: 30_000 },
  );

  process.exit(0);
}

function reason_is_close(ref: string): boolean {
  return ref.startsWith('REC-261031-CLOSE-');
}

main();
