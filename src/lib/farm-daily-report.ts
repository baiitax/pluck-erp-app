/**
 * ============================================================================
 *  FARM DAILY REPORT — the frozen, shareable record of one farm day
 *  ---------------------------------------------------------------------------
 *  One report = one calendar day (UTC) for the poultry division. It is built
 *  from the operational tables the Farm Manager actually fills in — the flock
 *  intake register, the pen logs, the egg collections, the gate sales and the
 *  farm's own expenses — and then FROZEN into a `FarmDailyReport` row.
 *
 *  Why a frozen snapshot rather than a live read:
 *
 *    • A report sent to management must never change underneath them. If a pen
 *      log is corrected tomorrow, the report for yesterday still says what it
 *      said; re-generating the day creates version 2 and supersedes version 1.
 *    • The archive is a real list of documents — "every report we have issued"
 *      — which a live query cannot be.
 *
 *  This module is PURE (no Prisma, no dates captured): the loader lives in
 *  `src/lib/queries/farm-daily-report.ts`, the persistence in
 *  `src/actions/farm-report.ts`. Everything here is testable without a DB.
 * ============================================================================
 */

import { Decimal, moneyNGN, roundTo, toDecimal } from '@/lib/money';
import { eggsToCrates } from '@/services/poultry-engine';

/** The sections that make up a frozen report body. */
export type DailyReportPayload = {
  /** Headline: how many birds stood on the farm at the close of the day. */
  headline: {
    closingBirds: number;
    intakeHeads: number;
    mortality: number;
    culled: number;
    liveFlocks: number;
    daysLogs: number;
  };
  /** Per-flock morning/evening line: the heart of the day's record. */
  flocks: Array<{
    batchRef: string;
    flockType: string;
    status: string;
    house: string;
    ageWeeks: number | null;
    openingBirds: number;
    intakeToday: number;
    mortality: number;
    culled: number;
    closingBirds: number;
    mortalityPct: string;
    abnormal: boolean;
    feedKg: string;
    medicationCostNgn: string;
    eggsCollected: number;
    goodSalableEggs: number;
    henDayPct: string;
    notes: string;
  }>;
  /** Eggs rolled up for the day (only approved/settled rows are money). */
  eggs: {
    collected: number;
    goodSalable: number;
    cracked: number;
    broken: number;
    crateDisplay: string;
    /** Average hen-day % across the day's egg collections. */
    avgHenDayPct: string;
    rows: Array<{ collectionRef: string; batchRef: string; totalEggs: number; goodEggs: number; henDayPct: string }>;
  };
  /** Feed and vet drawn that day. */
  feedVet: {
    feedConsumedKg: string;
    medicationCostNgn: string;
    inputReceiptsNgn: string;
    inputReceipts: number;
  };
  /** The cash the day produced and the cash it spent. */
  cash: {
    gateSalesNgn: string;
    gateSalesCount: number;
    pendingSalesNgn: string;
    pendingSalesCount: number;
    farmExpensesNgn: string;
    farmExpensesCount: number;
  };
  /** What the farm was worth at the close of the day (IAS 41 + IAS 2). */
  valuation: {
    biologicalAssetsNgn: string;
    eggRoomStockNgn: string;
    feedVetStoreNgn: string;
    farmValuationNgn: string;
  };
  /** Things a manager should be told about the day, in plain words. */
  alerts: Array<{ level: 'CRITICAL' | 'WARNING' | 'INFO'; message: string }>;
  /** The exact tables and columns behind every figure above. */
  sources: string[];
};

/** A frozen report row, as both the archive list and the PDF see it. */
export interface FarmDailyReportRecord {
  id: string;
  reportRef: string;
  reportDate: string;
  version: number;
  status: string;
  siteLabel: string;
  totalIntakeHeads: number;
  closingBirds: number;
  totalMortality: number;
  totalCulled: number;
  eggsCollected: number;
  goodSalableEggs: number;
  henDayPct: string;
  gateSalesNgn: string;
  farmExpensesNgn: string;
  biologicalValueNgn: string;
  eggRoomValueNgn: string;
  alertCount: number;
  preparedByName: string | null;
  generatedAt: string;
  payload: DailyReportPayload;
}

/** A single pen log row, already narrowed to what the report reads. */
export interface DailyLogInput {
  batchRef: string;
  flockType: string;
  status: string;
  house: string;
  logDate: string;
  ageInWeeks: number;
  openingBirds: number;
  mortalityCount: number;
  culledCount: number;
  closingBirds: number;
  isAbnormalMortality: boolean;
  feedConsumedKg: string;
  medicationCostNgn: string;
  notes: string | null;
}

export interface DailyEggInput {
  collectionRef: string;
  batchRef: string;
  totalEggsCollected: number;
  goodSalableEggs: number;
  crackedEggs: number;
  brokenSpoiledEggs: number;
  henDayProductionPct: string;
  /**
   * The flock's live hen count at the collection. Optional so an existing
   * caller or a stored payload keeps working; when present the day's hen-day is
   * computed from the TOTAL eggs over the hens rather than from the last row.
   */
  openingLiveHens?: number;
}

export interface DailyIntakeInput {
  batchRef: string;
  flockType: string;
  status: string;
  house: string;
  intakeDate: string;
  initialBirdCount: number;
  currentLiveBirds: number;
  carryingBiologicalValueNgn: string;
}

export interface DailySaleInput {
  saleRef: string;
  buyer: string;
  totalAmountNgn: string;
  approvalStatus: string;
}

export interface DailyExpenseInput {
  totalAmountNgn: string;
}

/**
 * One report's figures, computed from already-read rows.
 *
 * Pure so the same function can be called by the loader (to build the payload
 * for freezing) and by a test (to pin the arithmetic).
 */
export function buildDailyReportPayload(input: {
  reportDate: string;
  siteLabel: string;
  logs: DailyLogInput[];
  eggs: DailyEggInput[];
  intakes: DailyIntakeInput[];
  sales: DailySaleInput[];
  expenses: DailyExpenseInput[];
  inputReceiptsNgn: string;
  inputReceipts: number;
  eggRoomValueNgn: string;
  feedVetStoreNgn: string;
  biologicalAssetsNgn: string;
  pendingSalesNgn: string;
  pendingSalesCount: number;
  abnormalThresholdPct: string;
  /** Farm expenses for the day that carry no farm site (single-site reports). */
  unattributedExpensesNgn?: string;
  unattributedExpenseCount?: number;
}): DailyReportPayload {
  const sumDec = (values: string[]) => values.reduce((a, v) => a.plus(toDecimal(v)), new Decimal(0));
  const scaled = (v: Decimal) => moneyNGN(v.toFixed(2), { code: false }).replace('NGN', '').trim();

  // ---- Per-flock line ----
  const flockRows = new Map<string, DailyReportPayload['flocks'][number]>();
  // Hen-day is a RATIO, so it cannot be "last row wins" when a batch has more
  // than one egg collection on the same date (a morning shift and an evening
  // shift each write a row). Keeping the two halves lets the flock line report
  // total eggs ÷ opening hens for the day, and lets the report's own average
  // be weighted the same way instead of an average-of-averages.
  const henDayParts = new Map<string, { eggs: number; hens: number }>();
  for (const l of input.logs) {
    const existing = flockRows.get(l.batchRef);
    const mortalityPct = l.openingBirds > 0
      ? toDecimal(l.mortalityCount + l.culledCount).div(l.openingBirds).times(100).toFixed(2)
      : '0.00';
    const feed = toDecimal(l.feedConsumedKg);
    const med = toDecimal(l.medicationCostNgn);
    if (existing) {
      existing.mortality += l.mortalityCount;
      existing.culled += l.culledCount;
      existing.closingBirds = l.closingBirds;
      existing.feedKg = toDecimal(existing.feedKg).plus(feed).toFixed(3);
      existing.medicationCostNgn = toDecimal(existing.medicationCostNgn).plus(med).toFixed(2);
      existing.abnormal = existing.abnormal || l.isAbnormalMortality;
      existing.notes = existing.notes || (l.notes ?? '');
      existing.mortalityPct = existing.openingBirds > 0
        ? toDecimal(existing.mortality + existing.culled).div(existing.openingBirds).times(100).toFixed(2)
        : '0.00';
    } else {
      flockRows.set(l.batchRef, {
        batchRef: l.batchRef,
        flockType: l.flockType,
        status: l.status,
        house: l.house,
        ageWeeks: l.ageInWeeks,
        openingBirds: l.openingBirds,
        intakeToday: 0,
        mortality: l.mortalityCount,
        culled: l.culledCount,
        closingBirds: l.closingBirds,
        mortalityPct,
        abnormal: l.isAbnormalMortality,
        feedKg: feed.toFixed(3),
        medicationCostNgn: med.toFixed(2),
        eggsCollected: 0,
        goodSalableEggs: 0,
        henDayPct: '0.00',
        notes: l.notes ?? '',
      });
    }
  }

  // ---- Eggs, folded into the flock line ----
  for (const e of input.eggs) {
    const row = flockRows.get(e.batchRef);
    const acc = henDayParts.get(e.batchRef) ?? { eggs: 0, hens: 0 };
    acc.eggs += e.totalEggsCollected;
    acc.hens = Math.max(acc.hens, e.openingLiveHens ?? 0);
    henDayParts.set(e.batchRef, acc);
    if (row) {
      row.eggsCollected += e.totalEggsCollected;
      row.goodSalableEggs += e.goodSalableEggs;
      row.henDayPct = e.henDayProductionPct;
    } else {
      flockRows.set(e.batchRef, {
        batchRef: e.batchRef, flockType: '—', status: '—', house: '—', ageWeeks: null,
        openingBirds: 0, intakeToday: 0, mortality: 0, culled: 0, closingBirds: 0,
        mortalityPct: '0.00', abnormal: false, feedKg: '0.000', medicationCostNgn: '0.00',
        eggsCollected: e.totalEggsCollected, goodSalableEggs: e.goodSalableEggs,
        henDayPct: e.henDayProductionPct, notes: '',
      });
    }
  }

  // ---- Intakes that landed today (the headcount that arrived) ----
  for (const i of input.intakes) {
    const row = flockRows.get(i.batchRef);
    if (row) {
      row.intakeToday = i.initialBirdCount;
      row.flockType = i.flockType;
      row.status = i.status;
      row.house = i.house;
      row.openingBirds = 0;
      row.closingBirds = i.currentLiveBirds || i.initialBirdCount;
      row.ageWeeks = 0;
    } else {
      flockRows.set(i.batchRef, {
        batchRef: i.batchRef, flockType: i.flockType, status: i.status, house: i.house,
        ageWeeks: 0, openingBirds: 0, intakeToday: i.initialBirdCount, mortality: 0, culled: 0,
        closingBirds: i.currentLiveBirds || i.initialBirdCount, mortalityPct: '0.00', abnormal: false,
        feedKg: '0.000', medicationCostNgn: '0.00', eggsCollected: 0, goodSalableEggs: 0,
        henDayPct: '0.00', notes: '',
      });
    }
  }

  // A batch can have more than one collection on the same date; the flock line
  // previously showed whichever row was folded last. Where the hen count is
  // known, report the day's hen-day as TOTAL eggs ÷ opening hens, which is what
  // hen-day means: a morning shift of 1,000 eggs from 5,000 hens and an evening
  // shift of 1,100 from the same 5,000 is 42.00%, not the 22.00% the second row
  // alone said. Falls back to the row's own figure when the hen count is absent.
  for (const [batchRef, acc] of henDayParts) {
    const row = flockRows.get(batchRef);
    if (!row || acc.hens <= 0) continue;
    row.henDayPct = roundTo(new Decimal(acc.eggs).div(acc.hens).times(100), 2).toFixed(2);
  }

  const flocks = [...flockRows.values()].sort((a, b) => a.batchRef.localeCompare(b.batchRef));

  // ---- Headline ----
  const intakeHeads = input.intakes.reduce((a, i) => a + i.initialBirdCount, 0);
  const mortality = input.logs.reduce((a, l) => a + l.mortalityCount, 0);
  const culled = input.logs.reduce((a, l) => a + l.culledCount, 0);
  const closingBirds = flocks.reduce((a, f) => a + f.closingBirds, 0);
  const daysLogs = new Set(input.logs.map((l) => l.logDate)).size;

  // ---- Eggs ----
  const collected = input.eggs.reduce((a, e) => a + e.totalEggsCollected, 0);
  const goodSalable = input.eggs.reduce((a, e) => a + e.goodSalableEggs, 0);
  const cracked = input.eggs.reduce((a, e) => a + e.crackedEggs, 0);
  const broken = input.eggs.reduce((a, e) => a + e.brokenSpoiledEggs, 0);
  const crates = eggsToCrates(collected);

  // ---- Cash ----
  const approvedSales = input.sales.filter((s) => s.approvalStatus === 'APPROVED');
  const gateSalesNgn = sumDec(approvedSales.map((s) => s.totalAmountNgn));
  const farmExpensesNgn = sumDec(input.expenses.map((e) => e.totalAmountNgn));

  // ---- Feed & vet ----
  const feedConsumedKg = sumDec(input.logs.map((l) => l.feedConsumedKg));
  const medicationCostNgn = sumDec(input.logs.map((l) => l.medicationCostNgn));

  // ---- Valuation ----
  const bio = toDecimal(input.biologicalAssetsNgn);
  const eggRoom = toDecimal(input.eggRoomValueNgn);
  const store = toDecimal(input.feedVetStoreNgn);
  const farmValuation = bio.plus(eggRoom).plus(store);

  // ---- Alerts — plain sentences a manager can act on ----
  const alerts: DailyReportPayload['alerts'] = [];
  const threshold = toDecimal(input.abnormalThresholdPct);
  for (const f of flocks) {
    if (f.abnormal) {
      alerts.push({
        level: 'CRITICAL',
        message: `${f.batchRef}: abnormal mortality recorded (${f.mortality} dead, ${f.mortalityPct}% of the pen) — a write-off to 5140 is due at approval.`,
      });
    } else if (toDecimal(f.mortalityPct).gt(threshold) && f.openingBirds > 0) {
      alerts.push({
        level: 'WARNING',
        message: `${f.batchRef}: mortality ${f.mortalityPct}% is above the ${threshold.toFixed(2)}% daily cap.`,
      });
    }
    if (f.openingBirds > 0 && toDecimal(f.mortalityPct).eq(0) && f.eggsCollected === 0 && f.status === 'LAYING') {
      alerts.push({ level: 'INFO', message: `${f.batchRef}: laying flock but no eggs collected today.` });
    }
    if (f.status === 'LAYING' && f.eggsCollected > 0 && toDecimal(f.henDayPct).lt(60)) {
      alerts.push({ level: 'WARNING', message: `${f.batchRef}: hen-day production ${f.henDayPct}% is below 60%.` });
    }
  }
  if (input.logs.length === 0 && input.eggs.length === 0 && input.intakes.length === 0) {
    alerts.push({ level: 'WARNING', message: 'No pen log, egg collection or intake was recorded for this day.' });
  }
  if (input.pendingSalesCount > 0) {
    alerts.push({
      level: 'WARNING',
      message: `${input.pendingSalesCount} gate sale(s) worth ${scaled(toDecimal(input.pendingSalesNgn))} are still awaiting approval and are NOT counted in the day's cash.`,
    });
  }
  // A single-site report only counts its own site's expenses. Rows with no farm
  // site (raised before the column existed, or by someone with no farm-manager
  // record) are excluded — say so, with the figure, so the reader knows the
  // day's spend line is incomplete rather than believing it is whole.
  if ((input.unattributedExpenseCount ?? 0) > 0) {
    alerts.push({
      level: 'WARNING',
      message: `${input.unattributedExpenseCount} farm expense(s) worth ${scaled(toDecimal(input.unattributedExpensesNgn ?? '0'))} are not attributed to any farm site and are EXCLUDED from this site's figure. Assign them a site to include them.`,
    });
  }
  const unapprovedEggs = input.eggs.filter((e) => e.totalEggsCollected > 0).length - input.eggs.filter((e) => e.goodSalableEggs > 0).length;
  if (unapprovedEggs > 0 && broken + cracked > 0) {
    alerts.push({ level: 'INFO', message: `${broken + cracked} egg(s) were cracked or broken in collection and never reached the egg room.` });
  }

  const sources = [
    'flock_batches (intake_date, initial_bird_count, current_live_birds, carrying_biological_value_ngn)',
    'daily_flock_logs (log_date, opening_birds, mortality_count, culled_count, closing_birds, feed_consumed_kg, medication_cost_ngn, is_abnormal_mortality)',
    'daily_egg_collections (collection_date, total_eggs_collected, good_salable_eggs, cracked_eggs, broken_spoiled_eggs, hen_day_production_pct)',
    'egg_room_stocks (carrying_value_ngn)',
    'farm_input_items (carrying_value_ngn)',
    'farm_input_transactions (tx_date, total_cost_ngn)',
    'farm_sale_orders (sale_date, total_amount_ngn, approval_status)',
    'expenses (division = POULTRY_FARM, expense_date, total_amount_ngn)',
  ];

  return {
    headline: {
      closingBirds,
      intakeHeads,
      mortality,
      culled,
      liveFlocks: flocks.filter((f) => f.status !== 'DEPLETED' && f.status !== 'REJECTED').length,
      daysLogs,
    },
    flocks,
    eggs: {
      collected,
      goodSalable,
      cracked,
      broken,
      crateDisplay: `${crates.crates} crate${crates.crates === 1 ? '' : 's'}${crates.loose ? ` + ${crates.loose} loose` : ''}`,
      // Weighted across collections, not an average of percentages: a 5,000-hen
      // house and a 200-hen house must not count equally just because each has
      // one row. Weight is the hen count where known, else the eggs collected.
      avgHenDayPct: (() => {
        if (input.eggs.length === 0) return '0.00';
        let weighted = new Decimal(0);
        let weight = new Decimal(0);
        for (const e of input.eggs) {
          const w = e.openingLiveHens && e.openingLiveHens > 0 ? e.openingLiveHens : e.totalEggsCollected;
          weighted = weighted.plus(toDecimal(e.henDayProductionPct).times(w));
          weight = weight.plus(w);
        }
        return weight.gt(0) ? weighted.div(weight).toFixed(2) : '0.00';
      })(),
      rows: input.eggs.map((e) => ({
        collectionRef: e.collectionRef,
        batchRef: e.batchRef,
        totalEggs: e.totalEggsCollected,
        goodEggs: e.goodSalableEggs,
        henDayPct: e.henDayProductionPct,
      })),
    },
    feedVet: {
      feedConsumedKg: feedConsumedKg.toFixed(3),
      medicationCostNgn: medicationCostNgn.toFixed(2),
      inputReceiptsNgn: toDecimal(input.inputReceiptsNgn).toFixed(2),
      inputReceipts: input.inputReceipts,
    },
    cash: {
      gateSalesNgn: gateSalesNgn.toFixed(2),
      gateSalesCount: approvedSales.length,
      pendingSalesNgn: toDecimal(input.pendingSalesNgn).toFixed(2),
      pendingSalesCount: input.pendingSalesCount,
      farmExpensesNgn: farmExpensesNgn.toFixed(2),
      farmExpensesCount: input.expenses.length,
    },
    valuation: {
      biologicalAssetsNgn: bio.toFixed(2),
      eggRoomStockNgn: eggRoom.toFixed(2),
      feedVetStoreNgn: store.toFixed(2),
      farmValuationNgn: farmValuation.toFixed(2),
    },
    alerts,
    sources,
  };
}

/** How many alerts of each level the payload carries. */
export function alertCount(payload: DailyReportPayload): number {
  return payload.alerts.length;
}

/** Reference for a report of a given day + version, e.g. `FDR-2026-11-09-V1`. */
export function reportRef(reportDate: string, version: number): string {
  return `FDR-${reportDate}-V${version}`;
}

/**
 * Human sentences the report opens with — a one-paragraph executive summary
 * written from the numbers, so the reader knows what the day was without
 * reading the tables.
 */
export function dailyReportNarrative(record: Pick<FarmDailyReportRecord, 'reportDate' | 'siteLabel' | 'payload' | 'status' | 'version'>): string[] {
  const p = record.payload;
  const h = p.headline;
  const lines: string[] = [];
  const day = new Date(`${record.reportDate}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'long', day: '2-digit', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
  lines.push(`${day} — ${record.siteLabel}.`);
  const movements: string[] = [];
  if (h.intakeHeads > 0) movements.push(`${h.intakeHeads.toLocaleString()} head brought onto the farm`);
  if (h.mortality > 0) movements.push(`${h.mortality.toLocaleString()} died`);
  if (h.culled > 0) movements.push(`${h.culled.toLocaleString()} culled`);
  const movementSentence = movements.length > 0 ? `Bird movement: ${movements.join(', ')}.` : 'No bird movement was recorded.';
  lines.push(`${movementSentence} Closing population ${h.closingBirds.toLocaleString()} birds across ${h.liveFlocks} live flock(s).`);
  if (p.eggs.collected > 0) {
    lines.push(`The pens produced ${p.eggs.collected.toLocaleString()} eggs (${p.eggs.crateDisplay}); ${p.eggs.goodSalable.toLocaleString()} were good and salable.`);
  } else {
    lines.push('No egg collection was recorded.');
  }
  lines.push(`Farm gate sales recognized today: ${moneyNGN(p.cash.gateSalesNgn, { code: false })} across ${p.cash.gateSalesCount} approved order(s); farm expenses ${moneyNGN(p.cash.farmExpensesNgn, { code: false })}.`);
  lines.push(`Carrying value at the close: biological assets ${moneyNGN(p.valuation.biologicalAssetsNgn, { code: false })}, egg room ${moneyNGN(p.valuation.eggRoomStockNgn, { code: false })}, feed and vet store ${moneyNGN(p.valuation.feedVetStoreNgn, { code: false })} — farm valuation ${moneyNGN(p.valuation.farmValuationNgn, { code: false })}.`);
  if (p.alerts.length > 0) {
    lines.push(`${p.alerts.length} alert(s) raised for this day — see the Alerts section below.`);
  }
  if (record.version > 1) {
    lines.push(`This is version ${record.version} of the report for ${record.reportDate}; earlier versions are kept and marked superseded.`);
  }
  return lines;
}
