import { BsArrowRight, BsExclamationTriangle } from 'react-icons/bs';

export interface PhysicalMovementChainProps {
  rawPurchasedKg: string;
  rawProcessedKg: string;
  cleanGeneratedKg: string;
  wasteGeneratedKg: string;
  cleanDispatchedKg: string;
  wasteSoldKg: string;
  unaccountedKg: string;
  cleanPlusWasteExceedsRaw: boolean;
  yieldPct: string;
  wastePct: string;
  unaccountedPct: string;
}

/** Format an exact KG decimal string for display (no float math on weights). */
function kgGrouped(value: string): string {
  const negative = value.startsWith('-');
  const unsigned = negative ? value.slice(1) : value;
  const [intPart = '0', frac = '000'] = unsigned.split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '−' : ''}${grouped}.${frac.slice(0, 3).padEnd(3, '0')}`;
}

type Tone = 'default' | 'green' | 'orange' | 'red';

const NODE_RING: Record<Tone, string> = {
  default: 'border-cfo-line bg-cfo-surface-2',
  green: 'border-cfo-green/35 bg-cfo-green-soft',
  orange: 'border-cfo-orange/35 bg-cfo-orange-soft',
  red: 'border-cfo-red/40 bg-cfo-red-soft',
};
const NODE_TITLE: Record<Tone, string> = {
  default: 'text-cfo-muted',
  green: 'text-cfo-green',
  orange: 'text-cfo-orange',
  red: 'text-cfo-red',
};

function Node({
  step,
  title,
  ledger,
  value,
  caption,
  tone = 'default',
  valueTone,
}: {
  step: string;
  /** Highlighted node title. */
  title: string;
  /** Physical ledger the figure comes from — shown small, for engineers. */
  ledger?: string;
  value: string;
  caption: string;
  tone?: Tone;
  /** Override the value's colour independently of the node tone (D8). */
  valueTone?: string;
}) {
  return (
    // min-w-0: a flex child defaults to min-width:auto, so a long label forced
    // the row wider than a 1024px viewport — a horizontal scrollbar.
    <div className={`min-w-0 rounded-xl border ${NODE_RING[tone]} px-3 py-2.5 print:px-2 print:py-1.5`}>
      <p className="text-[9.5px] font-bold uppercase leading-tight tracking-[0.1em] text-cfo-muted">{step}</p>
      <p className={`mt-0.5 text-[11px] font-bold leading-tight ${NODE_TITLE[tone]}`}>{title}</p>
      {ledger && (
        <p className="mt-0.5 truncate font-mono text-[9px] leading-tight text-cfo-muted/80" title={ledger}>{ledger}</p>
      )}
      <p
        className={`mt-1 whitespace-nowrap text-[14px] font-bold tabular leading-tight tracking-tight print:text-[11px] ${
          valueTone ?? 'text-cfo-ink'
        }`}
      >
        {value}
        <span className="ml-1 text-[10px] font-semibold text-cfo-muted">KG</span>
      </p>
      <p className="mt-0.5 text-[10.5px] leading-snug text-cfo-muted">{caption}</p>
    </div>
  );
}

function Connector({ label }: { label?: string }) {
  return (
    <div className="flex shrink-0 flex-col items-center justify-center py-1 lg:py-0" aria-hidden>
      <BsArrowRight size={16} className="hidden text-cfo-muted/60 lg:block" />
      {label && <span className="text-[9.5px] font-bold tabular text-cfo-muted lg:mt-0.5">{label}</span>}
    </div>
  );
}

/**
 * Compact mass-balance flow for the reporting period.
 *
 *  1. Raw Purchases ─▶ 2. Raw Processed ─▶ 3A. Clean Generated ─▶ 4A. Clean Dispatched
 *                                        └▶ 3B. Waste Generated ─▶ 4B. Waste Sold ─▶ Control
 *  + Unaccounted / Unseen loss badge (highlighted red when Clean + Waste > Raw).
 *
 * Row 2 used to be aligned to row 1 with empty spacer divs, which worked at
 * 1440 and drifted at 1024 (D7). It is now one 7-column grid: row 1 occupies
 * columns 1-7, row 2 starts at column 3 directly under Clean Generated.
 *
 * Node TONES (D8): unaccounted loss is a control gap and carries the warning
 * tone, not the neutral one; a negative figure (a negative unaccounted closing)
 * is red.
 */
export default function PhysicalMovementChain(props: PhysicalMovementChainProps) {
  const {
    rawPurchasedKg, rawProcessedKg, cleanGeneratedKg, wasteGeneratedKg,
    cleanDispatchedKg, wasteSoldKg, unaccountedKg,
    cleanPlusWasteExceedsRaw, yieldPct, wastePct, unaccountedPct,
  } = props;

  const unaccountedNegative = unaccountedKg.startsWith('-');

  return (
    <section className="cfo-card cfo-card-pad">
      <header className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Physical Movement Chain</h3>
          <p className="mt-0.5 text-[11.5px] text-cfo-muted">
            Total period mass balance across all products, in kilograms ·{' '}
            <span title="stock_purchases → daily_cleaning_logs → dispatches / waste_sales">
              Stock ledger → Cleaning log → Dispatch register / Waste sales
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="cfo-pill cfo-pill-green">Yield {yieldPct}</span>
          <span className="cfo-pill cfo-pill-orange">Waste {wastePct}</span>
          <span
            className={`cfo-pill inline-flex items-center gap-1 ${
              cleanPlusWasteExceedsRaw ? 'cfo-pill-red' : unaccountedPct !== '0.0%' ? 'cfo-pill-orange' : 'cfo-pill-slate'
            }`}
            title="Unaccounted / unseen loss = raw processed − clean generated − waste generated"
          >
            {(cleanPlusWasteExceedsRaw || unaccountedNegative) && (
              <BsExclamationTriangle size={10} aria-hidden />
            )}
            Unaccounted {unaccountedPct}
          </span>
        </div>
      </header>

      {/* Two grids with the SAME column template, so row 2 (waste chain) sits
          exactly under Clean Generated without spacer divs (D7). */}
      <div className="grid grid-cols-1 gap-2 lg:grid-cols-[minmax(0,1fr)_1.25rem_minmax(0,1fr)_1.25rem_minmax(0,1fr)_1.25rem_minmax(0,1fr)] lg:items-stretch">
        <Node
          step="1 · Raw Purchases"
          title="Raw intake"
          ledger="stock_purchases"
          value={kgGrouped(rawPurchasedKg)}
          caption="Approved raw intake in the period"
        />
        <Connector />
        <Node
          step="2 · Raw Processed"
          title="Cleaning consumption"
          ledger="daily_cleaning_logs"
          value={kgGrouped(rawProcessedKg)}
          caption="Raw consumed by approved cleaning runs"
        />
        <Connector label={yieldPct} />
        <Node
          step="3A · Clean Generated"
          title="Saleable output"
          value={kgGrouped(cleanGeneratedKg)}
          caption="Saleable finished grades (GR-I · GR-II · GR-II Special · PP)"
          tone="green"
        />
        <Connector />
        <Node
          step="4A · Clean Dispatched"
          title="Clean shipped"
          ledger="dispatches"
          value={kgGrouped(cleanDispatchedKg)}
          caption="Physical movement to port / customer"
        />
      </div>

      <div className="mt-2 grid grid-cols-1 gap-2 lg:grid-cols-[minmax(0,1fr)_1.25rem_minmax(0,1fr)_1.25rem_minmax(0,1fr)_1.25rem_minmax(0,1fr)] lg:items-stretch">
        <div className="hidden lg:block" aria-hidden />
        <div className="hidden lg:block" aria-hidden />
        <Node
          step="3B · Waste Generated"
          title="By-product output"
          value={kgGrouped(wasteGeneratedKg)}
          caption="Red Gum · Danger · Stone Gum · Tsaki · Dust · Grade 3 · Powder · Grade 2 Special"
          tone="orange"
        />
        <Connector />
        <Node
          step="4B · Waste Sold"
          title="By-product sold"
          ledger="waste_sales"
          value={kgGrouped(wasteSoldKg)}
          caption="Monetised by-product outflows"
        />
        <Connector />
        <Node
          step="Control"
          title="Unaccounted / Unseen Loss"
          value={kgGrouped(unaccountedKg)}
          caption={
            cleanPlusWasteExceedsRaw
              ? 'Clean + waste generated exceeds raw processed — investigate source weights'
              : 'Raw processed minus clean and waste generated (moisture, dust, handling loss)'
          }
          tone={cleanPlusWasteExceedsRaw ? 'red' : unaccountedNegative ? 'red' : 'orange'}
          valueTone={cleanPlusWasteExceedsRaw || unaccountedNegative ? 'text-cfo-red' : undefined}
        />
      </div>
    </section>
  );
}
