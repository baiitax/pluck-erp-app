'use client';

import { useActionState } from 'react';
import { BsExclamationTriangle } from 'react-icons/bs';

import { resetPasswordAction, type ActionState } from '@/actions/auth-actions';

const INITIAL: ActionState = {};

const inputCls =
  'h-11 w-full rounded-xl border border-cfo-line bg-white px-3 text-[13px] text-cfo-ink placeholder:text-cfo-muted/60 focus:border-cfo-blue focus:outline-none focus:ring-2 focus:ring-cfo-blue/20';

export default function ResetForm({ defaultToken }: { defaultToken: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, INITIAL);

  return (
    <form action={action} className="space-y-4" noValidate>
      {state.error && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-cfo-red/30 bg-cfo-red-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-red"
        >
          <BsExclamationTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /> {state.error}
        </p>
      )}

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          Reset token
        </span>
        <textarea
          name="token"
          required
          rows={2}
          defaultValue={defaultToken}
          placeholder="Paste the 64-character token"
          className="w-full rounded-xl border border-cfo-line bg-white px-3 py-2 font-mono text-[11px] text-cfo-ink focus:border-cfo-blue focus:outline-none focus:ring-2 focus:ring-cfo-blue/20"
        />
      </label>

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          New password
        </span>
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          placeholder="At least 8 characters"
          className={inputCls}
        />
        <span className="mt-1 block text-[10.5px] leading-snug text-cfo-muted">
          Minimum 8 characters with an uppercase letter, a lowercase letter, and a number or symbol.
        </span>
      </label>

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          Confirm new password
        </span>
        <input
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          className={inputCls}
        />
      </label>

      <button
        type="submit"
        disabled={pending}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[13px] font-bold text-white disabled:opacity-60"
      >
        {pending ? (
          <>
            <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
            Updating password…
          </>
        ) : (
          'Update password'
        )}
      </button>
    </form>
  );
}
