import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import DecisionForm from '@/components/forms/DecisionForm';
import { CANDIDATE_STAGES } from '@/services/hr/hr-policy';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { addCandidateAction, createRequisitionAction, decideRequisitionAction, setCandidateStageAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import GuardPill from '@/components/fpa/GuardPill';
import { guardForRequest, loadGuardContext } from '@/services/fpa/pre-spend';

export const metadata: Metadata = { title: 'Recruitment' };

const DIVISIONS = ['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'] as const;
const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CASUAL_PIECE_RATE', 'CONTRACT', 'INTERN', 'NATIONAL_SERVICE'] as const;

export default async function HrRecruitmentPage() {
  const session = await requireHrOrRedirect();
  const canCapture = sessionCan(session, 'hr.capture');
  const canApprove = sessionCan(session, 'hr.approve');

  const res = await runQuery(async () => {
    const [requisitions, candidates] = await Promise.all([
      db.jobRequisition.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: { id: true, requisitionRef: true, title: true, division: true, department: true, employmentType: true, headcount: true, budgetedSalaryNgn: true, status: true, requiredByDate: true, createdById: true, rejectionReason: true, createdBy: { select: { fullName: true } }, _count: { select: { candidates: true } } },
      }),
      db.jobCandidate.findMany({
        orderBy: { stageChangedAt: 'desc' },
        take: 100,
        select: { id: true, candidateRef: true, fullName: true, email: true, phone: true, stage: true, offerSalaryNgn: true, requisition: { select: { requisitionRef: true, title: true } } },
      }),
    ]);
    return { requisitions, candidates };
  }, 'Recruitment');

  //  Pre-spend budget guard for requisitions awaiting approval: a hire is a
  //  spend against the 6110 workforce line, so the approver sees whether the
  //  budgeted salary still fits inside the approved workforce budget.
  const guards = new Map<string, { status: string; message: string }>();
  if (res.ok) {
    const pending = res.data.requisitions.filter((r) => r.status === 'SUBMITTED' || r.status === 'HR_REVIEW');
    if (pending.length > 0) {
      try {
        const ctx = await loadGuardContext(new Date().getUTCFullYear());
        for (const r of pending) {
          const g = guardForRequest(ctx, { glAccountCode: '6110', division: r.division, amountNgn: r.budgetedSalaryNgn });
          guards.set(r.id, { status: g.status, message: g.message });
        }
      } catch {
        // A guard failure must never block the recruitment page.
      }
    }
  }

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Recruitment"
        description="Hiring requisitions drawn up by HR and the candidate funnel against each. A requisition is a DRAFT until it is submitted; the headcount and budgeted salary are the ceiling the hire is measured against."
      />
      {!res.ok ? (
        <DataUnavailable message="Recruitment could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Requisitions</h3></header>
            <table className="cfo-table">
              <thead><tr><th>Ref</th><th>Title</th><th>Division</th><th>Type</th><th className="text-right">Headcount</th><th className="text-right">Budgeted salary</th><th className="text-right">Candidates</th><th>Required by</th><th>Status</th><th>By</th><th>Action</th></tr></thead>
              <tbody>
                {res.data.requisitions.length === 0 && <tr><td colSpan={11} className="text-[11.5px] text-cfo-muted">No requisitions yet.</td></tr>}
                {res.data.requisitions.map((r) => (
                  <tr key={r.id}>
                    <td className="font-mono text-[11px] font-semibold">{r.requisitionRef}</td>
                    <td className="text-[11.5px]">{r.title}{r.department ? <span className="block text-[10px] text-cfo-muted">{r.department}</span> : null}</td>
                    <td className="text-[11px]">{r.division.replaceAll('_', ' ')}</td>
                    <td className="text-[11px]">{r.employmentType.replaceAll('_', ' ')}</td>
                    <td className="cfo-num">{r.headcount}</td>
                    <td className="cfo-num"><Money value={r.budgetedSalaryNgn} currency="NGN" /></td>
                    <td className="cfo-num">{r._count.candidates}</td>
                    <td className="text-[11px]">{r.requiredByDate ? r.requiredByDate.toLocaleDateString('en-GB') : '—'}</td>
                    <td>
                      <Pill status={r.status} />
                      <GuardPill guard={guards.get(r.id) ?? null} />
                    </td>
                    <td className="text-[11px]">{r.createdBy.fullName}</td>
                    <td>
                      {canCapture && r.status === 'DRAFT' && (
                        <DecisionForm action={decideRequisitionAction} id={r.id} approveValue="SUBMIT" approveLabel="Submit" />
                      )}
                      {canCapture && r.status === 'SUBMITTED' && (
                        <DecisionForm action={decideRequisitionAction} id={r.id} approveValue="REVIEW" approveLabel="HR review" />
                      )}
                      {canApprove && (r.status === 'SUBMITTED' || r.status === 'HR_REVIEW') && (
                        <DecisionForm
                          action={decideRequisitionAction}
                          id={r.id}
                          approveValue="APPROVED"
                          rejectValue="REJECTED"
                          approveLabel="Approve"
                          note
                          selfCaptured={r.createdById === session.userId}
                        />
                      )}
                      {canCapture && r.status === 'APPROVED' && (
                        <DecisionForm action={decideRequisitionAction} id={r.id} approveValue="FILLED" approveLabel="Mark filled" />
                      )}
                      {r.rejectionReason && <span className="mt-0.5 block text-[10px] text-cfo-muted">{r.rejectionReason}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (c) => <span className="font-mono text-[11px] font-semibold">{c.candidateRef}</span> },
              { key: 'name', header: 'Candidate', render: (c) => <span className="font-semibold text-[12px] text-cfo-ink">{c.fullName}<span className="block text-[10.5px] font-normal text-cfo-muted">{c.email ?? '—'} · {c.phone ?? '—'}</span></span> },
              { key: 'req', header: 'Requisition', render: (c) => <span className="text-[11px]">{c.requisition.requisitionRef} · {c.requisition.title}</span> },
              { key: 'stage', header: 'Stage', render: (c) => <Pill status={c.stage} /> },
              { key: 'offer', header: 'Offer salary', num: true, render: (c) => c.offerSalaryNgn ? <Money value={c.offerSalaryNgn} currency="NGN" /> : <span className="text-cfo-muted">—</span> },
            ]}
            rows={res.data.candidates}
            rowKey={(c) => c.id}
            empty="No candidates on file yet."
          />

          {canCapture && res.data.candidates.length > 0 && (
            <section className="cfo-card p-4">
              <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Move a candidate</h3>
              <FormShell action={setCandidateStageAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Candidate">
                  <Select name="id" required defaultValue="">
                    <option value="" disabled>Select…</option>
                    {res.data.candidates.map((c) => <option key={c.id} value={c.id}>{c.candidateRef} — {c.fullName} ({c.stage})</option>)}
                  </Select>
                </Field>
                <Field label="New stage">
                  <Select name="stage" defaultValue="SCREENING">{CANDIDATE_STAGES.map((s) => <option key={s} value={s}>{s.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Interview date"><TextInput name="interviewDate" type="date" /></Field>
                <Field label="Score (0–100)"><TextInput name="score" type="number" step="0.01" min="0" max="100" /></Field>
                <div className="sm:col-span-2 lg:col-span-4"><Field label="Interview notes"><TextArea name="interviewNotes" /></Field></div>
                <div className="flex items-end"><SubmitButton>Move Candidate</SubmitButton></div>
              </FormShell>
            </section>
          )}

          {canCapture && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section className="cfo-card p-4">
                <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Raise a requisition</h3>
                <FormShell action={createRequisitionAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Role title"><TextInput name="title" required placeholder="Packaging supervisor" /></Field>
                  <Field label="Department"><TextInput name="department" placeholder="Packaging" /></Field>
                  <Field label="Division">
                    <Select name="division" defaultValue="AGRO_EXPORT">{DIVISIONS.map((d) => <option key={d} value={d}>{d.replaceAll('_', ' ')}</option>)}</Select>
                  </Field>
                  <Field label="Employment type">
                    <Select name="employmentType" defaultValue="FULL_TIME">{EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</Select>
                  </Field>
                  <Field label="Headcount"><TextInput name="headcount" type="number" min="1" defaultValue="1" /></Field>
                  <Field label="Budgeted salary (NGN/month)"><TextInput name="budgetedSalaryNgn" type="number" step="0.01" min="0" required /></Field>
                  <Field label="Required by"><TextInput name="requiredByDate" type="date" /></Field>
                  <div className="sm:col-span-2"><Field label="Justification"><TextArea name="justification" required placeholder="Why this role is needed now." /></Field></div>
                  <div className="flex items-end sm:col-span-2"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Create Requisition</SubmitButton></div>
                </FormShell>
              </section>

              <section className="cfo-card p-4">
                <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Add a candidate</h3>
                <FormShell action={addCandidateAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Requisition">
                    <Select name="requisitionId" required defaultValue="">
                      <option value="" disabled>Select…</option>
                      {res.data.requisitions.map((r) => <option key={r.id} value={r.id}>{r.requisitionRef} — {r.title}</option>)}
                    </Select>
                  </Field>
                  <Field label="Full name"><TextInput name="fullName" required /></Field>
                  <Field label="Email"><TextInput name="email" type="email" /></Field>
                  <Field label="Phone"><TextInput name="phone" /></Field>
                  <Field label="Source"><TextInput name="source" placeholder="Referral" /></Field>
                  <Field label="Offer salary (NGN)"><TextInput name="offerSalaryNgn" type="number" step="0.01" min="0" /></Field>
                  <div className="flex items-end sm:col-span-2"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Add Candidate</SubmitButton></div>
                </FormShell>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
