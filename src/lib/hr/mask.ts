/**
 * ============================================================================
 *  HR MASKING — sensitive identifiers, shown only as a tail
 * ---------------------------------------------------------------------------
 *  NIN, BVN, bank account numbers, RSA PINs and guarantor ID numbers are
 *  personal data. Every LIST view prints them masked (`maskTail`), and the
 *  full value is revealed only on the employee's own detail page to the roles
 *  that already hold `hr.read`. Masking is a pure string function so the same
 *  value is masked identically on the server-rendered page and in any client
 *  component.
 * ============================================================================
 */

/** Right-most characters kept visible. */
const TAIL = 4;

/** Mask anything to `••••••1234`. Short or empty values collapse to `—`. */
export function maskTail(value: string | null | undefined, visible = TAIL): string {
  if (!value) return '—';
  const clean = value.replace(/\s+/g, '');
  if (clean.length <= visible) return '•'.repeat(Math.max(clean.length, 3));
  return `${'•'.repeat(Math.min(Math.max(clean.length - visible, 4), 8))}${clean.slice(-visible)}`;
}

/** NIN — `••••••1234`. */
export function maskNin(value: string | null | undefined): string {
  return maskTail(value, 4);
}

/** BVN — `••••••1234`. */
export function maskBvn(value: string | null | undefined): string {
  return maskTail(value, 4);
}

/** Bank account number — `••••••6789`. */
export function maskAccountNumber(value: string | null | undefined): string {
  return maskTail(value, 4);
}

/** RSA PIN — `••••••1234`. */
export function maskRsaPin(value: string | null | undefined): string {
  return maskTail(value, 4);
}

/** Phone — `0803••••456`. */
export function maskPhone(value: string | null | undefined): string {
  if (!value) return '—';
  const clean = value.replace(/\s+/g, '');
  if (clean.length <= 6) return maskTail(clean, 2);
  return `${clean.slice(0, 4)}${'•'.repeat(Math.min(clean.length - 6, 6))}${clean.slice(-2)}`;
}

/** Email — `a•••@example.com`. */
export function maskEmail(value: string | null | undefined): string {
  if (!value) return '—';
  const [local, domain] = value.split('@');
  if (!local || !domain) return value;
  const head = local.slice(0, 1);
  return `${head}${'•'.repeat(Math.max(local.length - 1, 2))}@${domain}`;
}

/** Rendered as `—` when null/empty — never the literal string "null". */
export function orDash(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}
