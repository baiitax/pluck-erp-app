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
