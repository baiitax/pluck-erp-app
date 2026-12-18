/**
 * ============================================================================
 *  LEGACY ANOMALY REGISTER — classified, audited exceptions to a formula
 * ----------------------------------------------------------------------------
 *  Two records in the ledger disagree with the canonical engine, and neither
 *  may be "fixed" by moving an amount:
 *
 *    • Three legacy purchase orders carry an invoice total that does not equal
 *      `contractTotal()` (qty × unit price, 2dp, + freight). The legacy
 *      `purchase_order` sheet's own `total` column says exactly what the
 *      database holds, and the `payment_records` sheet shows the customer
 *      BANKED that same figure — so the stored total is the money that
 *      actually moved. Restating it to the formula would book revenue nobody
 *      invoiced and turn a settled order into a receivable or an over-payment.
 *
 *    • A corporate payable carries a status that predates its settlements.
 *
 *  The first is a LEGACY DATA ANOMALY: the formula is right, the source record
 *  is what it is, and the only honest treatment is an explicit, audited
 *  classification of that record — not a silent exception in the check.
 *
 *  So the check stays exactly as strict as it was. What changes is that a
 *  mismatch is only excused when a DIRECTOR has written a classification for
 *  THAT record, for THAT exact pair of figures, in the append-only
 *  `audit_logs` table. A different mismatch, a changed amount, or a record
 *  nobody classified is still a failure. There is no wildcard and no pattern:
 *  the key is `entityType | entityId | storedValue | expectedValue`.
 * ============================================================================
 */

import type { Prisma, PrismaClient } from '@/generated/prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

/** The audit action a classification is written under. */
export const LEGACY_ANOMALY_ACTION = 'LEGACY_ANOMALY_CLASSIFIED';

/**
 * Why a record is allowed to disagree with the canonical formula.
 *
 *   CONTRACT_TOTAL_LEGACY_INVOICE — the source sheet's invoice total was
 *     rounded or truncated differently from `contractTotal()`, the customer
 *     paid that figure, and the paid amount stands.
 */
export type LegacyAnomalyClass = 'CONTRACT_TOTAL_LEGACY_INVOICE' | 'PAYABLE_STATUS_PRE_SETTLEMENT';

export interface LegacyAnomalyRecord {
  entityType: string;
  entityId: string;
  classification: LegacyAnomalyClass;
  /** The value on the row (the figure the ledger carries). */
  storedValue: string;
  /** What the canonical formula or derivation says it should be. */
  expectedValue: string;
  note: string;
  classifiedById: string;
  classifiedAt: Date;
}

/** Exact-match key: a classification covers ONE record and ONE pair of figures. */
export function legacyAnomalyKey(
  entityType: string,
  entityId: string,
  storedValue: string,
  expectedValue: string,
): string {
  return `${entityType}|${entityId}|${storedValue}|${expectedValue}`;
}

/**
 * Read every classification on record.
 *
 * The register IS `audit_logs`: the table is append-only (BEFORE UPDATE/DELETE
 * triggers raise), so a classification cannot be edited or removed after the
 * fact — which is the whole point of recording it there.
 */
export async function readLegacyAnomalyRegister(db: Db): Promise<Map<string, LegacyAnomalyRecord>> {
  const rows = await db.$queryRawUnsafe<
    Array<{ entity_type: string; entity_id: string; after_json: Record<string, unknown> | null; actor_id: string | null; created_at: Date }>
  >(
    `SELECT entity_type, entity_id, after_json, actor_id, created_at
       FROM public.audit_logs
      WHERE action = $1
      ORDER BY created_at ASC`,
    LEGACY_ANOMALY_ACTION,
  );

  const register = new Map<string, LegacyAnomalyRecord>();
  for (const row of rows) {
    const after = row.after_json ?? {};
    const storedValue = String(after.storedValue ?? '');
    const expectedValue = String(after.expectedValue ?? '');
    const classification = String(after.classification ?? '') as LegacyAnomalyClass;
    if (!storedValue || !expectedValue || !classification) continue;
    register.set(legacyAnomalyKey(row.entity_type, row.entity_id, storedValue, expectedValue), {
      entityType: row.entity_type,
      entityId: row.entity_id,
      classification,
      storedValue,
      expectedValue,
      note: String(after.note ?? ''),
      classifiedById: row.actor_id ?? '',
      classifiedAt: row.created_at,
    });
  }
  return register;
}

/** TRUE only when this exact record and this exact figure pair were classified. */
export function hasLegacyAnomaly(
  register: Map<string, LegacyAnomalyRecord>,
  entityType: string,
  entityId: string,
  storedValue: string,
  expectedValue: string,
): boolean {
  return register.has(legacyAnomalyKey(entityType, entityId, storedValue, expectedValue));
}
