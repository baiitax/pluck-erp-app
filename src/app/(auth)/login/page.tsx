import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowRight, BsShieldCheck } from 'react-icons/bs';

import LoginForm from './LoginForm';

export const metadata: Metadata = { title: 'Sign in' };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reset?: string; callbackUrl?: string; denied?: string }>;
}) {
  const sp = await searchParams;

  return (
    <div className="cfo-card cfo-card-pad">
      <div className="mb-6">
        <span className="mb-4 inline-grid h-11 w-11 place-items-center rounded-xl bg-cfo-navy text-white">
          <BsShieldCheck size={18} aria-hidden />
        </span>
        <h1 className="text-[22px] font-bold tracking-tight text-cfo-ink">Corporate Sign-In</h1>
        <p className="mt-1 text-[13px] leading-relaxed text-cfo-muted">
          Enter your staff email or staff code and your password.
        </p>
      </div>

      {sp.reset && (
        <p
          role="status"
          className="mb-4 rounded-xl border border-cfo-green/30 bg-cfo-green-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-green"
        >
          Password updated. Sign in with your new password.
        </p>
      )}

      {sp.denied && (
        <p
          role="alert"
          className="mb-4 rounded-xl border border-cfo-orange/40 bg-cfo-orange-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-orange"
        >
          Your role does not have access to that page. Sign in with an authorised account.
        </p>
      )}

      <LoginForm callbackUrl={sp.callbackUrl} />

      <div className="mt-5 flex items-center justify-between text-[12px]">
        <Link href="/forgot-password" className="font-semibold text-cfo-blue hover:underline">
          Forgot password?
        </Link>
        <span className="inline-flex items-center gap-1 text-[11px] text-cfo-muted">
          <BsArrowRight size={11} aria-hidden /> Role-based landing
        </span>
      </div>

      {process.env.NODE_ENV === 'development' && <div className="mt-6 rounded-xl border border-cfo-line bg-cfo-surface-2 px-4 py-3 text-[11px] leading-relaxed text-cfo-muted">
        <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-ink">Demo accounts</p>
        <div className="grid grid-cols-1 gap-0.5 font-mono text-[10.5px]">
          <p>director@pluckagro.ng / Director@2026</p>
          <p>cfo@pluckagro.ng / Cfo@2026</p>
          <p>hod@pluckagro.ng / Hod@2026</p>
          <p>ops@pluckagro.ng / Ops@2026</p>
        </div>
      </div>}
    </div>
  );
}
