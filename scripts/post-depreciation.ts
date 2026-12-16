/**
 * ============================================================================
 *  POST FIXED-ASSET DEPRECIATION — preview, then apply
 *  ---------------------------------------------------------------------------
 *  The register carried zero accumulated depreciation and no useful lives, so
 *  book net assets overstated the position by the depreciation never charged.
 *  `set-fixed-asset-lives.ts` sets the lives; this posts the charge.
 *
 *  Two modes:
 *
 *      --month yyyy-mm     one month only
 *      --catch-up          every unposted month from each asset's acquisition
 *                          month through --month, one ledger row per asset per
 *                          month so the history is auditable
 *
 *  A run writes, in ONE transaction:
 *    • one fixed_asset_depreciations row per asset per month,
 *    • the asset's accumulated_depreciation_ngn and net_book_value_ngn,
 *    • one APPROVED expense under the DEPRECIATION bucket (so the charge lands
 *      on the P&L as its own non-cash line), and
 *    • an audit row per asset per month (FIXED_ASSET / DEPRECIATE) plus one
 *      for the expense.
 *
 *  IDEMPOTENT: a month already posted for an asset is skipped, never doubled.
 *
 *    npx tsx scripts/post-depreciation.ts --month 2026-10 --preview
 *    npx tsx scripts/post-depreciation.ts --catch-up --month 2026-10 --apply
 * ============================================================================
 */
import 'dotenv/config';

process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106'; // Musaddiq Talle — DIRECTOR

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const APPLY = process.argv.includes('--apply');
  const CATCH_UP = process.argv.includes('--catch-up');
  const monthRaw = arg('--month');
  if (!monthRaw || !/^\d{4}-\d{2}$/.test(monthRaw)) {
    console.error('Usage: --month yyyy-mm [--catch-up] [--preview|--apply]');
    process.exit(1);
  }
  const month = new Date(`${monthRaw}-01T00:00:00Z`);

  const { previewDepreciationRun, previewCatchUpDepreciationRun, postDepreciationRun } = await import(
    '../src/services/depreciation-posting'
  );

  console.log(`${APPLY ? 'APPLY' : 'PREVIEW'} — fixed-asset depreciation through ${monthRaw}${CATCH_UP ? ' (catch-up)' : ''}\n`);

  const plan = CATCH_UP ? await previewCatchUpDepreciationRun(month) : await previewDepreciationRun(month);

  if (plan.lines.length === 0) {
    console.log('Nothing to post.');
    for (const s of plan.skipped) console.log(`  SKIP  ${s.assetCode} — ${s.reason}: ${s.detail}`);
    process.exit(0);
  }

  // Group by asset for a readable preview.
  const byAsset = new Map<string, { name: string; months: number; total: number; lastNbv: string }>();
  for (const l of plan.lines) {
    const acc = byAsset.get(l.assetCode) ?? { name: l.assetName, months: 0, total: 0, lastNbv: l.netBookValueAfterNgn };
    acc.months += 1;
    acc.total += Number(l.amountNgn);
    acc.lastNbv = l.netBookValueAfterNgn;
    byAsset.set(l.assetCode, acc);
  }
  for (const [code, a] of byAsset) {
    console.log(`  ${code} ${a.name} — ${a.months} month${a.months === 1 ? '' : 's'}, ₦${a.total.toFixed(2)}, NBV after ₦${a.lastNbv}`);
  }
  console.log(`\n${plan.lines.length} charge lines · total ₦${plan.totalNgn}`);
  for (const s of plan.skipped) console.log(`  SKIP  ${s.assetCode} — ${s.reason}: ${s.detail}`);

  if (!APPLY) {
    console.log('\nRe-run with --apply to post.');
    process.exit(0);
  }

  const result = await postDepreciationRun({
    month,
    catchUp: CATCH_UP,
    actorId: ACTOR,
    actorRole: 'DIRECTOR',
    notes: CATCH_UP ? 'Catch-up depreciation run on the fixed-asset register' : `Depreciation run ${monthRaw}`,
  });

  console.log(`\nPOSTED ${result.linesPosted} lines · ₦${result.totalNgn} · expense ${result.expenseRef}`);
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
