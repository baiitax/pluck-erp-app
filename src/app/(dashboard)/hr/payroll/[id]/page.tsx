import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import PdfLink from '@/components/ui/PdfLink';
import FormShell from '@/components/forms/FormShell';
import { Field, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { payRemittanceAction, raiseRemittancesAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { previewBucketTotals } from '@/services/hr/hr-accounting-bridge';

export const metadata: Metadata = { title: 'Payroll run' };

/**
 * One payroll run: the payslip register, the bucket accrual preview, and the
 * statutory remittance rows. Finance pays each remittance from this page,
 * which posts the liability-clearing journal.
 */
export default async function HrPayrollRunPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireHrOrRedirect();
  const canPrepare = sessionCan(session, 'payroll.prepare');
  const canFinance = sessionCan(session, 'payroll.approve');
  const { id } = await params;

  const res = await runQuery(async () => {
    const run = await db.payrollRun.findUnique({
      where: { id },
      include: {
        payslips: {
          orderBy: { payslipRef: 'asc' },
          select: {
            id: true, payslipRef: true, basicNgn: true, housingNgn: true, transportNgn: true, otherAllowancesNgn: true,
            overtimeNgn: true, pieceRateNgn: true, grossNgn: true, payeNgn: true, pensionEmployeeNgn: true, nhfNgn: true,
            loanRepaymentNgn: true, totalDeductionsNgn: true, netPayNgn: true, laborCostBucket: true, glCode: true, paymentChannel: true,
            employee: { select: { employeeRef: true, fullName: true, jobTitle: true } },
          },
        },
        remittances: { orderBy: { remittanceType: 'asc' } },
        statutoryConfig: { select: { name: true, effectiveFrom: true } },
        createdBy: { select: { fullName: true } },
        hrApprovedBy: { select: { fullName: true } },
        financeApprovedBy: { select: { fullName: true } },
        journalEntry: { select: { entryRef: true } },
      },
    });
    if (!run) return null;
    const buckets = previewBucketTotals(run.payslips.map((p) => ({ glCode: p.glCode, grossNgn: p.grossNgn })));
    return { run, buckets };
  }, 'Payroll run');

  if (!res.ok) {
    return (
      <div className="space-y-5">
        <DataUnavailable message="The payroll run could not be loaded." detail={res.error} />
      </div>
    );
  }
  if (!res.data) notFound();
  const { run, buckets } = res.data;

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={['HR & Payroll', 'Payroll', run.runRef]}
        title={run.runRef}
        description={`Payroll run for ${run.payrollMonth} — ${run.periodStart.toLocaleDateString('en-GB')} → ${run.periodEnd.toLocaleDateString('en-GB')}. Computed by ${run.createdBy.fullName}; HR signed by ${run.hrApprovedBy?.fullName ?? '—'}; Finance approved by ${run.financeApprovedBy?.fullName ?? '—'}.`}
        actions={
          <>
            <Pill status={run.status} />
            <PdfLink href={`/api/pdf/hr/payroll-register?runId=${run.id}`} label="Payroll register PDF" caption="Register PDF" />
            <PdfLink href={`/api/pdf/hr/statutory-remittance?runId=${run.id}`} label="Statutory remittance schedule PDF" caption="Remittance PDF" />
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Gross pay</p><p className="mt-1 text-[16px] font-bold tabular text-cfo-ink"><Money value={run.grossPayNgn} currency="NGN" /></p></div>
        <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Total deductions</p><p className="mt-1 text-[16px] font-bold tabular text-cfo-ink"><Money value={run.totalDeductionsNgn} currency="NGN" /></p></div>
        <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Net pay</p><p className="mt-1 text-[16px] font-bold tabular text-cfo-ink"><Money value={run.netPayNgn} currency="NGN" /></p></div>
        <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Employer cost</p><p className="mt-1 text-[16px] font-bold tabular text-cfo-ink"><Money value={run.employerCostNgn} currency="NGN" /></p></div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="cfo-card overflow-x-auto print:overflow-visible">
          <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Accrual by labour bucket</h3></header>
          <table className="cfo-table">
            <thead><tr><th>GL account</th><th className="text-right">Gross</th></tr></thead>
            <tbody>
              {buckets.length === 0 && <tr><td colSpan={2} className="text-[11.5px] text-cfo-muted">No payslips on this run.</td></tr>}
              {buckets.map((b) => (
                <tr key={b.glCode}><td className="font-mono text-[11px]">{b.glCode}</td><td className="cfo-num"><Money value={b.grossNgn} currency="NGN" /></td></tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="cfo-card overflow-x-auto print:overflow-visible">
          <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Statutory position</h3></header>
          <table className="cfo-table">
            <thead><tr><th>Head</th><th className="text-right">Amount</th></tr></thead>
            <tbody>
              <tr><td>PAYE</td><td className="cfo-num"><Money value={run.payeNgn} currency="NGN" /></td></tr>
              <tr><td>Pension (employee)</td><td className="cfo-num"><Money value={run.pensionEmployeeNgn} currency="NGN" /></td></tr>
              <tr><td>Pension (employer)</td><td className="cfo-num"><Money value={run.pensionEmployerNgn} currency="NGN" /></td></tr>
              <tr><td>NHF</td><td className="cfo-num"><Money value={run.nhfNgn} currency="NGN" /></td></tr>
              <tr><td>NSITF</td><td className="cfo-num"><Money value={run.nsitfNgn} currency="NGN" /></td></tr>
              <tr><td>ITF</td><td className="cfo-num"><Money value={run.itfNgn} currency="NGN" /></td></tr>
            </tbody>
          </table>
          <p className="border-t border-cfo-line px-4 py-2 text-[10.5px] text-cfo-muted">
            Statutory config: {run.statutoryConfig.name} (effective {run.statutoryConfig.effectiveFrom.toLocaleDateString('en-GB')}). Journal: {run.journalEntry?.entryRef ?? 'not yet posted'}.
          </p>
        </section>
      </div>

      <section className="cfo-card overflow-x-auto print:overflow-visible">
        <header className="flex items-center justify-between border-b border-cfo-line px-4 py-3">
          <h3 className="text-[13px] font-bold text-cfo-ink">Payslip register</h3>
          {canPrepare && (
            <FormShell action={raiseRemittancesAction} className="flex items-end gap-2">
              <input type="hidden" name="runId" value={run.id} />
              <SubmitButton variant="ghost">Raise remittances</SubmitButton>
            </FormShell>
          )}
        </header>
        <table className="cfo-table">
          <thead>
            <tr>
              <th>Payslip</th><th>Employee</th><th>Bucket</th><th>GL</th><th className="text-right">Basic</th>
              <th className="text-right">Allowances</th><th className="text-right">Piece-rate</th><th className="text-right">Gross</th>
              <th className="text-right">PAYE</th><th className="text-right">Pension</th><th className="text-right">NHF</th>
              <th className="text-right">Loan</th><th className="text-right">Net pay</th><th></th>
            </tr>
          </thead>
          <tbody>
            {run.payslips.length === 0 && <tr><td colSpan={14} className="text-[11.5px] text-cfo-muted">No payslips on this run.</td></tr>}
            {run.payslips.map((p) => (
              <tr key={p.id}>
                <td className="font-mono text-[11px] font-semibold">{p.payslipRef}</td>
                <td className="text-[11.5px]">{p.employee.fullName}<span className="block text-[10px] text-cfo-muted">{p.employee.employeeRef}</span></td>
                <td className="text-[10.5px]">{p.laborCostBucket.replaceAll('_', ' ')}</td>
                <td className="font-mono text-[10.5px]">{p.glCode}</td>
                <td className="cfo-num"><Money value={p.basicNgn} currency="NGN" /></td>
                <td className="cfo-num"><Money value={Number(p.housingNgn) + Number(p.transportNgn) + Number(p.otherAllowancesNgn) + Number(p.overtimeNgn)} currency="NGN" /></td>
                <td className="cfo-num"><Money value={p.pieceRateNgn} currency="NGN" /></td>
                <td className="cfo-num font-bold"><Money value={p.grossNgn} currency="NGN" /></td>
                <td className="cfo-num"><Money value={p.payeNgn} currency="NGN" /></td>
                <td className="cfo-num"><Money value={p.pensionEmployeeNgn} currency="NGN" /></td>
                <td className="cfo-num"><Money value={p.nhfNgn} currency="NGN" /></td>
                <td className="cfo-num"><Money value={p.loanRepaymentNgn} currency="NGN" /></td>
                <td className="cfo-num font-bold"><Money value={p.netPayNgn} currency="NGN" /></td>
                <td><PdfLink href={`/api/pdf/hr/payslip?payslipId=${p.id}`} label="Payslip PDF" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="cfo-card overflow-x-auto print:overflow-visible">
        <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Statutory remittances</h3></header>
        <table className="cfo-table">
          <thead><tr><th>Ref</th><th>Agency type</th><th>Agency</th><th className="text-right">Amount</th><th>Due</th><th>Remitted</th><th>Status</th><th>Pay</th></tr></thead>
          <tbody>
            {run.remittances.length === 0 && <tr><td colSpan={8} className="text-[11.5px] text-cfo-muted">No remittance rows yet — raise them once the run is approved.</td></tr>}
            {run.remittances.map((m) => (
              <tr key={m.id}>
                <td className="font-mono text-[11px] font-semibold">{m.remittanceRef}</td>
                <td><Pill status={m.remittanceType} /></td>
                <td className="text-[11px]">{m.agency}</td>
                <td className="cfo-num font-bold"><Money value={m.amountNgn} currency="NGN" /></td>
                <td>{m.dueDate.toLocaleDateString('en-GB')}</td>
                <td>{m.remittanceDate ? m.remittanceDate.toLocaleDateString('en-GB') : '—'}</td>
                <td><Pill status={m.status} /></td>
                <td>
                  {canFinance && m.status === 'PENDING' ? (
                    <FormShell action={payRemittanceAction} className="flex items-end gap-1.5">
                      <input type="hidden" name="id" value={m.id} />
                      <div className="w-[120px]"><Field label="Date"><TextInput name="remittanceDate" type="date" defaultValue={new Date().toISOString().slice(0, 10)} required /></Field></div>
                      <div className="w-[120px]"><Field label="Ref"><TextInput name="paymentReference" placeholder="Bank ref" required /></Field></div>
                      <SubmitButton variant="success">Pay</SubmitButton>
                    </FormShell>
                  ) : (
                    <span className="text-[10.5px] text-cfo-muted">{m.status === 'PENDING' ? 'Finance only' : m.paymentReference ?? '—'}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <p className="text-[11px] text-cfo-muted">
        <Link href="/hr/payroll" className="text-cfo-blue hover:underline">← Back to payroll runs</Link>
        {' · '}
        <span>Session guard: {session.role.replaceAll('_', ' ')} (can prepare: {String(canPrepare)}, can release money: {String(canFinance)}).</span>
      </p>
    </div>
  );
}
