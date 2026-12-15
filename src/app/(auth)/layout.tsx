import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Image from 'next/image';
import { BsShieldCheck, BsBoxSeam, BsGlobe2, BsGraphUpArrow } from 'react-icons/bs';

export const metadata: Metadata = {
  title: { default: 'Pluck Agro Allied Limited — Secure Access', template: '%s · Pluck Agro ERP' },
};

/**
 * Executive split-screen authentication shell.
 *   Left  — dark navy brand panel: company identity, commodity-export tagline,
 *           three control pillars and a security notice.
 *   Right — form column on the CFO surface background.
 */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-screen grid-cols-1 lg:grid-cols-[1.05fr_1fr]">
      {/* ---------------- Brand panel ---------------- */}
      <aside
        className="relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex"
        style={{ background: 'linear-gradient(135deg, #1d3218, #314a27)' }}
      >
        {/* subtle grid texture */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              'linear-gradient(#ffffff 1px, transparent 1px), linear-gradient(90deg, #ffffff 1px, transparent 1px)',
            backgroundSize: '44px 44px',
          }}
        />

        <div className="relative flex items-center gap-3">
          <span className="grid h-12 w-12 place-items-center overflow-hidden rounded-xl bg-white"><Image src="/brand/pluck-agro-symbol.jpg" width={48} height={48} alt="" className="h-full w-full object-contain" /></span>
          <div className="leading-tight">
            <p className="text-[15px] font-bold tracking-wide">PLUCK AGRO</p>
            <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-400">Allied Limited</p>
          </div>
        </div>

        <div className="relative max-w-lg">
          <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-300">
            <BsGlobe2 size={11} aria-hidden /> Gum Arabic · GR-I · GR-II · PP · Export
          </p>
          <h1 className="text-[34px] font-bold leading-[1.15] tracking-tight">
            Every kilogram.
            <br />
            Every container.
            <br />
            <span className="text-emerald-300">Every kobo accounted for.</span>
          </h1>
          <p className="mt-5 max-w-md text-[13px] leading-relaxed text-slate-300">
            Audit-grade ERP for procurement, milling, export logistics, treasury and IAS 2 costing —
            the financial control center for Nigeria&apos;s Gum Arabic trade.
          </p>

          <ul className="mt-7 grid grid-cols-1 gap-3 text-[12px] text-slate-300 sm:grid-cols-3">
            <li className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <BsBoxSeam size={15} className="mb-1.5 text-emerald-300" aria-hidden />
              <p className="font-bold text-white">Mass balance</p>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                Raw → Clean + Waste reconciled to the gram; deficits surface, never clamp.
              </p>
            </li>
            <li className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <BsGraphUpArrow size={15} className="mb-1.5 text-emerald-300" aria-hidden />
              <p className="font-bold text-white">IAS 2 costing</p>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                AVCO raw cost, factory conversion pool and by-product NRV credits per clean KG.
              </p>
            </li>
            <li className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <BsShieldCheck size={15} className="mb-1.5 text-emerald-300" aria-hidden />
              <p className="font-bold text-white">Asset-backed EV</p>
              <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                Enterprise value is the accounting identity — assets less liabilities, to the kobo.
              </p>
            </li>
          </ul>
        </div>

        <div className="relative rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Security notice</p>
          <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-slate-400">
            Access is restricted to authorised Pluck Agro staff. Every sign-in, approval and ledger change is
            written to an append-only audit trail. Never share credentials — accounts migrated from the legacy
            system must set a new password at first sign-in.
          </p>
        </div>
      </aside>

      {/* ---------------- Form column ---------------- */}
      <main className="flex items-center justify-center bg-cfo-bg p-6 sm:p-10">
        <div className="w-full max-w-[400px]">
          {/* Compact brand header for mobile (brand panel hidden below lg) */}
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <span className="grid h-11 w-11 place-items-center overflow-hidden rounded-xl border border-cfo-line bg-white"><Image src="/brand/pluck-agro-symbol.jpg" width={44} height={44} alt="" className="h-full w-full object-contain" /></span>
            <div className="leading-tight">
              <p className="text-[13px] font-bold tracking-wide text-cfo-ink">PLUCK AGRO</p>
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cfo-muted">Allied Limited</p>
            </div>
          </div>
          {children}
          <p className="mt-8 text-center text-[10.5px] text-cfo-muted">
            © {new Date().getFullYear()} Pluck Agro Allied Limited · Executive ERP
          </p>
        </div>
      </main>
    </div>
  );
}
