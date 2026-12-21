'use client';

import { useMemo, useState } from 'react';
import { BsArrowClockwise, BsLightningCharge } from 'react-icons/bs';

import {
  applyPreset,
  baselineInputs,
  baselineScenario,
  buildSimulatorPresets,
  buildSimulatorSliders,
  clampSlider,
  runScenario,
  type SimulatorInputValues,
} from '@/services/analytics/simulator';
import type { SimulatorBaseline, SimulatorResult } from '@/services/analytics/types';

const money = (v: string | number) => `₦${Number(v).toLocaleString('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const usd = (v: string | number) => `$${Number(v).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const pct = (v: string | null) => (v === null ? '—' : `${v}%`);

function DeltaBadge({ delta, invert = false, suffix = '', moneyScale = false, isUsd = false }: { delta: string | null; invert?: boolean; suffix?: string; moneyScale?: boolean; isUsd?: boolean }) {
  if (delta === null) return <span className="text-[10px] text-cfo-muted">—</span>;
  const n = Number(delta);
  if (!Number.isFinite(n) || n === 0) return <span className="num text-[10px] font-semibold text-cfo-muted">no change</span>;
  const good = invert ? n < 0 : n > 0;
  const label = moneyScale ? `${isUsd ? usd(Math.abs(n)) : money(Math.abs(n))}` : `${Math.abs(n).toFixed(2)}${suffix}`;
  return (
    <span className={`num inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-bold ${good ? 'bg-cfo-green-soft text-cfo-green' : 'bg-cfo-red-soft text-cfo-red'}`}>
      {n > 0 ? '▲' : '▼'} {label}
    </span>
  );
}

/**
 * Stress-test simulator panel.
 *
 * Six sliders, six presets, seven scorecard outputs. The model is pure
 * (`runScenario`) and deterministic: the same inputs always produce the same
 * numbers — on the server for the PDF and in the browser while dragging.
 * Everything shown is labelled a projection over a held-fixed baseline; no
 * figure here is a recorded actual.
 */
export default function SimulatorPanel({ baseline }: { baseline: SimulatorBaseline }) {
  const sliders = useMemo(() => buildSimulatorSliders(baseline), [baseline]);
  const presets = useMemo(() => buildSimulatorPresets(baseline), [baseline]);
  const base = useMemo(() => baselineScenario(baseline), [baseline]);
  const initial = useMemo(() => baselineInputs(baseline), [baseline]);
  const [inputs, setInputs] = useState<SimulatorInputValues>(initial);
  const [activePreset, setActivePreset] = useState<string>('BASE');

  const result: SimulatorResult = useMemo(() => runScenario(baseline, inputs), [baseline, inputs]);
  const isDirty = sliders.some((s) => inputs[s.key] !== initial[s.key]);

  const setValue = (key: keyof SimulatorInputValues, raw: string) => {
    const slider = sliders.find((s) => s.key === key);
    if (!slider) return;
    setInputs((prev) => ({ ...prev, [key]: clampSlider(slider, raw) }));
    setActivePreset('CUSTOM');
  };

  const reset = () => { setInputs(initial); setActivePreset('BASE'); };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      {/* ---------------- Slider rail ---------------- */}
      <div className="min-w-0">
        <div className="flex flex-wrap gap-1.5 print:hidden">
          <button
            type="button"
            onClick={reset}
            className={`rounded-lg border px-2.5 py-1.5 text-[10.5px] font-bold transition-colors ${activePreset === 'BASE' ? 'border-cfo-navy bg-cfo-navy text-white' : 'border-cfo-line bg-white text-cfo-ink hover:bg-cfo-surface-2'}`}
          >
            Baseline
          </button>
          {presets.map((p) => (
            <button
              key={p.key}
              type="button"
              title={p.description}
              onClick={() => { setInputs(applyPreset(baseline, p)); setActivePreset(p.key); }}
              className={`rounded-lg border px-2.5 py-1.5 text-[10.5px] font-bold transition-colors ${activePreset === p.key ? 'border-cfo-navy bg-cfo-navy text-white' : 'border-cfo-line bg-white text-cfo-ink hover:bg-cfo-surface-2'}`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="mt-4 space-y-4">
          {sliders.map((s) => {
            const value = inputs[s.key];
            const changed = value !== s.baselineValue;
            return (
              <div key={s.key} className="min-w-0">
                <div className="flex items-baseline justify-between gap-2">
                  <label htmlFor={`sim-${s.key}`} className="text-[11.5px] font-bold text-cfo-ink">{s.label}</label>
                  <span className="num flex items-baseline gap-1.5 text-[12px] font-bold text-cfo-ink">
                    {Number(value).toLocaleString('en-GB', { maximumFractionDigits: 2 })}
                    <span className="text-[10px] font-medium text-cfo-muted">{s.unitLabel}</span>
                    {changed ? <span className="rounded bg-cfo-orange-soft px-1 py-0.5 text-[9.5px] font-bold text-cfo-orange">vs {Number(s.baselineValue).toLocaleString('en-GB', { maximumFractionDigits: 2 })}</span> : null}
                  </span>
                </div>
                <input
                  id={`sim-${s.key}`}
                  type="range"
                  min={s.min}
                  max={s.max}
                  step={s.step}
                  value={value}
                  onChange={(e) => setValue(s.key, e.target.value)}
                  className="mt-1.5 h-1.5 w-full cursor-pointer accent-cfo-green"
                />
                <div className="num mt-0.5 flex justify-between text-[9.5px] text-cfo-muted/70">
                  <span>{Number(s.min).toLocaleString('en-GB', { maximumFractionDigits: 2 })}</span>
                  <span>{Number(s.max).toLocaleString('en-GB', { maximumFractionDigits: 2 })}</span>
                </div>
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={reset}
          disabled={!isDirty && activePreset === 'BASE'}
          className="mt-4 inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-cfo-line px-2.5 text-[11px] font-semibold text-cfo-ink hover:bg-cfo-surface-2 disabled:opacity-40 print:hidden"
        >
          <BsArrowClockwise aria-hidden /> Reset to baseline
        </button>
      </div>

      {/* ---------------- Scorecard ---------------- */}
      <div className="min-w-0 rounded-xl border border-cfo-line bg-cfo-surface-2/60 p-3 sm:p-4">
        <div className="flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.16em] text-cfo-muted">
            <BsLightningCharge className="text-cfo-orange" aria-hidden /> Simulated scorecard
          </p>
          <span className="rounded-full bg-white px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.08em] text-cfo-muted">
            {isDirty || activePreset !== 'BASE' ? 'Scenario' : 'Baseline'}
          </span>
        </div>

        <dl className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <Out label="Consolidated net margin" value={pct(result.consolidatedNetMarginPct)} delta={<DeltaBadge delta={result.deltas.consolidatedNetMarginPts} suffix=" pts" />} />
          <Out label="Container net profit" value={money(result.containerNetProfitNgn)} delta={<DeltaBadge delta={result.deltas.containerNetProfitNgn} moneyScale />} />
          <Out label="Container net profit (USD)" value={usd(result.containerNetProfitUsd)} delta={<DeltaBadge delta={result.deltas.containerNetProfitUsd} moneyScale isUsd />} />
          <Out label="Crate margin" value={pct(result.eggCrateMarginPct)} delta={<DeltaBadge delta={result.deltas.eggCrateMarginPts} suffix=" pts" />} />
          <Out label="Cash runway" value={result.cashRunwayMonths === null ? '—' : `${result.cashRunwayMonths} mo`} delta={<DeltaBadge delta={result.deltas.cashRunwayMonths} suffix=" mo" />} />
          <Out label="Breakeven FOB" value={`$${Number(result.containerBreakevenFobUsdMt).toLocaleString('en-US', { maximumFractionDigits: 0 })}/MT`} delta={<DeltaBadge delta={result.deltas.containerBreakevenFobUsdMt} invert isUsd moneyScale />} />
          <Out label="Projected enterprise value" value={money(result.enterpriseValueNgn)} delta={<DeltaBadge delta={result.deltas.enterpriseValueNgn} moneyScale />} wide />
        </dl>

        {result.badges.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-1.5">
            {result.badges.map((b) => (
              <li
                key={b.key}
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${b.tone === 'up' ? 'bg-cfo-green-soft text-cfo-green' : b.tone === 'down' ? 'bg-cfo-red-soft text-cfo-red' : 'bg-white text-cfo-muted'}`}
              >
                {b.label}
              </li>
            ))}
          </ul>
        )}

        <p className="mt-3 text-[10.5px] leading-4 text-cfo-muted">
          Projection only. Baseline is the live recorded period ({base.containerNetProfitNgn !== result.containerNetProfitNgn ? 'moved by your inputs' : 'unchanged'}); conversion costs, overhead and the balance sheet are held fixed. This is a stress test, not a forecast or a Board-approved plan.
        </p>
      </div>
    </div>
  );
}

function Out({ label, value, delta, wide = false }: { label: string; value: string; delta: React.ReactNode; wide?: boolean }) {
  return (
    <div className={`min-w-0 rounded-lg border border-cfo-line bg-white px-3 py-2 ${wide ? 'sm:col-span-2' : ''}`}>
      <dt className="text-[10px] font-bold uppercase tracking-[0.1em] text-cfo-muted">{label}</dt>
      <dd className="num mt-0.5 break-words text-[17px] font-bold leading-tight text-cfo-ink">{value}</dd>
      <div className="mt-1">{delta}</div>
    </div>
  );
}
