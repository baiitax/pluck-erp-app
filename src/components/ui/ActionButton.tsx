'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { BsArrowRepeat, BsCheckCircle, BsExclamationCircle } from 'react-icons/bs';

/**
 * A single-click approval that can actually fail loudly.
 *
 * The farm approval queues used plain `<form action={voidServerAction}>`
 * buttons. When the mutation threw — a closed fiscal period, a stock shortfall,
 * a withdrawal lock — the server action rejected, the rejection surfaced as an
 * unhandled error on the boundary, and the button simply span: the CFO/Director
 * was left with a hanging button and no reason. This component keeps the button
 * on screen, shows the spinner while the action runs, and puts the action's own
 * error message next to it when it does.
 *
 * The action is passed a FormData with any hidden `fields` plus `id`, exactly
 * like a form post, so the void-style server actions are unchanged.
 */
export default function ActionButton({
  action,
  id,
  fields,
  children,
  pendingLabel,
  className = '',
  label,
}: {
  /** Resolves to `{ ok, message }` or `{ error }` so the reason is shown inline. */
  action: (fd: FormData) => Promise<{ ok?: boolean; error?: string; message?: string } | void>;
  id: string;
  /** Extra hidden fields (e.g. `decision`), posted alongside `id`. */
  fields?: Record<string, string>;
  children: React.ReactNode;
  pendingLabel?: string;
  className?: string;
  /** Accessible label when the button text alone would be ambiguous (table rows). */
  label?: string;
}) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button
        type="button"
        disabled={pending}
        aria-label={label}
        onClick={() => {
          setResult(null);
          start(async () => {
            try {
              const fd = new FormData();
              fd.set('id', id);
              for (const [key, value] of Object.entries(fields ?? {})) fd.set(key, value);
              const outcome = await action(fd);
              if (outcome && outcome.error) {
                setResult({ ok: false, text: describe(outcome.error) });
                return;
              }
              setResult({ ok: true, text: outcome?.message ?? 'Posted' });
              router.refresh();
            } catch (error) {
              setResult({ ok: false, text: describe(error) });
            }
          });
        }}
        className={className || 'inline-flex items-center gap-1.5 rounded-lg bg-cfo-blue px-2.5 py-1 text-[11px] font-bold text-white hover:bg-cfo-blue/90 disabled:opacity-60'}
      >
        {pending && <BsArrowRepeat className="animate-spin" size={12} aria-hidden />}
        {pending && pendingLabel ? pendingLabel : children}
      </button>
      {result && !result.ok && (
        <span role="alert" className="flex items-start gap-1 text-[10.5px] font-semibold leading-snug text-cfo-red">
          <BsExclamationCircle size={11} aria-hidden className="mt-0.5 shrink-0" /> {result.text}
        </span>
      )}
      {result?.ok && (
        <span className="flex items-center gap-1 text-[10.5px] font-semibold text-cfo-green">
          <BsCheckCircle size={11} aria-hidden /> Posted
        </span>
      )}
    </span>
  );
}

/** Server-action errors arrive as plain Error; keep the operator-facing sentence. */
function describe(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // Next prefixes server-action failures with a digest line in production.
  const cleaned = message.split('\n').filter((line) => !/^Digest:/i.test(line)).join(' ').trim();
  if (/^UNAUTHENTICATED$/.test(cleaned)) return 'Your session has expired — sign in again.';
  if (/^FORBIDDEN/.test(cleaned)) return 'You do not have permission to approve this.';
  if (/^NEXT_REDIRECT/.test(cleaned)) return 'Redirected — reload the page.';
  return cleaned.slice(0, 220) || 'The action failed.';
}
