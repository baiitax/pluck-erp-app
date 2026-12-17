'use client';

import { useState } from 'react';
import { BsPlusCircle } from 'react-icons/bs';

import FormShell from '@/components/forms/FormShell';
import SlideOverDrawer, { DrawerFooter, DrawerSection } from '@/components/ui/SlideOverDrawer';
import { FieldShell, SearchableSelect } from '@/components/ui/FormPrimitives';

type ActionState = { error?: string; ok?: boolean; message?: string };

// Sign is preserved: a negative margin must never print as a positive figure.
const fmt = (n: number, ccy: 'NGN' | 'USD') => {
  const body = Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < -0.004 ? '−' : ''}${ccy === 'USD' ? '$' : '₦'}${body}`;
};
const kgFmt = (n: number) => `${n.toLocaleString('en-GB', { maximumFractionDigits: 3 })} kg`;

const INCOTERMS = ['FOB', 'CIF', 'CFR', 'EXW'] as const;

export interface PoDrawerProduct {
  id: string;
  legacyCode: string;
  name: string;
  /** IAS 2 clean unit cost per kg (NGN) — from the costing engine. */
  cleanCostPerKg?: string;
  /** Closing CLEAN stock in kg — the physical capacity to serve this deal. */
  closingCleanKg?: string;
}

/**
 * Deal authorisation — capture a sales contract.
 *
 * Every submitted name is unchanged (`poNumber`, `poDate`, `customerId`,
 * `productId`, `qtyKg`, `bagsCount`, `bagSizeKg`, `unitPrice`, `currency`,
 * `incoterms`, `freightAmount`, `receivingBankId`, `notes`), so the server
 * action, its validation and its tests are untouched.
 *
 * The live well prices the deal as it is typed: goods value, freight, contract
 * total, the NGN equivalent at the FX on file, the IAS 2 landed cost of the
 * tonnage and the gross margin that follows — before anything is committed.
 */
export default function CreatePoDrawer({
  action,
  customers,
  products,
  banks,
  today,
  fx,
  fxSource,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  customers: Array<{ id: string; label: string }>;
  products: PoDrawerProduct[];
  banks: Array<{ id: string; label: string }>;
  today: string;
  /** NGN per USD from the FX registry / latest receipt. `null` disables NGN pricing. */
  fx: string | null;
  fxSource: string;
}) {
  const [open, setOpen] = useState(false);
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('');
  const [unit, setUnit] = useState('');
  const [freight, setFreight] = useState('0');
  const [currency, setCurrency] = useState<'USD' | 'NGN'>('USD');

  const num = (value: string) => {
    const n = Number(value.replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
  };

  const qtyKg = num(qty);
  const unitPrice = num(unit);
  const freightAmt = num(freight);
  const goods = qtyKg * unitPrice;
  const total = goods + freightAmt;

  const fxRate = fx ? Number(fx) : 0;
  const totalNgn = currency === 'USD' ? total * fxRate : total;

  const product = products.find((p) => p.id === productId);
  const cleanCostPerKg = product?.cleanCostPerKg ? Number(product.cleanCostPerKg) : null;
  const closingCleanKg = product?.closingCleanKg ? Number(product.closingCleanKg) : null;

  const landedCost = cleanCostPerKg !== null && qtyKg > 0 ? qtyKg * cleanCostPerKg : null;
  const grossProfit = landedCost !== null && totalNgn > 0 ? totalNgn - landedCost : null;
  const marginPct = grossProfit !== null && totalNgn > 0 ? (grossProfit / totalNgn) * 100 : null;
  const coverage = closingCleanKg !== null && qtyKg > 0 ? (closingCleanKg / qtyKg) * 100 : null;

  const marginTone = marginPct === null ? 'jewel-neutral' : marginPct >= 20 ? 'jewel-pos' : marginPct >= 5 ? 'jewel-warn' : 'jewel-danger';

  function reset() {
    setProductId('');
    setQty('');
    setUnit('');
    setFreight('0');
    setCurrency('USD');
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#111C09] px-3.5 text-[12.5px] font-semibold text-white shadow-xs transition-colors duration-150 hover:bg-[#1E3110] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0C8838]/30 focus-visible:ring-offset-1"
      >
        <BsPlusCircle size={13} aria-hidden /> New purchase order
      </button>

      <SlideOverDrawer
        open={open}
        onClose={() => setOpen(false)}
        title="Authorise a sales contract"
        subtitle="A PO enters PENDING and reaches revenue only when approved. Price the deal before you commit it."
        reference="PO- · issued on save"
        width="2xl"
        footer={
          <DrawerFooter
            form="create-po-form"
            onCancel={() => setOpen(false)}
            submitLabel="Raise for approval"
            hint="Nothing posts to revenue or receivables until a PO is approved."
          />
        }
      >
        <FormShell id="create-po-form" action={action} onSuccess={() => { setOpen(false); reset(); }}>
          <DrawerSection step={1} title="Contract identity">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldShell label="PO number" htmlFor="po-number" hint="Must be unique across the ledger.">
                <input
                  id="po-number"
                  name="poNumber"
                  required
                  placeholder="e.g. PO-2026-014"
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </FieldShell>
              <FieldShell label="PO date" htmlFor="po-date">
                <input
                  id="po-date"
                  name="poDate"
                  type="date"
                  required
                  defaultValue={today}
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </FieldShell>
            </div>
            <SearchableSelect
              name="customerId"
              label="Customer"
              required
              placeholder="Select customer…"
              options={customers.map((c) => ({ value: c.id, label: c.label }))}
            />
          </DrawerSection>

          <DrawerSection step={2} title="Commodity & volume">
            <SearchableSelect
              name="productId"
              label="Product"
              required
              placeholder="Select product…"
              options={products.map((p) => ({
                value: p.id,
                label: `${p.legacyCode} — ${p.name}`,
                hint: p.closingCleanKg ? `${kgFmt(Number(p.closingCleanKg))} clean on hand` : undefined,
              }))}
              onValueChange={setProductId}
            />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <FieldShell label="Quantity (kg)" htmlFor="po-qty">
                <input
                  id="po-qty"
                  name="qtyKg"
                  type="number"
                  step="0.001"
                  min="0.001"
                  required
                  value={qty}
                  onChange={(event) => setQty(event.target.value)}
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-right text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </FieldShell>
              <FieldShell label="Bags (optional)" htmlFor="po-bags">
                <input
                  id="po-bags"
                  name="bagsCount"
                  type="number"
                  min="1"
                  step="1"
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-right text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </FieldShell>
              <FieldShell label="Bag size (kg)" htmlFor="po-bag-size">
                <input
                  id="po-bag-size"
                  name="bagSizeKg"
                  type="number"
                  step="0.001"
                  min="0.001"
                  placeholder="50"
                  className="num h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-right text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                />
              </FieldShell>
            </div>
            {coverage !== null && (
              <p className="text-[11px] text-slate-500">
                Clean stock on hand covers{' '}
                <b className="num text-slate-700">{coverage.toFixed(0)}%</b> of this tonnage
                {coverage < 100 ? ` — ${kgFmt(Math.max(0, qtyKg - (closingCleanKg ?? 0)))} must still be produced.` : '.'}
              </p>
            )}
          </DrawerSection>

          <DrawerSection step={3} title="Price, currency & terms">
            <div>
              <span className="block text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500">Currency</span>
              <input type="hidden" name="currency" value={currency} />
              <div className="mt-1 grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
                {(['USD', 'NGN'] as const).map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setCurrency(code)}
                    aria-pressed={currency === code}
                    className={`rounded-lg px-2 py-1.5 text-[11.5px] font-semibold transition-colors duration-150 ${currency === code ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'}`}
                  >
                    {code === 'USD' ? 'USD — export' : 'NGN — domestic'}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldShell label={`Unit price (${currency} per kg)`} htmlFor="po-unit">
                <div className="relative">
                  <span className="pointer-events-none absolute left-0 top-0 grid h-9 w-8 place-items-center rounded-l-lg border-r border-slate-200 bg-slate-50 text-[12px] font-semibold text-slate-500">
                    {currency === 'USD' ? '$' : '₦'}
                  </span>
                  <input
                    id="po-unit"
                    name="unitPrice"
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    required
                    value={unit}
                    onChange={(event) => setUnit(event.target.value)}
                    className="num h-9 w-full rounded-lg border border-slate-200 bg-white pl-10 pr-3 text-right text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                  />
                </div>
              </FieldShell>
              <FieldShell label={`Freight (${currency})`} htmlFor="po-freight" hint="Added to the contract total.">
                <div className="relative">
                  <span className="pointer-events-none absolute left-0 top-0 grid h-9 w-8 place-items-center rounded-l-lg border-r border-slate-200 bg-slate-50 text-[12px] font-semibold text-slate-500">
                    {currency === 'USD' ? '$' : '₦'}
                  </span>
                  <input
                    id="po-freight"
                    name="freightAmount"
                    type="number"
                    step="0.01"
                    min="0"
                    value={freight}
                    onChange={(event) => setFreight(event.target.value)}
                    className="num h-9 w-full rounded-lg border border-slate-200 bg-white pl-10 pr-3 text-right text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
                  />
                </div>
              </FieldShell>
            </div>

            <FieldShell label="Incoterms" htmlFor="po-incoterms">
              <select
                id="po-incoterms"
                name="incoterms"
                defaultValue="FOB"
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
              >
                {INCOTERMS.map((term) => <option key={term} value={term}>{term}</option>)}
              </select>
            </FieldShell>

            <SearchableSelect
              name="receivingBankId"
              label="Receiving bank (optional)"
              placeholder="Select account…"
              options={banks.map((b) => ({ value: b.id, label: b.label }))}
            />
          </DrawerSection>

          <DrawerSection step={4} title="Deal economics" description="Live from the IAS 2 cost of the tonnage and the FX on file — nothing here is stored, it is what the ledger will do.">
            <div className="well px-3 py-2.5">
              <dl className="space-y-1">
                <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                  <dt className="text-slate-500">Goods value ({kgFmt(qtyKg) || '0 kg'} × {fmt(unitPrice, currency)})</dt>
                  <dd className="num font-medium text-slate-700">{fmt(goods, currency)}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                  <dt className="text-slate-500">Freight</dt>
                  <dd className="num font-medium text-slate-700">{fmt(freightAmt, currency)}</dd>
                </div>
                {currency === 'USD' && (
                  <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                    <dt className="text-slate-500">NGN equivalent @ {fxRate > 0 ? `₦${fxRate.toFixed(2)}/$` : 'no FX on file'}</dt>
                    <dd className="num font-medium text-slate-700">{fxRate > 0 ? fmt(totalNgn, 'NGN') : '—'}</dd>
                  </div>
                )}
                {landedCost !== null && (
                  <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                    <dt className="text-slate-500">Landed cost @ IAS 2 clean {fmt(cleanCostPerKg ?? 0, 'NGN')}/kg</dt>
                    <dd className="num font-medium text-slate-700">{fmt(landedCost, 'NGN')}</dd>
                  </div>
                )}
                {grossProfit !== null && (
                  <div className="flex items-baseline justify-between gap-2 text-[11.5px]">
                    <dt className="text-slate-500">Projected gross profit</dt>
                    <dd className={`num font-semibold ${grossProfit < 0 ? 'text-rose-600' : 'text-emerald-700'}`}>
                      {fmt(grossProfit, 'NGN')}
                    </dd>
                  </div>
                )}
              </dl>
              <div className="mt-2 flex items-baseline justify-between gap-2 border-t border-slate-200 pt-2">
                <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">Contract total</dt>
                <dd className="num text-[14px] font-semibold text-slate-900">{fmt(total, currency)}</dd>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                {marginPct !== null ? (
                  <span className={`jewel ${marginTone}`}>
                    {marginPct >= 0 ? '+' : '−'}{Math.abs(marginPct).toFixed(1)}% projected margin
                  </span>
                ) : qtyKg > 0 && unitPrice > 0 ? (
                  <span className="jewel jewel-warn">Select a product to project the IAS 2 margin</span>
                ) : (
                  <span className="jewel jewel-neutral">Enter quantity and price to price the deal</span>
                )}
                {fxSource && currency === 'USD' && (
                  <span className="text-[10px] text-slate-400">FX: {fxSource}</span>
                )}
              </div>
            </div>
          </DrawerSection>

          <DrawerSection step={5} title="Notes">
            <FieldShell label="Commercial notes (optional)" htmlFor="po-notes">
              <textarea
                id="po-notes"
                name="notes"
                rows={3}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-[12.5px] text-slate-900 outline-none focus-visible:border-[#0C8838] focus-visible:ring-2 focus-visible:ring-[#0C8838]/30"
              />
            </FieldShell>
          </DrawerSection>
        </FormShell>
      </SlideOverDrawer>
    </>
  );
}
