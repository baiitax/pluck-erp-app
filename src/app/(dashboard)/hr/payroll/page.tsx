import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPlayCircle } from 'react-icons/bs';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import PdfLink from '@/components/ui/PdfLink';
import DecisionForm from '@/components/forms/DecisionForm';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextArea, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { computePayrollRunAction, decidePayrollRunAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';

export const metadata: Metadata = { title: 'Payroll' };

/**
 * Payroll runs. HR computes and signs (COMPUTED → HR_APPROVED); the CFO or
 * Director releases the money (FINANCE_APPROVED posts the accrual journal,
 * PAID posts the payment journal and settles the loan repayments, CLOSED seals
 * the run). Each step is a separate signature from a different person.
 */
export default async function HrPayrollPage() {
  const session = await requireHrOrRedirect();
  const canPrepare = sessionCan(session, 'payroll.prepare');
  const canFinance = sessionCan(session, 'payroll.approve');

  const res = await runQuery(async () => {
    const [runs, configs, remittances] = await Promise.all([
      db.payrollRun.findMany({
        orderBy: [{ payrollMonth: 'desc' }, { createdAt: 'desc' }],
        take: 60,
        select: {
          id: true, runRef: true, payrollMonth: true, division: true, periodStart: true, periodEnd: true, status: true,
          employeeCount: true, grossPayNgn: true, payeNgn: true, totalDeductionsNgn: true, netPayNgn: true, employerCostNgn: true,
          hrApprovedById: true, financeApprovedById: true, rejectionReason: true,
          hrApprovedBy: { select: { fullName: true } }, financeApprovedBy: { select: { fullName: true } },
        },
      }),
      db.payrollStatutoryConfig.findMany({ where: { isActive: true }, orderBy: { effectiveFrom: 'desc' }, select: { id: true, name: true, effectiveFrom: true } }),
      db.payrollStatutoryRemittance.findMany({ where: { status: 'PENDING' }, orderBy: { dueDate: 'asc' }, take: 50, select: { id: true, remittanceRef: true, remittanceType: true, agency: true, periodMonth: true, amountNgn: true, dueDate: true } }),
    ]);
    return { runs, configs, remittances };
  }, 'Payroll');

  const today = new Date().toISOString().slice(0, 10);
  const thisMonth = today.slice(0, 7);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Payroll Runs"
        description="One run per month. HR computes the register from the active employees, their approved piece-rate sheets and their open loan deductions, then signs it; Finance approves the accrual, releases payment and closes the run. Statutory rates come from the effective configuration row, never from code."
      />
      {!res.ok ? (
        <DataUnavailable message="Payroll runs could not be loaded." detail={res.error} />
      ) : (
        <>
          {canPrepare && (
            <section className="cfo-card p-4">
              <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Compute a payroll run</h3>
              <FormShell action={computePayrollRunAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Payroll month" hint="YYYY-MM"><TextInput name="payrollMonth" defaultValue={thisMonth} pattern="\d{4}-\d{2}" required /></Field>
                <Field label="Division" hint="Blank computes all divisions">
                  <Select name="division" defaultValue="">
                    <option value="">All divisions</option>
                    <option value="AGRO_EXPORT">Agro Export</option>
                    <option value="POULTRY_FARM">Poultry Farm</option>
                    <option value="CORPORATE_HQ">Corporate HQ</option>
                  </Select>
                </Field>
                <div className="sm:col-span-2"><Field label="Notes"><TextArea name="notes" placeholder="Optional note for this run" /></Field></div>
                <div className="flex items-end"><SubmitButton><BsPlayCircle size={13} aria-hidden /> Compute Run</SubmitButton></div>
              </FormShell>
              <p className="mt-2 text-[10.5px] text-cfo-muted">
                Statutory configuration in force: {res.data.configs.length > 0 ? res.data.configs.map((c) => `${c.name} (from ${c.effectiveFrom.toLocaleDateString('en-GB')})`).join(' · ') : 'none — seed a config before computing.'}
              </p>
            </section>
          )}

          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Payroll runs</h3></header>
            <table className="cfo-table">
              <thead>
                <tr>
                  <th>Ref</th><th>Month</th><th>Division</th><th className="text-right">Staff</th>
                  <th className="text-right">Gross</th><th className="text-right">PAYE</th><th className="text-right">Deductions</th>
                  <th className="text-right">Net pay</th><th className="text-right">Employer cost</th><th>Status</th><th>Action</th>
                </tr>
              </thead>
              <tbody>
                {res.data.runs.length === 0 && <tr><td colSpan={11} className="text-[11.5px] text-cfo-muted">No payroll runs yet.</td></tr>}
                {res.data.runs.map((r) => (
                  <tr key={r.id}>
                    <td className="font-mono text-[11px] font-semibold">
                      <Link href={`/hr/payroll/${r.id}`} className="text-cfo-blue hover:underline">{r.runRef}</Link>
                      <span className="mt-0.5 block"><PdfLink href={`/api/pdf/hr/payroll-register?runId=${r.id}`} label="Payroll register PDF" /></span>
                    </td>
                    <td>{r.payrollMonth}</td>
                    <td className="text-[11px]">{r.division ? r.division.replaceAll('_', ' ') : 'All'}</td>
                    <td className="cfo-num">{r.employeeCount}</td>
                    <td className="cfo-num"><Money value={r.grossPayNgn} currency="NGN" /></td>
                    <td className="cfo-num"><Money value={r.payeNgn} currency="NGN" /></td>
                    <td className="cfo-num"><Money value={r.totalDeductionsNgn} currency="NGN" /></td>
                    <td className="cfo-num font-bold"><Money value={r.netPayNgn} currency="NGN" /></td>
                    <td className="cfo-num"><Money value={r.employerCostNgn} currency="NGN" /></td>
                    <td>
                      <Pill status={r.status} />
                      {r.rejectionReason && <span className="block text-[10px] text-cfo-muted">{r.rejectionReason}</span>}
                    </td>
                    <td>
                      {canPrepare && r.status === 'COMPUTED' && (
                        <DecisionForm
                          action={decidePayrollRunAction}
                          id={r.id}
                          approveValue="HR_APPROVED"
                          rejectValue="HR_REJECTED"
                          approveLabel="HR sign"
                          note
                          selfCaptured={r.hrApprovedById === session.userId}
                        />
                      )}
                      {canFinance && r.status === 'HR_APPROVED' && (
                        <DecisionForm action={decidePayrollRunAction} id={r.id} approveValue="FINANCE_APPROVED" approveLabel="Finance approve" />
                      )}
                      {canFinance && r.status === 'FINANCE_APPROVED' && (
                        <DecisionForm action={decidePayrollRunAction} id={r.id} approveValue="PAID" approveLabel="Mark paid" />
                      )}
                      {canFinance && r.status === 'PAID' && (
                        <DecisionForm action={decidePayrollRunAction} id={r.id} approveValue="CLOSED" approveLabel="Close run" />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {res.data.remittances.length > 0 && (
            <section className="cfo-card overflow-x-auto print:overflow-visible">
              <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Statutory remittances awaiting payment</h3></header>
              <table className="cfo-table">
                <thead><tr><th>Ref</th><th>Agency type</th><th>Agency</th><th>Period</th><th className="text-right">Amount</th><th>Due</th><th></th></tr></thead>
                <tbody>
                  {res.data.remittances.map((m) => (
                    <tr key={m.id}>
                      <td className="font-mono text-[11px] font-semibold">{m.remittanceRef}</td>
                      <td><Pill status={m.remittanceType} /></td>
                      <td className="text-[11px]">{m.agency}</td>
                      <td>{m.periodMonth}</td>
                      <td className="cfo-num font-bold"><Money value={m.amountNgn} currency="NGN" /></td>
                      <td>{m.dueDate.toLocaleDateString('en-GB')}</td>
                      <td className="text-[10.5px] text-cfo-muted">{canFinance ? 'Pay from the run page' : 'Finance only'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </>
      )}
    </div>
  );
}
