'use client';

import { useMemo, useState } from 'react';
import { BsCalculator } from 'react-icons/bs';

import { Field, Select, TextInput } from '@/components/forms/FormField';

interface Template {
  id: string; label: string; productId: string;
  containerCount: number; tonnagePerContainer: number;
  cleaningCost: number; gradingCost: number; sackCost: number; innerBagCost: number;
  transportCost: number; supervisorCost: number; loadingCost: number; exportCharges: number;
  carriageInward: number; escortCost: number; miscellaneousCost: number;
}

interface SimInputs {
  rawAvcoPerKg: number; conversionPerKg: number; yieldPct: number; wasteCreditPerKgRaw: number;
  templateCosts: number; freightPerContainerUsd: number; financePct: number; targetFobUsdPerMt: number; fx: number;
  containers: number; tonnagePerContainer: number;
}

function computeSim(i: SimInputs) {
  const totalKg = i.containers * i.tonnagePerContainer * 1000;
  const cleanKg = totalKg; // tonnage is clean product tonnage
  const rawNeededKg = i.yieldPct > 0 ? cleanKg / (i.yieldPct / 100) : 0;
  const rawCost = rawNeededKg * i.rawAvcoPerKg;
  const conversionCost = cleanKg * i.conversionPerKg;
  const wasteCredit = (rawNeededKg - cleanKg) * i.wasteCreditPerKgRaw;
  const logisticsCost = i.templateCosts * i.containers;
  const freightNgn = i.freightPerContainerUsd * i.containers * i.fx;
  const subtotal = rawCost + conversionCost - wasteCredit + logisticsCost + freightNgn;
  const financeCost = subtotal * (i.financePct / 100);
  const totalCostNgn = subtotal + financeCost;
  const costPerKgNgn = cleanKg > 0 ? totalCostNgn / cleanKg : 0;
  const costPerMtNgn = costPerKgNgn * 1000;
  const breakevenFobUsdPerMt = i.fx > 0 ? costPerMtNgn / i.fx : 0;

  const revenueNgn = i.targetFobUsdPerMt * i.fx * (cleanKg / 1000);
  const grossProfit = revenueNgn - totalCostNgn;
  const marginPct = revenueNgn > 0 ? (grossProfit / revenueNgn) * 100 : 0;

  return { totalKg, rawNeededKg, rawCost, conversionCost, wasteCredit, logisticsCost, freightNgn, financeCost, totalCostNgn, costPerKgNgn, breakevenFobUsdPerMt, revenueNgn, grossProfit, marginPct };
}

const ngn = (v: number) => `₦${v.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;

export default function CostCalculator({
  templates, products, closingFx, conversionCostPerKg,
}: {
  templates: Template[];
  products: Array<{ id: string; legacyCode: string; name: string }>;
  closingFx: number;
  conversionCostPerKg: number;
}) {
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '');
  const [fx, setFx] = useState(String(closingFx || 1600));
  const [rawAvcoPerKg, setRawAvcoPerKg] = useState('4200');
  const [conversionPerKg, setConversionPerKg] = useState(String(conversionCostPerKg ? Math.round(conversionCostPerKg) : 1800));
  const [yieldPct, setYieldPct] = useState('78');
  const [wasteCreditPerKgRaw, setWasteCreditPerKgRaw] = useState('420');
  const [freightPerContainerUsd, setFreightPerContainerUsd] = useState('4500');
  const [financePct, setFinancePct] = useState('2');
  const [targetFobUsdPerMt, setTargetFobUsdPerMt] = useState('1950');

  const tpl = templates.find((t) => t.id === templateId) ?? templates[0];

  const sim = useMemo(() => {
    if (!tpl) return null;
    const templateCosts = tpl.cleaningCost + tpl.gradingCost + tpl.sackCost + tpl.innerBagCost + tpl.transportCost + tpl.supervisorCost + tpl.loadingCost + tpl.exportCharges + tpl.carriageInward + tpl.escortCost + tpl.miscellaneousCost;
    return computeSim({
      rawAvcoPerKg: Number(rawAvcoPerKg) || 0,
      conversionPerKg: Number(conversionPerKg) || 0,
      yieldPct: Number(yieldPct) || 0,
      wasteCreditPerKgRaw: Number(wasteCreditPerKgRaw) || 0,
      templateCosts,
      freightPerContainerUsd: Number(freightPerContainerUsd) || 0,
      financePct: Number(financePct) || 0,
      targetFobUsdPerMt: Number(targetFobUsdPerMt) || 0,
      fx: Number(fx) || 1,
      containers: tpl.containerCount,
      tonnagePerContainer: tpl.tonnagePerContainer,
    });
  }, [tpl, rawAvcoPerKg, conversionPerKg, yieldPct, wasteCreditPerKgRaw, freightPerContainerUsd, financePct, targetFobUsdPerMt, fx]);

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-5">
      {/* Inputs */}
      <section className="cfo-card cfo-card-pad xl:col-span-2">
        <h3 className="mb-3 flex items-center gap-1.5 text-[13px] font-bold text-cfo-ink"><BsCalculator size={14} aria-hidden /> Simulation Inputs</h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Cost template">
              <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Raw AVCO (₦/kg)"><TextInput type="number" step="1" min="0" value={rawAvcoPerKg} onChange={(e) => setRawAvcoPerKg(e.target.value)} /></Field>
          <Field label="Conversion cost (₦/kg clean)" hint="From live DIRECT_FACTORY pool"><TextInput type="number" step="1" min="0" value={conversionPerKg} onChange={(e) => setConversionPerKg(e.target.value)} /></Field>
          <Field label="Cleaning yield (%)"><TextInput type="number" step="0.1" min="1" max="100" value={yieldPct} onChange={(e) => setYieldPct(e.target.value)} /></Field>
          <Field label="Waste NRV credit (₦/kg raw)"><TextInput type="number" step="1" min="0" value={wasteCreditPerKgRaw} onChange={(e) => setWasteCreditPerKgRaw(e.target.value)} /></Field>
          <Field label="Ocean freight (USD / container)"><TextInput type="number" step="100" min="0" value={freightPerContainerUsd} onChange={(e) => setFreightPerContainerUsd(e.target.value)} /></Field>
          <Field label="Finance cost (% of subtotal)"><TextInput type="number" step="0.1" min="0" value={financePct} onChange={(e) => setFinancePct(e.target.value)} /></Field>
          <Field label="FX rate (₦/USD)"><TextInput type="number" step="1" min="1" value={fx} onChange={(e) => setFx(e.target.value)} /></Field>
          <Field label="Target FOB price (USD/MT)"><TextInput type="number" step="10" min="0" value={targetFobUsdPerMt} onChange={(e) => setTargetFobUsdPerMt(e.target.value)} /></Field>
        </div>
        {tpl && (
          <p className="mt-3 rounded-lg bg-cfo-surface-2 px-3 py-2 text-[11px] text-cfo-muted">
            Template: {tpl.containerCount} container(s) × {tpl.tonnagePerContainer.toFixed(1)} MT = {(tpl.containerCount * tpl.tonnagePerContainer).toFixed(1)} MT clean product.
            Landed template charges {(tpl.cleaningCost + tpl.gradingCost + tpl.sackCost + tpl.innerBagCost + tpl.transportCost + tpl.supervisorCost + tpl.loadingCost + tpl.exportCharges + tpl.carriageInward + tpl.escortCost + tpl.miscellaneousCost).toLocaleString()} NGN per container.
          </p>
        )}
      </section>

      {/* Results */}
      <section className="space-y-4 xl:col-span-3">
        {!sim ? (
          <div className="cfo-card cfo-card-pad text-[12px] text-cfo-muted">No active cost template found. Create one in the product master to simulate.</div>
        ) : (
          <>
            {/* Breakeven hero */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="cfo-card cfo-card-pad bg-cfo-navy text-white sm:col-span-1">
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">Breakeven FOB</p>
                <p className="mt-1.5 text-[26px] font-bold tabular">${sim.breakevenFobUsdPerMt.toFixed(0)}<span className="text-[13px] font-normal text-slate-300">/MT</span></p>
                <p className="mt-0.5 text-[11px] text-slate-300">= {ngn(sim.costPerKgNgn)}/kg landed cost</p>
              </div>
              <div className="cfo-card cfo-card-pad">
                <p className="cfo-kpi-label">Target price margin</p>
                <p className={`mt-1 text-[22px] font-bold tabular ${sim.marginPct >= 0 ? 'text-cfo-green' : 'text-cfo-red'}`}>{sim.marginPct.toFixed(1)}%</p>
                <p className="text-[11px] text-cfo-muted">{sim.marginPct >= 0 ? `+${ngn(sim.grossProfit)} gross profit` : `−${ngn(Math.abs(sim.grossProfit))} loss`}</p>
              </div>
              <div className="cfo-card cfo-card-pad">
                <p className="cfo-kpi-label">Total Shipment Cost</p>
                <p className="mt-1 text-[22px] font-bold tabular text-cfo-ink">{ngn(sim.totalCostNgn)}</p>
                <p className="text-[11px] text-cfo-muted">{(sim.totalKg / 1000).toFixed(1)} MT · {ngn(sim.costPerKgNgn)}/kg</p>
              </div>
            </div>

            {/* Cost build-up */}
            <div className="cfo-card overflow-hidden">
              <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Landed Cost Build-Up</h3></header>
              <table className="cfo-table">
                <tbody>
                  <Row label={`Raw material (${(sim.rawNeededKg / 1000).toFixed(1)} MT at AVCO)`} value={sim.rawCost} />
                  <Row label="Conversion cost (cleaning/grading pool)" value={sim.conversionCost} />
                  <Row label="Less: by-product NRV credit" value={-sim.wasteCredit} />
                  <Row label="Export logistics & handling (template)" value={sim.logisticsCost} />
                  <Row label="Ocean freight (USD → NGN)" value={sim.freightNgn} />
                  <Row label="Finance cost" value={sim.financeCost} />
                  <tr className="bg-cfo-surface-2 font-bold"><td className="px-4 py-2">Total landed cost</td><td className="cfo-num px-4 py-2">{ngn(sim.totalCostNgn)}</td></tr>
                  <tr><td className="px-4 py-2 text-cfo-muted">Unit cost</td><td className="cfo-num px-4 py-2">{ngn(sim.costPerKgNgn)} / kg</td></tr>
                  <tr className="bg-cfo-navy/5"><td className="px-4 py-2 font-semibold">Breakeven FOB USD/MT</td><td className="cfo-num px-4 py-2 font-bold">${sim.breakevenFobUsdPerMt.toFixed(2)}</td></tr>
                </tbody>
              </table>
            </div>

            <p className="text-[11px] text-cfo-muted">Model assumes tonnage is clean finished product at the stated yield; freight is quoted per container; finance cost is a percentage of landed subtotal. Use this to price a contract before committing to an PO.</p>
          </>
        )}
      </section>
    </div>
  );
}

function Row({ label, value }: { label: string; value: number }) {
  return (
    <tr>
      <td className="px-4 py-2 text-[12px]">{label}</td>
      <td className="cfo-num px-4 py-2 font-semibold">{value < 0 ? `(${ngn(Math.abs(value))})` : ngn(value)}</td>
    </tr>
  );
}
