import Link from 'next/link';
import {
  BsArrowDownRight,
  BsArrowRight,
  BsArrowUpRight,
  BsDash,
  BsExclamationOctagon,
  BsExclamationTriangle,
  BsInfoCircle,
} from 'react-icons/bs';

import type { ControlCenterException, PriorPeriodComparison } from '@/lib/queries/control-center';
import { toDecimal } from '@/lib/money';

/**
 * The "read this first" strip under the header.
 *
 * The control center is twelve sections of scroll and its four status cards are
 * neutral-to-green even when the ledger is broken: a Director who gives the page
 * thirty seconds used to leave with "Balanced, profit, EV" whatever the state.
 * This strip states the verdict — how many exceptions, of what severity, the
 * worst three, and how each headline figure moved on the period before.
 */

function DeltaChip({
  label,
  current,
  prior,
  priorLabel,
  priorUnavailable,
}: {
  label: string;
  /** Raw decimal string — never a formatted one: this is parsed, not printed. */
  current: string;
  prior: string;
  priorLabel: string;
  priorUnavailable: boolean;
}) {
  if (priorUnavailable) {
    return (
      <div className="cfo-card cfo-card-pad print-avoid-break">
        <p className="cfo-kpi-label">{label}</p>
        <p className="mt-1.5 text-[13px] font-bold tabular tracking-tight text-cfo-ink">₦{compactMoney(current)}</p>
        <p className="mt-0.5 text-[10.5px] leading-snug text-cfo-muted">Not comparable vs {priorLabel}</p>
      </div>
    );
  }
  const cur = toDecimal(current);
  const pre = toDecimal(prior);
  const diff = cur.minus(pre);
  // Percentage change is meaningless against a zero or negative base; say the
  // direction and the absolute move instead of printing a fake ±∞%.
  const pct = pre.gt(0) ? diff.div(pre).times(100) : null;
  const up = diff.gt(0);
  const flat = diff.isZero();
  const tone = flat ? 'text-cfo-muted' : up ? 'text-cfo-green' : 'text-cfo-red';
  const Icon = flat ? BsDash : up ? BsArrowUpRight : BsArrowDownRight;
  const sign = up ? '+' : diff.lt(0) ? '−' : '';
  const absDiff = diff.abs();
  const compact = (v: typeof absDiff) =>
    v.gte(1_000_000_000)
      ? `₦${v.div(1_000_000_000).toDecimalPlaces(2).toFixed(2)} B`
      : v.gte(1_000_000)
        ? `₦${v.div(1_000_000).toDecimalPlaces(1).toFixed(1)} M`
        : `₦${v.toDecimalPlaces(0).toFixed(0)}`;
  return (
    <div className="cfo-card cfo-card-pad print-avoid-break">
      <p className="cfo-kpi-label">{label}</p>
      <p className="mt-1.5 text-[13px] font-bold tabular tracking-tight text-cfo-ink">₦{compactMoney(current)}</p>
      <p className={`mt-0.5 flex items-center gap-1 text-[10.5px] font-semibold tabular ${tone}`}>
        <Icon size={11} aria-hidden />
        {flat ? 'No change' : `${sign}${compact(absDiff)}${pct !== null ? ` (${sign}${pct.abs().toFixed(1)}%)` : ''}`}
        <span className="font-normal text-cfo-muted">vs {priorLabel}</span>
      </p>
    </div>
  );
}

export default function ControlSummaryStrip({
  summary,
  prior,
  netExportRevenueNgn,
  grossProfitNgn,
  operatingProfitNgn,
  netProfitNgn,
  enterpriseValueNgn,
}: {
  summary: { severity: { danger: number; warning: number; info: number; total: number }; top: ControlCenterException[] };
  prior: PriorPeriodComparison;
  netExportRevenueNgn: string;
  grossProfitNgn: string;
  operatingProfitNgn: string;
  netProfitNgn: string;
  enterpriseValueNgn: string;
}) {
  const s = summary.severity;
  const clean = s.total === 0;

  return (
    <section aria-label="Control summary" className="space-y-3 print-avoid-break">
      {/* Verdict bar */}
      <div
        className={`cfo-card flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 print-avoid-break ${
          s.danger > 0
            ? 'border-cfo-red/40 bg-cfo-red-soft'
            : s.warning > 0
              ? 'border-cfo-orange/40 bg-cfo-orange-soft'
              : 'border-cfo-green/35 bg-cfo-green-soft'
        }`}
      >
        <div className="flex items-center gap-2">
          {s.danger > 0 ? (
            <BsExclamationOctagon size={16} className="text-cfo-red" aria-hidden />
          ) : s.warning > 0 ? (
            <BsExclamationTriangle size={16} className="text-cfo-orange" aria-hidden />
          ) : (
            <BsInfoCircle size={16} className="text-cfo-green" aria-hidden />
          )}
          <p className="text-[12.5px] font-bold tracking-tight text-cfo-ink">
            {clean
              ? 'No open exceptions in this period'
              : s.danger > 0
                ? `${s.total} open exception${s.total === 1 ? '' : 's'} — ${s.danger} critical`
                : `${s.total} open exception${s.total === 1 ? '' : 's'} — no critical breaks`}
          </p>
        </div>
        {!clean && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {s.danger > 0 && (
              <span className="cfo-pill cfo-pill-red">{s.danger} critical</span>
            )}
            {s.warning > 0 && (
              <span className="cfo-pill cfo-pill-orange">{s.warning} warning{s.warning === 1 ? '' : 's'}</span>
            )}
            {s.info > 0 && <span className="cfo-pill cfo-pill-blue">{s.info} info</span>}
          </div>
        )}
        {!clean && (
          <Link
            href="#accounting-exceptions"
            className="cfo-actions ml-auto text-[11.5px] font-semibold text-cfo-blue hover:underline print:hidden"
          >
            Jump to exceptions →
          </Link>
        )}
      </div>

      {/* Worst three — the "read this first" list */}
      {summary.top.length > 0 && (
        <ol className="grid grid-cols-1 gap-2 lg:grid-cols-3" aria-label="Most severe exceptions">
          {summary.top.map((ex, i) => (
            <li
              key={`${ex.code}-${i}`}
              className={`cfo-card flex flex-col justify-between px-3 py-2.5 print-avoid-break ${
                ex.severity === 'DANGER'
                  ? 'border-cfo-red/35 bg-cfo-red-soft'
                  : ex.severity === 'WARNING'
                    ? 'border-cfo-orange/40 bg-cfo-orange-soft'
                    : 'border-cfo-blue/30 bg-cfo-blue-soft'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[10px] font-bold tracking-wide text-cfo-ink">{ex.code}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white ${
                      ex.severity === 'DANGER' ? 'bg-cfo-red' : ex.severity === 'WARNING' ? 'bg-cfo-orange' : 'bg-cfo-blue'
                    }`}
                  >
                    {ex.severity === 'DANGER' ? 'Critical' : ex.severity === 'WARNING' ? 'Warning' : 'Info'}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-cfo-ink">{ex.message}</p>
              </div>
              <Link
                href={ex.href}
                className="mt-2 inline-flex items-center gap-1 text-[10.5px] font-semibold text-cfo-blue hover:underline"
              >
                Open the record <BsArrowRight size={10} aria-hidden />
              </Link>
            </li>
          ))}
        </ol>
      )}

      {/* Prior-period deltas on the five headline figures */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5 print:grid-cols-5 print:gap-1.5">
        <DeltaChip
          label="Net Export Revenue"
          current={netExportRevenueNgn}
          prior={prior.netExportRevenueNgn}
          priorLabel={prior.label}
          priorUnavailable={prior.unavailable}
        />
        <DeltaChip
          label="Gross Profit"
          current={grossProfitNgn}
          prior={prior.grossProfitNgn}
          priorLabel={prior.label}
          priorUnavailable={prior.unavailable}
        />
        <DeltaChip
          label="Operating Profit"
          current={operatingProfitNgn}
          prior={prior.operatingProfitNgn}
          priorLabel={prior.label}
          priorUnavailable={prior.unavailable}
        />
        <DeltaChip
          label="Net Profit"
          current={netProfitNgn}
          prior={prior.netProfitNgn}
          priorLabel={prior.label}
          priorUnavailable={prior.unavailable}
        />
        <DeltaChip
          label="Enterprise Value"
          current={enterpriseValueNgn}
          prior={prior.enterpriseValueNgn}
          priorLabel={prior.label}
          priorUnavailable={prior.unavailable}
        />
      </div>
      {prior.unavailable && prior.unavailableReason && (
        <p className="text-[10.5px] text-cfo-muted">
          {prior.label} could not be compared: {prior.unavailableReason}
        </p>
      )}
    </section>
  );
}

/** ₦1.2 B / ₦830.0 M for a raw decimal string. */
function compactMoney(value: string): string {
  const v = toDecimal(value);
  const neg = v.lt(0);
  const abs = v.abs();
  const body = abs.gte(1_000_000_000)
    ? `${abs.div(1_000_000_000).toDecimalPlaces(2).toFixed(2)} B`
    : abs.gte(1_000_000)
      ? `${abs.div(1_000_000).toDecimalPlaces(1).toFixed(1)} M`
      : abs.toDecimalPlaces(0).toFixed(0);
  return `${neg ? '−' : ''}${body}`;
}
