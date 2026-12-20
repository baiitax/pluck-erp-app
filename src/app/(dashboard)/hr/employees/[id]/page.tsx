import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import PdfLink from '@/components/ui/PdfLink';
import { requireHrOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { maskAccountNumber, maskBvn, maskNin, maskRsaPin, maskPhone } from '@/lib/hr/mask';

export const metadata: Metadata = { title: 'Employee' };

/**
 * One employee's HR master record. The identifiers (NIN, BVN, RSA PIN, bank
 * account) are shown masked here too — the only place a full value is ever
 * visible is the database; the PDF prints the masked form.
 */
export default async function HrEmployeeDetailPage({ params }: { params: Promise<{ id: string }> }) {
  await requireHrOrRedirect();
  const { id } = await params;

  const res = await runQuery(async () => {
    const employee = await db.employee.findUnique({
      where: { id },
      include: {
        farmSite: { select: { siteCode: true, name: true } },
        guarantors: { orderBy: { createdAt: 'desc' }, take: 10 },
        kycDocuments: { orderBy: { createdAt: 'desc' }, take: 20 },
        payslips: {
          orderBy: { createdAt: 'desc' },
          take: 12,
          select: { id: true, payslipRef: true, grossNgn: true, netPayNgn: true, payeNgn: true, createdAt: true, payrollRun: { select: { payrollMonth: true, status: true } } },
        },
        leaveRequests: { orderBy: { startDate: 'desc' }, take: 10, select: { id: true, leaveRef: true, leaveType: true, startDate: true, endDate: true, daysRequested: true, status: true } },
        loans: { orderBy: { requestedAt: 'desc' }, take: 10, select: { id: true, loanRef: true, loanType: true, principalNgn: true, outstandingNgn: true, status: true } },
        offboardingCases: { orderBy: { createdAt: 'desc' }, take: 3, select: { id: true, offboardingRef: true, status: true, lastWorkingDay: true } },
      },
    });
    if (!employee) return null;
    return { employee };
  }, 'Employee detail');

  if (!res.ok) {
    return (
      <div className="space-y-5">
        <DataUnavailable message="The employee record could not be loaded." detail={res.error} />
      </div>
    );
  }
  if (!res.data) notFound();
  const e = res.data.employee;
  const gross = Number(e.baseSalaryNgn) + Number(e.housingAllowanceNgn) + Number(e.transportAllowanceNgn) + Number(e.otherAllowancesNgn);

  return (
    <div className="space-y-5">
      <PageHeader
        breadcrumb={['HR & Payroll', 'Employees', e.employeeRef]}
        title={e.fullName}
        description={`${e.jobTitle}${e.department ? ` · ${e.department}` : ''} · ${e.division.replaceAll('_', ' ')} · ${e.employmentType.replaceAll('_', ' ')}`}
        actions={
          <>
            <Pill status={e.employmentStatus} />
            <PdfLink href={`/api/pdf/hr/employee-record?employeeId=${e.id}`} label="Employee record PDF" caption="Employee record PDF" />
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="cfo-card cfo-card-pad">
          <p className="cfo-kpi-label">Gross monthly</p>
          <p className="mt-1 text-[16px] font-bold tabular text-cfo-ink"><Money value={gross} currency="NGN" /></p>
        </div>
        <div className="cfo-card cfo-card-pad">
          <p className="cfo-kpi-label">Cost bucket</p>
          <p className="mt-1 text-[12px] font-bold text-cfo-ink">{e.laborCostBucket.replaceAll('_', ' ')}</p>
        </div>
        <div className="cfo-card cfo-card-pad">
          <p className="cfo-kpi-label">Hired</p>
          <p className="mt-1 text-[12px] font-bold text-cfo-ink">{e.hiredAt.toLocaleDateString('en-GB')}</p>
        </div>
        <div className="cfo-card cfo-card-pad">
          <p className="cfo-kpi-label">Payment channel</p>
          <p className="mt-1 text-[12px] font-bold text-cfo-ink">{e.paymentChannel.replaceAll('_', ' ')}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="cfo-card">
          <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Statutory & bank (masked)</h3></header>
          <dl className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2">
            <div><dt className="cfo-kpi-label">NIN</dt><dd className="font-mono text-[11.5px] text-cfo-ink">{maskNin(e.nin)}</dd></div>
            <div><dt className="cfo-kpi-label">BVN</dt><dd className="font-mono text-[11.5px] text-cfo-ink">{maskBvn(e.bvn)}</dd></div>
            <div><dt className="cfo-kpi-label">TIN</dt><dd className="font-mono text-[11.5px] text-cfo-ink">{e.tin ?? '—'}</dd></div>
            <div><dt className="cfo-kpi-label">RSA PIN</dt><dd className="font-mono text-[11.5px] text-cfo-ink">{maskRsaPin(e.pensionRsaPin)}</dd></div>
            <div><dt className="cfo-kpi-label">PFA</dt><dd className="text-[11.5px] text-cfo-ink">{e.pensionPfa ?? '—'}</dd></div>
            <div><dt className="cfo-kpi-label">NHF number</dt><dd className="font-mono text-[11.5px] text-cfo-ink">{e.nhfNumber ?? '—'}</dd></div>
            <div><dt className="cfo-kpi-label">Pension exempt</dt><dd className="text-[11.5px] text-cfo-ink">{e.isPensionExempt ? 'Yes' : 'No'}</dd></div>
            <div><dt className="cfo-kpi-label">NHF exempt</dt><dd className="text-[11.5px] text-cfo-ink">{e.isNhfExempt ? 'Yes' : 'No'}</dd></div>
            <div><dt className="cfo-kpi-label">Bank</dt><dd className="text-[11.5px] text-cfo-ink">{e.bankName ?? '—'} · {maskAccountNumber(e.bankAccountNumber)}</dd></div>
            <div><dt className="cfo-kpi-label">Account name</dt><dd className="text-[11.5px] text-cfo-ink">{e.bankAccountName ?? '—'}</dd></div>
          </dl>
        </section>

        <section className="cfo-card">
          <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Contact & next of kin</h3></header>
          <dl className="grid grid-cols-1 gap-2 p-4 sm:grid-cols-2">
            <div><dt className="cfo-kpi-label">Phone</dt><dd className="text-[11.5px] text-cfo-ink">{maskPhone(e.phone)}</dd></div>
            <div><dt className="cfo-kpi-label">Email</dt><dd className="text-[11.5px] text-cfo-ink">{e.email ?? '—'}</dd></div>
            <div className="sm:col-span-2"><dt className="cfo-kpi-label">Address</dt><dd className="text-[11.5px] text-cfo-ink">{e.address ?? '—'}</dd></div>
            <div><dt className="cfo-kpi-label">Next of kin</dt><dd className="text-[11.5px] text-cfo-ink">{e.nextOfKinName ?? '—'}</dd></div>
            <div><dt className="cfo-kpi-label">Next of kin phone</dt><dd className="text-[11.5px] text-cfo-ink">{maskPhone(e.nextOfKinPhone)}</dd></div>
            <div><dt className="cfo-kpi-label">Farm site</dt><dd className="text-[11.5px] text-cfo-ink">{e.farmSite ? `${e.farmSite.siteCode} — ${e.farmSite.name}` : '—'}</dd></div>
            <div><dt className="cfo-kpi-label">Guarantors on file</dt><dd className="text-[11.5px] text-cfo-ink">{e.guarantors.length}</dd></div>
          </dl>
        </section>
      </div>

      <section className="cfo-card overflow-x-auto print:overflow-visible">
        <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Recent payslips</h3></header>
        <table className="cfo-table">
          <thead><tr><th>Ref</th><th>Month</th><th className="text-right">Gross</th><th className="text-right">PAYE</th><th className="text-right">Net pay</th><th>Run</th><th></th></tr></thead>
          <tbody>
            {e.payslips.length === 0 && <tr><td colSpan={7} className="text-[11.5px] text-cfo-muted">No payslips yet.</td></tr>}
            {e.payslips.map((p) => (
              <tr key={p.id}>
                <td className="font-mono text-[11px] font-semibold">{p.payslipRef}</td>
                <td>{p.payrollRun.payrollMonth}</td>
                <td className="cfo-num"><Money value={p.grossNgn} currency="NGN" /></td>
                <td className="cfo-num"><Money value={p.payeNgn} currency="NGN" /></td>
                <td className="cfo-num font-bold"><Money value={p.netPayNgn} currency="NGN" /></td>
                <td><Pill status={p.payrollRun.status} /></td>
                <td><PdfLink href={`/api/pdf/hr/payslip?payslipId=${p.id}`} label="Payslip PDF" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="cfo-card overflow-x-auto print:overflow-visible">
          <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Leave history</h3></header>
          <table className="cfo-table">
            <thead><tr><th>Ref</th><th>Type</th><th>Window</th><th className="text-right">Days</th><th>Status</th></tr></thead>
            <tbody>
              {e.leaveRequests.length === 0 && <tr><td colSpan={5} className="text-[11.5px] text-cfo-muted">No leave requests.</td></tr>}
              {e.leaveRequests.map((l) => (
                <tr key={l.id}>
                  <td className="font-mono text-[11px] font-semibold">{l.leaveRef}</td>
                  <td>{l.leaveType}</td>
                  <td className="text-[11px]">{l.startDate.toLocaleDateString('en-GB')} → {l.endDate.toLocaleDateString('en-GB')}</td>
                  <td className="cfo-num">{Number(l.daysRequested).toFixed(1)}</td>
                  <td><Pill status={l.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="cfo-card overflow-x-auto print:overflow-visible">
          <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">Loans & advances</h3></header>
          <table className="cfo-table">
            <thead><tr><th>Ref</th><th>Type</th><th className="text-right">Principal</th><th className="text-right">Outstanding</th><th>Status</th></tr></thead>
            <tbody>
              {e.loans.length === 0 && <tr><td colSpan={5} className="text-[11.5px] text-cfo-muted">No loans on record.</td></tr>}
              {e.loans.map((l) => (
                <tr key={l.id}>
                  <td className="font-mono text-[11px] font-semibold"><Link href="/hr/loans-advances" className="text-cfo-blue hover:underline">{l.loanRef}</Link></td>
                  <td className="text-[11.5px]">{l.loanType.replaceAll('_', ' ')}</td>
                  <td className="cfo-num"><Money value={l.principalNgn} currency="NGN" /></td>
                  <td className="cfo-num"><Money value={l.outstandingNgn} currency="NGN" /></td>
                  <td><Pill status={l.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </div>

      {e.offboardingCases.length > 0 && (
        <section className="cfo-card p-4">
          <h3 className="mb-2 text-[13px] font-bold text-cfo-ink">Exit cases</h3>
          <ul className="space-y-1 text-[11.5px]">
            {e.offboardingCases.map((o) => (
              <li key={o.id} className="flex items-center gap-2">
                <span className="font-mono font-semibold">{o.offboardingRef}</span>
                <Pill status={o.status} />
                <span className="text-cfo-muted">last working day {o.lastWorkingDay.toLocaleDateString('en-GB')}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
