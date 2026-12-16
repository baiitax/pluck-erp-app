import { describe, expect, it, vi } from 'vitest';

// The engines behind the control center import the Prisma client at module
// scope; this suite never touches a database, so the client is stubbed out.
vi.mock('@/lib/db', () => ({ db: {} }));

import { getControlCenterDataResilient } from '@/lib/queries/control-center';

const payload = { period: { reportingDate: '2026-10-31' } } as never;

const poolTimeout = () => Object.assign(new Error('Timed out fetching a new connection from the pool'), { code: 'P2024' });
const dataFault = () => Object.assign(new Error('column does not exist'), { code: '42703' });

describe('control center bundle retry', () => {
  it('replays a transient bundle failure once and returns the second attempt', async () => {
    const loader = vi.fn().mockRejectedValueOnce(poolTimeout()).mockResolvedValueOnce(payload);
    const result = await getControlCenterDataResilient('MAIN_SEASON', 2026, new Date('2026-10-31'), {
      delayMs: 0,
      loader: loader as never,
    });
    expect(result).toBe(payload);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('never retries a data fault — a bad column must surface, not be replayed', async () => {
    const loader = vi.fn().mockRejectedValue(dataFault());
    await expect(
      getControlCenterDataResilient('MAIN_SEASON', 2026, new Date('2026-10-31'), { delayMs: 0, loader: loader as never }),
    ).rejects.toMatchObject({ code: '42703' });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('gives up after the configured attempts and rethrows the last error', async () => {
    const loader = vi.fn().mockRejectedValue(poolTimeout());
    await expect(
      getControlCenterDataResilient('MAIN_SEASON', 2026, new Date('2026-10-31'), { delayMs: 0, attempts: 3, loader: loader as never }),
    ).rejects.toMatchObject({ code: 'P2024' });
    expect(loader).toHaveBeenCalledTimes(3);
  });

  it('does not retry a successful load', async () => {
    const loader = vi.fn().mockResolvedValue(payload);
    await getControlCenterDataResilient('MAIN_SEASON', 2026, new Date('2026-10-31'), { delayMs: 0, loader: loader as never });
    expect(loader).toHaveBeenCalledTimes(1);
  });
});
