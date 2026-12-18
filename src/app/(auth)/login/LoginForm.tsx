'use client';

import { useActionState, useEffect, useId, useRef, useState } from 'react';
import {
  BsArrowRight,
  BsCapslockFill,
  BsCheckCircleFill,
  BsEnvelope,
  BsExclamationTriangle,
  BsEye,
  BsEyeSlash,
  BsLock,
  BsPersonBadge,
  BsShieldLock,
} from 'react-icons/bs';

import { loginAction, type ActionState } from '@/actions/auth-actions';

const INITIAL: ActionState = {};

/**
 * The identifier field takes a staff EMAIL or a staff CODE. Classifying the
 * partial input lets the form relabel itself and show the matching affordance
 * without ever telling the user which of the two the server expects.
 */
type IdentifierKind = 'empty' | 'email' | 'code';

function classifyIdentifier(value: string): IdentifierKind {
  const v = value.trim();
  if (v.length === 0) return 'empty';
  if (v.includes('@')) return 'email';
  if (/^[A-Za-z]{1,4}-?[A-Za-z]{0,4}-?[0-9]+$/.test(v) || /^[0-9]{1,8}$/.test(v)) return 'code';
  return 'email';
}

const fieldBase =
  'peer h-12 w-full rounded-xl border bg-white pl-11 pr-3 text-[13.5px] font-medium text-cfo-ink ' +
  'placeholder:font-normal placeholder:text-cfo-muted/55 transition-shadow duration-150 ' +
  'focus:outline-none focus:ring-4';

/**
 * Corporate sign-in form.
 *   - accepts a staff EMAIL or STAFF CODE (`PLK-EMP-0001` or `0001`) and adapts
 *     its label / icon to what is being typed
 *   - inline per-field validation on submit, cleared as soon as the field is edited
 *   - password visibility toggle + Caps Lock warning
 *   - React 19 `useActionState` error banner, pending state and success state
 *   - a failed attempt is announced through an aria-live region so a screen
 *     reader hears it; focus returns to the first invalid field
 */
export default function LoginForm({
  callbackUrl,
  notice,
}: {
  callbackUrl?: string;
  notice?: { kind: 'success' | 'info' | 'warning'; message: string } | null;
}) {
  const [state, formAction, pending] = useActionState(loginAction, INITIAL);
  const [showPassword, setShowPassword] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [capsOn, setCapsOn] = useState(false);

  const identifierRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const identErrId = useId();
  const passErrId = useId();

  const kind = classifyIdentifier(identifier);

  // A fresh server error means a submission landed — surface it to assistive tech.
  useEffect(() => {
    if (state.error) setAttempted(true);
  }, [state.error]);

  // Server says the password was wrong → put the caret back in the password box.
  useEffect(() => {
    if (state.error) passwordRef.current?.focus();
  }, [state.error]);

  const identifierError =
    attempted && identifier.trim().length < 2 ? 'Enter your email or staff code.' : null;
  const passwordError = attempted && password.length === 0 ? 'Enter your password.' : null;
  const hasFieldError = Boolean(identifierError || passwordError);

  const showServerError = Boolean(state.error) && !hasFieldError;
  const invalid = Boolean(state.error) || hasFieldError;

  /** A rejected sign-in is not field-specific, but the caret lands in the
   *  password box, so that is the one that carries the invalid styling. */
  const passwordInvalid = Boolean(passwordError) || showServerError;

  return (
    <form
      action={formAction}
      noValidate
      onSubmit={(e) => {
        setAttempted(true);
        const ident = identifier.trim();
        if (ident.length < 2 || password.length === 0) {
          e.preventDefault();
          if (ident.length < 2) identifierRef.current?.focus();
          else passwordRef.current?.focus();
        }
      }}
      className="space-y-5"
      aria-busy={pending}
    >
      {callbackUrl && <input type="hidden" name="callbackUrl" value={callbackUrl} />}

      {/* ---- status / error region ---- */}
      <div aria-live="polite" aria-atomic="true">
        {showServerError && (
          <div
            role="alert"
            className="animate-cfo-fade flex items-start gap-2.5 rounded-xl border border-cfo-red/25 bg-cfo-red-soft px-3.5 py-3 text-[12.5px] font-semibold leading-snug text-cfo-red"
          >
            <span className="mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-cfo-red/10">
              <BsExclamationTriangle size={11} aria-hidden />
            </span>
            <span>
              {state.error}
              <span className="mt-0.5 block text-[11px] font-medium text-cfo-red/75">
                Check the details and try again, or contact your administrator.
              </span>
            </span>
          </div>
        )}

        {notice && !state.error && (
          <div
            role={notice.kind === 'warning' ? 'alert' : 'status'}
            className={[
              'animate-cfo-fade flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[12.5px] font-semibold leading-snug',
              notice.kind === 'success'
                ? 'border-cfo-green/25 bg-cfo-green-soft text-cfo-green'
                : notice.kind === 'warning'
                  ? 'border-cfo-orange/35 bg-cfo-orange-soft text-cfo-orange'
                  : 'border-cfo-line bg-cfo-surface-2 text-cfo-ink',
            ].join(' ')}
          >
            <span className="mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full bg-current/10">
              {notice.kind === 'success' ? (
                <BsCheckCircleFill size={12} aria-hidden />
              ) : (
                <BsShieldLock size={11} aria-hidden />
              )}
            </span>
            <span>{notice.message}</span>
          </div>
        )}
      </div>

      {/* ---- identifier ---- */}
      <div>
        <label
          htmlFor="login-identifier"
          className="mb-1.5 flex items-baseline justify-between gap-2"
        >
          <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
            {kind === 'code' ? 'Staff code' : 'Staff email or code'}
          </span>
          {kind === 'code' && (
            <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-cfo-green">
              <BsPersonBadge size={11} aria-hidden /> Staff code recognised
            </span>
          )}
        </label>
        <div className="relative">
          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-cfo-muted transition-colors peer-focus:text-cfo-green">
            {kind === 'code' ? (
              <BsPersonBadge size={16} aria-hidden />
            ) : (
              <BsEnvelope size={15} aria-hidden />
            )}
          </span>
          <input
            ref={identifierRef}
            id="login-identifier"
            name="identifier"
            type="text"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            placeholder="cfo@pluckagro.ng or PLK-EMP-0002"
            aria-describedby={identifierError ? identErrId : hintId}
            aria-invalid={identifierError ? true : undefined}
            className={[
              fieldBase,
              identifierError
                ? 'border-cfo-red/60 focus:border-cfo-red focus:ring-cfo-red/15'
                : 'border-cfo-line hover:border-cfo-line-2 focus:border-cfo-green focus:ring-cfo-green/15',
            ].join(' ')}
          />
        </div>
        {identifierError ? (
          <p id={identErrId} className="mt-1.5 text-[11.5px] font-semibold text-cfo-red">
            {identifierError}
          </p>
        ) : (
          <p id={hintId} className="mt-1.5 text-[11px] leading-snug text-cfo-muted">
            Use the email on your staff record, or the code printed on your ID card.
          </p>
        )}
      </div>

      {/* ---- password ---- */}
      <div>
        <label htmlFor="login-password" className="mb-1.5 flex items-baseline justify-between gap-2">
          <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
            Password
          </span>
          {capsOn && (
            <span
              role="status"
              className="animate-cfo-fade inline-flex items-center gap-1 text-[10.5px] font-bold text-cfo-orange"
            >
              <BsCapslockFill size={11} aria-hidden /> Caps Lock is on
            </span>
          )}
        </label>
        <div className="relative">
          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-cfo-muted">
            <BsLock size={15} aria-hidden />
          </span>
          <input
            ref={passwordRef}
            id="login-password"
            name="password"
            type={showPassword ? 'text' : 'password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyUp={(e) => setCapsOn(e.getModifierState?.('CapsLock') ?? false)}
            onKeyDown={(e) => setCapsOn(e.getModifierState?.('CapsLock') ?? false)}
            onBlur={() => setCapsOn(false)}
            autoComplete="current-password"
            required
            placeholder="Enter your password"
            aria-describedby={passwordError ? passErrId : undefined}
            aria-invalid={passwordInvalid ? true : undefined}
            className={[
              fieldBase,
              'pr-12',
              passwordInvalid
                ? 'border-cfo-red/60 focus:border-cfo-red focus:ring-cfo-red/15'
                : 'border-cfo-line hover:border-cfo-line-2 focus:border-cfo-green focus:ring-cfo-green/15',
            ].join(' ')}
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            aria-pressed={showPassword}
            className="absolute right-2 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-cfo-muted transition-colors hover:bg-cfo-surface-2 hover:text-cfo-ink focus-visible:bg-cfo-surface-2"
          >
            {showPassword ? <BsEyeSlash size={15} aria-hidden /> : <BsEye size={15} aria-hidden />}
          </button>
        </div>
        {passwordError && (
          <p id={passErrId} className="mt-1.5 text-[11.5px] font-semibold text-cfo-red">
            {passwordError}
          </p>
        )}
      </div>

      {/* ---- submit ---- */}
      <button
        type="submit"
        disabled={pending}
        className="group inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-cfo-navy text-[13.5px] font-bold text-white shadow-[0_1px_2px_rgba(17,28,9,0.25)] transition-all duration-150 hover:bg-cfo-navy-2 hover:shadow-[0_8px_20px_-8px_rgba(17,28,9,0.55)] active:translate-y-px disabled:cursor-progress disabled:opacity-70 disabled:shadow-none"
      >
        {pending ? (
          <>
            <span
              aria-hidden
              className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/25 border-t-white"
            />
            Verifying credentials…
          </>
        ) : (
          <>
            <BsShieldLock size={13} aria-hidden />
            Sign in securely
            <BsArrowRight
              size={13}
              aria-hidden
              className="transition-transform duration-150 group-hover:translate-x-0.5"
            />
          </>
        )}
      </button>

      <p className="text-center text-[11px] leading-relaxed text-cfo-muted">
        All sign-ins are recorded in the audit trail.
      </p>

      {invalid && (
        <span className="sr-only" role="alert">
          Sign-in was not accepted. Review the highlighted field and try again.
        </span>
      )}
    </form>
  );
}
