'use client';

import { useState } from 'react';
import { BsChevronDown, BsChevronRight } from 'react-icons/bs';

export interface ValuationBridgeStepDto {
  label: string;
  /** Plain-English ledger name shown under the line. */
  source: string;
  /** Physical table/column reference, shown in the tooltip only. */
  sourceRef: string;
  kind: 'ADD' | 'SUBTRACT';
  amountNgn: string;
  runningNgn: string;
  /** Optional detail shown under the line, e.g. the currency mix behind a
   *  USD holding that reads larger than its NGN cost basis. */
  detail?: string;
}

export interface ValuationBridgeCardProps {
  enterpriseValueNgn: string;
  enterpriseValueDisplay: string;
  asOfLabel: string;
  totalAssetsDisplay: string;
  totalLiabilitiesDisplay: string;
  residualDisplay: string;
  ties: boolean;
  steps: ValuationBridgeStepDto[];
  /** Investment register rows, so the bridge can show currency + rate. */
  investments?: Array<{ assetName: string; currency: string; currentValue: string; valueNgn: string }>;
  /** Closing FX rate, e.g. `1387.0000`, used to translate USD holdings. */
  closingFx?: string;
}

/** `14523000.50` → `₦14,523,000.50` (no float arithmetic). */
function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '−' : ''}₦${grouped}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

function withThousands(value: string): string {
  const [intPart = '0', frac = '00'] = value.split('.');
  return `${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

/**
 * Asset-backed enterprise valuation, demoted from hero to secondary card
 * (review item D4) and collapsed by default.
 *
 * EV = Assets − Payables is an accounting identity, not a measure of worth. It
 * belongs on the page as a derivation that ties — not as the largest, darkest
 * element on a Director's control page, which it was. The P&L headline now
 * holds that position (`PnlHeroBand`).
 *
 * Expanded, the bridge still shows each line, the ledger it comes from (plain
 * English; the table/column reference is in the tooltip), the running total
 * and the tie-out pill. The investments line additionally shows the currency
 * mix — a USD holding translated at the closing rate is larger than its NGN
 * cost basis, and without the rate the reader cannot reconcile the two.
 */
export default function ValuationBridgeCard({
  enterpriseValueNgn,
  enterpriseValueDisplay,
  asOfLabel,
  totalAssetsDisplay,
  totalLiabilitiesDisplay,
  residualDisplay,
  ties,
  steps,
  investments,
  closingFx,
}: ValuationBridgeCardProps) {
  const [open, setOpen] = useState(false);

  return (
    <section
      aria-label="Asset-backed enterprise value"
      className="cfo-card print-avoid-break print:rounded-none print:border print:border-gray-900 print:shadow-none"
    >
      {/* --- Header row: EV summary, always visible --- */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 print:px-3 print:py-2">
        <div className="min-w-0">
          <p className="cfo-kpi-label">Asset-Backed Enterprise Value</p>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className="text-[22px] font-bold tabular leading-none tracking-[-0.02em] text-cfo-ink print:text-[16px]">
              {enterpriseValueDisplay}
            </p>
            <span className="text-[10.5px] tabular text-cfo-muted" title={ngn(enterpriseValueNgn)}>
              {ngn(enterpriseValueNgn)}
            </span>
            <span
              className={`cfo-pill ${ties ? 'cfo-pill-green' : 'cfo-pill-red'}`}
              title="The bridge's own running total is recomputed from the ledgers and compared with Enterprise Value. A gap means a step was dropped, duplicated or mis-signed."
            >
              {ties
                ? 'Bridge recomputes to EV · variance ₦0.00'
                : `Bridge differs from EV · gap ${ngn(residualDisplay)}`}
            </span>
          </div>
          <p className="mt-1.5 text-[10.5px] text-cfo-muted">
            Assets {totalAssetsDisplay} − Payables {totalLiabilitiesDisplay} · as of {asOfLabel}.
            An accounting identity, not a multiple — shown for reconciliation, not as a valuation opinion.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls="ev-bridge-steps"
          className="cfo-actions inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-cfo-line bg-white px-3 text-[11.5px] font-semibold text-cfo-ink hover:bg-cfo-surface-2 print:hidden"
        >
          {open ? <BsChevronDown size={12} aria-hidden /> : <BsChevronRight size={12} aria-hidden />}
          {open ? 'Hide the 8 components' : 'Show the 8 components'}
        </button>
      </div>

      {/* --- Bridge detail, collapsed by default (D4) — but always printed,
          so a board pack still carries the derivation. --- */}
      <div
        id="ev-bridge-steps"
        className={`border-t border-cfo-line px-5 py-3 print:block print:px-3 print:py-2 ${open ? '' : 'hidden print:block'}`}
      >
          <p className="mb-2 text-[11px] text-cfo-muted print:hidden">
            Each line shows the ledger it is computed from; the running total lands on Enterprise Value.
            The pill above re-adds the steps and compares the result with EV — a dropped or mis-signed step
            shows up there.
          </p>
          <ol className="space-y-1.5">
            {steps.map((s) => (
              <li
                key={s.label}
                className="flex items-center justify-between gap-3 border-b border-cfo-line pb-1.5 text-[12px] last:border-0 print:pb-0.5 print:text-[10px]"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className={`grid h-5 w-5 shrink-0 place-items-center rounded text-[10px] font-black ${
                      s.kind === 'ADD' ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red-soft text-cfo-red'
                    }`}
                    aria-hidden
                  >
                    {s.kind === 'ADD' ? '+' : '−'}
                  </span>
                  <span className="min-w-0">
                    <span className="block font-semibold text-cfo-ink">{s.label}</span>
                    {/* Ledger named in plain English; the table/column
                        reference lives in the tooltip for whoever needs it. */}
                    <span
                      className="mt-0.5 block truncate text-[10px] text-cfo-muted"
                      title={s.sourceRef ? `${s.source} — ${s.sourceRef}` : s.source}
                    >
                      {s.source}
                    </span>
                    {s.detail && (
                      <span className="mt-0.5 block text-[10px] leading-snug text-cfo-muted/90">{s.detail}</span>
                    )}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-4 tabular">
                  <span className="font-semibold text-cfo-ink">{ngn(s.amountNgn)}</span>
                  <span className="w-[122px] text-right font-bold text-cfo-muted print:w-[90px]">
                    {ngn(s.runningNgn)}
                  </span>
                </span>
              </li>
            ))}
            <li className="mt-1 flex items-center justify-between gap-3 rounded-lg bg-cfo-navy px-3 py-2 text-[12.5px] font-bold text-white print:rounded-none print:bg-transparent print:text-black">
              <span>Net Enterprise Value (Assets − Payables)</span>
              <span className="tabular">{ngn(enterpriseValueNgn)}</span>
            </li>
          </ol>

          {/* Investment currency mix (C13): a USD holding translated at closing FX */}
          {investments && investments.length > 0 && (
            <div className="mt-3 rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2">
              <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">
                Investment register — currency and rate
              </p>
              <ul className="mt-1 space-y-0.5 text-[11px]">
                {investments.map((inv) => (
                  <li key={inv.assetName} className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <span className="text-cfo-ink">{inv.assetName}</span>
                    <span className="tabular text-cfo-muted">
                      {inv.currency === 'USD'
                        ? `USD ${withThousands(inv.currentValue)} @ ₦${closingFx ? withThousands(closingFx) : '—'}/USD`
                        : `NGN ${withThousands(inv.currentValue)}`}
                      {' = '}
                      <span className="font-semibold text-cfo-ink">{ngn(inv.valueNgn)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
    </section>
  );
}
