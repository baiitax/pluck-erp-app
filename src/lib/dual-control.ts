/**
 * ============================================================================
 *  DUAL CONTROL — segregation of duties for financial approvals
 *  ---------------------------------------------------------------------------
 *  RBAC deliberately grants a role both sides of an approval pair so the
 *  business keeps running when one officer is unavailable. That is a
 *  permission, not a licence to approve your own document: a ledger where the
 *  capturer can also approve is a ledger with one signature.
 *
 *  The house convention already exists in stock reconciliation
 *  (`decideOverride` in `services/stock-reconciliation-engine.ts`):
 *
 *      • a DIFFERENT user approves  → allowed, no ceremony
 *      • the SAME user approves      → refused, unless they are the DIRECTOR
 *                                      and they write a justification of at
 *                                      least MIN_SELF_APPROVAL_REASON chars,
 *                                      which is stored on the record and in
 *                                      the audit trail.
 *
 *  This module applies that convention to every approval in the ERP so the
 *  control is one rule with one implementation rather than seven ad-hoc
 *  checks. Enforcement is server-side inside the caller's transaction, using
 *  the capturer read from the row itself — a hand-crafted Server Action call
 *  cannot bypass it.
 *
 *  The rule applies to approvals from now on. Rows already in the ledger that
 *  were seeded (captured and approved by the same account during data load)
 *  are history and are not rewritten.
 * ============================================================================
 */

import type { Role } from '@/lib/rbac';

/** Minimum characters in a director's self-approval justification. */
export const MIN_SELF_APPROVAL_REASON = 12;

export type DualControlDecision =
  | { allow: true; selfApproval: boolean; reason: string | null }
  | { allow: false; code: 'SELF_APPROVAL_NOT_PERMITTED' | 'JUSTIFICATION_REQUIRED'; message: string };

/**
 * Decide whether `actorId` may approve a document captured by `capturedById`.
 * `justification` is only consulted for a director self-approving.
 */
export function decideDualControl(input: {
  role: Role | string;
  actorId: string;
  capturedById: string | null | undefined;
  justification?: string | null;
}): DualControlDecision {
  const { role, actorId, capturedById } = input;

  // No recorded capturer (legacy/ETL rows) or a different approver: nothing to do.
  if (!capturedById || capturedById !== actorId) {
    return { allow: true, selfApproval: false, reason: null };
  }

  if (role !== 'DIRECTOR') {
    return {
      allow: false,
      code: 'SELF_APPROVAL_NOT_PERMITTED',
      message:
        'You captured this document, so you cannot approve it. A second approver must sign it — that separation is the point of the control.',
    };
  }

  const reason = (input.justification ?? '').trim();
  if (reason.length < MIN_SELF_APPROVAL_REASON) {
    return {
      allow: false,
      code: 'JUSTIFICATION_REQUIRED',
      message: `You captured this document as well as approving it. Write at least ${MIN_SELF_APPROVAL_REASON} characters explaining why no second approver was available — it is stored on the record.`,
    };
  }

  return { allow: true, selfApproval: true, reason };
}

/** Throwing form for action bodies that propagate errors to the caller. */
export function assertDualControl(input: {
  role: Role | string;
  actorId: string;
  capturedById: string | null | undefined;
  justification?: string | null;
}): { selfApproval: boolean; reason: string | null } {
  const decision = decideDualControl(input);
  if (!decision.allow) throw new Error(`${decision.code}: ${decision.message}`);
  return { selfApproval: decision.selfApproval, reason: decision.reason };
}

/**
 * Field name carrying a self-approval justification from a form. `overrideReason`
 * is the name the dispatch-stock override already uses; both are accepted so one
 * prompt on a decision form can serve every approval.
 */
export function readJustification(formData: FormData): string {
  const value = formData.get('selfApprovalReason') ?? formData.get('overrideReason') ?? '';
  return String(value).trim();
}

/**
 * TRUE when this actor is looking at their own document and therefore needs a
 * justification before the approval will be accepted. Used by the UI to decide
 * whether to ask up front, so the common case (a second approver) is never
 * interrupted by a prompt.
 */
export function needsSelfApprovalJustification(
  actor: { userId: string; role: Role | string },
  capturedById: string | null | undefined,
): boolean {
  return Boolean(capturedById) && capturedById === actor.userId && actor.role === 'DIRECTOR';
}

/**
 * Text appended to a record's own reason/note column when a director
 * self-approves, mirroring the `| SELF-APPROVED: …` convention already used on
 * stock reconciliations. Tables without a free-text column carry the
 * justification in the audit entry instead.
 */
export function selfApprovalReasonSuffix(decision: { selfApproval: boolean; reason: string | null }): string | null {
  return decision.selfApproval && decision.reason ? `SELF-APPROVED: ${decision.reason}` : null;
}

/** The audit-log fields every approval writes so self-approvals are filterable. */
export function dualControlAuditFields(decision: { selfApproval: boolean; reason: string | null }): {
  selfApproved: boolean;
  justification: string | null;
} {
  return { selfApproved: decision.selfApproval, justification: decision.selfApproval ? decision.reason : null };
}
