'use client';

import { useMemo, useRef, useState } from 'react';
import { BsArrowCounterclockwise, BsChevronDown, BsGraphUpArrow, BsLightningCharge, BsInfoCircle } from 'react-icons/bs';

import { kgFormat, moneyCompact, moneyNGN } from '@/lib/money';
import {
  RATE_CARD,
  analyseShipment,
  type AnalyserInput,
  type Verdict,
} from '@/lib/shipment-analyser';

export interface AnalyserDefaults {
  products: Array<{ id: string; code: string; name: string }>;
  perProduct: Record<string, { lastBuyingPriceNgnPerTon: string; exportPriceUsdPerTon: string; buyingAsOf: string | null; exportAsOf: string | null }>;
  /** Trailing-12-month weighted cost of approved raw purchases. */
  reference: { avgNgnPerTon: string; purchases: number; window: string };
  fx: { rate: string; asOf: string } | null;
  assumptions: { yieldPct: string; wastePct: string; wasteNrvNgnPerKg: string; bagsPerContainer: string; bagKg: string; yieldAsOf: string };
  generatedAt: string;
}

const ngn = (v: { toFixed: (n: number) => string } | string | number, dp = 2) => `₦${Number(typeof v === 'string' ? v : v.toFixed(dp)).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
const pct = (s: string) => `${s}%`;

/** Signed money with the sign ahead of the symbol: −₦1,283,133, never ₦-1,283,133. */
const sngn = (v: { toFixed: (n: number) => string } | string | number, dp = 0) => {
  const n = Number(typeof v === 'string' ? v : v.toFixed(dp));
  const body = Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return `${n < 0 ? '−' : ''}₦${body}`;
};

const VERDICTS: Record<Verdict, { label: string; pill: string; bar: string; tone: string }> = {
  SAFE: { label: 'SAFE MARGIN', pill: 'bg-emerald-500', bar: 'from-emerald-400 to-emerald-600', tone: 'text-emerald-950' },
  AT_LIMIT: { label: 'AT THE LIMIT', pill: 'bg-amber-500', bar: 'from-amber-400 to-amber-600', tone: 'text-amber-950' },
  OVERPAYING: { label: 'OVERPAYING', pill: 'bg-rose-600', bar: 'from-rose-500 to-rose-700', tone: 'text-rose-950' },
  NO_PRICE: { label: 'NO EXPORT PRICE', pill: 'bg-slate-500', bar: 'from-slate-400 to-slate-600', tone: 'text-slate-900' },
};

const CARD_FALLBACK_CARD = { label: 'GR-II', rates: { cleaning: '18000', grading: '2200', sack: '3600', innerBag: '1460', transport: '1200000', supervisor: '183500', loading: '920', exportCharges: '767650', carriageInward: '12500', escort: '0', miscellaneous: '120000' } };
const CARD_FALLBACK = CARD_FALLBACK_CARD.rates;

const field = 'h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm tabular-nums text-slate-900 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100';
const label = 'block text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500';

export default function ShipmentAnalyser({ defaults }: { defaults: AnalyserDefaults }) {
  const firstProduct = defaults.products.find((p) => p.code === 'Plck-Prd-0002') ?? defaults.products[0];
  const [productId, setProductId] = useState(firstProduct?.id ?? '');
  const seeded = defaults.perProduct[firstProduct?.code ?? ''] ?? { lastBuyingPriceNgnPerTon: '0', exportPriceUsdPerTon: '0', buyingAsOf: null, exportAsOf: null };

  const [buyingPrice, setBuyingPrice] = useState(defaults.reference.avgNgnPerTon);
  const [exportPrice, setExportPrice] = useState(seeded.exportPriceUsdPerTon);
  const [target, setTarget] = useState('20');
  const [fx, setFx] = useState(defaults.fx?.rate ?? '1387');
  const [containers, setContainers] = useState('1');
  const [bags, setBags] = useState(defaults.assumptions.bagsPerContainer);
  const [bagKg, setBagKg] = useState(defaults.assumptions.bagKg);
  const [yieldPct, setYieldPct] = useState(defaults.assumptions.yieldPct);
  const [wastePct, setWastePct] = useState(defaults.assumptions.wastePct);
  const [wasteNrv, setWasteNrv] = useState(defaults.assumptions.wasteNrvNgnPerKg);
  const [financePct, setFinancePct] = useState('0');
  const [rates, setRates] = useState<Record<string, string>>({ ...(RATE_CARD[firstProduct?.code ?? '']?.rates ?? CARD_FALLBACK) });
  const [advanced, setAdvanced] = useState(false);
  const [pulse, setPulse] = useState(false);
  const resultsRef = useRef<HTMLDivElement | null>(null);

  const product = defaults.products.find((p) => p.id === productId);
  const rateCard = RATE_CARD[product?.code ?? ''] ?? CARD_FALLBACK_CARD;

  const input: AnalyserInput = {
    productId,
    buyingPriceNgnPerTon: buyingPrice,
    exportPriceUsdPerTon: exportPrice,
    profitTargetPct: target,
    fxNgnPerUsd: fx,
    containers,
    bagsPerContainer: bags,
    bagKg,
    cleanYieldPct: yieldPct,
    wasteRecoveryPct: wastePct,
    wasteNrvNgnPerKg: wasteNrv,
    financePct,
    rates,
  };
  const result = useMemo(() => analyseShipment(input), [
    buyingPrice, exportPrice, target, fx, containers, bags, bagKg, yieldPct, wastePct, wasteNrv, financePct, JSON.stringify(rates), productId,
  ]);

  function switchProduct(id: string) {
    setProductId(id);
    const code = defaults.products.find((p) => p.id === id)?.code ?? '';
    const card = RATE_CARD[code] ?? rateCard;
    setRates({ ...card.rates });
    const seededFor = defaults.perProduct[code];
    // The buying price is a whole-business assumption, not a grade attribute:
    // switching grade changes the rate card and the export price only.
    if (seededFor) setExportPrice(seededFor.exportPriceUsdPerTon);
  }

  function resetAll() {
    const code = product?.code ?? 'Plck-Prd-0002';
    const seededFor = defaults.perProduct[code];
    setRates({ ...(RATE_CARD[code] ?? rateCard).rates });
    setBuyingPrice(defaults.reference.avgNgnPerTon);
    if (seededFor) setExportPrice(seededFor.exportPriceUsdPerTon);
    setTarget('20');
    setFx(defaults.fx?.rate ?? '1387');
    setContainers('1');
    setBags(defaults.assumptions.bagsPerContainer);
    setBagKg(defaults.assumptions.bagKg);
    setYieldPct(defaults.assumptions.yieldPct);
    setWastePct(defaults.assumptions.wastePct);
    setWasteNrv(defaults.assumptions.wasteNrvNgnPerKg);
    setFinancePct('0');
  }

  function analyse() {
    setPulse(true);
    resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    window.setTimeout(() => setPulse(false), 1200);
  }

  const r = result.ok ? result : null;
  const verdict = r ? VERDICTS[r.verdict] : VERDICTS.NO_PRICE;
  const scaleMax = r ? Math.max(Number(r.safeBuyPriceNgnPerTon.toFixed(2)), Number(r.buyingPriceNgnPerTon.toFixed(2)), 1) : 1;
  const safePos = r ? Math.max(0, Math.min(100, (Number(r.safeBuyPriceNgnPerTon.toFixed(2)) / scaleMax) * 100)) : 0;
  const buyPos = r ? Math.max(0, Math.min(100, (Number(r.buyingPriceNgnPerTon.toFixed(2)) / scaleMax) * 100)) : 0;
  const stackTotal = r ? Number(r.rawMaterialTotal.toFixed(2)) + Number(r.overheadTotal.toFixed(2)) + Number(r.financeTotal.toFixed(2)) : 0;
  const stack = r
    ? [
        { key: 'material', text: 'Raw material', value: Number(r.rawMaterialTotal.toFixed(2)), cls: 'bg-slate-800' },
        { key: 'overhead', text: 'Overhead', value: Number(r.overheadTotal.toFixed(2)), cls: 'bg-sky-600' },
        { key: 'finance', text: 'Finance', value: Number(r.financeTotal.toFixed(2)), cls: 'bg-violet-600' },
        { key: 'credit', text: 'Waste credit', value: -Number(r.wasteCreditTotal.toFixed(2)), cls: 'bg-emerald-600' },
      ].filter((s) => s.value !== 0)
    : [];

  return (
    <div className="space-y-5">
      {/* ---------------- Inputs ---------------- */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm print:hidden">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[1.2fr_1fr_1fr_1.1fr_auto]">
          <div>
            <label className={label} htmlFor="grade">Commodity grade</label>
            <select id="grade" value={productId} onChange={(e) => switchProduct(e.target.value)} className={`${field} mt-1`}>
              {defaults.products.map((p) => (
                <option key={p.id} value={p.id}>{RATE_CARD[p.code]?.label ?? p.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={label} htmlFor="buying">Buying price (₦/ton)</label>
            <input
              id="buying" inputMode="decimal" value={buyingPrice} onChange={(e) => setBuyingPrice(e.target.value)}
              className={`${field} mt-1`} placeholder="0"
            />
            {(() => {
              const avg = Number(defaults.reference.avgNgnPerTon);
              const entered = Number(String(buyingPrice).replace(/,/g, ''));
              const drift = avg > 0 && Number.isFinite(entered) ? ((entered - avg) / avg) * 100 : 0;
              const off = avg > 0 && Number.isFinite(entered) && Math.abs(drift) > 40;
              return (
                <p className={`mt-1 text-[10px] leading-4 ${off ? 'font-semibold text-amber-700' : 'text-slate-500'}`}>
                  {off
                    ? `${drift > 0 ? '▲' : '▼'} ${Math.abs(drift).toFixed(0)}% ${drift > 0 ? 'above' : 'below'} the 12-month average you pay (₦${avg.toLocaleString('en-GB')}/t) — check the unit.`
                    : `12-month weighted cost of ${defaults.reference.purchases} approved purchases.`}
                </p>
              );
            })()}
          </div>
          <div>
            <label className={label} htmlFor="export">Export price ($/ton)</label>
            <input
              id="export" inputMode="decimal" value={exportPrice} onChange={(e) => setExportPrice(e.target.value)}
              className={`${field} mt-1`} placeholder="0"
            />
            <p className="mt-1 text-[10px] leading-4 text-slate-500">
              {defaults.perProduct[product?.code ?? '']?.exportAsOf ? `Last approved sale ${defaults.perProduct[product?.code ?? '']?.exportAsOf}` : 'No approved sale on record'}
            </p>
          </div>
          <div>
            <label className={label} htmlFor="target">Profit target (%)</label>
            <div className="mt-1 flex items-center gap-2">
              <input id="target" type="range" min="0" max="60" step="1" value={Number(target) || 0}
                onChange={(e) => setTarget(e.target.value)} className="h-10 w-full accent-emerald-600" aria-label="Profit target slider" />
              <input inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} className={`${field} w-20 text-center`} aria-label="Profit target percent" />
            </div>
            <p className="mt-1 text-[10px] text-slate-500">Return required on the money invested.</p>
          </div>
          <div className="flex items-end">
            <button type="button" onClick={analyse}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#0C8838] px-5 text-sm font-bold text-white transition hover:bg-[#0A6B2C] xl:w-auto">
              <BsLightningCharge aria-hidden /> Analyse profitability
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
          <p className="text-[11px] text-slate-500">
            Defaults read from the ledger: buying{' '}
            <strong className="text-slate-800">₦{Number(defaults.reference.avgNgnPerTon).toLocaleString('en-GB')}/t</strong> ({defaults.reference.purchases} approved purchases, {defaults.reference.window}) ·
            FX <strong className="text-slate-800">₦{defaults.fx?.rate ?? '—'}</strong>
            {defaults.fx ? ` (${defaults.fx.asOf})` : ''} · yield <strong className="text-slate-800">{defaults.assumptions.yieldPct}%</strong> (approved cleaning, {defaults.assumptions.yieldAsOf}) ·
            waste <strong className="text-slate-800">{defaults.assumptions.wastePct}%</strong> at <strong className="text-slate-800">₦{Number(defaults.assumptions.wasteNrvNgnPerKg).toLocaleString('en-GB')}/kg</strong> ·
            <strong className="text-slate-800"> {defaults.assumptions.bagsPerContainer} × {Number(defaults.assumptions.bagKg).toLocaleString('en-GB')} kg</strong> per container
          </p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setAdvanced((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50">
              <BsChevronDown className={advanced ? 'rotate-180 transition' : 'transition'} aria-hidden /> Advanced assumptions
            </button>
            <button type="button" onClick={resetAll}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50">
              <BsArrowCounterclockwise aria-hidden /> Reset defaults
            </button>
          </div>
        </div>

        {advanced && (
          <div className="mt-3 grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-4 xl:grid-cols-7">
            {[
              { id: 'fx', l: 'FX ₦/$', v: fx, set: setFx },
              { id: 'containers', l: 'Containers', v: containers, set: setContainers },
              { id: 'bags', l: 'Bags / container', v: bags, set: setBags },
              { id: 'bagKg', l: 'Kg / bag', v: bagKg, set: setBagKg },
              { id: 'yield', l: 'Clean yield %', v: yieldPct, set: setYieldPct },
              { id: 'waste', l: 'Waste recovery %', v: wastePct, set: setWastePct },
              { id: 'nrv', l: 'Waste ₦/kg', v: wasteNrv, set: setWasteNrv },
              { id: 'finance', l: 'Finance cost %', v: financePct, set: setFinancePct },
            ].map((f) => (
              <div key={f.id}>
                <label className={label} htmlFor={f.id}>{f.l}</label>
                <input id={f.id} inputMode="decimal" value={f.v} onChange={(e) => f.set(e.target.value)} className={`${field} mt-1 h-9 text-[13px]`} />
              </div>
            ))}
            <p className="col-span-2 self-end text-[10px] leading-4 text-slate-500 sm:col-span-4 xl:col-span-7">
              Yield and waste come from approved cleaning runs; waste value from waste sales. Finance cost is charged on
              material plus overhead. Changing any of these recalculates instantly.
            </p>
          </div>
        )}
      </section>

      {!result.ok && (
        <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm font-semibold text-rose-900">
          {result.error}
        </p>
      )}

      {r && (
        <>
          {/* ---------------- Hero ---------------- */}
          <section ref={resultsRef} className={`overflow-hidden rounded-2xl bg-gradient-to-br from-[#2C4418] via-[#0C8838] to-[#00BC60] text-white shadow-lg transition ${pulse ? 'ring-4 ring-sky-300' : ''}`}>
            <div className="grid gap-5 p-5 sm:p-7 lg:grid-cols-[1.3fr_0.9fr] lg:items-center">
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-sky-100">
                  Maximum safe buy price for {rateCard.label}
                </p>
                <p className="mt-2 break-words text-3xl font-bold tabular-nums sm:text-[40px] sm:leading-none">
                  {r.exportPriceUsdPerTon.isZero() ? '—' : ngn(r.safeBuyPriceNgnPerTon)}
                  <span className="ml-2 text-base font-semibold text-sky-100">/ ton</span>
                </p>
                <p className="mt-2 text-sm text-sky-50">
                  Maintaining a {r.targetPct.toFixed(0)}% ROI after cleaning, logistics, waste credit and FX at ₦{Number(fx).toLocaleString('en-GB')}/$.
                </p>

                {/* Price position bar */}
                <div className="mt-5">
                  <div className="relative h-3 rounded-full bg-white/25">
                    <div className="absolute inset-y-0 left-0 rounded-full bg-white/40" style={{ width: `${safePos}%` }} />
                    <div className="absolute -top-1 h-5 w-1.5 rounded bg-white shadow" style={{ left: `${safePos}%` }} title="Maximum safe buy price" />
                    <div className="absolute -top-1 h-5 w-1.5 rounded bg-amber-300 shadow" style={{ left: `${buyPos}%` }} title="Your buying price" />
                  </div>
                  <div className="mt-2 flex flex-wrap justify-between gap-2 text-[11px] text-sky-100">
                    <span>Safe {ngn(r.safeBuyPriceNgnPerTon, 0)}</span>
                    <span>You pay {ngn(r.buyingPriceNgnPerTon, 0)}</span>
                  </div>
                </div>
              </div>

              <div className={`rounded-xl ${verdict.pill} px-5 py-6 text-center shadow-inner`}>
                <p className="text-2xl font-black tracking-tight sm:text-3xl">{verdict.label}</p>
                <p className="mt-1 text-sm font-semibold text-white/90">
                  {r.verdict === 'OVERPAYING'
                    ? `${ngn(r.deltaNgnPerTon.abs(), 0)} over the limit`
                    : `${ngn(r.deltaNgnPerTon.abs(), 0)} of headroom`}
                </p>
                <p className="mt-3 text-[11px] text-white/80">
                  {r.verdict === 'OVERPAYING'
                    ? `Pay at or under ${ngn(r.safeBuyPriceNgnPerTon, 0)}/t to hit ${r.targetPct.toFixed(0)}% ROI.`
                    : `Your price is inside the ${r.targetPct.toFixed(0)}% ROI envelope.`}
                </p>
              </div>
            </div>
          </section>

          {/* ---------------- Summary + overhead audit ---------------- */}
          <div className="grid items-start gap-5 xl:grid-cols-[1fr_1.05fr]">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-bold text-slate-900">Financial summary</h2>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                  {Number(containers) === 1 ? 'Per container' : `${containers} containers`}
                </span>
              </div>

              <div className="mt-4 rounded-xl bg-slate-50 p-4 text-center">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Projected net profit</p>
                <p className={`mt-1 break-words text-[30px] font-black tabular-nums ${r.profitTotal.isNegative() ? 'text-rose-600' : 'text-emerald-700'}`}>
                  {ngn(r.profitTotal, 0)}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  {ngn(r.profitPerContainer, 0)} per container · {kgFormat(r.cleanTonsTotal.times(1000))} clean gum
                </p>
              </div>

              <dl className="mt-4 grid grid-cols-2 gap-3">
                {[
                  { l: 'Investment ROI', v: pct(r.roiPct), tone: Number(r.roiPct) < 0 ? 'text-rose-600' : Number(r.roiPct) < Number(target) ? 'text-amber-600' : 'text-emerald-700' },
                  { l: 'Container revenue', v: moneyNGN(r.revenuePerContainer, { code: false }), tone: 'text-slate-900' },
                  { l: 'Net margin', v: pct(r.marginPct), tone: Number(r.marginPct) < 0 ? 'text-rose-600' : 'text-slate-900' },
                  { l: 'Cost per clean kg', v: ngn(r.costNgnPerKg), tone: 'text-slate-900' },
                  { l: 'Break-even export', v: `$${Number(r.breakEvenUsdPerTon.toFixed(2)).toLocaleString('en-GB')}/t`, tone: 'text-slate-900' },
                  { l: 'Raw gum required', v: kgFormat(r.rawKgTotal), tone: 'text-slate-900' },
                ].map((s) => (
                  <div key={s.l} className="rounded-xl border border-slate-100 p-3">
                    <dt className="text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">{s.l}</dt>
                    <dd className={`mt-0.5 break-words text-[15px] font-bold tabular-nums ${s.tone}`}>{s.v}</dd>
                  </div>
                ))}
              </dl>

              {/* Cost stack */}
              <div className="mt-4">
                <p className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500">Where the money goes</p>
                <div className="mt-2 flex h-3 overflow-hidden rounded-full bg-slate-100">
                  {stack.map((s) => (
                    <span key={s.key} className={s.cls} style={{ width: `${stackTotal === 0 ? 0 : (Math.abs(s.value) / Math.max(stackTotal, 1)) * 100}%` }} title={`${s.text} ${ngn(s.value, 0)}`} />
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10.5px] text-slate-600">
                  {stack.map((s) => (
                    <span key={s.key} className="inline-flex items-center gap-1">
                      <span className={`inline-block h-2 w-2 rounded-full ${s.cls}`} /> {s.text} {s.value < 0 ? '−' : ''}{moneyCompact(Math.abs(s.value), 'NGN')}
                    </span>
                  ))}
                </div>
              </div>
            </section>

            {/* Overhead audit — every rate editable */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900">Overhead audit <span className="font-medium text-slate-500">(fixed + variable)</span></h2>
                <span className="rounded-full bg-slate-900 px-2.5 py-1 text-[10.5px] font-bold tabular-nums text-white">
                  {moneyCompact(r.overheadTotal, 'NGN')} total
                </span>
              </div>

              <div className="mt-3 divide-y divide-slate-100">
                {r.lines.map((line) => (
                  <div key={line.key} className="grid grid-cols-[1fr_auto] items-center gap-3 py-1.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[12.5px] text-slate-700">{line.label}</span>
                        <span className={`rounded px-1 py-0.5 text-[9px] font-bold uppercase tracking-wide ${line.basis === 'PER_BAG' ? 'bg-sky-50 text-sky-700' : 'bg-violet-50 text-violet-700'}`}>
                          {line.basis === 'PER_BAG' ? 'per bag' : 'per container'}
                        </span>
                      </div>
                      <div className="mt-1 flex items-center gap-2">
                        <input
                          aria-label={`${line.label} rate`}
                          inputMode="decimal"
                          value={rates[line.key] ?? ''}
                          onChange={(e) => setRates((prev) => ({ ...prev, [line.key]: e.target.value }))}
                          className="h-7 w-24 rounded-md border border-slate-200 px-2 text-[12px] tabular-nums text-slate-800 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100"
                        />
                        <span className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                          <span className="block h-full rounded-full bg-sky-500" style={{ width: `${Math.min(100, Number(line.sharePct))}%` }} />
                        </span>
                        <span className="w-9 text-right text-[10px] tabular-nums text-slate-400">{line.sharePct}%</span>
                      </div>
                    </div>
                    <span className="text-right text-[12.5px] font-semibold tabular-nums text-slate-900">{ngn(line.perContainerNgn, 0)}</span>
                  </div>
                ))}
              </div>

              <dl className="mt-3 space-y-1.5 border-t border-slate-200 pt-3 text-[12.5px]">
                <div className="flex justify-between rounded bg-slate-900 px-2 py-1.5 font-bold text-white">
                  <dt>Total operations cost</dt>
                  <dd className="tabular-nums">{moneyNGN(r.overheadTotal, { code: false })}</dd>
                </div>
                <div className="flex justify-between px-2 py-1 text-slate-700">
                  <dt>Raw material value</dt>
                  <dd className="font-semibold tabular-nums">{moneyNGN(r.rawMaterialTotal, { code: false })}</dd>
                </div>
                <div className="flex justify-between px-2 py-1 text-slate-700">
                  <dt>Less waste credit</dt>
                  <dd className="font-semibold tabular-nums text-emerald-700">−{moneyNGN(r.wasteCreditTotal, { code: false })}</dd>
                </div>
                <div className="flex justify-between px-2 py-1 text-slate-700">
                  <dt>Finance cost ({Number(financePct) || 0}%)</dt>
                  <dd className="font-semibold tabular-nums">{moneyNGN(r.financeTotal, { code: false })}</dd>
                </div>
                <div className="flex justify-between rounded bg-sky-50 px-2 py-1.5 font-bold text-sky-950">
                  <dt>Total selling price (NGN)</dt>
                  <dd className="tabular-nums">{moneyNGN(r.revenueTotal, { code: false })}</dd>
                </div>
              </dl>
              <p className="mt-2 flex items-start gap-1 text-[10px] leading-4 text-slate-500">
                <BsInfoCircle className="mt-0.5 shrink-0" aria-hidden />
                Rates are the legacy cost calculator&apos;s card for {rateCard.label}; {r.bagsPerContainer.toFixed(0)} bags of
                {' '}{Number(bagKg || 0).toLocaleString('en-GB')} kg per container sit behind the six per-bag lines. Edit any rate and the whole model follows.
              </p>
            </section>
          </div>

          {/* ---------------- Sensitivity ---------------- */}
          <section className="grid gap-5 lg:grid-cols-2">
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900"><BsGraphUpArrow aria-hidden /> Safe price by profit target</h2>
              <p className="mt-1 text-[11px] text-slate-500">Click a target to apply it to the model.</p>
              <table className="mt-3 w-full text-[12.5px] tabular-nums">
                <thead>
                  <tr className="border-b border-slate-100 text-left text-[10px] uppercase tracking-wide text-slate-500">
                    <th className="py-1.5">Target ROI</th>
                    <th className="py-1.5 text-right">Max safe buy price</th>
                    <th className="py-1.5 text-right">vs your price</th>
                  </tr>
                </thead>
                <tbody>
                  {r.sensitivity.map((s) => {
                    const gap = Number(r.buyingPriceNgnPerTon.toFixed(2)) - Number(s.safeBuyPriceNgnPerTon.toFixed(2));
                    return (
                      <tr key={s.targetPct} className={`cursor-pointer border-b border-slate-50 hover:bg-slate-50 ${s.targetPct === r.targetPct.toFixed(0) ? 'bg-emerald-50/60 font-semibold' : ''}`}
                        onClick={() => setTarget(s.targetPct)}>
                        <td className="py-1.5">{s.targetPct}%</td>
                        <td className="py-1.5 text-right">{ngn(s.safeBuyPriceNgnPerTon, 0)}</td>
                        <td className={`py-1.5 text-right ${gap > 0 ? 'text-rose-600' : 'text-emerald-700'}`}>{gap > 0 ? '+' : ''}{sngn(gap, 0)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="text-sm font-bold text-slate-900">If the buying price moves</h2>
              <p className="mt-1 text-[11px] text-slate-500">Profit and ROI at the current assumptions.</p>
              <table className="mt-3 w-full text-[12.5px] tabular-nums">
                <thead>
                  <tr className="border-b border-slate-100 text-left text-[10px] uppercase tracking-wide text-slate-500">
                    <th className="py-1.5">Buying price</th>
                    <th className="py-1.5 text-right">Net profit</th>
                    <th className="py-1.5 text-right">ROI</th>
                  </tr>
                </thead>
                <tbody>
                  {r.priceSensitivity.map((p) => (
                    <tr key={p.changePct} className={`border-b border-slate-50 ${p.changePct === '0' ? 'bg-slate-50 font-semibold' : ''}`}>
                      <td className="py-1.5">{p.changePct === '0' ? 'Current' : `${Number(p.changePct) > 0 ? '+' : ''}${p.changePct}%`}</td>
                      <td className={`py-1.5 text-right ${Number(p.profitTotalNgn.toFixed(2)) < 0 ? 'text-rose-600' : 'text-slate-900'}`}>{moneyNGN(p.profitTotalNgn, { code: false })}</td>
                      <td className={`py-1.5 text-right ${Number(p.roiPct) < 0 ? 'text-rose-600' : 'text-slate-900'}`}>{p.roiPct}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <p className="text-[11px] leading-5 text-slate-500">
            Scenario arithmetic only: no unallocated historical expense is added, no tax or export incentive is modelled,
            and the waste credit is valued at the average realised waste price. Rates, yield and FX are inputs, not
            assertions — check them against the current contract before committing to a purchase.
          </p>
        </>
      )}
    </div>
  );
}
