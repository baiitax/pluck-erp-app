import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowRight, BsShieldCheck } from 'react-icons/bs';

import LoginForm from './LoginForm';

export const metadata: Metadata = { title: 'Sign in' };

type Notice = { kind: 'success' | 'info' | 'warning'; message: string };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reset?: string; callbackUrl?: string; denied?: string }>;
}) {
  const sp = await searchParams;

  const notice: Notice | null = sp.reset
    ? { kind: 'success', message: 'Password updated. Sign in with your new password.' }
    : sp.denied
      ? {
          kind: 'warning',
          message:
            'Your role does not have access to that page. Sign in with an authorised account.',
        }
      : null;

  return (
    <div>
      {/* ---- heading ---- */}
      <div className="mb-7">
        <div className="mb-4 flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-cfo-navy text-white shadow-[0_6px_16px_-6px_rgba(17,28,9,0.6)]">
            <BsShieldCheck size={17} aria-hidden />
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-cfo-line bg-white px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-cfo-green" aria-hidden />
            Secure access
          </span>
        </div>
        <h1 className="text-[26px] font-bold leading-tight tracking-tight text-cfo-ink">
          Welcome back
        </h1>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-cfo-muted">
          Sign in to the Pluck Agro executive ledger with your staff credentials.
        </p>
      </div>

      <LoginForm callbackUrl={sp.callbackUrl} notice={notice} />

      {/* ---- secondary actions ---- */}
      <div className="mt-6 flex items-center justify-between border-t border-cfo-line pt-4 text-[12px]">
        <Link
          href="/forgot-password"
          className="font-semibold text-cfo-green underline-offset-2 hover:underline"
        >
          Forgot password?
        </Link>
        <span className="inline-flex items-center gap-1 text-[11px] text-cfo-muted">
          <BsArrowRight size={11} aria-hidden /> Role-based landing
        </span>
      </div>

      {/* ---- trust strip ---- */}
      <ul className="mt-5 grid grid-cols-3 gap-2 text-center">
        {[
          ['AES-256', 'Session tokens signed'],
          ['Append-only', 'Audit trail on every action'],
          ['RBAC', 'Access scoped by role'],
        ].map(([title, sub]) => (
          <li
            key={title}
            className="rounded-xl border border-cfo-line bg-cfo-surface-2/70 px-2 py-2.5"
          >
            <p className="text-[11px] font-bold text-cfo-ink">{title}</p>
            <p className="mt-0.5 text-[9.5px] leading-snug text-cfo-muted">{sub}</p>
          </li>
        ))}
      </ul>

      {process.env.NODE_ENV === 'development' && (
        <div className="mt-6 rounded-xl border border-cfo-line bg-cfo-surface-2 px-4 py-3 text-[11px] leading-relaxed text-cfo-muted">
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-ink">
            Demo accounts
          </p>
          <div className="grid grid-cols-1 gap-0.5 font-mono text-[10.5px]">
            <p>director@pluckagro.ng / Director@2026</p>
            <p>cfo@pluckagro.ng / Cfo@2026</p>
            <p>hod@pluckagro.ng / Hod@2026</p>
            <p>ops@pluckagro.ng / Ops@2026</p>
          </div>
        </div>
      )}
    </div>
  );
}
