import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { recordAttendanceAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { ATTENDANCE_STATUSES } from '@/services/hr/hr-policy';

export const metadata: Metadata = { title: 'Attendance' };

export default async function HrAttendancePage() {
  const session = await requireHrOrRedirect();
  const canCapture = sessionCan(session, 'hr.capture');

  const res = await runQuery(async () => {
    const [rows, employees] = await Promise.all([
      db.shiftAttendance.findMany({
        orderBy: [{ attendanceDate: 'desc' }, { createdAt: 'desc' }],
        take: 200,
        select: { id: true, attendanceDate: true, shiftCode: true, status: true, hoursWorked: true, overtimeHours: true, notes: true, employee: { select: { employeeRef: true, fullName: true, jobTitle: true } }, recordedBy: { select: { fullName: true } } },
      }),
      db.employee.findMany({ where: { employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] } }, orderBy: { fullName: 'asc' }, select: { id: true, employeeRef: true, fullName: true } }),
    ]);
    return { rows, employees };
  }, 'Attendance');

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Shift Attendance"
        description="One row per employee per shift per day. Overtime is the hours recorded beyond the employee's standard day — derived on capture, never typed in by hand."
      />
      {!res.ok ? (
        <DataUnavailable message="Attendance could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'date', header: 'Date', render: (r) => r.attendanceDate.toLocaleDateString('en-GB') },
              { key: 'employee', header: 'Employee', render: (r) => <span className="font-semibold text-[12px] text-cfo-ink">{r.employee.fullName}<span className="block text-[10.5px] font-normal text-cfo-muted">{r.employee.employeeRef} · {r.employee.jobTitle}</span></span> },
              { key: 'shift', header: 'Shift', render: (r) => <span className="cfo-pill cfo-pill-slate">{r.shiftCode}</span> },
              { key: 'status', header: 'Status', render: (r) => <Pill status={r.status} /> },
              { key: 'hours', header: 'Hours', num: true, render: (r) => Number(r.hoursWorked).toFixed(2) },
              { key: 'ot', header: 'Overtime', num: true, render: (r) => Number(r.overtimeHours).toFixed(2) },
              { key: 'by', header: 'Recorded by', render: (r) => r.recordedBy.fullName },
            ]}
            rows={res.data.rows}
            rowKey={(r) => r.id}
            empty="No attendance captured yet."
          />

          {canCapture && (
            <section className="cfo-card p-4">
              <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Record attendance</h3>
              <FormShell action={recordAttendanceAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Employee">
                  <Select name="employeeId" required defaultValue="">
                    <option value="" disabled>Select…</option>
                    {res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}
                  </Select>
                </Field>
                <Field label="Date"><TextInput name="attendanceDate" type="date" defaultValue={today} required /></Field>
                <Field label="Shift code"><TextInput name="shiftCode" defaultValue="DAY" /></Field>
                <Field label="Status">
                  <Select name="status" defaultValue="PRESENT">{ATTENDANCE_STATUSES.map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Hours worked"><TextInput name="hoursWorked" type="number" step="0.25" min="0" defaultValue="8" required /></Field>
                <Field label="Notes"><TextInput name="notes" placeholder="Optional" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record</SubmitButton></div>
              </FormShell>
            </section>
          )}
        </>
      )}
    </div>
  );
}
