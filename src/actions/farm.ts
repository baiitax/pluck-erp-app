'use server';

import { revalidatePath } from 'next/cache';

import { db } from '@/lib/db';
import { requireActionSession } from '@/lib/session';
import { can, type Role } from '@/lib/rbac';
import { describeActionError } from '@/lib/action-error-text';
import { allocateRef } from '@/lib/ref-sequence';
import { readJustification } from '@/lib/dual-control';
import {
  assertFarmSiteAccess,
  assertFlockAccess,
  assertInputItemAccess,
  assertInputTxAccess,
  assertMillingRunAccess,
  assertPenLogAccess,
} from '@/lib/farm-action-scope';
import {
  approveDailyFlockLog,
  approveEggCollection,
  approveFarmInputTransaction,
  approveFarmSaleOrder,
  approveFlockIntake,
  completeVaccination,
  createDailyFlockLog,
  createEggCollection,
  createFarmInputTransaction,
  createFarmSaleOrder,
  approveFeedMillingRun,
  createFeedMillingRun,
  createFlockBatch,
  postMonthlyLayerAmortization,
  rejectFeedMillingRun,
  transferFlockToPointOfLay,
} from '@/services/poultry-mutations';
import { reclassifyUnassignedFarmExpenses } from '@/services/farm-expense-reclass';

export interface FarmActionState {
  error?: string;
  ok?: boolean;
  message?: string;
}

/**
 * Wrap a farm action: assert the permission before the mutation runs.
 * `revalidate` is the list of paths this action is responsible for refreshing
 * — it is revalidated on success by the caller's own `revalidatePath` calls,
 * and is accepted here only so the declaration sits next to the permission.
 */
async function guard(permission: 'farm.capture' | 'farm.approve', revalidate: string[]): Promise<{ userId: string; role: Role } | FarmActionState> {
  let session;
  try {
    session = await requireActionSession(permission);
  } catch (e) {
    return { error: describeActionError(e) };
  }
  void revalidate;
  return { userId: session.userId, role: session.role };
}

function isState(v: unknown): v is FarmActionState {
  return typeof v === 'object' && v !== null && 'error' in (v as object);
}

// ---------------------------------------------------------------------------
//  Flock batches
// ---------------------------------------------------------------------------

export async function createFlockBatchAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.capture', ['/farm/flocks']);
  if (isState(actor)) return actor;
  const initialBirdCount = Number(formData.get('initialBirdCount') ?? 0);
  if (!Number.isInteger(initialBirdCount) || initialBirdCount <= 0) return { error: 'Initial bird count must be a positive whole number.' };
  try {
    await assertFarmSiteAccess(actor, String(formData.get('farmSiteId') ?? '') || null);
    await createFlockBatch(
      {
        farmSiteId: String(formData.get('farmSiteId') ?? ''),
        poultryHouseId: String(formData.get('poultryHouseId') ?? ''),
        flockType: String(formData.get('flockType') ?? 'LAYER') as 'LAYER' | 'PULLET' | 'BROILER' | 'COCKEREL' | 'BREEDER',
        breedName: String(formData.get('breedName') ?? ''),
        intakeDate: String(formData.get('intakeDate') ?? ''),
        initialBirdCount,
        unitAcquisitionCostNgn: String(formData.get('unitAcquisitionCostNgn') ?? '0'),
        residualValuePerBirdNgn: String(formData.get('residualValuePerBirdNgn') ?? '1500'),
        expectedLayingMonths: formData.get('expectedLayingMonths') ? Number(formData.get('expectedLayingMonths')) : null,
        dailyNormalMortalityCapPct: String(formData.get('dailyNormalMortalityCapPct') ?? '0.50'),
        notes: String(formData.get('notes') ?? '') || null,
      },
      actor,
    );
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
  revalidatePath('/farm/flocks');
  revalidatePath('/farm');
  return { ok: true, message: 'Flock batch created and sent for CFO capitalisation.' };
}

export async function approveFlockIntakeAction(formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.approve', ['/farm/flocks']);
  if (isState(actor)) return actor;
  const id = String(formData.get('id') ?? '');
  if (!id) return { error: 'Missing flock batch.' };
  try {
    await assertFlockAccess(actor, id);
    await approveFlockIntake({ flockBatchId: id, justification: readJustification(formData) }, actor);
  } catch (e) {
    return { error: describeActionError(e) };
  }
  revalidatePath('/farm/flocks');
  revalidatePath('/finance/farm-house');
  return { ok: true, message: 'Flock capitalised (Dr 1550 / Cr 2110).' };
}

export async function transferToPointOfLayAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.approve', ['/farm/flocks']);
  if (isState(actor)) return actor;
  const id = String(formData.get('flockBatchId') ?? '');
  if (!id) return { error: 'Missing flock batch.' };
  try {
    await assertFlockAccess(actor, id);
    await transferFlockToPointOfLay(
      {
        flockBatchId: id,
        pointOfLayDate: String(formData.get('pointOfLayDate') ?? ''),
        expectedLayingMonths: Number(formData.get('expectedLayingMonths') ?? 12),
      },
      actor,
    );
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
  revalidatePath('/farm/flocks');
  return { ok: true, message: 'Flock moved to point of lay (1550 → 1560).' };
}

// ---------------------------------------------------------------------------
//  Daily pen log
// ---------------------------------------------------------------------------

export async function createDailyLogAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.capture', ['/farm/daily-logs']);
  if (isState(actor)) return actor;
  try {
    await assertFlockAccess(actor, String(formData.get('flockBatchId') ?? '') || null);
    const result = await createDailyFlockLog(
      {
        flockBatchId: String(formData.get('flockBatchId') ?? ''),
        poultryHouseId: String(formData.get('poultryHouseId') ?? ''),
        logDate: String(formData.get('logDate') ?? ''),
        openingBirds: Number(formData.get('openingBirds') ?? 0),
        mortalityCount: Number(formData.get('mortalityCount') ?? 0),
        culledCount: Number(formData.get('culledCount') ?? 0),
        mortalityCause: String(formData.get('mortalityCause') ?? '') || null,
        feedItemId: String(formData.get('feedItemId') ?? '') || null,
        feedConsumedKg: String(formData.get('feedConsumedKg') ?? '0'),
        feedCostNgn: String(formData.get('feedCostNgn') ?? '0'),
        waterConsumedLiters: String(formData.get('waterConsumedLiters') ?? '0'),
        avgSampleWeightGrams: String(formData.get('avgSampleWeightGrams') ?? '') || null,
        medicationItemId: String(formData.get('medicationItemId') ?? '') || null,
        medicationQtyUsed: String(formData.get('medicationQtyUsed') ?? '0'),
        medicationCostNgn: String(formData.get('medicationCostNgn') ?? '0'),
        notes: String(formData.get('notes') ?? '') || null,
      },
      actor,
    );
    revalidatePath('/farm/daily-logs');
    revalidatePath('/farm');
    return {
      ok: true,
      message: result.assessment.isAbnormalMortality
        ? `Pen log submitted. ABNORMAL mortality flagged — ₦${result.writeOffNgn} written off to 5140 and escalated to the CFO.`
        : 'Pen log submitted for approval.',
    };
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
}

export async function approveDailyLogAction(formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.approve', ['/farm/daily-logs']);
  if (isState(actor)) return actor;
  const id = String(formData.get('id') ?? '');
  if (!id) return { error: 'Missing pen log.' };
  try {
    await assertPenLogAccess(actor, id);
    await approveDailyFlockLog({ logId: id, justification: readJustification(formData) }, actor);
  } catch (e) {
    return { error: describeActionError(e) };
  }
  revalidatePath('/farm/daily-logs');
  revalidatePath('/finance/farm-house');
  return { ok: true, message: 'Pen log approved and posted.' };
}

// ---------------------------------------------------------------------------
//  Egg collections
// ---------------------------------------------------------------------------

export async function createEggCollectionAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.capture', ['/farm/eggs']);
  if (isState(actor)) return actor;

  // Eggs are canonical individuals. The shift totals and the grade breakdown
  // must both equal the day's total, checked here so a crafted POST gets a
  // readable message rather than the driver's CHECK-constraint error.
  const morning = Math.trunc(Number(formData.get('morningEggs') ?? 0));
  const midday = Math.trunc(Number(formData.get('middayEggs') ?? 0));
  const evening = Math.trunc(Number(formData.get('eveningEggs') ?? 0));
  const jumboLargeEggs = Math.trunc(Number(formData.get('jumboLargeEggs') ?? 0));
  const mediumEggs = Math.trunc(Number(formData.get('mediumEggs') ?? 0));
  const smallPulletEggs = Math.trunc(Number(formData.get('smallPulletEggs') ?? 0));
  const crackedEggs = Math.trunc(Number(formData.get('crackedEggs') ?? 0));
  const brokenSpoiledEggs = Math.trunc(Number(formData.get('brokenSpoiledEggs') ?? 0));
  const total = morning + midday + evening;
  if (total <= 0) return { error: 'Enter the eggs collected in at least one shift.' };
  if (brokenSpoiledEggs > total) return { error: 'Broken/spoiled eggs cannot exceed the total collected.' };
  const gradeSum = jumboLargeEggs + mediumEggs + smallPulletEggs + crackedEggs + brokenSpoiledEggs;
  if (gradeSum !== total) {
    return { error: `Grades must sum to the total collected: graded ${gradeSum.toLocaleString()} of ${total.toLocaleString()} eggs.` };
  }

  try {
    await assertFarmSiteAccess(actor, String(formData.get('farmSiteId') ?? '') || null);
    await assertFlockAccess(actor, String(formData.get('flockBatchId') ?? '') || null);
    await createEggCollection(
      {
        flockBatchId: String(formData.get('flockBatchId') ?? ''),
        farmSiteId: String(formData.get('farmSiteId') ?? ''),
        collectionDate: String(formData.get('collectionDate') ?? ''),
        openingLiveHens: Math.trunc(Number(formData.get('openingLiveHens') ?? 0)),
        morningEggs: morning,
        middayEggs: midday,
        eveningEggs: evening,
        jumboLargeEggs,
        mediumEggs,
        smallPulletEggs,
        crackedEggs,
        brokenSpoiledEggs,
        dailyLayingCostNgn: String(formData.get('dailyLayingCostNgn') ?? '0'),
        notes: String(formData.get('notes') ?? '') || null,
      },
      actor,
    );
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
  revalidatePath('/farm/eggs');
  revalidatePath('/farm');
  return { ok: true, message: 'Egg collection recorded.' };
}

export async function approveEggCollectionAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.approve', ['/farm/eggs']);
  if (isState(actor)) return actor;
  const id = String(formData.get('id') ?? '');
  if (!id) return { error: 'Missing collection.' };
  try {
    const target = await db.dailyEggCollection.findUnique({ where: { id }, select: { farmSiteId: true } });
    await assertFarmSiteAccess(actor, target?.farmSiteId ?? null);
    const result = await approveEggCollection(
      { collectionId: id, dailyLayingCostNgn: String(formData.get('dailyLayingCostNgn') ?? ''), justification: readJustification(formData) },
      actor,
    );
    revalidatePath('/farm/eggs');
    return { ok: true, message: `Approved. ₦${result.transfer.totalTransferredNgn.toFixed(2)} transferred to egg room at ₦${result.transfer.unitCostPerEggNgn.toFixed(4)}/egg.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ---------------------------------------------------------------------------
//  Farm inputs & sales
// ---------------------------------------------------------------------------

export async function createInputTxAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.capture', ['/farm/feed-vet']);
  if (isState(actor)) return actor;
  try {
    await assertInputItemAccess(actor, String(formData.get('itemId') ?? '') || null);
    await createFarmInputTransaction(
      {
        itemId: String(formData.get('itemId') ?? ''),
        txType: String(formData.get('txType') ?? 'PURCHASE_RECEIPT') as 'PURCHASE_RECEIPT' | 'MILLING_INGREDIENT_ISSUE' | 'MILLING_FEED_OUTPUT' | 'FLOCK_CONSUMPTION' | 'RECONCILIATION_ADJUSTMENT' | 'SPOILAGE_WRITEOFF',
        txDate: String(formData.get('txDate') ?? ''),
        qtyDelta: String(formData.get('qtyDelta') ?? '0'),
        unitCostNgn: String(formData.get('unitCostNgn') ?? '0'),
        supplierId: String(formData.get('supplierId') ?? '') || null,
        batchLotNo: String(formData.get('batchLotNo') ?? '') || null,
        expiryDate: String(formData.get('expiryDate') ?? '') || null,
        paymentSource: String(formData.get('paymentSource') ?? '') || null,
      },
      actor,
    );
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
  revalidatePath('/farm/feed-vet');
  return { ok: true, message: 'Input transaction recorded for approval.' };
}

export async function approveInputTxAction(formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.approve', ['/farm/feed-vet']);
  if (isState(actor)) return actor;
  const id = String(formData.get('id') ?? '');
  if (!id) return { error: 'Missing input transaction.' };
  try {
    await assertInputTxAccess(actor, id);
    await approveFarmInputTransaction({ txId: id, justification: readJustification(formData) }, actor);
  } catch (e) {
    return { error: describeActionError(e) };
  }
  revalidatePath('/farm/feed-vet');
  revalidatePath('/finance/farm-house');
  return { ok: true, message: 'Input receipt approved and posted.' };
}

export async function createFarmSaleAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.capture', ['/farm/sales']);
  if (isState(actor)) return actor;
  try {
    await assertFarmSiteAccess(actor, String(formData.get('farmSiteId') ?? '') || null);
    const lines = JSON.parse(String(formData.get('lines') ?? '[]')) as Array<Record<string, unknown>>;
    if (!Array.isArray(lines) || lines.length === 0) return { error: 'Add at least one sale line.' };
    await createFarmSaleOrder(
      {
        farmSiteId: String(formData.get('farmSiteId') ?? ''),
        saleDate: String(formData.get('saleDate') ?? ''),
        buyerName: String(formData.get('buyerName') ?? ''),
        buyerPhone: String(formData.get('buyerPhone') ?? '') || null,
        paymentMethod: String(formData.get('paymentMethod') ?? 'CASH_IMPREST') as 'CASH_IMPREST' | 'BANK_TRANSFER' | 'CREDIT_INVOICE',
        discountNgn: String(formData.get('discountNgn') ?? '0'),
        amountPaidNgn: String(formData.get('amountPaidNgn') ?? '0'),
        lines: lines.map((l) => ({
          lineType: String(l.lineType) as 'EGG_CRATES' | 'LIVE_BIRDS' | 'DRESSED_BIRDS' | 'SPENT_LAYERS' | 'POULTRY_MANURE' | 'EMPTY_FEED_SACKS',
          flockBatchId: l.flockBatchId ? String(l.flockBatchId) : null,
          eggGrade: l.eggGrade ? (String(l.eggGrade) as 'JUMBO_LARGE' | 'MEDIUM' | 'SMALL_PULLET' | 'CRACKED' | 'BROKEN_SPOILED') : null,
          cratesCount: Number(l.cratesCount ?? 0),
          looseEggsCount: Number(l.looseEggsCount ?? 0),
          birdsHeadcount: Number(l.birdsHeadcount ?? 0),
          bagsOrUnitsCount: Number(l.bagsOrUnitsCount ?? 0),
          unitPriceNgn: String(l.unitPriceNgn ?? '0'),
        })),
      },
      actor,
    );
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
  revalidatePath('/farm/sales');
  return { ok: true, message: 'Farm gate sale raised for approval.' };
}

export async function approveFarmSaleAction(formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.approve', ['/farm/sales']);
  if (isState(actor)) return actor;
  const id = String(formData.get('id') ?? '');
  if (!id) return { error: 'Missing sale order.' };
  try {
    const target = await db.farmSaleOrder.findUnique({ where: { id }, select: { farmSiteId: true } });
    await assertFarmSiteAccess(actor, target?.farmSiteId ?? null);
    await approveFarmSaleOrder({ saleOrderId: id, justification: readJustification(formData) }, actor);
  } catch (e) {
    return { error: describeActionError(e) };
  }
  revalidatePath('/farm/sales');
  revalidatePath('/finance/farm-house');
  return { ok: true, message: 'Farm gate sale approved and posted.' };
}

export async function completeVaccinationAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.capture', ['/farm/health']);
  if (isState(actor)) return actor;
  try {
    const result = await completeVaccination(
      {
        vaccinationId: String(formData.get('vaccinationId') ?? ''),
        completedDate: String(formData.get('completedDate') ?? ''),
        dosesAdministered: Number(formData.get('dosesAdministered') ?? 0),
        withdrawalDaysApplied: Number(formData.get('withdrawalDaysApplied') ?? 0),
      },
      actor,
    );
    revalidatePath('/farm/health');
    return {
      ok: true,
      message: result.withdrawal.withdrawalUntilDate
        ? `Vaccination recorded. Withdrawal lock set until ${result.withdrawal.withdrawalUntilDate}.`
        : 'Vaccination recorded with no withdrawal window.',
    };
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
}

export async function postAmortizationAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  let actor;
  try {
    const session = await requireActionSession('farm.approve');
    actor = { userId: session.userId, role: session.role };
  } catch (e) {
    return { error: (e as Error).message };
  }
  if (!can(actor.role, 'farm.finance.view')) return { error: 'Only the Director or CFO may post monthly layer amortization.' };
  try {
    const result = await postMonthlyLayerAmortization({ periodMonth: String(formData.get('periodMonth') ?? '') }, actor);
    revalidatePath('/finance/farm-house');
    return { ok: true, message: `Amortization posted: ₦${result.totalChargeNgn} across ${result.results.filter((r) => r.journalRef).length} flock(s).` };
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
}

/** Read-only helper used by the farm pages: the houses for a site. */
export async function listHousesForSite(siteId: string): Promise<Array<{ id: string; houseCode: string; name: string; birdCapacity: number; currentBirdCount: number; biosecurityStatus: string }>> {
  const houses = await db.poultryHouse.findMany({ where: { farmSiteId: siteId, isActive: true }, orderBy: { houseCode: 'asc' } });
  return houses.map((h) => ({ id: h.id, houseCode: h.houseCode, name: h.name, birdCapacity: h.birdCapacity, currentBirdCount: h.currentBirdCount, biosecurityStatus: String(h.biosecurityStatus) }));
}

// ---------------------------------------------------------------------------
//  Farm expense (POULTRY_FARM division, routed through the expense approval queue)
// ---------------------------------------------------------------------------

export async function createFarmExpenseAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.capture', ['/farm/expenses']);
  if (isState(actor)) return actor;

  const categoryId = String(formData.get('categoryId') ?? '');
  const description = String(formData.get('description') ?? '').trim();
  const amountRaw = String(formData.get('amountNgn') ?? '').trim();
  const expenseDate = String(formData.get('expenseDate') ?? '');
  if (!categoryId || !description) return { error: 'Category and description are required.' };
  if (!/^\d{1,16}(\.\d{1,2})?$/.test(amountRaw) || Number(amountRaw) <= 0) return { error: 'Enter a positive amount with at most two decimals.' };

  const category = await db.expenseCategory.findUnique({ where: { id: categoryId } });
  if (!category) return { error: 'Invalid expense category.' };

  // The daily request limit: a Farm Manager may not raise a single expense
  // above its own limit without escalating — flagged for the CFO's approval
  // (the expense still enters the queue as PENDING; the flag is recorded).
  const manager = await db.farmManager.findUnique({ where: { userId: actor.userId } });
  const overLimit = manager ? Number(amountRaw) > Number(manager.dailyExpenseRequestLimitNgn) : false;

  try {
    await db.$transaction(async (tx) => {
      // Allocated inside the transaction, from the highest number actually
      // issued — `count() + 1` outside it let two managers saving at once
      // collide on the same reference and fail on the unique index.
      const expenseRef = await allocateRef(tx, { prefix: 'FEXP', table: 'expenses', column: 'expense_ref' });
      const created = await tx.expense.create({
        data: {
          expenseRef,
          categoryId,
          // Attribute the cost to the raising manager's site so a single-site
          // daily report counts only its own expenses.
          farmSiteId: manager?.primaryFarmSiteId ?? null,
          costBucket: category.costBucket,
          description,
          amountNgn: Number(amountRaw).toFixed(2),
          expenseDate: new Date(`${expenseDate}T00:00:00Z`),
          vendorName: String(formData.get('vendorName') ?? '') || null,
          status: 'PENDING',
          division: 'POULTRY_FARM',
          notes: [String(formData.get('notes') ?? '').trim(), overLimit ? `OVER MANAGER DAILY LIMIT (${manager!.dailyExpenseRequestLimitNgn.toString()})` : ''].filter(Boolean).join(' | ') || null,
          expenseById: actor.userId,
        },
      });
      await tx.auditLog.create({
        data: {
          actorId: actor.userId,
          actorRole: actor.role,
          entityType: 'EXPENSE',
          entityId: created.id,
          action: 'CREATE_FARM',
          afterJson: { expenseRef, amountNgn: Number(amountRaw).toFixed(2), division: 'POULTRY_FARM', overLimit },
        },
      });
    });
  } catch (e) {
    return { error: (e as Error).message.slice(0, 300) };
  }
  revalidatePath('/farm/expenses');
  return { ok: true, message: overLimit ? 'Farm expense submitted — it exceeds your daily limit and is flagged for CFO approval.' : 'Farm expense submitted for approval.' };
}


// ---------------------------------------------------------------------------
//  Feed milling runs — approve (consume ingredients, receive finished feed)
// ---------------------------------------------------------------------------

export async function approveFeedMillingRunAction(formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.approve', ['/finance/farm-house', '/farm/feed-vet']);
  if (isState(actor)) return actor;
  const id = String(formData.get('id') ?? '');
  if (!id) return { error: 'Missing feed milling run.' };
  try {
    await assertMillingRunAccess(actor, id);
    const result = await approveFeedMillingRun({ runId: id, justification: readJustification(formData) }, actor);
    revalidatePath('/finance/farm-house');
    revalidatePath('/farm/feed-vet');
    revalidatePath('/farm');
    return {
      ok: true,
      message: `Milling run ${result.runRef} approved: ingredients issued (${result.ingredientIssueRefs.length} line(s)), finished feed ${result.finishedFeedTxRef} received at ₦${result.outputUnitCostNgn}/kg.`,
    };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

export async function rejectFeedMillingRunAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.approve', ['/finance/farm-house', '/farm/feed-vet']);
  if (isState(actor)) return actor;
  const id = String(formData.get('id') ?? '');
  if (!id) return { error: 'Missing feed milling run.' };
  const reason = String(formData.get('reason') ?? formData.get('rejectionReason') ?? '').trim();
  if (!reason) return { error: 'A rejection reason is required.' };
  try {
    await assertMillingRunAccess(actor, id);
    const result = await rejectFeedMillingRun(
      { runId: id, reason, justification: readJustification(formData) },
      actor,
    );
    revalidatePath('/finance/farm-house');
    revalidatePath('/farm/feed-vet');
    revalidatePath('/farm');
    return { ok: true, message: `Milling run ${result.run.runRef} rejected.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ---------------------------------------------------------------------------
//  Farm expense site reclassification (the unassigned-expense alert cure)
// ---------------------------------------------------------------------------

export async function reclassifyFarmExpensesAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  let session;
  try {
    session = await requireActionSession();
  } catch (e) {
    return { error: describeActionError(e) };
  }
  if (session.role !== 'DIRECTOR' && session.role !== 'CFO') {
    return { error: describeActionError(new Error('FORBIDDEN: Only the Director or CFO may reclassify a farm expense to a site.')) };
  }
  const farmSiteId = String(formData.get('farmSiteId') ?? '').trim();
  const ids = formData.getAll('expenseId').map((v) => String(v)).filter(Boolean);
  if (!farmSiteId) return { error: 'Choose the farm site to assign.' };
  if (ids.length === 0) return { error: 'Select at least one unassigned expense.' };
  try {
    const result = await reclassifyUnassignedFarmExpenses({
      expenseIds: ids,
      farmSiteId,
      actor: { userId: session.userId, role: session.role },
    });
    revalidatePath('/finance/expenses');
    revalidatePath('/farm/expenses');
    revalidatePath('/farm/daily-report');
    return {
      ok: true,
      message: `${result.reclassified} expense(s) totalling ₦${result.totalNgn} assigned to ${result.farmSiteCode}.`,
    };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

// ---------------------------------------------------------------------------
//  Feed milling run — capture (the draft the approval queue reads)
// ---------------------------------------------------------------------------

export async function createMillingRunAction(_prev: FarmActionState, formData: FormData): Promise<FarmActionState> {
  const actor = await guard('farm.capture', ['/farm/feed-vet']);
  if (isState(actor)) return actor;
  try {
    const farmSiteId = String(formData.get('farmSiteId') ?? '').trim();
    if (!farmSiteId) return { error: 'Choose the farm site for this milling run.' };
    await assertFarmSiteAccess(actor, farmSiteId);

    const outputFeedItemId = String(formData.get('outputFeedItemId') ?? '').trim();
    if (!outputFeedItemId) return { error: 'Choose the finished-feed item the run produces.' };
    await assertInputItemAccess(actor, outputFeedItemId);

    // Ingredient lines come as parallel `ingredientItemId` / `ingredientQtyKg`
    // arrays from the drawer; drop the blank rows the form always renders.
    const itemIds = formData.getAll('ingredientItemId').map((v) => String(v));
    const qtys = formData.getAll('ingredientQtyKg').map((v) => String(v));
    const ingredients: Array<{ itemId: string; qtyKg: string }> = [];
    for (let i = 0; i < Math.max(itemIds.length, qtys.length); i += 1) {
      const itemId = (itemIds[i] ?? '').trim();
      const qtyKg = (qtys[i] ?? '').trim();
      if (!itemId || !qtyKg) continue;
      ingredients.push({ itemId, qtyKg });
    }
    if (ingredients.length === 0) return { error: 'Add at least one ingredient and its weight in KG.' };
    for (const line of ingredients) await assertInputItemAccess(actor, line.itemId);

    const created = await createFeedMillingRun(
      {
        farmSiteId,
        millingDate: String(formData.get('millingDate') ?? ''),
        outputFeedItemId,
        ingredients,
        outputKg: String(formData.get('outputKg') ?? ''),
        directMillingCostNgn: String(formData.get('directMillingCostNgn') ?? '0'),
        notes: String(formData.get('notes') ?? '').trim() || null,
      },
      actor,
    );
    revalidatePath('/farm/feed-vet');
    revalidatePath('/finance/farm-house');
    return {
      ok: true,
      message: `Milling run ${created.runRef} queued for approval: ${created.totalInputKg} kg in → ${created.outputKg} kg out.`,
    };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}
