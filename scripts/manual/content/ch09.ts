import { callout, fig, formula, table, worked } from '../md';

export default function ch09(): string {
  return `
# <span class="chnum">Chapter 9</span>QuickBooks-Grade Accounting & Statement-Centric Bank Feeds

<p class="lede">The accounting module is a full double-entry ledger: a chart of accounts, journals, vendor bills, customer invoices, VAT and withholding schedules, budgets, financial statements and a period-close wizard. Its centrepiece is the bank feed — a statement-centric workbench that ingests a real bank statement, proves its running balance, matches every line, and will not let a reconciliation complete while a kobo is unexplained.</p>

## 9.1 Books Health — the landing page

The Accountant lands on [[/accounting]], the Books Health hub. It is the quickest answer to “is the ledger sound right now?” — trial-balance checks, sub-ledger sync, unposted items and the review run.

${fig('books-health', 'Books Health at [[/accounting]] — the Accountant&rsquo;s landing page. Trial-balance and sub-ledger checks, unposted items, and the run controls sit on one screen.', { num: '9.1' })}

${table(
  ['Check', 'What it proves'],
  [
    ['Trial balance', 'Total debits = total credits across every posted journal'],
    ['Sub-ledger sync', 'The AP / AR control accounts agree with the vendor-bill and customer-invoice sub-ledgers'],
    ['Books review run', 'The engine walks the ledger for anomalies — unposted drafts, orphaned lines, unbalanced entries'],
  ],
)}

## 9.2 The chart of accounts

The chart at [[/accounting/chart-of-accounts]] is the ledger&rsquo;s backbone: every account with its code, name, type and active flag. Control accounts are flagged so the ledger can refuse a direct manual posting to them.

${fig('chart-of-accounts', 'The Chart of Accounts at [[/accounting/chart-of-accounts]] — every GL account with its code, type and active state. A register drill-down is reachable from each account.', { num: '9.2' })}

The principal codes the rest of the system posts to:

${table(
  ['Code', 'Account', 'Type'],
  [
    ['[[1010]]', 'Cash on hand', 'Asset'],
    ['[[1130]]', 'Bank — corporate', 'Asset'],
    ['[[1210 / 1220]]', 'Receivables — export / domestic', 'Asset'],
    ['[[1310]]', 'Supplier advances', 'Asset'],
    ['[[1340]]', 'Staff loans &amp; advances receivable (control)', 'Asset'],
    ['[[1350]]', 'Input VAT', 'Asset'],
    ['[[1360]]', 'WHT credit receivable', 'Asset'],
    ['[[1410 / 1420 / 1430]]', 'Inventory — raw / WIP / finished', 'Asset'],
    ['[[1610 / 1620 / 1630]]', 'Fixed assets — land / plant / vehicles', 'Asset'],
    ['[[1690]]', 'Accumulated depreciation', 'Asset contra'],
    ['[[1710]]', 'Investments', 'Asset'],
    ['[[2110]]', 'Trade payables (and farm payable)', 'Liability'],
    ['[[2210]]', 'Corporate payables', 'Liability'],
    ['[[2310]]', 'VAT output', 'Liability'],
    ['[[2320]]', 'WHT payable', 'Liability'],
    ['[[2330]]', 'PAYE &amp; pension payable', 'Liability'],
    ['[[2340]]', 'Pension payable — PFA', 'Liability'],
    ['[[2350]]', 'NHF payable', 'Liability'],
    ['[[2360]]', 'NSITF &amp; ITF payable', 'Liability'],
    ['[[2410]]', 'Accrued expenses', 'Liability'],
    ['[[3110 / 3120 / 3130]]', 'Share capital / retained earnings / director draws', 'Equity'],
    ['[[4110 / 4120]]', 'Export sales / local sales', 'Revenue'],
    ['[[4130 / 4140]]', 'Egg revenue / bird &amp; manure revenue', 'Revenue'],
    ['[[4150 / 4160]]', 'Service revenue / storage revenue', 'Revenue'],
    ['[[5110]]', 'COGS — export', 'Expense'],
    ['[[5120]]', 'Freight &amp; export logistics', 'Expense'],
    ['[[5130]]', 'Poultry feed / vet / amortization COGS', 'Expense'],
    ['[[5140]]', 'Abnormal mortality loss', 'Expense'],
    ['[[5210]]', 'Salaries &amp; wages', 'Expense'],
    ['[[5220]]', 'Rent', 'Expense'],
    ['[[5230]]', 'Diesel &amp; power', 'Expense'],
    ['[[5240]]', 'Professional fees', 'Expense'],
    ['[[5250]]', 'Insurance', 'Expense'],
    ['[[5310]]', 'Depreciation expense', 'Expense'],
    ['[[6110]]', 'Administrative staff costs', 'Expense'],
    ['[[6120]]', 'Farm overhead', 'Expense'],
    ['[[6210]]', 'Bank charges', 'Expense'],
    ['[[6230]]', 'Selling &amp; distribution', 'Expense'],
    ['[[7110]]', 'FX gain / loss', 'Income / expense'],
  ],
)}

## 9.3 Journals — manual entries, approval and reversal

The Journals studio at [[/accounting/journals]] is where a manual double entry is written, submitted for approval, posted or reversed. A manual journal cannot post itself: it is created ([[accounting.capture]]), approved ([[accounting.approve]]), and only then posted. A posted journal can be reversed, and auto-reversals and recurring templates can be run on a schedule.

${fig('journals', 'The Journals studio at [[/accounting/journals]] — manual entries with their lines, their approval status and the reversal / recurring controls.', { num: '9.3' })}

${table(
  ['Journal action', 'Effect'],
  [
    ['Create manual journal', 'Writes a [[DRAFT]] entry with balanced lines — debits must equal credits'],
    ['Approve / reject', 'Moves the draft to posted or rejected; the approver cannot be the creator'],
    ['Reverse posted journal', 'Writes the mirror entry, keeping the original intact'],
    ['Auto-reversals', 'Runs any entries flagged for automatic reversal on their reversal date'],
    ['Recurring templates', 'Creates and runs templates that post on a cadence'],
  ],
)}

${formula('The journal posting invariants', `
Every posted entry:   Σ debits == Σ credits     (to the kobo)
Entry date must fall in an OPEN fiscal period   (trigger: enforce_open_fiscal_period)
Control accounts (is_control_account = TRUE) refuse a direct manual posting
Posted entries are immutable — a correction is a reversal, never an edit
`)} 

## 9.4 Payables, receivables, VAT and WHT

Four sub-ledgers sit under the ledger and each posts to its own control account.

${fig('accounting-payables', 'Vendor Bills &amp; Payables at [[/accounting/payables]] — bills from vendors, their approval state, and the payment that clears them.', { num: '9.4' })}

${fig('accounting-receivables', 'Customer Invoices &amp; Receivables at [[/accounting/receivables]] — invoices raised, receipts applied, and the outstanding balance.', { num: '9.5' })}

${table(
  ['Sub-ledger', 'Document flow', 'Control account'],
  [
    ['Payables (AP)', 'Vendor bill → approve → pay; credit notes reduce a bill', '[[2110]] (trade) / [[2210]] (corporate)'],
    ['Receivables (AR)', 'Customer invoice → approve → receipt; credit notes reduce an invoice', '[[1210]] / [[1220]]'],
    ['VAT', 'Output VAT on sales invoices; input VAT on approved vendor bills', '[[2310]] output / [[1350]] input'],
    ['WHT', 'Withheld on vendor bills (to remit); suffered on own invoices (to offset)', '[[2320]] payable / [[1360]] receivable'],
  ],
)}

${fig('taxes', 'VAT &amp; WHT at [[/accounting/taxes]] — the VAT return summary and the withholding-tax schedule, both derived from the posted ledger so they always agree with the trial balance.', { num: '9.6' })}

${formula('VAT return and WHT schedule — src/services/accounting/tax-engine.ts', `
VAT return (per tax period, per division):
  outputVatTotal = Σ VAT on approved sales invoices (taxable base × rate)
  inputVatTotal  = Σ VAT on approved vendor bills
  netVatPosition = outputVatTotal − inputVatTotal
      positive → payable to FIRS      negative → refundable / carried forward
  Ties to the closing balances on 2310 (output) and 1350 (input)

WHT schedule:
  withheld from vendor bills      → 2320 WHT payable      (what the company remits)
  suffered on the company's sales → 1360 WHT receivable   (what it can offset)
`)} 

## 9.5 Budgets

Budgets at [[/accounting/budgets]] are set per division and approved before they become the comparison baseline. A budget line carries its GL account, its period and its amount; actuals are compared against it.

${fig('budgets', 'Divisional Budgets at [[/accounting/budgets]] — budget lines by GL account and period, with an approval step before a budget becomes the baseline.', { num: '9.7' })}

## 9.6 Financial statements

The statements at [[/accounting/reports]] are generated from the posted ledger: the trial balance, the income statement, the balance sheet and the cash-flow view — each with a drill-down to the journals behind any figure.

${fig('accounting-reports', 'Financial Statements at [[/accounting/reports]] — trial balance, income statement and balance sheet generated from the ledger, each figure drillable to its journals.', { num: '9.8' })}

${callout('note', `<span class="callout-title">Why the statements cannot drift from the EV</span>
<p>The statements and the CFO Control Center are both reading the same posted journal lines. The enterprise value is defined as total assets less total liabilities; the balance sheet is those same totals laid out. If the statements balance and the sub-ledgers agree with their control accounts, the EV bridge will tie. Chapter 11 shows the valuation identity in full.</p>`)}

## 9.7 The period-close wizard

The close at [[/accounting/period-close]] walks the accountant through locking a period: confirm the trial balance, clear the sub-ledgers, post accruals, then close the period so no further posting can land in it. Once closed, the date range is protected by the database trigger.

${fig('period-close', 'The Period Close wizard at [[/accounting/period-close]] — the checklist that takes a period from open to closed, after which the ledger refuses postings dated inside it.', { num: '9.9' })}

${table(
  ['Close step', 'What it confirms before the period locks'],
  [
    ['Trial balance', 'Debits equal credits'],
    ['Sub-ledger sync', 'AP and AR control accounts agree with their sub-ledgers'],
    ['Accruals &amp; adjustments', 'Any accrual or correcting journal is posted'],
    ['Bank reconciliation', 'Each bank account is reconciled to its statement (section 9.9)'],
    ['Close', 'The period flips to CLOSED; the trigger refuses any further posting inside it'],
  ],
)}

## 9.8 Statement-centric bank feeds — the centrepiece

The bank feed at [[/accounting/bank-feeds]] is the most demanding screen in the accounting module, and the most useful. It starts from the **bank&rsquo;s own statement** — not from a list of internal expectations — ingests it, proves it, and matches it line by line to the ledger.

${fig('bank-feeds', 'Bank Feeds at [[/accounting/bank-feeds]] — the statement-centric workbench. Each imported statement is listed with its file, its date range, its row counts and its balance-continuity result; unmatched and suggested matches are worked from the inbox.', { num: '9.10' })}

### Step 1 — the statement import

The accountant uploads a real bank statement file: [[.xlsx]], [[.xlsm]], [[.csv]], or pasted text. The parser ([[src/services/accounting/excel-statement-parser.ts]]) does the hard part that a naive importer skips:

${formula('What the statement parser does before anything is written', `
POST /api/accounting/bank-feeds/parse   (multipart file)
  → DISCOVER the header row            (bank title blocks above the table are common)
  → auto-map the bank's own column names to the 7 canonical columns
  → parse every row with Decimal.js
  → PROVE the running-balance continuity
  → report every skipped / rejected row WITH its Excel row number

NOTHING is written to the database at parse time —
the accountant reviews the preview and the mapping, then imports.

Limits:  STATEMENT_MAX_BYTES = 10 MB   ·   STATEMENT_MAX_ROWS = 10,000
        legacy .xls refused: "choose File → Save As → Excel Workbook (.xlsx)"
`)} 

The seven canonical columns the template ships with:

${table(
  ['Column', 'Header', 'Required', 'Hint'],
  [
    ['[[transactionDate]]', 'Transaction Date', 'Yes', 'DD/MM/YYYY or YYYY-MM-DD'],
    ['[[valueDate]]', 'Value Date', 'No', 'Optional; defaults to the transaction date'],
    ['[[narration]]', 'Narration / Description', 'Yes', 'Bank transaction particulars'],
    ['[[reference]]', 'Reference / Session ID', 'No', 'NIP Session ID / Cheque / SWIFT Ref'],
    ['[[debit]]', 'Debit (Money Out)', 'No', 'Outflow amount — dual-column mode'],
    ['[[credit]]', 'Credit (Money In)', 'No', 'Inflow amount — dual-column mode'],
    ['[[runningBalance]]', 'Running Balance', 'No', 'Closing balance after this line'],
  ],
)}

${callout('tip', `<span class="callout-title">The preview is free; the import is deliberate</span>
<p>Parse writes nothing to the ledger. Re-reading the same file with a different column mapping or date order costs nothing, so the accountant can get the mapping right before a single row touches the books. The import drawer shows the reviewed rows — the ledger then receives exactly the rows that were previewed, not a re-parse that might differ.</p>`)}

### Step 2 — the import, proven

[[importBankStatementAction]] writes the reviewed rows as [[BankStatementFeedLine]] records against a [[BankStatementImport]]. Two mechanisms make the import safe to repeat:

${formula('Import provenance and de-duplication', `
BankStatementImport records:
  fileSha256              — same file recognised on re-upload
  detectedHeaderRow, dateFormatUsed, columnMappingSnapshot
  opening/closing statement balance, totalDebits/totalCredits imported
  balanceContinuityPassed + continuityWarningNotes

Each BankStatementFeedLine carries:
  rowFingerprint = SHA-256( bankAccountId | txDate | direction | amount |
                            externalRefOrDesc | sameDaySeq )   ← UNIQUE
  status         = FOR_REVIEW   (default)

  → an overlapping re-import SKIPS the duplicate row (same fingerprint)
  → two genuine identical same-day fees both import (the sequence suffix differs)
`)} 

${callout('warn', `<span class="callout-title">Running-balance continuity is the proof</span>
<p>The parser re-derives the running balance line by line. If the statement&rsquo;s own arithmetic breaks — a missing line, a duplicated line, a truncated page — the import records <code>balanceContinuityPassed = false</code> with notes naming the first break. A statement whose continuity fails is not a clean source; the accountant resolves the statement before trusting its matches.</p>`)}

### Step 3 — the feed inbox: match, categorise, transfer, exclude

Each feed line starts in status [[FOR_REVIEW]] and is resolved one of four ways:

${table(
  ['Resolution', 'What it does', 'Resulting status'],
  [
    ['**Match** to an existing bank transaction', 'Links the statement line to the ledger entry it corresponds to (with a confidence % when suggested)', '[[MATCHED]]'],
    ['**Categorise** to a GL account', 'Creates the posting directly — the line is classified to an account (VAT, bank charge, expense)', '[[CATEGORIZED]]'],
    ['**Record a statement transfer**', 'A move between the company&rsquo;s own accounts that both sides of the statement show', 'resolved'],
    ['**Exclude**', 'A line that is not the company&rsquo;s business (bank error, reversed item)', '[[EXCLUDED]]'],
  ],
)}

${fig('reconciliation', 'The Reconciliation workbench at [[/accounting/reconciliation]] — statement ending balance against cleared book balance, with the difference surfaced for every account.', { num: '9.11' })}

The feed inbox also learns: **bank rules** ([[createBankFeedRuleAction]]) match text by [[CONTAINS]], [[STARTS_WITH]] or [[EXACT]], so a recurring narration can be categorised automatically on the next statement. Suggested matches can be re-scanned and accepted in batch.

${formula('Bank feed line status — prisma enum BankFeedLineStatus', `
FOR_REVIEW  → the default; the line is waiting for the accountant
MATCHED     → linked to an existing ledger transaction
CATEGORIZED → posted directly to a GL account
EXCLUDED    → not the company's business; left out of the reconciliation

Bank rule match modes:  CONTAINS  ·  STARTS_WITH  ·  EXACT
`)} 

### Step 4 — the reconciliation

The reconciliation at [[/accounting/reconciliation]] compares the statement&rsquo;s ending balance with the cleared book balance. When every feed line is resolved (matched, categorised or excluded) the difference should be zero, and only then can the reconciliation complete.

${formula('Bank reconciliation — the arithmetic that must tie', `
BankReconciliation:
  statementEndingBalance     (from the bank statement)
  openingClearedBalance      (book, at period start)
  clearedBalance             (book, after cleared transactions)
  difference = statementEndingBalance − clearedBalance       → must be 0

Status: DRAFT → (complete)   with completedById + completedAt
  a reconciliation cannot complete while difference ≠ 0
`)} 

${worked('Worked example — clearing a statement difference', `
<p>A bank account&rsquo;s statement ends at <strong>₦18,420,000</strong>. The book&rsquo;s cleared balance is <strong>₦18,395,000</strong> — a difference of ₦25,000 that must be explained, not forced.</p>

${table(
  ['Feed line found in the inbox', 'Resolution', 'Effect on cleared balance'],
  [
    ['Bank charge ₦2,500, not yet booked', 'Categorise to [[6210]] Bank charges', '− ₦2,500'],
    ['Customer receipt ₦25,000, in the ledger', 'Match to the existing bank transaction', '+ ₦25,000'],
    ['An unrelated ₦2,500 return, not company business', 'Exclude', 'no effect'],
  ],
)}

<p>After resolving these lines the cleared balance moves to ₦18,420,000, the difference is <strong>₦0.00</strong>, and the reconciliation can complete. Every step was a decision about a real statement line — never a plug entry to force the difference to zero.</p>
`)}

${callout('danger', `<span class="callout-title">Never force a reconciliation</span>
<p>A non-zero difference is a finding, not an inconvenience. The workbench will not complete while it is non-zero, and it should not be made to. If a real reconciling item cannot be found, the correct response is to re-read the statement (continuity check first) and re-scan the feed for a missing or duplicate line — not to post a balancing entry.</p>`)}

## 9.9 Budgets, reports and the sub-ledger sync check

Two cross-checks close the accounting chapter. The **sub-ledger sync check** ([[runSubledgerSyncCheckAction]]) proves that each control account equals the sum of its sub-ledger — AP against vendor bills, AR against customer invoices. The **books review run** ([[runBooksReviewAction]]) walks the whole ledger for the anomalies that a manual review misses.

${table(
  ['Cross-check', 'What it asserts'],
  [
    ['Sub-ledger sync — AP', 'Control account [[2110]] / [[2210]] = Σ open vendor bills'],
    ['Sub-ledger sync — AR', 'Control account [[1210]] / [[1220]] = Σ open customer invoices'],
    ['Trial balance', 'Σ all debits = Σ all credits'],
    ['Books review', 'No unbalanced drafts, no orphaned lines, no postings outside an open period'],
  ],
)}

## 9.10 Accounting guardrails at a glance

${table(
  ['Guardrail', 'Where enforced', 'What the user sees'],
  [
    ['Statement file too large / too many rows', 'Parser limits (10 MB / 10,000 rows)', '*“The file is larger than 10 MB. Split the statement and upload in parts.”*'],
    ['Legacy .xls', 'Parser', '*“Legacy .xls workbooks are not supported… Save As Excel Workbook (.xlsx)”*'],
    ['Zero reviewed rows', '[[importBankStatementAction]]', '*“There are no reviewed rows to import. Upload the statement again.”*'],
    ['Too many rows in one import', '[[importBankStatementAction]]', '*“Too many rows in one import — split the statement by month.”*'],
    ['Duplicate statement line', '[[rowFingerprint]] unique', 'The row is skipped on re-import'],
    ['Broken running balance', 'Parser continuity check', '[[balanceContinuityPassed = false]] with the first break'],
    ['Manual journal to a control account', '[[is_control_account = TRUE]]', 'Posting refused'],
    ['Posting into a closed period', 'Database trigger', '[[enforce_open_fiscal_period]] exception'],
    ['Unbalanced journal', 'Posting engine', 'Refused — debits must equal credits'],
    ['Incomplete reconciliation', 'Difference ≠ 0', 'Cannot complete'],
  ],
)}
`;
}
