import { describe, expect, it } from 'vitest';
import { hasIncompleteBankEvidence, maskAccountNumber } from '@/lib/executive-accounting';
import type { ControlCenterData } from '@/lib/queries/control-center';

type Bank = ControlCenterData['banks'][number];
const bank = (weekEnding: string | null, hasLaterStatement = false): Bank => ({
  bankName: 'Bank', accountNumber: '1234567890', currency: 'NGN', closingBalance: '123.45',
  weekEnding, ageDays: null, hasLaterStatement, stale: false, closingNgn: '123.45',
  latestWeekEnding: hasLaterStatement ? '2026-06-30' : weekEnding,
  latestClosingBalance: hasLaterStatement ? '999.99' : '123.45',
  latestClosingNgn: hasLaterStatement ? '999.99' : '123.45',
});
describe('executive accounting presentation safeguards', () => {
  it('withholds cash-dependent totals if a snapshot is absent or later than the reporting date', () => {
    expect(hasIncompleteBankEvidence([], '2026-05-01')).toBe(true);
    expect(hasIncompleteBankEvidence([bank(null)], '2026-05-01')).toBe(true);
    expect(hasIncompleteBankEvidence([bank('2026-05-02')], '2026-05-01')).toBe(true);
    expect(hasIncompleteBankEvidence([bank('2026-05-01'), bank('2026-04-24')], '2026-05-01')).toBe(false);
    expect(hasIncompleteBankEvidence([bank('2026-05-01'), bank(null)], '2026-05-01')).toBe(true);
  });
  it('does not treat a later statement as missing evidence when the at-date snapshot exists', () => {
    // Regression: a statement dated after the reporting date used to displace the
    // at-date snapshot, so five accounts read as "incomplete" and the whole cash
    // block was withheld. The at-date balance is what eligibility is judged on.
    expect(hasIncompleteBankEvidence([bank('2026-05-01', true)], '2026-05-01')).toBe(false);
    expect(hasIncompleteBankEvidence([bank('2026-05-01', true), bank('2026-04-24')], '2026-05-01')).toBe(false);
    // …but a genuinely missing at-date snapshot still withholds the totals.
    expect(hasIncompleteBankEvidence([bank('2026-05-01', true), bank(null, true)], '2026-05-01')).toBe(true);
  });
  it('masks account identifiers without inventing a missing account number', () => {
    expect(maskAccountNumber('1234567890')).toBe('•••• 7890');
    expect(maskAccountNumber('')).toBe('Not provided');
  });
});
