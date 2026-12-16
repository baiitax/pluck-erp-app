/**
 * ============================================================================
 *  BANK INSTRUCTION STATE MACHINE
 *  ---------------------------------------------------------------------------
 *  `advanceBankInstructionAction` accepted five target statuses from ANY
 *  current state: an APPROVED instruction could be jumped straight to COMPLETED
 *  without ever being SENT, and a COMPLETED instruction could be reset to
 *  APPROVED or REJECTED. `decideBankInstructionAction` separately let a PENDING
 *  instruction be set to SENT or COMPLETED. Money movement needs a single
 *  ordered path:
 *
 *      PENDING ──approve──▶ APPROVED ──send──▶ SENT ──process──▶ PROCESSED
 *         │                    │                  │                 │
 *         └──reject──▶ REJECTED└──cancel──▶ CANCELLED◀──────────────┘
 *                                                    └──complete──▶ COMPLETED
 *
 *  Everything else is refused with a message naming the legal next steps.
 *  This is a pure module so it can be unit-tested and reused by a DB trigger
 *  if one is added later.
 * ============================================================================
 */

export type InstructionStatusValue =
  | 'PENDING'
  | 'APPROVED'
  | 'SENT'
  | 'PROCESSED'
  | 'COMPLETED'
  | 'REJECTED'
  | 'CANCELLED';

/** The transitions an operator may make, keyed by current status. */
export const INSTRUCTION_TRANSITIONS: Record<InstructionStatusValue, readonly InstructionStatusValue[]> = {
  PENDING: ['APPROVED', 'REJECTED', 'CANCELLED'],
  APPROVED: ['SENT', 'CANCELLED'],
  SENT: ['PROCESSED', 'CANCELLED'],
  PROCESSED: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
};

/** Statuses after which the instruction is terminal — no further edits. */
export const TERMINAL_INSTRUCTION_STATUSES: readonly InstructionStatusValue[] = ['COMPLETED', 'REJECTED', 'CANCELLED'];

/** TRUE when `from → to` is a legal transition. */
export function canTransitionInstruction(from: string, to: string): boolean {
  const allowed = INSTRUCTION_TRANSITIONS[from as InstructionStatusValue];
  if (!allowed) return false;
  return (allowed as readonly string[]).includes(to);
}

export interface TransitionCheck {
  ok: boolean;
  message?: string;
}

/**
 * Validate a transition. The message is written for the operator, so it says
 * what the instruction is waiting for rather than just "invalid".
 */
export function checkInstructionTransition(from: string, to: string): TransitionCheck {
  if (canTransitionInstruction(from, to)) return { ok: true };
  const allowed = INSTRUCTION_TRANSITIONS[from as InstructionStatusValue] ?? [];
  const reason =
    allowed.length === 0
      ? `This instruction is ${from}, which is final — it cannot be changed.`
      : `A ${from} instruction can only move to ${allowed.join(', ')}; ${to} is not a legal next step.`;
  return { ok: false, message: reason };
}

/** The single forward step for the status badge, or null when the path ends. */
export function nextForwardInstructionStatus(from: string): InstructionStatusValue | null {
  switch (from) {
    case 'APPROVED':
      return 'SENT';
    case 'SENT':
      return 'PROCESSED';
    case 'PROCESSED':
      return 'COMPLETED';
    default:
      return null;
  }
}
