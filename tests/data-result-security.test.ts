import { afterEach, describe, expect, it, vi } from 'vitest';
import { runQuery, unwrap } from '@/lib/data-result';

afterEach(() => vi.restoreAllMocks());

describe('financial data error boundary', () => {
  it('returns successful values without modification', async () => {
    expect(await runQuery(async () => ({ amount: '123.45' }))).toEqual({ ok: true, data: { amount: '123.45' } });
  });
  it('does not disclose raw connection errors or attacker-controlled codes in UI or logs', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const secret = 'synthetic-password-should-not-be-disclosed';
    const err = Object.assign(new Error(`connection failed ${secret}`), { code: secret });
    const result = await runQuery(async () => { throw err; }, 'Banks');
    expect(result).toEqual({ ok: false, error: 'Data could not be loaded. Please contact an administrator.' });
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
    expect(() => unwrap(result)).toThrow('Data could not be loaded.');
  });
  it('retains only constrained diagnostic error codes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await runQuery(async () => { throw Object.assign(new Error('sensitive'), { code: 'P2021' }); }, 'Inventory');
    expect(result).toEqual({ ok: false, error: 'Data could not be loaded. Please contact an administrator.', code: 'P2021' });
  });
});

describe('financial data error boundary — curated domain errors', () => {
  it('passes through the application-authored "dataset absent" reason', async () => {
    const { DataUnavailableException } = await import('@/services/errors');
    const err = new DataUnavailableException(
      'No USD/NGN rate is effective on or before 2024-10-31. Record a rate in the FX registry before revaluing USD exposures.',
      'FX',
    );
    const result = await runQuery(async () => { throw err; }, 'ControlCenter');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/No USD\/NGN rate is effective on or before 2024-10-31/);
      // Not a fault code — the page would print it as "Reference …".
      expect(result.code).toBeUndefined();
    }
  });

  it('still refuses a driver-authored message even when raised as data-unavailable', async () => {
    const { DataUnavailableException } = await import('@/services/errors');
    const err = new DataUnavailableException('password authentication failed for user postgres host=10.0.0.1', 'BANK');
    const result = await runQuery(async () => { throw err; }, 'Banks');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('A required dataset is not recorded for this period.');
  });
});
