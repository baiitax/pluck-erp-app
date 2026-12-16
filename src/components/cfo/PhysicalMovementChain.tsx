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
  return `${negative ? '-' : ''}${grouped}.${frac.slice(0, 3).padEnd(3, '0')}`;
}

function Node({
  step,
  title,
  value,
  caption,
  tone = 'default',
}: {
  step: string;
  title: string;
  value: string;
  caption: string;
  tone?: 'default' | 'green' | 'orange' | 'red';
}) {
  const ring = {
    default: 'border-cfo-line bg-cfo-surface-2',
    green: 'border-cfo-green/35 bg-cfo-green-soft',
    orange: 'border-cfo-orange/35 bg-cfo-orange-soft',
    red: 'border-cfo-red/40 bg-cfo-red-soft',
  }[tone];
  const titleTone = {
    default: 'text-cfo-muted',
    green: 'text-cfo-green',
    orange: 'text-cfo-orange',
    red: 'text-cfo-red',
  }[tone];

  // min-w-0: a flex child defaults to min-width:auto, so a long label
  // (e.g. "Saleable finished grades (GR-I · GR-II · GR-II Special · PP)")
  // forced the row 4px wider than a 1024px viewport — a horizontal scrollbar.
  return (
    <div className={`min-w-0 flex-1 rounded-xl border ${ring} px-3 py-2.5 print:px-2 print:py-1.5`}>
      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-cfo-muted">{step}</p>
      <p className={`text-[11.5px] font-bold ${titleTone}`}>{title}</p>
      <p className="mt-1 text-[15px] font-bold tabular tracking-tight text-cfo-ink print:text-[12px]">
        {value}
        <span className="ml-1 text-[10px] font-semibold text-cfo-muted">KG</span>
      </p>
      <p className="mt-0.5 text-[10.5px] leading-snug text-cfo-muted">{caption}</p>
    </div>
  );
}

function Connector({ label }: { label?: string }) {
  return (
    <div className="flex shrink-0 flex-col items-center justify-center px-1 print:px-0.5" aria-hidden>
      <BsArrowRight size={16} className="text-cfo-muted/60" />
      {label && <span className="mt-0.5 text-[9.5px] font-bold tabular text-cfo-muted">{label}</span>}
    </div>
  );
}

/**
 * Compact horizontal mass-balance flow for the reporting period:
 *
 *  1. Raw Purchases ─▶ 2. Raw Processed ─┬▶ 3A. Clean Generated ─▶ 4A. Clean Dispatched
 *                                        └▶ 3B. Waste Generated ─▶ 4B. Waste Sold
 *  + Unaccounted / Unseen loss badge (highlighted red when Clean + Waste > Raw).
 */
export default function PhysicalMovementChain(props: PhysicalMovementChainProps) {
  const {
    rawPurchasedKg, rawProcessedKg, cleanGeneratedKg, wasteGeneratedKg,
    cleanDispatchedKg, wasteSoldKg, unaccountedKg,
    cleanPlusWasteExceedsRaw, yieldPct, wastePct, unaccountedPct,
  } = props;

  return (
    <section className="cfo-card cfo-card-pad">
      <header className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-bold tracking-tight text-cfo-ink">Physical Movement Chain</h3>
          <p className="mt-0.5 text-[11.5px] text-cfo-muted">
            Total period mass balance across all products, in kilograms · stock purchases → daily cleaning → dispatches / waste sales
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="cfo-pill cfo-pill-green">Yield {yieldPct}</span>
          <span className="cfo-pill cfo-pill-orange">Waste {wastePct}</span>
          <span
            className={`cfo-pill inline-flex items-center gap-1 ${
              cleanPlusWasteExceedsRaw ? 'cfo-pill-red' : 'cfo-pill-slate'
            }`}
            title="Unaccounted / unseen loss = raw processed − clean generated − waste generated"
          >
            {cleanPlusWasteExceedsRaw && <BsExclamationTriangle size={10} aria-hidden />}
            Unaccounted {unaccountedPct}
          </span>
        </div>
      </header>

      {/* Row 1: purchases → processed → clean chain */}
      <div className="flex flex-col gap-2 lg:flex-row lg:items-stretch">
        <Node
          step="1 · Raw Purchases"
          title="stock_purchases"
          value={kgGrouped(rawPurchasedKg)}
          caption="Approved raw intake in the period"
        />
        <Connector />
        <Node
          step="2 · Raw Processed"
          title="daily_cleaning_logs"
          value={kgGrouped(rawProcessedKg)}
          caption="Raw consumed by approved cleaning runs"
        />
        <Connector label={yieldPct} />
        <Node
          step="3A · Clean Generated"
          title="CLEAN output"
          value={kgGrouped(cleanGeneratedKg)}
          caption="Saleable finished grades (GR-I · GR-II · GR-II Special · PP)"
          tone="green"
        />
        <Connector />
        <Node
          step="4A · Clean Dispatched"
          title="dispatches"
          value={kgGrouped(cleanDispatchedKg)}
          caption="Physical movement to port / customer"
        />
      </div>

      {/* Row 2: waste chain + unaccounted badge */}
      <div className="mt-2 flex flex-col gap-2 lg:flex-row lg:items-stretch">
        <div className="hidden flex-1 lg:block" aria-hidden />
        <div className="hidden w-[32px] shrink-0 lg:block" aria-hidden />
        <Node
          step="3B · Waste Generated"
          title="8 by-product grades"
          value={kgGrouped(wasteGeneratedKg)}
          caption="Red Gum · Danger · Stone Gum · Tsaki · Dust · Grade 3 · Powder · Grade 2 Special"
          tone="orange"
        />
        <Connector />
        <Node
          step="4B · Waste Sold"
          title="waste_sales"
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
          tone={cleanPlusWasteExceedsRaw ? 'red' : 'default'}
        />
      </div>
    </section>
  );
}
