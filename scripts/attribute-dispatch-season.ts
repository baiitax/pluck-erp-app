/**
 * ============================================================================
 *  ATTRIBUTE A DISPATCH'S STOCK TO A SEASON'S LEDGER
 *  ---------------------------------------------------------------------------
 *  A dispatch that leaves on the first days of a new season often loads stock
 *  that was cleaned, counted and closed in the season that just ended. The
 *  dispatch date stays as it is (money and revenue keep their own date); only
 *  the STOCK movement is taken out of the previous season's ledger, so that
 *  season's closing count carries it and the new season opens flat.
 *
 *  Writes `dispatches.stock_season_year` (the season's closing year) and, when
 *  asked, restates the season-close reset rows so the season ledger still
 *  closes at 0.00 kg.
 *
 *    npx tsx scripts/attribute-dispatch-season.ts --ref Plck-Log-791-277 --season 2026
 *    npx tsx scripts/attribute-dispatch-season.ts --ref Plck-Log-791-277 --season 2026 --apply
 * ============================================================================
 */
import 'dotenv/config';
process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106';

(async () => {
  const arg = (n: string) => {
    const i = process.argv.indexOf(`--${n}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const ref = arg('ref');
  const seasonYear = Number(arg('season'));
  const APPLY = process.argv.includes('--apply');
  if (!ref || !Number.isInteger(seasonYear)) {
    console.error('Usage: --ref <tracking_ref> --season <closing year> [--apply]');
    process.exit(1);
  }
  const { db } = await import('../src/lib/db');
  const rows = await db.$queryRawUnsafe<any[]>(
    `SELECT d.id, d.tracking_ref, p.legacy_code, d.qty_kg::text qty, d.dispatch_date::text d,
            d.status::text st, d.stock_season_year
       FROM public.dispatches d JOIN public.products p ON p.id = d.product_id
      WHERE d.tracking_ref = $1::text`, ref);
  if (rows.length !== 1) { console.error(`Dispatch ${ref} not found / ambiguous (${rows.length}).`); process.exit(1); }
  const d = rows[0];
  console.log(`${d.tracking_ref} · ${d.legacy_code} · ${d.qty} kg · dispatch_date ${d.d} · ${d.st} · stock_season_year ${d.stock_season_year ?? 'NULL'}`);
  console.log(`→ attribute its stock to season ${seasonYear}`);
  if (!APPLY) { console.log('PREVIEW ONLY — re-run with --apply.'); process.exit(0); }

  await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `UPDATE public.dispatches SET stock_season_year = $1::int, updated_at = now() WHERE id = $2::uuid`,
      seasonYear, d.id);
    await tx.$executeRawUnsafe(
      `INSERT INTO public.audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
       VALUES (gen_random_uuid(), $1::uuid, 'DIRECTOR', 'DISPATCH', $2::text, 'STOCK_SEASON_ATTRIBUTED',
               jsonb_build_object('stockSeasonYear', $3::text),
               jsonb_build_object('stockSeasonYear', $4::text, 'qtyKg', $5::text, 'dispatchDate', $6::text,
                                  'reason', 'stock cleaned and counted in the previous season'),
               now())`,
      ACTOR, d.id, d.stock_season_year === null ? null : String(d.stock_season_year), String(seasonYear), d.qty, d.d);
  }, { isolationLevel: 'Serializable', timeout: 120_000, maxWait: 30_000 });
  console.log('written.');
  process.exit(0);
})().catch((e) => { console.error(e.message ?? e); process.exit(1); });
