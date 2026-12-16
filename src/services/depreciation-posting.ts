/**
 * ============================================================================
 *  DEPRECIATION POSTING — the write half of the fixed-asset depreciation run
 *  ---------------------------------------------------------------------------
 *  `depreciation-engine.ts` computes the charge; this module posts it. A run is
 *  one transaction:
 *
 *    1. lock the assets (FOR UPDATE) so two runs cannot double-charge;
 *    2. write one `fixed_asset_depreciations` row per asset per month;
 *    3. raise `fixed_assets.accumulated_depreciation_ngn` and recompute
 *       `net_book_value_ngn` (the CHECK enforces cost − accum − impairment ≥ 0);
 *    4. flip an asset to FULLY_DEPRECIATED when its NBV reaches the floor;
 *    5. raise ONE expense row under the DEPRECIATION bucket — approved, dated
 *       the last day of the month — so the charge lands on the P&L; and
 *    6. write an audit row per asset (FIXED_ASSET_DEPRECIATION) and one for the
 *       expense (CREATE).
 *
 *  Nothing is derived and not posted: if the run did not write a ledger row and
 *  an expense, the register did not change.
 * ============================================================================
 */

import { db } from '@/lib/db';
import { Decimal, money, toDecimal } from '@/lib/money';
import { recordAuditLog } from '@/services/audit-service';
import type { Role } from '@/lib/rbac';
import {
  planCatchUpDepreciationRun,
  planDepreciationRun,
  monthStart,
  monthKey,
  type DepreciableAsset,
  type DepreciationRunResult,
} from './depreciation-engine';

export interface DepreciationPostResult {
  month: string;
  linesPosted: number;
  skipped: number;
  totalNgn: string;
  expenseRef: string | null;
  expenseId: string | null;
  perAsset: Array<{ assetCode: string; assetName: string; amountNgn: string; netBookValueAfterNgn: string }>;
  skipDetail: Array<{ assetCode: string; reason: string; detail: string }>;
}

interface AssetRow {
  id: string;
  asset_code: string;
  asset_name: string;
  purchase_date: Date | string;
  acquisition_cost_ngn: string;
  accumulated_depreciation_ngn: string;
  impairment_ngn: string;
  net_book_value_ngn: string;
  useful_life_months: number | null;
  status: string;
  disposal_date: Date | string | null;
}

const asDay = (v: Date | string): Date =>
  v instanceof Date
    ? new Date(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()))
    : new Date(`${String(v).slice(0, 10)}T00:00:00Z`);

function toAsset(row: AssetRow): DepreciableAsset {
  return {
    id: row.id,
    assetCode: row.asset_code,
    assetName: row.asset_name,
    purchaseDate: asDay(row.purchase_date),
    acquisitionCostNgn: row.acquisition_cost_ngn,
    accumulatedDepreciationNgn: row.accumulated_depreciation_ngn,
    impairmentNgn: row.impairment_ngn,
    netBookValueNgn: row.net_book_value_ngn,
    usefulLifeMonths: row.useful_life_months,
    status: row.status,
    disposalDate: row.disposal_date ? asDay(row.disposal_date) : null,
  };
}

/** Which asset ids already carry a charge for a given month. */
async function postedAssetIds(month: Date): Promise<Set<string>> {
  const rows = await db.$queryRawUnsafe<Array<{ fixed_asset_id: string }>>(
    `SELECT fixed_asset_id FROM public.fixed_asset_depreciations WHERE period_month = $1::date`,
    monthStart(month),
  );
  return new Set(rows.map((r) => r.fixed_asset_id));
}

/** Preview a single-month run without writing anything. */
export async function previewDepreciationRun(month: Date): Promise<DepreciationRunResult> {
  const rows = await db.$queryRawUnsafe<AssetRow[]>(
    `SELECT id, asset_code, asset_name, purchase_date,
            acquisition_cost_ngn::text AS acquisition_cost_ngn,
            accumulated_depreciation_ngn::text AS accumulated_depreciation_ngn,
            impairment_ngn::text AS impairment_ngn,
            net_book_value_ngn::text AS net_book_value_ngn,
            useful_life_months, status::text AS status, disposal_date
     FROM public.fixed_assets
     WHERE status IN ('ACTIVE','IMPAIRED','FULLY_DEPRECIATED')
     ORDER BY asset_code`,
  );
  return planDepreciationRun(rows.map(toAsset), month, await postedAssetIds(month));
}

/** Preview a catch-up run (every unposted month through `throughMonth`). */
export async function previewCatchUpDepreciationRun(throughMonth: Date): Promise<DepreciationRunResult> {
  const rows = await db.$queryRawUnsafe<AssetRow[]>(
    `SELECT id, asset_code, asset_name, purchase_date,
            acquisition_cost_ngn::text AS acquisition_cost_ngn,
            accumulated_depreciation_ngn::text AS accumulated_depreciation_ngn,
            impairment_ngn::text AS impairment_ngn,
            net_book_value_ngn::text AS net_book_value_ngn,
            useful_life_months, status::text AS status, disposal_date
     FROM public.fixed_assets
     WHERE status IN ('ACTIVE','IMPAIRED','FULLY_DEPRECIATED')
     ORDER BY asset_code`,
  );
  const anyPosted = await db.$queryRawUnsafe<Array<{ fixed_asset_id: string }>>(
    `SELECT DISTINCT fixed_asset_id FROM public.fixed_asset_depreciations`,
  );
  return planCatchUpDepreciationRun(rows.map(toAsset), throughMonth, new Set(anyPosted.map((r) => r.fixed_asset_id)));
}

/**
 * Post the run. `catchUp` posts every unposted month from each asset's
 * acquisition month through `month`; otherwise only `month` is charged.
 *
 * The whole run is one transaction: either every asset's charge, the expense
 * and the audit rows commit together, or none of them do.
 */
export async function postDepreciationRun(input: {
  month: Date;
  catchUp?: boolean;
  actorId: string;
  actorRole: Role;
  notes?: string;
}): Promise<DepreciationPostResult> {
  const target = monthStart(input.month);
  const key = monthKey(target);
  const lastDayOfMonth = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0));

  return db.$transaction(async (tx) => {
    // Serialise runs: a transaction-scoped advisory lock plus row locks.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(64006010)::text AS acquired`;
    const rows = await tx.$queryRawUnsafe<AssetRow[]>(
      `SELECT id, asset_code, asset_name, purchase_date,
              acquisition_cost_ngn::text AS acquisition_cost_ngn,
              accumulated_depreciation_ngn::text AS accumulated_depreciation_ngn,
              impairment_ngn::text AS impairment_ngn,
              net_book_value_ngn::text AS net_book_value_ngn,
              useful_life_months, status::text AS status, disposal_date
       FROM public.fixed_assets
       WHERE status IN ('ACTIVE','IMPAIRED','FULLY_DEPRECIATED')
       ORDER BY asset_code
       FOR UPDATE`,
    );
    const assets = rows.map(toAsset);

    // Re-read "already posted" INSIDE the transaction, after the lock: a second
    // run that waited would otherwise replan against a stale picture.
    const posted = input.catchUp
      ? new Set(
          (
            await tx.$queryRawUnsafe<Array<{ fixed_asset_id: string }>>(
              `SELECT DISTINCT fixed_asset_id FROM public.fixed_asset_depreciations`,
            )
          ).map((r) => r.fixed_asset_id),
        )
      : new Set(
          (
            await tx.$queryRawUnsafe<Array<{ fixed_asset_id: string }>>(
              `SELECT fixed_asset_id FROM public.fixed_asset_depreciations WHERE period_month = $1::date`,
              target,
            )
          ).map((r) => r.fixed_asset_id),
        );

    const plan = input.catchUp
      ? planCatchUpDepreciationRun(assets, target, posted)
      : planDepreciationRun(assets, target, posted);

    if (plan.lines.length === 0) {
      return {
        month: key,
        linesPosted: 0,
        skipped: plan.skipped.length,
        totalNgn: '0.00',
        expenseRef: null,
        expenseId: null,
        perAsset: [],
        skipDetail: plan.skipped.map((s) => ({ assetCode: s.assetCode, reason: s.reason, detail: s.detail })),
      };
    }

    // One expense row for the whole charge, dated the last day of the month.
    const category = await tx.expenseCategory.findFirst({ where: { costBucket: 'DEPRECIATION' } });
    if (!category) {
      throw new Error('No DEPRECIATION expense category exists. Apply migration 0010 first.');
    }
    const expenseCount = await tx.expense.count();
    const expenseRef = `DEP-${target.getUTCFullYear()}-${String(target.getUTCMonth() + 1).padStart(2, '0')}-${String(expenseCount + 1).padStart(4, '0')}`;
    const total = toDecimal(plan.totalNgn);

    const expense = await tx.expense.create({
      data: {
        expenseRef,
        categoryId: category.id,
        costBucket: 'DEPRECIATION',
        description: input.catchUp
          ? `Fixed-asset depreciation — catch-up run through ${key}`
          : `Fixed-asset depreciation — ${key}`,
        amountNgn: money(total).toFixed(2),
        expenseDate: lastDayOfMonth,
        vendorName: null,
        status: 'APPROVED',
        approvedById: input.actorId,
        approvedAt: new Date(),
        expenseById: input.actorId,
        notes: input.notes ?? null,
      },
    });
    await recordAuditLog(tx, {
      actorId: input.actorId,
      actorRole: input.actorRole,
      entityType: 'EXPENSE',
      entityId: expense.id,
      action: 'CREATE',
      after: {
        expenseRef,
        costBucket: 'DEPRECIATION',
        amountNgn: money(total).toFixed(2),
        expenseDate: lastDayOfMonth.toISOString().slice(0, 10),
        source: 'depreciation-run',
        month: key,
        catchUp: Boolean(input.catchUp),
      },
    });

    // Group the lines by asset so one asset touching several months is written
    // and audited once per month but updated to its FINAL balance once.
    const linesByAsset = new Map<string, typeof plan.lines>();
    for (const line of plan.lines) {
      const list = linesByAsset.get(line.assetId) ?? [];
      list.push(line);
      linesByAsset.set(line.assetId, list);
    }

    const perAsset: DepreciationPostResult['perAsset'] = [];
    for (const [assetId, lines] of linesByAsset) {
      const asset = assets.find((a) => a.id === assetId);
      if (!asset) continue;

      for (const line of lines) {
        const [y, m] = line.month.split('-').map(Number);
        const periodMonth = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, 1));
        await tx.fixedAssetDepreciation.create({
          data: {
            fixedAssetId: assetId,
            periodMonth,
            amountNgn: line.amountNgn,
            accumulatedAfterNgn: line.accumulatedAfterNgn,
            netBookValueAfterNgn: line.netBookValueAfterNgn,
            method: 'STRAIGHT_LINE',
            expenseId: expense.id,
            notes: input.notes ?? null,
            postedById: input.actorId,
          },
        });
        await recordAuditLog(tx, {
          actorId: input.actorId,
          actorRole: input.actorRole,
          entityType: 'FIXED_ASSET',
          entityId: assetId,
          action: 'DEPRECIATE',
          before: { accumulatedDepreciationNgn: asset.accumulatedDepreciationNgn, netBookValueNgn: asset.netBookValueNgn },
          after: {
            periodMonth: line.month,
            amountNgn: line.amountNgn,
            accumulatedAfterNgn: line.accumulatedAfterNgn,
            netBookValueAfterNgn: line.netBookValueAfterNgn,
            expenseRef,
          },
        });
      }

      const last = lines[lines.length - 1]!;
      const nbv = toDecimal(last.netBookValueAfterNgn);
      // At the depreciable floor the asset is fully depreciated — say so on the
      // register rather than leaving it ACTIVE with nothing left to charge.
      const nextStatus = nbv.lte(toDecimal(asset.impairmentNgn)) ? 'FULLY_DEPRECIATED' : asset.status;
      await tx.fixedAsset.update({
        where: { id: assetId },
        data: {
          accumulatedDepreciationNgn: last.accumulatedAfterNgn,
          netBookValueNgn: last.netBookValueAfterNgn,
          ...(nextStatus !== asset.status ? { status: nextStatus as never } : {}),
        },
      });
      perAsset.push({
        assetCode: asset.assetCode,
        assetName: asset.assetName,
        amountNgn: money(lines.reduce((a, l) => a.plus(toDecimal(l.amountNgn)), new Decimal(0))).toFixed(2),
        netBookValueAfterNgn: last.netBookValueAfterNgn,
      });
    }

    return {
      month: key,
      linesPosted: plan.lines.length,
      skipped: plan.skipped.length,
      totalNgn: money(total).toFixed(2),
      expenseRef,
      expenseId: expense.id,
      perAsset,
      skipDetail: plan.skipped.map((s) => ({ assetCode: s.assetCode, reason: s.reason, detail: s.detail })),
    };
  }, { timeout: 120_000, maxWait: 30_000 });
}
