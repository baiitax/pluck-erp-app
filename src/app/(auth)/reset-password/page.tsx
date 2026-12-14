import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowLeft, BsShieldCheck } from 'react-icons/bs';

import ResetForm from './ResetForm';

export const metadata: Metadata = { title: 'Reset password' };

/**
 * Direct deep-link reset page (`/reset-password?token=…`). The two-step flow
 * on `/forgot-password` is the primary path; this page supports a token
 * delivered by email or an operator.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const sp = await searchParams;

  return (
    <div className="cfo-card cfo-card-pad">
      <div className="mb-6">
        <span className="mb-4 inline-grid h-11 w-11 place-items-center rounded-xl bg-cfo-navy text-white">
          <BsShieldCheck size={18} aria-hidden />
        </span>
        <h1 className="text-[22px] font-bold tracking-tight text-cfo-ink">Set a new password</h1>
        <p className="mt-1 text-[13px] leading-relaxed text-cfo-muted">
          Paste your single-use reset token and choose a strong new password.
        </p>
      </div>

      <ResetForm defaultToken={sp.token ?? ''} />

      <Link
        href="/login"
        className="mt-6 inline-flex items-center gap-1.5 text-[12px] font-semibold text-cfo-blue hover:underline"
      >
        <BsArrowLeft size={11} aria-hidden /> Back to sign in
      </Link>
    </div>
  );
}
