'use client';

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import Pill from '@/components/ui/Pill';
import { toast } from '@/components/ui/ToastViewport';
import {
  activateTargetPlanAction,
  saveTargetDraftBatchAction,
  syncTargetsFromBudgetAction,
} from '@/actions/fpa-targets';

export interface TargetPlanSummary {
  id: string;
  planRef: string;
  name: string;
  fiscalYear: number;
  divisionScope: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ' | null;
  status: 'DRAFT' | 'PENDING_APPROVAL' | 'ACTIVE_APPROVED' | 'SUPERSEDED' | 'ARCHIVED';
  boardResolutionRef: string;
  linkedBudgetHeaderId: string | null;
  autoSyncFinancialTargets: boolean;
  approvedAt: string | null;
  isSelected?: boolean;
}

export interface TargetRowView {
  id: string;
  metricKey: string;
  category: string;
  label: string;
  description: string;
  division: string | null;
  direction: 'HIGHER_IS_BETTER' | 'LOWER_IS_BETTER' | 'TARGET_BAND';
  unit: string;
  targetValue: string;
  warningThreshold: string;
  criticalThreshold: string;
  bandUpperTarget: string;
  stretchTargetValue: string;
  scorecardWeight: string;
  ownerRole: string | null;
  isDerivedFromBudget: boolean;
  derivedFormulaKey: string | null;
  boardResolutionRef: string;
  notes: string;
  version: number;
  farmSiteId: string | null;
  impliedValue: string | null;
  impliedStatus: string | null;
  impliedDerivation: string | null;
}

interface SiteOption { id: string; siteCode: string; name: string }

const TABS: Array<{ id: string; label: string; hint: string }> = [
  { id: 'ALL', label: 'All metrics', hint: 'Every target on the plan' },
  { id: 'AGRO_EXPORT', label: 'Gum Arabic export', hint: 'Milling yield, FOB margin, container economics' },
  { id: 'POULTRY_FARM', label: 'Poultry farm', hint: 'Hen-day, crate margin, FCR, mortality, dressing yield' },
  { id: 'WORKING_CAPITAL', label: 'Working capital', hint: 'DSO, DIO, CCC, loss and price-spike limits' },
  { id: 'BUDGET', label: 'Budget-derived', hint: 'Targets derived from the linked budget' },
];

const BAND_COLOR: Record<string, string> = {
  ON_TARGET: 'bg-emerald-500',
  WATCH: 'bg-amber-500',
  BREACH: 'bg-rose-500',
  NO_DATA: 'bg-slate-300',
};

/**
 * The Executive Target-Setting workbench.
 *
 * Plan switcher + coherence banner + five tabs of editable KPI target rows
 * with a three-zone spectrum bar (critical → watch → target), Save Draft,
 * Sync-from-budget, Activate and a link to the mandate PDF. A Director/CFO can
 * edit; anything numeric that the row shows is the server's serialised value
 * (never computed here).
 */
export default function ExecutiveTargetsWorkbench({
  fiscalYear, plans, selected, rows, sites, canApprove, canEdit, impliedAvailable,
}: {
  fiscalYear: number;
  plans: TargetPlanSummary[];
  selected: TargetPlanSummary | null;
  rows: TargetRowView[];
  sites: SiteOption[];
  canApprove: boolean;
  canEdit: boolean;
  impliedAvailable: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [tab, setTab] = useState<string>('ALL');
  const [edits, setEdits] = useState<Record<string, Partial<TargetRowView>>>({});
  const [changeReason, setChangeReason] = useState('');
  const [siteFilter, setSiteFilter] = useState<string>('');

  const isDraft = selected?.status === 'DRAFT';
  const editable = isDraft && !!selected && canEdit;

  const merged = useMemo(
    () => rows.map((r) => ({ ...r, ...(edits[r.id] ?? {}) })),
    [rows, edits],
  );

  const filtered = useMemo(() => {
    if (tab === 'BUDGET') return merged.filter((r) => r.isDerivedFromBudget || r.impliedValue !== null);
    if (tab === 'ALL') return merged;
    return merged.filter((r) => r.category === tab);
  }, [merged, tab]);

  //  Coherence mismatches — a target that sits more than 1.5pp (margin) or
  //  2.0pp (yield) away from the budget-implied value.
  const mismatches = useMemo(() => {
    const out: TargetRowView[] = [];
    for (const r of merged) {
      if (r.impliedValue === null) continue;
      const target = Number(r.targetValue);
      const implied = Number(r.impliedValue);
      if (!Number.isFinite(target) || !Number.isFinite(implied)) continue;
      const tol = /YIELD/.test(r.metricKey) ? 2.0 : 1.5;
      if (Math.abs(target - implied) > tol) out.push(r);
    }
    return out;
  }, [merged]);

  const dirtyCount = Object.keys(edits).length;

  const patch = (id: string, field: keyof TargetRowView, value: string) => {
    setEdits((prev) => ({ ...prev, [id]: { ...(prev[id] ?? {}), [field]: value } }));
  };

  const saveDraft = () => {
    if (!selected) return;
    const changed = Object.keys(edits);
    if (changed.length === 0) {
      toast({ message: 'Nothing to save', detail: 'No target has been edited yet.', tone: 'info' });
      return;
    }
    startTransition(async () => {
      const payload = merged
        .filter((r) => changed.includes(r.id))
        .map((r) => ({
          id: r.id,
          targetValue: r.targetValue,
          warningThreshold: r.warningThreshold,
          criticalThreshold: r.criticalThreshold,
          bandUpperTarget: r.bandUpperTarget || null,
          stretchTargetValue: r.stretchTargetValue || null,
          scorecardWeight: r.scorecardWeight || null,
          ownerRole: (r.ownerRole ?? null) as TargetRowView['ownerRole'] & ('DIRECTOR' | 'CFO' | 'ACCOUNTANT' | 'HOD' | 'OPERATIONS_STAFF' | 'FARM_MANAGER' | 'HR_MANAGER' | null),
          version: r.version,
          changeReason: changeReason || undefined,
        }));
      const res = await saveTargetDraftBatchAction({ planId: selected.id, changeReason: changeReason || undefined, rows: payload });
      if (res.error) {
        toast({ message: 'Save failed', detail: res.error, tone: 'error' });
        return;
      }
      setEdits({});
      setChangeReason('');
      toast({ message: 'Draft saved', detail: res.message ?? 'Targets saved.', tone: 'success' });
      router.refresh();
    });
  };

  const syncFromBudget = () => {
    if (!selected) return;
    startTransition(async () => {
      const res = await syncTargetsFromBudgetAction(selected.id);
      if (res.error) { toast({ message: 'Sync failed', detail: res.error, tone: 'error' }); return; }
      toast({ message: 'Synced from budget', detail: res.message ?? 'Targets re-derived.', tone: 'success' });
      router.refresh();
    });
  };

  const activate = () => {
    if (!selected) return;
    startTransition(async () => {
      const res = await activateTargetPlanAction(selected.id);
      if (res.error) { toast({ message: 'Activation failed', detail: res.error, tone: 'error' }); return; }
      toast({ message: 'Plan activated', detail: res.message ?? 'Plan now governs the dashboards.', tone: 'success' });
      router.refresh();
    });
  };

  return (
    <div className="space-y-4">
      {/* Plan switcher + actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-cfo-line bg-cfo-surface px-4 py-3">
        <form method="get" className="flex flex-wrap items-center gap-2">
          <label className="text-[11px] font-semibold uppercase tracking-[0.08em] text-cfo-muted">Plan</label>
          <select
            name="planId"
            defaultValue={selected?.id ?? ''}
            className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[12px] font-semibold text-cfo-ink"
          >
            {plans.length === 0 && <option value="">No plans yet</option>}
            {plans.map((p) => (
              <option key={p.id} value={p.id}>
                {p.planRef} · FY{p.fiscalYear} · {p.status.replaceAll('_', ' ')}
              </option>
            ))}
          </select>
          <input type="hidden" name="year" value={fiscalYear} />
          <button type="submit" className="rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[11.5px] font-semibold text-cfo-ink hover:bg-cfo-surface-2">
            Load
          </button>
        </form>
        <div className="flex flex-wrap items-center gap-2">
          {isDraft && canEdit && (
            <button
              type="button"
              onClick={saveDraft}
              disabled={pending || dirtyCount === 0}
              className="rounded-lg bg-[#0C8838] px-3 py-1.5 text-[11.5px] font-bold text-white disabled:opacity-50"
            >
              {pending ? 'Saving…' : `Save Draft${dirtyCount > 0 ? ` (${dirtyCount})` : ''}`}
            </button>
          )}
          {canApprove && selected && (selected.status === 'DRAFT' || selected.status === 'PENDING_APPROVAL') && (
            <button
              type="button"
              onClick={activate}
              disabled={pending}
              className="rounded-lg bg-[#111C09] px-3 py-1.5 text-[11.5px] font-bold text-white disabled:opacity-50"
            >
              Activate
            </button>
          )}
          {selected && selected.linkedBudgetHeaderId && (
            <button
              type="button"
              onClick={syncFromBudget}
              disabled={pending}
              className="rounded-lg border border-cfo-line bg-white px-3 py-1.5 text-[11.5px] font-semibold text-cfo-ink hover:bg-cfo-surface-2 disabled:opacity-50"
            >
              Sync from budget
            </button>
          )}
          {selected && (
            <a
              href={`/api/pdf/executive-targets-mandate-pdf?planId=${selected.id}`}
              className="rounded-lg border border-cfo-line bg-white px-3 py-1.5 text-[11.5px] font-semibold text-cfo-ink hover:bg-cfo-surface-2"
            >
              Mandate PDF
            </a>
          )}
        </div>
      </div>

      {/* Selected plan header */}
      {selected && (
        <div className="flex flex-wrap items-center gap-2 px-1 text-[12px] text-cfo-muted">
          <span className="font-mono font-bold text-cfo-ink">{selected.planRef}</span>
          <span className="font-semibold text-cfo-ink">{selected.name}</span>
          <Pill status={selected.status} />
          {selected.divisionScope && <span className="rounded bg-cfo-surface-2 px-1.5 py-0.5 text-[10px] font-semibold text-cfo-muted">{selected.divisionScope.replaceAll('_', ' ')}</span>}
          <span className="text-[11px]">Resolution {selected.boardResolutionRef}</span>
          {selected.linkedBudgetHeaderId && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">Linked budget</span>}
        </div>
      )}

      {/* Coherence banner */}
      {mismatches.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-[12px] text-amber-900">
          <p className="font-bold">Target ↔ budget coherence: {mismatches.length} mismatch{mismatches.length === 1 ? '' : 'es'}</p>
          <p className="mt-1 text-[11.5px]">
            {mismatches.slice(0, 3).map((m) => `${m.label}: target ${m.targetValue} vs budget-implied ${m.impliedValue}`).join(' · ')}
            {mismatches.length > 3 ? ` · +${mismatches.length - 3} more` : ''}
          </p>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-cfo-line">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-t-lg px-3 py-2 text-[11.5px] font-semibold transition-colors ${tab === t.id ? 'bg-[#111C09] text-white' : 'text-cfo-muted hover:bg-cfo-surface-2'}`}
            title={t.hint}
          >
            {t.label}
          </button>
        ))}
        {sites.length > 0 && (
          <select
            value={siteFilter}
            onChange={(e) => setSiteFilter(e.target.value)}
            className="ml-auto mb-1 rounded-lg border border-cfo-line bg-white px-2 py-1 text-[11px] text-cfo-ink"
          >
            <option value="">All sites</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.siteCode} · {s.name}</option>)}
          </select>
        )}
      </div>

      {!selected && (
        <div className="rounded-xl border border-dashed border-cfo-line bg-cfo-surface p-8 text-center text-[12.5px] text-cfo-muted">
          No target plan exists yet. A Director/CFO can draft the baseline plan from this page.
        </div>
      )}

      {selected && (
        <div className="overflow-x-auto rounded-xl border border-cfo-line bg-cfo-surface print:overflow-visible">
          <table className="w-full">
            <thead>
              <tr className="border-b border-cfo-line bg-cfo-surface-2 text-left">
                {['Metric', 'Target', 'Watch', 'Critical', 'Stretch', 'Weight %', 'Owner', 'Budget-implied', 'Spectrum'].map((h) => (
                  <th key={h} className="px-3 py-2 text-[10px] font-bold uppercase tracking-[0.08em] text-cfo-muted">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cfo-line">
              {filtered.map((r) => {
                const target = Number(r.targetValue);
                const warning = Number(r.warningThreshold);
                const critical = Number(r.criticalThreshold);
                const min = Math.min(critical, target, warning);
                const max = Math.max(critical, target, warning);
                const span = max - min || 1;
                const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - min) / span) * 100))}%`;
                return (
                  <tr key={r.id}>
                    <td className="px-3 py-2 text-[11.5px]">
                      <p className="font-bold text-cfo-ink">{r.label}</p>
                      <p className="font-mono text-[10px] text-cfo-muted">{r.metricKey}</p>
                      {r.isDerivedFromBudget && <span className="mt-0.5 inline-block rounded bg-emerald-100 px-1.5 py-0.5 text-[9.5px] font-bold text-emerald-800">derived</span>}
                    </td>
                    <td className="px-3 py-2">
                      <NumCell value={r.targetValue} editable={editable} onChange={(v) => patch(r.id, 'targetValue', v)} aria={`${r.label} target`} />
                    </td>
                    <td className="px-3 py-2">
                      <NumCell value={r.warningThreshold} editable={editable} onChange={(v) => patch(r.id, 'warningThreshold', v)} aria={`${r.label} watch`} />
                    </td>
                    <td className="px-3 py-2">
                      <NumCell value={r.criticalThreshold} editable={editable} onChange={(v) => patch(r.id, 'criticalThreshold', v)} aria={`${r.label} critical`} />
                    </td>
                    <td className="px-3 py-2">
                      <NumCell value={r.stretchTargetValue} editable={editable} onChange={(v) => patch(r.id, 'stretchTargetValue', v)} aria={`${r.label} stretch`} />
                    </td>
                    <td className="px-3 py-2">
                      <NumCell value={r.scorecardWeight} editable={editable} onChange={(v) => patch(r.id, 'scorecardWeight', v)} aria={`${r.label} weight`} />
                    </td>
                    <td className="px-3 py-2 text-[11px] text-cfo-muted">{r.ownerRole ? r.ownerRole.replaceAll('_', ' ') : '—'}</td>
                    <td className="px-3 py-2 text-[11px]">
                      {r.impliedValue === null
                        ? <span className="text-cfo-muted">{impliedAvailable ? '—' : 'no budget'}</span>
                        : <span className="num font-semibold text-cfo-ink">{Number(r.impliedValue).toFixed(1)}</span>}
                    </td>
                    <td className="px-3 py-2">
                      <div className="relative h-2 w-24 overflow-hidden rounded-full bg-gradient-to-r from-rose-400 via-amber-400 to-emerald-500">
                        <span className="absolute top-0 h-2 w-0.5 bg-black" style={{ left: pos(warning) }} title="watch" />
                        <span className="absolute top-0 h-2 w-0.5 bg-black" style={{ left: pos(critical) }} title="critical" />
                        <span className={`absolute -top-0.5 h-3 w-3 rounded-full border-2 border-white ${BAND_COLOR.ON_TARGET}`} style={{ left: pos(target) }} title="target" />
                      </div>
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={9} className="px-4 py-8 text-center text-[12px] text-cfo-muted">No targets in this tab.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {isDraft && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-cfo-line bg-cfo-surface px-4 py-3">
          <label className="text-[11px] font-semibold uppercase tracking-[0.08em] text-cfo-muted">Change reason</label>
          <input
            type="text"
            value={changeReason}
            onChange={(e) => setChangeReason(e.target.value)}
            placeholder="Why are these targets changing?"
            className="min-w-[220px] flex-1 rounded-lg border border-cfo-line bg-white px-2.5 py-1.5 text-[12px] text-cfo-ink"
          />
          <span className="text-[11px] text-cfo-muted">{dirtyCount} edited</span>
        </div>
      )}
    </div>
  );
}

function NumCell({
  value, editable, onChange, aria,
}: {
  value: string;
  editable: boolean;
  onChange: (v: string) => void;
  aria: string;
}) {
  if (!editable) {
    return <span className="num text-[12px] font-semibold tabular-nums text-cfo-ink">{value === '' ? '—' : Number(value).toFixed(2)}</span>;
  }
  return (
    <input
      aria-label={aria}
      type="text"
      inputMode="decimal"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="num w-20 rounded-md border border-cfo-line bg-white px-1.5 py-1 text-right text-[12px] tabular-nums text-cfo-ink focus:border-[#0C8838] focus:outline-none"
    />
  );
}
