'use client';

import { useActionState, useState } from 'react';
import { BsExclamationTriangle, BsEye, BsEyeSlash, BsShieldLock } from 'react-icons/bs';

import { loginAction, type ActionState } from '@/actions/auth-actions';

const INITIAL: ActionState = {};

const inputCls =
  'h-11 w-full rounded-xl border border-cfo-line bg-white px-3 text-[13px] text-cfo-ink placeholder:text-cfo-muted/60 focus:border-cfo-blue focus:outline-none focus:ring-2 focus:ring-cfo-blue/20';

/**
 * Corporate sign-in form.
 *   - accepts a staff EMAIL or STAFF CODE (`PLK-EMP-0001` or `0001`)
 *   - password visibility toggle (BsEye / BsEyeSlash)
 *   - React 19 `useActionState` error banner + pending state
 */
export default function LoginForm({ callbackUrl }: { callbackUrl?: string }) {
  const [state, formAction, pending] = useActionState(loginAction, INITIAL);
  const [showPassword, setShowPassword] = useState(false);

  return (
    <form action={formAction} className="space-y-4" noValidate>
      {callbackUrl && <input type="hidden" name="callbackUrl" value={callbackUrl} />}

      {state.error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-cfo-red/30 bg-cfo-red-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-red"
        >
          <BsExclamationTriangle size={13} className="mt-0.5 shrink-0" aria-hidden />
          <span>{state.error}</span>
        </div>
      )}

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          Email or staff code
        </span>
        <input
          name="identifier"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          placeholder="cfo@pluckagro.ng · PLK-EMP-0002 · 0002"
          className={inputCls}
          aria-invalid={state.error ? true : undefined}
        />
      </label>

      <label className="block">
        <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
          Password
        </span>
        <span className="relative block">
          <input
            name="password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            required
            placeholder="••••••••••"
            className={`${inputCls} pr-11`}
            aria-invalid={state.error ? true : undefined}
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            aria-pressed={showPassword}
            className="absolute right-1.5 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-cfo-muted hover:bg-cfo-surface-2 hover:text-cfo-ink"
          >
            {showPassword ? <BsEyeSlash size={15} aria-hidden /> : <BsEye size={15} aria-hidden />}
          </button>
        </span>
      </label>

      <button
        type="submit"
        disabled={pending}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[13px] font-bold text-white transition-opacity disabled:opacity-60"
      >
        {pending ? (
          <>
            <span
              aria-hidden
              className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white"
            />
            Verifying credentials…
          </>
        ) : (
          <>
            <BsShieldLock size={13} aria-hidden /> Sign in securely
          </>
        )}
      </button>

      <p className="text-center text-[11px] leading-relaxed text-cfo-muted">
        By signing in you accept that all activity is recorded in the audit trail.
      </p>
    </form>
  );
}
