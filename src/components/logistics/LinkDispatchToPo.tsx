'use client';

import { useState, useTransition } from 'react';
import { BsLink45Deg } from 'react-icons/bs';

import { linkDispatchToPoAction, type ActionState } from '@/actions/sales';

/**
 * Inline "link to PO" control for a dispatch that was captured without one.
 *
 * A legacy dispatch that lost its `purchase_order_id` cannot prove the shipment
 * supported the PO it shipped against: the revenue side of the Control Center
 * raises DISPATCH_PO_UNLINKED and the PO reads UNFULFILLED. This form is the
 * repair path — it lists only the POs for the SAME CUSTOMER (the evidence that a
 * link is right) and asks for a reason, which the server action writes to the
 * audit trail.
 */
export default function LinkDispatchToPo({
  dispatchId,
  trackingRef,
  candidates,
}: {
  dispatchId: string;
  trackingRef: string;
  /** POs for this dispatch's customer, as id + label. */
  candidates: Array<{ id: string; label: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [poId, setPoId] = useState(candidates[0]?.id ?? '');
  const [reason, setReason] = useState('');
  const [result, setResult] = useState<ActionState | null>(null);
  const [pending, start] = useTransition();

  if (candidates.length === 0) return null;

  const submit = () => {
    const fd = new FormData();
    fd.set('dispatchId', dispatchId);
    fd.set('purchaseOrderId', poId);
    fd.set('overrideReason', reason);
    start(async () => {
      const res = await linkDispatchToPoAction({}, fd);
      setResult(res);
      if (res.ok) setOpen(false);
    });
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1 rounded-lg border border-cfo-orange/50 bg-cfo-orange-soft px-2 py-1 text-[10.5px] font-bold text-cfo-orange"
        title={`${trackingRef} has no purchase-order link`}
      >
        <BsLink45Deg size={12} aria-hidden />
        Link PO
      </button>
      {open && (
        <div className="absolute right-0 z-20 mt-1 w-72 rounded-xl border border-cfo-line bg-white p-2.5 shadow-lg">
          <p className="text-[11px] font-bold text-cfo-ink">Link {trackingRef} to its purchase order</p>
          <select
            value={poId}
            onChange={(e) => setPoId(e.target.value)}
            className="mt-1.5 w-full rounded-lg border border-cfo-line px-2 py-1 text-[11px]"
            aria-label="Purchase order"
          >
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            placeholder="Why is this the right PO? (min 10 chars, stored in the audit trail)"
            className="mt-1.5 w-full rounded-lg border border-cfo-line px-2 py-1 text-[11px]"
            aria-label="Reason"
          />
          {result?.error && <p className="mt-1 text-[10.5px] font-semibold text-cfo-red">{result.error}</p>}
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <button type="button" onClick={() => setOpen(false)} className="rounded-lg px-2 py-1 text-[11px] font-semibold text-cfo-muted">
              Cancel
            </button>
            <button
              type="button"
              disabled={pending || reason.trim().length < 10 || !poId}
              onClick={submit}
              className="rounded-lg bg-cfo-blue px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-50"
            >
              {pending ? 'Linking…' : 'Link'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
