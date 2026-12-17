'use client';

import { useState, useTransition } from 'react';
import { BsCheck2Circle, BsClockHistory, BsXCircle } from 'react-icons/bs';

import ConfirmDialog from '@/components/ui/ConfirmDialog';

export interface PendingPurchase {
  id: string;
  stockRef: string;
  purchaseDate: string;
  supplier: string;
  product: string;
  qtyKg: string;
  bagsCount: number | null;
  unitCostNgn: string;
  totalNgn: string;
  recordedBy: string;
  notes: string | null;
  /** Approved opening + purchases ÷ KG for this grade, from the costing ledger. */
  avcoPerKg: string;
  /** AVCO × qty — what this delivery would add to raw inventory value at AVCO. */
  avcoValueNgn: string;
  /** TRUE when the signed-in approver also recorded this delivery. */
  selfCaptured: boolean;
}

const naira = (value: number, dp = 2) =>
  `₦${value.toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const kg = (value: number) => `${value.toLocaleString('en-GB', { minimumFractionDigits: 3, maximumFractionDigits: 3 })} kg`;

/**
 * One approval decision, as a card rather than a table row.
 *
 * The whole point of this screen is the pricing judgement, so price is the
 * largest element on the card and it is set against the grade's current raw
 * AVCO: `unit price vs current raw AVCO %`. A delivery more than 15% above AVCO
 * is flagged as a spike, because approving it lifts the weighted average for
 * every kilogram already in stock.
 *
 * Approve and Cancel both post the original `id` + `decision` fields to
 * `approveStockPurchaseAction`, through a confirmation that states the ledger
 * effect first.
 */
export default function PurchaseDecisionCard({
  purchase, action,
}: {
  purchase: PendingPurchase;
  action: (fd: FormData) => Promise<void>;
}) {
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState<null | 'APPROVED' | 'CANCELLED'>(null);

  const unit = Number(purchase.unitCostNgn);
  const avco = Number(purchase.avcoPerKg);
  const total = Number(purchase.totalNgn);
  const qty = Number(purchase.qtyKg);
  const hasAvco = avco > 0;
  const variancePct = hasAvco ? ((unit - avco) / avco) * 100 : null;
  const deltaPerKg = hasAvco ? unit - avco : 0;

  const tone = variancePct === null
    ? { cls: 'jewel jewel-neutral jewel-dot', label: 'NO AVCO BASIS' }
    : variancePct > 15
      ? { cls: 'jewel jewel-danger jewel-dot', label: 'PRICE SPIKE' }
      : variancePct > 5
        ? { cls: 'jewel jewel-warn jewel-dot', label: 'ABOVE AVCO' }
        : variancePct < -5
          ? { cls: 'jewel jewel-pos jewel-dot', label: 'BELOW AVCO' }
          : { cls: 'jewel jewel-pos jewel-dot', label: 'IN LINE' };

  function decide(decision: 'APPROVED' | 'CANCELLED') {
    const formData = new FormData();
    formData.set('id', purchase.id);
    formData.set('decision', decision);
    // DUAL CONTROL — a director approving their own delivery must write down
    // why no second approver was available; the reason is stored on the record.
    if (decision === 'APPROVED' && purchase.selfCaptured) {
      const justification = window.prompt(
        'You recorded this delivery too. Say why no second approver is available (at least 12 characters). This is stored on the record.',
      );
      if (justification === null) return;
      formData.set('selfApprovalReason', justification.trim());
    }
    startTransition(async () => {
      await action(formData);
      setConfirming(null);
    });
  }

  return (
    <article className="surface p-4 print:break-inside-avoid">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="code-chip">{purchase.stockRef}</span>
            <span className={tone.cls}>{tone.label}</span>
            <span className="jewel jewel-warn jewel-dot">PENDING</span>
          </div>
          <p className="mt-1.5 truncate text-[13.5px] font-semibold text-slate-900">{purchase.supplier}</p>
          <p className="text-[11.5px] text-slate-500">{purchase.product}</p>
        </div>
        <div className="text-right">
          <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-slate-400">Raw inventory value</p>
          <p className="num text-[17px] font-semibold text-slate-900">{naira(total)}</p>
          <p className="num text-[11px] text-slate-500">{kg(qty)}{purchase.bagsCount ? ` · ${purchase.bagsCount} bags` : ''}</p>
        </div>
      </div>

      {/* Price vs AVCO — the decision this card exists to support */}
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="well px-2.5 py-2">
          <p className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Unit price</p>
          <p className="num text-[13px] font-semibold text-slate-900">{naira(unit, 4)}/kg</p>
        </div>
        <div className="well px-2.5 py-2">
          <p className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Raw AVCO</p>
          <p className="num text-[13px] font-semibold text-slate-900">{hasAvco ? `${naira(avco, 4)}/kg` : '—'}</p>
        </div>
        <div className="well px-2.5 py-2">
          <p className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Variance</p>
          <p className={`num text-[13px] font-semibold ${variancePct === null ? 'text-slate-400' : variancePct > 5 ? 'text-rose-600' : variancePct < -5 ? 'text-emerald-700' : 'text-slate-900'}`}>
            {variancePct === null ? '—' : `${variancePct > 0 ? '+' : ''}${variancePct.toFixed(1)}%`}
          </p>
        </div>
        <div className="well px-2.5 py-2">
          <p className="text-[9.5px] font-semibold uppercase tracking-[0.06em] text-slate-400">Δ per kg</p>
          <p className={`num text-[13px] font-semibold ${deltaPerKg > 0 ? 'text-rose-600' : deltaPerKg < 0 ? 'text-emerald-700' : 'text-slate-900'}`}>
            {hasAvco ? `${deltaPerKg > 0 ? '+' : ''}${naira(deltaPerKg, 4)}` : '—'}
          </p>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5">
        <p className="flex min-w-0 items-center gap-1.5 text-[11px] text-slate-500">
          <BsClockHistory size={11} className="shrink-0" aria-hidden />
          <span className="num">{purchase.purchaseDate}</span>
          <span className="text-slate-300">·</span>
          <span className="truncate">recorded by {purchase.recordedBy}</span>
          {purchase.notes && <><span className="text-slate-300">·</span><span className="truncate">{purchase.notes}</span></>}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={() => setConfirming('CANCELLED')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[11.5px] font-semibold text-rose-600 transition-colors duration-150 hover:border-rose-200 hover:bg-rose-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500/30"
          >
            <BsXCircle size={11} aria-hidden /> Cancel
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => setConfirming('APPROVED')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[#111C09] px-3 text-[11.5px] font-semibold text-white transition-colors duration-150 hover:bg-[#1E3110] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
          >
            <BsCheck2Circle size={11} aria-hidden /> Approve
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={confirming !== null}
        onClose={() => setConfirming(null)}
        onConfirm={() => confirming && decide(confirming)}
        pending={pending}
        tone={confirming === 'CANCELLED' ? 'danger' : 'primary'}
        title={confirming === 'CANCELLED' ? `Cancel ${purchase.stockRef}?` : `Approve ${purchase.stockRef}?`}
        description={confirming === 'CANCELLED'
          ? 'The delivery is marked CANCELLED and never enters stock. No inventory, no creditor.'
          : 'Capitalises RAW inventory and recognises the supplier trade creditor.'}
        confirmLabel={confirming === 'CANCELLED' ? 'Cancel delivery' : 'Approve & post'}
      >
        {confirming === 'CANCELLED' ? (
          <span>{purchase.supplier} · {purchase.product} · {naira(total)} will not be recorded.</span>
        ) : (
          <span>
            {kg(qty)} enters RAW at <span className="num">{naira(unit, 4)}/kg</span>, capitalising{' '}
            <span className="num font-semibold">{naira(total)}</span>
            {hasAvco && <> — {variancePct! > 5 ? `${variancePct!.toFixed(1)}% above` : variancePct! < -5 ? `${Math.abs(variancePct!).toFixed(1)}% below` : 'in line with'} the {naira(avco, 4)}/kg AVCO</>}.
            {' '}The supplier creditor rises by the same amount.
          </span>
        )}
      </ConfirmDialog>
    </article>
  );
}
