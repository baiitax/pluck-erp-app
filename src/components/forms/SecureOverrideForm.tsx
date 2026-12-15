'use client';

import { useActionState, useState } from 'react';
import { BsExclamationCircle, BsShieldLock } from 'react-icons/bs';

/**
 * Secure override control.
 *
 * Posting a store check moves stock, so it is not a one-click action. Clicking
 * "Post" opens a confirmation panel that asks for the approver's own password —
 * an open session on an unattended screen must not be able to move stock — and,
 * when the approver also captured the check, a written justification that is
 * stored on the record.
 *
 * The server enforces all of this again; this panel only makes the requirement
 * visible before the attempt rather than after it fails.
 */
export interface OverrideState {
  error?: string;
  ok?: boolean;
  message?: string;
}

export default function SecureOverrideForm({
  action,
  id,
  reference,
  adjustmentKg,
  productLabel,
  isSelfCapture,
}: {
  action: (prev: OverrideState, formData: FormData) => Promise<OverrideState>;
  id: string;
  reference: string;
  adjustmentKg: string;
  productLabel: string;
  isSelfCapture: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const [open, setOpen] = useState(false);

  if (state.ok) {
    return <p className="rounded-lg bg-cfo-green-soft px-2.5 py-1.5 text-[11px] font-semibold text-cfo-green">{state.message}</p>;
  }

  if (!open) {
    return (
      <div className="flex flex-col items-start gap-1">
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-1 rounded-lg bg-cfo-green px-2.5 py-1.5 text-[11px] font-bold text-white"
        >
          <BsShieldLock size={11} aria-hidden /> Post
        </button>
        {state.error && <span className="max-w-[220px] text-[10.5px] font-semibold leading-snug text-cfo-red">{state.error}</span>}
      </div>
    );
  }

  return (
    <form action={formAction} className="w-[290px] rounded-xl border border-cfo-line bg-white p-3 shadow-sm">
      <input type="hidden" name="id" value={id} />

      <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-cfo-ink">
        <BsShieldLock size={12} aria-hidden /> Confirm override
      </p>
      <p className="mt-1 text-[11px] leading-snug text-cfo-muted">
        <span className="font-semibold text-cfo-ink">{reference}</span> · {productLabel} · adjustment{' '}
        <span className="font-semibold tabular-nums text-cfo-ink">{adjustmentKg} kg</span>. This changes the stock position
        every report is built from.
      </p>

      {isSelfCapture && (
        <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-cfo-orange-soft px-2 py-1.5 text-[10.5px] leading-snug text-cfo-orange">
          <BsExclamationCircle size={12} className="mt-px shrink-0" aria-hidden />
          You captured this check. Approving your own record needs a written reason.
        </p>
      )}

      <label className="mt-2 block text-[10.5px] font-semibold text-cfo-ink" htmlFor={`pw-${id}`}>
        Your password
      </label>
      <input
        id={`pw-${id}`}
        name="password"
        type="password"
        autoComplete="current-password"
        required
        placeholder="Re-enter to authorise"
        className="mt-1 h-8 w-full rounded-lg border border-cfo-line px-2 text-[12px]"
      />

      {isSelfCapture && (
        <>
          <label className="mt-2 block text-[10.5px] font-semibold text-cfo-ink" htmlFor={`why-${id}`}>
            Why no second approver?
          </label>
          <textarea
            id={`why-${id}`}
            name="justification"
            rows={2}
            placeholder="Stored on the record and in the audit trail"
            className="mt-1 w-full rounded-lg border border-cfo-line px-2 py-1 text-[11.5px]"
          />
        </>
      )}

      {state.error && (
        <p className="mt-2 flex items-start gap-1 rounded-lg bg-cfo-red-soft px-2 py-1.5 text-[10.5px] font-semibold leading-snug text-cfo-red">
          <BsExclamationCircle size={12} className="mt-px shrink-0" aria-hidden /> {state.error}
        </p>
      )}

      <div className="mt-2 flex items-center gap-1.5">
        <button
          type="submit"
          disabled={pending}
          className="inline-flex items-center gap-1 rounded-lg bg-cfo-green px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
        >
          <BsShieldLock size={11} aria-hidden /> {pending ? 'Authorising…' : 'Authorise'}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11px] font-bold text-cfo-muted"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
