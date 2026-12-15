'use client';

import { useState } from 'react';

import type { ActionState } from '@/actions/treasury';

/** Inline share reprice control — posts id + currentUnitPrice to the action. */
export default function RepriceForm({
  id, action, isShares = true,
}: {
  id: string;
  isShares?: boolean;
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
}) {
  const [value, setValue] = useState('');
  const [pending, setPending] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    if (!value) return;
    setPending(true);
    const fd = new FormData();
    fd.set('id', id);
    fd.set('currentUnitPrice', value);
    const res = await action({}, fd);
    setPending(false);
    if (res.error) setErr(res.error); else { setErr(null); setValue(''); }
  }

  return (
    <div className="flex items-center gap-1.5">
      <input
        name="currentUnitPrice"
        type="number"
        step="0.0001"
        min="0"
        placeholder={isShares ? 'Unit price' : 'Total value'}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="h-8 w-24 rounded-lg border border-cfo-line px-2 text-[11px]"
      />
      <button
        type="button"
        disabled={pending || !value}
        onClick={submit}
        className="rounded-lg bg-cfo-blue px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
      >
        {pending ? '…' : 'Reprice'}
      </button>
      {err && <span className="text-[10.5px] text-cfo-red">{err}</span>}
    </div>
  );
}
