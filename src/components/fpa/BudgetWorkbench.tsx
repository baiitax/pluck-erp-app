'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import Pill from '@/components/ui/Pill';
import { toast } from '@/components/ui/ToastViewport';
import {
  approveBudgetVirementAction,
  approveEnterpriseBudgetAction,
  compileOperationalDriversToBudgetLinesAction,
  createReforecastFromActiveBudgetAction,
  evaluatePreSpendBudgetGuardAction,
  lockBudgetAction,
  prefillBudgetFromPriorYearActualsAction,
  rejectBudgetVirementAction,
  requestBudgetVirementAction,
  spreadAnnualAccountBudgetAction,
  submitBudgetForApprovalAction,
} from '@/actions/budgets';

export interface BudgetAccountOption { id: string; accountCode: string; name: string; accountType: string }
export interface BudgetPeriodOption { id: string; periodCode: string }

export interface BudgetLineView {
  id: string;
  glAccountId: string;
  glAccountCode: string;
  glAccountName: string;
  division: string;
  periodCode: string;
  budgetAmountNgn: string;
  virementNetNgn: string;
  revisedAmountNgn: string;
  spreadMethod: string;
  notes: string | null;
}

export interface BudgetDriverView {
  id: string;
  driverKey: string;
  label: string;
  unit: string;
  division: string;
  driverQuantity: string;
  rateNgn: string;
  glAccountCode: string | null;
}

export interface BudgetDriverRule { driverKey: string; label: string; glAccountCode: string; division: string }

export interface BudgetVarianceRow {
  glAccountCode: string;
  glAccountName: string;
  division: string;
  budgetNgn: string;
  actualNgn: string;
  encumbranceNgn: string;
  availableNgn: string;
  utilizationPct: string | null;
  varianceNgn: string;
  status: string;
}

export interface BudgetVirementView {
  id: string;
  virementRef: string;
  fromGl: string;
  toGl: string;
  fromDivision: string;
  toDivision: string;
  amountNgn: string;
  reason: string;
  status: string;
  requestedBy: string;
}

export interface BudgetOverrideView {
  id: string;
  glAccountCode: string;
  guardStatus: string;
  enforcementMode: string;
  requestedAmountNgn: string;
  availableBudgetNgn: string;
  utilizationPct: string | null;
  overrideGranted: boolean;
  reason: string | null;
  createdAt: string;
}

export interface ImpliedTargetView { metricKey: string; value: string | null; status: string; derivation: string; unit: string; direction: string }

type Tab = 'LINES' | 'DRIVERS' | 'VARIANCE' | 'VIREMENTS' | 'PRESPEND';

const TABS: Array<{ id: Tab; label: string }> = [
  { id: 'LINES', label: '1 · Lines' },
  { id: 'DRIVERS', label: '2 · Drivers' },
  { id: 'VARIANCE', label: '3 · Variance' },
  { id: 'VIREMENTS', label: '4 · Virements' },
  { id: 'PRESPEND', label: '5 · Pre-spend' },
];

const ngn = (v: string) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n < 0 ? '−' : ''}₦${Math.abs(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/**
 * The five-tab budget workbench.
 *
 * Every number is the server's serialised value — this component never
 * computes a financial figure. Actions are fired through the server actions
 * and the page is refreshed via `router.refresh()`.
 */
export default function BudgetWorkbench({
  budgetHeaderId, budgetCode, fiscalYear, enforcementMode, watchUtilizationPct, status,
  canApprove, canDraft, accounts, periods, lines, drivers, driverRules, varianceRows, varianceTotals,
  virements, overrides, impliedTargets,
}: {
  budgetHeaderId: string;
  budgetCode: string;
  fiscalYear: number;
  enforcementMode: string;
  watchUtilizationPct: string;
  status: string;
  canApprove: boolean;
  canDraft: boolean;
  accounts: BudgetAccountOption[];
  periods: BudgetPeriodOption[];
  lines: BudgetLineView[];
  drivers: BudgetDriverView[];
  driverRules: BudgetDriverRule[];
  varianceRows: BudgetVarianceRow[];
  varianceTotals: { budgetNgn: string; actualNgn: string; encumbranceNgn: string; availableNgn: string; utilizationPct: string | null };
  virements: BudgetVirementView[];
  overrides: BudgetOverrideView[];
  impliedTargets: ImpliedTargetView[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [tab, setTab] = useState<Tab>('LINES');

  //  Spread form state
  const [spreadGl, setSpreadGl] = useState(accounts[0]?.id ?? '');
  const [spreadDivision, setSpreadDivision] = useState<'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ'>('CORPORATE_HQ');
  const [spreadAmount, setSpreadAmount] = useState('');
  const [spreadMethod, setSpreadMethod] = useState('EVEN_12');

  //  Virement form state
  const [vFromGl, setVFromGl] = useState('');
  const [vToGl, setVToGl] = useState('');
  const [vFromDiv, setVFromDiv] = useState<'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ'>('CORPORATE_HQ');
  const [vToDiv, setVToDiv] = useState<'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ'>('CORPORATE_HQ');
  const [vAmount, setVAmount] = useState('');
  const [vReason, setVReason] = useState('');

  //  Guard check state
  const [gGl, setGGl] = useState('');
  const [gPeriod, setGPeriod] = useState(periods[0]?.id ?? '');
  const [gDivision, setGDivision] = useState<'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ'>('CORPORATE_HQ');
  const [gAmount, setGAmount] = useState('');
  const [gOverride, setGOverride] = useState(false);
  const [guardOut, setGuardOut] = useState<{ status: string; allow: boolean; message: string } | null>(null);

  //  Driver add form
  const [dKey, setDKey] = useState(driverRules[0]?.driverKey ?? '');
  const [dQty, setDQty] = useState('');
  const [dRate, setDRate] = useState('');
  const [dDiv, setDDiv] = useState<'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ'>('AGRO_EXPORT');

  const run = (fn: () => Promise<{ error?: string; message?: string }>) => {
    startTransition(async () => {
      const res = await fn();
      if (res.error) { toast({ message: 'Action failed', detail: res.error, tone: 'error' }); return; }
      toast({ message: 'Done', detail: res.message ?? 'Saved.', tone: 'success' });
      router.refresh();
    });
  };

  const linesByAccount = useMemo(() => {
    const map = new Map<string, BudgetLineView[]>();
    for (const l of lines) {
      const key = `${l.glAccountCode}|${l.division}`;
      map.set(key, [...(map.get(key) ?? []), l]);
    }
    return map;
  }, [lines]);

  const lineGroups = [...linesByAccount.entries()].slice(0, 60);

  return (
    <div className="space-y-4">
      {/* Action bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3">
        {canDraft && (
          <>
            <button type="button" disabled={pending} onClick={() => run(() => prefillBudgetFromPriorYearActualsAction(budgetHeaderId))} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Prefill from FY{fiscalYear - 1}</button>
            <button type="button" disabled={pending} onClick={() => run(() => submitBudgetForApprovalAction(budgetHeaderId))} className="rounded-lg bg-[#111C09] px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50">Submit for approval</button>
          </>
        )}
        {canApprove && (
          <>
            {(status === 'DRAFT' || status === 'PENDING_APPROVAL') && (
              <button type="button" disabled={pending} onClick={() => run(() => approveEnterpriseBudgetAction(budgetHeaderId))} className="rounded-lg bg-[#0C8838] px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50">Approve budget</button>
            )}
            {status === 'ACTIVE_APPROVED' && (
              <>
                <button type="button" disabled={pending} onClick={() => run(() => lockBudgetAction(budgetHeaderId))} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Lock</button>
                <button type="button" disabled={pending} onClick={() => run(() => createReforecastFromActiveBudgetAction(budgetHeaderId))} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Create reforecast</button>
              </>
            )}
          </>
        )}
        <span className="ml-auto text-[11px] text-slate-500">{lines.length} lines · {drivers.length} drivers · {virements.length} virements</span>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-t-lg px-3 py-2 text-[11.5px] font-semibold transition-colors ${tab === t.id ? 'bg-[#111C09] text-white' : 'text-slate-600 hover:bg-slate-100'}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1 — LINES */}
      {tab === 'LINES' && (
        <div className="space-y-4">
          {canDraft && (
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Spread annual account budget</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                <select value={spreadGl} onChange={(e) => setSpreadGl(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                  {accounts.map((a) => <option key={a.id} value={a.id}>{a.accountCode} · {a.name}</option>)}
                </select>
                <select value={spreadDivision} onChange={(e) => setSpreadDivision(e.target.value as typeof spreadDivision)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                  <option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option><option value="CORPORATE_HQ">Corporate HQ</option>
                </select>
                <input value={spreadAmount} onChange={(e) => setSpreadAmount(e.target.value)} placeholder="Annual ₦" className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]" />
                <select value={spreadMethod} onChange={(e) => setSpreadMethod(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                  <option value="EVEN_12">Even 12</option><option value="GUM_SEASONAL_CURVE">Gum seasonal</option><option value="FRONT_LOADED">Front-loaded</option><option value="BACK_LOADED">Back-loaded</option>
                </select>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run(() => spreadAnnualAccountBudgetAction({ budgetHeaderId, glAccountId: spreadGl, division: spreadDivision, annualAmountNgn: spreadAmount, method: spreadMethod as never }))}
                  className="rounded-md bg-[#0C8838] px-2 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
                >
                  Spread
                </button>
              </div>
            </div>
          )}
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                  {['Account', 'Division', 'Period', 'Original', 'Virement', 'Revised', 'Method'].map((h) => (
                    <th key={h} className={`px-3 py-2 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500 ${['Original', 'Virement', 'Revised'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lineGroups.map(([key, group]) =>
                  group.map((l, i) => (
                    <tr key={l.id}>
                      {i === 0 && (
                        <>
                          <td rowSpan={group.length} className="align-top px-3 py-2 text-[11.5px]"><span className="font-mono text-[10px] text-slate-500">{l.glAccountCode}</span> · {l.glAccountName}</td>
                          <td rowSpan={group.length} className="align-top px-3 py-2 text-[11px] text-slate-500">{l.division.replaceAll('_', ' ')}</td>
                        </>
                      )}
                      <td className="px-3 py-1.5 text-[11px] tabular-nums text-slate-500">{l.periodCode}</td>
                      <td className="num px-3 py-1.5 text-right text-[11.5px] tabular-nums text-slate-700">{ngn(l.budgetAmountNgn)}</td>
                      <td className={`num px-3 py-1.5 text-right text-[11.5px] tabular-nums ${Number(l.virementNetNgn) === 0 ? 'text-slate-400' : Number(l.virementNetNgn) > 0 ? 'text-emerald-700' : 'text-rose-700'}`}>{ngn(l.virementNetNgn)}</td>
                      <td className="num px-3 py-1.5 text-right text-[11.5px] font-semibold tabular-nums text-[#2C4418]">{ngn(l.revisedAmountNgn)}</td>
                      <td className="px-3 py-1.5 text-[10.5px] text-slate-500">{l.spreadMethod}</td>
                    </tr>
                  )),
                )}
                {lines.length === 0 && (
                  <tr><td colSpan={7} className="px-4 py-8 text-center text-[12px] text-slate-400">No budget lines yet. Spread an annual amount above or compile from drivers.</td></tr>
                )}
              </tbody>
            </table>
          </div>
          {linesByAccount.size > 60 && <p className="text-[11px] text-slate-400">Showing the first 60 account/division groups of {linesByAccount.size}.</p>}
        </div>
      )}

      {/* TAB 2 — DRIVERS */}
      {tab === 'DRIVERS' && (
        <div className="space-y-4">
          {canDraft && (
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Compile operational drivers → budget lines</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                <select value={dKey} onChange={(e) => setDKey(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                  {driverRules.map((r) => <option key={r.driverKey} value={r.driverKey}>{r.label}</option>)}
                </select>
                <input value={dQty} onChange={(e) => setDQty(e.target.value)} placeholder="Quantity" className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]" />
                <input value={dRate} onChange={(e) => setDRate(e.target.value)} placeholder="Rate ₦" className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]" />
                <select value={dDiv} onChange={(e) => setDDiv(e.target.value as typeof dDiv)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                  <option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option><option value="CORPORATE_HQ">Corporate HQ</option>
                </select>
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => run(() => compileOperationalDriversToBudgetLinesAction({ budgetHeaderId, drivers: [{ driverKey: dKey, driverQuantity: dQty, rateNgn: dRate, division: dDiv }] }))}
                  className="rounded-md bg-[#0C8838] px-2 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
                >
                  Compile
                </button>
              </div>
            </div>
          )}
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                  {['Driver', 'Division', 'Quantity', 'Rate (₦)', 'Compiled (₦)', 'GL'].map((h) => (
                    <th key={h} className={`px-3 py-2 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500 ${['Quantity', 'Rate (₦)', 'Compiled (₦)'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {drivers.map((d) => {
                  const compiled = Number(d.driverQuantity) * Number(d.rateNgn);
                  return (
                    <tr key={d.id}>
                      <td className="px-3 py-2 text-[11.5px] font-semibold text-[#111C09]">{d.label}<span className="ml-1 font-mono text-[10px] text-slate-400">{d.driverKey}</span></td>
                      <td className="px-3 py-2 text-[11px] text-slate-500">{d.division.replaceAll('_', ' ')}</td>
                      <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums">{d.driverQuantity}</td>
                      <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums">{ngn(d.rateNgn)}</td>
                      <td className="num px-3 py-2 text-right text-[11.5px] font-semibold tabular-nums text-[#2C4418]">{ngn(String(compiled))}</td>
                      <td className="px-3 py-2 text-[11px] text-slate-500">{d.glAccountCode ?? '—'}</td>
                    </tr>
                  );
                })}
                {drivers.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-[12px] text-slate-400">No operational drivers yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3 — VARIANCE */}
      {tab === 'VARIANCE' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              { label: 'Budget', value: ngn(varianceTotals.budgetNgn), tone: 'text-[#111C09]' },
              { label: 'Actual', value: ngn(varianceTotals.actualNgn), tone: 'text-[#111C09]' },
              { label: 'Encumbered', value: ngn(varianceTotals.encumbranceNgn), tone: 'text-amber-700' },
              { label: 'Available', value: ngn(varianceTotals.availableNgn), tone: Number(varianceTotals.availableNgn) < 0 ? 'text-rose-700' : 'text-emerald-700' },
              { label: 'Utilisation', value: varianceTotals.utilizationPct === null ? '—' : `${varianceTotals.utilizationPct}%`, tone: 'text-[#111C09]' },
            ].map((m) => (
              <div key={m.label} className="rounded-xl border border-slate-200 bg-white p-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">{m.label}</p>
                <p className={`num mt-1 text-[14px] font-bold tabular-nums ${m.tone}`}>{m.value}</p>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                  {['Account', 'Division', 'Budget', 'Actual', 'Encumbered', 'Available', 'Util %', 'Status'].map((h) => (
                    <th key={h} className={`px-3 py-2 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500 ${['Budget', 'Actual', 'Encumbered', 'Available', 'Util %'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {varianceRows.map((r) => (
                  <tr key={`${r.glAccountCode}-${r.division}`}>
                    <td className="px-3 py-2 text-[11.5px]"><span className="font-mono text-[10px] text-slate-500">{r.glAccountCode}</span> · {r.glAccountName}</td>
                    <td className="px-3 py-2 text-[11px] text-slate-500">{r.division.replaceAll('_', ' ')}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums">{ngn(r.budgetNgn)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums">{ngn(r.actualNgn)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums">{ngn(r.encumbranceNgn)}</td>
                    <td className={`num px-3 py-2 text-right text-[11.5px] tabular-nums ${Number(r.availableNgn) < 0 ? 'text-rose-700' : 'text-[#2C4418]'}`}>{ngn(r.availableNgn)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums">{r.utilizationPct === null ? '—' : `${r.utilizationPct}%`}</td>
                    <td className="px-3 py-2"><Pill status={r.status} /></td>
                  </tr>
                ))}
                {varianceRows.length === 0 && <tr><td colSpan={8} className="px-4 py-8 text-center text-[12px] text-slate-400">No budget variance to show — no lines exist yet.</td></tr>}
              </tbody>
            </table>
          </div>
          {impliedTargets.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-3">
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Budget-implied executive targets</h3>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {impliedTargets.map((t) => (
                  <div key={t.metricKey} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-1.5">
                    <span className="text-[11px] text-slate-600">{t.metricKey}</span>
                    <span className="num text-[11.5px] font-semibold text-[#2C4418]">{t.value === null ? '—' : `${Number(t.value).toFixed(2)}${t.unit === 'PERCENT' ? '%' : ''}`}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4 — VIREMENTS */}
      {tab === 'VIREMENTS' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <h3 className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Request a virement (VIR-YYMM-XXX)</h3>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
              <select value={vFromGl} onChange={(e) => setVFromGl(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                <option value="">From GL…</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.accountCode} · {a.name}</option>)}
              </select>
              <select value={vFromDiv} onChange={(e) => setVFromDiv(e.target.value as typeof vFromDiv)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                <option value="AGRO_EXPORT">From Agro</option><option value="POULTRY_FARM">From Poultry</option><option value="CORPORATE_HQ">From HQ</option>
              </select>
              <select value={vToGl} onChange={(e) => setVToGl(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                <option value="">To GL…</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.accountCode} · {a.name}</option>)}
              </select>
              <select value={vToDiv} onChange={(e) => setVToDiv(e.target.value as typeof vToDiv)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                <option value="AGRO_EXPORT">To Agro</option><option value="POULTRY_FARM">To Poultry</option><option value="CORPORATE_HQ">To HQ</option>
              </select>
              <input value={vAmount} onChange={(e) => setVAmount(e.target.value)} placeholder="Amount ₦" className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]" />
              <input value={vReason} onChange={(e) => setVReason(e.target.value)} placeholder="Reason" className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]" />
            </div>
            <button
              type="button"
              disabled={pending || !vFromGl || !vToGl}
              onClick={() => run(() => requestBudgetVirementAction({ budgetHeaderId, fromGlAccountId: vFromGl, toGlAccountId: vToGl, fromDivision: vFromDiv, toDivision: vToDiv, amountNgn: vAmount, reason: vReason }))}
              className="mt-2 rounded-md bg-[#0C8838] px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
            >
              Request virement
            </button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                  {['Reference', 'From', 'To', 'Amount', 'Reason', 'Status', ''].map((h) => (
                    <th key={h} className={`px-3 py-2 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500 ${h === 'Amount' ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {virements.map((v) => (
                  <tr key={v.id}>
                    <td className="px-3 py-2 font-mono text-[11px] font-bold text-[#2C4418]">{v.virementRef}</td>
                    <td className="px-3 py-2 text-[11px] text-slate-600">{v.fromGl}<span className="block text-[10px] text-slate-400">{v.fromDivision.replaceAll('_', ' ')}</span></td>
                    <td className="px-3 py-2 text-[11px] text-slate-600">{v.toGl}<span className="block text-[10px] text-slate-400">{v.toDivision.replaceAll('_', ' ')}</span></td>
                    <td className="num px-3 py-2 text-right text-[11.5px] font-semibold tabular-nums">{ngn(v.amountNgn)}</td>
                    <td className="max-w-[240px] px-3 py-2 text-[11px] text-slate-500">{v.reason}</td>
                    <td className="px-3 py-2"><Pill status={v.status} /></td>
                    <td className="px-3 py-2 text-right">
                      {canApprove && v.status === 'PENDING' && (
                        <div className="flex justify-end gap-1.5">
                          <button type="button" disabled={pending} onClick={() => run(() => approveBudgetVirementAction(v.id))} className="rounded-md bg-[#0C8838] px-2 py-1 text-[10.5px] font-bold text-white disabled:opacity-50">Approve</button>
                          <button type="button" disabled={pending} onClick={() => run(() => rejectBudgetVirementAction(v.id, 'Rejected from the workbench'))} className="rounded-md border border-slate-200 px-2 py-1 text-[10.5px] font-semibold text-slate-600 disabled:opacity-50">Reject</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {virements.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-[12px] text-slate-400">No virements yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5 — PRE-SPEND */}
      {tab === 'PRESPEND' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-3">
            <h3 className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-[#2C4418]">Evaluate a pre-spend request</h3>
            <p className="mb-2 text-[11px] text-slate-500">Enforcement: {enforcementMode.replaceAll('_', ' ')} · watch threshold {watchUtilizationPct}%</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <select value={gGl} onChange={(e) => setGGl(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                <option value="">GL account…</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.accountCode} · {a.name}</option>)}
              </select>
              <select value={gPeriod} onChange={(e) => setGPeriod(e.target.value)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                {periods.map((p) => <option key={p.id} value={p.id}>{p.periodCode}</option>)}
              </select>
              <select value={gDivision} onChange={(e) => setGDivision(e.target.value as typeof gDivision)} className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]">
                <option value="AGRO_EXPORT">Agro Export</option><option value="POULTRY_FARM">Poultry Farm</option><option value="CORPORATE_HQ">Corporate HQ</option>
              </select>
              <input value={gAmount} onChange={(e) => setGAmount(e.target.value)} placeholder="Request ₦" className="rounded-md border border-slate-200 px-2 py-1.5 text-[11px]" />
              <label className="flex items-center gap-1.5 text-[11px] text-slate-600">
                <input type="checkbox" checked={gOverride} onChange={(e) => setGOverride(e.target.checked)} /> CFO override
              </label>
            </div>
            <button
              type="button"
              disabled={pending || !gGl}
              onClick={() => {
                startTransition(async () => {
                  const res = await evaluatePreSpendBudgetGuardAction({ glAccountId: gGl, fiscalPeriodId: gPeriod, division: gDivision, requestedAmountNgn: gAmount, sourceType: 'WORKBENCH_PREVIEW', cfoOverrideGranted: gOverride });
                  if (res.error) { toast({ message: 'Guard error', detail: res.error, tone: 'error' }); return; }
                  if (res.guard) setGuardOut({ status: res.guard.status, allow: res.guard.allow, message: res.guard.message });
                  router.refresh();
                });
              }}
              className="mt-2 rounded-md bg-[#0C8838] px-3 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
            >
              Evaluate
            </button>
            {guardOut && (
              <div className={`mt-3 rounded-lg border px-3 py-2 text-[11.5px] ${guardOut.allow ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-rose-200 bg-rose-50 text-rose-900'}`}>
                <p className="font-bold">{guardOut.status} · {guardOut.allow ? 'allowed' : 'blocked'}</p>
                <p className="mt-0.5">{guardOut.message}</p>
              </div>
            )}
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white print:overflow-visible">
            <table className="w-full">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F5F7F4]">
                  {['GL', 'Guard', 'Mode', 'Requested', 'Available', 'Util %', 'Override', 'Reason', 'When'].map((h) => (
                    <th key={h} className={`px-3 py-2 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-500 ${['Requested', 'Available', 'Util %'].includes(h) ? 'text-right' : 'text-left'}`}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overrides.map((o) => (
                  <tr key={o.id}>
                    <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{o.glAccountCode}</td>
                    <td className="px-3 py-2"><span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${o.guardStatus === 'BLOCK' ? 'bg-rose-100 text-rose-700' : o.guardStatus === 'WARN' ? 'bg-amber-100 text-amber-800' : o.guardStatus === 'WATCH' ? 'bg-amber-50 text-amber-700' : 'bg-slate-100 text-slate-600'}`}>{o.guardStatus}</span></td>
                    <td className="px-3 py-2 text-[10.5px] text-slate-500">{o.enforcementMode.replaceAll('_', ' ')}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums">{ngn(o.requestedAmountNgn)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums">{ngn(o.availableBudgetNgn)}</td>
                    <td className="num px-3 py-2 text-right text-[11.5px] tabular-nums">{o.utilizationPct === null ? '—' : `${o.utilizationPct}%`}</td>
                    <td className="px-3 py-2 text-[10.5px] text-slate-600">{o.overrideGranted ? 'granted' : '—'}</td>
                    <td className="max-w-[220px] px-3 py-2 text-[11px] text-slate-500">{o.reason ?? '—'}</td>
                    <td className="px-3 py-2 text-[10.5px] tabular-nums text-slate-400">{o.createdAt.slice(0, 16).replace('T', ' ')}</td>
                  </tr>
                ))}
                {overrides.length === 0 && <tr><td colSpan={9} className="px-4 py-8 text-center text-[12px] text-slate-400">No guard decisions logged yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
