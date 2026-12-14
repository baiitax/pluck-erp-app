import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowLeft, BsKeyFill } from 'react-icons/bs';

import ForgotForm from './ForgotForm';

export const metadata: Metadata = { title: 'Password recovery' };

export default function ForgotPasswordPage() {
  return (
    <div className="cfo-card cfo-card-pad">
      <div className="mb-6">
        <span className="mb-4 inline-grid h-11 w-11 place-items-center rounded-xl bg-cfo-navy text-white">
          <BsKeyFill size={17} aria-hidden />
        </span>
        <h1 className="text-[22px] font-bold tracking-tight text-cfo-ink">Password Recovery</h1>
        <p className="mt-1 text-[13px] leading-relaxed text-cfo-muted">
          Request a single-use token for your staff email, then set a strong new password.
        </p>
      </div>

      <ForgotForm />

      <Link
        href="/login"
        className="mt-6 inline-flex items-center gap-1.5 text-[12px] font-semibold text-cfo-blue hover:underline"
      >
        <BsArrowLeft size={11} aria-hidden /> Back to sign in
      </Link>
    </div>
  );
}
