import { describe, expect, it } from 'vitest';
import { hasIncompleteBankEvidence, maskAccountNumber } from '@/lib/executive-accounting';
import type { ControlCenterData } from '@/lib/queries/control-center';

type Bank = ControlCenterData['banks'][number];
const bank = (weekEnding: string | null): Bank => ({ bankName: 'Bank', accountNumber: '1234567890', currency: 'NGN', closingBalance: '123.45', weekEnding, ageDays: null, afterReporting: false, stale: false, closingNgn: '123.45' });
describe('executive accounting presentation safeguards', () => {
  it('withholds cash-dependent totals if a snapshot is absent or later than the reporting date', () => {
    expect(hasIncompleteBankEvidence([], '2026-05-01')).toBe(true);
    expect(hasIncompleteBankEvidence([bank(null)], '2026-05-01')).toBe(true);
    expect(hasIncompleteBankEvidence([bank('2026-05-02')], '2026-05-01')).toBe(true);
    expect(hasIncompleteBankEvidence([bank('2026-05-01'), bank('2026-04-24')], '2026-05-01')).toBe(false);
    expect(hasIncompleteBankEvidence([bank('2026-05-01'), bank(null)], '2026-05-01')).toBe(true);
  });
  it('masks account identifiers without inventing a missing account number', () => {
    expect(maskAccountNumber('1234567890')).toBe('•••• 7890');
    expect(maskAccountNumber('')).toBe('Not provided');
  });
});
