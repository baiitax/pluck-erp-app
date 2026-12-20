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
import { computePayrollRunAction, createStatutoryConfigAction, decidePayrollRunAction, setStatutoryConfigActiveAction } from '@/actions/hr';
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
      db.payrollStatutoryConfig.findMany({ orderBy: [{ isActive: 'desc' }, { effectiveFrom: 'desc' }], select: { id: true, name: true, effectiveFrom: true, effectiveTo: true, isActive: true, pensionEmployeeRatePct: true, pensionEmployerRatePct: true, nhfRatePct: true, nsitfRatePct: true, itfRatePct: true, rentReliefRatePct: true, rentReliefCapAnnualNgn: true, minimumWageNgn: true, taxBands: { orderBy: { bandOrder: 'asc' }, select: { id: true, bandOrder: true, lowerBoundAnnualNgn: true, upperBoundAnnualNgn: true, ratePct: true } } } }),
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
                Statutory configuration in force: {res.data.configs.filter((c) => c.isActive).map((c) => `${c.name} (from ${c.effectiveFrom.toLocaleDateString('en-GB')})`).join(' · ') || 'none — the CFO/Director must save one before a run can compute.'}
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

          <section className="cfo-card overflow-x-auto print:overflow-visible">
            <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Statutory parameters in force</h3></header>
            <table className="cfo-table">
              <thead>
                <tr>
                  <th>Configuration</th><th>Effective</th><th>Active</th>
                  <th className="text-right">Pension EE %</th><th className="text-right">Pension ER %</th>
                  <th className="text-right">NHF %</th><th className="text-right">NSITF %</th><th className="text-right">ITF %</th>
                  <th className="text-right">Rent relief %</th><th className="text-right">Cap (annual)</th><th className="text-right">Min wage</th>
                  <th>PAYE bands</th><th></th>
                </tr>
              </thead>
              <tbody>
                {res.data.configs.length === 0 && <tr><td colSpan={13} className="text-[11.5px] text-cfo-muted">No statutory configuration exists yet — payroll cannot compute until one is saved.</td></tr>}
                {res.data.configs.map((c) => (
                  <tr key={c.id}>
                    <td className="text-[11.5px] font-semibold text-cfo-ink">{c.name}</td>
                    <td className="text-[11px]">{c.effectiveFrom.toLocaleDateString('en-GB')}{c.effectiveTo ? ` → ${c.effectiveTo.toLocaleDateString('en-GB')}` : ' → open'}</td>
                    <td><Pill status={c.isActive ? 'ACTIVE' : 'CLOSED'} /></td>
                    <td className="cfo-num">{Number(c.pensionEmployeeRatePct).toFixed(2)}</td>
                    <td className="cfo-num">{Number(c.pensionEmployerRatePct).toFixed(2)}</td>
                    <td className="cfo-num">{Number(c.nhfRatePct).toFixed(2)}</td>
                    <td className="cfo-num">{Number(c.nsitfRatePct).toFixed(2)}</td>
                    <td className="cfo-num">{Number(c.itfRatePct).toFixed(2)}</td>
                    <td className="cfo-num">{Number(c.rentReliefRatePct).toFixed(2)}</td>
                    <td className="cfo-num"><Money value={c.rentReliefCapAnnualNgn} currency="NGN" /></td>
                    <td className="cfo-num"><Money value={c.minimumWageNgn} currency="NGN" /></td>
                    <td className="text-[10.5px] text-cfo-muted">
                      {c.taxBands.map((b) => `₦${Number(b.lowerBoundAnnualNgn).toLocaleString()}${b.upperBoundAnnualNgn ? `–₦${Number(b.upperBoundAnnualNgn).toLocaleString()}` : '+'} @ ${Number(b.ratePct).toFixed(0)}%`).join(' · ')}
                    </td>
                    <td>
                      {canFinance && (
                        <FormShell action={setStatutoryConfigActiveAction} className="flex items-end gap-2">
                          <input type="hidden" name="id" value={c.id} />
                          <input type="hidden" name="isActive" value={String(!c.isActive)} />
                          <SubmitButton variant="ghost">{c.isActive ? 'Retire' : 'Activate'}</SubmitButton>
                        </FormShell>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {canFinance && (
            <section className="cfo-card p-4">
              <h3 className="mb-1 text-[13px] font-bold text-cfo-ink">Save a statutory configuration</h3>
              <p className="mb-3 text-[11px] text-cfo-muted">
                Current law as the CFO records it: PAYE bands must tile the income line with no gap and no overlap, only the top band is open-ended, and saving from a date closes any earlier open-ended configuration the day before. Every change is audit-logged — nothing here is hard-coded in the payroll engine.
              </p>
              <FormShell action={createStatutoryConfigAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Configuration name"><TextInput name="name" required placeholder="Nigeria Tax Act 2025" /></Field>
                <Field label="Effective from"><TextInput name="effectiveFrom" type="date" defaultValue={today} required /></Field>
                <Field label="Effective to" hint="Blank = open-ended"><TextInput name="effectiveTo" type="date" /></Field>
                <Field label="Minimum wage (NGN)"><TextInput name="minimumWageNgn" type="number" step="0.01" min="0" defaultValue="70000" /></Field>
                <Field label="Pension employee %"><TextInput name="pensionEmployeeRatePct" type="number" step="0.01" min="0" max="100" defaultValue="8" /></Field>
                <Field label="Pension employer %"><TextInput name="pensionEmployerRatePct" type="number" step="0.01" min="0" max="100" defaultValue="10" /></Field>
                <Field label="NHF %"><TextInput name="nhfRatePct" type="number" step="0.01" min="0" max="100" defaultValue="2.5" /></Field>
                <Field label="NSITF %"><TextInput name="nsitfRatePct" type="number" step="0.01" min="0" max="100" defaultValue="1" /></Field>
                <Field label="ITF %"><TextInput name="itfRatePct" type="number" step="0.01" min="0" max="100" defaultValue="1" /></Field>
                <Field label="Rent relief %"><TextInput name="rentReliefRatePct" type="number" step="0.01" min="0" max="100" defaultValue="20" /></Field>
                <Field label="Rent relief cap (annual NGN)"><TextInput name="rentReliefCapAnnualNgn" type="number" step="0.01" min="0" defaultValue="500000" /></Field>
                <Field label="Notes"><TextInput name="notes" placeholder="Source of the rates" /></Field>
                <Field label="Band 1 lower" hint="First band must start at 0"><TextInput name="bandLower" type="number" step="0.01" min="0" defaultValue="0" /></Field>
                <Field label="Band 1 upper" hint="Blank = open-ended top band"><TextInput name="bandUpper" type="number" step="0.01" min="0" defaultValue="800000" /></Field>
                <Field label="Band 1 rate %"><TextInput name="bandRate" type="number" step="0.01" min="0" max="100" defaultValue="0" /></Field>
                <div className="hidden lg:block" />
                <Field label="Band 2 lower"><TextInput name="bandLower" type="number" step="0.01" min="0" defaultValue="800000" /></Field>
                <Field label="Band 2 upper"><TextInput name="bandUpper" type="number" step="0.01" min="0" defaultValue="3000000" /></Field>
                <Field label="Band 2 rate %"><TextInput name="bandRate" type="number" step="0.01" min="0" max="100" defaultValue="15" /></Field>
                <div className="hidden lg:block" />
                <Field label="Band 3 lower"><TextInput name="bandLower" type="number" step="0.01" min="0" defaultValue="3000000" /></Field>
                <Field label="Band 3 upper"><TextInput name="bandUpper" type="number" step="0.01" min="0" defaultValue="12000000" /></Field>
                <Field label="Band 3 rate %"><TextInput name="bandRate" type="number" step="0.01" min="0" max="100" defaultValue="18" /></Field>
                <div className="hidden lg:block" />
                <Field label="Band 4 lower"><TextInput name="bandLower" type="number" step="0.01" min="0" defaultValue="12000000" /></Field>
                <Field label="Band 4 upper"><TextInput name="bandUpper" type="number" step="0.01" min="0" defaultValue="25000000" /></Field>
                <Field label="Band 4 rate %"><TextInput name="bandRate" type="number" step="0.01" min="0" max="100" defaultValue="21" /></Field>
                <div className="hidden lg:block" />
                <Field label="Band 5 lower"><TextInput name="bandLower" type="number" step="0.01" min="0" defaultValue="25000000" /></Field>
                <Field label="Band 5 upper"><TextInput name="bandUpper" type="number" step="0.01" min="0" defaultValue="50000000" /></Field>
                <Field label="Band 5 rate %"><TextInput name="bandRate" type="number" step="0.01" min="0" max="100" defaultValue="23" /></Field>
                <div className="hidden lg:block" />
                <Field label="Band 6 lower"><TextInput name="bandLower" type="number" step="0.01" min="0" defaultValue="50000000" /></Field>
                <Field label="Band 6 upper" hint="Leave blank — top band"><TextInput name="bandUpper" /></Field>
                <Field label="Band 6 rate %"><TextInput name="bandRate" type="number" step="0.01" min="0" max="100" defaultValue="25" /></Field>
                <div className="flex items-end"><SubmitButton>Save Configuration</SubmitButton></div>
              </FormShell>
            </section>
          )}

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
