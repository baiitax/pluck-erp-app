import type { Metadata } from 'next';

import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import PdfLink from '@/components/ui/PdfLink';
import FormShell from '@/components/forms/FormShell';
import { Field, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { updateMyHrAction } from '@/actions/hr';
import { requireMyHrOrRedirect } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { maskAccountNumber, maskBvn, maskNin, maskRsaPin } from '@/lib/hr/mask';

export const metadata: Metadata = { title: 'My HR Record' };

/**
 * Self-service. The Employee row is resolved from `session.userId` only — never
 * from a form field — so a user can only ever see and edit their own record.
 * A login with no Employee row gets an honest empty state, not another
 * person's data.
 */
export default async function MyHrPage() {
  const session = await requireMyHrOrRedirect();

  const res = await runQuery(async () => {
    const employee = await db.employee.findUnique({
      where: { userId: session.userId },
      include: {
        farmSite: { select: { siteCode: true, name: true } },
        payslips: {
          orderBy: { createdAt: 'desc' },
          take: 6,
          select: { id: true, payslipRef: true, grossNgn: true, payeNgn: true, netPayNgn: true, payrollRun: { select: { payrollMonth: true, status: true } } },
        },
        leaveRequests: { orderBy: { startDate: 'desc' }, take: 6, select: { id: true, leaveRef: true, leaveType: true, startDate: true, endDate: true, status: true } },
        loans: { orderBy: { requestedAt: 'desc' }, take: 4, select: { id: true, loanRef: true, principalNgn: true, outstandingNgn: true, status: true } },
      },
    });
    return { employee };
  }, 'My HR record');

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Self-Service"
        title="My HR Record"
        description="Your own employee record: your payslips, leave history and loan position. You may update your contact and bank details here; salary, cost bucket and employment status are HR-controlled and can only be changed by the people desk."
      />
      {!res.ok ? (
        <DataUnavailable message="Your HR record could not be loaded." detail={res.error} />
      ) : !res.data.employee ? (
        <div className="cfo-card p-6 text-center">
          <p className="text-[13px] font-bold text-cfo-ink">No employee record linked to your login</p>
          <p className="mx-auto mt-1 max-w-md text-[12px] text-cfo-muted">
            Your account is not yet tied to an employee file. Signed in as {session.fullName} ({session.email}). Ask HR to link your login to your employee record — a user without one sees this page and nothing else.
          </p>
        </div>
      ) : (
        (() => {
          const e = res.data.employee;
          const gross = Number(e.baseSalaryNgn) + Number(e.housingAllowanceNgn) + Number(e.transportAllowanceNgn) + Number(e.otherAllowancesNgn);
          return (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Employee</p><p className="mt-1 text-[13px] font-bold text-cfo-ink">{e.fullName}<span className="block font-mono text-[10.5px] font-normal text-cfo-muted">{e.employeeRef}</span></p></div>
                <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Job title</p><p className="mt-1 text-[13px] font-bold text-cfo-ink">{e.jobTitle}</p><p className="text-[10.5px] text-cfo-muted">{e.department ?? '—'} · {e.division.replaceAll('_', ' ')}</p></div>
                <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Gross monthly</p><p className="mt-1 text-[16px] font-bold tabular text-cfo-ink"><Money value={gross} currency="NGN" /></p></div>
                <div className="cfo-card cfo-card-pad"><p className="cfo-kpi-label">Status</p><p className="mt-1"><Pill status={e.employmentStatus} /></p></div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <section className="cfo-card overflow-x-auto print:overflow-visible">
                  <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">My payslips</h3></header>
                  <table className="cfo-table">
                    <thead><tr><th>Ref</th><th>Month</th><th className="text-right">Gross</th><th className="text-right">PAYE</th><th className="text-right">Net pay</th><th></th></tr></thead>
                    <tbody>
                      {e.payslips.length === 0 && <tr><td colSpan={6} className="text-[11.5px] text-cfo-muted">No payslips yet.</td></tr>}
                      {e.payslips.map((p) => (
                        <tr key={p.id}>
                          <td className="font-mono text-[11px] font-semibold">{p.payslipRef}</td>
                          <td>{p.payrollRun.payrollMonth}</td>
                          <td className="cfo-num"><Money value={p.grossNgn} currency="NGN" /></td>
                          <td className="cfo-num"><Money value={p.payeNgn} currency="NGN" /></td>
                          <td className="cfo-num font-bold"><Money value={p.netPayNgn} currency="NGN" /></td>
                          <td><PdfLink href={`/api/pdf/hr/payslip?payslipId=${p.id}`} label="Payslip PDF" /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>

                <section className="cfo-card overflow-x-auto print:overflow-visible">
                  <header className="border-b border-cfo-line px-4 py-3"><h3 className="text-[13px] font-bold text-cfo-ink">My leave & loans</h3></header>
                  <table className="cfo-table">
                    <thead><tr><th>Ref</th><th>Detail</th><th>Status</th></tr></thead>
                    <tbody>
                      {e.leaveRequests.map((l) => (
                        <tr key={l.id}>
                          <td className="font-mono text-[11px] font-semibold">{l.leaveRef}</td>
                          <td className="text-[11px]">{l.leaveType} · {l.startDate.toLocaleDateString('en-GB')} → {l.endDate.toLocaleDateString('en-GB')}</td>
                          <td><Pill status={l.status} /></td>
                        </tr>
                      ))}
                      {e.loans.map((l) => (
                        <tr key={l.id}>
                          <td className="font-mono text-[11px] font-semibold">{l.loanRef}</td>
                          <td className="text-[11px]">Loan · outstanding <Money value={l.outstandingNgn} currency="NGN" /></td>
                          <td><Pill status={l.status} /></td>
                        </tr>
                      ))}
                      {e.leaveRequests.length === 0 && e.loans.length === 0 && (
                        <tr><td colSpan={3} className="text-[11.5px] text-cfo-muted">No leave or loan records yet.</td></tr>
                      )}
                    </tbody>
                  </table>
                </section>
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
                    <div><dt className="cfo-kpi-label">Bank</dt><dd className="text-[11.5px] text-cfo-ink">{e.bankName ?? '—'} · {maskAccountNumber(e.bankAccountNumber)}</dd></div>
                    <div><dt className="cfo-kpi-label">Cost bucket</dt><dd className="text-[11.5px] text-cfo-ink">{e.laborCostBucket.replaceAll('_', ' ')}</dd></div>
                    <div><dt className="cfo-kpi-label">Farm site</dt><dd className="text-[11.5px] text-cfo-ink">{e.farmSite ? `${e.farmSite.siteCode} — ${e.farmSite.name}` : '—'}</dd></div>
                  </dl>
                </section>

                <section className="cfo-card p-4">
                  <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Update my contact & bank details</h3>
                  <FormShell action={updateMyHrAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label="Phone"><TextInput name="phone" defaultValue={e.phone ?? ''} /></Field>
                    <Field label="Bank name"><TextInput name="bankName" defaultValue={e.bankName ?? ''} /></Field>
                    <Field label="Bank account name"><TextInput name="bankAccountName" defaultValue={e.bankAccountName ?? ''} /></Field>
                    <Field label="Bank account number"><TextInput name="bankAccountNumber" defaultValue={e.bankAccountNumber ?? ''} inputMode="numeric" /></Field>
                    <Field label="Next of kin"><TextInput name="nextOfKinName" defaultValue={e.nextOfKinName ?? ''} /></Field>
                    <Field label="Next of kin phone"><TextInput name="nextOfKinPhone" defaultValue={e.nextOfKinPhone ?? ''} /></Field>
                    <div className="sm:col-span-2"><Field label="Address"><TextInput name="address" defaultValue={e.address ?? ''} /></Field></div>
                    <div className="flex items-end sm:col-span-2"><SubmitButton>Save Changes</SubmitButton></div>
                  </FormShell>
                  <p className="mt-2 text-[10.5px] text-cfo-muted">
                    Only your own record is written — the server resolves your employee file from your signed-in session, not from this form.
                  </p>
                </section>
              </div>
            </>
          );
        })()
      )}
    </div>
  );
}
