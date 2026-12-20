import type { Metadata } from 'next';
import { BsPlusCircle } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import PdfLink from '@/components/ui/PdfLink';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { decideLoanAction, recordLoanRepaymentAction, requestLoanAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Loans & Advances' };

const LOAN_TYPES = ['SALARY_ADVANCE', 'STAFF_LOAN', 'EMERGENCY_LOAN', 'EQUIPMENT_ADVANCE'] as const;

/**
 * Staff loans. HR approves the request; only the CFO/DIRECTOR releases the
 * money (FINANCE_APPROVED then DISBURSED, which posts Dr 1340 / Cr bank). An
 * HR_MANAGER holds no `payroll.approve` permission and cannot disburse.
 */
export default async function HrLoansPage() {
  const session = await requireHrOrRedirect();
  const canCapture = sessionCan(session, 'hr.capture');
  const canApprove = sessionCan(session, 'hr.approve');
  const canFinance = sessionCan(session, 'payroll.approve');

  const res = await runQuery(async () => {
    const [loans, employees] = await Promise.all([
      db.staffLoan.findMany({
        orderBy: [{ requestedAt: 'desc' }],
        take: 150,
        select: {
          id: true, loanRef: true, loanType: true, purpose: true, principalNgn: true, interestRatePct: true,
          tenorMonths: true, monthlyDeductionNgn: true, amountDisbursedNgn: true, amountRepaidNgn: true, outstandingNgn: true,
          status: true, createdById: true, requestedAt: true, rejectionReason: true,
          employee: { select: { employeeRef: true, fullName: true, jobTitle: true } },
          approvedBy: { select: { fullName: true } },
          financeApprovedBy: { select: { fullName: true } },
          _count: { select: { repayments: true } },
        },
      }),
      db.employee.findMany({ where: { employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] } }, orderBy: { fullName: 'asc' }, select: { id: true, employeeRef: true, fullName: true } }),
    ]);
    return { loans, employees };
  }, 'Staff loans');

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Staff Loans & Advances"
        description="A staff loan is two signatures: HR approves the request, then Finance records its signature and disburses — Dr 1340 Staff Loans Receivable / Cr bank. Repayments are withheld from payroll or recorded in cash and clear the receivable."
      />
      {!res.ok ? (
        <DataUnavailable message="Staff loans could not be loaded." detail={res.error} />
      ) : (
        <>
          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Loan register</h3></header>
            <table className="cfo-table">
              <thead>
                <tr>
                  <th>Ref</th><th>Employee</th><th>Type</th><th className="text-right">Principal</th><th className="text-right">Monthly</th>
                  <th className="text-right">Outstanding</th><th>Status</th><th>Signatures</th><th>Action</th>
                </tr>
              </thead>
              <tbody>
                {res.data.loans.length === 0 && <tr><td colSpan={9} className="text-[11.5px] text-cfo-muted">No loan requests yet.</td></tr>}
                {res.data.loans.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono text-[11px] font-semibold">
                      {l.loanRef}
                      <span className="mt-0.5 block"><PdfLink href={`/api/pdf/hr/loan-statement?loanId=${l.id}`} label="Loan statement PDF" /></span>
                    </td>
                    <td className="text-[11.5px]">{l.employee.fullName}<span className="block text-[10px] text-cfo-muted">{l.employee.employeeRef} · {l.employee.jobTitle}</span></td>
                    <td className="text-[11px]">{l.loanType.replaceAll('_', ' ')}<span className="block text-[10px] text-cfo-muted">{l.tenorMonths} months @ {Number(l.interestRatePct).toFixed(2)}%</span></td>
                    <td className="cfo-num"><Money value={l.principalNgn} currency="NGN" className="font-bold" /></td>
                    <td className="cfo-num"><Money value={l.monthlyDeductionNgn} currency="NGN" /></td>
                    <td className="cfo-num"><Money value={l.outstandingNgn} currency="NGN" /></td>
                    <td>
                      <Pill status={l.status} />
                      {l.rejectionReason && <span className="block text-[10px] text-cfo-muted">{l.rejectionReason}</span>}
                    </td>
                    <td className="text-[10.5px] text-cfo-muted">
                      HR {l.approvedBy?.fullName ?? '—'}<span className="block">FIN {l.financeApprovedBy?.fullName ?? '—'}</span>
                    </td>
                    <td>
                      {canApprove && l.status === 'PENDING' && (
                        <DecisionForm
                          action={decideLoanAction}
                          id={l.id}
                          approveValue="HR_APPROVED"
                          rejectValue="HR_REJECTED"
                          approveLabel="HR approve"
                          note
                          selfCaptured={l.createdById === session.userId}
                        />
                      )}
                      {canFinance && l.status === 'APPROVED' && !l.financeApprovedBy && (
                        <DecisionForm action={decideLoanAction} id={l.id} approveValue="FINANCE_APPROVED" approveLabel="Finance sign" />
                      )}
                      {canFinance && l.status === 'APPROVED' && l.financeApprovedBy && (
                        <DecisionForm action={decideLoanAction} id={l.id} approveValue="DISBURSED" approveLabel="Disburse" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {canCapture && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <section className="cfo-card p-4">
                <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Capture a loan request</h3>
                <FormShell action={requestLoanAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Employee">
                    <Select name="employeeId" required defaultValue="">
                      <option value="" disabled>Select…</option>
                      {res.data.employees.map((e) => <option key={e.id} value={e.id}>{e.employeeRef} — {e.fullName}</option>)}
                    </Select>
                  </Field>
                  <Field label="Loan type">
                    <Select name="loanType" defaultValue="SALARY_ADVANCE">{LOAN_TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</Select>
                  </Field>
                  <Field label="Principal (NGN)"><TextInput name="principalNgn" type="number" step="0.01" min="0" required /></Field>
                  <Field label="Interest rate %"><TextInput name="interestRatePct" type="number" step="0.01" min="0" defaultValue="0" /></Field>
                  <Field label="Tenor (months)"><TextInput name="tenorMonths" type="number" min="1" defaultValue="6" required /></Field>
                  <div className="sm:col-span-2"><Field label="Purpose"><TextArea name="purpose" required placeholder="School fees" /></Field></div>
                  <div className="flex items-end sm:col-span-2"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Capture Request</SubmitButton></div>
                </FormShell>
              </section>

              <section className="cfo-card p-4">
                <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Record a cash repayment</h3>
                <FormShell action={recordLoanRepaymentAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Loan">
                    <Select name="loanId" required defaultValue="">
                      <option value="" disabled>Select…</option>
                      {res.data.loans.filter((l) => l.status === 'DISBURSED' || l.status === 'REPAYING').map((l) => (
                        <option key={l.id} value={l.id}>{l.loanRef} — {l.employee.fullName} (₦{Number(l.outstandingNgn).toFixed(2)} owing)</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="Amount (NGN)"><TextInput name="amountNgn" type="number" step="0.01" min="0" required /></Field>
                  <Field label="Repayment date"><TextInput name="repaymentDate" type="date" defaultValue={today} required /></Field>
                  <Field label="Source">
                    <Select name="source" defaultValue="CASH"><option value="CASH">Cash</option><option value="PAYROLL">Payroll</option></Select>
                  </Field>
                  <div className="flex items-end sm:col-span-2"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Record Repayment</SubmitButton></div>
                </FormShell>
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
