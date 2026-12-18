import type { Metadata } from 'next';

import FormShell from '@/components/forms/FormShell';
import { Field, TextArea } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import { transitionFiscalPeriodAction } from '@/actions/fiscal-period';
import { requireFinanceOrRedirect, sessionCan } from '@/lib/session';
import { listFiscalPeriods } from '@/services/fiscal-period';

export const metadata: Metadata = { title: 'Fiscal Periods' };

/**
 * `/finance/periods` — the close register (IAS 1 cutoff, all divisions).
 *
 * DIRECTOR and CFO only (finance-only prefix + the role guard here). It lists
 * the monthly periods and offers the legal transitions for the signed-in role:
 * OPEN → SOFT_CLOSED → HARD_LOCKED, plus a Director's reopen. The buttons are
 * only rendered for a transition the service will accept, so the UI and the
 * server agree.
 */
export default async function FiscalPeriodsPage() {
  const session = await requireFinanceOrRedirect();
  const periods = await listFiscalPeriods(48);
  const canClose = sessionCan(session, 'reports.audit_view') || session.role === 'CFO' || session.role === 'DIRECTOR';

  const todayIso = new Date().toISOString().slice(0, 10);
  const current = periods.find((p) => p.startDate <= todayIso && todayIso <= p.endDate) ?? null;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Finance & Governance · Close Register"
        title="Fiscal Periods"
        description="The ledger-wide cutoff (IAS 1). Every journal entry and every dated operational or treasury record must land in a period that is OPEN. A SOFT_CLOSED month accepts a DIRECTOR or CFO adjusting entry with an explicit override; a HARD_LOCKED month accepts nothing at all."
      />

      <section className="grid grid-cols-3 gap-3">
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Today</p>
          <p className="num mt-1.5 text-[15px] font-bold text-slate-900">{todayIso}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Current period</p>
          <p className="mt-1.5 text-[15px] font-bold text-slate-900">{current ? current.periodCode : '—'}</p>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3">
          <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-slate-400">Current status</p>
          <p className="mt-1.5">{current ? <Pill status={current.status} /> : <span className="text-[13px] text-slate-500">not covered</span>}</p>
        </div>
      </section>

      {current && current.status !== 'OPEN' && (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12.5px] text-amber-900">
          {current.periodCode} is <strong>{current.status.replaceAll('_', ' ')}</strong>. Routine postings dated in this
          month are refused by the database trigger.
          {current.status === 'SOFT_CLOSED' && ' A DIRECTOR or CFO adjusting entry may still post with an explicit override.'}
          {current.status === 'HARD_LOCKED' && ' A hard lock accepts no write at all — reopen it (Director only) to correct.'}
        </p>
      )}

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <header className="border-b border-slate-200 px-4 py-2.5">
          <h2 className="text-[13px] font-bold text-slate-900">Close register</h2>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="cfo-table">
            <thead>
              <tr>
                <th>Period</th>
                <th>Name</th>
                <th>Window</th>
                <th>Status</th>
                <th>Soft closed</th>
                <th>Hard locked</th>
                <th>Controls</th>
              </tr>
            </thead>
            <tbody>
              {periods.map((p) => {
                const targets: Array<'SOFT_CLOSED' | 'HARD_LOCKED' | 'OPEN'> =
                  p.status === 'OPEN'
                    ? ['SOFT_CLOSED']
                    : p.status === 'SOFT_CLOSED'
                      ? ['HARD_LOCKED', 'OPEN']
                      : session.role === 'DIRECTOR'
                        ? ['OPEN']
                        : [];
                return (
                  <tr key={p.id}>
                    <td className="font-mono text-[11px] font-semibold">{p.periodCode}</td>
                    <td>{p.name}</td>
                    <td className="text-[11.5px]">{p.startDate} → {p.endDate}</td>
                    <td><Pill status={p.status} /></td>
                    <td className="text-[11px] text-slate-500">
                      {p.softClosedAt ? `${p.softClosedByName ?? 'officer'} · ${p.softClosedAt.slice(0, 10)}` : '—'}
                    </td>
                    <td className="text-[11px] text-slate-500">
                      {p.hardLockedAt ? `${p.hardLockedByName ?? 'officer'} · ${p.hardLockedAt.slice(0, 10)}` : '—'}
                    </td>
                    <td>
                      {canClose && targets.length > 0 ? (
                        <div className="flex flex-wrap items-start gap-2">
                          {targets.map((to) => (
                            <FormShell key={to} action={transitionFiscalPeriodAction} className="flex items-end gap-1.5">
                              <input type="hidden" name="periodId" value={p.id} />
                              <input type="hidden" name="to" value={to} />
                              {to === 'HARD_LOCKED' && (
                                <>
                                  <label className="flex items-center gap-1 text-[10.5px] text-slate-600">
                                    <input type="checkbox" name="confirmHardLock" className="h-3 w-3" /> reviewed
                                  </label>
                                  <input
                                    name="closingNotes"
                                    placeholder="closing notes"
                                    className="w-28 rounded border border-slate-200 px-1.5 py-1 text-[11px]"
                                    aria-label="Closing notes"
                                  />
                                </>
                              )}
                              <SubmitButton>
                                {to === 'SOFT_CLOSED' ? 'Soft close' : to === 'HARD_LOCKED' ? 'Hard lock' : 'Reopen'}
                              </SubmitButton>
                            </FormShell>
                          ))}
                        </div>
                      ) : (
                        <span className="text-[11px] text-slate-400">
                          {p.status === 'HARD_LOCKED' && session.role !== 'DIRECTOR' ? 'Director only' : '—'}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {canClose && current && current.status === 'SOFT_CLOSED' && (
        <section className="rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="text-[13px] font-bold text-slate-900">Adjusting note for the current soft-closed period</h2>
          <p className="mt-1 text-[11.5px] text-slate-500">
            Recorded against the period when it is re-closed or hard-locked. A DIRECTOR or CFO adjusting entry posted
            into a soft-closed month runs with <code className="font-mono text-[10.5px]">SET LOCAL app.allow_soft_closed_override = &apos;true&apos;</code>
            {' '}and carries the reason on the audit trail.
          </p>
          <FormShell action={transitionFiscalPeriodAction} className="mt-3 flex items-end gap-2">
            <input type="hidden" name="periodId" value={current.id} />
            <input type="hidden" name="to" value="HARD_LOCKED" />
            <input type="hidden" name="confirmHardLock" value="on" />
            <Field label="Closing notes">
              <TextArea name="closingNotes" rows={2} className="w-80" defaultValue={current.closingNotes ?? ''} />
            </Field>
            <SubmitButton>Hard lock {current.periodCode}</SubmitButton>
          </FormShell>
        </section>
      )}
    </div>
  );
}
