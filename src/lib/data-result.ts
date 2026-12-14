/**
 * `DataResult<T>` — the contract between the query layer and Server Components.
 *
 * A failed query must NEVER be rendered as ₦0 / 0kg. Every page loader wraps
 * its query in `runQuery(...)` and renders `<DataUnavailable>` when `ok` is
 * false. This is the financial fail-safe boundary the brief calls for.
 */

export type DataResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: string };

export async function runQuery<T>(
  fn: () => Promise<T>,
  context?: string,
): Promise<DataResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : undefined;
    // Server-side log for operators; UI shows a sanitised banner.
    console.error(`[query${context ? `:${context}` : ''}]`, message);
    return {
      ok: false,
      code,
      error: context ? `${context}: ${message}` : message,
    };
  }
}

/** Unwrap with a throw — for layouts that MUST have the data to render. */
export function unwrap<T>(res: DataResult<T>): T {
  if (!res.ok) throw new Error(res.error);
  return res.data;
}
