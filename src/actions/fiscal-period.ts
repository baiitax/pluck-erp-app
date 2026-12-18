'use server';

import { revalidatePath } from 'next/cache';

import { describeActionError } from '@/lib/action-error-text';
import { requireActionSession } from '@/lib/session';
import {
  allowedTransitions,
  transitionFiscalPeriod,
  type FiscalPeriodStatusValue,
  type TransitionTarget,
} from '@/services/fiscal-period';

export interface PeriodActionState {
  error?: string;
  ok?: boolean;
  message?: string;
}

const TARGET_LABEL: Record<TransitionTarget, string> = {
  OPEN: 'REOPENED',
  SOFT_CLOSED: 'SOFT-CLOSED',
  HARD_LOCKED: 'HARD-LOCKED',
};

/**
 * Move a fiscal period along its lifecycle (OPEN → SOFT_CLOSED → HARD_LOCKED,
 * or a Director's reopen). DIRECTOR / CFO only — the service re-checks the role
 * and the legality of the transition inside the transaction, so a hand-crafted
 * POST cannot skip a step or lock a month that was never reviewed.
 */
export async function transitionFiscalPeriodAction(
  _prev: PeriodActionState,
  formData: FormData,
): Promise<PeriodActionState> {
  let session;
  try {
    session = await requireActionSession();
  } catch (e) {
    return { error: describeActionError(e) };
  }
  if (session.role !== 'DIRECTOR' && session.role !== 'CFO') {
    return { error: describeActionError(new Error('FORBIDDEN: Only the Director or CFO may close or reopen a fiscal period.')) };
  }

  const periodId = String(formData.get('periodId') ?? '').trim();
  const to = String(formData.get('to') ?? '').trim() as TransitionTarget;
  const notes = String(formData.get('closingNotes') ?? '').trim() || null;
  if (!periodId || !/^(OPEN|SOFT_CLOSED|HARD_LOCKED)$/.test(to)) {
    return { error: 'Choose a period and a valid target status.' };
  }
  // Closing to HARD_LOCKED asks for an explicit confirmation of the close.
  if (to === 'HARD_LOCKED' && formData.get('confirmHardLock') !== 'on') {
    return { error: 'Confirm that the month has been reviewed before hard-locking it.' };
  }

  try {
    const updated = await transitionFiscalPeriod({ periodId, to, actor: session, notes });
    revalidatePath('/finance/periods');
    revalidatePath('/');
    return { ok: true, message: `Fiscal period ${updated.periodCode} is now ${TARGET_LABEL[to]}.` };
  } catch (e) {
    return { error: describeActionError(e) };
  }
}

/**
 * What the UI should offer for a period, given the signed-in role — the same
 * rule the service enforces, so a control is never rendered that the server
 * will refuse.
 */
export async function periodControlOptions(
  status: FiscalPeriodStatusValue,
): Promise<{ role: string; canAct: boolean; targets: TransitionTarget[] }> {
  let session;
  try {
    session = await requireActionSession();
  } catch {
    return { role: 'ANONYMOUS', canAct: false, targets: [] };
  }
  const targets = allowedTransitions(status, session.role);
  return { role: session.role, canAct: targets.length > 0, targets };
}
