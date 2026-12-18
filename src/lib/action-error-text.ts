/**
 * ============================================================================
 *  ACTION ERROR TEXT — what the operator is allowed to read
 *  ---------------------------------------------------------------------------
 *  Server Actions fail in two ways a form must tell apart:
 *
 *    • a control refusal raised on purpose — `FORBIDDEN: po.approve`,
 *      `SELF_APPROVAL_NOT_PERMITTED: …`, `PASSWORD_CHANGE_REQUIRED`,
 *      `Fiscal period … is CLOSED` — whose sentence is written FOR the person
 *      reading it and must be shown verbatim;
 *    • anything else (a driver error, a stack, a Next digest) which must NOT
 *      be echoed to the browser, only a generic sentence.
 *
 *  One function decides, so `DecisionForm` (void actions on the approval
 *  queues) and `ActionButton` (farm approval queues) cannot drift apart.
 * ============================================================================
 */

/**
 * The codes this application raises ON PURPOSE, as `CODE: sentence`.
 *
 * This is an ALLOWLIST, not a pattern: a loose `^[A-Z_]+: (.+)$` also matches a
 * PostgreSQL driver error such as `ERROR: relation "public.flock_batches" does
 * not exist`, and would have echoed a schema detail to the browser.
 *
 * Every entry below is raised somewhere in `src/` — keep it that way. (Verified
 * set: FORBIDDEN, HOUSE_CODE_TAKEN, ITEM_CODE_TAKEN, SITE_CODE_TAKEN,
 * WITHDRAWAL_LOCK, SELF_APPROVAL_NOT_PERMITTED, JUSTIFICATION_REQUIRED.)
 */
const KNOWN_CODES = new Set([
  'SELF_APPROVAL_NOT_PERMITTED',
  'JUSTIFICATION_REQUIRED',
  'WITHDRAWAL_LOCK',
  'HOUSE_CODE_TAKEN',
  'ITEM_CODE_TAKEN',
  'SITE_CODE_TAKEN',
]);

/** Next prefixes server-action failures with a `Digest:` line in production. */
function stripDigest(message: string): string {
  return message
    .split('\n')
    .filter((line) => !/^Digest:/i.test(line))
    .join(' ')
    .trim();
}

/**
 * Turn whatever a Server Action threw into a sentence the operator can act on.
 * Never returns a raw driver/stack message.
 */
export function describeActionError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const message = stripDigest(raw);

  if (/^NEXT_REDIRECT/.test(message)) return 'Redirected — reload the page.';
  if (/^UNAUTHENTICATED$/.test(message)) return 'Your session has expired — sign in again.';
  if (/^PASSWORD_CHANGE_REQUIRED$/.test(message)) {
    return 'Your password must be changed before you can do this.';
  }
  if (/^FORBIDDEN/.test(message)) return 'You do not have permission to do this.';

  // The house convention: a refusal written for the operator carries a
  // `CODE: sentence` prefix (see lib/dual-control.ts). Only a code this
  // application actually raises is unwrapped — anything else (a driver's
  // `ERROR: …`) must not reach the browser.
  const coded = /^([A-Z][A-Z_]{3,}): (.+)$/.exec(message);
  if (coded && KNOWN_CODES.has(coded[1]!)) return coded[2]!.slice(0, 240);

  if (/^(SELF_APPROVAL_NOT_PERMITTED|JUSTIFICATION_REQUIRED|WITHDRAWAL_LOCK)/.test(message)) {
    return message.slice(0, 240);
  }
  if (KNOWN_CODES.has(coded?.[1] ?? '')) return coded![2]!.slice(0, 240);

  // A constraint/trigger message that names the rule (a closed fiscal period,
  // a stock shortfall) is still actionable; a connection/driver error is not.
  if (/(fiscal period|is CLOSED|cannot sell|only \d+|shortfall|egg room has)/i.test(message)) {
    return message.slice(0, 240);
  }

  return 'The action failed. Nothing was saved.';
}
