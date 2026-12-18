import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import PluckAgroLogo from '@/components/brand/PluckAgroLogo';
import { BsShieldCheck, BsBoxSeam, BsGlobe2, BsGraphUpArrow, BsClockHistory } from 'react-icons/bs';

export const metadata: Metadata = {
  title: { default: 'Pluck Agro Allied Limited — Secure Access', template: '%s · Pluck Agro ERP' },
};

/**
 * Executive split-screen authentication shell.
 *   Left  — Deep Canopy brand panel: company identity, commodity-export tagline,
 *           control pillars, a sign-in telemetry strip and a security notice.
 *   Right — form column on the CFO surface background.
 */

/** Slow, GPU-only drift so the panel breathes without costing a repaint. */
function CanopyBackdrop() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        className="absolute inset-0 opacity-[0.07]"
        style={{
          backgroundImage:
            'linear-gradient(#ffffff 1px, transparent 1px), linear-gradient(90deg, #ffffff 1px, transparent 1px)',
          backgroundSize: '44px 44px',
        }}
      />
      {/* emerald aurora, top-right */}
      <div
        className="auth-aurora absolute -right-32 -top-32 h-[420px] w-[420px] rounded-full blur-3xl"
        style={{
          background:
            'radial-gradient(circle at center, rgba(0,188,96,0.30) 0%, rgba(0,188,96,0.08) 45%, transparent 70%)',
        }}
      />
      {/* warm lime ember, bottom-left */}
      <div
        className="auth-aurora auth-aurora-slow absolute -bottom-40 -left-24 h-[380px] w-[380px] rounded-full blur-3xl"
        style={{
          background:
            'radial-gradient(circle at center, rgba(198,138,18,0.18) 0%, rgba(198,138,18,0.05) 45%, transparent 70%)',
        }}
      />
    </div>
  );
}

export default function AuthLayout({ children }: { children: ReactNode }) {
  const year = new Date().getFullYear();

  return (
    <div className="grid min-h-screen grid-cols-1 lg:grid-cols-[1.05fr_1fr]">
      {/* ---------------- Brand panel ---------------- */}
      <aside
        className="relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex"
        style={{ background: 'linear-gradient(135deg, #0D1607 0%, #1E3110 52%, #2C4418 100%)' }}
      >
        <CanopyBackdrop />

        {/* top rail */}
        <div className="relative flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="grid h-12 w-12 place-items-center overflow-hidden rounded-xl bg-white shadow-[0_8px_24px_-10px_rgba(0,0,0,0.8)]">
              <PluckAgroLogo variant="dark" height={30} withWordmark={false} />
            </span>
            <div className="leading-tight">
              <p className="text-[15px] font-bold tracking-wide">PLUCK AGRO</p>
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-400">
                Allied Limited
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-slate-300 backdrop-blur-sm">
            <span className="relative flex h-1.5 w-1.5" aria-hidden>
              <span className="auth-ping absolute inline-flex h-full w-full rounded-full bg-[#00BC60] opacity-75" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-[#00BC60]" />
            </span>
            Systems operational
          </span>
        </div>

        {/* hero */}
        <div className="relative max-w-lg">
          <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.04] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-slate-300">
            <BsGlobe2 size={11} aria-hidden /> Gum Arabic · GR-I · GR-II · PP · Export
          </p>
          <h1 className="text-[38px] font-bold leading-[1.1] tracking-tight">
            Every kilogram.
            <br />
            Every container.
            <br />
            <span className="text-[#00BC60]">Every kobo accounted for.</span>
          </h1>
          <p className="mt-5 max-w-md text-[13px] leading-relaxed text-slate-300">
            Audit-grade ERP for procurement, milling, export logistics, treasury and IAS 2 costing —
            the financial control center for Nigeria&apos;s Gum Arabic trade.
          </p>

          <ul className="mt-8 grid grid-cols-1 gap-3 text-[12px] text-slate-300 sm:grid-cols-3">
            {[
              {
                icon: <BsBoxSeam size={15} aria-hidden />,
                title: 'Mass balance',
                body: 'Raw → Clean + Waste reconciled to the gram; deficits surface, never clamp.',
              },
              {
                icon: <BsGraphUpArrow size={15} aria-hidden />,
                title: 'IAS 2 costing',
                body: 'AVCO raw cost, factory conversion pool and by-product NRV credits per clean KG.',
              },
              {
                icon: <BsShieldCheck size={15} aria-hidden />,
                title: 'Asset-backed EV',
                body: 'Enterprise value is the accounting identity — assets less liabilities, to the kobo.',
              },
            ].map((c) => (
              <li
                key={c.title}
                className="auth-card rounded-xl border border-white/10 bg-white/[0.03] p-3 transition-colors duration-200 hover:border-white/20 hover:bg-white/[0.06]"
              >
                <span className="mb-1.5 inline-block text-[#00BC60]">{c.icon}</span>
                <p className="font-bold text-white">{c.title}</p>
                <p className="mt-0.5 text-[11px] leading-snug text-slate-400">{c.body}</p>
              </li>
            ))}
          </ul>
        </div>

        {/* security notice */}
        <div className="relative rounded-xl border border-white/10 bg-white/[0.03] px-4 py-3 backdrop-blur-sm">
          <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">
            Security notice
          </p>
          <p className="mt-1 max-w-xl text-[11px] leading-relaxed text-slate-400">
            Access is restricted to authorised Pluck Agro staff. Every sign-in, approval and ledger
            change is written to an append-only audit trail. Never share credentials — accounts
            migrated from the legacy system must set a new password at first sign-in.
          </p>
          <p className="mt-2.5 inline-flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-500">
            <BsClockHistory size={11} aria-hidden /> All times WAT (UTC+1)
          </p>
        </div>
      </aside>

      {/* ---------------- Form column ---------------- */}
      <main className="relative flex items-center justify-center bg-cfo-bg p-6 sm:p-10">
        {/* soft radial wash so the white card lifts off the canvas */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(760px 420px at 60% 0%, rgba(12,136,56,0.055) 0%, transparent 68%)',
          }}
        />

        <div className="relative w-full max-w-[420px]">
          {/* Compact brand header for mobile (brand panel hidden below lg) */}
          <div className="mb-6 flex items-center gap-3 lg:hidden">
            <span className="grid h-11 w-11 place-items-center overflow-hidden rounded-xl border border-cfo-line bg-white">
              <PluckAgroLogo variant="dark" height={28} withWordmark={false} />
            </span>
            <div className="leading-tight">
              <p className="text-[13px] font-bold tracking-wide text-cfo-ink">PLUCK AGRO</p>
              <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-cfo-muted">
                Allied Limited
              </p>
            </div>
          </div>

          <div className="cfo-card cfo-card-pad animate-cfo-fade sm:p-7">{children}</div>

          <p className="mt-7 text-center text-[10.5px] text-cfo-muted">
            © {year} Pluck Agro Allied Limited · Executive ERP
          </p>
        </div>
      </main>
    </div>
  );
}
