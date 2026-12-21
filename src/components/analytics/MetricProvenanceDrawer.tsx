'use client';

import { BsArrowUpRight, BsCheck2Circle, BsExclamationTriangle } from 'react-icons/bs';

import SlideOverDrawer from '@/components/ui/SlideOverDrawer';
import type { MetricProvenance, TargetEvaluationDto } from '@/services/analytics/types';

const statusTone: Record<string, { label: string; className: string }> = {
  ON_TARGET: { label: 'On target', className: 'cfo-pill cfo-pill-green' },
  WATCH: { label: 'Watch', className: 'cfo-pill cfo-pill-orange' },
  BREACH: { label: 'Breach', className: 'cfo-pill cfo-pill-red' },
  NO_DATA: { label: 'No data', className: 'cfo-pill cfo-pill-slate' },
};

export function TargetBadge({ target, size = 'sm' }: { target: TargetEvaluationDto; size?: 'sm' | 'md' }) {
  const tone = statusTone[target.status] ?? statusTone.NO_DATA!;
  return (
    <span className={`${tone.className} ${size === 'md' ? 'px-2.5 py-1 text-[11px]' : 'px-2 py-0.5 text-[10px]'} font-bold uppercase tracking-[0.06em]`}>
      {tone.label}
      {target.favorableDelta ? <span className="ml-1.5 num normal-case tracking-normal opacity-80">{target.favorableDelta}</span> : null}
    </span>
  );
}

/** Small target bar under a KPI: where the actual sits against the Board band. */
export function TargetBar({ target }: { target: TargetEvaluationDto }) {
  if (target.actual === null || target.targetValue === null) return null;
  const actual = Number(target.actual);
  const tgt = Number(target.targetValue);
  const warn = target.warningThreshold !== null ? Number(target.warningThreshold) : null;
  const crit = target.criticalThreshold !== null ? Number(target.criticalThreshold) : null;
  const values = [actual, tgt, warn, crit].filter((v): v is number => v !== null && Number.isFinite(v));
  if (values.length === 0) return null;
  const lo = Math.min(...values, 0);
  const hi = Math.max(...values);
  const span = hi - lo || 1;
  const pos = (v: number) => `${((v - lo) / span) * 100}%`;
  const tone = target.status === 'ON_TARGET' ? 'bg-cfo-green' : target.status === 'WATCH' ? 'bg-cfo-orange' : target.status === 'BREACH' ? 'bg-cfo-red' : 'bg-cfo-muted';
  return (
    <div className="mt-2" aria-hidden>
      <div className="relative h-1.5 rounded-full bg-cfo-surface-2">
        {crit !== null ? <span className="absolute top-0 h-1.5 w-px bg-cfo-line-2" style={{ left: pos(crit) }} /> : null}
        {warn !== null ? <span className="absolute top-0 h-1.5 w-px bg-cfo-line-2" style={{ left: pos(warn) }} /> : null}
        <span className="absolute top-0 h-1.5 w-px bg-cfo-ink/40" style={{ left: pos(tgt) }} />
        <span className={`absolute -top-0.5 h-2.5 w-2.5 -translate-x-1/2 rounded-full ring-2 ring-white ${tone}`} style={{ left: pos(actual) }} />
      </div>
    </div>
  );
}

/** The audit-trail drawer: formula, inputs, divisional split, journal lines. */
export default function MetricProvenanceDrawer({
  provenance, open, onClose,
}: {
  provenance: MetricProvenance | null;
  open: boolean;
  onClose: () => void;
}) {
  if (!provenance) return null;
  const p = provenance;
  const tone = statusTone[p.target.status] ?? statusTone.NO_DATA!;
  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      title={p.label}
      subtitle={`Provenance · ${p.unitLabel} · ${p.family.replaceAll('_', ' ').toLowerCase()}`}
      reference={p.target.boardResolutionRef ?? undefined}
      width="xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] leading-5 text-cfo-muted">
            {p.target.boardResolutionRef ? <>Board resolution <span className="font-semibold text-cfo-ink">{p.target.boardResolutionRef}</span></> : 'No Board resolution linked'}
          </p>
          <a href={p.drillHref} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-cfo-navy px-3 text-[11.5px] font-bold text-white hover:bg-cfo-navy-2 print:hidden">
            Open ledger drill-down <BsArrowUpRight aria-hidden />
          </a>
        </div>
      }
    >
      <div className="space-y-5">
        <section>
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">Formula</p>
          <p className="num mt-1.5 rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2 text-[12.5px] leading-6 text-cfo-ink">{p.formula}</p>
          <p className="mt-2 text-[12px] leading-6 text-cfo-muted">{p.note}</p>
        </section>

        {(p.numerator || p.denominator) && (
          <section className="grid gap-3 sm:grid-cols-2">
            {p.numerator ? (
              <div className="rounded-lg border border-cfo-line bg-white p-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">Numerator</p>
                <p className="mt-1 text-[11.5px] text-cfo-muted">{p.numerator.label}</p>
                <p className="num mt-1 text-base font-bold text-cfo-ink">{p.numerator.value}</p>
              </div>
            ) : null}
            {p.denominator ? (
              <div className="rounded-lg border border-cfo-line bg-white p-3">
                <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">Denominator</p>
                <p className="mt-1 text-[11.5px] text-cfo-muted">{p.denominator.label}</p>
                <p className="num mt-1 text-base font-bold text-cfo-ink">{p.denominator.value}</p>
              </div>
            ) : null}
          </section>
        )}

        <section>
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">Board target scorecard</p>
          <div className="mt-2 rounded-lg border border-cfo-line bg-white p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={`${tone.className} px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.06em]`}>{tone.label}</span>
              <span className="num text-[11.5px] text-cfo-muted">
                {p.target.actual !== null ? p.target.actual : '—'} vs target {p.target.targetValue ?? '—'}
              </span>
            </div>
            <TargetBar target={p.target} />
            <dl className="mt-3 grid grid-cols-2 gap-2 text-[11.5px] sm:grid-cols-4">
              <div><dt className="text-cfo-muted">Target</dt><dd className="num font-semibold">{p.target.targetValue ?? '—'}</dd></div>
              <div><dt className="text-cfo-muted">Watch</dt><dd className="num font-semibold">{p.target.warningThreshold ?? '—'}</dd></div>
              <div><dt className="text-cfo-muted">Critical</dt><dd className="num font-semibold">{p.target.criticalThreshold ?? '—'}</dd></div>
              <div><dt className="text-cfo-muted">Attainment</dt><dd className="num font-semibold">{p.target.attainmentPct ?? '—'}</dd></div>
            </dl>
          </div>
        </section>

        <section>
          <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">Divisional attribution</p>
          <table className="cfo-table mt-2 w-full">
            <thead>
              <tr><th className="text-left">Division</th><th className="text-right">Value</th><th className="text-right">Share</th></tr>
            </thead>
            <tbody>
              {p.divisions.map((d) => (
                <tr key={d.division}>
                  <td>{d.label}</td>
                  <td className="num text-right font-semibold">{d.value}</td>
                  <td className="num text-right">{d.sharePct ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        {p.sites.length > 0 && (
          <section>
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">Farm-site attribution</p>
            <table className="cfo-table mt-2 w-full">
              <thead><tr><th className="text-left">Site</th><th className="text-right">Value</th><th className="text-right">Target</th></tr></thead>
              <tbody>
                {p.sites.map((s) => (
                  <tr key={s.siteCode}>
                    <td>{s.siteCode} <span className="text-cfo-muted">· {s.siteName}</span></td>
                    <td className="num text-right font-semibold">{s.value}</td>
                    <td className="num text-right">{s.targetValue ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {p.statementTracePct !== null && (
          <section className="flex items-center gap-2 rounded-lg border border-cfo-line bg-cfo-surface-2 px-3 py-2 text-[11.5px] text-cfo-ink">
            {p.statementTracePct ? <BsCheck2Circle className="shrink-0 text-cfo-green" aria-hidden /> : <BsExclamationTriangle className="shrink-0 text-cfo-orange" aria-hidden />}
            <span><strong className="num">{p.statementTracePct}%</strong> of underlying bank movements traced to an imported statement (STM-…).</span>
          </section>
        )}

        {p.journalLines.length > 0 && (
          <section>
            <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-cfo-muted">Journal lines behind the number</p>
            <div className="mt-2 overflow-x-auto print:overflow-visible">
              <table className="cfo-table w-full min-w-[560px]">
                <thead>
                  <tr><th className="text-left">Entry</th><th className="text-left">Date</th><th className="text-left">GL</th><th className="text-right">Debit</th><th className="text-right">Credit</th></tr>
                </thead>
                <tbody>
                  {p.journalLines.map((l, i) => (
                    <tr key={`${l.entryRef}-${i}`}>
                      <td className="num">{l.entryRef}</td>
                      <td className="num">{l.entryDate}</td>
                      <td><span className="num font-semibold">{l.glCode}</span> <span className="text-cfo-muted">{l.glName}</span></td>
                      <td className="num text-right">{l.debitNgn}</td>
                      <td className="num text-right">{l.creditNgn}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </SlideOverDrawer>
  );
}
