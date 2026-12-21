import { callout, fig, formula, table } from '../md';

export default function ch12(): string {
  return `
# <span class="chnum">Chapter 12</span>Troubleshooting, Guardrails & Per-Role Checklists

<p class="lede">The system refuses more often than it accepts, and that is the point. This closing chapter is the field manual: the exact messages you will see when the ERP says no, what each one means, and what to do about it — followed by a Daily / Weekly / Month-End checklist for every role.</p>

## 12.1 The guardrail philosophy

Every refusal in the ERP exists because something went wrong without it. A closed period once got rewritten; stock once went negative; the same person once signed both sides of a payment. The guardrails below are the system saying *not like that*. The correct response to any of them is never to work around it — it is to fix the thing it is protecting.

${formula('The four ways the ERP says "no"', `
1. REDIRECT    — the proxy sends you to your role landing page      (route not permitted)
2. EXCEPTION   — a service raises an AccountingException code      (an invariant would break)
3. MESSAGE     — an action returns { error: "..." } to the form     (validation refused)
4. DB ERROR    — PostgreSQL raises a named constraint or trigger   (the last line of defence)
`)} 

## 12.2 The guardrail message table

### Authorisation and session

${table(
  ['Message / code', 'Meaning', 'What to do'],
  [
    ['*Redirect to [[/profile?forcePasswordReset=1]]*', '[[mustChangePassword]] is set — the account must reset before any business screen', 'Set a new password meeting the policy (≥8 chars, upper + lower + digit/symbol)'],
    ['*Redirect to your role landing page*', 'The route is not permitted for your role (proxy policy)', 'Use a route your role can open; request access, do not circumvent'],
    ['[[FORBIDDEN]]', 'The action/permission check refused — the role lacks the permission', 'The action needs a role that holds the permission (Chapter 2)'],
    ['[[UNAUTHENTICATED]]', 'No valid session', 'Sign in again'],
    ['[[PASSWORD_CHANGE_REQUIRED]]', 'The password must be changed before the action proceeds', 'Complete the reset at [[/profile]]'],
    ['*“Authentication or password change required.”*', 'Session missing or locked to reset', 'Sign in / complete reset'],
    ['*“The new password must be different from the current password.”*', 'Reset reusing the old secret', 'Choose a genuinely new password'],
    ['*“That password is not correct. The override was refused and logged.”*', 'A re-authentication / override prompt got the wrong password', 'Retry with the correct password; the refusal is audited'],
  ],
)}

### Dual control and approvals

${table(
  ['Message / code', 'Meaning', 'What to do'],
  [
    ['[[SELF_APPROVAL_NOT_PERMITTED]] — *“You captured this document, so you cannot approve it. A second approver must sign it — that separation is the point of the control.”*', 'You are the capturer and not a Director', 'A different approver must sign it'],
    ['[[JUSTIFICATION_REQUIRED]] — *“You captured this document as well as approving it. Write at least 12 characters explaining why no second approver was available — it is stored on the record.”*', 'A Director self-approving without a reason', 'Write the justification (≥12 chars); it is stored on the record and in the audit trail'],
    ['[[DUAL_CONTROL]]', 'Dual control refused an approval', 'Same as above — a second signature is required'],
    ['*“A rejection reason is required.”*', 'A rejection was submitted with no reason', 'State the reason for the rejection'],
    ['*“Choose a journal to approve.” / “Choose a bill to approve.” / …*', 'The action was submitted with no record selected', 'Select the record first'],
    ['*“Only a Director or CFO may re-link a dispatch to a purchase order.”*', 'Role gate on re-linking a dispatch', 'Route to a Director or CFO'],
    ['*“Only the Director or CFO may post monthly layer amortization.”*', 'Role gate on the amortisation posting', 'A Director or CFO posts it'],
    ['*“Only the CFO or Director may change benchmark prices.”*', 'Role gate on benchmark prices', 'A Director or CFO changes them'],
  ],
)}

### Stock and mass balance

${table(
  ['Message / code', 'Meaning', 'What to do'],
  [
    ['[[MASS_BALANCE_EXCEEDED: clean output and waste exceed raw input.]]', 'A cleaning run&rsquo;s outputs are more than its raw input', 'Correct the run — the outputs cannot exceed the input'],
    ['[[MASS_BALANCE_EXCEEDED_OR_UNSEEN_LOSS_MISMATCH]]', 'At approval, outputs + unseen loss do not equal the raw input', 'Re-check the run and its unseen loss before approving'],
    ['[[MASS_BALANCE_GAP]] (HIGH) — *“By-product NRV credit … exceeds raw + conversion cost … Check the NRV rates on the product master…”*', 'Net clean cost came out negative with clean output > 0', 'Check by-product quantities and NRV rates; do not approve the run'],
    ['[[RAW_STOCK_INSUFFICIENT: this log debits <X> kg of raw stock but only <Y> kg is on hand for this product. Record the stock intake (stock purchase) for this grade, or post a stock reconciliation, before approving the cleaning log.]]', 'A cleaning run would debit more raw than is on hand', 'Book the missing stock purchase or post the reconciliation first'],
    ['[[NEGATIVE_STOCK]]', 'A stock balance would go negative', 'Find the bad row (over-debiting run or over-shipping dispatch)'],
    ['[[NEGATIVE_WASTE]]', 'More waste sold than generated', 'Check the waste sale against the cleaning runs'],
    ['[[DISPATCH_EXCEEDS_CLEAN]]', 'A dispatch ships more clean KG than is on hand', 'Record the missing cleaning run or correct the dispatch'],
    ['[[INSUFFICIENT_CLEAN_STOCK]]', 'A dispatch or sale needs more clean stock than exists', 'Free up / record the cleaning run first'],
    ['[[PO_OVER_SHIPMENT]]', 'A dispatch ships more than the purchase order allows', 'Correct the dispatch quantity or the PO'],
    ['[[STOCK_PURCHASE_ARITHMETIC_MISMATCH]]', 'The stock purchase arithmetic does not tie (e.g. qty × unit cost ≠ total)', 'Correct the receipt figures'],
    ['[[CONTRACT_ARITHMETIC_MISMATCH]]', 'The contract total does not tie (qty × unit price + freight)', 'Correct the contract figures'],
    ['*“Output cannot exceed input.”*', 'Generic production check', 'Correct the output'],
    ['*“Stock count must be VERIFIED before posting a reconciliation.”*', 'A reconciliation was posted against an unverified count', 'Verify the count first'],
    ['*“A zero variance needs no reconciliation.”* / *“The count matches the books, so there is nothing to adjust.”*', 'No variance to post', 'Nothing to do — the count agreed'],
    ['*“… is <STATUS>. Only a pending check can be posted.”*', 'Only a PENDING reconciliation/check can be posted', 'Void and recapture if it is wrong'],
  ],
)}

### Fiscal period, journals and accounting

${table(
  ['Message / code', 'Meaning', 'What to do'],
  [
    ['[[enforce_open_fiscal_period]] (DB trigger)', 'A posting was attempted in a CLOSED period', 'Open the correct period; never back-date into a closed one'],
    ['[[chk_fiscal_period_bounds]] (DB constraint)', 'A fiscal period&rsquo;s bounds are invalid', 'Fix the period start/end dates'],
    ['*“Choose a fiscal period.” / “Choose a period and a valid target status.”*', 'The period action had no period/status', 'Select a period'],
    ['*“A journal needs at least two lines (a debit and a credit).”*', 'A manual journal was submitted with one line', 'Add a balanced debit and credit'],
    ['*“Choose the debit and credit accounts.”*', 'A journal line is missing an account', 'Set both accounts'],
    ['*“Account code must be exactly 4 digits.”*', 'A new GL account code is malformed', 'Use a 4-digit code'],
    ['*“Account <code> is a seeded system account and cannot be deactivated.”*', 'Trying to deactivate a system account', 'Leave system accounts active'],
    ['*“Add at least one bill line with an amount.”* / *“Add at least one invoice line with an amount.”* / *“Add at least one budget line.”*', 'An empty document was submitted', 'Add at least one line'],
    ['*“A benchmark already exists for this product, currency and date.”*', 'Duplicate benchmark', 'Edit the existing benchmark'],
    ['*“A category with that name already exists.”*', 'Duplicate expense category', 'Use a different name or the existing category'],
    ['*“Amount cannot be zero.”* / *“Quantity must be greater than zero.”*', 'A zero amount/quantity', 'Enter a positive figure'],
    ['*“Depreciation + impairment cannot exceed acquisition cost (NBV would be negative).”*', 'Depreciation would push NBV negative', 'Correct the useful life / impairment'],
    ['*“That opening matches the books already, so there is nothing to post. No record was created.”*', 'An opening-stock entry that already agrees', 'Nothing to post'],
  ],
)}

### Bank feeds and reconciliation

${table(
  ['Message / code', 'Meaning', 'What to do'],
  [
    ['*“The file is larger than 10 MB. Split the statement and upload in parts.”*', 'Statement exceeds the size limit', 'Split the statement by month'],
    ['*“Legacy .xls workbooks are not supported… Save As Excel Workbook (.xlsx)”*', 'Old .xls format', 'Re-save as .xlsx and re-upload'],
    ['*“There are no reviewed rows to import. Upload the statement again.”*', 'The reviewed-row payload was empty', 'Re-upload the statement'],
    ['*“Too many rows in one import — split the statement by month.”*', 'More than 20,000 rows in one import', 'Split the statement'],
    ['*“Choose the bank account this statement belongs to.”*', 'No bank account selected for the import', 'Pick the account'],
    ['*“The column map must name at least the date and description columns.”*', 'Column mapping incomplete', 'Map date and description at minimum'],
    ['[[balanceContinuityPassed = false]]', 'The statement&rsquo;s own running balance does not add up', 'Resolve the statement before trusting its matches'],
    ['*“Reconciliation <ref> cannot be completed while the difference is ₦X — clear every item first.”*', 'A reconciliation has an unexplained difference', 'Resolve every feed line; never force it'],
    ['*“Choose a statement line and a matching transaction.”* / *“Pick a statement line and a matching transaction.”*', 'A match was submitted with nothing selected', 'Select the line and the transaction'],
    ['*“Enter the statement ending balance from the bank statement.”*', 'Reconciliation started with no ending balance', 'Enter it from the statement'],
  ],
)}

### Poultry, HR and payroll

${table(
  ['Message / code', 'Meaning', 'What to do'],
  [
    ['[[WITHDRAWAL_LOCK]]', 'A sale was attempted inside a flock&rsquo;s withdrawal window', 'Wait until the withdrawal date passes'],
    ['*“Broken/spoiled eggs cannot exceed the total collected.”*', 'Egg grade count exceeds the total', 'Re-check the grade counts'],
    ['*“Grades must sum to the total collected: graded X of Y eggs.”*', 'The five grades do not sum to the total collected', 'Reconcile the grade counts to the total'],
    ['*“Bird capacity must be a positive whole number.”* / *“Initial bird count must be a positive whole number.”*', 'Invalid bird count on a house/flock', 'Enter a positive whole number'],
    ['*“House type must be one of: BROODER, LAYER_PEN, BROILER_PEN, BREEDER_PEN, ISOLATION.”*', 'Invalid house type', 'Choose a valid type'],
    ['*“Choose one of your assigned farm sites — a consolidated report is not available to your account.”*', 'A site-scoped user tried to read all sites', 'Pick an assigned site'],
    ['[[PAYROLL_RUN_NOT_IN_STATE]]', 'A payroll action was attempted on a run not in the required state', 'Follow the run sequence: COMPUTED → HR_APPROVED → FINANCE_APPROVED → PAID'],
    ['[[LOAN_NOT_IN_STATE]]', 'A loan action on a loan not in the required state', 'Check the loan&rsquo;s state before the action'],
    ['[[OFFBOARDING_NOT_IN_STATE]]', 'An offboarding action on a case not in the required state', 'Check the case state'],
    ['[[REQUISITION_ACTION_UNKNOWN]]', 'An unknown action on a requisition', 'Use a valid action'],
  ],
)}

### Data integrity — duplicate codes

${table(
  ['Message / code', 'Meaning', 'What to do'],
  [
    ['*“A user with that email or staff code already exists.”*', 'Duplicate user email or staff code', 'Use a unique email and staff code'],
    ['[[SITE_CODE_TAKEN]] — *“A site code is required (e.g. FRM-KANO-01).”*', 'Duplicate or missing farm site code', 'Use a unique site code'],
    ['[[HOUSE_CODE_TAKEN]] — *“A house code is required (e.g. H-KANO-02).”*', 'Duplicate or missing house code', 'Use a unique house code'],
    ['[[ITEM_CODE_TAKEN]] — *“An item code is required (e.g. FEED-LAYER-02).”*', 'Duplicate or missing item code', 'Use a unique item code'],
    ['[[ACCOUNT_CODE_EXISTS]]', 'Duplicate GL account code', 'Use a unique code'],
    ['[[PO number <n> already exists.]]', 'Duplicate purchase-order number', 'Use a unique PO number'],
    ['*“That product, stage and date already has a live check. Edit that record instead of adding a second one.”*', 'Duplicate stock check', 'Edit the existing check'],
  ],
)}

${callout('danger', `<span class="callout-title">The one rule for every message above</span>
<p>If the system refuses an action, <strong>read the message</strong>. Almost every one names exactly what is wrong and what to do: a missing stock purchase, a stale rate, a closed period, a second signature needed. None of them is a bug to work around. If a message is genuinely unclear, or you believe the guardrail is firing incorrectly, raise an approval ticket (Chapter 3) or contact Systems &amp; Controls at <strong>hello@pluckagroallied.com</strong> — never hand-edit the database to silence it.</p>`)}

## 12.3 Common situations and their answers

${table(
  ['Situation', 'Likely cause', 'Resolution'],
  [
    ['I signed in and was sent straight to a password-change screen', '[[mustChangePassword]] is set (new or reset account)', 'Set a new password; you will then reach your normal landing page'],
    ['A menu item I expect is missing', 'Your role lacks the permission or the role list excludes you', 'Confirm scope with the Director; it is not a bug'],
    ['I am bounced to my landing page when clicking a link', 'The route policy does not permit your role at that path', 'Ask for the document via a route you can open'],
    ['I cannot approve a document I just captured', 'Dual control — the capturer cannot approve', 'Route it to a different approver'],
    ['A cleaning run will not approve', 'Raw stock short, or the mass balance does not tie', 'Book the missing stock or fix the outputs (see 12.2)'],
    ['The control center shows a stale-FX warning', 'Closing rate is more than 14 days old', 'Record today&rsquo;s rate at FX Rates'],
    ['The EV bridge shows a variance', 'A dropped/mis-signed bridge step (should be impossible)', 'Report it as a defect — do not trust the EV until it is fixed'],
    ['A bank reconciliation will not complete', 'A non-zero difference remains', 'Resolve every feed line; never plug the difference'],
    ['Payroll will not release to payment', 'It is only HR-approved; finance has not signed', 'CFO or Director must approve ([[payroll.approve]])'],
    ['A bank statement will not import', 'Size/row limit, .xls format, or an empty reviewed set', 'Split the file, re-save as .xlsx, or re-upload'],
    ['A journal will not post', 'Dated into a closed period, or unbalanced, or a control account', 'Open the period, balance the lines, or post to a non-control account'],
    ['A user is not receiving menus for their role', 'The account has a different role than expected', 'Check the role at [[/settings/users]]'],
  ],
)}

## 12.4 The support and escalation path

${table(
  ['Level', 'Who', 'When to use'],
  [
    ['First line', 'Your HOD / supervisor', 'A permission or scope question, a stuck approval'],
    ['Second line', 'CFO / Finance', 'A treasury, period, reconciliation or payroll-release matter'],
    ['Third line', 'Director', 'An exceptional approval, a user-management change, a data export'],
    ['Systems &amp; Controls', 'hello@pluckagroallied.com', 'A guardrail that fires incorrectly, a defect, a data-integrity concern'],
  ],
)}

---

## 12.5 Per-role checklists

Each checklist is written for the person who holds the role. Work down it in order; the Daily items are the ones that keep the ledger clean, the Weekly and Month-End items are the ones that keep it true.

${callout('tip', `<span class="callout-title">A note on the manual credentials</span>
<p>Where a role below says “sign in as…”, the Chapter 2 credentials directory carries a verified training account for that role. Remember that those credentials are for training and audit only and must be rotated before any broader use.</p>`)}

### Director — Daily / Weekly / Month-End

${table(
  ['Cadence', 'Checklist'],
  [
    ['**Daily**', '1. Open the CFO Control Center ([[/]]) — confirm the period pill is the right period and the FX card is fresh.<br>2. Confirm **Bridge ties to EV · variance ₦0.00**.<br>3. Read the exceptions banner; clear anything critical.<br>4. Approve any pending PO ([[/sales/approve-po]]), stock ([[/procurement/stock-purchases/approve]]), bank instruction ([[/treasury/bank-instructions]]) or approval ticket ([[/governance/tickets]]) that is waiting on you.<br>5. Check the open PO pipeline and any stuck dispatch.'],
    ['**Weekly**', '1. Read the Executive Dashboard ([[/dashboard/executive]]) for the week&rsquo;s direction.<br>2. Review the Liquidity view ([[/dashboard/liquidity]]) — runway, burn, maturities.<br>3. Review the Users &amp; Audit log ([[/settings/users]]) for recent role changes and sign-ins.<br>4. Clear the approval-ticket queue.<br>5. Review any abnormal-mortality write-off awaiting your signature.'],
    ['**Month-End**', '1. Read the Management Report ([[/reports/management]]).<br>2. Confirm the period-close checklist has been completed by Finance ([[/accounting/period-close]]).<br>3. Approve the payroll run release if not yet done ([[payroll.approve]]).<br>4. Review the EV movement and the bridge.<br>5. At year end, read the Closing Year Pack ([[/reports/closing-year]]): opening EV, closing EV, movement, bridge tie.<br>6. Review the audit export ([[reports.export_audit]]) as needed.<br>7. Confirm the closing FX rate is current before the EV is presented.'],
  ],
)}

### CFO — Daily / Weekly / Month-End

${table(
  ['Cadence', 'Checklist'],
  [
    ['**Daily**', '1. Open the CFO Control Center ([[/]]) — check the period, the FX card and the exceptions banner.<br>2. Confirm the bridge ties; act on any [[WORKING_CAPITAL_SHORTFALL]] or [[STALE_CLOSING_FX]].<br>3. Check the bank accounts ([[/treasury/banks]]) and any pending bank instruction.<br>4. Review the stock &amp; milling position ([[/dashboard/stock]]) and any variance awaiting reconciliation.<br>5. Review the farm&rsquo;s abnormal-mortality write-offs and the Farm House pack ([[/finance/farm-house]]).'],
    ['**Weekly**', '1. Work the Liquidity dashboard — runway, burn, maturities.<br>2. Create/approve bank instructions as needed (raise as CFO, approve as Director where you are the checker).<br>3. Review receivables aging ([[/accounting/receivables]]) and chase 31–90 day balances.<br>4. Review payables and Sukuk ([[/finance/payables]]) and settle what is due.<br>5. Review the bank-feed inbox for unreconciled statements ([[/accounting/bank-feeds]]).<br>6. Update the FX rate if stale.'],
    ['**Month-End**', '1. Confirm the trial balance and sub-ledger sync ([[/accounting]]).<br>2. Confirm every bank account is reconciled ([[/accounting/reconciliation]]).<br>3. Review VAT and WHT schedules ([[/accounting/taxes]]) before remittance.<br>4. Approve (or reject) the payroll run at the finance stage ([[payroll.approve]]).<br>5. Review the Financial Statements ([[/accounting/reports]]) and the Management Report.<br>6. Close the period via the wizard ([[/accounting/period-close]]).<br>7. Confirm the EV bridge ties after close and the closing FX is current.<br>8. Review the Farm House consolidation before close.'],
  ],
)}

### Accountant — Daily / Weekly / Month-End

${table(
  ['Cadence', 'Checklist'],
  [
    ['**Daily**', '1. Open Books Health ([[/accounting]]) — clear any trial-balance or sub-ledger flag.<br>2. Work the bank-feed inbox ([[/accounting/bank-feeds]]): import new statements, match/categorise/exclude the lines.<br>3. Resolve any unreconciled item so the difference returns to zero.<br>4. Post any recurring journals due today ([[/accounting/journals]]).<br>5. Review unposted drafts and orphaned lines.'],
    ['**Weekly**', '1. Import the week&rsquo;s bank statements per account; prove running-balance continuity.<br>2. Run the reconciliation workbench ([[/accounting/reconciliation]]) for each account; complete where the difference is zero.<br>3. Review vendor bills ([[/accounting/payables]]) and customer invoices ([[/accounting/receivables]]) for approval queue.<br>4. Review VAT input/output for the week ([[/accounting/taxes]]).<br>5. Re-run the bank-feed suggestions and apply bank rules to recurring narrations.'],
    ['**Month-End**', '1. Run the sub-ledger sync check and the books review.<br>2. Prepare accruals and adjusting journals; post them after approval.<br>3. Reconcile every bank account to its statement.<br>4. Prepare the VAT return summary and the WHT schedule.<br>5. Generate the trial balance, income statement and balance sheet ([[/accounting/reports]]); drill any figure that looks wrong.<br>6. Walk the period-close wizard ([[/accounting/period-close]]) and close the period once reviewed.<br>7. Confirm the closing FX rate is recorded before valuation.'],
  ],
)}

### HOD — Daily / Weekly / Month-End

${table(
  ['Cadence', 'Checklist'],
  [
    ['**Daily**', '1. Open Stock &amp; Milling ([[/dashboard/stock]]) — the day&rsquo;s position.<br>2. Approve pending stock purchases ([[/procurement/stock-purchases/approve]]).<br>3. Approve pending cleaning runs ([[/inventory/daily-cleaning/approve]]) — confirm the mass balance each time.<br>4. Approve pending supplier advances and sales POs ([[/sales/approve-po]]) within your authority.<br>5. Review the leave approvals queue ([[/hr/leave]], as *Leave Approvals*) — dates and relief only.<br>6. Approve expenses submitted by the team ([[/finance/expenses]]) where within your authority.'],
    ['**Weekly**', '1. Review the stock reconciliation workbench ([[/inventory/reconciliation]]) for variances and post or escalate.<br>2. Review dispatch and logistics gaps against POs.<br>3. Review the export ledger ([[/logistics/export-ledger]]) for shipment milestones.<br>4. Approve any approval tickets routed to you ([[/governance/tickets]]).<br>5. Review supplier advances against deliveries.'],
    ['**Month-End**', '1. Confirm every count variance is reconciled and posted.<br>2. Confirm no cleaning run or stock purchase is left pending.<br>3. Review the month&rsquo;s yield and waste percentages against norm.<br>4. Confirm the export ledger ties to dispatched POs.<br>5. Confirm the leave calendar is up to date for the team.<br>6. Hand off any unresolved item to the CFO with the record reference.'],
  ],
)}

### Operations Staff — Daily / Weekly / Month-End

${table(
  ['Cadence', 'Checklist'],
  [
    ['**Daily**', '1. Record today&rsquo;s weighbridge stock purchases ([[/procurement/stock-purchases]]).<br>2. Record the day&rsquo;s cleaning run ([[/inventory/daily-cleaning]]) — raw in, clean and eight grades out; watch the mass balance.<br>3. Record any grade transfers ([[/inventory/transfers]]).<br>4. Record dispatches and waybills ([[/logistics/dispatches]]).<br>5. Record waste sales ([[/sales/waste-sales]]) and any imprest/expense capture ([[/treasury/imprest]], [[/finance/expenses]]).<br>6. Raise an approval ticket for anything exceptional (you cannot approve — route it).'],
    ['**Weekly**', '1. Assist with the blind stock count ([[/inventory/stock-counts]]) — enter only what the floor shows; do not expect book figures.<br>2. Reconcile imprest / petty cash ([[/treasury/imprest]]) against receipts.<br>3. Confirm all dispatches for the week are captured against POs.<br>4. Confirm no cleaning run is left in draft.'],
    ['**Month-End**', '1. Complete any outstanding captures before the period closes.<br>2. Support the HOD&rsquo;s count and reconciliation.<br>3. Confirm every receipt and dispatch for the month is recorded.<br>4. Hand over any open capture to the HOD with the reference.'],
  ],
)}

### Farm Manager — Daily / Weekly / Month-End

${table(
  ['Cadence', 'Checklist'],
  [
    ['**Daily**', '1. Open the Farm Hub ([[/farm]]) — birds, eggs, mortality, alerts.<br>2. Record the daily pen logs for every pen ([[/farm/daily-logs]]): feed, mortality, culls, live weight.<br>3. Record the egg collection ([[/farm/eggs]]) — the five grades, summing to the total collected.<br>4. Record feed &amp; vet usage ([[/farm/feed-vet]]) and any health/biosecurity event ([[/farm/health]]).<br>5. Record farm gate sales ([[/farm/sales]]) and farm expenses ([[/farm/expenses]]).<br>6. Check the feed runway — reorder before it is critical.<br>7. Confirm no flock is inside a withdrawal window before any sale.'],
    ['**Weekly**', '1. Review hen-day production, FCR and feed-per-crate trends.<br>2. Confirm the feed &amp; vet store counts against the book.<br>3. Review mortality patterns against the site tolerance.<br>4. Review the farm daily reports ([[/farm/daily-report]]) for the week.<br>5. Confirm all gate sales are recorded with invoice/waybill.'],
    ['**Month-End**', '1. Confirm every pen log and egg collection for the month is recorded.<br>2. Confirm flock counts and lifecycle states are correct ([[/farm/flocks]]).<br>3. Review abnormal mortality for the month — route write-offs for approval (you cannot approve them).<br>4. Confirm the feed/vet store position and any pending reorder.<br>5. Review the farm&rsquo;s contribution with the CFO Farm House pack ([[/finance/farm-house]], view only).'],
  ],
)}

### HR Manager — Daily / Weekly / Month-End

${table(
  ['Cadence', 'Checklist'],
  [
    ['**Daily**', '1. Open the HR Dashboard ([[/hr]]) — headcount and pending items.<br>2. Record attendance and overtime ([[/hr/attendance]]).<br>3. Process leave requests ([[/hr/leave]]) and relief cover.<br>4. Approve piece-rate sheets ([[/hr/piece-rate]]) after checking pieces and rates.<br>5. Process staff loan requests and repayments ([[/hr/loans-advances]]).<br>6. Review recruitment pipeline and candidate stages ([[/hr/recruitment]]).'],
    ['**Weekly**', '1. Review open loans and their outstanding balances.<br>2. Review leave balances and the leave calendar.<br>3. Review disciplinary cases ([[/hr/relations]]) and appraisals ([[/hr/performance]]).<br>4. Review offboarding cases ([[/hr/offboarding]]) and terminal settlements pending finance.<br>5. Confirm new employees have complete master records ([[/hr/employees]]).'],
    ['**Month-End**', '1. Confirm all attendance and piece-rate sheets for the month are approved.<br>2. Confirm all leave and loan records are current.<br>3. Check the active statutory configuration ([[/hr/payroll]]) — confirm the effective Nigeria Tax Act 2025 bands are the right ones.<br>4. Compute the payroll run ([[computePayrollRunAction]]) → [[COMPUTED]]; review payslips.<br>5. Approve the run at the HR stage ([[HR_APPROVED]]) and route to finance for release ([[payroll.approve]] — CFO/Director).<br>6. After payment, raise statutory remittances ([[payroll_statutory_remittances]]) for PAYE, pension, NHF, NSITF/ITF — due within the configured window.<br>7. Confirm every payslip ([[PSL]]) and the payroll register are generated.<br>8. Remind employees to review their [[/my-hr]] record.'],
  ],
)}

## 12.6 Closing note

This manual was written against the live system: every route, label, prefix, GL code and formula was read from the source tree, and every screenshot was captured from the running application as the role that owns the screen. Where the manual and the screen disagree, the screen — and the code behind it — is right; please report the difference so the manual can be corrected.

${callout('note', `<span class="callout-title">Contact</span>
<p><strong>Pluck Agro Allied Limited</strong> — Systems &amp; Controls<br>hello@pluckagroallied.com<br>Master System Operations Manual · v1.0 · 16 December 2026</p>`)}

<p style="text-align:center;margin-top:18pt;color:#6b7a63;font-size:8pt">— End of Manual —</p>
`;
}
