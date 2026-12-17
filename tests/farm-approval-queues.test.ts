import { describe, expect, it } from 'vitest';

import { ABNORMAL_MORTALITY_WHERE, FARM_APPROVAL_QUEUES, totalPending } from '@/lib/farm-approval-queues';

/**
 * The badge on /finance/farm-house (sidebar) and the Approval Centre panel on
 * that page must count the same documents. They drifted once: the badge counted
 * every pending pen log, the panel listed only abnormal-mortality logs, so the
 * Farm Manager's ordinary daily log raised a badge that opened onto nothing.
 */
describe('farm approval queues', () => {
  it('counts the ordinary daily pen log, not just abnormal mortality', () => {
    const penLogs = FARM_APPROVAL_QUEUES.find((q) => q.key === 'penLogs');
    expect(penLogs?.table).toBe('dailyFlockLog');
    expect(penLogs?.where).toEqual({ status: 'PENDING' });
    // the abnormal-mortality filter must NOT be the pen-log queue definition
    expect(penLogs?.where).not.toHaveProperty('isAbnormalMortality');
  });

  it('keeps the abnormal subset available as a filter, not its own queue', () => {
    expect(FARM_APPROVAL_QUEUES.some((q) => q.key === 'abnormalWriteOffs')).toBe(false);
    expect(ABNORMAL_MORTALITY_WHERE).toEqual({ isAbnormalMortality: true, status: 'PENDING' });
  });

  it('covers every farm document that waits for a CFO/Director decision', () => {
    expect(FARM_APPROVAL_QUEUES.map((q) => q.key)).toEqual([
      'flockCapitalisation', 'inputProcurement', 'millingRuns', 'farmExpenses',
      'penLogs', 'eggCollections', 'farmSales',
    ]);
    // egg collections are a first-class queue: an unapproved collection means
    // the day's laying cost never reached the egg-room inventory (1470)
    expect(FARM_APPROVAL_QUEUES.find((q) => q.key === 'eggCollections')?.where).toEqual({ status: 'PENDING' });
  });

  it('totals every queue and tolerates a missing key', () => {
    const counts = Object.fromEntries(FARM_APPROVAL_QUEUES.map((q) => [q.key, 1]));
    expect(totalPending(counts)).toBe(FARM_APPROVAL_QUEUES.length);
    expect(totalPending({ penLogs: 3 })).toBe(3);
    expect(totalPending({})).toBe(0);
  });
});
