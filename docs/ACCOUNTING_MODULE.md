# Company-wide accounting module (`/accounting/*`)

One set of books for the three divisions — **Agro Export**, **Poultry Farm** and
**Corporate HQ** — built to the double-entry standard a QuickBooks Online
Advanced user expects: every number on a statement drills down to the journal
line, every journal line names the document that created it, and every document
goes through maker–checker.

This is the reference for the module. Where a claim below is verified by a test
or a live probe, the gate is named.

---

## 1. What exists

| Area | Where |
|---|---|
| Schema | `prisma/schema.prisma` (19 new tables), `prisma/migrations/0022_accounting_module/migration.sql`, `0023_accounting_reconciliation_cutoff/migration.sql` |
| Ledger engines | `src/services/accounting/{posting-engine,journal-service,ap-service,ar-service,bank-feed-engine,financial-statements-engine,tax-engine,books-review-engine,codes,types}.ts` |
| Server Actions | `src/actions/accounting.ts` (25 actions) |
| Pages | `src/app/(dashboard)/accounting/` (13 routes) |
| CSV export | `src/app/api/accounting/export/route.ts` |
| PDF export | `src/app/api/pdf/accounting/[type]/route.tsx` + `src/lib/pdf/{accounting-report,accounting-models}.tsx\|ts` |
| Shell / drawers | `src/components/accounting/{AccountingShell,AccountingDrawers,ReportExportMenu,QuickAccountingEntryMenu}.tsx` |
| Tests | `tests/accounting-quickbooks-module.test.ts` (46 tests) |

### The 13 pages

`/accounting` · `/accounting/chart-of-accounts` ·
`/accounting/chart-of-accounts/[id]/register` · `/accounting/journals` ·
`/accounting/bank-feeds` · `/accounting/reconciliation` ·
`/accounting/payables` · `/accounting/receivables` · `/accounting/taxes` ·
`/accounting/budgets` · `/accounting/reports` ·
`/accounting/reports/drilldown` · `/accounting/period-close`

All 13 return **200** on a production build for an authorized role and **307**
for a role without `accounting.read` (live probe).

---

## 2. RBAC

- Permission `accounting.read` opens the module; `accounting.capture` is the
  maker's right; `accounting.approve` the checker's.
- Roles admitted: **DIRECTOR**, **CFO**, **ACCOUNTANT**. `ACCOUNTANT` is a new
  `Role` value (enum + `FarmManagerStaffDrawer` option); it is a **maker only** —
  it cannot approve.
- Every CSV and PDF route re-checks the role: a role that cannot open the report
  page gets **403** from the export (live probe: HOD / OPERATIONS_STAFF /
  FARM_MANAGER all 403; unauthenticated 401).
- The nav group's 12 links are linked from `/accounting` and gated on
  `role !== 'ACCOUNTANT' || section.id === 'accounting'`.

---

## 3. Money arithmetic

All money is `Decimal` (`@/lib/money`, precision 34, ROUND_HALF_UP). No monetary
value is ever a JS `number` in a service.

**Vendor bill** — `computeBillTotals` (tested with a stub tax-code client):
`subtotal = Σ qty × unitPrice`; `vat = Σ subtotal × VAT rate`; `wht = Σ subtotal
× WHT rate`; `gross = subtotal + vat`; `net payable = gross − wht`. The posting
legs balance: `Dr Expense + Dr Input VAT = Cr Net Payable + Cr WHT Payable`.

**Accounting invoice** — `computeInvoiceTotals`: `gross = subtotal + output VAT`;
`net receivable = gross − WHT receivable`; the GL control account is debited by
**net**, not gross.

**Bank feed dedupe** — `rowFingerprint` is SHA-256 of
`bankAccountId|txDate|direction|amount|externalRefOrDesc|sameDaySeq`. An
identical re-imported row is skipped; two genuine identical same-day fees are
kept apart by the sequence suffix.

---

## 4. Statement identities — the part that must not be wrong

`tests/accounting-quickbooks-module.test.ts` §8 and §9 pin these; a 9-journal
synthetic ledger (`J1`…`J9`) was run through an in-memory certification script to
prove all of them together (trial balance, balance sheet, indirect cash flow,
AR/AP aging tie-out, P&L → retained earnings).

### Balance sheet

`Assets = Liabilities + Equity + current-period earnings`.

- **Contra-assets are presented as a deduction.** An `CONTRA_ASSET` (accumulated
  depreciation, code 1690) is credit-normal: its balance is shown **negative**
  inside total assets, so it *reduces* `assetsTotal`. Adding it instead overstated
  assets by twice the accumulated depreciation and broke the sheet. (test §9)

### Indirect cash flow

`Opening cash + Operating + Investing + Financing + FX = Closing cash`, and the
identity is checked against the actual change in the cash accounts.

- The cash impact of a non-cash account is **`credits − debits`** on that
  account, whatever its normal balance (`cashImpactOf`). This is the double-entry
  identity, not a convention: every debit is matched by a credit, so the sum of
  `credits − debits` over non-cash accounts equals the net debit that landed in
  cash. Reading it off `normalBalance` inverted every liability and equity
  account — a payable built up by a supplier bill came out as a *use* of cash and
  the identity failed. (test §8)

### AR / AP aging tie to the GL control account

- **AP aging** reads `netPayableToVendor − amountPaid − creditsApplied`.
- **AR aging** reads `netReceivableToCompany − amountReceived − creditsApplied`.
  It used to read `grossTotalAmount`, which is `gross` including the WHT the
  customer withholds and remits on our behalf; the GL control account 1220 is
  debited by net, so gross aging never tied. Live: aging total ₦3,075,000.00 =
  GL 1220 ₦3,075,000.00. (test §10)

### Trial balance

Debits = credits per division and consolidated, with opening / period / closing
columns against the period window.

---

## 5. Maker–checker

- `createManualJournal` / `createVendorBill` / `createAccountingInvoice` are the
  makers' path; `approveManualJournal` / `approveVendorBill` /
  `approveAccountingInvoice` are the checkers'.
- `SELF_APPROVAL_NOT_PERMITTED` blocks approving a document you captured — the
  live probe hit it on the first attempt, exactly as designed.
- A manual journal may not post to a **control account** without an explicit
  CFO/DIRECTOR override and reason: `CONTROL_ACCOUNT_REQUIRES_OVERRIDE`
  (live-verified).
- Reversing a posted journal stamps the original `REVERSED` and posts a mirror
  entry (`JOURNAL_ALREADY_REVERSED` guards a second reversal).
- Approving a bill or invoice auto-posts the sub-ledger to the GL
  (`AUTO_SUBLEDGER` journal), so there is no unposted-approved gap; the books
  review's `UNPOSTED_SUBLEDGERS` check stays at 0.

---

## 6. Bank feeds & reconciliation

1. **Import** — `parseStatementCsv` (single signed amount or separate
   debit/credit columns; strips ₦, $, commas) → `importStatement` assigns a
   `BSI-…` import ref and writes `FOR_REVIEW` feed lines with a dedupe
   fingerprint.
2. **Categorize** — `categorizeFeedLine` posts a balanced journal (split-to-the-
   kobo, `CATEGORIZE_SPLIT_MISMATCH` if legs ≠ bank amount) and marks the line
   `CATEGORIZED`; `undoCategorizeFeedLine` reverses it.
3. **Reconcile** — `saveBankReconciliationAction` computes
   `opening cleared + cleared movement = cleared balance`, `difference =
   statement ending − cleared`; `completeBankReconciliationAction` refuses unless
   the difference is ₦0.00 and then stamps `CLEARED` transactions `RECONCILED`.

Live: an import of two same-day identical fees kept both lines (distinct
fingerprints), a categorised line posted `JE-…010`, and the resulting ledger
balanced.

---

## 7. Tax

- VAT return summary: output VAT (sales) vs input VAT (purchases) → net position.
- WHT schedule: payable (withheld from vendors) and receivable (suffered).
- `statutoryDueDate` = the 21st of the following month.
- Tax codes seeded: `VAT-7.5` (2310), `VAT-IN-7.5` (1350), `EXP-ZERO`,
  `AGRO-EXEMPT`, `WHT-SUP-5` (2320), `WHT-DIR-10`, `WHT-PROF-10`, `WHT-REC-5`,
  `WHT-RENT-10`.

---

## 8. Period close and the books review

- `fiscal_periods` (migration 0021) is the close register: OPEN → SOFT_CLOSED →
  HARD_LOCKED, non-overlapping by EXCLUDE constraint.
- Every dated accounting table carries the `enforce_open_fiscal_period` trigger:
  0022 added 7 (`vendor_bills`, `vendor_bill_payments`, `vendor_credit_notes`,
  `accounting_invoices`, `customer_credit_notes`, `bank_transactions`,
  `bank_statement_feed_lines`) and **0023** adds `bank_reconciliations` on its
  `statement_end_date`. The journal-line CHECKs
  (`chk_journal_line_one_sided`, `chk_journal_line_nonneg`) live in 0016.
- `/accounting/period-close` runs `runBooksReview`, whose 8 checks are
  `TRIAL_BALANCE`, `UNCATEGORIZED_FEED`, `UNRECONCILED_BANK_TX`,
  `OPEN_RECONCILIATIONS`, `UNPOSTED_SUBLEDGERS`, `CONTROL_ACCOUNT_OVERRIDES`,
  `PENDING_JOURNALS`, `NEGATIVE_CASH`. Each carries a `severity` and `message`;
  `readyToClose` is false while any is `FAIL`.

---

## 9. Exports

**CSV** — `/api/accounting/export?report=…`: `trial-balance`, `profit-loss`,
`balance-sheet`, `cash-flow`, `ar-aging`, `ap-aging`, `gl-register`
(`?accountId=`), `chart-of-accounts`, `tax-vat-wht`. Unknown → 404. Cells are
guarded by `toCsv` (formula-leading `= + - @` prefixed with an apostrophe — the
`[=+\-@]` guard is asserted in test §5).

**PDF** — `/api/pdf/accounting/[type]`: `trial-balance`,
`general-ledger-register` (needs `?accountId=`; 400 without, 404 for an unknown
account), `profit-loss`, `balance-sheet`, `cash-flow`, `ar-aging`, `ap-aging`,
`chart-of-accounts`, `financial-statements-pack`,
`bank-reconciliation-certificate` (`?id=`), `vendor-bill-voucher` (`?billId=`
or AP-aging fallback), `accounting-invoice` (`?invoiceId=` or AR-aging
fallback), `tax-vat-wht-schedule`. All 13 stream a real Pluck-letterhead PDF
(live-verified 200 `application/pdf`). Unknown type → 404.

Every type a page emits is checked against the catalogue in test §5 — the chart
page and the six report tabs used to emit `chart-of-accounts`, `balance-sheet`,
`cash-flow`, `ar-aging` and `ap-aging`, none of which the route knew.

---

## 10. Error text

`describeActionError` (`src/lib/action-error-text.ts`) now carries every
`PostingError` code the accounting engines raise (`UNBALANCED_JOURNAL`,
`CONTROL_ACCOUNT_REQUIRES_OVERRIDE`, `SELF_APPROVAL_NOT_PERMITTED`, …), so an
accountant sees the sentence the engine wrote rather than "The action failed".
Unknown driver errors still fall through to the generic sentence (test §7).

---

## 11. Charts of accounts seeding

Migration 0022 inserts the company-wide IFRS chart of accounts (1010–7110) and
the nine tax codes as seed rows. The live database was reconciled to it after
apply: 52 `gl_accounts` (18 control), 9 tax codes, 26 `trg_*_open_period`
triggers, `journal_entries`/`journal_lines` at 0 rows. The poultry division's 14
pre-existing accounts (1110, 1120, 1440, 1450, 1470, 1550, 1560, 1569, 2110,
4130, 4140, 5130, 5140, 6120) were left untouched.

---

## 12. Gates

| Gate | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npx vitest run` | 63 files passed / 1 skipped; 690 tests passed / 6 skipped |
| `next build` (with env recipe, `NODE_OPTIONS=--max-old-space-size=1536`) | exit 0 |
| `npx tsx scripts/verify-financial-reconciliation.ts` | exit 0, 6/6 PASS, "GO-LIVE SIGN-OFF: NOT GRANTED" |
| Live pages (§1) | 12/12 + register + drilldown 200 |
| Live exports | 8 CSVs 200; 13 PDFs 200; 1 verified 400; unknown type 404 |
| RBAC | HOD / OPS / FARM_MANAGER: page 307, export 403 |

The `NODE_OPTIONS` heap cap is required in this 2 GB container: the uncapped
build OOMs during static page generation and leaves `.next` without a `BUILD_ID`.

---

## 13. Known limit

`src/lib/documents/registry.ts` is a separate, exhaustive catalogue (`DocType` in
`loaders.ts`, `DocumentViewDispatcher`, `/documents/[type]/[id]`) for the
operational share hub. The 13 accounting documents live at
`/api/pdf/accounting/[type]` with their own role gate and were deliberately not
folded into that registry; if the hub should list them, that is an additive
change to `DOC_DEFINITIONS` plus a loader branch, not a rename of the PDF types.
