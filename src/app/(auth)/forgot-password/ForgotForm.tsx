'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { BsCheckCircle, BsExclamationTriangle, BsKey, BsSearch } from 'react-icons/bs';

import {
  requestPasswordResetAction,
  resetPasswordAction,
  type ActionState,
} from '@/actions/auth-actions';

const INITIAL: ActionState = {};

const inputCls =
  'h-11 w-full rounded-xl border border-cfo-line bg-white px-3 text-[13px] text-cfo-ink placeholder:text-cfo-muted/60 focus:border-cfo-blue focus:outline-none focus:ring-2 focus:ring-cfo-blue/20';

/**
 * Two-step password recovery:
 *   Step 1 — request: enter staff email → a single-use SHA-256 hashed token is
 *            issued (expires in 60 minutes).
 *   Step 2 — reset:   paste the token, choose a new password satisfying the
 *            strong policy, confirm. Success redirects to `/login?reset=1`.
 */
export default function ForgotForm() {
  const [step, setStep] = useState<1 | 2>(1);

  const [reqState, reqAction, reqPending] = useActionState(requestPasswordResetAction, INITIAL);
  const [resetState, resetAction, resetPending] = useActionState(resetPasswordAction, INITIAL);

  return (
    <div className="space-y-5">
      {/* Step indicator */}
      <ol className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.12em]">
        <li className={step === 1 ? 'text-cfo-ink' : 'text-cfo-green'}>1 · Request</li>
        <li aria-hidden className="h-px flex-1 bg-cfo-line" />
        <li className={step === 2 ? 'text-cfo-ink' : 'text-cfo-muted'}>2 · Reset</li>
      </ol>

      {/* ---------------- STEP 1 ---------------- */}
      {step === 1 && (
        <form action={reqAction} className="space-y-4" noValidate>
          {reqState.error && (
            <p role="alert" className="flex items-start gap-2 rounded-xl border border-cfo-red/30 bg-cfo-red-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-red">
              <BsExclamationTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /> {reqState.error}
            </p>
          )}

          {reqState.ok && (
            <div
              role="status"
              className="rounded-xl border border-cfo-green/30 bg-cfo-green-soft px-3 py-2.5 text-[12px] text-cfo-green"
            >
              <p className="flex items-center gap-1.5 font-semibold">
                <BsCheckCircle size={13} aria-hidden /> {reqState.message}
              </p>
              {reqState.token && (
                <>
                  <p className="mt-2 text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-green/80">
                    Reset token (demo transport)
                  </p>
                  <code className="mt-1 block break-all rounded-lg border border-cfo-green/20 bg-white px-2.5 py-2 font-mono text-[10.5px] text-cfo-ink">
                    {reqState.token}
                  </code>
                  <p className="mt-1.5 text-[10.5px] text-cfo-muted">
                    In production this token is emailed. Copy it and continue to step 2.
                  </p>
                </>
              )}
              <button
                type="button"
                onClick={() => setStep(2)}
                className="mt-3 inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[12.5px] font-bold text-white"
              >
                <BsKey size={13} aria-hidden /> Continue to set a new password
              </button>
            </div>
          )}

          <label className="block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
              Staff email
            </span>
            <input name="email" type="email" autoComplete="email" required placeholder="you@pluckagro.ng" className={inputCls} />
          </label>

          <button
            type="submit"
            disabled={reqPending}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-blue text-[13px] font-bold text-white disabled:opacity-60"
          >
            {reqPending ? (
              <>
                <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                Issuing token…
              </>
            ) : (
              <>
                <BsSearch size={13} aria-hidden /> Request reset token
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => setStep(2)}
            className="w-full text-center text-[11.5px] font-semibold text-cfo-blue hover:underline"
          >
            I already have a reset token →
          </button>
        </form>
      )}

      {/* ---------------- STEP 2 ---------------- */}
      {step === 2 && (
        <form action={resetAction} className="space-y-4" noValidate>
          {resetState.error && (
            <p role="alert" className="flex items-start gap-2 rounded-xl border border-cfo-red/30 bg-cfo-red-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-red">
              <BsExclamationTriangle size={13} className="mt-0.5 shrink-0" aria-hidden /> {resetState.error}
            </p>
          )}

          <label className="block">
            <span className="mb-1.5 block text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
              Single-use reset token
            </span>
            <textarea
              name="token"
              required
              rows={2}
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
            disabled={resetPending}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[13px] font-bold text-white disabled:opacity-60"
          >
            {resetPending ? (
              <>
                <span aria-hidden className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/30 border-t-white" />
                Updating password…
              </>
            ) : (
              <>
                <BsKey size={13} aria-hidden /> Set new password
              </>
            )}
          </button>

          <div className="flex items-center justify-between text-[11.5px]">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="font-semibold text-cfo-blue hover:underline"
            >
              ← Back to step 1
            </button>
            <Link href="/login" className="font-semibold text-cfo-muted hover:text-cfo-ink hover:underline">
              Sign in
            </Link>
          </div>
        </form>
      )}
    </div>
  );
}
