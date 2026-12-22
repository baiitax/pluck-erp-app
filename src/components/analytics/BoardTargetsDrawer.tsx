'use client';

import { useEffect, useMemo, useState, useTransition } from 'react';
import { BsArrowCounterclockwise, BsCheck2, BsSliders } from 'react-icons/bs';

import SlideOverDrawer from '@/components/ui/SlideOverDrawer';
import { toast } from '@/components/ui/ToastViewport';
import {
  resetBoardKpiTargetDefaultAction,
  upsertBoardKpiTargetsBatchAction,
  type BoardTargetActionState,
} from '@/actions/board-targets-actions';

// ---------------------------------------------------------------------------
//  Wire shapes — serialised on the server page, never computed on the client
// ---------------------------------------------------------------------------

export interface BoardTargetFormRow {
  id?: string;
  metricKey: string;
  category: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'WORKING_CAPITAL' | 'GROUP_FINANCIAL';
  label: string;
  description: string;
  formulaHint: string;
  division: 'AGRO_EXPORT' | 'POULTRY_FARM' | 'CORPORATE_HQ' | null;
  direction: 'HIGHER_IS_BETTER' | 'LOWER_IS_BETTER' | 'TARGET_BAND';
  unit: 'PERCENT' | 'DAYS' | 'RATIO' | 'MONTHS' | 'USD' | 'NGN' | 'MT';
  targetValue: string;
  warningThreshold: string;
  criticalThreshold: string;
  bandUpperTarget: string;
  boardResolutionRef: string;
  notes: string;
  isActive: boolean;
  version: number;
  farmSiteId: string | null;
  fiscalYear: number | null;
}

export interface BoardTargetSiteOption { siteId: string; siteCode: string; siteName: string }

type Tab = 'AGRO_EXPORT' | 'POULTRY_FARM' | 'WORKING_CAPITAL';

const TABS: Array<{ id: Tab; label: string; hint: string }> = [
  { id: 'AGRO_EXPORT', label: 'Gum Arabic export', hint: 'Milling yield, FOB margin, container economics' },
  { id: 'POULTRY_FARM', label: 'Poultry farm', hint: 'Hen-day, crate margin, FCR, mortality, dressing yield' },
  { id: 'WORKING_CAPITAL', label: 'Working capital', hint: 'DSO, DIO, CCC, loss and price-spike limits' },
];

const UNIT_SUFFIX: Record<BoardTargetFormRow['unit'], string> = {
  PERCENT: '%', DAYS: 'days', RATIO: '×', MONTHS: 'mo', USD: 'USD', NGN: '₦', MT: 'MT',
};

const DIRECTION_HINT: Record<BoardTargetFormRow['direction'], string> = {
  HIGHER_IS_BETTER: 'Target ≥ warning ≥ critical',
  LOWER_IS_BETTER: 'Target ≤ warning ≤ critical',
  TARGET_BAND: 'Lower bound ≤ warning ≤ critical, with an upper band',
};

/**
 * Board KPI Targets governance drawer.
 *
 * A Director or CFO edits the thresholds the Board resolved on. Every save
 * carries a Board resolution reference (the memo authority), a version token
 * per row (a stale tab cannot overwrite a colleague's edit) and writes an
 * audit row with before + after images. A reset restores the seeded default
 * — it never deletes the record, so the governance trail keeps its identity.
 */
export default function BoardTargetsDrawer({
  open, onClose, rows, sites, fiscalYear,
}: {
  open: boolean;
  onClose: () => void;
  /** Live BoardKpiTarget rows, already resolved to the group scope. */
  rows: BoardTargetFormRow[];
  sites: BoardTargetSiteOption[];
  fiscalYear: number | null;
}) {
  const [tab, setTab] = useState<Tab>('AGRO_EXPORT');
  const [draft, setDraft] = useState<BoardTargetFormRow[]>(rows);
  const [resolutionRef, setResolutionRef] = useState('');
  const [siteOverride, setSiteOverride] = useState<string>('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  // Re-sync when the server sends fresh rows after a revalidate.
  useEffect(() => { setDraft(rows); setFieldErrors({}); }, [rows]);

  const tabRows = useMemo(
    () => draft.filter((r) => r.category === tab && (siteOverride ? r.farmSiteId === siteOverride : r.farmSiteId === null)),
    [draft, tab, siteOverride],
  );

  const dirtyRows = useMemo(() => {
    const byKey = new Map(rows.map((r) => [`${r.metricKey}|${r.farmSiteId ?? ''}|${r.fiscalYear ?? ''}`, r]));
    return tabRows.filter((r) => {
      const original = byKey.get(`${r.metricKey}|${r.farmSiteId ?? ''}|${r.fiscalYear ?? ''}`);
      if (!original) return true;
      return (
        original.targetValue !== r.targetValue ||
        original.warningThreshold !== r.warningThreshold ||
        original.criticalThreshold !== r.criticalThreshold ||
        original.bandUpperTarget !== r.bandUpperTarget ||
        original.notes !== r.notes ||
        original.isActive !== r.isActive
      );
    });
  }, [rows, tabRows]);

  const patch = (metricKey: string, patchValue: Partial<BoardTargetFormRow>) => {
    setDraft((prev) => prev.map((r) => (r.metricKey === metricKey && (r.farmSiteId ?? '') === (siteOverride || '') ? { ...r, ...patchValue } : r)));
    setFieldErrors((prev) => {
      const next = { ...prev };
      for (const k of Object.keys(next)) if (k.startsWith(`${metricKey}:`)) delete next[k];
      return next;
    });
  };

  const save = () => {
    if (dirtyRows.length === 0) {
      toast({ message: 'No changes to save.', tone: 'info' });
      return;
    }
    if (resolutionRef.trim().length < 3) {
      setFieldErrors({ boardResolutionRef: 'Enter the Board resolution or memo reference authorising this change.' });
      toast({ message: 'A Board resolution reference is required.', tone: 'error' });
      return;
    }
    startTransition(async () => {
      const payload = {
        scope: {
          tab,
          farmSiteId: siteOverride || null,
          fiscalYear,
        },
        boardResolutionRef: resolutionRef.trim(),
        rows: dirtyRows.map((r) => ({
          id: r.id,
          metricKey: r.metricKey,
          label: r.label,
          description: r.description,
          category: r.category,
          division: r.division,
          farmSiteId: r.farmSiteId,
          fiscalYear: r.fiscalYear,
          direction: r.direction,
          unit: r.unit,
          targetValue: r.targetValue,
          warningThreshold: r.warningThreshold,
          criticalThreshold: r.criticalThreshold,
          bandUpperTarget: r.bandUpperTarget || null,
          boardResolutionRef: resolutionRef.trim(),
          notes: r.notes || null,
          isActive: r.isActive,
          version: r.version,
        })),
      };
      const result: BoardTargetActionState = await upsertBoardKpiTargetsBatchAction(payload);
      applyResult(result);
    });
  };

  const resetRow = (row: BoardTargetFormRow) => {
    if (resolutionRef.trim().length < 3) {
      setFieldErrors({ boardResolutionRef: 'Enter the Board resolution reference before resetting a target.' });
      toast({ message: 'A Board resolution reference is required to reset.', tone: 'error' });
      return;
    }
    startTransition(async () => {
      const result = await resetBoardKpiTargetDefaultAction({
        metricKey: row.metricKey,
        division: row.division,
        farmSiteId: row.farmSiteId,
        fiscalYear: row.fiscalYear,
        boardResolutionRef: resolutionRef.trim(),
        version: row.version,
      });
      applyResult(result);
    });
  };

  const applyResult = (result: BoardTargetActionState) => {
    if (result.error) {
      setFieldErrors(result.fieldErrors ?? {});
      toast({ message: result.error, tone: 'error' });
      return;
    }
    setFieldErrors({});
    toast({ message: result.message ?? 'Saved.', tone: 'success' });
  };

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      title="Board KPI targets"
      subtitle="Governance · thresholds resolved from the Board resolution register"
      reference={fiscalYear ? `FY ${fiscalYear}` : 'All years'}
      width="2xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[11px] leading-5 text-cfo-muted">
            {dirtyRows.length === 0 ? 'No unsaved changes.' : `${dirtyRows.length} target${dirtyRows.length === 1 ? '' : 's'} changed.`}
            {' '}Every save writes a before/after audit row carrying the resolution reference.
          </p>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="min-h-9 rounded-lg border border-cfo-line px-3 text-[11.5px] font-semibold text-cfo-ink hover:bg-cfo-surface-2">
              Close
            </button>
            <button
              type="button"
              onClick={save}
              disabled={pending || dirtyRows.length === 0}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-cfo-navy px-3.5 text-[11.5px] font-bold text-white hover:bg-cfo-navy-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <BsCheck2 aria-hidden /> {pending ? 'Saving…' : 'Save targets'}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-5">
        <div role="note" className="rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2.5 text-[11.5px] leading-5 text-cfo-ink">
          Changing a threshold here changes how the two analytical dashboards classify every metric: a figure is <strong>On target</strong>, <strong>Watch</strong> or <strong>Breach</strong> against the numbers you set. Thresholds are validated in the metric’s own direction, and the seeded Board default can always be restored.
        </div>

        <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <label className="block">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">Board resolution / memo reference</span>
            <input
              type="text"
              value={resolutionRef}
              onChange={(e) => setResolutionRef(e.target.value)}
              placeholder="BRD-2026-Q4-01"
              aria-invalid={Boolean(fieldErrors.boardResolutionRef)}
              className="num mt-1 block w-full rounded-lg border border-cfo-line px-3 py-2 text-[12.5px] text-cfo-ink outline-none focus:border-cfo-green"
            />
            {fieldErrors.boardResolutionRef ? <span className="mt-1 block text-[11px] text-cfo-red">{fieldErrors.boardResolutionRef}</span> : null}
          </label>
          <label className="block">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">Apply to</span>
            <select
              value={siteOverride}
              onChange={(e) => setSiteOverride(e.target.value)}
              className="mt-1 block min-h-9 rounded-lg border border-cfo-line bg-white px-3 text-[12.5px] text-cfo-ink outline-none focus:border-cfo-green"
            >
              <option value="">Group default (all sites)</option>
              {sites.map((s) => (
                <option key={s.siteId} value={s.siteId}>{s.siteCode} · {s.siteName}</option>
              ))}
            </select>
          </label>
        </div>

        <div role="tablist" aria-label="Target category" className="flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={`rounded-lg border px-3 py-2 text-left transition-colors ${tab === t.id ? 'border-cfo-navy bg-cfo-navy text-white' : 'border-cfo-line bg-white text-cfo-ink hover:bg-cfo-surface-2'}`}
            >
              <span className="block text-[11.5px] font-bold">{t.label}</span>
              <span className={`mt-0.5 block text-[10px] ${tab === t.id ? 'text-white/70' : 'text-cfo-muted'}`}>{t.hint}</span>
            </button>
          ))}
        </div>

        {tabRows.length === 0 ? (
          <p className="rounded-lg border border-dashed border-cfo-line-2 px-4 py-6 text-center text-[12px] text-cfo-muted">
            No target rows in this category at this scope. Seed the Board defaults from the governance action first.
          </p>
        ) : (
          <div className="space-y-3">
            {tabRows.map((row, index) => {
              const idx = draft.findIndex((r) => r.metricKey === row.metricKey);
              const isDirty = dirtyRows.some((d) => d.metricKey === row.metricKey);
              const err = (field: string) => fieldErrors[`${idx}:${field}`] ?? fieldErrors[`${row.metricKey}:${field}`] ?? null;
              return (
                <article key={`${row.metricKey}-${row.farmSiteId ?? 'group'}`} className={`rounded-xl border p-3 ${isDirty ? 'border-cfo-orange/50 bg-cfo-orange-soft/40' : 'border-cfo-line bg-white'}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-bold text-cfo-ink">{row.label}</p>
                      <p className="num mt-0.5 text-[10px] font-semibold uppercase tracking-[0.08em] text-cfo-muted">{row.metricKey} · v{row.version}</p>
                      <p className="mt-1 text-[11px] leading-5 text-cfo-muted">{row.description}</p>
                      <p className="num mt-1 text-[10.5px] text-cfo-muted/80">{row.formulaHint}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => resetRow(row)}
                      disabled={pending}
                      className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-lg border border-cfo-line px-2.5 text-[11px] font-semibold text-cfo-muted hover:border-cfo-line-2 hover:bg-cfo-surface-2 hover:text-cfo-ink disabled:opacity-50"
                    >
                      <BsArrowCounterclockwise aria-hidden /> Board default
                    </button>
                  </div>

                  <p className="mt-2 text-[10.5px] font-medium text-cfo-muted">{DIRECTION_HINT[row.direction]} · unit {UNIT_SUFFIX[row.unit]}</p>

                  <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-5">
                    <NumberField label={`Target (${UNIT_SUFFIX[row.unit]})`} value={row.targetValue} onChange={(v) => patch(row.metricKey, { targetValue: v })} error={err('targetValue')} />
                    <NumberField label="Watch" value={row.warningThreshold} onChange={(v) => patch(row.metricKey, { warningThreshold: v })} error={err('warningThreshold')} />
                    <NumberField label="Critical" value={row.criticalThreshold} onChange={(v) => patch(row.metricKey, { criticalThreshold: v })} error={err('criticalThreshold')} />
                    {row.direction === 'TARGET_BAND' ? (
                      <NumberField label="Band upper" value={row.bandUpperTarget} onChange={(v) => patch(row.metricKey, { bandUpperTarget: v })} error={err('bandUpperTarget')} />
                    ) : <div aria-hidden className="hidden lg:block" />}
                    <NumberField label="Version" value={String(row.version)} readOnly onChange={() => {}} error={null} />
                  </div>

                  <label className="mt-2 flex items-center gap-2 text-[11px] text-cfo-muted">
                    <input
                      type="checkbox"
                      checked={row.isActive}
                      onChange={(e) => patch(row.metricKey, { isActive: e.target.checked })}
                      className="h-3.5 w-3.5 accent-cfo-green"
                    />
                    Active — an inactive target is excluded from the scorecard count
                  </label>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </SlideOverDrawer>
  );
}

function NumberField({
  label, value, onChange, error, readOnly = false,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  error: string | null;
  readOnly?: boolean;
}) {
  return (
    <label className="block min-w-0">
      <span className="block truncate text-[10px] font-bold uppercase tracking-[0.08em] text-cfo-muted">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={Boolean(error)}
        className={`num mt-1 block w-full rounded-lg border px-2.5 py-1.5 text-[12.5px] text-cfo-ink outline-none ${error ? 'border-cfo-red bg-cfo-red-soft' : 'border-cfo-line focus:border-cfo-green'} ${readOnly ? 'bg-cfo-surface-2 text-cfo-muted' : 'bg-white'}`}
      />
      {error ? <span className="mt-0.5 block text-[10px] leading-4 text-cfo-red">{error}</span> : null}
    </label>
  );
}

/** Small trigger button used inside the dashboard masthead. */
export function BoardTargetsTrigger({ onClick, breachCount }: { onClick: () => void; breachCount: number }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-cfo-line-2 bg-white px-3 text-[11.5px] font-bold text-cfo-ink hover:bg-cfo-surface-2 print:hidden"
    >
      <BsSliders size={12} aria-hidden />
      Board KPI targets
      {breachCount > 0 ? <span className="num ml-1 rounded-full bg-cfo-red px-1.5 py-0.5 text-[10px] font-bold text-white">{breachCount}</span> : null}
    </button>
  );
}
