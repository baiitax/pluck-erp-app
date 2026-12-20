import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { openDisciplinaryCaseAction, updateDisciplinaryCaseAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Employee Relations' };

const STATUSES = ['OPEN', 'INVESTIGATING', 'HEARING', 'DECIDED', 'APPEALED', 'CLOSED'] as const;
const CATEGORIES = ['CONDUCT', 'ABSENTEEISM', 'SAFETY', 'THEFT', 'INSUBORDINATION', 'PERFORMANCE', 'OTHER'] as const;

export default async function HrRelationsPage() {
  const session = await requireHrOrRedirect();
  const canCapture = sessionCan(session, 'hr.capture');
  const canDecide = sessionCan(session, 'hr.approve');

  const res = await runQuery(async () => {
    const [cases, employees] = await Promise.all([
      db.disciplinaryCase.findMany({
        orderBy: [{ createdAt: 'desc' }],
        take: 150,
        select: { id: true, caseRef: true, incidentDate: true, category: true, description: true, status: true, hearingDate: true, sanction: true, decision: true, employee: { select: { employeeRef: true, fullName: true, jobTitle: true } }, decidedBy: { select: { fullName: true } }, createdBy: { select: { fullName: true } } },
      }),
      db.employee.findMany({ where: { employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] } }, orderBy: { fullName: 'asc' }, select: { id: true, employeeRef: true, fullName: true } }),
    ]);
    return { cases, employees };
  }, 'Employee relations');

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Employee Relations & Discipline"
        description="Disciplinary cases from incident to closure. Each case records the incident, the hearing, the sanction and the decision-maker; a closed case is evidence, so it is never deleted."
      />
      {!res.ok ? (
        <DataUnavailable message="Disciplinary cases could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Case register</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Employee</th><th>Incident</th><th>Category</th><th>Status</th><th>Hearing</th><th>Sanction</th><th>Decision</th><th>Decided by</th></tr></thead>
              <tbody>
                {res.data.cases.length === 0 && <tr><td colSpan={9} className="text-[11.5px] text-cfo-muted">No disciplinary cases on record.</td></tr>}
                {res.data.cases.map((c) => (
                  <tr key={c.id}>
                    <td className="font-mono text-[11px] font-semibold">{c.caseRef}</td>
                    <td className="text-[11.5px]">{c.employee.fullName}<span className="block text-[10px] text-cfo-muted">{c.employee.employeeRef}</span></td>
                    <td className="text-[11px]">{c.incidentDate.toLocaleDateString('en-GB')}<span className="block max-w-[220px] truncate text-[10px] text-cfo-muted">{c.description}</span></td>
                    <td className="text-[11px]">{c.category}</td>
                    <td><Pill status={c.status} /></td>
                    <td className="text-[11px]">{c.hearingDate ? c.hearingDate.toLocaleDateString('en-GB') : '—'}</td>
                    <td className="text-[11px]">{c.sanction ?? '—'}</td>
                    <td className="max-w-[200px] truncate text-[11px]">{c.decision ?? '—'}</td>
                    <td className="text-[11px]">{c.decidedBy?.fullName ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {canCapture && (
              <section className="cfo-card p-4">
                <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Open a case</h3>
                <FormShell action={openDisciplinaryCaseAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Employee">
                    <Select name="employeeId" required defaultValue="">
                      <option value="" disabled>Select…</option>
                      {res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}
                    </Select>
                  </Field>
                  <Field label="Incident date"><TextInput name="incidentDate" type="date" defaultValue={today} required /></Field>
                  <Field label="Category">
                    <Select name="category" defaultValue="CONDUCT">{CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}</Select>
                  </Field>
                  <Field label="Hearing date"><TextInput name="hearingDate" type="date" /></Field>
                  <div className="sm:col-span-2"><Field label="Description"><TextArea name="description" required placeholder="What happened, where and when." /></Field></div>
                  <div className="flex items-end sm:col-span-2"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Open Case</SubmitButton></div>
                </FormShell>
              </section>
            )}

            {canDecide && (
              <section className="cfo-card p-4">
                <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Move a case</h3>
                <FormShell action={updateDisciplinaryCaseAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Case">
                    <Select name="id" required defaultValue="">
                      <option value="" disabled>Select…</option>
                      {res.data.cases.filter((c) => c.status !== 'CLOSED').map((c) => <option key={c.id} value={c.id}>{c.caseRef} — {c.employee.fullName} ({c.status})</option>)}
                    </Select>
                  </Field>
                  <Field label="New status">
                    <Select name="status" defaultValue="INVESTIGATING">{STATUSES.map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</Select>
                  </Field>
                  <Field label="Hearing date"><TextInput name="hearingDate" type="date" /></Field>
                  <Field label="Sanction"><TextInput name="sanction" placeholder="Written warning" /></Field>
                  <div className="sm:col-span-2"><Field label="Decision"><TextArea name="decision" placeholder="Findings and the decision reached." /></Field></div>
                  <div className="flex items-end sm:col-span-2"><SubmitButton>Update Case</SubmitButton></div>
                </FormShell>
              </section>
            )}
          </div>
        </>
      )}
    </div>
  );
}
