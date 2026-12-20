import type { Metadata } from 'next';
import Link from 'next/link';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import { requireHrOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { moneyCompact } from '@/lib/money';

export const metadata: Metadata = { title: 'HR Dashboard' };

/**
 * The people desk landing page: headcount, payroll position, and the queues
 * that need a signature. Every tile links through to the page that acts on it.
 */
export default async function HrDashboardPage() {
  await requireHrOrRedirect();

  const res = await runQuery(async () => {
    const [headcount, byBucket, latestRun, pendingLeave, pendingSheets, pendingLoans, openExits, openCases, draftRequisitions] = await Promise.all([
      db.employee.count({ where: { employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] } } }),
      db.employee.groupBy({ by: ['laborCostBucket'], where: { employmentStatus: { notIn: ['TERMINATED', 'RESIGNED', 'RETIRED'] } }, _count: { _all: true } }),
      db.payrollRun.findFirst({
        orderBy: [{ payrollMonth: 'desc' }, { createdAt: 'desc' }],
        select: { id: true, runRef: true, payrollMonth: true, status: true, employeeCount: true, grossPayNgn: true, netPayNgn: true, payeNgn: true },
      }),
      db.leaveRequest.count({ where: { status: { in: ['SUBMITTED', 'HOD_REVIEW', 'HR_REVIEW'] } } }),
      db.pieceRateWorkSheet.count({ where: { status: 'PENDING' } }),
      db.staffLoan.count({ where: { status: { in: ['PENDING', 'APPROVED'] } } }),
      db.offboardingCase.count({ where: { status: { notIn: ['COMPLETED', 'CANCELLED'] } } }),
      db.disciplinaryCase.count({ where: { status: { notIn: ['CLOSED'] } } }),
      db.jobRequisition.count({ where: { status: { in: ['DRAFT', 'SUBMITTED'] } } }),
    ]);
    return { headcount, byBucket, latestRun, pendingLeave, pendingSheets, pendingLoans, openExits, openCases, draftRequisitions };
  }, 'HR dashboard');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="HR Dashboard"
        description="The people desk: headcount by labour-cost bucket, the current payroll position, and every queue waiting on an approval signature."
      />
      {!res.ok ? (
        <DataUnavailable message="The HR dashboard could not be loaded." detail={res.error} />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="cfo-card cfo-card-pad">
              <p className="cfo-kpi-label">Active employees</p>
              <p className="mt-1 text-[18px] font-bold tabular text-cfo-ink">{res.data.headcount}</p>
            </div>
            <Link href="/hr/piece-rate" className="cfo-card cfo-card-pad block">
              <p className="cfo-kpi-label">Piece-rate sheets pending</p>
              <p className="mt-1 text-[18px] font-bold tabular text-cfo-ink">{res.data.pendingSheets}</p>
            </Link>
            <Link href="/hr/leave" className="cfo-card cfo-card-pad block">
              <p className="cfo-kpi-label">Leave awaiting review</p>
              <p className="mt-1 text-[18px] font-bold tabular text-cfo-ink">{res.data.pendingLeave}</p>
            </Link>
            <Link href="/hr/loans-advances" className="cfo-card cfo-card-pad block">
              <p className="cfo-kpi-label">Loans in flight</p>
              <p className="mt-1 text-[18px] font-bold tabular text-cfo-ink">{res.data.pendingLoans}</p>
            </Link>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <section className="cfo-card lg:col-span-2">
              <header className="border-b border-cfo-line px-4 py-3">
                <h3 className="text-[13px] font-bold text-cfo-ink">Latest payroll run</h3>
              </header>
              <div className="p-4">
                {res.data.latestRun ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/hr/payroll/${res.data.latestRun.id}`} className="font-mono text-[12px] font-semibold text-cfo-blue hover:underline">
                        {res.data.latestRun.runRef}
                      </Link>
                      <span className="text-[11.5px] text-cfo-muted">{res.data.latestRun.payrollMonth}</span>
                      <Pill status={res.data.latestRun.status} />
                      <span className="text-[11.5px] text-cfo-muted">{res.data.latestRun.employeeCount} employee(s)</span>
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                      <div>
                        <p className="cfo-kpi-label">Gross</p>
                        <p className="mt-0.5 text-[15px] font-bold tabular text-cfo-ink">{moneyCompact(res.data.latestRun.grossPayNgn, 'NGN')}</p>
                      </div>
                      <div>
                        <p className="cfo-kpi-label">Net pay</p>
                        <p className="mt-0.5 text-[15px] font-bold tabular text-cfo-ink">{moneyCompact(res.data.latestRun.netPayNgn, 'NGN')}</p>
                      </div>
                      <div>
                        <p className="cfo-kpi-label">PAYE</p>
                        <p className="mt-0.5 text-[15px] font-bold tabular text-cfo-ink">{moneyCompact(res.data.latestRun.payeNgn, 'NGN')}</p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-[12px] text-cfo-muted">
                    No payroll run has been computed yet. <Link href="/hr/payroll" className="text-cfo-blue hover:underline">Start one on the Payroll page.</Link>
                  </p>
                )}
              </div>
            </section>

            <section className="cfo-card overflow-x-auto print:overflow-visible">
              <header className="border-b border-cfo-line px-4 py-3">
                <h3 className="text-[13px] font-bold text-cfo-ink">Headcount by cost bucket</h3>
              </header>
              <table className="cfo-table">
                <thead><tr><th>Bucket</th><th className="text-right">Staff</th></tr></thead>
                <tbody>
                  {res.data.byBucket.map((b) => (
                    <tr key={b.laborCostBucket}>
                      <td className="text-[11.5px]">{b.laborCostBucket.replaceAll('_', ' ')}</td>
                      <td className="cfo-num font-bold">{b._count._all}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Link href="/hr/offboarding" className="cfo-card cfo-card-pad block">
              <p className="cfo-kpi-label">Open exit cases</p>
              <p className="mt-1 text-[18px] font-bold tabular text-cfo-ink">{res.data.openExits}</p>
            </Link>
            <Link href="/hr/relations" className="cfo-card cfo-card-pad block">
              <p className="cfo-kpi-label">Open disciplinary cases</p>
              <p className="mt-1 text-[18px] font-bold tabular text-cfo-ink">{res.data.openCases}</p>
            </Link>
            <Link href="/hr/recruitment" className="cfo-card cfo-card-pad block">
              <p className="cfo-kpi-label">Requisitions in draft / review</p>
              <p className="mt-1 text-[18px] font-bold tabular text-cfo-ink">{res.data.draftRequisitions}</p>
            </Link>
            <Link href="/hr/employees" className="cfo-card cfo-card-pad block">
              <p className="cfo-kpi-label">Employee register</p>
              <p className="mt-1 text-[15px] font-bold text-cfo-blue">Open →</p>
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
