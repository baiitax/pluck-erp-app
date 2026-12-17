'use client';

import { useState } from 'react';
import { BsBox } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import SlideOverDrawer, { DrawerFooter, DrawerSection } from '@/components/ui/SlideOverDrawer';
import { FieldShell, SearchableSelect } from '@/components/ui/FormPrimitives';
import { createExportContainerAction } from '@/actions/crud';

const input = 'h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30';
const num = `${input} num text-right`;

const usd = (n: number) => `$${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const naira = (n: number) => `₦${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Register an export container. NGN value is derived, never typed. */
export default function CreateExportContainerDrawer({
  products,
  customers,
  purchaseOrders,
  dispatches,
  today,
  defaultFx,
}: {
  products: Array<{ value: string; label: string }>;
  customers: Array<{ value: string; label: string }>;
  purchaseOrders: Array<{ value: string; label: string }>;
  dispatches: Array<{ value: string; label: string }>;
  today: string;
  defaultFx: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [qty, setQty] = useState('');
  const [usdValue, setUsdValue] = useState('');
  const [fx, setFx] = useState(defaultFx ?? '');

  const qtyKg = Number(qty.replace(/[^0-9.-]/g, '')) || 0;
  const value = Number(usdValue.replace(/[^0-9.-]/g, '')) || 0;
  const rate = Number(fx.replace(/[^0-9.-]/g, '')) || 0;

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#111C09] px-3.5 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#1E3110]"
      >
        <BsBox size={13} aria-hidden /> Register container
      </button>

      <SlideOverDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="Register an export container"
        subtitle="One row per container. Documents are attached afterwards from the vault."
        footer={<DrawerFooter form="create-container-form" onCancel={() => setOpen(false)} submitLabel="Register container" />}
        width="2xl"
      >
        <FormShell id="create-container-form" action={createExportContainerAction} onSuccess={() => setOpen(false)}>
          <DrawerSection step={1} title="What shipped">
            <FieldShell label="Container number" htmlFor="container-no">
              <input id="container-no" name="containerNo" required placeholder="MSCU4829137" className={`${input} num`} />
            </FieldShell>
            <SearchableSelect name="productId" label="Product" required placeholder="Select product…" options={products} />
            <SearchableSelect name="customerId" label="Customer" required placeholder="Select customer…" options={customers} />
            <SearchableSelect name="purchaseOrderId" label="Purchase order (optional)" placeholder="Select PO…" options={purchaseOrders} />
            <SearchableSelect name="dispatchId" label="Dispatch / waybill (optional)" placeholder="Select dispatch…" options={dispatches} />
          </DrawerSection>

          <DrawerSection step={2} title="Quantities, value and route">
            <div className="grid grid-cols-2 gap-3">
              <FieldShell label="Quantity (kg)" htmlFor="container-qty">
                <input id="container-qty" name="qtyKg" type="number" step="0.001" min="0.001" required value={qty} onChange={(event) => setQty(event.target.value)} className={num} />
              </FieldShell>
              <FieldShell label="Shipment date" htmlFor="container-date">
                <input id="container-date" name="shipmentDate" type="date" required defaultValue={today} className={`${input} num`} />
              </FieldShell>
              <FieldShell label="Declared USD value" htmlFor="container-usd">
                <input id="container-usd" name="usdValue" type="number" step="0.01" min="0" required value={usdValue} onChange={(event) => setUsdValue(event.target.value)} className={num} />
              </FieldShell>
              <FieldShell label="FX (₦ per $)" htmlFor="container-fx" hint="NGN value is computed from this.">
                <input id="container-fx" name="fxRate" type="number" step="0.0001" min="0.0001" required value={fx} onChange={(event) => setFx(event.target.value)} className={num} />
              </FieldShell>
            </div>
            <div className="well px-3 py-2.5">
              <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                <span className="text-slate-500">Tonnage</span>
                <span className="num font-medium text-slate-700">{qtyKg.toLocaleString('en-GB')} kg</span>
              </div>
              <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                <span className="text-slate-500">Declared value</span>
                <span className="num font-medium text-slate-700">{usd(value)}</span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-slate-200 pt-2">
                <span className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">NGN value @ {rate > 0 ? `₦${rate.toFixed(2)}/$` : '—'}</span>
                <span className="num text-[14px] font-semibold text-slate-900">{rate > 0 ? naira(value * rate) : '—'}</span>
              </div>
            </div>
            <FieldShell label="Port of loading" htmlFor="container-pol">
              <input id="container-pol" name="portOfLoading" defaultValue="Lagos, Nigeria" className={input} />
            </FieldShell>
            <FieldShell label="Port of discharge" htmlFor="container-pod">
              <input id="container-pod" name="portOfDischarge" placeholder="Rotterdam" className={input} />
            </FieldShell>
            <FieldShell label="Seal number" htmlFor="container-seal">
              <input id="container-seal" name="sealNo" className={`${input} num`} />
            </FieldShell>
            <FieldShell label="Vessel" htmlFor="container-vessel">
              <input id="container-vessel" name="vesselName" className={input} />
            </FieldShell>
            <FieldShell label="Bill of lading" htmlFor="container-bl">
              <input id="container-bl" name="billOfLadingNo" className={`${input} num`} />
            </FieldShell>
            <FieldShell label="Notes" htmlFor="container-notes">
              <textarea id="container-notes" name="notes" rows={2} className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30" />
            </FieldShell>
          </DrawerSection>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}
