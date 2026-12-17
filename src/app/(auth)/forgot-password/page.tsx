import type { Metadata } from 'next';
import Link from 'next/link';
import { LuArrowLeft, LuKeyRound, LuShieldAlert } from 'react-icons/lu';

export const metadata: Metadata = { title: 'Password recovery' };

export default function ForgotPasswordPage() {
  return <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8 lg:border-0 lg:p-0 lg:shadow-none">
    <span className="grid h-12 w-12 place-items-center rounded-xl bg-slate-950 text-white"><LuKeyRound size={20} aria-hidden/></span>
    <h1 className="mt-6 text-2xl font-bold tracking-tight text-slate-950">Password recovery</h1>
    <p className="mt-2 text-sm leading-6 text-slate-600">We protect access to your staff account and company information.</p>
    <div role="status" className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950"><div className="flex items-center gap-2 font-semibold"><LuShieldAlert size={18} aria-hidden/>Self-service recovery unavailable</div><p className="mt-2">Contact your administrator through an established company channel to regain access. Do not share your password or a reset token in chat.</p></div>
    <Link href="/login" className="mt-6 inline-flex min-h-12 items-center gap-2 text-sm font-semibold text-[#0A6B2C] hover:underline"><LuArrowLeft size={16} aria-hidden/>Back to sign in</Link>
  </section>;
}
