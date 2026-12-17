'use client';

import { useState } from 'react';
import { BsTruck } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import SlideOverDrawer, { DrawerFooter, DrawerSection } from '@/components/ui/SlideOverDrawer';
import { FieldShell, SearchableSelect } from '@/components/ui/FormPrimitives';

type ActionState = { error?: string; ok?: boolean; message?: string };

const kgFmt = (n: number) => `${n.toLocaleString('en-GB', { maximumFractionDigits: 3 })} kg`;

export interface DispatchPickPo {
  id: string;
  poNumber: string;
  customerId: string;
  productId: string;
  qtyKg: string;
}

const input = 'h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30';
const inputNum = `${input} num text-right`;

/**
 * Record an outbound dispatch.
 *
 * All eighteen submitted names are the ones `dispatchSchema` already validates:
 * `productId`, `customerId`, `purchaseOrderId`, `containerNo`, `batchNo`,
 * `waybillNo`, `qtyKg`, `bagsCount`, `truckNo`, `agentName`, `agentPhone`,
 * `driverName`, `driverPhone`, `escortName`, `escortPhone`, `dispatchDate`,
 * `expectedArrivalDate`, `overrideReason`.
 *
 * Choosing the approved PO pre-fills its customer and product, because the
 * action rejects a mismatch — the operator should not be able to type it.
 */
export default function CreateDispatchDrawer({
  action,
  products,
  customers,
  pos,
  today,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  products: Array<{ id: string; legacyCode: string; name: string; closingCleanKg?: string }>;
  customers: Array<{ id: string; buyerName: string }>;
  pos: DispatchPickPo[];
  today: string;
}) {
  const [open, setOpen] = useState(false);
  const [poId, setPoId] = useState('');
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('');

  const po = pos.find((p) => p.id === poId);
  const effectiveProductId = productId || po?.productId || '';
  const product = products.find((p) => p.id === effectiveProductId);
  const cleanOnHand = product?.closingCleanKg ? Number(product.closingCleanKg) : null;

  const qtyKg = Number(qty.replace(/[^0-9.-]/g, '')) || 0;
  const covered = cleanOnHand !== null ? qtyKg <= cleanOnHand : null;
  const shortfall = cleanOnHand !== null ? Math.max(0, qtyKg - cleanOnHand) : 0;

  function reset() {
    setPoId('');
    setProductId('');
    setQty('');
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#111C09] px-3.5 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#1E3110] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30 focus-visible:ring-offset-1"
      >
        <BsTruck size={14} aria-hidden /> Record dispatch
      </button>

      <SlideOverDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="Record an outbound dispatch"
        subtitle="Stock leaves CLEAN immediately at dispatch and COGS is matched at clean AVCO."
        reference="DSP- · issued on save"
        width="2xl"
        footer={
          <DrawerFooter
            form="create-dispatch-form"
            onCancel={() => setOpen(false)}
            submitLabel="Post dispatch"
            hint="A waybill is issued on save and can be printed A4."
          />
        }
      >
        <FormShell id="create-dispatch-form" action={action} onSuccess={() => { setOpen(false); reset(); }}>
          <DrawerSection step={1} title="Contract" description="The dispatch must match an APPROVED purchase order on both customer and product.">
            <SearchableSelect
              name="purchaseOrderId"
              label="Approved purchase order"
              required
              placeholder="Select approved PO…"
              options={pos.map((p) => ({ value: p.id, label: p.poNumber, hint: kgFmt(Number(p.qtyKg)) }))}
              onValueChange={(value) => { setPoId(value); setProductId(''); }}
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <SearchableSelect
                key={`product-${poId}`}
                name="productId"
                label="Product"
                required
                placeholder="Select…"
                defaultValue={po?.productId ?? ''}
                options={products.map((p) => ({ value: p.id, label: `${p.legacyCode} — ${p.name}` }))}
                onValueChange={setProductId}
              />
              <SearchableSelect
                key={`customer-${poId}`}
                name="customerId"
                label="Customer"
                required
                placeholder="Select…"
                defaultValue={po?.customerId ?? ''}
                options={customers.map((c) => ({ value: c.id, label: c.buyerName }))}
              />
            </div>
          </DrawerSection>

          <DrawerSection step={2} title="Tonnage & packaging">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <FieldShell
                label="Quantity (kg)"
                htmlFor="dispatch-qty"
                hint={cleanOnHand !== null ? `${kgFmt(cleanOnHand)} clean on hand` : undefined}
              >
                <input
                  id="dispatch-qty"
                  name="qtyKg"
                  type="number"
                  step="0.001"
                  min="0.001"
                  required
                  value={qty}
                  onChange={(event) => setQty(event.target.value)}
                  className={inputNum}
                />
              </FieldShell>
              <FieldShell label="Number of bags" htmlFor="dispatch-bags">
                <input id="dispatch-bags" name="bagsCount" type="number" min="1" step="1" required className={inputNum} />
              </FieldShell>
              <FieldShell label="Batch no." htmlFor="dispatch-batch">
                <input id="dispatch-batch" name="batchNo" required placeholder="B-2026-041" className={input} />
              </FieldShell>
            </div>
            <div className="well px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                <span className="text-slate-500">Dispatch quantity</span>
                <span className="num font-semibold text-slate-900">{kgFmt(qtyKg)}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {covered === null ? (
                  <span className="jewel jewel-neutral">Choose a product to check CLEAN cover</span>
                ) : covered ? (
                  <span className="jewel jewel-pos">✓ covered by clean stock ({kgFmt((cleanOnHand ?? 0) - qtyKg)} left)</span>
                ) : (
                  <span className="jewel jewel-danger">⚠ {kgFmt(shortfall)} short — Director/CFO override reason required</span>
                )}
              </div>
            </div>
          </DrawerSection>

          <DrawerSection step={3} title="Movement details">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <FieldShell label="Waybill no." htmlFor="dispatch-waybill">
                <input id="dispatch-waybill" name="waybillNo" required placeholder="WB-2026-118" className={`${input} num`} />
              </FieldShell>
              <FieldShell label="Container no. (optional)" htmlFor="dispatch-container">
                <input id="dispatch-container" name="containerNo" placeholder="MSCU4829137" className={`${input} num`} />
              </FieldShell>
              <FieldShell label="Truck no." htmlFor="dispatch-truck">
                <input id="dispatch-truck" name="truckNo" required className={`${input} num`} />
              </FieldShell>
              <FieldShell label="Dispatch date" htmlFor="dispatch-date">
                <input id="dispatch-date" name="dispatchDate" type="date" required defaultValue={today} className={`${input} num`} />
              </FieldShell>
              <FieldShell label="Expected arrival" htmlFor="dispatch-eta" hint="Drives the ETA on the milestone stepper.">
                <input id="dispatch-eta" name="expectedArrivalDate" type="date" className={`${input} num`} />
              </FieldShell>
            </div>
          </DrawerSection>

          <DrawerSection step={4} title="Agent, driver & escort">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldShell label="Agent name" htmlFor="dispatch-agent">
                <input id="dispatch-agent" name="agentName" required className={input} />
              </FieldShell>
              <FieldShell label="Agent phone" htmlFor="dispatch-agent-phone">
                <input id="dispatch-agent-phone" name="agentPhone" required className={`${input} num`} />
              </FieldShell>
              <FieldShell label="Driver name" htmlFor="dispatch-driver">
                <input id="dispatch-driver" name="driverName" required className={input} />
              </FieldShell>
              <FieldShell label="Driver phone" htmlFor="dispatch-driver-phone">
                <input id="dispatch-driver-phone" name="driverPhone" required className={`${input} num`} />
              </FieldShell>
              <FieldShell label="Escort name (optional)" htmlFor="dispatch-escort">
                <input id="dispatch-escort" name="escortName" className={input} />
              </FieldShell>
              <FieldShell label="Escort phone (optional)" htmlFor="dispatch-escort-phone">
                <input id="dispatch-escort-phone" name="escortPhone" className={`${input} num`} />
              </FieldShell>
            </div>
            <FieldShell
              label="Stock override reason (Director / CFO only)"
              htmlFor="dispatch-override"
              hint="Required only when clean stock is insufficient — at least 10 characters."
            >
              <textarea
                id="dispatch-override"
                name="overrideReason"
                rows={2}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
              />
            </FieldShell>
          </DrawerSection>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}
