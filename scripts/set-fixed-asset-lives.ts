/**
 * ============================================================================
 *  SET FIXED-ASSET USEFUL LIVES — the input depreciation needs
 *  ---------------------------------------------------------------------------
 *  All seven assets on the register carry `useful_life_months = NULL`, so the
 *  depreciation engine refuses to charge any of them (it will not invent a
 *  life). This sets a life per category and then the depreciation run can
 *  post.
 *
 *  The schedule below is the standard straight-line convention for this class
 *  of asset. It is an accounting-policy proposal, not a ledger fact — change a
 *  number here and re-run with --apply if the owner prefers a different life:
 *
 *      Buildings          600 months  (50 years)
 *      Plant & Equipment  240 months  (20 years)  — solar installation
 *      Other Equipment    120 months  (10 years)
 *      Furniture & Fittings 96 months (8 years)
 *      Intangible Assets  120 months  (10 years)
 *      Land               (no charge)  — indefinite life, never depreciated
 *
 *  Land is deliberately left NULL: an indefinite-life asset is not depreciated
 *  under IAS 16, and giving it a life would write a book value down that no
 *  accounting standard supports.
 *
 *  Each update writes an audit row (UPDATE_FIXED_ASSET_LIFE).
 *  IDEMPOTENT: an asset whose life already matches is skipped.
 *
 *    npx tsx scripts/set-fixed-asset-lives.ts --preview
 *    npx tsx scripts/set-fixed-asset-lives.ts --apply
 * ============================================================================
 */
import 'dotenv/config';

process.env.DB_SSL ??= 'require';
process.env.DB_POOL_MAX ??= '1';

const ACTOR = 'f24aaffa-ffef-4db2-8f6c-d994372dd106'; // Musaddiq Talle — DIRECTOR

/** category (lower-cased, trimmed) → useful life in months. Land omitted on purpose. */
const LIVES: Record<string, number> = {
  buildings: 600,
  'plant & equipment': 240,
  'other equipment': 240,
  'furniture & fittings': 96,
  'intangible assets': 120,
  'plant & machinery': 240,
  vehicles: 96,
};

interface Row {
  id: string;
  asset_code: string;
  asset_name: string;
  category: string | null;
  useful_life_months: number | null;
  acquisition_cost_ngn: string;
}

async function main() {
  const APPLY = process.argv.includes('--apply');
  const { db } = await import('../src/lib/db');
  const { recordAuditLog } = await import('../src/services/audit-service');

  const rows = await db.$queryRawUnsafe<Row[]>(
    `SELECT id, asset_code, asset_name, category, useful_life_months,
            acquisition_cost_ngn::text AS acquisition_cost_ngn
     FROM public.fixed_assets
     WHERE status <> 'DISPOSED'
     ORDER BY asset_code`,
  );

  console.log(`${APPLY ? 'APPLY' : 'PREVIEW'} — fixed-asset useful lives\n`);
  let toSet = 0;
  let skipped = 0;

  for (const r of rows) {
    const key = (r.category ?? '').trim().toLowerCase();
    const life = LIVES[key];
    const isLand = key === 'land';
    if (isLand) {
      console.log(`  SKIP  ${r.asset_code} ${r.asset_name} — land, indefinite life, not depreciated`);
      skipped += 1;
      continue;
    }
    if (life === undefined) {
      console.log(`  SKIP  ${r.asset_code} ${r.asset_name} — no life for category "${r.category ?? '(none)'}"`);
      skipped += 1;
      continue;
    }
    if (r.useful_life_months === life) {
      console.log(`  OK    ${r.asset_code} ${r.asset_name} — already ${life} months`);
      skipped += 1;
      continue;
    }
    console.log(`  SET   ${r.asset_code} ${r.asset_name} — ${r.useful_life_months ?? 'NULL'} → ${life} months (cost ₦${r.acquisition_cost_ngn})`);
    toSet += 1;
    if (APPLY) {
      await db.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(`SELECT id FROM public.fixed_assets WHERE id = $1::uuid FOR UPDATE`, r.id);
        await tx.$executeRawUnsafe(
          `UPDATE public.fixed_assets SET useful_life_months = $2, updated_at = now() WHERE id = $1::uuid`,
          r.id,
          life,
        );
        await recordAuditLog(tx, {
          actorId: ACTOR,
          actorRole: 'DIRECTOR',
          entityType: 'FIXED_ASSET',
          entityId: r.id,
          action: 'UPDATE_FIXED_ASSET_LIFE',
          before: { usefulLifeMonths: r.useful_life_months },
          after: { usefulLifeMonths: life, basis: 'straight-line policy schedule' },
        });
      });
    }
  }

  console.log(`\n${APPLY ? 'Updated' : 'Would update'} ${toSet} · skipped ${skipped}`);
  if (!APPLY) console.log('Re-run with --apply to write these lives.');

  const { default: processExit } = { default: process.exit };
  processExit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
