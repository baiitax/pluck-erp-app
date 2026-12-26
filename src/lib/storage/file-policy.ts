/**
 * ============================================================================
 *  FILE ACCESS POLICY — which roles may read/write which R2 key prefixes
 * ----------------------------------------------------------------------------
 *  Enforced by GET/POST /api/files/[...key] (and unit-tested directly).
 *  Prefixes are the first path segment of the object key:
 *    hr/             CVs, guarantors, contracts      → HR, executives
 *    vendor-bills/   AP attachments                  → finance trio
 *    expenses/       receipts                        → finance trio
 *    bank-feeds/     statement uploads               → finance trio
 *    exports/        B/L, Form NXP, phyto certs      → finance trio
 *    farm/           farm-division documents         → farm + executives
 *    documents/      archived snapshots & renders    → everyone except the
 *                                                    operations desk role
 *    (anything else)                                 → any signed-in user
 *  Write access mirrors read access per prefix; `uploadedBy` is always the
 *  session user, never client-supplied.
 * ============================================================================
 */

import type { Role } from '@/lib/rbac';

const FINANCE: readonly Role[] = ['DIRECTOR', 'CFO', 'ACCOUNTANT'];

const PREFIX_ROLES: Record<string, readonly Role[]> = {
  hr: ['DIRECTOR', 'CFO', 'HR_MANAGER'],
  'vendor-bills': FINANCE,
  expenses: FINANCE,
  'bank-feeds': FINANCE,
  exports: FINANCE,
  farm: ['DIRECTOR', 'CFO', 'FARM_MANAGER'],
  documents: ['DIRECTOR', 'CFO', 'ACCOUNTANT', 'HOD', 'HR_MANAGER', 'FARM_MANAGER'],
};

/** Roles allowed for a key, or null when any authenticated role may access. */
export function rolesForFileKey(key: string): readonly Role[] | null {
  const prefix = key.split('/')[0] ?? '';
  return PREFIX_ROLES[prefix] ?? null;
}

export function canAccessFileKey(role: Role, key: string): boolean {
  const allowed = rolesForFileKey(key);
  return allowed === null ? true : allowed.includes(role);
}
