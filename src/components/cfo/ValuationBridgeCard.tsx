export interface ValuationBridgeStepDto {
  label: string;
  /** Plain-English ledger name shown under the line. */
  source: string;
  /** Physical table/column reference, shown in the tooltip only. */
  sourceRef: string;
  kind: 'ADD' | 'SUBTRACT';
  amountNgn: string;
  runningNgn: string;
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
}

/** `14523000.50` → `₦14,523,000.50` (no float arithmetic). */
function ngn(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '00'] = unsigned.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}₦${grouped}.${frac.slice(0, 2).padEnd(2, '0')}`;
}

/**
 * 100% Asset-Backed Enterprise Valuation card.
 *
 *   Left  — dark navy hero: the intrinsic EV, the as-of date, and the exact
 *           formula string (assets added, liabilities deducted).
 *   Right — line-by-line bridge with each line's database source label,
 *           running cumulative total and the dynamic tie-out residual.
 *
 * No EBITDA, no multiples, no sensitivity tables — the valuation is the
 * accounting identity, not an opinion.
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
}: ValuationBridgeCardProps) {
  return (
    <section className="grid grid-cols-1 gap-5 xl:grid-cols-3 print:grid-cols-3 print:gap-2">
      {/* ---------------- Hero ---------------- */}
      <article
        className="flex flex-col justify-between rounded-[18px] p-6 text-white shadow-cfo-card print:rounded-none print:border print:border-gray-900 print:p-3 print:shadow-none"
        style={{ background: 'linear-gradient(135deg, #1d3218, #314a27)' }}
      >
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400">
            Asset-Backed Enterprise Value
          </p>
          <p className="mt-3 text-[13px] font-semibold text-slate-300">Net Enterprise Value (NGN)</p>
          <p className="mt-1 text-[20px] font-bold tabular leading-tight tracking-tight print:text-[16px]">
            {ngn(enterpriseValueNgn)}
          </p>
          <p className="mt-1 text-[11.5px] text-slate-400">{enterpriseValueDisplay}</p>
          <p className="mt-2 text-[11px] text-slate-400">As of {asOfLabel}</p>
        </div>

        <div className="mt-6 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2.5 print:border-gray-600 print:bg-transparent">
          <p className="text-[9.5px] font-bold uppercase tracking-[0.14em] text-slate-400">Formula</p>
          <p className="mt-1 text-[10.5px] leading-relaxed text-slate-300">
            EV = Fixed Assets + Total Inventories + Supplier Credit (Advances) + Bank Balances +
            Receivables (Unpaid Approved Sales POs) + Investments − Total Payables
            (Corporate Payables + Trade Creditors)
          </p>
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-3 text-[11.5px]">
          <div>
            <dt className="text-slate-400">Total assets</dt>
            <dd className="font-bold tabular text-white">{totalAssetsDisplay}</dd>
          </div>
          <div>
            <dt className="text-slate-400">Total payables</dt>
            <dd className="font-bold tabular text-white">{totalLiabilitiesDisplay}</dd>
          </div>
        </dl>
      </article>

      {/* ---------------- Bridge ---------------- */}
      <article className="cfo-card cfo-card-pad xl:col-span-2 print:col-span-2 print:rounded-none print:border print:border-gray-900 print:shadow-none">
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Asset-Backed EV Bridge</h3>
            <p className="mt-0.5 text-[11px] text-cfo-muted">
              Each line shows the ledger it is computed from; the running total lands on Enterprise Value.
              The pill re-adds the eight steps and compares the result with EV — a dropped or mis-signed step
              shows up there.
            </p>
          </div>
          <span
            className={`cfo-pill ${
              ties ? 'cfo-pill-green' : 'cfo-pill-red'
            }`}
            title="The bridge's own running total is recomputed from the eight ledgers and compared with Enterprise Value. A gap means a step was dropped, duplicated or mis-signed."
          >
            {ties
              ? 'Bridge recomputes to EV · variance ₦0.00'
              : `Bridge differs from EV · gap ${ngn(residualDisplay)}`}
          </span>
        </header>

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
      </article>
    </section>
  );
}
