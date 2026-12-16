import Link from 'next/link';
import { BsArrowRight, BsExclamationOctagon, BsExclamationTriangle, BsInfoCircle } from 'react-icons/bs';

import type { ControlCenterException } from '@/lib/queries/control-center';

const SEVERITY_STYLE: Record<
  ControlCenterException['severity'],
  { card: string; badge: string; icon: typeof BsExclamationTriangle; label: string }
> = {
  DANGER: {
    card: 'border-cfo-red/35 bg-cfo-red-soft',
    badge: 'bg-cfo-red text-white',
    icon: BsExclamationOctagon,
    label: 'Danger',
  },
  WARNING: {
    card: 'border-cfo-orange/40 bg-cfo-orange-soft',
    badge: 'bg-cfo-orange text-white',
    icon: BsExclamationTriangle,
    label: 'Warning',
  },
  INFO: {
    card: 'border-cfo-blue/30 bg-cfo-blue-soft',
    badge: 'bg-cfo-blue text-white',
    icon: BsInfoCircle,
    label: 'Info',
  },
};

/**
 * Grid of every active `AccountingException` emitted by the Phase 2 engines:
 * negative physical stock, impossible production yields, dispatch-vs-PO
 * mismatches, over-payments, overdue corporate payables, negative working
 * capital and any valuation-bridge variance.
 *
 * Each card drills straight through to the module that owns the control.
 */
export default function AccountingExceptionsGrid({
  exceptions,
  dense = false,
}: {
  exceptions: ControlCenterException[];
  dense?: boolean;
}) {
  return (
    <section
      id="accounting-exceptions"
      className="cfo-card overflow-hidden scroll-mt-4 print:rounded-none print:border print:border-gray-900 print:shadow-none"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-cfo-line px-4 py-3 print:px-2 print:py-1.5">
        <div className="flex items-center gap-2">
          <BsExclamationTriangle size={13} className="text-cfo-orange" aria-hidden />
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Accounting Exceptions &amp; Control Alerts</h3>
          <span className="rounded bg-cfo-surface-2 px-1.5 py-0.5 text-[10.5px] font-bold tabular text-cfo-muted">
            {exceptions.length}
          </span>
        </div>
        <p className="text-[11px] text-cfo-muted">Emitted by the inventory, costing, receivables, payables and valuation engines.</p>
      </header>

      <div className="p-4 print:p-2">
        {exceptions.length === 0 ? (
          <div className="flex items-center gap-2 rounded-xl border border-cfo-green/30 bg-cfo-green-soft px-3 py-2.5 text-[12px] font-semibold text-cfo-green">
            <BsInfoCircle size={13} aria-hidden />
            No physical deficits, impossible yields, dispatch mismatches or bridge variances in this period.
          </div>
        ) : (
          <ul className={`grid grid-cols-1 gap-2 ${dense ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3'}`}>
            {exceptions.map((ex, i) => {
              const style = SEVERITY_STYLE[ex.severity];
              const Icon = style.icon;
              return (
                <li
                  key={`${ex.code}-${i}`}
                  className={`flex flex-col justify-between rounded-xl border px-3 py-2.5 print:rounded-none print:border-gray-900 ${style.card}`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10.5px] font-bold tracking-wide text-cfo-ink">{ex.code}</span>
                      <span
                        className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wide ${style.badge}`}
                      >
                        <Icon size={9} aria-hidden />
                        {style.label}
                      </span>
                    </div>
                    <p className="mt-1.5 text-[11.5px] leading-relaxed text-cfo-ink">{ex.message}</p>
                  </div>
                  <Link
                    href={ex.href}
                    className="mt-2.5 inline-flex items-center gap-1 text-[11px] font-semibold text-cfo-blue hover:underline"
                  >
                    Open module <BsArrowRight size={10} aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
