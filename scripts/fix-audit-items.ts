/**
 * ============================================================================
 *  FIX THE AUDIT ITEMS THE OWNER APPROVED ("Okay fix it")
 *  ---------------------------------------------------------------------------
 *  Follow-up to audit/DAILY-LOG-DISPATCH-TRANSFER-AUDIT.md. The rule is the
 *  one already in force: the legacy SHEET is the record, so where the ERP
 *  differs from the sheet the sheet wins.
 *
 *   1. Dispatch 20 (4 May 2026, GR-II, Plck-Log-474-607): the sheet's tonnage
 *      cell 11,285 kg was rejected at import as "implausible" and replaced by
 *      bags × 25 kg = 575 kg. That 11,285 kg is the same quantity as the GR-II
 *      purchase received the same minute (stock_sheet 162, ₦12,413,500), and
 *      the customer's April–May deliveries are whole trucks (9,496 / 25,545 kg).
 *      Fix: qty_kg 575 → 11,285, bags 23 → 200.
 *   2. Two expected-arrival dates dropped at import are restored from the
 *      sheet: Plck-Log-380-693 → 2026-04-30 and Plck-Log-674-690 → 2026-05-18.
 *      (Plck-Log-714-458 already carries the sheet date 2026-06-26;
 *      Plck-Log-474-607's sheet date 2026-04-28 precedes its 4 May dispatch and
 *      is left NULL — the date itself is impossible.)
 *   3. The one legacy clean-product transfer (GR-II Special → GR-II, 4,800 kg,
 *      20 Jul 2025) is migrated into clean_product_transfers. Pre-season, so it
 *      does not touch the current ledger. The three powder_product_tonnage rows
 *      have no transaction reference and no source/destination product and read
 *      as a stock count rather than a movement — they are recorded, not posted.
 *   4. REC-ADJ-119 stays on GR-II: its source is daily_log_sheet 119 (GR-II),
 *      the row that carries those exact seven amounts.
 *   5. Cleaning log 167 needs no data change: the sheet records unseen loss
 *      −2,926 kg on that row and the ERP carries it as REC-ADJ-167 (posted,
 *      within season 2026), so the row nets exactly to raw used. Booking it on
 *      the log as well would double count it (and the by-product constraint
 *      rightly refuses a negative).
 *
 *  Items 1–3 move stock, so the season-2026 close is restated in the same
 *  transaction and WO-2026-0001 is re-amounted so the P&L ties to the rows.
 *
 *  Idempotent: every step checks the state first.
 *
 *    npx tsx scripts/fix-audit-items.ts            # preview
 *    npx tsx scripts/fix-audit-items.ts --apply
 * ============================================================================
 */
import 'dotenv/config';
process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106';
const STAMP = '[SEASON BASIS RESTATEMENT]';
const SEASON = 2026;
const S = '2025-11-01';
const E = '2026-11-01';
const LAST_DAY = '2026-10-31';

const key = (lc: string, st: string, wg: string) => `${lc}|${st}|${wg}`;

async function main() {
  const APPLY = process.argv.includes('--apply');
  const { db } = await import('../src/lib/db');

  console.log('=== 1. dispatch 20 — qty 575 → 11,285 kg, bags 23 → 200');
  const d20 = await db.$queryRawUnsafe<Array<{ id: string; qty: string; bags: number; dd: string }>>(
    `SELECT id, qty_kg::text AS qty, bags_count AS bags, dispatch_date::text AS dd
       FROM public.dispatches WHERE tracking_ref = 'Plck-Log-474-607'`,
  );
  const dispatch20 = d20[0];
  if (!dispatch20) throw new Error('dispatch 20 not found');
  console.log(`  now qty ${dispatch20.qty} · bags ${dispatch20.bags} · dispatch_date ${dispatch20.dd}`);

  console.log('\n=== 2. restore the dropped expected-arrival dates');
  const etaFix = [
    { ref: 'Plck-Log-380-693', eta: '2026-04-30' },
    { ref: 'Plck-Log-674-690', eta: '2026-05-18' },
  ];
  for (const e of etaFix) {
    const cur = await db.$queryRawUnsafe<Array<{ eta: string | null; dd: string }>>(
      `SELECT expected_arrival_date::text AS eta, dispatch_date::text AS dd FROM public.dispatches WHERE tracking_ref = $1::text`, e.ref);
    console.log(`  ${e.ref} eta ${cur[0]?.eta ?? 'NULL'} → ${cur[0]?.eta ?? e.eta} (dispatch ${cur[0]?.dd})`);
  }
  const left = await db.$queryRawUnsafe<Array<{ ref: string; dd: string; sheet_eta: string }>>(
    `SELECT d.tracking_ref AS ref, d.dispatch_date::text AS dd, s.exp_date AS sheet_eta
       FROM public.dispatches d JOIN legacy_mysql_archive.dispatch_sheet s ON d.notes LIKE $1 || s.id || '.%'
      WHERE d.expected_arrival_date IS NULL`, '%dispatch_sheet` id ');
  for (const l of left) console.log(`  left NULL: ${l.ref} dispatch ${l.dd} · sheet exp_date ${l.sheet_eta} (before its own dispatch date — not restored)`);

  console.log('\n=== 3. migrate the legacy clean transfer (GR-II Special → GR-II, 4,800 kg, 2025-07-20)');
  const tr = await db.$queryRawUnsafe<Array<{ n: number }>>(`SELECT COUNT(*)::int AS n FROM public.clean_product_transfers`);
  console.log(`  clean_product_transfers rows now ${tr[0]!.n} → ${tr[0]!.n + 1}`);

  console.log('\n=== 4/5. log 167 and REC-ADJ-119 — no data change');
  const adj = await db.$queryRawUnsafe<Array<{ ref: string; st: string; kg: string }>>(
    `SELECT reconciliation_ref AS ref, status::text AS st, adjustment_qty_kg::text AS kg
       FROM public.stock_reconciliations WHERE reconciliation_ref IN ('REC-ADJ-143','REC-ADJ-167') ORDER BY 1`);
  for (const a of adj) console.log(`  ${a.ref} ${a.st} ${a.kg} kg — kept (the sheet's negative unseen cell, already extracted)`);

  // ---------------- restate the season-2026 close ----------------
  const balRows = await db.$queryRawUnsafe<Array<{ legacy_code: string; stage: string; wg: string; bal: string }>>(
    `WITH mv AS (
       SELECT 'RAW'::text AS stage, sp.product_id AS pid, ''::text AS wg, sp.qty_kg AS q, sp.purchase_date AS d
         FROM public.stock_purchases sp WHERE sp.status = 'APPROVED'
       UNION ALL SELECT 'RAW', l.product_id, '', -l.raw_used_kg, l.production_date
         FROM public.daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
       UNION ALL SELECT 'CLEAN', l.product_id, '', l.clean_output_kg, l.production_date
         FROM public.daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
       UNION ALL SELECT 'CLEAN', t.from_product_id, '', -t.qty_kg, t.transfer_date FROM public.clean_product_transfers t
       UNION ALL SELECT 'CLEAN', t.to_product_id, '', t.qty_kg, t.transfer_date FROM public.clean_product_transfers t
       UNION ALL SELECT 'CLEAN', m.from_product_id, '', -m.input_kg, m.milling_date FROM public.powder_milling_logs m
       UNION ALL SELECT 'CLEAN', m.to_product_id, '', m.output_kg, m.milling_date FROM public.powder_milling_logs m
       UNION ALL SELECT 'CLEAN', d.product_id, '', -d.qty_kg, d.dispatch_date
         FROM public.dispatches d
        WHERE d.status <> 'CANCELLED'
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
  const balance = new Map<string, number>(balRows.map((r) => [key(r.legacy_code, r.stage, r.wg), Number(r.bal)]));

  // the plan is computed as it WILL be after item 1. Idempotent: the delta is the
  // difference between the target quantity and what the row holds right now, so
  // a re-run after the fix subtracts nothing.
  const d20delta = 11285 - Number(dispatch20.qty);
  const d20bal = key('Plck-Prd-0002', 'CLEAN', '');
  if (Math.abs(d20delta) > 0.0005) balance.set(d20bal, (balance.get(d20bal) ?? 0) - d20delta);
  console.log(`\n  dispatch 20 delta applied to the plan: ${(-d20delta).toFixed(1)} kg → GR-II CLEAN ${(balance.get(d20bal) ?? 0).toFixed(1)} kg`);

  const attributed = await db.$queryRawUnsafe<Array<{ legacy_code: string; qty: string }>>(
    `SELECT p.legacy_code, (-d.qty_kg)::text AS qty
       FROM public.dispatches d JOIN public.products p ON p.id = d.product_id
      WHERE d.status <> 'CANCELLED' AND d.stock_season_year IS NOT NULL
        AND d.stock_season_year <> (CASE WHEN EXTRACT(MONTH FROM d.dispatch_date) >= 11
                                         THEN EXTRACT(YEAR FROM d.dispatch_date)::int + 1
                                         ELSE EXTRACT(YEAR FROM d.dispatch_date)::int END)
        AND d.stock_season_year = $1::int`, SEASON);
  for (const a of attributed) {
    const k = key(a.legacy_code, 'CLEAN', '');
    balance.set(k, (balance.get(k) ?? 0) + Number(a.qty));
    console.log(`  attributed dispatch → ${a.legacy_code} CLEAN ${Number(a.qty).toFixed(1)} kg`);
  }

  const resets = await db.$queryRawUnsafe<Array<{ id: string; ref: string; lc: string; stage: string; wg: string; kg: string; val: string | null; reason: string }>>(
    `SELECT r.id, r.reconciliation_ref AS ref, p.legacy_code AS lc, r.stage::text AS stage,
            COALESCE(r.waste_grade::text,'') AS wg, r.adjustment_qty_kg::text AS kg,
            r.adjustment_value_ngn::text AS val, r.reason
       FROM public.stock_reconciliations r JOIN public.products p ON p.id = r.product_id
      WHERE r.status = 'POSTED'
        AND (r.reconciliation_ref LIKE 'REC-261031-CLOSE-%' OR r.reconciliation_ref = 'REC-261101-OPEN-01')
      ORDER BY r.reconciliation_ref`);
  if (resets.length !== 26) throw new Error(`expected 26 reset rows, found ${resets.length}`);

  const plan = resets.map((r) => {
    const k = key(r.lc, r.stage, r.wg);
    const oldKg = Number(r.kg);
    const oldVal = Number(r.val ?? 0);
    const unit = oldKg !== 0 && oldVal !== 0 ? Math.abs(oldVal / oldKg) : 0;
    const newKg = Math.round(-(balance.get(k) ?? 0) * 1000) / 1000;
    const newVal = Math.round(newKg * unit * 100) / 100;
    balance.set(k, 0);
    return { ...r, oldKg, oldVal, unit, newKg, newVal, isClose: r.ref.startsWith('REC-261031-CLOSE-') };
  });
  let oldNet = 0;
  let newNet = 0;
  console.log('\n=== 6. restate the season-2026 close on the corrected facts');
  for (const p of plan) {
    if (p.isClose) { oldNet += p.oldVal; newNet += p.newVal; }
    if (Math.abs(p.oldKg - p.newKg) > 0.0005) {
      console.log(`  CHANGED ${p.ref.padEnd(21)} ${p.lc.padEnd(14)} ${p.stage.padEnd(5)} ${p.wg.padEnd(16)} ${p.oldKg.toFixed(1).padStart(9)} → ${p.newKg.toFixed(1).padStart(9)} kg  value ${p.oldVal.toFixed(2)} → ${p.newVal.toFixed(2)}`);
    }
  }
  const unchanged = plan.filter((p) => Math.abs(p.oldKg - p.newKg) <= 0.0005).length;
  console.log(`  ${unchanged} reset rows unchanged`);
  const leftover = [...balance.entries()].filter(([, v]) => Math.abs(v) > 0.0005);
  console.log('  un-covered cells:', leftover.length ? leftover.map(([k, v]) => `${k}=${v.toFixed(1)}`).join(' ') : '(none)');

  // The write-off covers every unvalued POSTED count in the season: the 25 CLOSE
  // rows AND the two ADJ rows (REC-ADJ-143 / REC-ADJ-167 are still POSTED and
  // still move stock — the unseen loss the sheet records as a negative cell).
  const adjRows = await db.$queryRawUnsafe<Array<{ ref: string; val: string }>>(
    `SELECT reconciliation_ref AS ref, COALESCE(adjustment_value_ngn,0)::text AS val
       FROM public.stock_reconciliations
      WHERE reconciliation_ref IN ('REC-ADJ-143','REC-ADJ-167') AND status = 'POSTED'`);
  const adjNet = adjRows.reduce((a, r) => a + Number(r.val), 0);
  console.log(`  ADJ rows still POSTED: ${adjRows.map((r) => `${r.ref} ${Number(r.val).toFixed(2)}`).join(', ') || '(none)'} → ${adjNet.toFixed(2)}`);

  const woRow = await db.$queryRawUnsafe<Array<{ id: string; ref: string; amount: string }>>(
    `SELECT id, expense_ref AS ref, amount_ngn::text AS amount FROM public.expenses
      WHERE cost_bucket = 'STOCK_WRITE_OFF' AND expense_date >= $1::date AND expense_date < $2::date AND status='APPROVED'`,
    S, E);
  if (woRow.length !== 1) throw new Error(`expected one STOCK_WRITE_OFF expense, found ${woRow.length}`);
  const newWriteOff = Math.round(-(newNet + adjNet) * 100) / 100;
  console.log(`  CLOSE net value ${oldNet.toFixed(2)} → ${newNet.toFixed(2)} · ${woRow[0]!.ref} ₦${Number(woRow[0]!.amount).toFixed(2)} → ₦${newWriteOff.toFixed(2)}`);

  if (!APPLY) {
    console.log('\nPREVIEW ONLY — nothing written. Re-run with --apply.');
    process.exit(0);
  }

  await db.$transaction(async (tx) => {
    // --- item 1: dispatch 20 ---
    if (Number(dispatch20.qty) !== 11285 || dispatch20.bags !== 200) {
      await tx.$executeRawUnsafe(
        `UPDATE public.dispatches
            SET qty_kg = 11285.000, bags_count = 200,
                notes = notes || E'\\n[FIXED 2026-12-17] Quantity restored to the sheet tonnage cell 11,285 kg — the same quantity as the GR-II purchase received the same minute (stock_sheet 162, ₦12,413,500) — and bags to the sheet bag count 200. Was 575 kg / 23 bags (bags × 25 kg).',
                updated_at = now()
          WHERE id = $1::uuid`, dispatch20.id);
      await tx.$executeRawUnsafe(
        `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
         VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'DISPATCH', $2::text, 'QTY_CORRECTED',
                 jsonb_build_object('qtyKg', $3::text, 'bags', $4::int),
                 jsonb_build_object('qtyKg', '11285.000', 'bags', 200, 'source', 'dispatch_sheet id 20 tonnage cell'),
                 now())`,
        ACTOR, dispatch20.id, dispatch20.qty, dispatch20.bags);
    }

    // --- item 2: restore the two expected-arrival dates ---
    for (const e of etaFix) {
      await tx.$executeRawUnsafe(
        `UPDATE public.dispatches SET expected_arrival_date = $1::date, updated_at = now()
          WHERE tracking_ref = $2::text AND expected_arrival_date IS NULL`, e.eta, e.ref);
    }

    // --- item 3: migrate the legacy clean transfer ---
    const exists = await tx.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT COUNT(*)::int AS n FROM public.clean_product_transfers WHERE transfer_ref = 'TRF-LEGACY-3'`);
    if (exists[0]!.n === 0) {
      const fromId = await tx.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM public.products WHERE legacy_code='Plck-Prd-0004'`);
      const toId = await tx.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM public.products WHERE legacy_code='Plck-Prd-0002'`);
      await tx.$executeRawUnsafe(
        `INSERT INTO public.clean_product_transfers (id, transfer_ref, from_product_id, to_product_id, qty_kg, transfer_date, reason, created_by_id, created_at, updated_at)
         VALUES (gen_random_uuid(), 'TRF-LEGACY-3', $1::uuid, $2::uuid, 4800.000, DATE '2025-07-20',
                 'Migrated from legacy clean_product_transfer id 3 (GR-II Special to GR-II, 4,800 kg, 20 Jul 2025). Pre-season: outside the season ledger by the 1 Nov 2025 cut-off.',
                 $3::uuid, now(), now())`,
        fromId[0]!.id, toId[0]!.id, ACTOR);
    }

    // --- item 6: restate the reset rows and the write-off ---
    const refsJoined = plan.filter((p) => p.isClose).map((p) => p.ref).join(', ');
    for (const p of plan) {
      const note =
        `${STAMP} Restated ${LAST_DAY}: the ledger is a season ledger and opens at 0.00 kg on ${S}. ` +
        `Season balance before this count was ${(-p.newKg).toFixed(3)} kg, so this posting moves ${p.newKg.toFixed(3)} kg ` +
        `(was ${p.oldKg.toFixed(3)} kg) to close the cell at zero. Row, date and reference unchanged.`;
      await tx.$executeRawUnsafe(
        `UPDATE public.stock_reconciliations
            SET system_qty_kg = $1::numeric, counted_qty_kg = 0, adjustment_qty_kg = $2::numeric,
                adjustment_value_ngn = $3::numeric, reason = $4::text, updated_at = now()
          WHERE id = $5::uuid`,
        (-p.newKg).toFixed(3), p.newKg.toFixed(3), p.newVal.toFixed(2),
        `${p.reason.split(STAMP)[0]!.trim()}\n\n${note}`, p.id);
    }
    const netKg = plan.filter((p) => p.isClose).reduce((a, p) => a + p.newKg, 0);
    await tx.$executeRawUnsafe(
      `UPDATE public.expenses
          SET amount_ngn = $1::numeric, description = $2::text, updated_at = now()
        WHERE id = $3::uuid AND cost_bucket = 'STOCK_WRITE_OFF'`,
      newWriteOff.toFixed(2),
      `Stock write-off — ${plan.filter((p) => p.isClose).length} stock-count reset posting(s) dated ${LAST_DAY} removed ` +
        `${netKg.toFixed(3)} kg net from the season ledger. Valued at the ledger's own unit cost (raw AVCO / clean IAS 2 ` +
        `cost / waste NRV) on: ${refsJoined}. Restated on the season-cut basis (ledger opens 0.00 kg on ${S}) after the ` +
        `audit fixes of 17 Dec 2026 (dispatch 20 restored to 11,285 kg); the sum of the row values equals this expense ` +
        `to the kobo.`,
      woRow[0]!.id);
    await tx.$executeRawUnsafe(
      `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
       VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'EXPENSE', $2::text, 'SEASON_BASIS_RESTATED',
               jsonb_build_object('amountNgn', $3::text),
               jsonb_build_object('amountNgn', $4::text, 'expenseRef', $5::text, 'source', 'fix-audit-items'),
               now())`,
      ACTOR, woRow[0]!.id, Number(woRow[0]!.amount).toFixed(2), newWriteOff.toFixed(2), woRow[0]!.ref);
  }, { isolationLevel: 'Serializable', timeout: 120_000, maxWait: 30_000 });

  console.log('\nAPPLIED: dispatch 20 corrected, 2 ETA dates restored, legacy transfer migrated, reset rows restated, WO re-amounted.');
  process.exit(0);
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
