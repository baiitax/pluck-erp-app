import type { Metadata } from 'next';
import Link from 'next/link';
import { BsArrowLeft, BsKey, BsShieldExclamation } from 'react-icons/bs';

export const metadata: Metadata = { title: 'Password recovery' };

export default function ForgotPasswordPage() {
  return (
    <section>
      <div className="mb-6">
        <span className="mb-4 inline-grid h-10 w-10 place-items-center rounded-xl bg-cfo-navy text-white shadow-[0_6px_16px_-6px_rgba(17,28,9,0.6)]">
          <BsKey size={17} aria-hidden />
        </span>
        <h1 className="text-[26px] font-bold leading-tight tracking-tight text-cfo-ink">
          Password recovery
        </h1>
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-cfo-muted">
          We protect access to your staff account and company information.
        </p>
      </div>

      <div
        role="status"
        className="rounded-xl border border-cfo-orange/35 bg-cfo-orange-soft px-4 py-3.5"
      >
        <p className="flex items-center gap-2 text-[12.5px] font-bold text-cfo-orange">
          <BsShieldExclamation size={14} aria-hidden />
          Self-service recovery unavailable
        </p>
        <p className="mt-2 text-[12px] leading-relaxed text-cfo-ink/80">
          Contact your administrator through an established company channel to regain access. Do
          not share your password or a reset token in chat.
        </p>
      </div>

      <div className="mt-6 border-t border-cfo-line pt-4">
        <Link
          href="/login"
          className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-cfo-green underline-offset-2 hover:underline"
        >
          <BsArrowLeft size={13} aria-hidden /> Back to sign in
        </Link>
      </div>
    </section>
  );
}
