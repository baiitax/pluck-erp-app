import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { recordAppraisalAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Performance' };

export default async function HrPerformancePage() {
  const session = await requireHrOrRedirect();
  const canCapture = sessionCan(session, 'hr.capture');

  const res = await runQuery(async () => {
    const [appraisals, employees] = await Promise.all([
      db.performanceAppraisal.findMany({
        orderBy: [{ appraisalDate: 'desc' }],
        take: 150,
        select: { id: true, periodLabel: true, appraisalDate: true, score: true, rating: true, strengths: true, improvementAreas: true, employee: { select: { employeeRef: true, fullName: true, jobTitle: true } }, reviewer: { select: { fullName: true } }, createdBy: { select: { fullName: true } } },
      }),
      db.employee.findMany({ where: { employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] } }, orderBy: { fullName: 'asc' }, select: { id: true, employeeRef: true, fullName: true } }),
    ]);
    return { appraisals, employees };
  }, 'Performance');

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Performance Appraisals"
        description="Periodic appraisal records — one score (0–100), the rating band and the written strengths / improvement areas. No money moves on an appraisal; it is the HR record that later informs a promotion or a disciplinary decision."
      />
      {!res.ok ? (
        <DataUnavailable message="Appraisals could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Period', render: (a) => <span className="font-mono text-[11px] font-semibold">{a.periodLabel}</span> },
              { key: 'employee', header: 'Employee', render: (a) => <span className="font-semibold text-[12px] text-cfo-ink">{a.employee.fullName}<span className="block text-[10.5px] font-normal text-cfo-muted">{a.employee.employeeRef} · {a.employee.jobTitle}</span></span> },
              { key: 'date', header: 'Appraisal date', render: (a) => a.appraisalDate.toLocaleDateString('en-GB') },
              { key: 'score', header: 'Score', num: true, render: (a) => `${Number(a.score).toFixed(1)} / 100` },
              { key: 'rating', header: 'Rating', render: (a) => a.rating ?? '—' },
              { key: 'reviewer', header: 'Reviewer', render: (a) => a.reviewer.fullName },
              { key: 'strengths', header: 'Strengths', render: (a) => <span className="text-[11px] text-cfo-muted">{a.strengths ?? '—'}</span> },
              { key: 'improve', header: 'Improvement areas', render: (a) => <span className="text-[11px] text-cfo-muted">{a.improvementAreas ?? '—'}</span> },
            ]}
            rows={res.data.appraisals}
            rowKey={(a) => a.id}
            empty="No appraisals recorded yet."
          />

          {canCapture && (
            <section className="cfo-card p-4">
              <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Record an appraisal</h3>
              <FormShell action={recordAppraisalAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Employee">
                  <Select name="employeeId" required defaultValue="">
                    <option value="" disabled>Select…</option>
                    {res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}
                  </Select>
                </Field>
                <Field label="Period label"><TextInput name="periodLabel" placeholder="2026 H1" required /></Field>
                <Field label="Appraisal date"><TextInput name="appraisalDate" type="date" defaultValue={today} required /></Field>
                <Field label="Score (0–100)"><TextInput name="score" type="number" step="0.01" min="0" max="100" defaultValue="0" required /></Field>
                <Field label="Rating"><TextInput name="rating" placeholder="Exceeds expectations" /></Field>
                <Field label="Strengths"><TextInput name="strengths" /></Field>
                <Field label="Improvement areas"><TextInput name="improvementAreas" /></Field>
                <div className="sm:col-span-2 lg:col-span-4"><Field label="Goals"><TextArea name="goals" /></Field></div>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Appraisal</SubmitButton></div>
              </FormShell>
            </section>
          )}
        </>
      )}
    </div>
  );
}
