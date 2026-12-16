import { describe, expect, it } from 'vitest';

import {
  MIN_SELF_APPROVAL_REASON,
  decideDualControl,
  dualControlAuditFields,
  needsSelfApprovalJustification,
  selfApprovalReasonSuffix,
} from '@/lib/dual-control';
import {
  canTransitionInstruction,
  checkInstructionTransition,
  nextForwardInstructionStatus,
} from '@/lib/instruction-state';

// ---------------------------------------------------------------------------
//  DUAL CONTROL — segregation of duties on financial approvals
// ---------------------------------------------------------------------------

describe('decideDualControl', () => {
  const capturer = 'user-a';

  it('allows a different approver with no ceremony, for any role', () => {
    for (const role of ['DIRECTOR', 'CFO', 'HOD', 'OPERATIONS_STAFF']) {
      expect(decideDualControl({ role, actorId: 'user-b', capturedById: capturer })).toEqual({
        allow: true, selfApproval: false, reason: null,
      });
    }
  });

  it('allows when the document has no recorded capturer (legacy rows)', () => {
    expect(decideDualControl({ role: 'CFO', actorId: capturer, capturedById: null }).allow).toBe(true);
    expect(decideDualControl({ role: 'CFO', actorId: capturer, capturedById: undefined }).allow).toBe(true);
  });

  it('refuses self-approval by a non-director, however long the justification', () => {
    const d = decideDualControl({
      role: 'CFO', actorId: capturer, capturedById: capturer,
      justification: 'a perfectly good and very long justification',
    });
    expect(d.allow).toBe(false);
    if (!d.allow) expect(d.code).toBe('SELF_APPROVAL_NOT_PERMITTED');
  });

  it('refuses director self-approval without an adequate justification', () => {
    const short = decideDualControl({ role: 'DIRECTOR', actorId: capturer, capturedById: capturer, justification: 'too short' });
    expect(short.allow).toBe(false);
    if (!short.allow) expect(short.code).toBe('JUSTIFICATION_REQUIRED');
    const missing = decideDualControl({ role: 'DIRECTOR', actorId: capturer, capturedById: capturer });
    expect(missing.allow).toBe(false);
  });

  it('allows director self-approval at exactly the minimum reason length', () => {
    const reason = 'x'.repeat(MIN_SELF_APPROVAL_REASON);
    const d = decideDualControl({ role: 'DIRECTOR', actorId: capturer, capturedById: capturer, justification: reason });
    expect(d).toEqual({ allow: true, selfApproval: true, reason });
  });

  it('trims whitespace before measuring the justification', () => {
    const d = decideDualControl({
      role: 'DIRECTOR', actorId: capturer, capturedById: capturer,
      justification: `   ${' '.repeat(20)}short`,
    });
    expect(d.allow).toBe(false);
  });
});

describe('dual control helpers', () => {
  it('stamps a suffix only when a director actually self-approved', () => {
    expect(selfApprovalReasonSuffix({ selfApproval: true, reason: 'no CFO available' })).toBe('SELF-APPROVED: no CFO available');
    expect(selfApprovalReasonSuffix({ selfApproval: false, reason: null })).toBeNull();
  });

  it('writes the audit fields a later reviewer needs', () => {
    expect(dualControlAuditFields({ selfApproval: true, reason: 'no CFO available' }))
      .toEqual({ selfApproved: true, justification: 'no CFO available' });
    expect(dualControlAuditFields({ selfApproval: false, reason: null }))
      .toEqual({ selfApproved: false, justification: null });
  });

  it('prompts only a director looking at their own document', () => {
    expect(needsSelfApprovalJustification({ userId: 'a', role: 'DIRECTOR' }, 'a')).toBe(true);
    expect(needsSelfApprovalJustification({ userId: 'a', role: 'CFO' }, 'a')).toBe(false);
    expect(needsSelfApprovalJustification({ userId: 'a', role: 'DIRECTOR' }, 'b')).toBe(false);
    expect(needsSelfApprovalJustification({ userId: 'a', role: 'DIRECTOR' }, null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
//  BANK INSTRUCTION STATE MACHINE
// ---------------------------------------------------------------------------

describe('instruction state machine', () => {
  it('walks the legal forward path', () => {
    expect(canTransitionInstruction('PENDING', 'APPROVED')).toBe(true);
    expect(canTransitionInstruction('APPROVED', 'SENT')).toBe(true);
    expect(canTransitionInstruction('SENT', 'PROCESSED')).toBe(true);
    expect(canTransitionInstruction('PROCESSED', 'COMPLETED')).toBe(true);
  });

  it('refuses skips, reversals and anything from a terminal state', () => {
    expect(canTransitionInstruction('PENDING', 'SENT')).toBe(false);
    expect(canTransitionInstruction('PENDING', 'COMPLETED')).toBe(false);
    expect(canTransitionInstruction('APPROVED', 'COMPLETED')).toBe(false);
    expect(canTransitionInstruction('COMPLETED', 'APPROVED')).toBe(false);
    expect(canTransitionInstruction('COMPLETED', 'SENT')).toBe(false);
    expect(canTransitionInstruction('REJECTED', 'APPROVED')).toBe(false);
    expect(canTransitionInstruction('CANCELLED', 'PENDING')).toBe(false);
  });

  it('allows cancellation until COMPLETED but not after', () => {
    expect(canTransitionInstruction('PENDING', 'CANCELLED')).toBe(true);
    expect(canTransitionInstruction('APPROVED', 'CANCELLED')).toBe(true);
    expect(canTransitionInstruction('SENT', 'CANCELLED')).toBe(true);
    expect(canTransitionInstruction('PROCESSED', 'CANCELLED')).toBe(true);
    expect(canTransitionInstruction('COMPLETED', 'CANCELLED')).toBe(false);
  });

  it('explains a refusal in operator terms rather than just invalid', () => {
    const terminal = checkInstructionTransition('COMPLETED', 'APPROVED');
    expect(terminal.ok).toBe(false);
    expect(terminal.message).toMatch(/final/i);
    const illegal = checkInstructionTransition('PENDING', 'COMPLETED');
    expect(illegal.ok).toBe(false);
    expect(illegal.message).toMatch(/APPROVED/);
  });

  it('names the single forward step, or null at the end of the path', () => {
    expect(nextForwardInstructionStatus('APPROVED')).toBe('SENT');
    expect(nextForwardInstructionStatus('SENT')).toBe('PROCESSED');
    expect(nextForwardInstructionStatus('PROCESSED')).toBe('COMPLETED');
    expect(nextForwardInstructionStatus('PENDING')).toBeNull();
    expect(nextForwardInstructionStatus('COMPLETED')).toBeNull();
  });
});
