import type { Metadata } from 'next';
import Link from 'next/link';
import { BsPlusCircle } from 'react-icons/bs';

import DataTable from '@/components/ui/DataTable';
import DataUnavailable from '@/components/ui/DataUnavailable';
import PageHeader from '@/components/ui/PageHeader';
import Pill from '@/components/ui/Pill';
import Money from '@/components/ui/Money';
import FormShell from '@/components/forms/FormShell';
import { Field, Select, TextInput } from '@/components/forms/FormField';
import SubmitButton from '@/components/forms/SubmitButton';
import { createEmployeeAction } from '@/actions/hr';
import { requireHrOrRedirect, sessionCan } from '@/lib/session';
import { runQuery } from '@/lib/data-result';
import { db } from '@/lib/db';
import { maskAccountNumber } from '@/lib/hr/mask';

export const metadata: Metadata = { title: 'Employees' };

const DIVISIONS = ['AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ'] as const;
const BUCKETS = ['DIRECT_FACTORY', 'EXPORT_LOGISTICS', 'POULTRY_OPERATIONS', 'BIOLOGICAL_ASSET', 'ADMINISTRATIVE', 'SELLING_DISTRIBUTION'] as const;
const EMPLOYMENT_TYPES = ['FULL_TIME', 'PART_TIME', 'CASUAL_PIECE_RATE', 'CONTRACT', 'INTERN', 'NATIONAL_SERVICE'] as const;
const CHANNELS = ['BANK_TRANSFER', 'CASH', 'CHEQUE', 'MOBILE_MONEY'] as const;

export default async function HrEmployeesPage() {
  const session = await requireHrOrRedirect();
  const canCapture = sessionCan(session, 'hr.capture');

  const res = await runQuery(async () => {
    const [employees, sites, users] = await Promise.all([
      db.employee.findMany({
        orderBy: [{ employmentStatus: 'asc' }, { fullName: 'asc' }],
        take: 300,
        select: {
          id: true, employeeRef: true, fullName: true, jobTitle: true, department: true, division: true,
          employmentType: true, employmentStatus: true, laborCostBucket: true, hiredAt: true,
          baseSalaryNgn: true, housingAllowanceNgn: true, transportAllowanceNgn: true, otherAllowancesNgn: true,
          paymentChannel: true, bankName: true, bankAccountNumber: true,
        },
      }),
      db.farmSite.findMany({ where: { isActive: true }, orderBy: { siteCode: 'asc' }, select: { id: true, siteCode: true, name: true } }),
      db.user.findMany({ where: { isActive: true }, orderBy: { fullName: 'asc' }, select: { id: true, fullName: true, role: true } }),
    ]);
    return { employees, sites, users };
  }, 'Employees');

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="HR & Payroll"
        title="Employee Register"
        description="Every employee carries exactly one labour-cost bucket, which resolves to one GL account — that is how payroll charges cost without double-counting. Bank account numbers are masked in this list and revealed only on the employee's own record."
      />
      {!res.ok ? (
        <DataUnavailable message="The employee register could not be loaded." detail={res.error} />
      ) : (
        <>
          <DataTable
            columns={[
              { key: 'ref', header: 'Ref', render: (e) => <Link href={`/hr/employees/${e.id}`} className="font-mono text-[11px] font-semibold text-cfo-blue hover:underline">{e.employeeRef}</Link> },
              { key: 'name', header: 'Employee', render: (e) => <span className="font-semibold text-[12px] text-cfo-ink">{e.fullName}<span className="block text-[10.5px] font-normal text-cfo-muted">{e.jobTitle}{e.department ? ` · ${e.department}` : ''}</span></span> },
              { key: 'division', header: 'Division', render: (e) => e.division.replaceAll('_', ' ') },
              { key: 'bucket', header: 'Cost bucket', render: (e) => <span className="cfo-pill cfo-pill-slate">{e.laborCostBucket.replaceAll('_', ' ')}</span> },
              { key: 'type', header: 'Type', render: (e) => <Pill status={e.employmentType} /> },
              { key: 'gross', header: 'Gross / month', num: true, render: (e) => <Money value={Number(e.baseSalaryNgn) + Number(e.housingAllowanceNgn) + Number(e.transportAllowanceNgn) + Number(e.otherAllowancesNgn)} currency="NGN" className="font-bold" /> },
              { key: 'bank', header: 'Bank', render: (e) => <span className="text-[11px] text-cfo-muted">{e.bankName ?? '—'} · {maskAccountNumber(e.bankAccountNumber)}</span> },
              { key: 'status', header: 'Status', render: (e) => <Pill status={e.employmentStatus} /> },
            ]}
            rows={res.data.employees}
            rowKey={(e) => e.id}
            empty="No employees on the register yet."
          />

          {canCapture && (
            <section className="cfo-card p-4">
              <h3 className="mb-3 text-[13px] font-bold text-cfo-ink">Add an employee</h3>
              <FormShell action={createEmployeeAction} className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Full name"><TextInput name="fullName" required placeholder="Ada Obi" /></Field>
                <Field label="Job title"><TextInput name="jobTitle" required placeholder="Mill operator" /></Field>
                <Field label="Department"><TextInput name="department" placeholder="Production" /></Field>
                <Field label="Division">
                  <Select name="division" defaultValue="CORPORATE_HQ">{DIVISIONS.map((d) => <option key={d} value={d}>{d.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Employment type">
                  <Select name="employmentType" defaultValue="FULL_TIME">{EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{t.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Labour cost bucket">
                  <Select name="laborCostBucket" defaultValue="DIRECT_FACTORY">{BUCKETS.map((b) => <option key={b} value={b}>{b.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Hired on"><TextInput name="hiredAt" type="date" defaultValue={today} required /></Field>
                <Field label="Farm site (optional)">
                  <Select name="farmSiteId" defaultValue=""><option value="">—</option>{res.data.sites.map((s) => <option key={s.id} value={s.id}>{s.siteCode} — {s.name}</option>)}</Select>
                </Field>
                <Field label="Basic salary (NGN/month)"><TextInput name="baseSalaryNgn" type="number" step="0.01" min="0" required /></Field>
                <Field label="Housing allowance"><TextInput name="housingAllowanceNgn" type="number" step="0.01" min="0" defaultValue="0" /></Field>
                <Field label="Transport allowance"><TextInput name="transportAllowanceNgn" type="number" step="0.01" min="0" defaultValue="0" /></Field>
                <Field label="Other allowances"><TextInput name="otherAllowancesNgn" type="number" step="0.01" min="0" defaultValue="0" /></Field>
                <Field label="Payment channel">
                  <Select name="paymentChannel" defaultValue="BANK_TRANSFER">{CHANNELS.map((c) => <option key={c} value={c}>{c.replaceAll('_', ' ')}</option>)}</Select>
                </Field>
                <Field label="Bank name"><TextInput name="bankName" placeholder="First Bank" /></Field>
                <Field label="Bank account name"><TextInput name="bankAccountName" placeholder="Ada Obi" /></Field>
                <Field label="Bank account number"><TextInput name="bankAccountNumber" inputMode="numeric" /></Field>
                <Field label="NIN"><TextInput name="nin" /></Field>
                <Field label="BVN"><TextInput name="bvn" /></Field>
                <Field label="TIN"><TextInput name="tin" /></Field>
                <Field label="Pension RSA PIN"><TextInput name="pensionRsaPin" /></Field>
                <Field label="Pension PFA"><TextInput name="pensionPfa" placeholder="Stanbic IBTC" /></Field>
                <Field label="NHF number"><TextInput name="nhfNumber" /></Field>
                <Field label="Next of kin"><TextInput name="nextOfKinName" /></Field>
                <Field label="Next of kin phone"><TextInput name="nextOfKinPhone" /></Field>
                <div className="flex items-end"><SubmitButton><BsPlusCircle size={13} aria-hidden /> Add Employee</SubmitButton></div>
              </FormShell>
            </section>
          )}
        </>
      )}
    </div>
  );
}
