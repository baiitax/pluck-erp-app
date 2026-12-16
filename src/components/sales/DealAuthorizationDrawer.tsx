'use client';

import { useState, useTransition } from 'react';
import { BsCheckLg, BsX } from 'react-icons/bs';

import ConfirmDialog from '@/components/ui/ConfirmDialog';
import SlideOverDrawer, { DrawerSection } from '@/components/ui/SlideOverDrawer';

// Sign is preserved: a negative margin must never print as a positive figure.
const fmt = (n: number, ccy: 'NGN' | 'USD') => {
  const body = Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < -0.004 ? '−' : ''}${ccy === 'USD' ? '$' : '₦'}${body}`;
};
const kgFmt = (n: number) => `${n.toLocaleString('en-GB', { maximumFractionDigits: 3 })} kg`;

export interface DealPo {
  id: string;
  poNumber: string;
  poDateLabel: string;
  customer: string;
  product: string;
  qtyKg: string;
  unitPrice: string;
  freightAmount: string;
  totalAmount: string;
  currency: 'NGN' | 'USD';
  incoterms: string;
  createdBy: string;
  notes: string | null;
  bagsCount: number | null;
  bagSizeKg: string | null;
  /** TRUE when the signed-in approver also raised this PO. */
  selfCaptured?: boolean;
}

export interface DealCostBasis {
  /** IAS 2 clean unit cost per kg (NGN). `null` when the engine has no output for the product. */
  cleanCostPerKg: string | null;
  /** Closing CLEAN stock in kg. */
  closingCleanKg: string | null;
  /** NGN per USD. `null` when no FX rate exists on file. */
  fx: string | null;
  fxSource: string;
}


/**
 * Deal authorisation drawer for the PO approval queue.
 *
 * One panel answers the four questions a CFO actually asks before signing an
 * export contract, each tied to a stored column:
 *
 *   1. What does the contract say?      qty_kg × unit_price + freight = total_amount
 *   2. Does the arithmetic hold?        the same identity the server action
 *                                       enforces (CONTRACT_ARITHMETIC_MISMATCH)
 *   3. What does it earn?               contract total in NGN at the FX on file
 *                                       − qty_kg × IAS 2 clean unit cost
 *   4. Can we ship it?                  qty_kg vs closing CLEAN kg
 *
 * Authorise / Decline post the untouched `decidePurchaseOrderAction`
 * (`id` + `decision`, where decline is `CANCELLED`).
 */
export default function DealAuthorizationDrawer({
  po,
  basis,
  action,
  triggerLabel = 'Review deal',
  tone = 'primary',
}: {
  po: DealPo;
  basis: DealCostBasis;
  action: (fd: FormData) => Promise<void>;
  triggerLabel?: string;
  tone?: 'primary' | 'ghost';
}) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<'APPROVED' | 'CANCELLED' | null>(null);
  const [pending, start] = useTransition();

  const qty = Number(po.qtyKg);
  const unit = Number(po.unitPrice);
  const freight = Number(po.freightAmount);
  const stored = Number(po.totalAmount);
  const expected = qty * unit + freight;
  const arithmeticOk = Math.abs(expected - stored) < 0.01;
  const variance = stored - expected;

  const fx = basis.fx ? Number(basis.fx) : null;
  const revenueNgn = po.currency === 'USD' ? (fx ? stored * fx : null) : stored;

  const costPerKg = basis.cleanCostPerKg ? Number(basis.cleanCostPerKg) : null;
  const landedCostNgn = costPerKg !== null ? qty * costPerKg : null;

  const grossProfit = revenueNgn !== null && landedCostNgn !== null ? revenueNgn - landedCostNgn : null;
  const marginPct = grossProfit !== null && revenueNgn && revenueNgn > 0 ? (grossProfit / revenueNgn) * 100 : null;
  const breakevenUsdMt = costPerKg !== null && fx ? (costPerKg / fx) * 1000 : null;

  const cleanKg = basis.closingCleanKg !== null ? Number(basis.closingCleanKg) : null;
  const coveragePct = cleanKg !== null && qty > 0 ? (cleanKg / qty) * 100 : null;
  const shortfallKg = cleanKg !== null ? Math.max(0, qty - cleanKg) : null;

  const marginTone = marginPct === null ? 'jewel-neutral' : marginPct >= 20 ? 'jewel-pos' : marginPct >= 5 ? 'jewel-warn' : 'jewel-danger';

  function decide(decision: 'APPROVED' | 'CANCELLED') {
    const fd = new FormData();
    fd.set('id', po.id);
    fd.set('decision', decision);
    // DUAL CONTROL — a director authorising a deal they raised must record why
    // no second approver was available; server stores it on the PO and the audit.
    if (decision === 'APPROVED' && po.selfCaptured) {
      const justification = window.prompt(
        'You raised this purchase order too. Say why no second approver is available (at least 12 characters). This is stored on the record.',
      );
      if (justification === null) return;
      fd.set('selfApprovalReason', justification.trim());
    }
    start(async () => {
      await action(fd);
      setConfirm(null);
      setOpen(false);
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={
          tone === 'ghost'
            ? 'inline-flex h-8 items-center rounded-lg border border-slate-200 bg-white px-3 text-[12px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50'
            : 'inline-flex h-8 items-center rounded-lg bg-[#0B1220] px-3 text-[12px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#16233B]'
        }
      >
        {triggerLabel}
      </button>

      <SlideOverDrawer
        open={open}
        onClose={() => setOpen(false)}
        title={`Deal authorisation · ${po.poNumber}`}
        subtitle={`${po.customer} — ${po.product}. Approving recognises contract revenue and the receivable.`}
        reference={po.poDateLabel}
        width="2xl"
        footer={
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-[11px] text-slate-500">
              {arithmeticOk ? 'Arithmetic verified against the stored total.' : 'Blocked: the contract total does not match qty × unit + freight.'}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="inline-flex h-9 items-center rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-slate-700 transition-colors duration-150 hover:bg-slate-50"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => setConfirm('CANCELLED')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-[12.5px] font-semibold text-rose-600 transition-colors duration-150 hover:bg-rose-50"
              >
                <BsX size={14} aria-hidden /> Decline
              </button>
              <button
                type="button"
                onClick={() => setConfirm('APPROVED')}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#0B1220] px-4 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#16233B]"
              >
                <BsCheckLg size={13} aria-hidden /> Authorise
              </button>
            </div>
          </div>
        }
      >
        <DrawerSection step={1} title="Contract terms">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="well px-2.5 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-400">Quantity</p>
              <p className="num mt-0.5 text-[13px] font-semibold text-slate-900">{kgFmt(qty)}</p>
            </div>
            <div className="well px-2.5 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-400">Unit price</p>
              <p className="num mt-0.5 text-[13px] font-semibold text-slate-900">{fmt(unit, po.currency)}</p>
            </div>
            <div className="well px-2.5 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-400">Freight</p>
              <p className="num mt-0.5 text-[13px] font-semibold text-slate-900">{fmt(freight, po.currency)}</p>
            </div>
            <div className="well px-2.5 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-400">Incoterms</p>
              <p className="mt-0.5 text-[13px] font-semibold text-slate-900">{po.incoterms}</p>
            </div>
          </div>

          <div className="well px-3 py-2.5">
            <dl className="space-y-1">
              <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                <dt className="text-slate-500">Goods value — {kgFmt(qty)} × {fmt(unit, po.currency)}</dt>
                <dd className="num font-medium text-slate-700">{fmt(qty * unit, po.currency)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                <dt className="text-slate-500">Freight</dt>
                <dd className="num font-medium text-slate-700">{fmt(freight, po.currency)}</dd>
              </div>
            </dl>
            <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-slate-200 pt-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">Contract total</span>
              <span className="num text-[14px] font-semibold text-slate-900">{fmt(stored, po.currency)}</span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className={`jewel ${arithmeticOk ? 'jewel-pos' : 'jewel-danger'}`}>
                {arithmeticOk ? '✓ qty × unit + freight ties to stored total' : `⚠ stored total off by ${fmt(variance, po.currency)}`}
              </span>
              {po.bagsCount ? (
                <span className="jewel jewel-neutral">
                  {po.bagsCount.toLocaleString('en-GB')} bags{po.bagSizeKg ? ` @ ${Number(po.bagSizeKg).toLocaleString('en-GB')} kg` : ''}
                </span>
              ) : null}
            </div>
          </div>
          {po.notes && <p className="rounded-lg bg-slate-50 px-3 py-2 text-[11.5px] leading-5 text-slate-600">{po.notes}</p>}
        </DrawerSection>

        <DrawerSection step={2} title="Commercial position" description={basis.fxSource}>
          <div className="well px-3 py-2.5">
            <dl className="space-y-1">
              <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                <dt className="text-slate-500">
                  Revenue in NGN{po.currency === 'USD' && fx ? ` @ ₦${fx.toFixed(2)}/$` : ''}
                </dt>
                <dd className="num font-medium text-slate-700">{revenueNgn !== null ? fmt(revenueNgn, 'NGN') : '—'}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                <dt className="text-slate-500">
                  Landed cost — {kgFmt(qty)} × {costPerKg !== null ? fmt(costPerKg, 'NGN') : '—'}/kg (IAS 2 clean)
                </dt>
                <dd className="num font-medium text-slate-700">{landedCostNgn !== null ? fmt(landedCostNgn, 'NGN') : '—'}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                <dt className="text-slate-500">Breakeven FOB</dt>
                <dd className="num font-medium text-slate-700">{breakevenUsdMt !== null ? `$${breakevenUsdMt.toFixed(0)} / MT` : '—'}</dd>
              </div>
            </dl>
            <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-slate-200 pt-2">
              <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">Gross profit</span>
              <span className={`num text-[14px] font-semibold ${grossProfit !== null && grossProfit < 0 ? 'text-rose-600' : 'text-slate-900'}`}>
                {grossProfit !== null ? fmt(grossProfit, 'NGN') : '—'}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {marginPct !== null ? (
                <span className={`jewel ${marginTone}`}>
                  {marginPct >= 0 ? '+' : '−'}{Math.abs(marginPct).toFixed(1)}% margin on revenue
                </span>
              ) : (
                <span className="jewel jewel-neutral">No cost basis for this product</span>
              )}
              <span className="text-[10px] text-slate-400">{basis.fxSource.startsWith('No FX') ? 'FX unavailable — NGN view withheld' : `FX: ${basis.fxSource}`}</span>
            </div>
          </div>

          {po.currency === 'USD' && fx !== null && (
            <div className="grid grid-cols-3 gap-2">
              {[{ label: 'FX −5%', rate: fx * 0.95 }, { label: 'FX on file', rate: fx }, { label: 'FX +5%', rate: fx * 1.05 }].map(({ label, rate }) => {
                const rev = stored * rate;
                const profit = landedCostNgn !== null ? rev - landedCostNgn : null;
                return (
                  <div key={label} className="rounded-lg border border-slate-200 bg-white px-2.5 py-2">
                    <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-400">{label}</p>
                    <p className="num mt-0.5 text-[12px] font-semibold text-slate-900">{fmt(rev, 'NGN')}</p>
                    <p className={`num text-[10.5px] ${profit !== null && profit < 0 ? 'text-rose-600' : 'text-slate-500'}`}>
                      {profit !== null ? fmt(profit, 'NGN') : '—'}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </DrawerSection>

        <DrawerSection step={3} title="Shipment capacity" description="CLEAN stock on hand against the contracted tonnage — short stock has to be produced before the waybill can be raised.">
          <div className="well px-3 py-2.5">
            <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
              <span className="text-slate-500">Clean stock on hand</span>
              <span className="num font-semibold text-slate-900">{cleanKg !== null ? kgFmt(cleanKg) : '—'}</span>
            </div>
            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={`Clean stock coverage ${Math.round(coveragePct ?? 0)} percent`} aria-valuenow={Math.max(0, Math.min(100, Math.round(coveragePct ?? 0)))} aria-valuemin={0} aria-valuemax={100}>
              <div
                className={`h-full rounded-full ${(coveragePct ?? 0) >= 100 ? 'bg-emerald-500' : (coveragePct ?? 0) >= 50 ? 'bg-amber-500' : 'bg-rose-500'}`}
                style={{ width: `${Math.max(0, Math.min(100, coveragePct ?? 0))}%` }}
              />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {coveragePct !== null ? (
                <span className={`jewel ${coveragePct >= 100 ? 'jewel-pos' : coveragePct >= 50 ? 'jewel-warn' : 'jewel-danger'}`}>
                  {coveragePct >= 100 ? `✓ covered — ${kgFmt((cleanKg ?? 0) - qty)} spare` : `${kgFmt(shortfallKg ?? 0)} short of the contract`}
                </span>
              ) : (
                <span className="jewel jewel-neutral">Stock position unavailable</span>
              )}
              <span className="text-[10px] text-slate-400">Contracted {kgFmt(qty)} · {basis.cleanCostPerKg ? 'cost from the same engine' : 'no costing rows'}</span>
            </div>
          </div>
        </DrawerSection>

        <DrawerSection step={4} title="Raised by">
          <p className="text-[11.5px] text-slate-600">
            {po.createdBy} · {po.poDateLabel} · PO {po.poNumber}
          </p>
        </DrawerSection>
      </SlideOverDrawer>

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && decide(confirm)}
        pending={pending}
        tone={confirm === 'CANCELLED' ? 'danger' : 'primary'}
        title={confirm === 'CANCELLED' ? `Decline ${po.poNumber}?` : `Authorise ${po.poNumber}?`}
        description={
          confirm === 'CANCELLED'
            ? 'The PO is cancelled. No revenue, receivable or stock movement is recognised.'
            : 'Approval recognises the contract as revenue and opens the receivable for receipts.'
        }
        confirmLabel={confirm === 'CANCELLED' ? 'Decline PO' : 'Authorise PO'}
        cancelLabel="Back"
      >
        <dl className="space-y-1">
          <div className="flex items-baseline justify-between gap-2">
            <dt>Contract value</dt>
            <dd className="num font-semibold text-slate-800">{fmt(stored, po.currency)}</dd>
          </div>
          {confirm === 'APPROVED' && (
            <>
              <div className="flex items-baseline justify-between gap-2">
                <dt>Receivable opened</dt>
                <dd className="num font-semibold text-slate-800">{fmt(stored, po.currency)}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt>Projected gross profit</dt>
                <dd className="num font-semibold text-slate-800">{grossProfit !== null ? fmt(grossProfit, 'NGN') : '—'}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <dt>Tonnage to ship</dt>
                <dd className="num font-semibold text-slate-800">{kgFmt(qty)}</dd>
              </div>
            </>
          )}
        </dl>
      </ConfirmDialog>
    </>
  );
}
