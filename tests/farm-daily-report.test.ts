import { describe, expect, it } from 'vitest';

import {
  buildDailyReportPayload,
  dailyReportNarrative,
  reportRef,
  type DailyLogInput,
} from '@/lib/farm-daily-report';

const log = (over: Partial<DailyLogInput> = {}): DailyLogInput => ({
  batchRef: 'FLK-2026-0001', flockType: 'LAYER', status: 'LAYING', house: 'H-KANO-01',
  logDate: '2026-11-09', ageInWeeks: 30, openingBirds: 1000, mortalityCount: 3, culledCount: 0,
  closingBirds: 997, isAbnormalMortality: false, feedConsumedKg: '120.500', medicationCostNgn: '0.00',
  notes: null, ...over,
});

const base = {
  reportDate: '2026-11-09',
  siteLabel: 'FRM-KANO-01 — Kano Farm',
  sales: [], expenses: [], intakes: [], eggs: [], logs: [],
  inputReceiptsNgn: '0.00', inputReceipts: 0,
  eggRoomValueNgn: '0.00', feedVetStoreNgn: '0.00', biologicalAssetsNgn: '0.00',
  pendingSalesNgn: '0.00', pendingSalesCount: 0, abnormalThresholdPct: '0.50',
};

describe('Farm daily report — the arithmetic of one day', () => {
  it('folds pen logs, egg collections and intakes into one flock line per batch', () => {
    const payload = buildDailyReportPayload({
      ...base,
      logs: [log(), log({ mortalityCount: 2, closingBirds: 995, feedConsumedKg: '80.000' })],
      eggs: [{ collectionRef: 'EGG-1', batchRef: 'FLK-2026-0001', totalEggsCollected: 900, goodSalableEggs: 880, crackedEggs: 10, brokenSpoiledEggs: 10, henDayProductionPct: '90.00' }],
      intakes: [{ batchRef: 'FLK-2026-0007', flockType: 'PULLET', status: 'PENDING_APPROVAL', house: 'H-KANO-01', intakeDate: '2026-11-09', initialBirdCount: 5000, currentLiveBirds: 5000, carryingBiologicalValueNgn: '4250000.00' }],
    });
    expect(payload.flocks).toHaveLength(2);
    const laying = payload.flocks.find((f) => f.batchRef === 'FLK-2026-0001')!;
    expect(laying.mortality).toBe(5);
    expect(laying.closingBirds).toBe(995);
    expect(Number(laying.feedKg)).toBeCloseTo(200.5, 3);
    expect(laying.eggsCollected).toBe(900);
    expect(laying.goodSalableEggs).toBe(880);
    const intake = payload.flocks.find((f) => f.batchRef === 'FLK-2026-0007')!;
    expect(intake.intakeToday).toBe(5000);
    expect(intake.closingBirds).toBe(5000);
    expect(payload.headline.intakeHeads).toBe(5000);
    expect(payload.headline.mortality).toBe(5);
    expect(payload.headline.closingBirds).toBe(5995);
  });

  it('counts only APPROVED gate sales as the day cash and raises an alert for pending', () => {
    const payload = buildDailyReportPayload({
      ...base,
      logs: [log()],
      sales: [
        { saleRef: 'FSO-1', buyer: 'A', totalAmountNgn: '120000.00', approvalStatus: 'APPROVED' },
        { saleRef: 'FSO-2', buyer: 'B', totalAmountNgn: '80000.00', approvalStatus: 'PENDING' },
      ],
      pendingSalesNgn: '80000.00',
      pendingSalesCount: 1,
      expenses: [{ totalAmountNgn: '25000.50' }],
    });
    expect(payload.cash.gateSalesNgn).toBe('120000.00');
    expect(payload.cash.gateSalesCount).toBe(1);
    expect(payload.cash.farmExpensesNgn).toBe('25000.50');
    expect(payload.alerts.some((a) => a.level === 'WARNING' && a.message.includes('awaiting approval'))).toBe(true);
  });

  it('flags abnormal mortality as CRITICAL and over-cap mortality as WARNING', () => {
    const abnormal = buildDailyReportPayload({ ...base, logs: [log({ mortalityCount: 20, closingBirds: 980, isAbnormalMortality: true })] });
    expect(abnormal.alerts.some((a) => a.level === 'CRITICAL' && a.message.includes('abnormal mortality'))).toBe(true);

    const overCap = buildDailyReportPayload({ ...base, abnormalThresholdPct: '2.00', logs: [log({ mortalityCount: 30, closingBirds: 970 })] });
    expect(overCap.alerts.some((a) => a.level === 'WARNING' && a.message.includes('above the 2.00% daily cap'))).toBe(true);
  });

  it('sums the farm valuation from the three carrying ledgers', () => {
    const payload = buildDailyReportPayload({
      ...base, logs: [log()],
      biologicalAssetsNgn: '4500000.00', eggRoomValueNgn: '300000.00', feedVetStoreNgn: '150000.00',
    });
    expect(payload.valuation.farmValuationNgn).toBe('4950000.00');
    expect(payload.valuation.biologicalAssetsNgn).toBe('4500000.00');
  });

  it('refuses to call an empty day healthy — it says nothing was recorded', () => {
    const payload = buildDailyReportPayload({ ...base });
    expect(payload.alerts.some((a) => a.message.includes('No pen log, egg collection or intake'))).toBe(true);
    expect(payload.flocks).toHaveLength(0);
  });

  it('builds a versioned reference and a narrative naming the day and valuation', () => {
    expect(reportRef('2026-11-09', 1)).toBe('FDR-2026-11-09-V1');
    const payload = buildDailyReportPayload({ ...base, logs: [log()], biologicalAssetsNgn: '4500000.00' });
    const narrative = dailyReportNarrative({
      reportDate: '2026-11-09', siteLabel: 'FRM-KANO-01 — Kano Farm',
      payload, status: 'GENERATED', version: 1,
    });
    expect(narrative.join(' ')).toContain('Monday, 09 November 2026');
    expect(narrative.join(' ')).toContain('farm valuation ₦4,500,000.00');
    expect(narrative.join(' ')).toContain('3 died');
  });
});
