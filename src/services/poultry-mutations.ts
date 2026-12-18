/**
 * ============================================================================
 *  POULTRY MUTATIONS — the write side of the farm ledger
 *  ---------------------------------------------------------------------------
 *  Every function here is ONE transaction:
 *
 *    1. `SELECT … FOR UPDATE` the row it is about to change, so two officers
 *       cannot double-post the same day's log, the same flock's amortization or
 *       the same sale;
 *    2. apply the arithmetic from `poultry-engine.ts` (Decimal only);
 *    3. post the balanced journal through `postJournal` (the GL legs the
 *       engine returned);
 *    4. write an immutable `AuditLog` row through `recordAuditLog` in the SAME
 *       transaction.
 *
 *  Nothing is derived and not posted: if the transaction did not write the
 *  document and its journal, neither exists.
 * ============================================================================
 */

import type { Prisma } from '@/generated/prisma/client';

import { db } from '@/lib/db';
import { Decimal, money, roundTo, toDecimal, toMoneyString, toRateString } from '@/lib/money';
import { recordAuditLog, type AuditDb } from '@/services/audit-service';
import { assertDualControl, dualControlAuditFields } from '@/lib/dual-control';
import type { Role } from '@/lib/rbac';
import {
  abnormalMortalityWriteOff,
  farmSaleJournalLegs,
  layingFlockRunLegs,
  splitFarmSaleRevenue,
  assessMortality,
  capitaliseGrowingCosts,
  checkWithdrawalLock,
  eggLineTotal,
  eggsToCrates,
  extendWithdrawalWindow,
  henDayProductionPct,
  planLayerAmortization,
  planMillingBatch,
  millingRunJournalLegs,
  avcoAfterMovement,
  avcoReleaseValue,
  avcoState,
  round2,
  roundKg,
  transferEggProductionCost,
  transferToPointOfLay,
  GL,
  isoDay,
  type JournalLeg,
} from '@/services/poultry-engine';
import { postJournal, utcDay } from '@/services/poultry-journal';

const ZERO_DECIMAL = toDecimal(0);

export interface PoultryActor {
  userId: string;
  role: Role;
}

/** Lock one row for update and return it. `table` is a fixed identifier from this module. */
async function lockRow<T>(
  tx: Prisma.TransactionClient,
  table: 'flock_batches' | 'daily_flock_logs' | 'daily_egg_collections' | 'farm_input_items' | 'farm_input_transactions' | 'farm_sale_orders' | 'egg_room_stocks' | 'poultry_houses' | 'feed_milling_runs',
  id: string,
): Promise<T | null> {
  const rows = await tx.$queryRawUnsafe<T[]>(`SELECT * FROM public.${table} WHERE id = $1::uuid FOR UPDATE`, id);
  return rows[0] ?? null;
}

/** Running reference, e.g. `FLK-2026-0007`. Computed inside the transaction. */
async function nextRef(tx: Prisma.TransactionClient, prefix: string, table: 'flockBatch' | 'dailyFlockLog' | 'dailyEggCollection' | 'farmInputTransaction' | 'feedMillingRun' | 'farmSaleOrder' | 'farmInputItem' | 'vaccinationSchedule'): Promise<string> {
  // Prisma's typed delegates share a `count`; narrow with a switch so TS is happy.
  const count = await (tx[table] as unknown as { count: () => Promise<number> }).count();
  return `${prefix}-${new Date().getUTCFullYear()}-${String(count + 1).padStart(4, '0')}`;
}

// ===========================================================================
//  1. FLOCK BATCHES — create, approve (capitalise DOC), point of lay
// ===========================================================================

export interface CreateFlockInput {
  batchRef?: string;
  farmSiteId: string;
  poultryHouseId: string;
  flockType: 'LAYER' | 'PULLET' | 'BROILER' | 'COCKEREL' | 'BREEDER';
  breedName: string;
  intakeDate: string;
  hatchDate?: string | null;
  initialBirdCount: number;
  unitAcquisitionCostNgn: string;
  residualValuePerBirdNgn?: string;
  expectedLayingMonths?: number | null;
  dailyNormalMortalityCapPct?: string;
  supplierId?: string | null;
  notes?: string | null;
}

export async function createFlockBatch(input: CreateFlockInput, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    const batchRef = input.batchRef?.trim() || (await nextRef(tx, 'FLK', 'flockBatch'));
    const initialBirds = Math.max(0, Math.trunc(input.initialBirdCount));
    const unitCost = toDecimal(input.unitAcquisitionCostNgn);
    const acquisitionTotal = money(unitCost.times(initialBirds));

    const batch = await tx.flockBatch.create({
      data: {
        batchRef,
        farmSiteId: input.farmSiteId,
        poultryHouseId: input.poultryHouseId,
        supplierId: input.supplierId ?? null,
        flockType: input.flockType,
        breedName: input.breedName,
        intakeDate: utcDay(input.intakeDate),
        hatchDate: input.hatchDate ? utcDay(input.hatchDate) : null,
        initialBirdCount: initialBirds,
        currentLiveBirds: initialBirds,
        unitAcquisitionCostNgn: toRateString(unitCost),
        initialAcquisitionTotalNgn: toMoneyString(acquisitionTotal),
        // Until the CFO capitalises the DOC cost the biological asset carries
        // the acquisition value it was created at; it is PENDING_APPROVAL so it
        // is not yet a booked asset (the approval posts the 1550 journal).
        carryingBiologicalValueNgn: toMoneyString(acquisitionTotal),
        residualValuePerBirdNgn: input.residualValuePerBirdNgn ? toRateString(input.residualValuePerBirdNgn) : '1500.0000',
        expectedLayingMonths: input.expectedLayingMonths ?? null,
        dailyNormalMortalityCapPct: input.dailyNormalMortalityCapPct ? roundTo(input.dailyNormalMortalityCapPct, 2).toFixed(2) : '0.50',
        status: 'PENDING_APPROVAL',
        createdById: actor.userId,
        notes: input.notes ?? null,
      },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId,
      actorRole: actor.role,
      entityType: 'FLOCK_BATCH',
      entityId: batch.id,
      action: 'CREATE',
      after: { batchRef, flockType: input.flockType, initialBirdCount: initialBirds, acquisitionTotalNgn: toMoneyString(acquisitionTotal) },
    });

    return batch;
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Capitalise a flock intake: `Dr 1550 / Cr 1440` for the DOC (day-old chick)
 * cost. This is the approval gate — the flock becomes BROODING.
 */
export async function approveFlockIntake(input: { flockBatchId: string; notes?: string | null; justification?: string | null }, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    await lockRow(tx, 'flock_batches', input.flockBatchId);
    const batch = await tx.flockBatch.findUniqueOrThrow({ where: { id: input.flockBatchId } });
    if (batch.status !== 'PENDING_APPROVAL') {
      throw new Error(`Flock ${batch.batchRef} is ${batch.status}, not PENDING_APPROVAL.`);
    }
    // DUAL CONTROL — the officer who captured the intake may not also capitalise
    // it. The whole point of the step is a second signature on the DOC cost.
    const dual = assertDualControl({
      role: actor.role, actorId: actor.userId, capturedById: batch.createdById,
      justification: input.justification ?? null,
    });
    const total = toDecimal(batch.initialAcquisitionTotalNgn);

    // Dr 1550 / Cr 2110 — the DOC cost capitalises into the biological asset
    // against the farm trade payable (the hatchery's invoice), NOT against the
    // feed store. Crediting 1440 here created a negative feed-store balance out
    // of nothing: the feed store is only credited when feed is actually issued.
    const legs: JournalLeg[] = [
      { glCode: GL.BIOLOGICAL_GROWING, side: 'DEBIT', amountNgn: toMoneyString(total), memo: `DOC capitalisation — ${batch.batchRef}` },
      { glCode: GL.FARM_PAYABLE, side: 'CREDIT', amountNgn: toMoneyString(total), memo: `DOC cost — ${batch.batchRef}` },
    ];
    const journal = await postJournal(tx, {
      entryDate: batch.intakeDate,
      sourceType: 'FLOCK_BATCH',
      sourceId: batch.id,
      memo: `Day-old chick capitalisation — ${batch.batchRef}`,
      legs,
      postedById: actor.userId,
    });

    const updated = await tx.flockBatch.update({
      where: { id: batch.id },
      data: {
        status: 'BROODING',
        approvedById: actor.userId,
        approvedAt: new Date(),
        carryingBiologicalValueNgn: toMoneyString(total),
        version: { increment: 1 },
      },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId,
      actorRole: actor.role,
      entityType: 'FLOCK_BATCH',
      entityId: batch.id,
      action: 'APPROVE_INTAKE',
      before: { status: batch.status },
      after: { status: 'BROODING', capitalisedNgn: toMoneyString(total), journalRef: journal?.entryRef ?? null, ...dualControlAuditFields(dual) },
    });

    return { batch: updated, journal };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Move a pullet flock to point of lay: reclassifies 1550 → 1560 and freezes
 * `capitalizedPointOfLayTotalNgn` as the amortizable base.
 */
export async function transferFlockToPointOfLay(input: { flockBatchId: string; pointOfLayDate: string; expectedLayingMonths: number; notes?: string | null }, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    await lockRow(tx, 'flock_batches', input.flockBatchId);
    const batch = await tx.flockBatch.findUniqueOrThrow({ where: { id: input.flockBatchId } });
    if (batch.status !== 'BROODING' && batch.status !== 'GROWING') {
      throw new Error(`Flock ${batch.batchRef} is ${batch.status} — only a growing flock can reach point of lay.`);
    }

    const pol = transferToPointOfLay({
      acquisitionTotalNgn: batch.initialAcquisitionTotalNgn,
      capitalizedFeedCostNgn: batch.capitalizedFeedCostNgn,
      capitalizedVetDirectCostNgn: batch.capitalizedVetDirectCostNgn,
    });
    const journal = await postJournal(tx, {
      entryDate: input.pointOfLayDate,
      sourceType: 'FLOCK_BATCH',
      sourceId: batch.id,
      memo: `Point of lay — ${batch.batchRef}`,
      legs: pol.legs,
      postedById: actor.userId,
    });

    const updated = await tx.flockBatch.update({
      where: { id: batch.id },
      data: {
        status: 'LAYING',
        pointOfLayDate: utcDay(input.pointOfLayDate),
        expectedLayingMonths: input.expectedLayingMonths,
        capitalizedPointOfLayTotalNgn: toMoneyString(pol.totalCapitalisedToLayNgn),
        carryingBiologicalValueNgn: toMoneyString(pol.totalCapitalisedToLayNgn),
        version: { increment: 1 },
      },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId,
      actorRole: actor.role,
      entityType: 'FLOCK_BATCH',
      entityId: batch.id,
      action: 'POINT_OF_LAY',
      before: { status: batch.status },
      after: { status: 'LAYING', capitalizedPointOfLayTotalNgn: toMoneyString(pol.totalCapitalisedToLayNgn), journalRef: journal?.entryRef ?? null },
    });

    return { batch: updated, journal };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ===========================================================================
//  2. DAILY PEN LOG — mortality arithmetic, abnormal write-off + escalation
// ===========================================================================

export interface CreateDailyLogInput {
  logRef?: string;
  flockBatchId: string;
  poultryHouseId: string;
  logDate: string;
  openingBirds: number;
  mortalityCount: number;
  culledCount: number;
  mortalityCause?: string | null;
  feedItemId?: string | null;
  feedConsumedKg: string;
  feedCostNgn: string;
  waterConsumedLiters: string;
  avgSampleWeightGrams?: string | null;
  houseTempCelsius?: string | null;
  medicationItemId?: string | null;
  medicationQtyUsed: string;
  medicationCostNgn: string;
  notes?: string | null;
}

export async function createDailyFlockLog(input: CreateDailyLogInput, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    const batch = await tx.flockBatch.findUniqueOrThrow({ where: { id: input.flockBatchId } });
    const assessment = assessMortality({
      openingBirds: input.openingBirds,
      mortalityCount: input.mortalityCount,
      culledCount: input.culledCount,
      dailyNormalMortalityCapPct: batch.dailyNormalMortalityCapPct.toString(),
    });

    // Abnormal mortality: write down the excess birds at the flock's unit
    // carrying value and charge it to 5140.
    const writeOff = abnormalMortalityWriteOff({
      openingBirds: assessment.openingBirds,
      excessDeadBirds: assessment.excessDeadBirds,
      carryingBiologicalValueNgn: batch.carryingBiologicalValueNgn.toString(),
    });

    const logRef = input.logRef?.trim() || (await nextRef(tx, 'LOG', 'dailyFlockLog'));
    const log = await tx.dailyFlockLog.create({
      data: {
        logRef,
        flockBatchId: input.flockBatchId,
        poultryHouseId: input.poultryHouseId,
        logDate: utcDay(input.logDate),
        ageInWeeks: weeksBetween(batch.intakeDate, utcDay(input.logDate)),
        openingBirds: assessment.openingBirds,
        mortalityCount: assessment.mortalityCount,
        culledCount: Math.trunc(input.culledCount),
        closingBirds: assessment.closingBirds,
        mortalityCause: input.mortalityCause ?? null,
        isAbnormalMortality: assessment.isAbnormalMortality,
        abnormalWriteOffNgn: toMoneyString(writeOff),
        feedItemId: input.feedItemId ?? null,
        feedConsumedKg: toDecimal(input.feedConsumedKg).toFixed(3),
        feedCostNgn: toMoneyString(input.feedCostNgn),
        waterConsumedLiters: toDecimal(input.waterConsumedLiters).toFixed(2),
        avgSampleWeightGrams: input.avgSampleWeightGrams ? toDecimal(input.avgSampleWeightGrams).toFixed(2) : null,
        houseTempCelsius: input.houseTempCelsius ? toDecimal(input.houseTempCelsius).toFixed(2) : null,
        medicationItemId: input.medicationItemId ?? null,
        medicationQtyUsed: toDecimal(input.medicationQtyUsed).toFixed(3),
        medicationCostNgn: toMoneyString(input.medicationCostNgn),
        status: 'PENDING',
        recordedById: actor.userId,
        notes: input.notes ?? null,
      },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId,
      actorRole: actor.role,
      entityType: 'DAILY_FLOCK_LOG',
      entityId: log.id,
      action: 'CREATE',
      after: { logRef, closingBirds: assessment.closingBirds, mortalityPct: assessment.mortalityPct, isAbnormalMortality: assessment.isAbnormalMortality, abnormalWriteOffNgn: toMoneyString(writeOff) },
    });

    return { log, assessment, writeOffNgn: toMoneyString(writeOff) };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/** Whole weeks between two dates (floor, ≥ 0). */
function weeksBetween(from: Date, to: Date): number {
  const ms = to.getTime() - from.getTime();
  return Math.max(0, Math.floor(ms / (7 * 86_400_000)));
}

/**
 * Approve a daily pen log: posts the day's capitalisation (growing flock) or
 * the abnormal write-off; and for a laying flock transfers the day's cost into
 * egg-room inventory when the eggs are approved separately.
 */
export async function approveDailyFlockLog(input: { logId: string; notes?: string | null; justification?: string | null }, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    await lockRow(tx, 'daily_flock_logs', input.logId);
    const log = await tx.dailyFlockLog.findUniqueOrThrow({ where: { id: input.logId } });
    if (log.status !== 'PENDING') throw new Error(`Pen log ${log.logRef} is already ${log.status}.`);
    // DUAL CONTROL — a pen log posts feed/vet cost and any write-off to the GL;
    // the officer who recorded it cannot also sign it off.
    const dual = assertDualControl({
      role: actor.role, actorId: actor.userId, capturedById: log.recordedById,
      justification: input.justification ?? null,
    });

    const batch = await tx.flockBatch.findUniqueOrThrow({ where: { id: log.flockBatchId } });
    const feedCost = toDecimal(log.feedCostNgn);
    const vetCost = toDecimal(log.medicationCostNgn);
    const writeOff = toDecimal(log.abnormalWriteOffNgn);
    let journalRef: string | null = null;

    if (batch.status === 'LAYING') {
      // A laying flock's daily run cost is NOT capitalised to the biological
      // asset (it is already at its frozen point-of-lay total). Feed and vet
      // issued to a laying flock are a period cost of production: debit 5130
      // (COGS) and credit the store it came out of (1440 feed / 1450 vet).
      // The day's egg collection then moves that cost from 5130 into the
      // egg-room inventory (1470) across the good salable eggs. Both legs are
      // needed: without the debit the credit raised by the egg transfer left
      // 5130 carrying a negative balance on the P&L.
      const runLegs: JournalLeg[] = layingFlockRunLegs({ feedCostNgn: feedCost, vetCostNgn: vetCost, memo: `Laying flock daily run — ${batch.batchRef}` });
      if (writeOff.gt(0)) {
        runLegs.push({ glCode: GL.ABNORMAL_MORTALITY_LOSS, side: 'DEBIT', amountNgn: toMoneyString(writeOff), memo: 'Abnormal mortality loss' });
        runLegs.push({ glCode: GL.BIOLOGICAL_LAYER, side: 'CREDIT', amountNgn: toMoneyString(writeOff), memo: 'Layer flock write-down' });
      }
      const j = await postJournal(tx, {
        entryDate: log.logDate,
        sourceType: 'DAILY_FLOCK_LOG',
        sourceId: log.id,
        memo: `Laying flock daily run & write-off — ${batch.batchRef}`,
        legs: runLegs,
        postedById: actor.userId,
      });
      journalRef = j?.entryRef ?? null;
    } else {
      // Growing flock: capitalise feed + vet into 1550 (Dr 1550 / Cr 1440 & 1450).
      const cap = capitaliseGrowingCosts({ feedCostNgn: feedCost, vetCostNgn: vetCost, memo: `Daily capitalisation — ${batch.batchRef}` });
      const legs: JournalLeg[] = [...cap.legs];
      if (writeOff.gt(0)) {
        legs.push({ glCode: GL.ABNORMAL_MORTALITY_LOSS, side: 'DEBIT', amountNgn: toMoneyString(writeOff), memo: 'Abnormal mortality loss' });
        legs.push({ glCode: GL.BIOLOGICAL_GROWING, side: 'CREDIT', amountNgn: toMoneyString(writeOff), memo: 'Abnormal mortality write-down' });
      }
      const j = await postJournal(tx, {
        entryDate: log.logDate, sourceType: 'DAILY_FLOCK_LOG', sourceId: log.id,
        memo: `Pen log approval — ${batch.batchRef}`, legs, postedById: actor.userId,
      });
      journalRef = j?.entryRef ?? null;
    }

    // Update the flock: live birds, cumulative mortality/culled, carrying value.
    const newLive = log.closingBirds;
    const prevCarrying = toDecimal(batch.carryingBiologicalValueNgn);
    const newCarrying = batch.status === 'LAYING'
      ? money(Decimal.max(0, prevCarrying.minus(writeOff)))
      : money(prevCarrying.plus(feedCost).plus(vetCost).minus(writeOff));

    await tx.flockBatch.update({
      where: { id: batch.id },
      data: {
        currentLiveBirds: newLive,
        cumulativeMortality: { increment: log.mortalityCount },
        cumulativeCulled: { increment: log.culledCount },
        capitalizedFeedCostNgn: batch.status === 'LAYING' ? batch.capitalizedFeedCostNgn : toMoneyString(toDecimal(batch.capitalizedFeedCostNgn).plus(feedCost)),
        capitalizedVetDirectCostNgn: batch.status === 'LAYING' ? batch.capitalizedVetDirectCostNgn : toMoneyString(toDecimal(batch.capitalizedVetDirectCostNgn).plus(vetCost)),
        abnormalMortalityWriteOffNgn: toMoneyString(toDecimal(batch.abnormalMortalityWriteOffNgn).plus(writeOff)),
        carryingBiologicalValueNgn: toMoneyString(newCarrying),
        version: { increment: 1 },
      },
    });

    // House headcount follows the flock.
    await tx.poultryHouse.update({ where: { id: log.poultryHouseId }, data: { currentBirdCount: newLive } });

    const updated = await tx.dailyFlockLog.update({ where: { id: log.id }, data: { status: 'APPROVED', approvedById: actor.userId, approvedAt: new Date() } });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role,
      entityType: 'DAILY_FLOCK_LOG', entityId: log.id, action: 'APPROVE',
      before: { status: log.status }, after: { status: 'APPROVED', journalRef, abnormalWriteOffNgn: toMoneyString(writeOff), newLiveBirds: newLive, ...dualControlAuditFields(dual) },
    });

    // Abnormal mortality is escalated to the CFO/Director as an approval ticket.
    if (log.isAbnormalMortality && writeOff.gt(0)) {
      const ticketCount = await tx.approvalTicket.count();
      await tx.approvalTicket.create({
        data: {
          ticketRef: `TKT-E-${new Date().getUTCFullYear()}-${String(ticketCount + 1).padStart(4, '0')}`,
          ticketType: 'OTHER',
          title: `Abnormal mortality write-off — ${batch.batchRef} (${log.logDate.toISOString().slice(0, 10)})`,
          description: `Excess mortality of ${toDecimal(log.mortalityCount).minus(log.mortalityCount).toString()} birds recorded; written off ₦${toMoneyString(writeOff)} to 5140. CFO/Director review required.`,
          amountNgn: toMoneyString(writeOff),
          requestedById: actor.userId,
          status: 'PENDING',
          division: 'POULTRY_FARM',
        },
      });
    }

    return { log: updated, journalRef };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ===========================================================================
//  3. EGG COLLECTION — transfer the laying cost into egg-room inventory
// ===========================================================================

export interface CreateEggCollectionInput {
  collectionRef?: string;
  flockBatchId: string;
  farmSiteId: string;
  collectionDate: string;
  openingLiveHens: number;
  morningEggs: number;
  middayEggs: number;
  eveningEggs: number;
  jumboLargeEggs: number;
  mediumEggs: number;
  smallPulletEggs: number;
  crackedEggs: number;
  brokenSpoiledEggs: number;
  dailyLayingCostNgn?: string;
  notes?: string | null;
}

export async function createEggCollection(input: CreateEggCollectionInput, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    const total = Math.trunc(input.morningEggs) + Math.trunc(input.middayEggs) + Math.trunc(input.eveningEggs);
    const goodSalable = total - Math.trunc(input.brokenSpoiledEggs);
    const collectionRef = input.collectionRef?.trim() || (await nextRef(tx, 'EGG', 'dailyEggCollection'));
    const collection = await tx.dailyEggCollection.create({
      data: {
        collectionRef,
        flockBatchId: input.flockBatchId,
        farmSiteId: input.farmSiteId,
        collectionDate: utcDay(input.collectionDate),
        openingLiveHens: input.openingLiveHens,
        morningEggs: Math.trunc(input.morningEggs),
        middayEggs: Math.trunc(input.middayEggs),
        eveningEggs: Math.trunc(input.eveningEggs),
        totalEggsCollected: total,
        jumboLargeEggs: Math.trunc(input.jumboLargeEggs),
        mediumEggs: Math.trunc(input.mediumEggs),
        smallPulletEggs: Math.trunc(input.smallPulletEggs),
        crackedEggs: Math.trunc(input.crackedEggs),
        brokenSpoiledEggs: Math.trunc(input.brokenSpoiledEggs),
        goodSalableEggs: goodSalable,
        henDayProductionPct: henDayProductionPct(total, input.openingLiveHens).toFixed(2),
        status: 'PENDING',
        recordedById: actor.userId,
        notes: input.notes ?? null,
      },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role,
      entityType: 'DAILY_EGG_COLLECTION', entityId: collection.id, action: 'CREATE',
      after: { collectionRef, totalEggsCollected: total, goodSalableEggs: goodSalable, henDayProductionPct: henDayProductionPct(total, input.openingLiveHens).toFixed(2) },
    });

    return collection;
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Approve an egg collection: transfer the day's laying cost into egg-room
 * inventory across the good salable eggs at the moving-average cost, and
 * raise the egg-room stock rows by grade.
 */
export async function approveEggCollection(input: { collectionId: string; dailyLayingCostNgn: string; notes?: string | null; justification?: string | null }, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    await lockRow(tx, 'daily_egg_collections', input.collectionId);
    const collection = await tx.dailyEggCollection.findUniqueOrThrow({ where: { id: input.collectionId } });
    if (collection.status !== 'PENDING') throw new Error(`Egg collection ${collection.collectionRef} is already ${collection.status}.`);
    const flock = await tx.flockBatch.findUniqueOrThrow({ where: { id: collection.flockBatchId }, select: { batchRef: true } });
    // DUAL CONTROL — the transfer moves the day's laying cost from 5130 into
    // egg-room inventory (1470); the recorder cannot also approve it.
    const dual = assertDualControl({
      role: actor.role, actorId: actor.userId, capturedById: collection.recordedById,
      justification: input.justification ?? null,
    });

    // The day's laying cost is what the flock actually consumed that day: the
    // approved pen log's feed + medication cost, if there is one for this flock
    // and date. Using a hand-entered figure that differs from the log left 5130
    // carrying a negative balance (feed debited once, credited twice at two
    // different numbers). A caller-supplied figure is used only on a day with
    // no approved pen log (e.g. feed drawn without a daily round recorded).
    const penLog = await tx.dailyFlockLog.findFirst({
      where: { flockBatchId: collection.flockBatchId, logDate: collection.collectionDate, status: 'APPROVED' },
      select: { feedCostNgn: true, medicationCostNgn: true },
    });
    const loggedCost = penLog ? money(toDecimal(penLog.feedCostNgn).plus(toDecimal(penLog.medicationCostNgn))) : null;

    // A day with no approved pen log has no computed laying cost. Falling back
    // to the caller's figure and letting it default to 0.00 moved the eggs into
    // the egg room at ZERO cost: 1470 was debited ₦0.00, 5130 was credited
    // ₦0.00, and the eggs then sat in stock at a ₦0.0000 unit cost, understating
    // inventory and overstating the margin on every carton sold from that batch.
    // A zero transfer is now refused with the reason, and the approver is told
    // what to do about it — approve the pen log first, or type the day's cost.
    const manualCost = money(toDecimal(input.dailyLayingCostNgn || '0'));
    const layingCostNgn = loggedCost && loggedCost.gt(0) ? loggedCost : manualCost;

    if (layingCostNgn.lte(0)) {
      throw new Error(
        `No approved pen log for ${flock.batchRef} on ${collection.collectionDate.toISOString().slice(0, 10)}, and no laying cost was entered. `
        + 'Approving now would move the eggs into stock at ₦0.00. Approve that day\'s pen log first so the feed and medication cost can be computed, or enter the day\'s laying cost and approve again.',
      );
    }

    const transfer = transferEggProductionCost({
      dailyLayingCostNgn: layingCostNgn.toFixed(2),
      goodSalableEggs: collection.goodSalableEggs,
      memo: `Egg production cost transfer — ${collection.collectionRef}`,
    });

    // `transferEggProductionCost` returns empty legs when there are no good
    // salable eggs (every egg broken/spoiled) or the cost is nil. There is
    // nothing to post in that case — record it, but do not open an empty
    // journal entry against the day.
    const journal = transfer.legs.length > 0
      ? await postJournal(tx, {
          entryDate: collection.collectionDate,
          sourceType: 'DAILY_EGG_COLLECTION',
          sourceId: collection.id,
          memo: `Egg production → egg room — ${collection.collectionRef}`,
          legs: transfer.legs,
          postedById: actor.userId,
        })
      : null;

    // Add the good salable eggs to the site's egg room, grade by grade. The
    // four edible grades (JUMBO_LARGE, MEDIUM, SMALL_PULLET, CRACKED) receive
    // the graded counts; the BROKEN_SPOILED grade is written off at its full
    // cost and never enters stock.
    const gradeCounts: Array<{ grade: 'JUMBO_LARGE' | 'MEDIUM' | 'SMALL_PULLET' | 'CRACKED'; eggs: number }> = [
      { grade: 'JUMBO_LARGE', eggs: collection.jumboLargeEggs },
      { grade: 'MEDIUM', eggs: collection.mediumEggs },
      { grade: 'SMALL_PULLET', eggs: collection.smallPulletEggs },
      { grade: 'CRACKED', eggs: collection.crackedEggs },
    ];

    // Allocate the transferred cost across the grades so the per-grade money
    // sums to EXACTLY the figure the journal debited to 1470. Rounding each
    // grade independently leaves a 1-kobo break between the egg-room stock and
    // the GL; the residual goes on the largest grade, which is the one that
    // carries the bulk of the cost anyway.
    const populated = gradeCounts.filter((g) => g.eggs > 0);
    const largest = populated.reduce<typeof populated[number] | null>((best, g) => (best === null || g.eggs > best.eggs ? g : best), null);
    const allocated = new Map<string, Decimal>();
    let allocatedSum = ZERO_DECIMAL;
    for (const g of populated) {
      if (g === largest) continue;
      const share = money(transfer.unitCostPerEggNgn.times(g.eggs));
      allocated.set(g.grade, share);
      allocatedSum = allocatedSum.plus(share);
    }
    if (largest) {
      allocated.set(largest.grade, money(transfer.totalTransferredNgn.minus(allocatedSum)));
    }

    for (const g of populated) {
      const existing = await tx.eggRoomStock.upsert({
        where: { farmSiteId_eggGrade: { farmSiteId: collection.farmSiteId, eggGrade: g.grade } },
        update: {},
        create: { farmSiteId: collection.farmSiteId, eggGrade: g.grade, availableEggs: 0, movingAvgCostPerEggNgn: '0.0000', carryingValueNgn: '0.00' },
      });
      const prevEggs = existing.availableEggs;
      const prevValue = toDecimal(existing.carryingValueNgn);
      const addedValue = allocated.get(g.grade) ?? money(0);
      const newEggs = prevEggs + g.eggs;
      const newValue = money(prevValue.plus(addedValue));
      const newAvgCost = newEggs > 0 ? roundTo(newValue.div(newEggs), 4) : toDecimal(0);
      await tx.eggRoomStock.update({
        where: { id: existing.id },
        data: {
          availableEggs: newEggs,
          movingAvgCostPerEggNgn: newAvgCost.toFixed(4),
          carryingValueNgn: toMoneyString(newValue),
        },
      });
    }

    const updated = await tx.dailyEggCollection.update({
      where: { id: collection.id },
      data: {
        status: 'APPROVED',
        approvedById: actor.userId,
        approvedAt: new Date(),
        unitCostPerEggNgn: transfer.unitCostPerEggNgn.toFixed(4),
        totalTransferredCostNgn: toMoneyString(transfer.totalTransferredNgn),
      },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role,
      entityType: 'DAILY_EGG_COLLECTION', entityId: collection.id, action: 'APPROVE',
      before: { status: collection.status },
      after: { status: 'APPROVED', unitCostPerEggNgn: transfer.unitCostPerEggNgn.toFixed(4), transferredNgn: toMoneyString(transfer.totalTransferredNgn), costSource: loggedCost && loggedCost.gt(0) ? 'PEN_LOG' : 'MANUAL', journalRef: journal?.entryRef ?? null, ...dualControlAuditFields(dual) },
    });

    return { collection: updated, journal, transfer };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ===========================================================================
//  4. FARM INPUT RECEIPTS — feed/grain/vet purchase into the store
// ===========================================================================

export interface CreateInputTxInput {
  txRef?: string;
  itemId: string;
  txType: 'PURCHASE_RECEIPT' | 'MILLING_INGREDIENT_ISSUE' | 'MILLING_FEED_OUTPUT' | 'FLOCK_CONSUMPTION' | 'RECONCILIATION_ADJUSTMENT' | 'SPOILAGE_WRITEOFF';
  txDate: string;
  qtyDelta: string;
  unitCostNgn: string;
  supplierId?: string | null;
  flockBatchId?: string | null;
  millingRunId?: string | null;
  batchLotNo?: string | null;
  expiryDate?: string | null;
  paymentSource?: string | null;
  bankAccountId?: string | null;
  notes?: string | null;
}

export async function createFarmInputTransaction(input: CreateInputTxInput, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    const item = await lockRow<{ id: string; category: string }>(tx, 'farm_input_items', input.itemId);
    if (!item) throw new Error('Farm input item not found.');
    const qty = toDecimal(input.qtyDelta);
    const unitCost = toDecimal(input.unitCostNgn);
    const totalCost = money(qty.abs().times(unitCost));
    const txRef = input.txRef?.trim() || (await nextRef(tx, 'FIT', 'farmInputTransaction'));
    const created = await tx.farmInputTransaction.create({
      data: {
        txRef, itemId: input.itemId, txType: input.txType, txDate: utcDay(input.txDate),
        supplierId: input.supplierId ?? null, flockBatchId: input.flockBatchId ?? null,
        millingRunId: input.millingRunId ?? null, qtyDelta: qty.toFixed(3),
        unitCostNgn: toRateString(unitCost), totalCostNgn: toMoneyString(totalCost),
        batchLotNo: input.batchLotNo ?? null, expiryDate: input.expiryDate ? utcDay(input.expiryDate) : null,
        paymentSource: input.paymentSource ?? null, bankAccountId: input.bankAccountId ?? null,
        status: 'PENDING', createdById: actor.userId, notes: input.notes ?? null,
      },
    });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role, entityType: 'FARM_INPUT_TX', entityId: created.id, action: 'CREATE', after: { txRef, txType: input.txType, qtyDelta: qty.toFixed(3), totalCostNgn: toMoneyString(totalCost) } });
    return created;
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Approve a farm input receipt: add the quantity to the item's moving-average
 * cost, and post the purchase to its GL account (1440 feed / 1450 vet) against
 * the payment source / the supplier or bank.
 */
export async function approveFarmInputTransaction(input: { txId: string; justification?: string | null }, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    await lockRow(tx, 'farm_input_transactions', input.txId);
    const t = await tx.farmInputTransaction.findUniqueOrThrow({ where: { id: input.txId }, include: { item: true } });
    if (t.status !== 'PENDING') throw new Error(`Input transaction ${t.txRef} is already ${t.status}.`);
    // DUAL CONTROL — an input receipt moves the item's AVCO carrying value and
    // posts 1440/1450 against cash or the farm payable; the capturer cannot also
    // approve it.
    const dual = assertDualControl({
      role: actor.role, actorId: actor.userId, capturedById: t.createdById,
      justification: input.justification ?? null,
    });

    const qty = toDecimal(t.qtyDelta);
    const unitCost = toDecimal(t.unitCostNgn);
    const totalCost = toDecimal(t.totalCostNgn);
    const prevQty = toDecimal(t.item.currentQty);
    const prevValue = toDecimal(t.item.carryingValueNgn);

    // What the transaction does to the item's quantity and carrying value.
    //
    //   PURCHASE_RECEIPT          qty +, value +        (acquire at cost)
    //   SPOILAGE_WRITEOFF         qty −, value −        (relieve at AVCO)
    //   RECONCILIATION_ADJUSTMENT qty ±, value ±        (same sign as qty)
    //   MILLING_INGREDIENT_ISSUE  qty −, value −        (relieve at AVCO)
    //   FLOCK_CONSUMPTION         qty −, value −        (relieve at AVCO)
    //   MILLING_FEED_OUTPUT       qty +, value +        (feed out of the mill)
    //
    // A negative-quantity movement used to add its positive `totalCostNgn` to
    // the carrying value, so writing off a spoiled bag INCREASED the store's
    // book value and left the ledger unmoved. Value now follows the sign of the
    // quantity movement, and a later negative movement is valued at the item's
    // moving-average cost — the same basis the store is carried on (IAS 2).
    const releases = qty.lt(0) || t.txType === 'SPOILAGE_WRITEOFF';
    const releaseQty = qty.abs();
    const movement = releases
      ? round2(releaseQty.times(prevQty.gt(0) ? prevValue.div(prevQty) : unitCost))
      : totalCost;

    const newQty = prevQty.plus(qty);
    if (releases && newQty.lt(0)) {
      throw new Error(
        `Only ${prevQty.toFixed(3)} ${t.item.unitOfMeasure} of ${t.item.name} are on hand — a release of ${releaseQty.toFixed(3)} would drive the store negative.`,
      );
    }
    const newValue = money(Decimal.max(0, prevValue.plus(releases ? movement.negated() : movement)));
    const newAvgCost = newQty.gt(0) ? roundTo(newValue.div(newQty), 4) : toDecimal(0);

    await tx.farmInputItem.update({
      where: { id: t.itemId },
      data: { currentQty: newQty.toFixed(3), movingAvgUnitCostNgn: newAvgCost.toFixed(4), carryingValueNgn: toMoneyString(newValue) },
    });

    // EVERY approved transaction posts. A purchase debits the store and credits
    // the payment source; a release credits the store and debits the cost
    // account the stock went to. Before this, only PURCHASE_RECEIPT posted, so
    // a spoilage write-off or a reconciliation adjustment moved the item's
    // quantity and carrying value with no journal behind it — the store ledger
    // and the store's AVCO carrying value drifted apart with each adjustment,
    // and the trial balance never saw it.
    let journalRef: string | null = null;
    const glCode = t.item.category === 'VACCINE' || t.item.category === 'MEDICATION' || t.item.category === 'DISINFECTANT'
      ? GL.VET_STORE : GL.FEED_STORE;

    if (releases) {
      if (movement.gt(0)) {
        // Where the released stock went:
        //   SPOILAGE_WRITEOFF                   → farm overhead 6120 (abnormal spoilage)
        //   FLOCK_CONSUMPTION                   → egg production cost 5130
        //   MILLING_INGREDIENT_ISSUE            → egg production cost 5130
        //   RECONCILIATION_ADJUSTMENT (short)   → farm overhead 6120 (a book shortfall)
        const debitCode = t.txType === 'FLOCK_CONSUMPTION' || t.txType === 'MILLING_INGREDIENT_ISSUE'
          ? GL.FARM_COGS
          : GL.FARM_OVERHEAD;
        const j = await postJournal(tx, {
          entryDate: t.txDate,
          sourceType: 'FARM_INPUT_TX',
          sourceId: t.id,
          memo: `Farm input ${t.txType === 'SPOILAGE_WRITEOFF' ? 'write-off' : t.txType === 'FLOCK_CONSUMPTION' ? 'flock consumption' : t.txType === 'MILLING_INGREDIENT_ISSUE' ? 'milling issue' : 'adjustment (short)'} — ${t.txRef}`,
          legs: [
            { glCode: debitCode, side: 'DEBIT', amountNgn: toMoneyString(movement), memo: `Input released — ${t.item.name}` },
            { glCode, side: 'CREDIT', amountNgn: toMoneyString(movement), memo: `Store relieved at AVCO — ${t.txRef}` },
          ],
          postedById: actor.userId,
        });
        journalRef = j?.entryRef ?? null;
      } else if (qty.lt(0) || t.txType === 'SPOILAGE_WRITEOFF') {
        // A release of stock that is carried at zero: the quantity moves, the
        // value does not, and there is no journal to post. Nothing to invent.
        journalRef = null;
      }
    } else if (t.txType === 'PURCHASE_RECEIPT') {
      // Purchase receipt: Dr 1440 (feed) or 1450 (vet / medication / disinfectant),
      // Cr 1110 (farm cash & bank) when paid by bank or cash imprest, or Cr 2110
      // (farm trade payable) when bought on supplier credit. Crediting the same
      // asset that was debited (the old fallback for cash and supplier credit)
      // netted the entry to zero, so the store's ledger never moved while the
      // item's AVCO carrying value did.
      const onCredit = t.paymentSource === 'SUPPLIER_CREDIT' || !t.paymentSource;
      const creditCode = onCredit ? GL.FARM_PAYABLE : GL.FARM_CASH;
      const j = await postJournal(tx, {
        entryDate: t.txDate,
        sourceType: 'FARM_INPUT_TX',
        sourceId: t.id,
        memo: `Farm input receipt — ${t.txRef}`,
        legs: [
          { glCode, side: 'DEBIT', amountNgn: toMoneyString(totalCost), memo: `Input receipt — ${t.item.name}` },
          { glCode: creditCode, side: 'CREDIT', amountNgn: toMoneyString(totalCost), memo: onCredit ? `Input receipt on supplier credit — ${t.txRef}` : `Input receipt paid from farm cash — ${t.txRef}` },
        ],
        postedById: actor.userId,
      });
      journalRef = j?.entryRef ?? null;
    } else {
      // MILLING_FEED_OUTPUT: finished feed is produced out of ingredients that
      // were already debited to the store, so the value moves INSIDE the store.
      // The ingredient issue posted Dr 5130 / Cr 1440; the output brings it back
      // Dr 1440 / Cr 5130, so the mill's conversion nets to zero on the cost
      // line and the feed store carries the finished bags.
      if (movement.gt(0)) {
        const j = await postJournal(tx, {
          entryDate: t.txDate,
          sourceType: 'FARM_INPUT_TX',
          sourceId: t.id,
          memo: `Farm feed mill output — ${t.txRef}`,
          legs: [
            { glCode, side: 'DEBIT', amountNgn: toMoneyString(movement), memo: `Finished feed received into store — ${t.item.name}` },
            { glCode: GL.FARM_COGS, side: 'CREDIT', amountNgn: toMoneyString(movement), memo: `Ingredients consumed by the mill — ${t.txRef}` },
          ],
          postedById: actor.userId,
        });
        journalRef = j?.entryRef ?? null;
      }
    }

    const updated = await tx.farmInputTransaction.update({ where: { id: t.id }, data: { status: 'APPROVED', approvedById: actor.userId, approvedAt: new Date() } });
    await recordAuditLog(tx, { actorId: actor.userId, actorRole: actor.role, entityType: 'FARM_INPUT_TX', entityId: t.id, action: 'APPROVE', before: { status: t.status }, after: { status: 'APPROVED', newQty: newQty.toFixed(3), movingAvgUnitCostNgn: newAvgCost.toFixed(4), journalRef, ...dualControlAuditFields(dual) } });
    return { tx: updated, journalRef };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ===========================================================================
//  5. POINT OF LAY AMORTIZATION — the monthly layer charge
// ===========================================================================

export interface AmortizationPostResult {
  batchRef: string;
  chargeNgn: string;
  journalRef: string | null;
  carryingValueAfterNgn: string;
  flooredAtResidual: boolean;
}

/**
 * Post one month's layer amortization for every LAYING flock that has a
 * frozen point-of-lay total and a live bird count. Idempotent: a flock with a
 * zero charge posts nothing.
 */
export async function postMonthlyLayerAmortization(input: { periodMonth: string; notes?: string | null }, actor: PoultryActor): Promise<{ results: AmortizationPostResult[]; totalChargeNgn: string }> {
  const monthStart = utcDay(input.periodMonth);
  const monthEnd = new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1));

  return db.$transaction(async (tx) => {
    const flocks = await tx.flockBatch.findMany({
      where: { status: 'LAYING', capitalizedPointOfLayTotalNgn: { gt: 0 }, currentLiveBirds: { gt: 0 } },
      include: { farmSite: { select: { siteCode: true } } },
    });

    const results: AmortizationPostResult[] = [];
    let totalCharge = toDecimal(0);

    for (const flock of flocks) {
      await lockRow(tx, 'flock_batches', flock.id);
      const elapsedMonths = flock.pointOfLayDate
        ? monthsBetween(flock.pointOfLayDate, monthStart)
        : 0;
      const plan = planLayerAmortization({
        capitalizedPointOfLayTotalNgn: flock.capitalizedPointOfLayTotalNgn.toString(),
        accumulatedAmortizationNgn: flock.accumulatedAmortizationNgn.toString(),
        currentLiveBirds: flock.currentLiveBirds,
        residualValuePerBirdNgn: flock.residualValuePerBirdNgn.toString(),
        expectedLayingMonths: flock.expectedLayingMonths ?? 12,
        elapsedMonths,
        memo: `Monthly layer amortization — ${flock.batchRef} (${monthStart.toISOString().slice(0, 7)})`,
      });

      if (plan.fullyAmortized) {
        results.push({ batchRef: flock.batchRef, chargeNgn: '0.00', journalRef: null, carryingValueAfterNgn: toMoneyString(plan.carryingValueAfterNgn), flooredAtResidual: plan.flooredAtResidual });
        continue;
      }

      const journal = await postJournal(tx, {
        entryDate: monthStart,
        sourceType: 'FLOCK_AMORTIZATION',
        sourceId: flock.id,
        memo: `Monthly layer amortization — ${flock.batchRef}`,
        legs: plan.legs,
        postedById: actor.userId,
      });

      await tx.flockBatch.update({
        where: { id: flock.id },
        data: {
          accumulatedAmortizationNgn: toMoneyString(toDecimal(flock.accumulatedAmortizationNgn).plus(plan.chargeNgn)),
          carryingBiologicalValueNgn: toMoneyString(plan.carryingValueAfterNgn),
          version: { increment: 1 },
        },
      });

      await recordAuditLog(tx, {
        actorId: actor.userId, actorRole: actor.role,
        entityType: 'FLOCK_BATCH', entityId: flock.id, action: 'AMORTIZE',
        after: { chargeNgn: toMoneyString(plan.chargeNgn), carryingValueAfterNgn: toMoneyString(plan.carryingValueAfterNgn), periodMonth: monthStart.toISOString().slice(0, 7), journalRef: journal?.entryRef ?? null },
      });

      totalCharge = totalCharge.plus(plan.chargeNgn);
      results.push({ batchRef: flock.batchRef, chargeNgn: toMoneyString(plan.chargeNgn), journalRef: journal?.entryRef ?? null, carryingValueAfterNgn: toMoneyString(plan.carryingValueAfterNgn), flooredAtResidual: plan.flooredAtResidual });
    }

    return { results, totalChargeNgn: toMoneyString(totalCharge) };
  }, { isolationLevel: 'Serializable', timeout: 60_000 });
}

function monthsBetween(from: Date, to: Date): number {
  return Math.max(0, (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth()));
}

// ===========================================================================
//  6. FARM GATE SALES — withdrawal check, COGS relief, double entry
// ===========================================================================

export interface CreateFarmSaleInput {
  saleRef?: string;
  farmSiteId: string;
  saleDate: string;
  customerId?: string | null;
  buyerName: string;
  buyerPhone?: string | null;
  paymentMethod: 'CASH_IMPREST' | 'BANK_TRANSFER' | 'CREDIT_INVOICE';
  receivingBankId?: string | null;
  discountNgn?: string;
  amountPaidNgn?: string;
  gatePassWaybillNo?: string | null;
  withdrawalOverride?: { clearanceRef: string } | null;
  notes?: string | null;
  lines: Array<{
    lineType: 'EGG_CRATES' | 'LIVE_BIRDS' | 'DRESSED_BIRDS' | 'SPENT_LAYERS' | 'POULTRY_MANURE' | 'EMPTY_FEED_SACKS';
    flockBatchId?: string | null;
    eggGrade?: 'JUMBO_LARGE' | 'MEDIUM' | 'SMALL_PULLET' | 'CRACKED' | 'BROKEN_SPOILED' | null;
    cratesCount?: number;
    looseEggsCount?: number;
    birdsHeadcount?: number;
    liveOrDressedWeightKg?: string;
    bagsOrUnitsCount?: number;
    unitPriceNgn: string;
  }>;
}

export async function createFarmSaleOrder(input: CreateFarmSaleInput, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    let subtotal = toDecimal(0);
    const prepared: Array<{
      lineType: CreateFarmSaleInput['lines'][number]['lineType'];
      flockBatchId: string | null;
      eggGrade: CreateFarmSaleInput['lines'][number]['eggGrade'] & string | null;
      cratesCount: number;
      looseEggsCount: number;
      totalEggsSold: number;
      birdsHeadcount: number;
      liveOrDressedWeightKg: string;
      bagsOrUnitsCount: number;
      unitPriceNgn: string;
      lineTotalNgn: string;
      cogsReliefNgn: string;
    }> = [];

    for (const line of input.lines) {
      const crates = Math.trunc(line.cratesCount ?? 0);
      const loose = Math.trunc(line.looseEggsCount ?? 0);
      const birds = Math.trunc(line.birdsHeadcount ?? 0);
      const bags = Math.trunc(line.bagsOrUnitsCount ?? 0);
      let totalEggs = 0;
      let lineTotal: Decimal;
      let cogsRelief = toDecimal(0);

      if (line.lineType === 'EGG_CRATES') {
        totalEggs = crates * 30 + loose;
        lineTotal = eggLineTotal(crates, loose, line.unitPriceNgn);
        // Egg-room stock is held per SITE AND GRADE, not per flock — so the
        // relief value must be computed whether or not a batch is named on the
        // line. Previously this was gated on `line.flockBatchId`, so an egg
        // sale without a batch walked the eggs out of the room at zero cost
        // and posted no COGS at all.
        const stock = await tx.eggRoomStock.findUnique({
          where: { farmSiteId_eggGrade: { farmSiteId: input.farmSiteId, eggGrade: line.eggGrade ?? 'JUMBO_LARGE' } },
        });
        if (!stock || stock.availableEggs < totalEggs) {
          throw new Error(`Egg room has only ${stock?.availableEggs ?? 0} ${line.eggGrade ?? 'JUMBO_LARGE'} eggs; cannot sell ${totalEggs}.`);
        }
        // Relieve the carriage in PROPORTION to the eggs sold, not at the
        // 4-dp moving average: `avg × eggs` drifts from the stock's carrying
        // value by a kobo or two, which leaves the egg-room ledger and GL 1470
        // disagreeing. Selling the whole grade relieves the whole carrying value.
        const prevCarriage = toDecimal(stock.carryingValueNgn);
        cogsRelief = totalEggs === stock.availableEggs
          ? money(prevCarriage)
          : money(prevCarriage.times(totalEggs).div(stock.availableEggs));
      } else {
        // Bird / manure / sack sales are priced per bird or per bag.
        const qty = birds > 0 ? birds : bags;
        lineTotal = money(toDecimal(line.unitPriceNgn).times(qty));
        if (birds > 0 && line.flockBatchId) {
          const batch = await tx.flockBatch.findUniqueOrThrow({ where: { id: line.flockBatchId } });
          const unitCarrying = batch.currentLiveBirds > 0
            ? toDecimal(batch.carryingBiologicalValueNgn).div(batch.currentLiveBirds)
            : toDecimal(0);
          cogsRelief = money(unitCarrying.times(birds));
        }
      }

      // Withdrawal lock: a bird/egg sale inside the window needs a vet-cleared
      // CFO/Director override. The role comes from the actor; a FARM_MANAGER
      // cannot present one (their role is not DIRECTOR/CFO).
      if (line.flockBatchId) {
        const batch = await tx.flockBatch.findUniqueOrThrow({ where: { id: line.flockBatchId } });
        const overrideRole = actor.role === 'DIRECTOR' || actor.role === 'CFO' ? actor.role : null;
        const check = checkWithdrawalLock({
          saleDate: input.saleDate,
          withdrawalUntilDate: batch.withdrawalUntilDate,
          lineType: line.lineType,
          medicatedEggs: line.lineType === 'EGG_CRATES' && Boolean(batch.withdrawalUntilDate),
          override: input.withdrawalOverride && overrideRole
            ? { role: overrideRole, clearanceRef: input.withdrawalOverride.clearanceRef }
            : null,
        });
        if (check.blocked) throw new Error(`WITHDRAWAL_LOCK: ${check.message}`);
      }

      subtotal = subtotal.plus(lineTotal);
      prepared.push({
        lineType: line.lineType,
        flockBatchId: line.flockBatchId ?? null,
        eggGrade: line.eggGrade ?? null,
        cratesCount: crates,
        looseEggsCount: loose,
        totalEggsSold: totalEggs,
        birdsHeadcount: birds,
        liveOrDressedWeightKg: toDecimal(line.liveOrDressedWeightKg ?? 0).toFixed(3),
        bagsOrUnitsCount: bags,
        unitPriceNgn: toRateString(line.unitPriceNgn),
        lineTotalNgn: toMoneyString(lineTotal),
        cogsReliefNgn: toMoneyString(cogsRelief),
      });
    }

    const discount = money(input.discountNgn ?? 0);
    const total = money(subtotal.minus(discount));
    const amountPaid = money(input.amountPaidNgn ?? 0);
    const saleRef = input.saleRef?.trim() || (await nextRef(tx, 'FSO', 'farmSaleOrder'));

    const order = await tx.farmSaleOrder.create({
      data: {
        saleRef,
        farmSiteId: input.farmSiteId,
        saleDate: utcDay(input.saleDate),
        customerId: input.customerId ?? null,
        buyerName: input.buyerName,
        buyerPhone: input.buyerPhone ?? null,
        paymentMethod: input.paymentMethod,
        receivingBankId: input.receivingBankId ?? null,
        subtotalNgn: toMoneyString(subtotal),
        discountNgn: toMoneyString(discount),
        totalAmountNgn: toMoneyString(total),
        amountPaidNgn: toMoneyString(amountPaid),
        paymentStatus: amountPaid.gte(total) && total.gt(0) ? 'PAID' : amountPaid.gt(0) ? 'PARTIALLY_PAID' : 'UNPAID',
        approvalStatus: 'PENDING',
        gatePassWaybillNo: input.gatePassWaybillNo ?? null,
        requiresExecutiveApproval: discount.gt(0) || input.paymentMethod === 'CREDIT_INVOICE',
        createdById: actor.userId,
        notes: input.notes ?? null,
        lines: { create: prepared },
      },
      include: { lines: true },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role,
      entityType: 'FARM_SALE_ORDER', entityId: order.id, action: 'CREATE',
      after: { saleRef, totalAmountNgn: toMoneyString(total), discountNgn: toMoneyString(discount), paymentMethod: input.paymentMethod, requiresExecutiveApproval: order.requiresExecutiveApproval },
    });

    return order;
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

/**
 * Approve a farm gate sale: relieve the egg-room/bird inventory at COGS and
 * post the double entry (Dr cash/receivable, Cr revenue, Dr COGS, Cr inventory).
 */
export async function approveFarmSaleOrder(input: { saleOrderId: string; justification?: string | null }, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    await lockRow(tx, 'farm_sale_orders', input.saleOrderId);
    const order = await tx.farmSaleOrder.findUniqueOrThrow({ where: { id: input.saleOrderId }, include: { lines: true } });
    if (order.approvalStatus !== 'PENDING') throw new Error(`Sale ${order.saleRef} is already ${order.approvalStatus}.`);
    // DUAL CONTROL — a gate sale relieves inventory at COGS and posts revenue;
    // the officer who raised it cannot also approve it.
    const dual = assertDualControl({
      role: actor.role, actorId: actor.userId, capturedById: order.createdById,
      justification: input.justification ?? null,
    });

    let cogsTotal = toDecimal(0);
    for (const line of order.lines) {
      cogsTotal = cogsTotal.plus(toDecimal(line.cogsReliefNgn));
      if (line.lineType === 'EGG_CRATES') {
        const grade = line.eggGrade ?? 'JUMBO_LARGE';
        const stock = await tx.eggRoomStock.findUnique({
          where: { farmSiteId_eggGrade: { farmSiteId: order.farmSiteId, eggGrade: grade } },
        });
        if (!stock) throw new Error(`Egg room has no ${grade} stock at this site.`);
        if (stock.availableEggs < line.totalEggsSold) {
          throw new Error(`Egg room has only ${stock.availableEggs} ${grade} eggs; cannot relieve ${line.totalEggsSold}.`);
        }
        const relief = toDecimal(line.cogsReliefNgn);
        await tx.eggRoomStock.update({
          where: { id: stock.id },
          data: {
            availableEggs: stock.availableEggs - line.totalEggsSold,
            carryingValueNgn: toMoneyString(Decimal.max(0, toDecimal(stock.carryingValueNgn).minus(relief))),
          },
        });
      }
      if (line.flockBatchId && (line.lineType === 'LIVE_BIRDS' || line.lineType === 'DRESSED_BIRDS' || line.lineType === 'SPENT_LAYERS')) {
        const batch = await tx.flockBatch.findUniqueOrThrow({ where: { id: line.flockBatchId } });
        const relief = toDecimal(line.cogsReliefNgn);
        await tx.flockBatch.update({
          where: { id: line.flockBatchId },
          data: {
            currentLiveBirds: Math.max(0, batch.currentLiveBirds - line.birdsHeadcount),
            cumulativeSoldBirds: { increment: line.birdsHeadcount },
            carryingBiologicalValueNgn: toMoneyString(Decimal.max(0, toDecimal(batch.carryingBiologicalValueNgn).minus(relief))),
            version: { increment: 1 },
          },
        });
      }
    }

    const revenue = toDecimal(order.totalAmountNgn);

    // Revenue split (egg lines → 4130, everything else → 4140) with the sale
    // discount allocated pro-rata; settlement to 1110/1120; COGS out of 1470
    // (eggs) and 1560 (birds). All of it is a pure function of the order, so
    // the balance is proved by construction and pinned by tests.
    const eggSubtotal = money(order.lines.filter((l) => l.lineType === 'EGG_CRATES').reduce((a, l) => a.plus(toDecimal(l.lineTotalNgn)), toDecimal(0)));
    const otherSubtotal = money(order.lines.filter((l) => l.lineType !== 'EGG_CRATES').reduce((a, l) => a.plus(toDecimal(l.lineTotalNgn)), toDecimal(0)));
    const split = splitFarmSaleRevenue({ eggSubtotalNgn: eggSubtotal, otherSubtotalNgn: otherSubtotal, discountNgn: order.discountNgn });
    const eggCogs = money(order.lines.filter((l) => l.lineType === 'EGG_CRATES').reduce((a, l) => a.plus(toDecimal(l.cogsReliefNgn)), toDecimal(0)));
    const birdCogs = money(cogsTotal.minus(eggCogs));
    const legs: JournalLeg[] = farmSaleJournalLegs({
      saleRef: order.saleRef,
      eggRevenueNgn: split.eggRevenueNgn,
      otherRevenueNgn: split.otherRevenueNgn,
      amountPaidNgn: order.amountPaidNgn,
      eggCogsNgn: eggCogs,
      birdCogsNgn: birdCogs,
    });
    const journal = await postJournal(tx, {
      entryDate: order.saleDate, sourceType: 'FARM_SALE_ORDER', sourceId: order.id,
      memo: `Farm gate sale — ${order.saleRef}`, legs, postedById: actor.userId,
    });

    const updated = await tx.farmSaleOrder.update({
      where: { id: order.id },
      data: { approvalStatus: 'APPROVED', approvedById: actor.userId, approvedAt: new Date(), version: { increment: 1 } },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role,
      entityType: 'FARM_SALE_ORDER', entityId: order.id, action: 'APPROVE',
      before: { approvalStatus: order.approvalStatus },
      after: { approvalStatus: 'APPROVED', revenueNgn: toMoneyString(revenue), cogsNgn: toMoneyString(cogsTotal), journalRef: journal?.entryRef ?? null, ...dualControlAuditFields(dual) },
    });

    return { order: updated, journal };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ===========================================================================
//  7. VACCINATION — extend the withdrawal window on completion
// ===========================================================================

export async function completeVaccination(input: { vaccinationId: string; completedDate: string; dosesAdministered: number; withdrawalDaysApplied: number; notes?: string | null }, actor: PoultryActor) {
  return db.$transaction(async (tx) => {
    const v = await tx.vaccinationSchedule.findUniqueOrThrow({ where: { id: input.vaccinationId } });
    const batch = await tx.flockBatch.findUniqueOrThrow({ where: { id: v.flockBatchId } });
    const window = extendWithdrawalWindow({
      existingUntil: batch.withdrawalUntilDate,
      logDate: input.completedDate,
      withdrawalDays: input.withdrawalDaysApplied,
    });

    const updated = await tx.vaccinationSchedule.update({
      where: { id: v.id },
      data: {
        status: 'COMPLETED',
        completedDate: utcDay(input.completedDate),
        dosesAdministered: input.dosesAdministered,
        withdrawalDaysApplied: input.withdrawalDaysApplied,
        administeredById: actor.userId,
        notes: input.notes ?? null,
      },
    });

    if (window.withdrawalUntilDate) {
      await tx.flockBatch.update({
        where: { id: batch.id },
        data: { withdrawalUntilDate: new Date(`${window.withdrawalUntilDate}T00:00:00Z`) },
      });
    }

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role,
      entityType: 'VACCINATION_SCHEDULE', entityId: v.id, action: 'COMPLETE',
      after: { completedDate: input.completedDate, withdrawalDaysApplied: input.withdrawalDaysApplied, withdrawalUntilDate: window.withdrawalUntilDate, extended: window.extended },
    });

    return { vaccination: updated, withdrawal: window };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

export { GL };


// ===========================================================================
//  7. FEED MILLING RUNS — approve (issue ingredients + receive finished feed)
// ===========================================================================

export interface ApproveMillingRunInput {
  runId: string;
  justification?: string | null;
}

export interface MillingRunApprovalResult {
  runRef: string;
  status: 'APPROVED';
  ingredientIssueRefs: string[];
  finishedFeedTxRef: string;
  totalBatchCostNgn: string;
  outputUnitCostNgn: string;
  journalRef: string | null;
}

/**
 * Approve a feed milling run.
 *
 * One transaction, everything or nothing:
 *
 *   1. `SELECT … FOR UPDATE` the run (so two approvers cannot both approve —
 *      the second reads a status that is no longer PENDING and is refused) and
 *      every ingredient item the run consumed, in a stable order;
 *   2. maker-checker — `assertDualControl` on the run's `createdById`;
 *   3. the run's own recorded masses and costs are the plan: `planMillingBatch`
 *      re-derives loss and the unit cost and refuses an impossible batch;
 *   4. the ingredient lines (already recorded as PENDING `FarmInputTransaction`
 *      rows linked to this run, `millingRunId`) are approved: each item's
 *      quantity and carrying value are relieved at its moving average (AVCO);
 *   5. the finished feed is received as ONE `MILLING_FEED_OUTPUT` transaction
 *      into the output item at the total absorbed cost — ingredient value at
 *      AVCO plus the direct milling cost;
 *   6. the run's own journal posts through `postJournal` (balanced, DB-checked);
 *   7. every step writes an immutable `AuditLog` row.
 */
export async function approveFeedMillingRun(input: ApproveMillingRunInput, actor: PoultryActor): Promise<MillingRunApprovalResult> {
  return db.$transaction(async (tx) => {
    await lockRow(tx, 'feed_milling_runs', input.runId);
    const run = await tx.feedMillingRun.findUnique({ where: { id: input.runId } });
    if (!run) throw new Error('That feed milling run no longer exists.');
    if (run.status !== 'PENDING') throw new Error(`Feed milling run ${run.runRef} is already ${run.status}.`);

    // MAKER-CHECKER — the capturer may not also approve.
    const dual = assertDualControl({
      role: actor.role, actorId: actor.userId, capturedById: run.createdById,
      justification: input.justification ?? null,
    });

    // The ingredient lines this run consumed, in a stable order so the locks
    // and the AVCO arithmetic are deterministic.
    const ingredientTxs = await tx.farmInputTransaction.findMany({
      where: { millingRunId: run.id, txType: 'MILLING_INGREDIENT_ISSUE' },
      orderBy: [{ itemId: 'asc' }, { id: 'asc' }],
      include: { item: true },
    });
    if (ingredientTxs.length === 0) {
      throw new Error(`Feed milling run ${run.runRef} has no ingredient issues recorded; nothing to consume.`);
    }
    if (ingredientTxs.some((t) => t.status !== 'PENDING')) {
      throw new Error(`Feed milling run ${run.runRef} has an ingredient issue that is already approved or rejected.`);
    }

    // Lock every ingredient item (and the output item) BEFORE reading a single
    // AVCO state, so a concurrent sale or receipt cannot interleave.
    const itemIds = [...new Set([...ingredientTxs.map((t) => t.itemId), run.outputFeedItemId])].sort();
    for (const id of itemIds) {
      const locked = await lockRow<{ id: string }>(tx, 'farm_input_items', id);
      if (!locked) throw new Error(`Feed milling run ${run.runRef} references a store item that no longer exists.`);
    }

    // ---- relieve each ingredient at its moving average ---------------------
    const issueRefs: string[] = [];
    let ingredientValue = toDecimal(0);
    for (const t of ingredientTxs) {
      const item = await tx.farmInputItem.findUniqueOrThrow({ where: { id: t.itemId } });
      const prev = avcoState(item.currentQty, item.carryingValueNgn);
      const issueKg = toDecimal(t.qtyDelta).abs();
      if (issueKg.gt(prev.qty)) {
        throw new Error(
          `Only ${prev.qty.toFixed(3)} ${item.unitOfMeasure} of ${item.name} are on hand — the run issues ${issueKg.toFixed(3)}.`,
        );
      }
      const released = avcoReleaseValue(prev.qty, prev.value, issueKg);
      const next = avcoAfterMovement(prev.qty, prev.value, issueKg.negated(), released.negated());
      await tx.farmInputItem.update({
        where: { id: item.id },
        data: {
          currentQty: next.qty.toFixed(3),
          movingAvgUnitCostNgn: next.avgCost.toFixed(4),
          carryingValueNgn: toMoneyString(next.value),
        },
      });
      await tx.farmInputTransaction.update({
        where: { id: t.id },
        data: {
          status: 'APPROVED',
          approvedById: actor.userId,
          approvedAt: new Date(),
          unitCostNgn: prev.avgCost.toFixed(4),
          totalCostNgn: toMoneyString(released),
          qtyDelta: issueKg.negated().toFixed(3),
        },
      });
      ingredientValue = ingredientValue.plus(released);
      issueRefs.push(t.txRef);
    }

    // ---- the batch plan from the run's own numbers -------------------------
    const plan = planMillingBatch({
      totalInputKg: run.totalInputIngredientsKg,
      ingredientValueNgn: ingredientValue,
      directCostNgn: run.directMillingCostNgn,
      outputKg: run.outputFinishedFeedKg,
    });

    // ---- receive the finished feed ----------------------------------------
    const outputItem = await tx.farmInputItem.findUniqueOrThrow({ where: { id: run.outputFeedItemId } });
    const outPrev = avcoState(outputItem.currentQty, outputItem.carryingValueNgn);
    const outNext = avcoAfterMovement(outPrev.qty, outPrev.value, plan.outputKg, plan.totalBatchCostNgn);
    await tx.farmInputItem.update({
      where: { id: outputItem.id },
      data: {
        currentQty: outNext.qty.toFixed(3),
        movingAvgUnitCostNgn: outNext.avgCost.toFixed(4),
        carryingValueNgn: toMoneyString(outNext.value),
      },
    });

    const outputTxRef = (await nextRef(tx, 'FIT', 'farmInputTransaction')).replace(/^FIT-/, 'FMT-');
    await tx.farmInputTransaction.create({
      data: {
        txRef: outputTxRef,
        itemId: outputItem.id,
        txType: 'MILLING_FEED_OUTPUT',
        txDate: run.millingDate,
        millingRunId: run.id,
        qtyDelta: plan.outputKg.toFixed(3),
        unitCostNgn: plan.outputUnitCostNgn.toFixed(4),
        totalCostNgn: toMoneyString(plan.totalBatchCostNgn),
        status: 'APPROVED',
        createdById: run.createdById,
        approvedById: actor.userId,
        approvedAt: new Date(),
        notes: `Finished feed from milling run ${run.runRef}.`,
      },
    });

    // ---- the run's journal ------------------------------------------------
    const legs = millingRunJournalLegs({
      runRef: run.runRef,
      totalBatchCostNgn: plan.totalBatchCostNgn,
      ingredientValueNgn: plan.ingredientValueNgn,
      directCostNgn: plan.directCostNgn,
    });
    const journal = legs.length > 0
      ? await postJournal(tx, {
          entryDate: run.millingDate,
          sourceType: 'FEED_MILLING_RUN',
          sourceId: run.id,
          memo: `Feed milling run ${run.runRef} — ${plan.totalInputKg.toFixed(0)} kg in, ${plan.outputKg.toFixed(0)} kg finished feed out`,
          legs,
          postedById: actor.userId,
        })
      : null;

    const updated = await tx.feedMillingRun.update({
      where: { id: run.id },
      data: {
        status: 'APPROVED',
        approvedById: actor.userId,
        approvedAt: new Date(),
        totalBatchCostNgn: toMoneyString(plan.totalBatchCostNgn),
        computedOutputUnitCostNgn: plan.outputUnitCostNgn.toFixed(4),
        millingLossKg: plan.lossKg.toFixed(3),
      },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role,
      entityType: 'FEED_MILLING_RUN', entityId: run.id, action: 'APPROVE',
      before: { status: run.status },
      after: {
        status: 'APPROVED',
        runRef: run.runRef,
        ingredientIssueRefs: issueRefs,
        finishedFeedTxRef: outputTxRef,
        ingredientValueNgn: toMoneyString(plan.ingredientValueNgn),
        directCostNgn: toMoneyString(plan.directCostNgn),
        totalBatchCostNgn: toMoneyString(plan.totalBatchCostNgn),
        outputKg: plan.outputKg.toFixed(3),
        outputUnitCostNgn: plan.outputUnitCostNgn.toFixed(4),
        journalRef: journal?.entryRef ?? null,
        ...dualControlAuditFields(dual),
      },
    });

    return {
      runRef: updated.runRef,
      status: 'APPROVED',
      ingredientIssueRefs: issueRefs,
      finishedFeedTxRef: outputTxRef,
      totalBatchCostNgn: toMoneyString(plan.totalBatchCostNgn),
      outputUnitCostNgn: plan.outputUnitCostNgn.toFixed(4),
      journalRef: journal?.entryRef ?? null,
    };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

export interface RejectMillingRunInput {
  runId: string;
  reason: string;
  justification?: string | null;
}

/**
 * Reject a feed milling run. Nothing moves: the run is marked REJECTED, its
 * pending ingredient issues are cancelled (not approved, so no stock is
 * relieved), the reason is recorded on the run's `notes` AND in the audit row,
 * and the queue stops showing it. The reason is what `/farm/feed-vet` and the
 * farm-house queue display, so it is required and non-empty.
 */
export async function rejectFeedMillingRun(input: RejectMillingRunInput, actor: PoultryActor) {
  const reason = input.reason.trim();
  if (reason.length < 3) throw new Error('A rejection needs a reason of at least 3 characters.');

  return db.$transaction(async (tx) => {
    await lockRow(tx, 'feed_milling_runs', input.runId);
    const run = await tx.feedMillingRun.findUnique({ where: { id: input.runId } });
    if (!run) throw new Error('That feed milling run no longer exists.');
    if (run.status !== 'PENDING') throw new Error(`Feed milling run ${run.runRef} is already ${run.status}.`);

    const dual = assertDualControl({
      role: actor.role, actorId: actor.userId, capturedById: run.createdById,
      justification: input.justification ?? null,
    });

    const cancelled = await tx.farmInputTransaction.updateMany({
      where: { millingRunId: run.id, status: 'PENDING' },
      data: { status: 'CANCELLED' },
    });

    const updated = await tx.feedMillingRun.update({
      where: { id: run.id },
      data: {
        status: 'REJECTED',
        approvedById: actor.userId,
        approvedAt: new Date(),
        notes: `REJECTED: ${reason}${run.notes ? ` | ${run.notes}` : ''}`,
      },
    });

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role,
      entityType: 'FEED_MILLING_RUN', entityId: run.id, action: 'REJECT',
      before: { status: run.status },
      after: { status: 'REJECTED', reason, cancelledIngredientIssues: cancelled.count, ...dualControlAuditFields(dual) },
    });

    return { run: updated, reason, cancelledIngredientIssues: cancelled.count };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}

// ===========================================================================
//  8. FEED MILLING RUNS — create (the draft that the approval queue reads)
// ===========================================================================
//
//  `approveFeedMillingRun` relieves the run's ingredient lines from the store
//  and receives the finished feed. This is the other half: without a writer no
//  run could ever be raised, so the queue was structurally empty. A run is a
//  DRAFT of intent — it records the recipe (which ingredients, how much of
//  each) and the expected yield, and creates one PENDING
//  `MILLING_INGREDIENT_ISSUE` line per ingredient linked by `millingRunId`.
//  NOTHING moves in the store or the ledger until approval: the item's AVCO is
//  only relieved when the approver's transaction runs, so a rejected draft
//  leaves the store untouched.

export interface CreateMillingRunInput {
  farmSiteId: string;
  millingDate: string;
  outputFeedItemId: string;
  /** One line per ingredient: the item and the KG issued into the mill. */
  ingredients: Array<{ itemId: string; qtyKg: string }>;
  /** KG of finished feed expected out. Must be ≤ the ingredients in. */
  outputKg: string;
  directMillingCostNgn?: string;
  notes?: string | null;
  runRef?: string;
}

export interface CreatedMillingRun {
  id: string;
  runRef: string;
  status: 'PENDING';
  totalInputKg: string;
  outputKg: string;
  directCostNgn: string;
  ingredientTxs: Array<{ id: string; txRef: string; itemId: string; qtyKg: string }>;
}

export async function createFeedMillingRun(input: CreateMillingRunInput, actor: PoultryActor): Promise<CreatedMillingRun> {
  const lines = input.ingredients.filter((l) => l.itemId && toDecimal(l.qtyKg).gt(0));
  if (lines.length === 0) throw new Error('A milling run needs at least one ingredient with a positive weight.');
  if (lines.length > 12) throw new Error('A milling run may not exceed 12 ingredient lines.');

  const totalInputKg = roundKg(lines.reduce((sum, l) => sum.plus(toDecimal(l.qtyKg)), ZERO_DECIMAL));
  const outputKg = roundKg(input.outputKg);
  const directCost = money(input.directMillingCostNgn ?? 0);

  // The same plan function the approver uses — an impossible batch is refused
  // at capture time, not three days later in the queue.
  const plan = planMillingBatch({
    totalInputKg,
    ingredientValueNgn: '0',
    directCostNgn: directCost,
    outputKg,
  });

  return db.$transaction(async (tx) => {
    // Every item (ingredients + the finished-feed item) must exist, belong to
    // the run's site, be active, and be of the right category. Lock ingredients
    // in a stable order so a concurrent approval cannot interleave.
    const ingredientIds = [...new Set(lines.map((l) => l.itemId))].sort();
    for (const id of ingredientIds) {
      const locked = await lockRow<{ id: string }>(tx, 'farm_input_items', id);
      if (!locked) throw new Error('One of the ingredient items no longer exists.');
    }
    const items = await tx.farmInputItem.findMany({
      where: { id: { in: [...new Set([...ingredientIds, input.outputFeedItemId])] } },
      select: { id: true, name: true, category: true, unitOfMeasure: true, isActive: true, farmSiteId: true, currentQty: true, movingAvgUnitCostNgn: true },
    });
    const byId = new Map(items.map((i) => [i.id, i]));
    if (items.length !== new Set([...ingredientIds, input.outputFeedItemId]).size) {
      throw new Error('A milling run references a store item that does not exist.');
    }
    for (const i of items) {
      if (!i.isActive) throw new Error(`${i.name} is inactive and cannot be milled.`);
      if (i.farmSiteId !== input.farmSiteId) {
        throw new Error(`${i.name} belongs to a different farm site from the milling run.`);
      }
      if (i.unitOfMeasure.trim().toUpperCase() !== 'KG') {
        throw new Error(`${i.name} is measured in ${i.unitOfMeasure}; milling weights must be in KG.`);
      }
    }
    const outputItem = byId.get(input.outputFeedItemId)!;
    if (outputItem.category !== 'FINISHED_FEED') {
      throw new Error(`${outputItem.name} is not a finished-feed item (its category is ${outputItem.category.replaceAll('_', ' ').toLowerCase()}).`);
    }
    for (const l of lines) {
      if (l.itemId === input.outputFeedItemId) {
        throw new Error('The finished-feed item cannot also be an ingredient of the same run.');
      }
      if (byId.get(l.itemId)!.category === 'FINISHED_FEED') {
        throw new Error(`${byId.get(l.itemId)!.name} is already finished feed — a run mills raw ingredients.`);
      }
    }

    // Same duplicate-ingredient guard as the recipe: consolidate, then verify
    // there is stock for each line at raise time (a warning-in-advance: the
    // approver re-checks against the then-current AVCO quantity).
    const merged = new Map<string, Decimal>();
    for (const l of lines) merged.set(l.itemId, (merged.get(l.itemId) ?? ZERO_DECIMAL).plus(toDecimal(l.qtyKg)));
    for (const [itemId, qty] of merged) {
      const item = byId.get(itemId)!;
      if (qty.gt(toDecimal(item.currentQty))) {
        throw new Error(
          `Only ${toDecimal(item.currentQty).toFixed(3)} KG of ${item.name} are on hand — the run issues ${qty.toFixed(3)}.`,
        );
      }
    }

    const runRef = input.runRef?.trim() || (await nextRef(tx, 'FMT', 'feedMillingRun'));
    const run = await tx.feedMillingRun.create({
      data: {
        runRef,
        farmSiteId: input.farmSiteId,
        millingDate: utcDay(input.millingDate),
        outputFeedItemId: input.outputFeedItemId,
        totalInputIngredientsKg: plan.totalInputKg.toFixed(3),
        outputFinishedFeedKg: plan.outputKg.toFixed(3),
        millingLossKg: plan.lossKg.toFixed(3),
        directMillingCostNgn: toMoneyString(plan.directCostNgn),
        // The batch cost can only be known at approval, when the ingredients
        // are valued at their then-current AVCO. The draft carries the direct
        // cost only; `approveFeedMillingRun` overwrites all three figures.
        totalBatchCostNgn: toMoneyString(plan.directCostNgn),
        computedOutputUnitCostNgn: '0.0000',
        status: 'PENDING',
        notes: input.notes?.trim() || null,
        createdById: actor.userId,
      },
    });

    const ingredientTxs: CreatedMillingRun['ingredientTxs'] = [];
    for (const [itemId, qty] of merged) {
      const item = byId.get(itemId)!;
      const txRef = (await nextRef(tx, 'FIT', 'farmInputTransaction')).replace(/^FIT-/, 'FMI-');
      const created = await tx.farmInputTransaction.create({
        data: {
          txRef,
          itemId,
          txType: 'MILLING_INGREDIENT_ISSUE',
          txDate: utcDay(input.millingDate),
          millingRunId: run.id,
          // Signed negative (an issue), but valued only at approval: the
          // unit cost is the item's AVCO at that moment, which is not known
          // now. The draft carries the current average as an estimate so the
          // queue can show an indicative value; approval overwrites both
          // `unitCostNgn` and `totalCostNgn` with the released AVCO.
          qtyDelta: qty.negated().toFixed(3),
          unitCostNgn: toRateString(toDecimal(item.movingAvgUnitCostNgn)),
          totalCostNgn: toMoneyString(money(qty.times(toDecimal(item.movingAvgUnitCostNgn)))),
          status: 'PENDING',
          createdById: actor.userId,
          notes: `Ingredient for milling run ${runRef} (${item.name}).`,
        },
      });
      ingredientTxs.push({ id: created.id, txRef: created.txRef, itemId, qtyKg: qty.toFixed(3) });
    }

    await recordAuditLog(tx, {
      actorId: actor.userId, actorRole: actor.role,
      entityType: 'FEED_MILLING_RUN', entityId: run.id, action: 'CREATE',
      after: {
        runRef, farmSiteId: input.farmSiteId, millingDate: input.millingDate,
        totalInputKg: plan.totalInputKg.toFixed(3), outputKg: plan.outputKg.toFixed(3),
        lossKg: plan.lossKg.toFixed(3), directCostNgn: toMoneyString(plan.directCostNgn),
        ingredientCount: ingredientTxs.length, ingredientTxRefs: ingredientTxs.map((t) => t.txRef),
      },
    });

    return {
      id: run.id,
      runRef,
      status: 'PENDING',
      totalInputKg: plan.totalInputKg.toFixed(3),
      outputKg: plan.outputKg.toFixed(3),
      directCostNgn: toMoneyString(plan.directCostNgn),
      ingredientTxs,
    };
  }, { isolationLevel: 'Serializable', timeout: 30_000 });
}
