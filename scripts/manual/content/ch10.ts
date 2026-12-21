import { callout, fig, formula, table, worked } from '../md';

export default function ch10(): string {
  return `
# <span class="chnum">Chapter 10</span>Human Resources, Piece-Rate & Statutory Payroll

<p class="lede">HR is the people desk: recruitment, the employee master, attendance, piece-rate sheets for casual labour, leave and relief, loans and advances, performance, employee relations, offboarding — and, at the centre, a payroll engine that computes Nigerian statutory deductions from a parameterised, dated configuration rather than hard-coded numbers. This chapter covers every HR page and prints the payroll arithmetic to the kobo.</p>

## 10.1 The HR workspace and its roles

The HR workspace is the *HR &amp; Payroll* section: thirteen pages, and for the HR Manager that section is the entire sidebar. The Director and CFO see it inside their wider rail; the HOD sees **only** the leave queue (Chapter 2).

${fig('hr-hub', 'The HR command hub at [[/hr]] — the people desk&rsquo;s landing page: headcount, pending items and the day&rsquo;s HR tasks.', { num: '10.1' })}

${table(
  ['Page', 'Route', 'What it is for'],
  [
    ['HR Dashboard', '[[/hr]]', 'Headcount, pending approvals, the day&rsquo;s HR tasks'],
    ['Recruitment', '[[/hr/recruitment]]', 'Job requisitions and candidates through the hiring pipeline'],
    ['Employees', '[[/hr/employees]]', 'The employee master — one row per employee, with a full record per person'],
    ['Attendance', '[[/hr/attendance]]', 'Shift attendance and overtime capture'],
    ['Piece-Rate Sheets', '[[/hr/piece-rate]]', 'Casual labour work sheets, priced by piece and approved'],
    ['Leave &amp; Relief', '[[/hr/leave]]', 'Leave requests; the HOD sees this as *Leave Approvals*'],
    ['Loans &amp; Advances', '[[/hr/loans-advances]]', 'Staff loans, their approval, disbursement and repayment'],
    ['Payroll', '[[/hr/payroll]]', 'Statutory parameters, payroll runs and payslips'],
    ['Performance', '[[/hr/performance]]', 'Appraisals'],
    ['Employee Relations', '[[/hr/relations]]', 'Disciplinary cases'],
    ['Offboarding', '[[/hr/offboarding]]', 'Exit cases and terminal settlement'],
    ['My HR Record', '[[/my-hr]]', 'The signed-in employee&rsquo;s own self-service record'],
  ],
)}

## 10.2 The employee master and reference codes

Every HR record gets a reference from a single family of prefixes, allocated inside the transaction so two records can never collide.

${fig('hr-employees', 'The Employee master at [[/hr/employees]] — one row per employee, each opening to a full employee record with employment details, pay structure and HR history.', { num: '10.2' })}

${table(
  ['Entity', 'Prefix', 'Table / column'],
  [
    ['Employee', '[[EMP]]', '[[employees.employee_ref]]'],
    ['Job requisition', '[[REQ]]', '[[job_requisitions.requisition_ref]]'],
    ['Candidate', '[[CND]]', '[[job_candidates.candidate_ref]]'],
    ['Leave request', '[[LVE]]', '[[leave_requests.leave_ref]]'],
    ['Staff loan', '[[LON]]', '[[staff_loans.loan_ref]]'],
    ['Loan repayment', '[[LNR]]', '[[staff_loan_repayments.repayment_ref]]'],
    ['Piece-rate sheet', '[[PRC]]', '[[piece_rate_work_sheets.sheet_ref]]'],
    ['Payroll run', '[[PAY]]', '[[payroll_runs.run_ref]]'],
    ['Payslip', '[[PSL]]', '[[payslips.payslip_ref]]'],
    ['Statutory remittance', '[[REM]]', '[[payroll_statutory_remittances.remittance_ref]]'],
    ['Offboarding case', '[[EXT]]', '[[offboarding_cases.offboarding_ref]]'],
    ['Disciplinary case', '[[DSC]]', '[[disciplinary_cases.case_ref]]'],
  ],
)}

## 10.3 Recruitment, attendance and leave

Recruitment at [[/hr/recruitment]] moves a candidate through the hiring pipeline; a requisition ([[REQ]]) opens a role and candidates ([[CND]]) are added against it. Attendance at [[/hr/attendance]] records shifts and overtime. Leave at [[/hr/leave]] is the one HR page the HOD can open.

${fig('hr-recruitment', 'Recruitment at [[/hr/recruitment]] — job requisitions and the candidates attached to them, each at a stage in the pipeline.', { num: '10.3' })}

${fig('hr-attendance', 'Attendance at [[/hr/attendance]] — shift attendance and overtime, the input to payroll&rsquo;s overtime line.', { num: '10.4' })}

${fig('hr-leave', 'Leave &amp; Relief at [[/hr/leave]] — leave requests with their type, dates and approval state. The HOD sees this page as *Leave Approvals* and can open nothing else under [[/hr]].', { num: '10.5' })}

${table(
  ['Leave flow', 'Who', 'What happens'],
  [
    ['Request submitted', 'Employee / HR', 'A leave request ([[LVE-…]]) is created with type and dates'],
    ['HOD first-line review', 'HOD ([[hr.leave.review]])', 'The HOD approves or declines the dates and relief cover — **no salary on the page**'],
    ['HR decision', 'HR Manager ([[hr.approve]])', 'The HR Manager approves, declining or confirming the request'],
    ['Leave recorded', 'System', 'Approved leave is recorded against the employee; relief cover is noted'],
  ],
)}

## 10.4 Piece-rate sheets — casual labour

The mill and the farm use casual labour paid by piece (per bag, per crate, per task). A piece-rate work sheet at [[/hr/piece-rate]] records the work done, the piece rate and the workers, and is approved before it becomes payable. Its reference is [[PRC-…]].

${fig('hr-piece-rate', 'Casual Piece-Rate Sheets at [[/hr/piece-rate]] — work sheets with the pieces done, the rate and the resulting pay, awaiting approval.', { num: '10.6' })}

${formula('Piece-rate pay', `
sheetPay = Σ( piecesDone × pieceRate )       per worker on the sheet
  Approve sheet (decidePieceRate)  →  becomes payable
  Approved piece-rate pay flows into the payroll run as a payslip line
`)} 

${callout('note', `<span class="callout-title">Piece-rate is separate from salary</span>
<p>A casual worker&rsquo;s piece-rate earnings are a work-sheet calculation, not a salary. Once a sheet is approved, the amount flows into the payroll run as a piece-rate line on the payslip (the [[pieceRate]] input in the payroll calculator), where it is added to gross and taxed with the rest of the month&rsquo;s pay.</p>`)}

## 10.5 Loans and advances

A staff loan at [[/hr/loans-advances]] is requested, approved, disbursed and then recovered through payroll. Each loan has a reference [[LON-…]] and each repayment [[LNR-…]]. The outstanding balance and the monthly repayment both feed the payroll calculation and the ledger.

${fig('hr-loans-advances', 'Staff Loans &amp; Advances at [[/hr/loans-advances]] — each loan with its principal, approval state, outstanding balance and the repayments recovered so far.', { num: '10.7' })}

${formula('Staff loan recovery', `
Dr 1340 Staff loans & advances receivable     (disbursement)
  Cr 1130 Bank
repayment (via payroll or direct):
  Dr 1130 Bank (or salary deduction)
    Cr 1340 Staff loans & advances receivable
the payslip's loanRepaymentNgn reduces net pay for the month
`)} 

${callout('warn', `<span class="callout-title">A loan is an asset until it is repaid</span>
<p>Account 1340 is the control account for staff loans. A disbursement increases it (the company is owed); a repayment reduces it. An unpaid loan is a real asset on the balance sheet, which is why it is never netted off against payroll expense.</p>`)}

## 10.6 The payroll engine — statutory arithmetic

The payroll calculation lives in [[src/services/hr/payroll-calculator.ts]] and is pure: no database, no [[server-only]], only Decimal.js. Every statutory rate is read from the active [[payroll_statutory_configs]] row, and the PAYE bands from [[paye_tax_bands]] — never from a constant in the code.

The live configuration is **“Nigeria Tax Act 2025 — effective 01 Jan 2026”**. Its parameters:

${table(
  ['Parameter', 'Live value'],
  [
    ['Pension — employee', '8.00% of qualifying emolument (basic + housing + transport)'],
    ['Pension — employer', '10.00% of qualifying emolument'],
    ['NHF — employee', '2.50% of basic'],
    ['NSITF — employer', '1.00% of gross'],
    ['ITF — employer', '1.00% of gross'],
    ['Rent relief', '20.00% of annual basic, capped at ₦500,000 per annum'],
    ['Minimum wage (informational)', '₦70,000'],
  ],
)}

The six PAYE bands, as they stand in the database:

${table(
  ['Band', 'Annual band (₦)', 'Rate', 'Description'],
  [
    ['1', '0 – 800,000', '0%', 'First ₦800,000 per annum — exempt'],
    ['2', '800,000 – 3,000,000', '15%', 'Next ₦2,200,000 at 15%'],
    ['3', '3,000,000 – 12,000,000', '18%', 'Next ₦9,000,000 at 18%'],
    ['4', '12,000,000 – 25,000,000', '21%', 'Next ₦13,000,000 at 21%'],
    ['5', '25,000,000 – 50,000,000', '23%', 'Next ₦25,000,000 at 23%'],
    ['6', 'Above 50,000,000', '25%', 'Above ₦50,000,000 at 25%'],
  ],
)}

${formula('The payroll computation — src/services/hr/payroll-calculator.ts', `
gross             = basic + housing + transport + otherAllowances + overtime + pieceRate
qualifyingEmol.   = basic + housing + transport
pensionEmployee   = 8%  × qualifyingEmolument        (if pensionApplies)
pensionEmployer   = 10% × qualifyingEmolument        (if pensionApplies)
nhf               = 2.5% × basic                     (if nhfApplies)
nsitf             = 1%  × gross                      (employer)
itf               = 1%  × gross                      (employer)

rentReliefAnnual  = min( basic × 12 × 20%,  ₦500,000 )
taxableMonthly    = gross − pensionEmployee − nhf
annualTaxable     = taxableMonthly × 12 − rentReliefAnnual
paye              = computePayeMonthly( annualTaxable / 12, bands )
payeAnnual        = paye × 12

totalDeductions   = paye + pensionEmployee + nhf + loanRepayment + otherDeductions
netPay            = gross − totalDeductions
employerCost      = gross + pensionEmployer + nsitf + itf
`)} 

${formula('The band walk — computePayeAnnual', `
remaining = max(0, annualTaxable)
for each band in order:
    if remaining <= lowerBound: break
    slice = min(remaining, upperBound − lowerBound)      // last band: remaining
    tax   = slice × rate%
    remaining -= slice
PAYE annual = Σ tax                                     // monthly = annual / 12
`)} 

### A fully worked payslip

${worked('Worked example — a complete monthly payslip', `
<p>An employee earns <strong>basic ₦400,000</strong>, <strong>housing ₦100,000</strong>, <strong>transport ₦50,000</strong>, <strong>other allowances ₦20,000</strong>; this month carries a <strong>loan repayment of ₦30,000</strong> and <strong>other deductions of ₦5,000</strong>. Pension and NHF both apply.</p>

${table(
  ['Step', 'Arithmetic', 'Result'],
  [
    ['Gross', '400,000 + 100,000 + 50,000 + 20,000', '₦570,000.00'],
    ['Qualifying emolument', '400,000 + 100,000 + 50,000', '₦550,000.00'],
    ['Pension — employee', '8% × 550,000', '₦44,000.00'],
    ['Pension — employer', '10% × 550,000', '₦55,000.00'],
    ['NHF', '2.5% × 400,000', '₦10,000.00'],
    ['NSITF — employer', '1% × 570,000', '₦5,700.00'],
    ['ITF — employer', '1% × 570,000', '₦5,700.00'],
    ['Rent relief (annual)', 'min(400,000 × 12 × 20%, 500,000) = min(960,000, 500,000)', '₦500,000.00'],
    ['Taxable monthly', '570,000 − 44,000 − 10,000', '₦516,000.00'],
    ['Annual taxable', '516,000 × 12 − 500,000', '₦5,692,000.00'],
    ['PAYE (annual)', 'see band walk → 814,560 ÷ 12 × 12', '₦814,560.00'],
    ['PAYE (monthly)', '814,560 ÷ 12', '₦67,880.00'],
    ['Total deductions', '67,880 + 44,000 + 10,000 + 30,000 + 5,000', '₦156,880.00'],
    ['**Net pay**', '570,000 − 156,880', '**₦413,120.00**'],
    ['**Employer cost**', '570,000 + 55,000 + 5,700 + 5,700', '**₦636,400.00**'],
  ],
)}

<p><strong>The band walk on ₦5,692,000 annual taxable:</strong> first ₦800,000 exempt = ₦0; next ₦2,200,000 at 15% = ₦330,000; next ₦2,692,000 of the ₦9,000,000 band at 18% = ₦484,560. Total = ₦330,000 + ₦484,560 = <strong>₦814,560</strong>, monthly ₦67,880. Notice the employer pays ₦636,400 to deliver ₦413,120 of net pay — the ₦223,280 difference is employer pension, NSITF and ITF, plus the employee-side deductions that go to the authorities.</p>
`)}

${callout('tip', `<span class="callout-title">Golden figures to check any build against</span>
<p>The engine is pinned to these results: <code>computePayeAnnual(800,000) = 0</code>; <code>(1,200,000) = 60,000</code>; <code>(5,000,000) = 690,000</code>; <code>(60,000,000) = 12,930,000</code>; <code>computePayeMonthly(500,000) = 72,500</code>. If a change to the bands or the calculator moves any of these, the statutory schedule has changed and the configuration must be re-versioned — not the code patched.</p>`)}

## 10.7 The payroll run — compute, two-stage approval, pay

A payroll run at [[/hr/payroll]] is the monthly production of payslips. It has its own reference ([[PAY-…]]), a statutory-configuration pointer, and a status that moves through a strict sequence. Approval is **two-stage**: HR approves the preparation (it holds [[payroll.prepare]]), then finance releases the money ([[payroll.approve]], held only by CFO/Director).

${fig('hr-payroll', 'Payroll at [[/hr/payroll]] — statutory parameters, payroll runs and payslips. The HR Manager computes and prepares a run; the CFO or Director releases it.', { num: '10.8' })}

${formula('Payroll run status — prisma enum PayrollRunStatus', `
DRAFT → COMPUTED → HR_APPROVED → FINANCE_APPROVED → PAID → CLOSED
                                     (also: REJECTED, CANCELLED)

  computePayrollRunAction    → COMPUTED        (HR prepares all payslips)
  HR approval                → HR_APPROVED     (payroll.prepare / hr.approve)
  finance decision           → FINANCE_APPROVED (payroll.approve — CFO/Director only)
  payment recorded           → PAID  →  CLOSED
`)} 

${callout('warn', `<span class="callout-title">The HR Manager cannot pay payroll</span>
<p>The HR Manager holds [[payroll.prepare]] but not [[payroll.approve]]. It computes the run and approves the HR side, but the money-release signature — payroll, piece-rate payout, loan disbursement, terminal settlement — stays with the CFO or Director. This is the maker–checker split applied to the most sensitive number in the company.</p>`)}

### Payroll postings — the journal legs

Approving and paying a run writes balanced journals into the ledger. The cost lands in the bucket the employee belongs to; the liabilities are the statutory accounts.

${formula('HR chart of accounts — src/services/hr/hr-codes.ts', `
1340 Staff loans & advances receivable (control)
5120 Freight & export logistics
5130 Poultry feed / vet / amortization COGS
5210 Salaries & wages
5310 Depreciation
6110 Administrative staff costs
2330 PAYE & pension payable
2340 Pension payable — PFA
2350 NHF payable
2360 NSITF & ITF payable
2410 Accrued expenses
6230 Selling & distribution
`)} 

${table(
  ['Cost bucket', 'GL code'],
  [
    ['[[DIRECT_FACTORY]]', '[[5210]] Salaries &amp; wages'],
    ['[[EXPORT_LOGISTICS]]', '[[5120]] Freight &amp; export logistics'],
    ['[[POULTRY_OPERATIONS]] / [[BIOLOGICAL_ASSET]]', '[[5130]] Poultry feed / vet / amortization COGS'],
    ['[[ADMINISTRATIVE]]', '[[6110]] Administrative staff costs'],
    ['[[SELLING_DISTRIBUTION]]', '[[6230]] Selling &amp; distribution'],
  ],
)}

${formula('Payroll journal — the standard legs', `
Dr  <cost bucket GL>            gross + employer pension + NSITF + ITF   (employer cost)
  Cr 2330 PAYE payable               paye
  Cr 2340 Pension payable (PFA)      pensionEmployee + pensionEmployer
  Cr 2350 NHF payable                nhf
  Cr 2360 NSITF & ITF payable        nsitf + itf
  Cr 1340 Staff loans receivable     loanRepayment (reduces the loan asset)
  Cr 1130 Bank / 2410 Accrued        netPay (+ other deductions)
`)} 

## 10.8 Statutory remittances

The deductions are not the company&rsquo;s money — they are owed to FIRS, the pension administrators, the NHF and the NSITF/ITF. A payroll run raises remittance records ([[REM-…]]) for each authority, and each is paid and cleared. The remittance window is configured, not hard-coded.

${fig('hr-payroll', 'Remittance records are raised from the payroll run and tracked to payment; the statutory look-back and the remittance due window are configuration values (HR_WINDOWS).', { num: '10.9' })}

${formula('HR windows — configuration, not constants', `
HR_WINDOWS = { REMITTANCE_DUE_DAYS: 10, STATUTORY_LOOKBACK_DAYS: 3650 }
  → a statutory remittance is due within 10 days
  → the statutory history is read back 3,650 days (10 years)
`)} 

${table(
  ['Authority', 'What is remitted', 'Liability account'],
  [
    ['FIRS / State IRS', 'PAYE', '[[2330]] PAYE &amp; pension payable'],
    ['Pension administrators (PFA)', 'Employee + employer pension', '[[2340]] Pension payable — PFA'],
    ['Federal Mortgage Bank (NHF)', 'NHF', '[[2350]] NHF payable'],
    ['NSITF / ITF', 'NSITF and ITF levies', '[[2360]] NSITF &amp; ITF payable'],
  ],
)}

## 10.9 Performance, relations and offboarding

Three further pages close the employee lifecycle.

${fig('hr-performance', 'Performance at [[/hr/performance]] — appraisals recorded against employees.', { num: '10.10' })}

${fig('hr-relations', 'Employee Relations at [[/hr/relations]] — disciplinary cases ([[DSC-…]]) with their stage, findings and outcome.', { num: '10.11' })}

${fig('hr-offboarding', 'Offboarding at [[/hr/offboarding]] — exit cases ([[EXT-…]]) and terminal settlement, which is released only by finance.', { num: '10.12' })}

${table(
  ['Page', 'Record', 'Note'],
  [
    ['Performance', 'Appraisal', 'Recorded against the employee with a period and rating'],
    ['Employee Relations', 'Disciplinary case [[DSC-…]]', 'Opened, updated through its stages, and closed with an outcome'],
    ['Offboarding', 'Offboarding case [[EXT-…]]', 'Terminal settlement is prepared by HR and released by finance — the same two-signature rule as payroll'],
  ],
)}

## 10.10 Employee self-service — /my-hr

Every employee, whatever their role, has a self-service record at [[/my-hr]]. It shows the signed-in user their own record and lets them maintain the parts that are theirs to maintain — and nothing else. It is reached from the *My HR* link in the top bar.

${fig('my-hr', 'Employee self-service at [[/my-hr]] — the signed-in user&rsquo;s own record. A user can only ever see their own data here; the page is gated by [[requireMyHrOrRedirect]].', { num: '10.13' })}

${callout('note', `<span class="callout-title">Self-service is scoped to the signed-in user</span>
<p><code>/my-hr</code> is not a window onto other employees. The page resolves the session to the user&rsquo;s own employee record; there is no parameter to point it at someone else, and no role — not even the Director — uses it to read payroll for another person. Reading other people&rsquo;s HR data goes through the HR desk (HR Manager, CFO, Director) with the audit trail that implies.</p>`)}

## 10.11 Branded HR documents

The HR module can print six branded documents on the corporate letterhead: the payslip, the payroll register, a statutory remittance schedule, an employee record, a leave approval and a loan statement. Each is generated from the same data the screen shows.

${table(
  ['Document', 'What it prints'],
  [
    ['Payslip', 'One employee&rsquo;s month: gross lines, statutory deductions, net pay'],
    ['Payroll register', 'The whole run — every employee&rsquo;s figures in one register'],
    ['Statutory remittance', 'The schedule of amounts due to each authority'],
    ['Employee record', 'The employee&rsquo;s full master record'],
    ['Leave approval', 'The leave request and its approval'],
    ['Loan statement', 'A staff loan: principal, repayments and outstanding balance'],
  ],
)}

## 10.12 HR guardrails at a glance

${table(
  ['Guardrail', 'Where enforced', 'What the user sees'],
  [
    ['HR Manager cannot approve payroll', '[[payroll.approve]] absent from HR_MANAGER', 'Finance release is refused to HR; CFO/Director must sign'],
    ['HOD sees leave only', '[[route-access]] allows HOD only [[/hr/leave]]', 'Every other [[/hr]] URL bounces the HOD to its landing page'],
    ['No salary on the HOD leave page', 'The leave query excludes pay data', 'Dates and relief cover only'],
    ['Statutory parameters are rows, not constants', '[[payroll_statutory_configs]] / [[paye_tax_bands]]', 'A new Act is a new config version, not a code change'],
    ['Two-stage payroll approval', '[[PayrollRunStatus]] + permissions', '[[COMPUTED → HR_APPROVED → FINANCE_APPROVED]]'],
    ['Loan is an asset', 'Control account [[1340]]', 'Disbursement increases 1340; repayment reduces it'],
    ['Self-service is own-record only', '[[requireMyHrOrRedirect]]', 'A user cannot open another employee&rsquo;s [[/my-hr]]'],
  ],
)}
`;
}
