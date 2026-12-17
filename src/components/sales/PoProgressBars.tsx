import { kgFormat, moneyNGN, moneyUSD } from '@/lib/money';

/**
 * Dual progress bars on a purchase order: PHYSICAL and FINANCIAL.
 *
 * They are deliberately independent. A PO at 100% physical / 0% financial is a
 * fully shipped, fully unpaid receivable — the single most expensive state an
 * exporter can sit in — and one merged bar would hide it.
 *
 *   Physical  = SUM(dispatches.qty_kg) ÷ purchase_orders.qty_kg
 *   Financial = SUM(customer_payments, in PO currency) ÷ purchase_orders.total_amount
 *
 * Percentages are NOT clamped in the label (an over-dispatch reads "112%"), only
 * the bar width is, so nothing can overflow the cell.
 */
export default function PoProgressBars({
  physical,
  financial,
  currency = 'USD',
  compact = false,
}: {
  physical: { pct: number; done: string; total: string };
  financial: { pct: number; done: string; total: string };
  currency?: 'NGN' | 'USD';
  compact?: boolean;
}) {
  const physWidth = Math.max(0, Math.min(100, physical.pct));
  const finWidth = Math.max(0, Math.min(100, financial.pct));
  const gap = physical.pct - financial.pct;

  const physicalTone =
    physical.pct >= 100 ? 'bg-emerald-500' : physical.pct > 0 ? 'bg-[#0C8838]' : 'bg-slate-300';
  const financialTone =
    financial.pct >= 100 ? 'bg-emerald-500' : financial.pct > 0 ? 'bg-teal-500' : 'bg-slate-300';

  const money = (value: string) => (currency === 'USD' ? moneyUSD(value, { code: false }) : moneyNGN(value, { code: false }));

  return (
    <div className={compact ? 'min-w-[132px] space-y-1' : 'min-w-[172px] space-y-1.5'}>
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Physical</span>
          <span className="num text-[10px] font-medium text-slate-600">{physical.pct.toFixed(0)}%</span>
        </div>
        <div
          className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100"
          role="progressbar"
          aria-label={`Physical dispatched ${physical.pct.toFixed(0)} percent`}
          aria-valuenow={Math.round(physWidth)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className={`h-full rounded-full ${physicalTone}`} style={{ width: `${physWidth}%` }} />
        </div>
      </div>

      <div>
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Financial</span>
          <span className="num text-[10px] font-medium text-slate-600">{financial.pct.toFixed(0)}%</span>
        </div>
        <div
          className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100"
          role="progressbar"
          aria-label={`Financial paid ${financial.pct.toFixed(0)} percent`}
          aria-valuenow={Math.round(finWidth)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div className={`h-full rounded-full ${financialTone}`} style={{ width: `${finWidth}%` }} />
        </div>
      </div>

      {!compact && (
        <p className="num text-[9.5px] leading-3 text-slate-400">
          {kgFormat(physical.done, { unit: '' })} / {kgFormat(physical.total)} · {money(financial.done)} / {money(financial.total)}
        </p>
      )}

      {Math.abs(gap) >= 5 && (
        <span className={`jewel ${gap > 0 ? 'jewel-warn' : 'jewel-info'}`} title={`Physical ${physical.pct.toFixed(0)}% vs financial ${financial.pct.toFixed(0)}%`}>
          {gap > 0 ? `⚠ ${gap.toFixed(0)} pts shipped, unpaid` : `${Math.abs(gap).toFixed(0)} pts prepaid`}
        </span>
      )}
    </div>
  );
}
