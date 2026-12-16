import { isTransientDbError } from '@/lib/db-resilience';
import { DataUnavailableException } from '@/services/errors';

/** Query failures must render as unavailable, not as zero or raw errors. */
export type DataResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      error: string;
      code?: string;
      /** A connection blip (Neon resume / dropped socket) rather than a data fault. */
      retryable?: boolean;
    };

export async function runQuery<T>(fn: () => Promise<T>, context?: string): Promise<DataResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    // Our own domain "this dataset is absent" error is authored by the
    // application, not by the driver: its message names the missing dataset
    // ("No USD/NGN rate is effective on or before 2024-10-31") and is safe to
    // show. Without this, choosing a period with no FX rate produced the same
    // generic "contact an administrator" text and the reader could not tell
    // whether the page was broken or the period simply has no data.
    if (err instanceof DataUnavailableException) {
      const first = err.details[0];
      const safe = first && /^[A-Za-z0-9 .,:/()\-–—]{4,300}$/.test(first.message) ? first.message : null;
      // No `code`: the UI prefixes anything in that field with "Reference …",
      // and this is a plain business fact about the period, not a fault code.
      return { ok: false, error: safe ?? 'A required dataset is not recorded for this period.' };
    }
    // Database and driver messages can contain credentials, connection details,
    // SQL, or personal data. Never send or log the raw message here.
    const rawCode = typeof err === 'object' && err !== null && 'code' in err ? (err as { code?: unknown }).code : undefined;
    const code = typeof rawCode === 'string' && /^(?:P\d{4}|[0-9A-Z]{5})$/.test(rawCode) ? rawCode : undefined;
    const safeContext = context && /^[A-Za-z0-9 _-]{1,60}$/.test(context) ? context : 'data';
    // A transient connection failure is worth a second look from the user: the
    // read layer already retried three times, so this is the "still down" case
    // and the page offers an explicit Retry instead of a dead end.
    const retryable = isTransientDbError(err);
    console.error(`[query:${safeContext}] failed${code ? ` (${code})` : ''}${retryable ? ' [transient]' : ''}`);
    return {
      ok: false,
      error: retryable
        ? 'The ledger connection dropped. Nothing was changed — retry, and the figures reload from the same tables.'
        : 'Data could not be loaded. Please contact an administrator.',
      ...(code ? { code } : {}),
      ...(retryable ? { retryable: true } : {}),
    };
  }
}

export function unwrap<T>(res: DataResult<T>): T {
  if (!res.ok) throw new Error(res.error);
  return res.data;
}
