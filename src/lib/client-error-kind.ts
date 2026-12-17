/**
 * ============================================================================
 *  CLIENT ERROR CLASSIFICATION — stale tab vs. real failure
 *  ---------------------------------------------------------------------------
 *  A browser tab that was left open across a deployment keeps running the old
 *  JS bundle. When something in that tab submits a Server Action, the request
 *  carries an action id that only existed in the previous build; the server
 *  answers `x-nextjs-action-not-found: 1` and Next's client runtime throws
 *  `Server Action "<id>" was not found on the server.` The same skew shows up as
 *  a chunk/CSS load error when a route tries to lazily load a file the new
 *  deployment no longer has.
 *
 *  Neither is a data fault: nothing was read from the ledger and nothing was
 *  written to it. Telling the operator "DATA UNAVAILABLE — SOURCE QUERY FAILED"
 *  for either would be a lie that sends them chasing the database, so the
 *  boundary classifies the error first and only calls it a query failure when
 *  that is what it is.
 * ============================================================================
 */

export type ClientErrorKind = 'STALE_ACTION' | 'STALE_ASSET' | 'OTHER';

export interface ClientErrorVerdict {
  kind: ClientErrorKind;
  /** One-line, operator-facing explanation of what actually happened. */
  summary: string;
  /** What fixes it, in the order the operator should try. */
  remedy: string;
  /** Whether a plain reload is the expected fix. */
  reload: boolean;
}

const STALE_ACTION_PATTERNS: RegExp[] = [
  /was not found on the server/i,
  /failed to find server action/i,
  /server action .* (?:not found|was not found)/i,
];

const STALE_ASSET_PATTERNS: RegExp[] = [
  /loading chunk [\w./-]+ failed/i,
  /chunkloaderror/i,
  /loading css chunk/i,
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
];

/**
 * Classify a client-side error thrown during a Server Action or a lazy route
 * load. Pure: takes anything (Error, DOMException, string) and never throws.
 */
export function classifyClientError(error: unknown): ClientErrorVerdict {
  const name = typeof error === 'object' && error !== null && 'name' in error ? String((error as { name?: unknown }).name ?? '') : '';
  const message =
    typeof error === 'string'
      ? error
      : typeof error === 'object' && error !== null && 'message' in error
        ? String((error as { message?: unknown }).message ?? '')
        : '';
  const text = `${name} ${message}`;

  if (name === 'UnrecognizedActionError' || STALE_ACTION_PATTERNS.some((re) => re.test(text))) {
    return {
      kind: 'STALE_ACTION',
      summary: 'This page was opened before the app was updated, so the action it just submitted no longer exists on the server.',
      remedy: 'Reload the page to pick up the current version, then repeat the action. Nothing was saved.',
      reload: true,
    };
  }

  if (STALE_ASSET_PATTERNS.some((re) => re.test(text))) {
    return {
      kind: 'STALE_ASSET',
      summary: 'This page was opened before the app was updated, so part of it could not be downloaded.',
      remedy: 'Reload the page to pick up the current version.',
      reload: true,
    };
  }

  return {
    kind: 'OTHER',
    summary: 'This financial view could not be loaded, so no figures are shown. Displaying a zero balance here would be misleading — a statement that cannot be read must never look like a statement that balances at zero.',
    remedy: 'Retry the view. If it fails again the server log holds the detail.',
    reload: false,
  };
}
