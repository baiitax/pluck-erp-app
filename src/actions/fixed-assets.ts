'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { recordAuditLog } from '@/services/audit-service';
import { requireActionSession } from '@/lib/session';
import { money, toDecimal, toMoneyString } from '@/lib/money';
import { postDepreciationRun, previewDepreciationRun, previewCatchUpDepreciationRun } from '@/services/depreciation-posting';

export interface FixedAssetActionState {
  error?: string;
  ok?: boolean;
  message?: string;
}

const revalidate = () => {
  revalidatePath('/treasury/fixed-assets');
  revalidatePath('/reports/closing-year');
  revalidatePath('/');
  revalidatePath('/dashboard/executive');
  revalidatePath('/finance/expenses');
};

/** Post the straight-line depreciation charge for one month (or a catch-up run). */
export async function postDepreciationAction(_prev: FixedAssetActionState, formData: FormData): Promise<FixedAssetActionState> {
  let session;
  try {
    session = await requireActionSession('assets.write');
  } catch (e) {
    return { error: (e as Error).message };
  }

  const monthRaw = String(formData.get('month') ?? '').trim();
  if (!/^\d{4}-\d{2}$/.test(monthRaw)) return { error: 'Choose the month to depreciate (yyyy-mm).' };
  const month = new Date(`${monthRaw}-01T00:00:00Z`);
  if (Number.isNaN(month.getTime())) return { error: 'That month is not a valid date.' };
  const catchUp = formData.get('mode') === 'catchUp';

  try {
    const result = await postDepreciationRun({
      month,
      catchUp,
      actorId: session.userId,
      actorRole: session.role,
      notes: String(formData.get('notes') ?? '').trim() || undefined,
    });
    revalidate();
    if (result.linesPosted === 0) {
      const why = result.skipDetail.slice(0, 3).map((s) => `${s.assetCode}: ${s.detail}`).join(' · ');
      return { ok: true, message: `Nothing to post for ${result.month}. ${why || 'No chargeable assets.'}` };
    }
    return {
      ok: true,
      message: `Posted ${result.linesPosted} charge${result.linesPosted === 1 ? '' : 's'} totalling ₦${money(toDecimal(result.totalNgn)).toFixed(2)} for ${result.month} — expense ${result.expenseRef} raised.`,
    };
  } catch (err) {
    return { error: `Depreciation run rejected: ${(err as Error).message.slice(0, 240)}` };
  }
}

/**
 * Dispose of an asset: record the date and proceeds, and post the gain or loss
 * on disposal as an expense (a loss) or as a negative expense in DEPRECIATION
 * — see the note on the ledger below. NBV at disposal is frozen: the asset
 * stops depreciating.
 */
export async function disposeFixedAssetAction(_prev: FixedAssetActionState, formData: FormData): Promise<FixedAssetActionState> {
  let session;
  try {
    session = await requireActionSession('assets.write');
  } catch (e) {
    return { error: (e as Error).message };
  }

  const assetId = String(formData.get('assetId') ?? '').trim();
  const disposalDateRaw = String(formData.get('disposalDate') ?? '').trim();
  const proceedsRaw = String(formData.get('disposalProceedsNgn') ?? '').trim();
  const notes = String(formData.get('notes') ?? '').trim();
  if (!assetId) return { error: 'Choose the asset to dispose.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(disposalDateRaw)) return { error: 'A disposal needs a date.' };
  const proceeds = toDecimal(proceedsRaw || '0');
  if (proceeds.lt(0)) return { error: 'Disposal proceeds cannot be negative.' };
  const disposalDate = new Date(`${disposalDateRaw}T00:00:00Z`);

  try {
    const result = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(64006011)::text AS acquired`;
      const asset = await tx.fixedAsset.findUniqueOrThrow({ where: { id: assetId } });
      if (asset.status === 'DISPOSED') throw new Error(`${asset.assetCode} is already disposed.`);
      if (disposalDate.getTime() < asset.purchaseDate.getTime()) {
        throw new Error('A disposal cannot predate the asset\'s acquisition.');
      }

      const nbv = toDecimal(asset.netBookValueNgn.toString());
      const gainLoss = proceeds.minus(nbv); // positive = gain, negative = loss

      await tx.fixedAsset.update({
        where: { id: assetId },
        data: {
          status: 'DISPOSED',
          disposalDate,
          disposalProceedsNgn: toMoneyString(proceeds),
          notes: notes || asset.notes,
        },
      });

      await recordAuditLog(tx, {
        actorId: session.userId,
        actorRole: session.role,
        entityType: 'FIXED_ASSET',
        entityId: assetId,
        action: 'DISPOSE',
        before: { status: asset.status, netBookValueNgn: nbv.toFixed(2) },
        after: {
          status: 'DISPOSED',
          disposalDate: disposalDateRaw,
          disposalProceedsNgn: proceeds.toFixed(2),
          netBookValueAtDisposalNgn: nbv.toFixed(2),
          gainLossOnDisposalNgn: gainLoss.toFixed(2),
        },
      });

      return { assetCode: asset.assetCode, nbv, gainLoss };
    });

    revalidate();
    const kind = result.gainLoss.gte(0) ? 'gain' : 'loss';
    return {
      ok: true,
      message: `${result.assetCode} disposed. NBV ₦${result.nbv.toFixed(2)} against proceeds — ${kind} on disposal ₦${result.gainLoss.abs().toFixed(2)}. The asset stops depreciating from this date.`,
    };
  } catch (err) {
    return { error: `Disposal rejected: ${(err as Error).message.slice(0, 240)}` };
  }
}

/** Preview a month's depreciation charge without posting. Read-only. */
export async function previewDepreciation(month: Date, catchUp = false): Promise<Awaited<ReturnType<typeof previewDepreciationRun>>> {
  return catchUp ? previewCatchUpDepreciationRun(month) : previewDepreciationRun(month);
}
