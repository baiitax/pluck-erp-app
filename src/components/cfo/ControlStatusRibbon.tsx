import Link from 'next/link';
import {
  BsCalendar3,
  BsCheckCircle,
  BsCurrencyExchange,
  BsExclamationTriangle,
  BsLink45Deg,
} from 'react-icons/bs';

export interface ControlStatusRibbonProps {
  periodLabel: string;
  windowLabel: string;
  closingFxLabel: string;
  closingFxDate: string;
  /** Days between the rate's effective date and the reporting date. */
  closingFxAgeDays: number;
  bridgeNumber: string;
  bridgeTies: boolean;
  bridgeResidual: string;
  openPoPipelineCount: number;
}

/**
 * Four-card control status bar across the top of the Control Center:
 *
 *   1. Accounting Period      — the exact date window being reported
 *   2. Closing FX Rate        — from `fx_rates` (never a fallback rate)
 *   3. Asset-Backed Bridge    — `Balanced` vs `Variance Detected`, computed
 *                               dynamically from the valuation residual
 *   4. Open PO Pipeline       — PENDING purchase orders (NOT automatic A/R)
 */
export default function ControlStatusRibbon({
  periodLabel,
  windowLabel,
  closingFxLabel,
  closingFxDate,
  closingFxAgeDays,
  bridgeNumber,
  bridgeTies,
  bridgeResidual,
  openPoPipelineCount,
}: ControlStatusRibbonProps) {
  return (
    <section
      aria-label="Control status"
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4 print:grid-cols-4 print:gap-2"
    >
      {/* 1 — Accounting period */}
      <article className="cfo-card cfo-card-pad print-avoid-break">
        <div className="flex items-start justify-between gap-3">
          <p className="cfo-kpi-label">Accounting Period</p>
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-blue-soft text-cfo-blue">
            <BsCalendar3 size={13} aria-hidden />
          </span>
        </div>
        <p className="mt-2 text-[15px] font-bold tracking-tight text-cfo-ink">{periodLabel}</p>
        <p className="mt-1 text-[11.5px] tabular text-cfo-muted">{windowLabel}</p>
      </article>

      {/* 2 — Closing FX */}
      <article className="cfo-card cfo-card-pad print-avoid-break">
        <div className="flex items-start justify-between gap-3">
          <p className="cfo-kpi-label">Closing FX Rate</p>
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-green-soft text-cfo-green">
            <BsCurrencyExchange size={13} aria-hidden />
          </span>
        </div>
        <p className="mt-2 text-[15px] font-bold tabular tracking-tight text-cfo-ink">{closingFxLabel}</p>
        <p className="mt-1 text-[11.5px] text-cfo-muted">
          Rate effective {closingFxDate}
          {closingFxAgeDays > 0 && (
            <>
              {' · '}
              <span className={closingFxAgeDays > 14 ? 'font-semibold text-cfo-orange' : ''}>
                {closingFxAgeDays} days before the reporting date
              </span>
            </>
          )}
        </p>
        {closingFxAgeDays > 14 && (
          <p className="mt-1 text-[10.5px] leading-snug text-cfo-orange">
            Stale — USD balances are revalued at this rate. Record a later rate in the FX registry to
            revalue at the period end.
          </p>
        )}
      </article>

      {/* 3 — Asset-backed bridge control (dynamic) */}
      <article
        className={`cfo-card cfo-card-pad print-avoid-break ${
          bridgeTies ? 'border-cfo-green/40' : 'border-cfo-red/40 bg-cfo-red-soft'
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <p className="cfo-kpi-label">Asset-Backed Bridge Control</p>
          <span
            className={`grid h-7 w-7 place-items-center rounded-lg ${
              bridgeTies ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red text-white'
            }`}
          >
            {bridgeTies ? <BsCheckCircle size={13} aria-hidden /> : <BsExclamationTriangle size={13} aria-hidden />}
          </span>
        </div>
        <p
          className={`mt-2 text-[15px] font-bold tracking-tight ${
            bridgeTies ? 'text-cfo-green' : 'text-cfo-red'
          }`}
        >
          {bridgeTies ? 'Bridge ties to EV' : 'Bridge off EV'}
        </p>
        <p className="mt-1 text-[11.5px] tabular text-cfo-muted">
          {bridgeTies ? 'Variance' : 'Gap'} {bridgeResidual} NGN · EV {bridgeNumber}
        </p>
      </article>

      {/* 4 — Open PO pipeline */}
      <article className="cfo-card cfo-card-pad print-avoid-break">
        <div className="flex items-start justify-between gap-3">
          <p className="cfo-kpi-label">Open PO Pipeline</p>
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-cfo-orange-soft text-cfo-orange">
            <BsLink45Deg size={14} aria-hidden />
          </span>
        </div>
        <div className="mt-2 flex items-baseline gap-2">
          <p className="text-[15px] font-bold tabular tracking-tight text-cfo-ink">{openPoPipelineCount}</p>
          <span className="text-[11px] font-semibold uppercase tracking-wide text-cfo-muted">
            pending PO{openPoPipelineCount === 1 ? '' : 's'}
          </span>
        </div>
        <Link
          href="/sales/purchase-orders"
          className="mt-1 inline-block text-[11.5px] font-semibold text-cfo-blue hover:underline"
        >
          Not automatic A/R — view pipeline →
        </Link>
      </article>
    </section>
  );
}
