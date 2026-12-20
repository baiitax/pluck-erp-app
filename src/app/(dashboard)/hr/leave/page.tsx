import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import PdfLink from '@/components/ui/PdfLink';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createLeaveRequestAction, decideLeaveAction, hrApproveLeaveAction, submitLeaveAction } from '@/actions/hr';
import { requirePermissionOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Leave & Relief' };

const LEAVE_TYPES = ['ANNUAL', 'SICK', 'MATERNITY', 'PATERNITY', 'COMPASSIONATE', 'STUDY', 'UNPAID'] as const;

/**
 * Leave queue. The one HR page the HOD may open (`hr.leave.review`): the HOD
 * reviews a SUBMITTED request and passes it to HR_REVIEW; HR then signs it.
 * No salary figure appears on this page or on the leave-approval PDF.
 */
export default async function HrLeavePage() {
  const session = await requirePermissionOrRedirect('hr.leave.review');
  const canCapture = sessionCan(session, 'hr.capture');
  const canHrApprove = sessionCan(session, 'hr.approve');
  const isHod = session.role === 'HOD';

  const res = await runQuery(async () => {
    const [requests, employees] = await Promise.all([
      db.leaveRequest.findMany({
        orderBy: [{ createdAt: 'desc' }],
        take: 150,
        select: {
          id: true, leaveRef: true, leaveType: true, startDate: true, endDate: true, daysRequested: true, reason: true,
          status: true, createdById: true, handoverNotes: true, rejectionReason: true,
          employee: { select: { employeeRef: true, fullName: true, jobTitle: true } },
          relief: { select: { fullName: true } },
          hodReviewer: { select: { fullName: true } },
          hrReviewer: { select: { fullName: true } },
        },
      }),
      db.employee.findMany({ where: { employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] } }, orderBy: { fullName: 'asc' }, select: { id: true, employeeRef: true, fullName: true } }),
    ]);
    return { requests, employees };
  }, 'Leave requests');

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Leave & Relief Handover"
        description="A leave request needs two signatures: the HOD reviews the absence and its relief handover, then HR signs it off. Nobody approves a request they captured themselves — that rule has no override."
        actions={<Pill status={isHod ? 'HOD_REVIEW' : 'HR_REVIEW'} />}
      />
      {!res.ok ? (
        <DataUnavailable message="Leave requests could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">All leave requests</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Employee</th><th>Type</th><th>Window</th><th className="text-right">Days</th><th>Relief</th><th>Status</th><th>Trail</th><th>Action</th></tr></thead>
              <tbody>
                {res.data.requests.length === 0 && <tr><td colSpan={9} className="text-[11.5px] text-cfo-muted">No leave requests yet.</td></tr>}
                {res.data.requests.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono text-[11px] font-semibold">
                      {l.leaveRef}
                      <span className="mt-0.5 block"><PdfLink href={`/api/pdf/hr/leave-approval?leaveId=${l.id}`} label="Leave approval PDF" /></span>
                    </td>
                    <td className="text-[11.5px]">{l.employee.fullName}<span className="block text-[10px] text-cfo-muted">{l.employee.employeeRef} · {l.employee.jobTitle}</span></td>
                    <td className="text-[11px]">{l.leaveType}</td>
                    <td className="text-[11px]">{l.startDate.toLocaleDateString('en-GB')} → {l.endDate.toLocaleDateString('en-GB')}</td>
                    <td className="cfo-num">{Number(l.daysRequested).toFixed(1)}</td>
                    <td className="text-[11px]">{l.relief?.fullName ?? '—'}</td>
                    <td>
                      <Pill status={l.status} />
                      {l.rejectionReason && <span className="block text-[10px] text-cfo-muted">{l.rejectionReason}</span>}
                    </td>
                    <td className="text-[10.5px] text-cfo-muted">
                      {l.hodReviewer ? `HOD ${l.hodReviewer.fullName}` : 'HOD —'}
                      <span className="block">{l.hrReviewer ? `HR ${l.hrReviewer.fullName}` : 'HR —'}</span>
                    </td>
                    <td>
                      {isHod && (l.status === 'SUBMITTED' || l.status === 'HOD_REVIEW') && (
                        <DecisionForm
                          action={decideLeaveAction}
                          id={l.id}
                          approveValue="HOD_APPROVED"
                          rejectValue="REJECTED"
                          approveLabel="HOD review"
                          note
                          selfCaptured={l.createdById === session.userId}
                        />
                      )}
                      {!isHod && canHrApprove && l.status === 'HR_REVIEW' && (
                        <DecisionForm
                          action={hrApproveLeaveAction}
                          id={l.id}
                          approveValue="APPROVED"
                          rejectValue="REJECTED"
                          approveLabel="HR approve"
                          note
                          selfCaptured={l.createdById === session.userId}
                        />
                      )}
                      {!isHod && canCapture && l.status === 'DRAFT' && (
                        <DecisionForm action={submitLeaveAction} id={l.id} approveValue="SUBMIT" approveLabel="Submit" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {!isHod && canCapture && (
            <section className="cfo-card p-4">
              <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Capture a leave request</h3>
              <FormShell action={createLeaveRequestAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Employee">
                  <Select name="employeeId" required defaultValue="">
                    <option value="" disabled>Select…</option>
                    {res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}
                  </Select>
                </Field>
                <Field label="Leave type">
                  <Select name="leaveType" defaultValue="ANNUAL">{LEAVE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}</Select>
                </Field>
                <Field label="Start date"><TextInput name="startDate" type="date" defaultValue={today} required /></Field>
                <Field label="End date"><TextInput name="endDate" type="date" defaultValue={today} required /></Field>
                <Field label="Relief officer (optional)">
                  <Select name="reliefEmployeeId" defaultValue=""><option value="">—</option>{res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}</Select>
                </Field>
                <Field label="Reason"><TextInput name="reason" required placeholder="Annual leave" /></Field>
                <div className="sm:col-span-2"><Field label="Handover notes"><TextArea name="handoverNotes" placeholder="What the relief officer must pick up." /></Field></div>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Capture Leave</SubmitButton></div>
              </FormShell>
            </section>
          )}
        </>
      )}
    </div>
  );
}
