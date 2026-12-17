'use client';

import { useMemo, useState } from 'react';
import { BsBoxSeam, BsPlusCircle } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import SlideOverDrawer, { DrawerFooter, DrawerSection } from '@/components/ui/SlideOverDrawer';
import { FieldShell, SearchableSelect } from '@/components/ui/FormPrimitives';

type ActionState = { error?: string; ok?: boolean; message?: string };

export interface SupplierOption { id: string; name: string }
export interface ProductOption {
  id: string;
  legacyCode: string;
  name: string;
  /** Current raw AVCO per KG from the costing ledger; '0' when the grade has no stock. */
  avcoPerKg: string;
}

const naira = (n: number, dp = 2) =>
  `₦${n.toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;

/**
 * Record a raw delivery.
 *
 * Runs as a slide-over so the ledger stays visible behind it, and carries the
 * live financial well the buyer needs before committing: quantity × unit cost
 * as the server will compute it, the bag equivalent, and the unit price against
 * the grade's current raw AVCO (the figure approval will compare it to).
 *
 * The submitted form is unchanged in shape — `supplierId`, `productId`, `qtyKg`,
 * `bagsCount`, `unitCostNgn`, `purchaseDate`, `notes` — because
 * `createStockPurchaseAction` validates exactly those names.
 */
export default function StockPurchaseDrawer({
  action, suppliers, products, today,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  suppliers: SupplierOption[];
  products: ProductOption[];
  today: string;
}) {
  const [open, setOpen] = useState(false);
  const [productId, setProductId] = useState('');
  const [qtyKg, setQtyKg] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [bags, setBags] = useState('');

  const qty = Number(qtyKg.replace(/[^\d.-]/g, ''));
  const unit = Number(unitCost.replace(/[^\d.-]/g, ''));
  const bagsCount = Number(bags.replace(/[^\d.-]/g, ''));
  const product = products.find((p) => p.id === productId);
  const avco = Number(product?.avcoPerKg ?? '0');

  const total = Number.isFinite(qty) && Number.isFinite(unit) ? qty * unit : 0;
  const perBagKg = bagsCount > 0 && qty > 0 ? qty / bagsCount : 0;
  const variancePct = avco > 0 && unit > 0 ? ((unit - avco) / avco) * 100 : null;
  const overAvco = variancePct !== null && variancePct > 5;

  const varianceTone = useMemo(() => {
    if (variancePct === null) return { cls: 'jewel jewel-neutral', text: 'No AVCO on this grade yet' };
    if (variancePct > 15) return { cls: 'jewel jewel-danger jewel-dot', text: `${variancePct.toFixed(1)}% above AVCO — price spike` };
    if (variancePct > 5) return { cls: 'jewel jewel-warn jewel-dot', text: `${variancePct.toFixed(1)}% above AVCO` };
    if (variancePct < -5) return { cls: 'jewel jewel-pos jewel-dot', text: `${Math.abs(variancePct).toFixed(1)}% below AVCO` };
    return { cls: 'jewel jewel-pos jewel-dot', text: `In line with AVCO (${variancePct >= 0 ? '+' : ''}${variancePct.toFixed(1)}%)` };
  }, [variancePct]);

  function reset() {
    setProductId(''); setQtyKg(''); setUnitCost(''); setBags('');
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#111C09] px-3.5 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#1E3110] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30 focus-visible:ring-offset-1"
      >
        <BsPlusCircle size={13} aria-hidden /> Record delivery
      </button>

      <SlideOverDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="Record raw delivery"
        subtitle="Enters PENDING. Nothing moves in the RAW ledger until an approver signs it off."
        reference="STK- · issued on save"
        footer={<DrawerFooter form="stock-purchase-form" onCancel={() => setOpen(false)} submitLabel="Record delivery" hint="Posts PENDING — approval is a separate control point." />}
      >
        <FormShell
          id="stock-purchase-form"
          action={action}
          className="space-y-0"
          onSuccess={() => { setOpen(false); reset(); }}
        >
          <DrawerSection step={1} title="Counterparty & date">
            <SearchableSelect
              name="supplierId"
              label="Supplier"
              required
              placeholder="Select supplier…"
              options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldShell label="Purchase date" htmlFor="stock-purchase-date">
                <input
                  id="stock-purchase-date"
                  name="purchaseDate"
                  type="date"
                  required
                  defaultValue={today}
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </FieldShell>
              <FieldShell label="Bags (optional)" htmlFor="stock-purchase-bags" hint="Used for the per-bag rate only.">
                <input
                  id="stock-purchase-bags"
                  name="bagsCount"
                  type="number"
                  min="1"
                  step="1"
                  value={bags}
                  onChange={(e) => setBags(e.target.value)}
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-right text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </FieldShell>
            </div>
          </DrawerSection>

          <DrawerSection step={2} title="Quantities & pricing" description="Unit cost is per kilogram, exactly as the costing engine stores it.">
            <SearchableSelect
              name="productId"
              label="Product / grade"
              required
              placeholder="Select grade…"
              onValueChange={setProductId}
              options={products.map((p) => ({ value: p.id, label: `${p.legacyCode} — ${p.name}`, hint: Number(p.avcoPerKg) > 0 ? `AVCO ${naira(Number(p.avcoPerKg))}/kg` : undefined }))}
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldShell label="Quantity (kg)" htmlFor="stock-purchase-qty" hint={perBagKg > 0 ? `≈ ${perBagKg.toFixed(1)} kg per bag` : 'Canonical unit is KG.'}>
                <input
                  id="stock-purchase-qty"
                  name="qtyKg"
                  type="number"
                  step="0.001"
                  min="0.001"
                  required
                  value={qtyKg}
                  onChange={(e) => setQtyKg(e.target.value)}
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-right text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </FieldShell>
              <FieldShell label="Unit cost (NGN/kg)" htmlFor="stock-purchase-unit">
                <input
                  id="stock-purchase-unit"
                  name="unitCostNgn"
                  type="number"
                  step="0.0001"
                  min="0"
                  required
                  value={unitCost}
                  onChange={(e) => setUnitCost(e.target.value)}
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-right text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </FieldShell>
            </div>
          </DrawerSection>

          <DrawerSection step={3} title="Live financial summary">
            <div className="well px-3 py-3">
              <dl className="space-y-1.5 text-[11.5px]">
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-slate-500">Quantity</dt>
                  <dd className="num font-medium text-slate-700">{qty > 0 ? `${qty.toLocaleString('en-GB', { maximumFractionDigits: 3 })} kg` : '—'}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-slate-500">Unit cost</dt>
                  <dd className="num font-medium text-slate-700">{unit > 0 ? `${naira(unit, 4)}/kg` : '—'}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <dt className="text-slate-500">Grade AVCO</dt>
                  <dd className="num font-medium text-slate-700">{avco > 0 ? `${naira(avco, 4)}/kg` : '—'}</dd>
                </div>
              </dl>
              <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-slate-200 pt-2">
                <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">Raw inventory value</dt>
                <dd className="num text-[15px] font-semibold text-slate-900">{total > 0 ? naira(total) : '—'}</dd>
              </div>
              <div className="mt-2">
                <span className={varianceTone.cls}>{varianceTone.text}</span>
              </div>
              {overAvco && (
                <p className="mt-2 text-[11px] leading-4 text-amber-700">
                  A price at or above AVCO lifts the weighted average for every kilogram still in stock — the approver sees this variance before signing.
                </p>
              )}
            </div>
          </DrawerSection>

          <DrawerSection title="Notes">
            <FieldShell label="Bag count, grading remarks" htmlFor="stock-purchase-notes">
              <textarea
                id="stock-purchase-notes"
                name="notes"
                rows={2}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
              />
            </FieldShell>
          </DrawerSection>

          {!product && (
            <p className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <BsBoxSeam size={11} aria-hidden /> Choose a grade to compare this price with its AVCO.
            </p>
          )}
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}
