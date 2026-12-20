import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { decideOffboardingAction, initiateOffboardingAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Offboarding' };

const REASONS = ['RESIGNATION', 'TERMINATION', 'RETIREMENT', 'REDUNDANCY', 'END_OF_CONTRACT', 'DISMISSAL', 'DEATH'] as const;

/**
 * Exit cases. Completion is the irreversible step: in ONE transaction it closes
 * the employee row, posts the terminal settlement journal and revokes the
 * linked login (`is_active = false`, `session_version + 1`). It needs the
 * finance signature and a different officer from the one who signed HR stage.
 */
export default async function HrOffboardingPage() {
  const session = await requireHrOrRedirect();
  const canCapture = sessionCan(session, 'hr.capture');
  const canApprove = sessionCan(session, 'hr.approve');
  const canFinance = sessionCan(session, 'payroll.approve');

  const res = await runQuery(async () => {
    const [cases, employees] = await Promise.all([
      db.offboardingCase.findMany({
        orderBy: [{ createdAt: 'desc' }],
        take: 120,
        select: {
          id: true, offboardingRef: true, reason: true, status: true, noticeDate: true, lastWorkingDay: true,
          clearanceNotes: true, terminalSettlementNgn: true, settlementNotes: true, sessionRevoked: true, createdById: true,
          approvedById: true, financeApprovedById: true, completedAt: true,
          employee: { select: { employeeRef: true, fullName: true, jobTitle: true, userId: true } },
          approvedBy: { select: { fullName: true } },
          financeApprovedBy: { select: { fullName: true } },
          journalEntry: { select: { entryRef: true } },
        },
      }),
      db.employee.findMany({ where: { employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] } }, orderBy: { fullName: 'asc' }, select: { id: true, employeeRef: true, fullName: true } }),
    ]);
    return { cases, employees };
  }, 'Offboarding');

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Offboarding & Exit"
        description="Each exit case records the reason, the notice and last working day, the terminal settlement and the two signatures. Completion closes the employee, posts the settlement journal and revokes any portal login in one transaction."
      />
      {!res.ok ? (
        <DataUnavailable message="Offboarding cases could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Exit cases</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Employee</th><th>Reason</th><th>Notice</th><th>Last day</th><th className="text-right">Settlement</th><th>Status</th><th>Signatures</th><th>Action</th></tr></thead>
              <tbody>
                {res.data.cases.length === 0 && <tr><td colSpan={9} className="text-[11.5px] text-cfo-muted">No exit cases yet.</td></tr>}
                {res.data.cases.map((c) => (
                  <tr key={c.id}>
                    <td className="font-mono text-[11px] font-semibold">{c.offboardingRef}</td>
                    <td className="text-[11.5px]">{c.employee.fullName}<span className="block text-[10px] text-cfo-muted">{c.employee.employeeRef}{c.employee.userId ? ' · portal login' : ''}</span></td>
                    <td className="text-[11px]">{c.reason.replaceAll('_', ' ')}</td>
                    <td className="text-[11px]">{c.noticeDate.toLocaleDateString('en-GB')}</td>
                    <td className="text-[11px]">{c.lastWorkingDay.toLocaleDateString('en-GB')}</td>
                    <td className="cfo-num font-bold"><Money value={c.terminalSettlementNgn} currency="NGN" /></td>
                    <td>
                      <Pill status={c.status} />
                      {c.sessionRevoked && <span className="block text-[10px] text-cfo-muted">session revoked</span>}
                      {c.journalEntry && <span className="block font-mono text-[10px] text-cfo-muted">{c.journalEntry.entryRef}</span>}
                    </td>
                    <td className="text-[10.5px] text-cfo-muted">HR {c.approvedBy?.fullName ?? '—'}<span className="block">FIN {c.financeApprovedBy?.fullName ?? '—'}</span></td>
                    <td>
                      {canCapture && c.status === 'INITIATED' && (
                        <DecisionForm action={decideOffboardingAction} id={c.id} approveValue="CLEARANCE" approveLabel="Start clearance" />
                      )}
                      {canCapture && c.status === 'CLEARANCE' && (
                        <DecisionForm action={decideOffboardingAction} id={c.id} approveValue="FINAL_SETTLEMENT" approveLabel="Final settlement" note />
                      )}
                      {canApprove && c.status === 'FINAL_SETTLEMENT' && (
                        <DecisionForm action={decideOffboardingAction} id={c.id} approveValue="APPROVED" approveLabel="HR sign" selfCaptured={c.createdById === session.userId} />
                      )}
                      {canFinance && c.status === 'APPROVED' && !c.financeApprovedById && (
                        <DecisionForm action={decideOffboardingAction} id={c.id} approveValue="FINANCE_APPROVED" approveLabel="Finance sign" />
                      )}
                      {canFinance && c.status === 'APPROVED' && c.financeApprovedById && c.financeApprovedById !== session.userId && (
                        <DecisionForm action={decideOffboardingAction} id={c.id} approveValue="COMPLETED" approveLabel="Complete & revoke" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {canCapture && (
            <section className="cfo-card p-4">
              <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Open an exit case</h3>
              <FormShell action={initiateOffboardingAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Employee">
                  <Select name="employeeId" required defaultValue="">
                    <option value="" disabled>Select…</option>
                    {res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}
                  </Select>
                </Field>
                <Field label="Reason">
                  <Select name="reason" defaultValue="RESIGNATION">{REASONS.map((r) => <option key={r} value={r}>{r.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Notice date"><TextInput name="noticeDate" type="date" defaultValue={today} required /></Field>
                <Field label="Last working day"><TextInput name="lastWorkingDay" type="date" defaultValue={today} required /></Field>
                <div className="sm:col-span-2 lg:col-span-4"><Field label="Clearance notes"><TextArea name="clearanceNotes" placeholder="Assets to return, handover owners." /></Field></div>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Open Exit Case</SubmitButton></div>
              </FormShell>
            </section>
          )}
        </>
      )}
    </div>
  );
}
