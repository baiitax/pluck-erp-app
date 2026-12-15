'use client';

import { useTransition } from 'react';
import { BsCheckLg, BsX } from 'react-icons/bs';

/**
 * Inline approve / reject control for queue pages. Posts hidden `id` + `decision`
 * (or `action`) to a void Server Action and refreshes the route.
 */
export default function DecisionForm({
  action, id, name = 'decision', approveValue = 'APPROVED', rejectValue, approveLabel = 'Approve', rejectLabel = 'Reject', note,
}: {
  action: (fd: FormData) => Promise<void>;
  id: string;
  name?: 'decision' | 'action' | 'status' | 'next';
  approveValue?: string;
  rejectValue?: string;
  approveLabel?: string;
  rejectLabel?: string;
  note?: boolean;
}) {
  const [pending, start] = useTransition();
  const submit = (value: string, noteText?: string) => {
    const fd = new FormData();
    fd.set('id', id);
    fd.set(name, value);
    if (noteText) fd.set('decisionNote', noteText);
    start(async () => { await action(fd); });
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (note) {
            const t = window.prompt(`${approveLabel} — decision note (optional)`) ?? '';
            submit(approveValue, t);
          } else submit(approveValue);
        }}
        className="inline-flex items-center gap-1 rounded-lg bg-cfo-green px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
      >
        <BsCheckLg size={11} aria-hidden /> {approveLabel}
      </button>
      {rejectValue && (
        <button
          type="button"
          disabled={pending}
          onClick={() => submit(rejectValue)}
          className="inline-flex items-center gap-1 rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11px] font-bold text-cfo-red disabled:opacity-50"
        >
          <BsX size={13} aria-hidden /> {rejectLabel}
        </button>
      )}
    </div>
  );
}
