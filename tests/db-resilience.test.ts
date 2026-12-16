import { describe, expect, it, vi } from 'vitest';

import {
  RETRYABLE_READ_OPERATIONS,
  isTransientDbError,
  warmDatabase,
  withDbRetry,
} from '@/lib/db-resilience';

/** Prisma-shaped error, e.g. what P1001 arrives as. */
function prismaInitError(code: string, message = 'Can\'t reach database server') {
  const error = new Error(message) as Error & { code?: string };
  error.name = 'PrismaClientInitializationError';
  error.code = code;
  return error;
}

describe('isTransientDbError', () => {
  it('treats connection-class codes as transient', () => {
    for (const code of ['P1001', 'P1002', 'P1017', 'P2024', '57P01', '08006', 'ECONNRESET']) {
      const error = Object.assign(new Error('boom'), { code });
      expect(isTransientDbError(error), code).toBe(true);
    }
  });

  it('treats the pg/neon message fragments as transient', () => {
    expect(isTransientDbError(new Error('Connection terminated unexpectedly'))).toBe(true);
    expect(isTransientDbError(new Error('Server has closed the connection'))).toBe(true);
    expect(isTransientDbError(new Error('Timed out fetching a new connection from the connection pool'))).toBe(true);
    expect(isTransientDbError(new Error('socket hang up'))).toBe(true);
  });

  it('follows `cause` into the wrapped socket error', () => {
    const wrapped = Object.assign(new Error('query failed'), {
      cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    });
    expect(isTransientDbError(wrapped)).toBe(true);
  });

  it('does NOT treat data or validation failures as transient', () => {
    expect(isTransientDbError(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }))).toBe(false);
    expect(isTransientDbError(Object.assign(new Error('Foreign key constraint failed'), { code: 'P2003' }))).toBe(false);
    expect(isTransientDbError(new Error('CONTRACT_ARITHMETIC_MISMATCH'))).toBe(false);
    expect(isTransientDbError(new Error('Invalid input'))).toBe(false);
    expect(isTransientDbError(new Error('INSUFFICIENT_CLEAN_STOCK'))).toBe(false);
    expect(isTransientDbError(null)).toBe(false);
    expect(isTransientDbError(undefined)).toBe(false);
    expect(isTransientDbError({})).toBe(false);
  });
});

describe('withDbRetry', () => {
  it('replays a transient failure and returns the successful result', async () => {
    let calls = 0;
    const result = await withDbRetry(
      async () => {
        calls += 1;
        if (calls < 3) throw prismaInitError('P1001');
        return 'ledger';
      },
      { attempts: 3, baseDelayMs: 1, maxDelayMs: 2 },
    );
    expect(result).toBe('ledger');
    expect(calls).toBe(3);
  });

  it('fails fast on a non-transient error — it must keep its meaning', async () => {
    const fn = vi.fn(async () => {
      throw Object.assign(new Error('Unique constraint failed on po_number'), { code: 'P2002' });
    });
    await expect(withDbRetry(fn, { attempts: 3, baseDelayMs: 1 })).rejects.toThrow('Unique constraint failed');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up after the configured attempt count and rethrows the original', async () => {
    const fn = vi.fn(async () => {
      throw Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' });
    });
    await expect(withDbRetry(fn, { attempts: 3, baseDelayMs: 1, maxDelayMs: 2 })).rejects.toThrow('Connection terminated');
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it('reports each retry with its code and delay', async () => {
    const seen: Array<{ attempt: number; code?: string }> = [];
    let calls = 0;
    await withDbRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('boom'), { code: 'ECONNRESET' });
        return 1;
      },
      { attempts: 2, baseDelayMs: 1, onRetry: (info) => seen.push({ attempt: info.attempt, code: info.code }) },
    );
    expect(seen).toEqual([{ attempt: 1, code: 'ECONNRESET' }]);
  });
});

describe('warmDatabase', () => {
  it('wakes a suspended compute and reports the attempt that worked', async () => {
    let calls = 0;
    const client = {
      $queryRawUnsafe: async () => {
        calls += 1;
        if (calls === 1) throw prismaInitError('P1001', 'connection timed out');
        return [{ ok: 1 }];
      },
    };
    const result = await warmDatabase(client, { attempts: 3, baseDelayMs: 1, maxDelayMs: 2 });
    expect(result.ok).toBe(true);
    expect(result.attempts).toBe(2);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('reports a safe failure class, never the raw driver message', async () => {
    const client = {
      $queryRawUnsafe: async () => {
        throw Object.assign(new Error('host ep-xyz.neon.tech:5432 — password authentication failed for user "neondb_owner"'), {
          code: 'P1000',
        });
      },
    };
    const result = await warmDatabase(client, { attempts: 2, baseDelayMs: 1, maxDelayMs: 2 });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/password|neondb_owner|ep-xyz/);
  });
});

describe('retry surface', () => {
  it('covers reads and read-only raw SQL', () => {
    for (const op of ['findMany', 'findFirst', 'findUnique', 'count', 'aggregate', 'groupBy', '$queryRaw', '$queryRawUnsafe']) {
      expect(RETRYABLE_READ_OPERATIONS.has(op), op).toBe(true);
    }
  });

  it('never covers a write or a transaction', () => {
    for (const op of ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany', 'executeRaw', '$executeRaw', '$executeRawUnsafe', '$transaction']) {
      expect(RETRYABLE_READ_OPERATIONS.has(op), op).toBe(false);
    }
  });
});
