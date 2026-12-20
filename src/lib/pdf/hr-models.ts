/**
 * ============================================================================
 *  HR PDF MODELS — the six HR documents, as data
 * ---------------------------------------------------------------------------
 *  Each builder reads the same tables / calls the same engine the /hr pages
 *  use and returns an `AccountingPdfModel`, which `AccountingReportPdf`
 *  renders on the Pluck Agro letterhead. So a printed payslip and the payslip
 *  row on screen cannot disagree.
 *
 *    payslip                 — one employee's payslip (PSL-YYYY-NNNN)
 *    payroll-register        — a run's full employee register with totals
 *    statutory-remittance    — a run's five agency liabilities + due dates
 *    employee-record         — one employee's HR master record
 *    leave-approval          — one leave request with its relief handover
 *    loan-statement          — one staff loan with its repayment history
 * ============================================================================
 */

import 'server-only';

import { db } from '@/lib/db';
import { money, toDecimal } from '@/lib/money';
import { maskAccountNumber, maskBvn, maskNin, maskRsaPin } from '@/lib/hr/mask';
import type { AccountingPdfModel } from '@/lib/pdf/accounting-report';

export const HR_PDF_TYPES = [
  'payslip',
  'payroll-register',
  'statutory-remittance',
  'employee-record',
  'leave-approval',
  'loan-statement',
] as const;
export type HrPdfType = (typeof HR_PDF_TYPES)[number];

export function isHrPdfType(v: string): v is HrPdfType {
  return (HR_PDF_TYPES as readonly string[]).includes(v);
}

function money2(v: unknown): string {
  return `₦${toDecimal(v as never).toFixed(2)}`;
}

function dmy(d: Date | null | undefined): string {
  if (!d) return '—';
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

/** A required id from the query string — a missing one is a 400, not a silent default. */
/**
 * The document id this query string must carry. The refusal code is spelled
 * out per type (`MISSING_PAYSLIPID`, `MISSING_RUNID`, …) so the API's 400 body
 * names the missing parameter rather than a generic `MISSING_` prefix — and so
 * every one of those codes is a literal in the operator-facing allowlist.
 */
const MISSING_ID_CODES: Record<string, string> = {
  payslipId: 'MISSING_PAYSLIPID',
  runId: 'MISSING_RUNID',
  employeeId: 'MISSING_EMPLOYEEID',
  leaveId: 'MISSING_LEAVEID',
  loanId: 'MISSING_LOANID',
};

function requireId(searchParams: URLSearchParams, key: string, label: string): string {
  const v = (searchParams.get(key) ?? '').trim();
  if (!v) {
    const code = MISSING_ID_CODES[key] ?? 'BAD_REQUEST';
    const err = new Error(`${code}: supply the ${label} id (?${key}=…).`) as Error & { code?: string };
    err.code = 'BAD_REQUEST';
    throw err;
  }
  return v;
}

/**
 * Build the model for one HR PDF type. Throws `badRequest`-tagged errors for a
 * missing id and Prisma `P2025` when the record is absent — the route maps both.
 */
export async function buildHrPdfModel(type: HrPdfType, searchParams: URLSearchParams): Promise<AccountingPdfModel> {
  switch (type) {
    case 'payslip': {
      const payslipId = requireId(searchParams, 'payslipId', 'payslip');
      const slip = await db.payslip.findUnique({
        where: { id: payslipId },
        include: {
          employee: { select: { employeeRef: true, fullName: true, jobTitle: true, department: true, division: true, bankName: true, bankAccountNumber: true, pensionRsaPin: true, pensionPfa: true, tin: true } },
          payrollRun: { select: { runRef: true, payrollMonth: true, periodStart: true, periodEnd: true, status: true } },
        },
      });
      if (!slip) throw notFound('That payslip no longer exists.');
      return {
        docType: 'PAYSLIP',
        reference: slip.payslipRef,
        date: dmy(slip.payrollRun.periodEnd),
        blurb: `Payslip for ${slip.employee.fullName} (${slip.employee.employeeRef}) — payroll run ${slip.payrollRun.runRef}, ${slip.payrollRun.payrollMonth}.`,
        meta: [
          { label: 'Employee', value: `${slip.employee.fullName} · ${slip.employee.employeeRef}` },
          { label: 'Job title', value: slip.employee.jobTitle },
          { label: 'Period', value: `${dmy(slip.payrollRun.periodStart)} → ${dmy(slip.payrollRun.periodEnd)}` },
          { label: 'Payment channel', value: slip.paymentChannel.replaceAll('_', ' ') },
        ],
        sections: [
          {
            title: 'Earnings',
            rows: [
              { label: 'Basic', value: money2(slip.basicNgn) },
              { label: 'Housing allowance', value: money2(slip.housingNgn) },
              { label: 'Transport allowance', value: money2(slip.transportNgn) },
              { label: 'Other allowances', value: money2(slip.otherAllowancesNgn) },
              { label: 'Overtime', value: money2(slip.overtimeNgn) },
              { label: 'Piece-rate', value: money2(slip.pieceRateNgn) },
              { label: 'Gross pay', value: money2(slip.grossNgn), strong: true },
            ],
          },
          {
            title: 'Deductions',
            rows: [
              { label: 'PAYE', value: money2(slip.payeNgn) },
              { label: 'Pension (employee 8%)', value: money2(slip.pensionEmployeeNgn) },
              { label: 'NHF (2.5%)', value: money2(slip.nhfNgn) },
              { label: 'Loan repayment', value: money2(slip.loanRepaymentNgn) },
              { label: 'Other deductions', value: money2(slip.otherDeductionsNgn) },
              { label: 'Total deductions', value: money2(slip.totalDeductionsNgn), strong: true },
            ],
          },
          {
            title: 'Net pay & employer cost',
            rows: [
              { label: 'NET PAY', value: money2(slip.netPayNgn), strong: true },
              { label: 'Employer pension (10%)', value: money2(slip.pensionEmployerNgn) },
              { label: 'Total employer cost', value: money2(slip.employerCostNgn), strong: true },
            ],
          },
          {
            title: 'Statutory registration (masked)',
            rows: [
              { label: 'TIN', value: slip.employee.tin ? maskNin(slip.employee.tin) : '—' },
              { label: 'RSA PIN', value: maskRsaPin(slip.employee.pensionRsaPin) },
              { label: 'PFA', value: slip.employee.pensionPfa ?? '—' },
              { label: 'Bank account', value: `${slip.employee.bankName ?? '—'} · ${maskAccountNumber(slip.employee.bankAccountNumber)}` },
            ],
          },
        ],
        proof: {
          label: `Gross − deductions = net (${money2(toDecimal(slip.grossNgn).minus(toDecimal(slip.totalDeductionsNgn)))})`,
          ok: toDecimal(slip.grossNgn).minus(toDecimal(slip.totalDeductionsNgn)).eq(toDecimal(slip.netPayNgn)),
        },
        signatures: ['Prepared by (HR Manager)', 'Received by (Employee)'],
      };
    }

    case 'payroll-register': {
      const runId = requireId(searchParams, 'runId', 'payroll run');
      const run = await db.payrollRun.findUnique({
        where: { id: runId },
        include: {
          payslips: {
            orderBy: { payslipRef: 'asc' },
            select: { id: true, payslipRef: true, employee: { select: { employeeRef: true, fullName: true, laborCostBucket: true } }, grossNgn: true, payeNgn: true, pensionEmployeeNgn: true, nhfNgn: true, loanRepaymentNgn: true, totalDeductionsNgn: true, netPayNgn: true, glCode: true },
          },
          hrApprovedBy: { select: { fullName: true } },
          financeApprovedBy: { select: { fullName: true } },
        },
      });
      if (!run) throw notFound('That payroll run no longer exists.');
      return {
        docType: 'PAYROLL REGISTER',
        reference: run.runRef,
        date: dmy(run.periodEnd),
        blurb: `Payroll register for ${run.payrollMonth} — ${run.employeeCount} employee(s), status ${run.status.replaceAll('_', ' ')}.`,
        meta: [
          { label: 'Payroll month', value: run.payrollMonth },
          { label: 'Period', value: `${dmy(run.periodStart)} → ${dmy(run.periodEnd)}` },
          { label: 'Division', value: run.division ? run.division.replaceAll('_', ' ') : 'All divisions' },
          { label: 'Status', value: run.status.replaceAll('_', ' ') },
        ],
        sections: [
          {
            title: 'Totals',
            rows: [
              { label: 'Gross pay', value: money2(run.grossPayNgn) },
              { label: 'Taxable pay', value: money2(run.taxablePayNgn) },
              { label: 'PAYE', value: money2(run.payeNgn) },
              { label: 'Pension (employee)', value: money2(run.pensionEmployeeNgn) },
              { label: 'Pension (employer)', value: money2(run.pensionEmployerNgn) },
              { label: 'NHF', value: money2(run.nhfNgn) },
              { label: 'NSITF', value: money2(run.nsitfNgn) },
              { label: 'ITF', value: money2(run.itfNgn) },
              { label: 'Loan deductions', value: money2(run.loanDeductionsNgn) },
              { label: 'Total deductions', value: money2(run.totalDeductionsNgn), strong: true },
              { label: 'Net pay', value: money2(run.netPayNgn), strong: true },
              { label: 'Employer cost', value: money2(run.employerCostNgn), strong: true },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'ref', header: 'Payslip', num: false },
            { key: 'employee', header: 'Employee', num: false },
            { key: 'bucket', header: 'Bucket', num: false },
            { key: 'gl', header: 'GL', num: false },
            { key: 'gross', header: 'Gross', num: true },
            { key: 'paye', header: 'PAYE', num: true },
            { key: 'pension', header: 'Pension', num: true },
            { key: 'nhf', header: 'NHF', num: true },
            { key: 'loan', header: 'Loan', num: true },
            { key: 'deductions', header: 'Deductions', num: true },
            { key: 'net', header: 'Net pay', num: true },
          ],
          rows: run.payslips.map((p) => ({
            ref: p.payslipRef,
            employee: `${p.employee.fullName} · ${p.employee.employeeRef}`,
            bucket: p.employee.laborCostBucket.replaceAll('_', ' '),
            gl: p.glCode,
            gross: money2(p.grossNgn),
            paye: money2(p.payeNgn),
            pension: money2(p.pensionEmployeeNgn),
            nhf: money2(p.nhfNgn),
            loan: money2(p.loanRepaymentNgn),
            deductions: money2(p.totalDeductionsNgn),
            net: money2(p.netPayNgn),
          })),
        },
        proof: {
          label: `Gross − deductions = net (${money2(toDecimal(run.grossPayNgn).minus(toDecimal(run.totalDeductionsNgn)))})`,
          ok: toDecimal(run.grossPayNgn).minus(toDecimal(run.totalDeductionsNgn)).eq(toDecimal(run.netPayNgn)),
        },
        signatures: [
          `Prepared by (HR)${run.hrApprovedBy ? `: ${run.hrApprovedBy.fullName}` : ''}`,
          `Approved by (Finance)${run.financeApprovedBy ? `: ${run.financeApprovedBy.fullName}` : ''}`,
        ],
      };
    }

    case 'statutory-remittance': {
      const runId = requireId(searchParams, 'runId', 'payroll run');
      const run = await db.payrollRun.findUnique({
        where: { id: runId },
        include: { remittances: { orderBy: { remittanceType: 'asc' } } },
      });
      if (!run) throw notFound('That payroll run no longer exists.');
      const remittances = run.remittances;
      const total = remittances.reduce((s, r) => s.plus(toDecimal(r.amountNgn)), toDecimal(0));
      return {
        docType: 'STATUTORY REMITTANCE SCHEDULE',
        reference: `${run.runRef}-REM`,
        date: dmy(run.periodEnd),
        blurb: `PAYE, pension, NHF, NSITF and ITF liabilities arising from payroll run ${run.runRef} (${run.payrollMonth}).`,
        meta: [
          { label: 'Payroll month', value: run.payrollMonth },
          { label: 'Period end', value: dmy(run.periodEnd) },
          { label: 'Agencies', value: String(remittances.length) },
          { label: 'Total liability', value: money2(total) },
        ],
        sections: [
          {
            title: 'Liability totals',
            rows: [
              { label: 'PAYE', value: money2(run.payeNgn) },
              { label: 'Pension (employee + employer)', value: money2(toDecimal(run.pensionEmployeeNgn).plus(toDecimal(run.pensionEmployerNgn))) },
              { label: 'NHF', value: money2(run.nhfNgn) },
              { label: 'NSITF', value: money2(run.nsitfNgn) },
              { label: 'ITF', value: money2(run.itfNgn) },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'ref', header: 'Ref', num: false },
            { key: 'type', header: 'Agency type', num: false },
            { key: 'agency', header: 'Agency', num: false },
            { key: 'due', header: 'Due date', num: false },
            { key: 'paid', header: 'Remitted', num: false },
            { key: 'status', header: 'Status', num: false },
            { key: 'amount', header: 'Amount', num: true },
          ],
          rows: remittances.map((r) => ({
            ref: r.remittanceRef,
            type: r.remittanceType,
            agency: r.agency,
            due: dmy(r.dueDate),
            paid: dmy(r.remittanceDate),
            status: r.status.replaceAll('_', ' '),
            amount: money2(r.amountNgn),
          })),
        },
        signatures: ['Prepared by (HR Manager)', 'Paid by (CFO / Director)'],
      };
    }

    case 'employee-record': {
      const employeeId = requireId(searchParams, 'employeeId', 'employee');
      const e = await db.employee.findUnique({
        where: { id: employeeId },
        include: { farmSite: { select: { name: true, siteCode: true } }, guarantors: true, kycDocuments: true },
      });
      if (!e) throw notFound('That employee no longer exists.');
      return {
        docType: 'EMPLOYEE RECORD',
        reference: e.employeeRef,
        date: dmy(e.hiredAt),
        blurb: `${e.fullName} — ${e.jobTitle}${e.department ? `, ${e.department}` : ''}, ${e.employmentType.replaceAll('_', ' ')}.`,
        meta: [
          { label: 'Division', value: e.division.replaceAll('_', ' ') },
          { label: 'Cost bucket', value: e.laborCostBucket.replaceAll('_', ' ') },
          { label: 'Status', value: e.employmentStatus.replaceAll('_', ' ') },
          { label: 'Hired', value: dmy(e.hiredAt) },
        ],
        sections: [
          {
            title: 'Compensation',
            rows: [
              { label: 'Basic salary (monthly)', value: money2(e.baseSalaryNgn) },
              { label: 'Housing allowance', value: money2(e.housingAllowanceNgn) },
              { label: 'Transport allowance', value: money2(e.transportAllowanceNgn) },
              { label: 'Other allowances', value: money2(e.otherAllowancesNgn) },
              { label: 'Gross monthly', value: money2(toDecimal(e.baseSalaryNgn).plus(toDecimal(e.housingAllowanceNgn)).plus(toDecimal(e.transportAllowanceNgn)).plus(toDecimal(e.otherAllowancesNgn))), strong: true },
              { label: 'Payment channel', value: e.paymentChannel.replaceAll('_', ' ') },
            ],
          },
          {
            title: 'Statutory & bank (masked)',
            rows: [
              { label: 'NIN', value: maskNin(e.nin) },
              { label: 'BVN', value: maskBvn(e.bvn) },
              { label: 'TIN', value: e.tin ?? '—' },
              { label: 'RSA PIN', value: maskRsaPin(e.pensionRsaPin) },
              { label: 'PFA', value: e.pensionPfa ?? '—' },
              { label: 'NHF number', value: e.nhfNumber ?? '—' },
              { label: 'Pension exempt', value: e.isPensionExempt ? 'Yes' : 'No' },
              { label: 'NHF exempt', value: e.isNhfExempt ? 'Yes' : 'No' },
              { label: 'Bank', value: `${e.bankName ?? '—'} · ${maskAccountNumber(e.bankAccountNumber)}` },
            ],
          },
          {
            title: 'Contact & next of kin',
            rows: [
              { label: 'Phone', value: e.phone ?? '—' },
              { label: 'Email', value: e.email ?? '—' },
              { label: 'Address', value: e.address ?? '—' },
              { label: 'Next of kin', value: e.nextOfKinName ?? '—' },
              { label: 'Next of kin phone', value: e.nextOfKinPhone ?? '—' },
              { label: 'Farm site', value: e.farmSite ? `${e.farmSite.siteCode} — ${e.farmSite.name}` : '—' },
            ],
          },
          {
            title: 'Onboarding documents',
            rows: [
              { label: 'Guarantors', value: String(e.guarantors.length) },
              { label: 'KYC documents on file', value: String(e.kycDocuments.length) },
            ],
          },
        ],
        signatures: ['Prepared by (HR Manager)', 'Confirmed by (Director / CFO)'],
      };
    }

    case 'leave-approval': {
      const leaveId = requireId(searchParams, 'leaveId', 'leave request');
      const l = await db.leaveRequest.findUnique({
        where: { id: leaveId },
        include: {
          employee: { select: { employeeRef: true, fullName: true, jobTitle: true, department: true, division: true } },
          relief: { select: { employeeRef: true, fullName: true, jobTitle: true } },
          hodReviewer: { select: { fullName: true } },
          hrReviewer: { select: { fullName: true } },
        },
      });
      if (!l) throw notFound('That leave request no longer exists.');
      return {
        docType: 'LEAVE APPROVAL',
        reference: l.leaveRef,
        date: dmy(l.startDate),
        blurb: `${l.leaveType} leave for ${l.employee.fullName} (${l.employee.employeeRef}), ${dmy(l.startDate)} → ${dmy(l.endDate)} (${toDecimal(l.daysRequested).toFixed(1)} day(s)).`,
        meta: [
          { label: 'Employee', value: `${l.employee.fullName} · ${l.employee.employeeRef}` },
          { label: 'Leave type', value: l.leaveType },
          { label: 'Days requested', value: toDecimal(l.daysRequested).toFixed(1) },
          { label: 'Status', value: l.status.replaceAll('_', ' ') },
        ],
        sections: [
          {
            title: 'Request',
            rows: [
              { label: 'Start date', value: dmy(l.startDate) },
              { label: 'End date', value: dmy(l.endDate) },
              { label: 'Reason', value: l.reason },
              { label: 'Relief officer', value: l.relief ? `${l.relief.fullName} (${l.relief.employeeRef})` : '—' },
              { label: 'Handover notes', value: l.handoverNotes ?? '—' },
            ],
          },
          {
            title: 'Review trail',
            rows: [
              { label: 'HOD review', value: l.hodReviewer ? `${l.hodReviewer.fullName} — ${dmy(l.hodReviewedAt)}` : 'Pending' },
              { label: 'HR review', value: l.hrReviewer ? `${l.hrReviewer.fullName} — ${dmy(l.hrReviewedAt)}` : 'Pending' },
              { label: 'Rejection reason', value: l.rejectionReason ?? '—' },
            ],
          },
        ],
        signatures: ['HOD (review)', 'HR Manager (approval)'],
      };
    }

    case 'loan-statement': {
      const loanId = requireId(searchParams, 'loanId', 'staff loan');
      const loan = await db.staffLoan.findUnique({
        where: { id: loanId },
        include: {
          employee: { select: { employeeRef: true, fullName: true, jobTitle: true, department: true } },
          approvedBy: { select: { fullName: true } },
          financeApprovedBy: { select: { fullName: true } },
          repayments: { orderBy: { repaymentDate: 'asc' } },
        },
      });
      if (!loan) throw notFound('That staff loan no longer exists.');
      return {
        docType: 'STAFF LOAN STATEMENT',
        reference: loan.loanRef,
        date: dmy(loan.requestedAt),
        blurb: `${loan.loanType.replaceAll('_', ' ')} for ${loan.employee.fullName} (${loan.employee.employeeRef}) — principal ${money2(loan.principalNgn)}, ${loan.tenorMonths}-month tenor.`,
        meta: [
          { label: 'Employee', value: `${loan.employee.fullName} · ${loan.employee.employeeRef}` },
          { label: 'Principal', value: money2(loan.principalNgn) },
          { label: 'Monthly deduction', value: money2(loan.monthlyDeductionNgn) },
          { label: 'Status', value: loan.status.replaceAll('_', ' ') },
        ],
        sections: [
          {
            title: 'Loan position',
            rows: [
              { label: 'Purpose', value: loan.purpose },
              { label: 'Interest rate', value: `${toDecimal(loan.interestRatePct).toFixed(2)}%` },
              { label: 'Disbursed', value: money2(loan.amountDisbursedNgn) },
              { label: 'Repaid', value: money2(loan.amountRepaidNgn) },
              { label: 'Outstanding', value: money2(loan.outstandingNgn), strong: true },
              { label: 'Disbursement ref', value: loan.disbursementRef ?? '—' },
              { label: 'HR approval', value: loan.approvedBy?.fullName ?? '—' },
              { label: 'Finance approval', value: loan.financeApprovedBy?.fullName ?? '—' },
            ],
          },
        ],
        table: {
          columns: [
            { key: 'ref', header: 'Ref', num: false },
            { key: 'date', header: 'Date', num: false },
            { key: 'source', header: 'Source', num: false },
            { key: 'notes', header: 'Notes', num: false },
            { key: 'amount', header: 'Amount', num: true },
          ],
          rows: loan.repayments.map((r) => ({
            ref: r.repaymentRef,
            date: dmy(r.repaymentDate),
            source: r.source,
            notes: r.notes ?? '—',
            amount: money2(r.amountNgn),
          })),
        },
        signatures: ['Prepared by (HR Manager)', 'Approved by (CFO / Director)'],
      };
    }
  }
}

function notFound(message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = 'P2025';
  return err;
}

/** Money helper kept local so JSON-serialising callers never import Decimal. */
export function formatNgn(v: unknown): string {
  return `₦${money(v as never).toFixed(2)}`;
}
