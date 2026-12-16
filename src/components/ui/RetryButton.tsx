'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { BsArrowClockwise } from 'react-icons/bs';

/**
 * Re-runs the current server component render.
 *
 * Used by `DataUnavailable` so a dropped Neon connection is a moment rather
 * than a dead end: the read layer already exhausted its automatic retries, and
 * one more attempt usually lands on a resumed compute.
 */
export default function RetryButton({ label = 'Retry' }: { label?: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [clicked, setClicked] = useState(false);

  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        setClicked(true);
        start(() => router.refresh());
      }}
      className="mt-2 inline-flex h-8 items-center gap-1.5 rounded-lg border border-cfo-red/30 bg-white px-3 text-[11.5px] font-semibold text-cfo-red transition-colors duration-150 hover:bg-cfo-red-soft disabled:opacity-60"
    >
      <BsArrowClockwise size={12} aria-hidden className={pending ? 'animate-spin' : ''} />
      {pending ? 'Reloading…' : clicked ? 'Retry again' : label}
    </button>
  );
}
