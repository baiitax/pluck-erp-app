/**
 * ============================================================================
 *  DATABASE RESILIENCE — transient-failure classification, backoff and warmup
 *  ---------------------------------------------------------------------------
 *  The production database is Neon serverless Postgres. Its compute suspends
 *  after a few minutes idle, and a Vercel Function may be holding a socket that
 *  Neon has already closed. Both surface as *transient* errors:
 *
 *    Prisma  P1001 (can't reach), P1002 (timed out), P1017 (server closed),
 *            P2024 (pool timeout), P2037 (too many connections)
 *    PG      57P01/57P02/57P03 (shutdown/crash/cannot connect now),
 *            08000/08003/08006 (connection exception family)
 *    Node    ECONNRESET, EPIPE, ETIMEDOUT, ENOTFOUND, EAI_AGAIN, socket hang up,
 *            "Connection terminated unexpectedly", "Server has closed the
 *            connection", "Timed out fetching a new connection from the pool"
 *
 *  A retry is correct for these because the server has rolled the failed
 *  statement back: nothing was committed on the connection that died. What must
 *  NOT be retried blindly is a multi-statement transaction that may have
 *  committed with its acknowledgement lost — which is why the retry wrapper in
 *  `db.ts` covers READS ONLY and never `$transaction`.
 * ============================================================================
 */

/** Prisma / PostgreSQL error codes that mean "the connection, not the data". */
export const TRANSIENT_DB_CODES = new Set<string>([
  // Prisma
  'P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2037',
  // PostgreSQL class 08 — connection exception
  '08000', '08001', '08003', '08004', '08006', '08007',
  // PostgreSQL class 57 — operator intervention / cannot connect now
  '57P01', '57P02', '57P03',
  // PostgreSQL class 53 — insufficient resources (connection slots exhausted)
  '53000', '53100', '53200', '53300',
  // libuv / node sockets
  'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
]);

/** Message fragments the drivers emit without a usable code. */
const TRANSIENT_MESSAGES = [
  'connection terminated',
  'connection closed',
  'connection reset',
  'server has closed the connection',
  'connection pool',
  'timed out fetching a new connection',
  "can't reach database server",
  'socket hang up',
  'client has encountered a connection error',
  'terminating connection due to administrator command',
  'the database system is starting up',
  'the database system is shutting down',
  'neondberror: error connecting to database',
  'error connecting to database',
  'fetch failed',
  // Supabase Supavisor: session-mode client cap reached
  'max clients reached in session mode',
  'emaxconnsession',
  // PostgreSQL: server has no free connection slots
  'remaining connection slots are reserved',
  'too many clients already',
];

function codeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const candidate = (error as { code?: unknown }).code;
  if (typeof candidate === 'string') return candidate;
  if (typeof candidate === 'number') return String(candidate);
  return undefined;
}

/**
 * True when the failure is a connection / availability blip that a fresh
 * connection may fix. Never used to hide a validation or constraint error.
 */
export function isTransientDbError(error: unknown, depth = 0): boolean {
  if (error === null || error === undefined || depth > 3) return false;

  const code = codeOf(error);
  if (code && TRANSIENT_DB_CODES.has(code)) return true;

  if (typeof error === 'object') {
    const name = (error as { name?: unknown }).name;
    // PrismaClientInitializationError is what P1001 arrives as.
    if (name === 'PrismaClientInitializationError' || name === 'NeonDbError') {
      const message = String((error as { message?: unknown }).message ?? '').toLowerCase();
      if (name === 'NeonDbError' && !TRANSIENT_MESSAGES.some((fragment) => message.includes(fragment))) {
        // A NeonDbError carrying SQLSTATE means the statement itself failed.
        if (code) return false;
      }
      return true;
    }

    const message = String((error as { message?: unknown }).message ?? '').toLowerCase();
    if (TRANSIENT_MESSAGES.some((fragment) => message.includes(fragment))) return true;

    // pg wraps the socket error in `cause`.
    const cause = (error as { cause?: unknown }).cause;
    if (cause) return isTransientDbError(cause, depth + 1);
  }

  if (typeof error === 'string') {
    const message = error.toLowerCase();
    return TRANSIENT_MESSAGES.some((fragment) => message.includes(fragment));
  }

  return false;
}

export interface RetryOptions {
  /** Total attempts including the first. Default 3. */
  attempts?: number;
  /** First backoff in ms; doubles per attempt. Default 300. */
  baseDelayMs?: number;
  /** Backoff ceiling in ms. Default 3_000. */
  maxDelayMs?: number;
  /** Observe each retry (logging is the caller's decision). */
  onRetry?: (info: { attempt: number; delayMs: number; code?: string }) => void;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Run `fn`, retrying ONLY transient database failures with exponential backoff.
 * Any other error — a constraint violation, a validation error, a bug — is
 * rethrown immediately so it keeps its original meaning.
 */
export async function withDbRetry<T>(fn: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = Math.max(1, options.attempts ?? 3);
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? 300);
  const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 3_000);

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isTransientDbError(error) || attempt === attempts) throw error;
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      options.onRetry?.({ attempt, delayMs, ...(codeOf(error) ? { code: codeOf(error) } : {}) });
      await sleep(delayMs);
    }
  }
  throw lastError;
}

/** Client surface needed for a warmup — satisfied by `PrismaClient`. */
export interface WarmableClient {
  $queryRawUnsafe: (query: string, ...values: unknown[]) => Promise<unknown>;
}

export interface WarmupResult {
  ok: boolean;
  attempts: number;
  latencyMs: number;
  /** Safe-to-surface failure class — never a raw driver message. */
  code?: string;
}

/**
 * Wake a suspended Neon compute and prove the connection works.
 *
 * `SELECT 1` is deliberately the cheapest possible round trip. On a suspended
 * endpoint the first attempt usually fails while the compute boots; the retry
 * (after the backoff) lands on the resumed compute.
 */
export async function warmDatabase(
  client: WarmableClient,
  options: RetryOptions = {},
): Promise<WarmupResult> {
  const startedAt = Date.now();
  let attempts = 0;
  try {
    await withDbRetry(
      async () => {
        attempts += 1;
        await client.$queryRawUnsafe('SELECT 1 AS ok');
      },
      { attempts: 3, baseDelayMs: 750, maxDelayMs: 6_000, ...options },
    );
    return { ok: true, attempts, latencyMs: Date.now() - startedAt };
  } catch (error) {
    const code = codeOf(error);
    return { ok: false, attempts, latencyMs: Date.now() - startedAt, ...(code ? { code } : {}) };
  }
}

/** Read-only operations that are safe to replay after a dropped connection. */
export const RETRYABLE_READ_OPERATIONS = new Set<string>([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'findUnique',
  'findUniqueOrThrow',
  'count',
  'aggregate',
  'groupBy',
  '$queryRaw',
  '$queryRawUnsafe',
]);
