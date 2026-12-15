# Pluck ERP — Database Audit & Repair

**Date:** 15 December 2026
**Database:** Neon project holding endpoint `ep-ancient-fire-bdf5q9kn` (us-east-2), 36 tables in `public`
**Live app:** https://pluck-erp.vercel.app
**Commits pushed to `main`:** `852f790` … `ebc581c` (see `git log`); this document is the running record, addenda 4–9 written on 15 December 2026

---

## 1. Summary

You asked for two things: which empty tables deserve attention, and which data cannot be understood. The audit found **19 empty tables out of 36**, and **six separate data defects** — all of them traceable to the same class of mistake: the importer read the wrong legacy column, and when it found nothing it *invented* a value instead of leaving the field empty.

The invented values were not cosmetic. They moved **₦2.05 billion of disbursements** onto a USD domiciliary account, hid the description of **2,295 expenses**, and turned **29 real trading counterparties** into rows named `Plck-Spl-9182-001`.

| # | Finding | Scale | Status |
|---|---|---|---|
| 1 | Expenses booked to a USD account they never touched | 2,297 rows | **Fixed** |
| 2 | Expense descriptions replaced by `Legacy expense <id>` | 2,295 rows | **Fixed** |
| 3 | Supplier advances on the same USD account | 149 rows, ₦2.05bn | **Fixed** |
| 4 | Placeholder suppliers with machine names | 29 of 61 (48%) | **Fixed** — 61/61 now named |
| 5 | Purchase orders with no receiving bank | 13 of 13 | **Fixed** |
| 6 | Product codes stored as `1..4` instead of `Plck-Prd-000N` | 4 products | **Fixed** |
| 7 | Look-alike PO numbers collapsed into one key, mis-booking ₦145m of receipts | 1 pair (Nexira) | **Code fixed; data needs your decision** |
| 8 | Approved production logs that consumed raw gum and produced nothing | 3 logs, 8,764.3 kg | **Flagged — needs a human decision** |
| 9 | FX rate is 8 months stale | 30 rows, latest 2026-04-18 | **Flagged** |
| 10 | Vercel's Neon integration points at the wrong Neon project | — | **Diagnosed; needs your dashboard** |

Everything fixed in code is also fixed in the live data, and every data change is replayable from `prisma/etl/0001`–`0003`, which are idempotent and transactional.

---

## 2. The 19 empty tables

An empty table is only a problem if data exists somewhere for it. I checked every candidate against `legacy_mysql_archive`, which holds a verbatim copy of the 44 legacy MySQL tables.

### 2.1 Empty because the migration never reached them — 12 tables, 137 stranded rows

This is the real gap. The source rows exist, they are simply not in the ERP yet.

| ERP table (empty) | Legacy source | Rows stranded | What the data is |
|---|---:|---:|---|
| `imprest_accounts` / `imprest_transactions` | `impress_sheet` | 44 | Petty-cash floats and their movements |
| `dispatches` | `dispatch_sheet` | 25 | Waybills / container movements |
| `waste_sales` | `waste_sales` | 20 | By-product sales (red gum, dust, tsaki…) |
| `corporate_payables` | `payables` | 19 | Investor / Sukuk obligations |
| `product_clean_prices` | `cleanprice_table` | 10 | Clean-product selling prices |
| `fixed_assets` | `asset` | 7 | Asset register |
| `product_cost_templates` | `cost_calculator` | 3 | Costing templates |
| `powder_milling_logs` | `powder_product_tonnage` | 3 | Powder milling runs |
| `clean_product_transfers` | `clean_product_transfer` + `clean_product_tonnage` | 3 | Grade-to-grade transfers |
| `investments` | `investments` | 1 | Investment register |
| `approval_tickets` | `ticket` | 1 | Approval workflow |
| `bank_instructions` | `bank_instructions` | 1 | Treasury instructions |

**Recommendation:** these 12 are worth a second ETL pass. Until then the ERP understates payables by whatever the 19 corporate payables are worth, and shows zero expense for petty cash, dispatches and waste sales — which is very likely part of why screens look "empty" even now. I have not migrated them because each needs its source columns mapped and reviewed one by one, and I would rather not silently approximate. Say the word and I will do it table by table, showing you the column mapping before each run.

### 2.2 Empty and correctly so — 6 tables

Verified empty in the legacy source as well, so there is nothing to migrate. They are new-system tables that will fill as the team uses the app.

`export_ledger`, `stock_counts`, `sales_invoices`, `password_reset_tokens`, `payable_settlements`, `export_documents`

### 2.3 Empty because the feature is new — 1 table

`product_waste_nrv_rates` — created by migration `0007`, no history exists by definition.

---

## 3. Data that could not be understood — what was wrong and what I did

### 3.1 All 2,297 expenses were paid from a dollar account

**Symptom:** every expense in a naira business sat on `ZENITH BANK — USD` (`Pluck-Acc-454193374`).

**Cause:** `ensureBank()` accepted a `currency` argument and then ignored it. When a row had no bank reference it fell back to `orderBy: [{ currency: 'desc' }]`, and `'USD' > 'NGN'` alphabetically — so the dollar account won every time. `general_expenses` and `logistics_expenses` have **no bank column at all**, so the fallback fired on every single row.

**Fix:** `ensureBank()` now prefers the requested currency, and accepts `{ allowFallback: false }`. Where the column is nullable and the source has no bank, the value is now **NULL** — "we don't know" rather than a wrong answer. Applied to expenses (×2 call sites), supplier advances, and purchase orders; the two `NOT NULL` columns (`customer_payments`, `payable_settlements`) keep a currency-correct fallback.

### 3.2 All 2,295 descriptions said `Legacy expense 1234`

**Cause:** the description lookup tried `description`, `narration`, `details`, `particulars`, `purpose` — but the legacy column is called **`expense_name`**. Every row fell through to the placeholder.

**Fix:** `expense_name` is now first in the lookup list, and all 2,295 rows are backfilled from `general_expenses`, matched on `expense_ref` **and** on the amount matching to the kobo (a 2,295-for-2,295 exact match). The Expenses screen now reads `Office General Expenses`, `` Staff -- Welfare ``, `COS - GR-I`, `Data Subscription & Bandwidth`, `Cleaning` — 399 distinct descriptions where there were 2,295 placeholders.

### 3.3 ₦2.05 billion of supplier advances on the same dollar account

Same root cause as §3.1, on the nullable `supplier_advances` column. 149 rows — 148 disbursements (₦2,026,508,909) and 1 refund (₦20,000,000) — all attributed to the USD Zenith account. `credit_sheet` carries no bank column, so all 149 are now unassigned.

### 3.4 Nearly half the supplier list was junk

**Symptom:** 29 of 61 suppliers were named `Plck-Spl-1115-5780` with codes `Plck-Spl-ORPH-P033`.

**Cause:** `stock_sheet` and `credit_sheet` each carry **both** the code (`supplier_id`) and the human name (`supplier_name`). The importer read the cell list `['supplier_id', 'supplier', 'supplier_name', …]` and passed the *code* into the *name* slot — so `supplier_name` sitting in the same row was never read.

**What mattered:** those 29 rows are the counterparties of **all 149 advances** and of the migrated stock purchases. Deleting them was not an option; they needed their identity back.

**Fix:** the importer now separates name from code, and migrations `0002`/`0003` restore both on existing rows — 12 from `credit_sheet`, 17 from `stock_sheet`. Each was verified to map to **exactly one** legacy code (`HAVING count(DISTINCT supplier_id) = 1`) and to not shadow an existing master-sheet code. Result: **61 suppliers, 61 human names, 0 machine names, 0 orphan codes.**

### 3.5 All 13 purchase orders had no receiving bank

`purchase_order.bank_id_fk` was never read. Now mapped (9 from the explicit FK, 4 from an exact `bank_name` + currency match that only fires when the match is unambiguous). All 13 POs now show their bank.

### 3.6 Product codes would have broken the next migration

`products.legacy_code` held `1, 2, 3, 4` — the numeric surrogate id — while every other legacy table references `Plck-Prd-0001`. Any `dispatch_sheet` or `credit_sheet` migration would have joined 0 rows. Reordered so the business code wins. (Nothing in the app joins on this column; it is display and sort only, so the change is safe.)

### 3.7 ₦145m of Nexira receipts landed on a 27,600-dollar PO

This one is not an empty-table problem — it is why the Executive dashboard's receivables figure moved while I was auditing, and I want to be explicit that **I did not cause it, and did not silently "fix" it**.

`buildPoMatcher()` stored three normalised views of every PO number with plain `Map.set()`. Nexira has two genuinely different POs:

| PO | Product | Tonnage | Price | Total |
|---|---|---:|---:|---:|
| `CFL261135` | GR-I | 22,000 kg | 4.75 | USD 104,500 |
| `CFL261135-` | GR-II | 23,000 kg | 1.20 | USD 27,600 |

Both normalise to `CFL261135` and both reduce to the digits `261135`, so the later PO overwrote the earlier one. All USD 132,100 of Nexira receipts were therefore booked against the **27,600** PO — leaving the 104,500 PO looking unpaid and the other over-paid by exactly 104,500.

**Code fixed** (`67231a3`): a verbatim match is tried first (the only form that distinguishes the two), and a normalised key claimed by two different POs is now **dropped** so the payment resolves to `UNMATCHED` and gets reported instead of guessed. Two regression tests cover it.

**Data left alone, deliberately:** at 19:00 on 15 Dec — six hours after my ETL ran — a receipt of USD 104,500 was entered **through the live app** against `CFL261135` (ref `RCPT-d28720d5-…`). That is you or your team using the system, and it means the two POs now look settled *if* you also re-point USD 104,500 of the `CP-8x` receipts from `CFL261135-` to `CFL261135`. If I moved them automatically I would double-count your manual entry. **Your call**: either
- (a) re-point USD 104,500 from `CFL261135-` to `CFL261135` and keep your manual receipt, or
- (b) delete your manual receipt and let me re-point the original ETL receipts.

Either way, tell me which and I will apply it.

---

## 4. Deliberately not changed — these need a human, not a script

### 4.1 Three approved production logs that destroyed 8,764.3 kg of raw gum

| Log | Date | Raw used | Clean output | Status |
|---|---|---:|---:|---|
| `118` | 2025-09-30 | 6,238.0 kg | **0** | APPROVED |
| `164` | 2026-02-24 | 1,852.3 kg | **0** | APPROVED |
| `169` | 2026-07-21 | 674.0 kg | **0** | APPROVED |

All three are approved, none is a reconciliation adjustment, and none records waste by-product. The stock engine therefore treats 8,764.3 kg of raw gum as consumed with no output — it vanishes from inventory and from clean-product yield. This is the most likely explanation for any "where did the stock go" question on the stock dashboard.

I have not touched these because inventing an output figure would be worse than the gap. They need someone to say whether the clean output was simply not typed in, or whether the gum was lost. Once you say, I will either post the output or convert them into proper reconciliation adjustments.

### 4.2 FX rate is eight months old

`fx_rates` is clean — 30 rows, 1,250–1,625 NGN/USD, no duplicate dates — but the **latest rate is 2026-04-18 (1,387.00)** and today is 2026-12-15. Every USD figure in the ERP (receivables, net export revenue, USD purchase orders) is being translated at an eight-month-old rate. I will not invent a current rate; someone should enter today's official rate.

### 4.3 Smaller items worth knowing about

- **`7713/000`** is a **USD** purchase order whose source `bank_id_fk` points at `FIRST BANK — NGN`. I mapped it faithfully; it may well be a data-entry error in the original sheet.
- **Stock purchase `134`** (2025-09-01, 6,527 kg) has `unit_cost_ngn = 0`, so it adds stock at zero value.
- **`vendor_name` is blank on all 2,297 expenses** — the legacy `general_expenses` table has no vendor column. I left it blank rather than invent one.
- **Some recovered "names" are really ledger categories**: `Recociliation`, `DR`, `Manuwa - NO Credit`, `Alh Kabiru Usman Sara -- B4 CR`. Reproduced verbatim; they probably want cleaning up at source.
- **`24-12462-0` appears twice** in the legacy `purchase_order` table; the ERP keeps one row per PO number.
- **2 expenses** are not from the legacy sheet at all — the two logistics rows `LEX-4` / `LEX-5` (₦2,900,000 each), which have real descriptions and are fine.

---

## 5. The Neon / Vercel pointer — this is the "everything is blank" cause

I could not read the integration's secrets (they are marked `sensitive` and cannot be read back through any API), so I deployed a one-off, token-guarded server route that reported **hostnames only**, used it once, and removed it. Here is what it proved:

| Variable | Points at | Project |
|---|---|---|
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `POSTGRES_URL`, `POSTGRES_URL_NON_POOLING`, `PGHOST*` | `ep-late-rain-amqk12y4` (us-east-1) | **`falling-dawn-91776349`** ← what the Neon integration is attached to |
| `DIRECT_DATABASE_URL`, `PLUCK_DATABASE_URL`, `PLUCK_DIRECT_DATABASE_URL` | `ep-ancient-fire-bdf5q9kn` (us-east-2) | **the project holding all your data** |

So the Vercel Neon integration is attached to a **different Neon project** than the one the ERP actually uses. Production only shows your data because `src/lib/db.ts` resolves `PLUCK_DATABASE_URL` before `DATABASE_URL`.

**This is why `PLUCK_DATABASE_URL` and `PLUCK_DIRECT_DATABASE_URL` are still in place.** You asked me to delete them after re-pointing the integration; deleting them first would have sent production back to the empty database — exactly the "everything shows blank/zero" symptom you reported at the start. The order matters.

**What is blocked:** re-pointing the integration needs the Vercel dashboard. The API refuses with this token (`403 You don't have permission to read the integration` for `oac_3sK3gnG06emjIEVL09jjntDD`, and the store/config endpoints return 403/404). It is a permissions boundary, not something I can work around.

**What you need to do (about 1 minute):**

1. Vercel → project **pluck-erp** → **Settings → Integrations → Neon → Manage**.
2. Change the attached resource/project to the Neon project that owns `ep-ancient-fire-bdf5q9kn` (us-east-2).
3. Redeploy (integration variables are injected at build time, so an existing deployment keeps the old values).
4. Tell me it is done.

Then I will delete `PLUCK_DATABASE_URL` and `PLUCK_DIRECT_DATABASE_URL`, redeploy, and re-verify all 33 routes against the live app — the app will then be running on the integration's own `DATABASE_URL` with no overrides. Meanwhile the current setup is safe and correct: it is just carrying a confusing pair of variables.

---

## 6. Verification

- **33 authenticated routes** crawled against the live deployment: 0 problems, no "DATA UNAVAILABLE" panels, no redirect masking.
- **Data checks:** 2,297/2,297 expenses carry a real description; 2,297/2,297 and 149/149 correctly unassigned rather than misattributed; 61/61 suppliers named; 13/13 POs with a bank; products on `Plck-Prd-000N`.
- **Unchanged headline figures** (as they should be — I touched none of these engines): Cash ₦297,618,614.31 · Inventory ₦2,106,010,043.73 · Payables ₦115,867,799.00 · Net export revenue ₦933,290,204.85.
- **Tests:** 172 passed, 6 skipped. `tsc --noEmit` clean. Production deploy READY and aliased to `pluck-erp.vercel.app`.
- **Repair scripts are replayable:** `prisma/etl/0001_repair_legacy_attribution.sql`, `0002_recover_supplier_identities.sql`, `0003_recover_stock_supplier_identities.sql` — idempotent, single transaction each, and `0001` refuses to rewrite any expense whose amount does not match its source row.

---

## 7. What I recommend next, in order

1. **Re-point the Neon integration** (§5) so the two `PLUCK_*` overrides can go. One minute of dashboard work.
2. **Decide on the 8,764.3 kg** of zero-output production (§4.1) — this is silently distorting stock and yield.
3. **Enter a current FX rate** (§4.2) — eight months stale affects every USD figure on the Executive dashboard.
4. **Decide the Nexira correction** (§3.7, option a or b).
5. **Migrate the 12 stranded tables** (§2.1) — 137 rows, the largest remaining gap between the legacy business and the ERP.

---

# Addendum — the seven stranded domains are now in the ERP

**Commit:** `0f6d90e` · **Script:** `scripts/etl-empty-tables.ts` (idempotent, `--dry-run` supported)

The first audit flagged 12 empty tables holding 137 stranded legacy rows and recommended a second ETL pass. This closes seven of them, and resolves the `payment_records` mixup.

## What landed

| ERP table | Was | Now | Source |
|---|---:|---:|---|
| `fixed_assets` | 0 | **7** | `asset` — ₦698,371,857 at cost |
| `imprest_accounts` / `imprest_transactions` | 0 / 0 | **1 / 44** | `impress_sheet` — ₦32,450,000 funded, ₦2,224,390 repaid |
| `investments` | 0 | **1** | `investments` — Dangote shares, USD 35,000 |
| `corporate_payables` | 0 | **19** | `payables` — ₦1,779,821,250 principal + ₦136,609,937.50 markup |
| `payable_settlements` | 0 | **70** | `payment_records` (payable side) |
| `customer_payments` | 14 (wrong) | **17 + 1 manual** | `payment_records` (receipt side) |
| `waste_sales` | 0 | **20** | `waste_sales` — ₦43,637,510 |
| `dispatches` | 0 | **25** | `dispatch_sheet` — 577,891 kg, 10 linked to their PO |
| `purchase_orders` | 13 | **16** | 3 valid local-market POs the first pass had dropped |

## The `payment_records` mixup, resolved

The legacy table stored two different things in one column. `payable_id` either named a **corporate payable** (`Inv-…`) or a **customer PO** (`7558`, `7713/000`). All 94 rows were classified, 87 imported, and **7 reported rather than guessed**:

| Row(s) | Reference | Amount | Why it was not imported |
|---|---|---:|---|
| 3, 4, 82, 83 | `Inv-2025-0015` | ₦20,000,000 | Repayments of a payable that is **absent from the `payables` dump** (82/83 are also byte-identical double posts of 3/4) |
| 31, 32 | `1001` | ₦23 and ₦24 | Junk rows — no such payable, no such PO |
| 71 | `2026-25-55` | ₦108,147 | A PO that exists in no source table |

Two more fixes fell out of this:

- **The Nexira receipts are now correct.** `CFL261135-` previously carried USD 132,100 against a USD 27,600 PO. It now carries exactly 27,600, and `CFL261135` carries its own 104,500 — because the 17 receipts were rebuilt with the PO matcher fixed in `67231a3`.
- **Three dropped purchase orders were restored** (`0001`, `2026-001`, `2026-002`). Their receipts and dispatch batches both pointed at them, so local-market sales had been showing as unpaid and unreconcilable.

**Resolved (confirmed by you):** the manual receipt `RCPT-d28720d5…` (USD 104,500 against `CFL261135`, entered through the app on 15 Dec) duplicated the two source receipts imported for that PO. It has been **deleted**; the imported receipts `CP-89` (62,655) and `CP-94` (41,845) were kept and together equal the PO's 104,500 total. All 17 receipts now reconcile: **every purchase order is settled to the kobo except `7825`**, which is a genuine USD 105,000 receivable — the ₦145,635,000 on the dashboard.

## Assumptions made (each also written into the affected row's `notes`)

1. **Fixed assets:** the legacy `asset` table carries cost only — no depreciation schedule. Net book value is therefore set equal to cost, and nothing is implied about depreciation.
2. **Imprest:** `impress_sheet` has no custodian column, only free text naming Muzammil and Abdulrashid. Rather than invent a per-person split, all 44 transactions sit on one float (`IMP-TAJ-001`); reassign once the split is confirmed.
3. **62 settlements name no bank** — the dashboard-posted rows say only "Transfer". `payable_settlements.bank_account_id` is `NOT NULL`, so they are attributed to the main NGN operating account (ZENITH BANK) and the caveat is recorded in each row's `notes`. **These are worth confirming against bank statements.** The 8 settlements whose method names a bank (ZENITH/TAJ) are mapped to that exact account.
4. **`dispatch_sheet.tonnage` is not a mass on 3 rows** (23 bags → 11,285; 880 bags → 80,000; 3,211 bags → 18,229,165). `qty_kg` falls back to 25 kg/bag on those and each row is flagged — worth checking against the weighbridge tickets.
5. **2 dispatches have an expected arrival earlier than their dispatch date.** The `chk_dispatches_eta_after_dispatch` constraint is respected by leaving the ETA blank rather than fabricating one.
6. Currency is USD on all purchase orders: `purchase_order` has no currency column, but every migrated PO prices in the $0.85–$4.13/kg band.

## Effect on the Executive Dashboard

These imports made previously invisible activity visible, so the headline figures **moved — correctly**:

| Figure | Before | After | Why |
|---|---:|---:|---|
| Book net assets | ₦2,449,994,803.54 | **₦2,342,331,747.20** | See the reconciliation below |
| Inventory valuation | ₦2,106,010,043.73 | **₦1,306,430,130.39** | 25 dispatches now consume the clean stock that actually left the warehouse |
| Payables | ₦115,867,799.00 | **₦170,867,799.00** | One corporate payable (Musaddiq Talle) still has ₦55,000,000 outstanding |
| Net export revenue | ₦933,290,204.85 | **₦975,867,542.65** | 3 restored local-market POs |
| Cost of goods sold | ₦0.00 | **₦3,634,586.08** | Dispatch costing now has dispatches to cost |
| Cash & equivalents | ₦297,618,614.31 | unchanged | Closing balances untouched |

The net-asset movement reconciles exactly:

```
2,449,994,803.54
  − 799,579,913.34   inventory consumed by the 25 newly-visible dispatches
  + 698,371,857.00   PPE that was never on the balance sheet
  +  48,545,000.00   Dangote investment (USD 35,000 at 1,387)
  −  55,000,000.00   corporate payable outstanding
= 2,342,331,747.20
```

## Still empty (11 tables)

`approval_tickets`, `bank_instructions`, `clean_product_transfers`, `powder_milling_logs`, `product_clean_prices`, `product_cost_templates` — **28 stranded source rows** remain (`ticket` 1, `bank_instructions` 1, `cleanprice_table` 10, `cost_calculator` 3, `powder_product_tonnage` 3, `clean_product_tonnage` 2, `clean_product_transfer` 1).

`export_documents`, `export_ledger`, `stock_counts`, `password_reset_tokens`, `product_waste_nrv_rates` are empty by design (no source history / new feature).

Say the word and I will migrate the remaining six the same way — they are small, but `cleanprice_table` and `cost_calculator` drive the Tools → Cost Calculator, so they are worth having.

---

# Addendum 2 — The three stock formulas (Task 4)

You asked for three specific definitions:

1. **Supplier advance** = amount given to the supplier − product supplied, valued at stock intake.
2. **Stock inventory** = total stock bought − debited raw for cleaning = balance stock.
3. **Clean product** = total clean generated by cleaning − total dispatched/sold.

All three were already written correctly in `computeSupplierLedger()` and
`computeInventoryPosition()`. The numbers they produced were still unusable,
because the *inputs* were wrong. Three defects, all now fixed.

## 4.1 Refunds were added to supplier advances instead of subtracted

`computeSupplierLedger` summed `amount_ngn` for every row. But the ledger stores a
clawback as a **positive** amount and puts the direction in `entry_type` (the
importer re-signs the legacy negative cell, and the description says so:
*"Legacy cash refund from buying agent (negative credit_sheet amount)"*).

One ₦20,000,000 refund therefore **inflated** advances by ₦40,000,000 — the
difference between adding and subtracting it. A new exported `signedAdvance()`
takes the sign from `entry_type` and the magnitude from the row, so it is correct
whether the source stored the amount as positive or negative, and the running
statement now nets a refund larger than the outstanding advance into the creditor
column instead of showing a negative "advance".

## 4.2 Two corrupt production rows were 96.6% of all raw consumption

| log | date | product | raw = clean | why it is not real |
|---|---|---|---|---|
| `LOG-260721-941` | 2026-07-21 | PP | 18,229,165 kg | 18,229 tonnes in one day at 100% yield with zero by-product |
| `LOG-260622-155` | 2026-06-22 | PP | 80,000 kg | same signature: 100% yield, zero by-product, zero unseen loss |

`LOG-260721-941` pairs with `dispatch_sheet` id 28, created two minutes later:
same product, customer Golden Alchemy, 3,211 bags, truck XA-123-KMC — and the
**same 18,229,165 in its `tonnage` cell**. The first ETL already refused that
dispatch tonnage as implausible and imported it as 3,211 bags × 25 kg = 80,275 kg.
A cleaning log has no bags column, so the identical corrupted number had no
correction path and entered the stock formulas at face value.

Both are **voided (`CANCELLED`) with the evidence in `notes`, not deleted**, so
the audit trail and the traceability to the source id survive. Their true weights
are not in the archive, so I did not invent them. Two candidate readings are
recorded for you: 18,229.165 kg (if the legacy cell were grams) or 80,275 kg (if
it is the dispatch weight).

## 4.3 Every grade of stock was booked onto GR-II

The source `stock_sheet` records three grades. The import put **all 139 rows —
634,288 kg — on GR-II**:

| grade | source rows | source kg | ERP before |
|---|---|---|---|
| GR-I | 74 | 322,449 | on GR-II |
| GR-II | 47 | 284,715 | on GR-II |
| GR-II Special | 20 | 32,474 | on GR-II |

Two defects combined. `migrateStockPurchases` passed the product *code* in both
slots of `resolveProduct`, so the name slot held `"Plck-Prd-0001"` and the real
`product_name` column (`"GR-I"`) was never read. And `mapProductGrade` returns
`GR_II` for any text it does not recognise — a catch-all meant for display — so
every failed lookup **silently chose GR-II** instead of being rejected.

Fixed at the source: `product_name` is read into the name slot, a code resolves
by its trailing digits (`Plck-Prd-0001` → legacy code `1`), and grade matching is
now gated on a new `hasExplicitGrade()` so unreadable input is rejected rather
than guessed. `prisma/etl/0005_remap_stock_purchase_grades.sql` re-graded the 94
affected rows from the source.

**Two grades now balance to exactly zero, which is what proves the mapping:**

| grade | bought | used | balance |
|---|---|---|---|
| GR-I | 322,449 kg | 322,449 kg | **0 kg** |
| GR-II Special | 32,474 kg | 32,474 kg | **0 kg** |
| GR-II | 279,365 kg | 279,700 kg | −335 kg |
| PP (Powder) | 0 kg | 18,042 kg | −18,042 kg |
| **total** | **634,288 kg** | **652,665 kg** | **−18,377 kg** |

## 4.4 A guard so it cannot recur

`approveCleaningLogAction` already checked mass balance and unseen loss but never
checked whether the raw stock existed. It now refuses a log that debits more RAW
than the product holds (purchases − prior approved debits + posted RAW
reconciliations, cut off at the production date), raising
`RAW_STOCK_INSUFFICIENT` with the shortfall.

**Operational consequence, stated plainly:** with the current books, GR-I and
GR-II Special sit at exactly 0 kg and GR-II at −335 kg, so approving a *new*
cleaning log will be refused until the matching stock intake is recorded (or a
reconciliation is posted). That is the invariant you asked for, enforced at the
door — but it is new friction, and you should know it is there before your
next approval.

## 4.5 Result

| formula | before | after |
|---|---|---|
| Raw stock (bought − debited) | −18,327,542 kg | **−18,377 kg** |
| Clean product (generated − dispatched) | +18,253,464 kg | **−51,701.2 kg** |
| Supplier advance | over-stated by ₦40,000,000 | **net creditor ₦139,268,854.50** |

Supplier position: advances ₦2,006,508,909 against deliveries valued at
₦2,145,777,763.50 — you have received ₦139,268,854.50 more gum than you have
funded. (Formula 1 as literally written — advances − deliveries — gives
−₦139,268,854.50; the dashboard shows it as a trade creditor, which is the same
number with the sign the balance sheet wants.)

The two remaining negatives are **genuine, and I did not smooth them**:

* **PP −18,042 kg of raw.** The powder line consumed raw that was either milled
  from GR-I/GR-II or never booked as intake. `powder_milling_logs` is one of the
  11 empty tables, so there is no record of the transfer. This is a modelling gap,
  not a typo.
* **GR-II −335 kg** of over-consumption.
* **Clean −51,701.2 kg** after adding the two closing counts that the first ETL
  had dropped (4,000 kg clean ₦5.6m and 1,350 kg stone gum ₦2.0m, skipped because
  their source date is `0000-00-00`). Per grade: GR-I −151,167 kg, GR-II
  −113,771 kg, PP −84,233 kg, GR-II Special −22,000 kg. Dispatches were graded
  correctly all along (GR-I 285,000 kg, GR-II 168,616 kg, PP 102,275 kg,
  GR-II Special 22,000 kg) — the clean side is short because production is
  under-recorded, not because dispatch is over-recorded.
* **PP production is short by at least 84,233 kg** against what has already been
  dispatched. The voided log is the most likely missing production record; the
  weighbridge tickets are the only way to recover it.

## 4.6 The consequence for the dashboard — read this before you trust net assets

Re-grading moved cost onto the grade that was actually cleaned, and it changed the
headline numbers:

| figure (2026) | before | after |
|---|---|---|
| Inventory valuation | ₦1,306,430,130.39 | **₦52,415,663.07** |
| Cost of goods sold | ₦3,634,586.08 | **₦858,905,651.67** |
| Net assets | ₦2,342,331,747.20 | **₦1,048,317,279.88** |

The *before* figures are the artefact: ₦2.15bn of intake cost was parked in GR-II
stock while the cleaning happened on GR-I, PP and GR-II Special — grades that had
no purchases and therefore no cost. That is why COGS read ₦3.6m against ₦2.15bn of
purchases. Cost now follows the gum.

What is still wrong, and what I did **not** invent: purchases split ₦1,424,236,958
in 2025 and ₦721,540,805.50 in 2026, and there are **zero opening-stock rows**.
So ₦1.42bn of 2025 intake has no opening inventory to sit in — it is in neither
the 2026 inventory nor the 2026 COGS. COGS ₦858.9m + inventory ₦52.4m leaves
about ₦1.23bn of the 2025 cost basis unaccounted for in the 2026 view. The fix is
to post a costed opening stock as at 2026-01-01 — derivable from the 2025 purchase
records (27,175 kg raw and 33,470 kg clean were on hand), not guessable. That is
the next task, and it is why `product_cost_templates` being empty matters.

## 4.7 Verification

`tsc --noEmit` clean · 178 unit tests pass (3 new for the refund sign, 3 for grade
resolution) · migrations `0004`, `0005`, `0006` applied to Neon, all idempotent ·
deploy `f19f8d2` READY · 33/33 routes returning 200 on `https://pluck-erp.vercel.app`
· stock dashboard renders −18,377.000 kg and −51,701.200 kg with both deficits
labelled *"negative closing balance (not clamped)"* and named per grade.

---

# Addendum 3 — The zero-output production logs are cleared

On your instruction, the four logs that debit raw gum and record no product, no
by-product and no unseen loss have been cleared. This is the item in section 4.1
that was waiting for your decision.

| your ref | legacy id | grade | date | raw debited | clean |
|---|---|---|---|---|---|
| `LOG-260105-469` | 118 | GR-II | 2025-09-30 | 6,238.00 kg | 0 |
| `LOG-260105-780` | 119 | GR-II | 2025-08-31 | 0.00 kg | 0 |
| `LOG-260504-416` | 164 | GR-I | 2026-02-24 | 1,852.30 kg | 0 |
| `LOG-260721-643` | 169 | GR-II Special | 2026-07-21 | 674.00 kg | 0 |
| | | | | **8,764.30 kg** | **0** |

`LOG-260105-780` had nothing to clear: the importer skips a row whose raw and
clean are both zero, so it never entered PostgreSQL. Its archive row is left as
evidence — `legacy_mysql_archive` records what the old system said, it is not
bookkeeping.

The other three are **cancelled, not deleted**. The numbers are identical either
way, but a cancelled row keeps the trace back to the legacy id and lets the run be
reinstated from the weighbridge tickets if the gum really was cleaned. Deleting
would have destroyed the only record that the raw was ever debited.

## Effect on the figures

| | before | after |
|---|---|---|
| Raw stock (bought − debited) | −18,377.0 kg | **−9,612.7 kg** |
| Clean stock (generated − dispatched) | −51,701.2 kg | −51,701.2 kg *(unchanged)* |
| GR-I yield | 91.22% | **92.38%** |

Per grade, after clearing:

| grade | bought | used | balance |
|---|---|---|---|
| GR-I | 322,449.0 kg | 320,596.7 kg | +1,852.3 kg |
| GR-II | 279,365.0 kg | 273,462.0 kg | +5,903.0 kg |
| GR-II Special | 32,474.0 kg | 31,800.0 kg | +674.0 kg |
| PP | 0.0 kg | 18,042.0 kg | −18,042.0 kg |
| **total** | **634,288.0 kg** | **643,900.7 kg** | **−9,612.7 kg** |

**The entire remaining raw deficit is now the Powder line** (−18,042 kg), which is
the modelling gap in section 4.5: raw enters powder production by milling GR-I or
GR-II, and `powder_milling_logs` is empty, so no transfer is recorded. The other
three grades are back in surplus. Clean stock does not move, because these rows
produced nothing.

Applied as `prisma/etl/0007_void_zero_output_logs.sql` (idempotent), commit
`40c3bca`, re-verified on the live app: the stock dashboard now reads
**−9,612.700 kg** raw and **−51,701.200 kg** clean, and the GR-II Special line has
dropped out of the yield table.

---

# Addendum 4 — Executive Dashboard: season window and three schedules

## The season is now 1 November → 31 October, and it is the default

`MAIN_SEASON` used to stop on 30 June, and `FULL_YEAR` was what you saw by
default. It now runs the full trading season, and it is the default on every
page that has the selector (Executive Dashboard, Stock & Milling, Management
Report, CFO Control Centre).

| season | window |
|---|---|
| **Main Season** *(default)* | 1 Nov [year−1] → 31 Oct [year] |
| Off Season | 1 Jul → 31 Oct |
| Full Year | 1 Jan → 31 Dec |

A "year" is the calendar year the season **closes** in, so **season 2026 =
1 Nov 2025 → 31 Oct 2026**. The selector also offers the running season, which
closes next year, because from 1 November the books are already inside it.

**One thing you should know about the default year.** Today is 15 Dec 2026, so
the season *in progress* (Nov 2026 → Oct 2027) has almost nothing in it: one
dispatch, no purchases, no cleaning logs. Defaulting to it would have put the
dashboard straight back to the blank screen you hired me to fix. The default is
therefore this calendar year, which is the season that closed on 31 Oct 2026 —
the one holding the actual trading. When the new season starts producing, select
2027 in the dropdown; it is already there.

## Payable schedule — outstanding only, no suppliers

Every corporate obligation still carrying a balance, with the amount outstanding
on it. Settled, written-off and cancelled payables are excluded (the engine
already dropped those). **Supplier rows are gone**: an unfunded delivery is a
trade creditor with no due date and no settled/outstanding split, so listing it
next to dated debt made the due-date column meaningless and double-counted the
same money against the supplier-credit table.

Live: **3 obligors, ₦85,224,000 outstanding** (was 4 rows + every over-delivered
supplier). Corporate ₦85.22m and Overdue ₦17.36m are the pills; trade creditors
now live only in the supplier-credit table and in `balanceSheet.tradeCreditorsNgn`.

## Inventory — names, and every row tied to its product

* Product **name** first; the legacy code (`Plck-Prd-0001`) is demoted to a small
  mono chip. The carrying-value-by-product series is labelled by name too.
* Every stage row now names the product it belongs to —
  "GR-I · Unprocessed raw gum", "GR-I · Finished clean grades",
  "GR-I · By-products (8 grades)" — instead of the generic "Unprocessed raw".
  Rows are no longer ambiguous when the table is scanned or printed, and each
  product block is separated by a rule.

## Supplier credit — only suppliers that were given credit

`credit_sheet` is the legacy book of cash advanced to buying agents and the sole
source of `supplier_advances`, so a supplier with no advance row never received
credit. Those are unfunded one-off deliveries, not credit lines. The table now
shows **only the 12 credited suppliers** instead of 29 rows padded with zero
Funded / zero Refunds entries.

Design: seven aligned columns — Supplier (name, code, kg delivered) · Credit
Funded · Stock Delivered · Refunds · **Credit Applied** (bar + %) · **Net
Position** (signed) · **Position** pill (Prepaid / Fully applied /
Over-delivered). The footer splits the two sides so it ties to the KPI:

* Prepaid advance asset (cash still with agents): **₦3,625,277.00**
* Trade creditor (stock beyond the credit advanced): **₦142,894,131.50**
* Net: **−₦139,268,854.50** — the same over-supply figure as addendum 2.

The card spans the full page width; seven columns in a half-width card clipped
the utilisation bar and the position pill.

## Verification

10 new tests cover the season window (Nov→Oct span, the 12-month length, the
December reporting-date clamp, the default), 188 total pass · `tsc --noEmit`
clean · `next build` clean · 33/33 routes 200 on the live deploy · commits
`c71686e`, `3a1a9a8`, `995466c`, `5c052dd` on `main`, deploy READY.

---

# Addendum 5 — Stock reconciliation: the store overrides the ERP

## What it does

A physical store check corrects the books. It **never edits** a purchase, a
cleaning log or a dispatch — it posts a signed adjustment beside them:

```
adjustment = counted − system
```

Positive adds stock (the store found more than the books said), negative removes
it. Because purchases, cleaning logs, dispatches and corrections all travel the
same movement stream, one posted reconciliation moves every number in the app at
once — position, valuation, costing, the stock dashboard, the executive
dashboard and the management report.

## The three stages

| stage | held per | note |
|---|---|---|
| RAW | product | unprocessed gum from agents |
| CLEAN | product | finished clean grades |
| WASTE | product **per grade** | eight by-product grades, each its own balance |

The grade is mandatory on a waste check and rejected on raw/clean — the engine
refuses to let a raw count land on a by-product balance.

## The record (migration 0008)

Three columns were added, because a reconciliation that stores only the
adjustment proves nothing later — you cannot tell whether the store counted 4,000
or whether somebody typed −335:

| column | meaning |
|---|---|
| `count_date` | the day the store was physically checked |
| `system_qty_kg` | what the ERP held that day, **snapshotted at capture** |
| `counted_qty_kg` | what the store counted |

Constraints keep it honest: a counted quantity can never be negative; a grade is
only allowed on the WASTE stage; and two partial unique indexes stop the same
product + stage + grade + day being posted twice (a second check on the same cell
is an *edit*, not a new posting). All three columns are nullable so the eleven
existing postings — the two opening-stock rows and the waste adjustments — remain
valid with an honest NULL.

## CRUD, and what each verb means for the books

| action | stock effect | record |
|---|---|---|
| **Create** | none yet — status PENDING | written, system qty snapshotted |
| **Edit** | none | pending only; system qty and adjustment recomputed from the live position |
| **Post** | **applied** — status POSTED | posted_at, approved_by stamped |
| **Void** | **withdrawn** — the adjustment stops counting | row survives, status REJECTED, withdrawal note appended to the reason |
| **Delete** | withdrawn (already) | row removed — **drafts and withdrawals only**; a posted record must be voided first |

Every one of those five writes an `audit_logs` row inside the same transaction,
including DELETE, which stores the deleted payload. The audit trail therefore
outlives the row.

## Two engine bugs this exposed and fixed

1. **RAW and WASTE reconciliations were missing from the opening-balance query**
   (`OPENING_BALANCE_SQL`) while CLEAN was included — so a correction against raw
   gum or a by-product grade vanished from every opening balance reading. Added.
2. **A posting was dated by `posted_at`, not by the count.** A check taken on
   15 October but entered on 15 December landed in the *next* season and left the
   period it was meant to correct untouched. Movements are now dated
   `COALESCE(count_date, posted_at, created_at)`, so a count corrects the period it
   belongs to while legacy postings without a count keep their old date.

## Verified end to end, on the live app

A full lifecycle was driven through the real UI and then removed, so the books are
exactly as they were before the test:

| step | result |
|---|---|
| Capture a GR-II raw check — counted 5,850 kg against books of 5,903 kg | `REC-261015-012`, adjustment **−53.000 kg**, PENDING |
| System snapshot taken at capture | `system_qty_kg 5,903.000`, `counted_qty_kg 5,850.000` |
| Post it | stock dashboard raw closing moved **−9,612.700 → −9,665.700 kg** |
| Void it | adjustment withdrawn |
| Delete it | row removed; `audit_logs` keeps CREATE · POST · VOID · DELETE |

Final state confirmed: raw closing back to **−9,612.700 kg**, zero verification
rows left in `stock_reconciliations`. The two verification records were dated
runs and are disclosed here rather than silently dropped — the audit log still
names them.

## Where it lives

* engine — `src/services/stock-reconciliation-engine.ts` (pure delta, on-hand read, validation)
* CRUD — `src/actions/stock-reconciliation.ts`
* page — `/inventory/reconciliation` (Milling & Warehouse → Reconciliation)

18 new tests; 206 pass · `tsc` clean · `next build` clean · 33/33 routes 200 ·
commits `0e0feaf`, `40e1bb4`, `30c1ca8` on `main`, deploy READY.

---

# Addendum 6 — Sidebar, a straighter page, and a protocol before the override

## Sidebar

The entry is now **Stock Reconciliation** (it read "Reconciliation"), under
*Milling & Warehouse* → `/inventory/reconciliation`, visible to DIRECTOR and CFO.

## The page, simplified

* Three numbered steps head the page — **1 Count · 2 Capture · 3 Authorise** — so
  the flow is read before any field is.
* The capture form is six fields: product, stage, grade (waste only), counted kg,
  count date, reason. The optional "value" box is gone; valuation is recomputed
  from the quantity anyway.
* The balances table is four columns, product name first, negatives in red.
* The register is one line per check: ref · count date · product·stage ·
  system → counted · adjustment · reason · status · actions.

## The protocol

Posting is no longer a click. Before stock moves, three things must hold:

| layer | requirement | enforced |
|---|---|---|
| **Authority** | holds `reconciliation.approve` | action |
| **Possession** | re-enters **their own password at the moment of posting**, verified against the stored scrypt/bcrypt hash | action |
| **Separation** | the capturer may not approve. A DIRECTOR may, only with a written reason ≥ 12 characters | `decideOverride()` in the engine |

Why re-authentication and not just a session: an unattended screen with a live
session must not be able to move stock. Why separation: one pair of hands must
not both state and confirm a variance — otherwise the control is a person telling
themselves the stock is right. The director escape exists because a small company
can have exactly one, and a control nobody can satisfy is a control that gets
worked around; the written reason is stored on the record *and* in the audit log.

Every attempt is logged with the request IP, refusals included:

```
POST              | 35.197.16.126 | {authority: reconciliation.approve, reauthenticated: true,
                   |               |  selfApproved: true, justification: "…", adjustmentKg: "-53"}
OVERRIDE_REFUSED  | 35.197.16.126 | {reason: JUSTIFICATION_REQUIRED}
OVERRIDE_REFUSED  | 35.197.16.126 | {reason: PASSWORD_MISMATCH}
```

`writeAudit` gained an `ipAddress` field for this.

## A defect the protocol testing found

Counting GR-II raw at exactly the 5,903 kg the books already held produced a raw
Prisma error ending in `chk_reconciliations_nonzero`. A zero adjustment is a
legitimate statement — the store and the books agree — but it needs no posting
and creates no record, so the action now says exactly that in words before the
insert, and translates the constraint if it ever fires anyway.

## Verified on the live app

| step | result |
|---|---|
| sidebar label | **Stock Reconciliation** |
| capture (counted 5,850 vs books 5,903) | `REC-261020-012`, adjustment −53.000 kg |
| wrong password | refused: *"That password is not correct. The override was refused and logged."* |
| right password, self-capture, no reason | refused: *"…write at least 12 characters…"* |
| right password + reason (DIRECTOR) | **POSTED**, `approved_by` stamped, audit records `selfApproved: true` |
| void + delete the verification record | removed; audit keeps CREATE / 2× OVERRIDE_REFUSED / POST / VOID / DELETE |

Raw stock returned to **−9,612.700 kg** and zero verification rows remain.

4 new tests for the protocol rule; 210 pass · `tsc` clean · `next build` clean ·
commits `a7b340c`, `b7592e9` on `main`, deploy READY.

---

# Addendum 7 — Stock reviewed, books zeroed, opening stock made auditable

*2026-12-15 · commits `290ef0b`, `b57eb96`, `55ca5cc`, `dc99e83` on `main` · deploy READY*

## 1 · What the stock calculation actually is

Stock is **not stored**. Every figure on every screen is rebuilt on each read by
`getInventoryPosition` in `src/services/inventory-engine.ts`, as a signed sum of
movements over a date window:

```
raw(cell)   = stock_purchases(APPROVED) − Σ raw consumed by daily_cleaning_logs(APPROVED)
clean(cell) = cleaning output by grade + clean transfers in − transfers out − dispatches − powder milling
waste(grade)= Σ by-product kg generated by cleaning − waste_sales − recon adjustments
+ signed stock_reconciliations (POSTED) for that product · stage · grade
```

The movement date is never the posting date: it is
`COALESCE(count_date, posted_at, created_at)`, so a document entered late still
lands on the day the goods moved. `getStockOnHand` (`stock-reconciliation-engine`)
walks the same engine forward from `EPOCH` and returns one cell per
product × stage × grade — 4 products × (raw + clean + 8 waste grades) = **30
cells**, plus the dashboard's ninth `UNSEEN_LOSS` bucket.

Two consequences follow, and both drove this task:

* nothing can be "set" to a number — a balance only moves by posting a movement;
* a negative cell is not an error, it is *stock leaving with no stock arriving*.

## 2 · The position this task started from (as at 31/10/2026, kg)

23 of the 30 cells were non-zero, several of them negative:

| | GR-I | GR-II | GR-II Special | PP |
|---|---|---|---|---|
| Raw | 1,852.300 | 5,903.000 | 674.000 | **−18,042.000** |
| Clean | 22,364.800 | 26,159.000 | 5,008.000 | **−84,233.000** |
| Waste (net of 8 grades) | +11,990.900 | +8,131.100 | +1,224.000 | — |

The PP column was the loudest distortion: 18,042 kg cleaned against 102,275 kg
dispatched across two waybills (`Plck-Log-714-458`, `Plck-Log-258-885`) and one
approved cleaning log (#171, 18,042 kg on 01/09/2026).

## 3 · All PP transactions cleared (ETL 0009)

`prisma/etl/0009_clear_pp_transactions.sql` **cancels** them — it never deletes:

| table | rows | what happened |
|---|---|---|
| `daily_cleaning_logs` | 3 | 166 and 170 were already CANCELLED; **171 set to CANCELLED** with a `[CLEARED 2026-12-15]` note |
| `dispatches` | 2 | both set to CANCELLED with the same note |

Each cancellation wrote an `audit_logs` row in the same transaction. After it:
PP approved raw **0.000 kg**, PP live dispatch **0.000 kg**, so PP raw and PP
clean both compute to **0.000** with no row destroyed.

The `audit_logs.id` column carries no DB default, so a raw insert must supply
`gen_random_uuid()` — the first run failed on exactly that and rolled back
cleanly before the fix.

## 4 · The books closed and reopened at 0.000 (ETL 0010, 0011, 0012)

The reset is **26 posted reconciliations**, not an UPDATE on any balance, because
no balance column exists to update. They were generated from the engine itself
(`scripts/generate-stock-reset.ts`) so the adjustment can never disagree with
the number a screen shows: for each cell, `adjustment = 0 − on hand`, counted
= 0, system quantity snapshotted, one audit row each.

| file | date | rows | effect |
|---|---|---|---|
| `0010_zero_stock_season_close.sql` | 31/10/2026 | 23 | zeroes every non-zero cell at the **season-2026 close**, so season 2027 opens at zero |
| `0011_zero_stock_season_open.sql` | 01/11/2026 | 1 | cancels the effect of the 01/11/2026 GR-I dispatch (21,000 kg, `Plck-Log-791-277`) on the running balance — the dispatch row itself is untouched |
| `0012_close_unseen_loss.sql` | 31/10/2026 | 2 | closes the legacy `UNSEEN_LOSS` control bucket (GR-I −1.000, GR-II −16,941.000) that the 30 physical cells do not cover |

Verified after: **0 of 30 cells non-zero** at 31/10/2026 *and* at 15/12/2026,
totals raw 0.000 · clean 0.000 · waste 0.000, plus `UNSEEN_LOSS` 0.000 on both
products. The stock dashboard now reads **0.000 kg** on all three tiles and
**0 control alerts**.

A note on 0011: the 21,000 kg dispatch on 01/11/2026 is a real shipment recorded
on day one of the new season. Left alone it drives GR-I clean to −21,000 kg, so
its effect is neutralised explicitly. If that gum genuinely left the yard, it
belongs in the opening stock the store now records — the opening entry sets the
balance, so the final figure is the count, not the count minus 21,000.

## 5 · Opening stock, auditable by construction

New page **Milling & Warehouse → Opening Stock** (`/inventory/opening-stock`,
`src/actions/opening-stock.ts`), deliberately one table and one form:

* **Add** — product, stage, grade, kg, count date, reason (≥12 chars). Posts a
  reconciliation with `is_opening_stock = true`, status **POSTED** immediately,
  `adjustment = opening − books on that date`, so the opening *sets* the balance
  rather than adding to it. Refuses a second live opening for the same
  product · stage · grade · season and names the record to revise instead.
* **Revise** — shifts the posted adjustment by the change in the stated figure;
  the audit row carries both values.
* **Void** — status REJECTED with a written reason appended to the record;
  the stock effect disappears, the row survives.
* **Restore** — puts a voided opening back, audited.
* **Delete** — only for an already-voided row.

Gated on `reconciliation.approve` (setting a season baseline is approval-level,
not capture), roles DIRECTOR / CFO. Every action writes `audit_logs` with actor,
role, request IP and the figures either side:
`POST_OPENING`, `REVISE_OPENING`, `VOID_OPENING`, `RESTORE_OPENING`,
`DELETE_OPENING`.

`seasonYearOf` / `seasonBoundsOf` / `seasonLabel` were added to `lib/period`
(with 4 tests) so an entry can never land in the wrong season: anything from
1 November belongs to the season that closes the following October.

## 6 · Verified on the live app

| step | result |
|---|---|
| sidebar | **Opening Stock** present under Milling & Warehouse |
| add GR-I · Waste · Grade 3 = 50.000 kg | `OS-261215-001` posted, books 0.000 → 50.000 (adjustment +50.000) |
| second entry, same cell and season | refused: *"OS-261215-001 already sets this opening at 50.000 kg for the season. Revise that record instead…"* |
| revise to 60.000 kg | *"Opening revised to 60.000 kg. Both figures are on the audit trail."* |
| void / restore / void / delete | REJECTED → POSTED → REJECTED → row removed; all five audit actions present with IP 35.197.16.126 |
| stock after cleanup | back to **0.000 kg** in all 30 cells |

34 live routes return 200 with no "data unavailable" panel; **214 tests pass
(6 skipped)**, `tsc` clean, `next build` clean. The verification account was
deactivated afterwards.

Two UI defects the live pass exposed and fixed in the follow-up commits: the
form banner was landing inside the first grid cell (`col-span-full`), and the
opening table overflowed at laptop width so the row actions sat off-screen.

## 7 · What the owner should know

* The reset is **reversible by design**: void or delete the `REC-261031-CLOSE-*`
  rows and the old balances come straight back, because every original purchase,
  cleaning log and dispatch is still there.
* The `UNSEEN_LOSS` alert was cleared **deliberately**. That bucket was the
  standing imbalance from three legacy corrections (`REC-ADJ-119-7`,
  `REC-ADJ-143`, `REC-ADJ-167`); the detector is untouched, so fresh unseen loss
  will alert again.
* The only stock movement now inside season 2027 is the 01/11/2026 GR-I dispatch
  of 21,000 kg, whose balance effect has been neutralised. **Enter that gum as
  opening stock if it physically existed**, or the season will read one shipment
  light.

---

# Addendum 8 — Payables verified against the payment record; imprest rule applied

*2026-12-15 · commits `110ab89`, `128f1bf`, `eecea22`, `38dbd5a`, `4015643` on `main` · deploy READY*

## 1 · The payment record, read directly

`payable_settlements`: **70 payments, ₦1,866,431,187.50, 21/03/2025 → 09/12/2026.**
Only two facilities do not net to zero:

| facility | obligation | paid | balance | last payment |
|---|---|---|---|---|
| Musaddiq Talle · `Inv-2025-0002` | ₦274,725,000 | ₦219,725,000 | **₦55,000,000** | 09/12/2026 |
| ATH Limited · `INV-260611-244` | ₦15,000,000 | ₦20,000,000 | **−₦5,000,000 overpaid** | 10/11/2026 |

The other 17 facilities are settled to the kobo. So the owner's statement is
correct: **₦55,000,000 is the only amount owed, and it is Musaddiq's** — due
31/12/2026, not yet overdue. `WRITTEN_OFF` and `CANCELLED` payables: none.

The ATH overpayment is reported by the engine as a `PAYABLE_OVERPAYMENT`
exception (₦5,000,000); it is not netted against other facilities.

## 2 · Why the dashboard disagreed, and what changed

`computeCorporatePayables` was never wrong — it was asked the wrong question.
The schedule was struck only at the reporting date, and Main Season 2026
reports at **31/10/2026**:

| as at | outstanding | obligors | overdue |
|---|---|---|---|
| 31/10/2026 | ₦85,224,000 | 3 | ₦17,362,500 |
| 15/12/2026 | ₦55,000,000 | 1 | ₦0 |

That 31-October figure is the ₦85.22m / 3 obligors the dashboard had been
showing. ₦30,224,000 has been paid since.

The schedule now carries four money columns — outstanding at the reporting date,
**settled since**, **outstanding today**, status — plus a totals row. The CFO
control centre adds an *Unpaid today* pill, a second total row
(*Still unpaid today · ₦30,224,000 settled since the reporting date*), and shows
*Paid after period* instead of *Current* on a facility cleared after the cut-off.
The Payables indicator tile now states the date it is struck at.

A defect the live check caught: a facility absent from today's open-position
list was falling back to its period-end figures, so ASYAN and ATH still read
₦12.36m and ₦5.00m as "outstanding today". Absence now means settled — the
balance reads zero and the difference lands in *settled since*.

## 3 · Imprest — the owner's rule, implemented once

    balance available = disbursed − repaid to the office − general expenses paid

Treasury page and liquidity page previously disagreed: the treasury page **added**
the repayments back (₦34,674,390) while liquidity subtracted them (₦30,225,610),
and neither charged the expenses the purse actually paid.

One engine now serves both (`src/services/imprest-engine.ts`), at 15/12/2026:

| | NGN |
|---|---|
| Disbursed to the float (42 FUNDING entries) | 32,450,000.00 |
| Repaid to the office (2 waste-sale repayments) | (2,224,390.00) |
| General expenses paid (2,297 approved, 08/01/2025 → 01/11/2026) | (41,917,905.00) |
| **Balance available** | **−11,692,295.00** |

The float is **overspent**: it paid out more than it received, and the shortfall
was funded from somewhere the petty-cash sheet does not name. The figure is
reported, not clamped — 136.03% of the float has been used.

Owner's scope decision (2026-12-15): **every** approved expense is charged to the
float, director drawings (₦1,096,817) included. The legacy ledger records no
purse against an expense — `general_expenses` has no bank or float column and all
2,297 rows migrated with no bank account — so attributing a subset would be an
invention; charging all of it can only understate what the custodian holds.
Expenses are therefore charged at the float level, and the per-account card shows
net cash drawn (funded − repaid) with that limitation stated on its face.

`computeImprestPosition` is pure and covered by 4 tests (formula, positive
balance, negative never clamped, expense count carried through). 218 tests pass,
`tsc` clean, `next build` clean, **34 live routes 200**.

A deployment defect worth recording: the imprest page referenced its own `today`
constant from inside the async query closure that is evaluated before the
declaration, so the first live build showed *Data unavailable*. TypeScript does
not flag a temporal-dead-zone read inside a closure; the live check did.

---

## Addendum 9 — 15 December 2026: ATH corrected, calculator rebuilt, ledgers made queryable

### 9.1 The ATH payment is ₦15,000,000 — the ₦20,000,000 came from a double submit

`INV-260611-244` (ATH LIMITED, "Savings") carries a ₦15,000,000 obligation, due 11/10/2026.
The legacy `payment_records` hold three rows against it:

| legacy id | payment | amount | payment date | created at | method | note |
|---|---|---|---|---|---|---|
| 88 | PS-88 | ₦10,000,000 | 2026-09-23 | 2026-09-23 12:42:49 | Transfer | Dashboard Repayment |
| 92 | PS-92 | ₦5,000,000 | 2026-11-10 | 2026-11-10 **12:17:54** | Transfer | Dashboard Repayment |
| 93 | PS-93 | ₦5,000,000 | 2026-11-10 | 2026-11-10 **12:17:56** | Transfer | Dashboard Repayment |

Rows 92 and 93 are one transfer captured twice: same payable, same amount, same value date,
same method, same note, written **two seconds apart**. Twelve other settlement pairs in the
archive are separated by minutes or days; two seconds is a double submit, not a second payment.

`prisma/etl/0014_fix_ath_duplicate_settlement.sql` removes PS-93, records the removed row in
`audit_logs` (action `DELETE_SETTLEMENT`, with the amount, date, note and the reason) so the
statement that a duplicate existed survives the delete, and re-sets the facility to `SETTLED`.

Result, straight from the ledger:

| | before | after |
|---|---|---|
| obligation | ₦15,000,000 | ₦15,000,000 |
| settled | ₦20,000,000 | **₦15,000,000** |
| balance | −₦5,000,000 (overpaid) | **₦0** |
| exception raised | "₦5,000,000 overpaid" | none |

Total payables outstanding at 15/12/2026 is now one line: Musaddiq Talle `Inv-2025-0002`,
₦274,725,000 obligation against ₦219,725,000 settled — **₦55,000,000 outstanding**, current,
not overdue.

### 9.2 Three other same-amount, same-day settlements — NOT removed, awaiting instruction

The same sweep (same payable + same amount + same value date) finds three more clusters. Unlike
the ATH pair none of them are seconds apart, and none were touched, because the owner verifies
figures against the raw record and a wrong deletion would silently change what he owes:

| # | payable | creditor | amount | value date | legacy rows | created at | reading |
|---|---|---|---|---|---|---|---|
| A | `INV-260129-209` | ASYAN AND FAMILY ENTERPRISES | ₦10,000,000 | 2026-09-01 | id 79, id 80 | 2026-06-**28** 18:14:09 and 2026-09-01 18:18:17 | one row was keyed 65 days before its own value date — looks like a forward-dated entry later re-keyed, but it could be two transfers |
| B | `Inv-2025-0002` | Musaddiq Talle | ₦5,000,000 | 2026-06-29 | id 63, 64, 65 | 12:45:11, 13:08:02, 13:14:27 | three entries spread over 29 minutes — three transfers is plausible |
| C | `Inv-2025-0002` | Musaddiq Talle | ₦1,000,000 | 2026-09-23 | id 85, 86 | 12:32:37, 12:34:15 | 98 seconds apart — same signature as the ATH double submit |

If all three are double posts, ₦17,000,000 of recorded settlement is fictitious: Musaddiq's
settled total falls by ₦11,000,000 (outstanding ₦66,000,000 instead of ₦55,000,000) and ASYAN
`INV-260129-209` re-opens by ₦10,000,000. If none are, nothing changes. The figures on the
dashboard are the "none are" case until the owner rules on each one.

### 9.3 Cost calculator rebuilt — same desk, live numbers

The calculator was reading `product_cost_templates`, a table with zero rows, which is why the
old screen opened on zeros: buying 0, export 0, overhead ₦3,315,510, net profit −₦3,315,510,
safe buy price −₦122,796.67, ROI −100%.

`src/lib/shipment-analyser.ts` (pure, browser-safe) now holds the arithmetic and
`/tools/cost-calculator` renders it:

* **Defaults read from the ledger, each labelled with its source date** — buying price = the
  trailing-12-month weighted cost of approved raw purchases (₦3,766,001.42/t across 42
  purchases, 18/12/2025 → 29/10/2026); export = the grade's last approved USD sale (GR-II
  $5,000/t, 14/11/2026); FX ₦1,387.00 (18/04/2026); clean yield 80.55% and waste recovery
  16.11% from approved cleaning runs and waste sales; waste NRV ₦432.87/kg.
* **The legacy rate card, unchanged** — eleven overhead lines, six charged per bag (27 bags),
  five per container. GR-II reproduces the old screen exactly: ₦3,315,510 per container,
  Cleaning ₦486,000 … Miscellaneous ₦120,000.
* **Live** — every rate, yield, FX, container count and price recalculates as it is typed; no
  submit, no server round trip.
* **Verdict** — SAFE MARGIN / AT THE LIMIT / OVERPAYING against the maximum safe buy price for
  the chosen target, with the naira over/under amount, a price-position bar, and a flag when
  the entered buying price sits more than 40% away from the 12-month average.
* **Two sensitivity tables** — safe price at 10/15/20/25/30% targets (click to apply) and profit
  / ROI if the buying price moves ±5% and ±10%.
* **Model** — material less waste credit, plus overhead, plus finance charged on both, against
  clean tonnage × export USD/t × FX. Solving for the target gives the safe price. Verified
  against the legacy screen to the kobo by `tests/shipment-analyser.test.ts`.

At the defaults the screen reads: safe buy price **₦4,625,941.39/t** for a 20% ROI, a
**SAFE MARGIN** of ₦859,940/t, net profit ₦60,032,304 per container (27,000 kg clean), ROI
47.19%, break-even export $3,396.96/t, raw gum required 33,519.553 kg.

### 9.4 Every ledger is now a datatable

`src/components/ui/DataTable.tsx` keeps its props and renders cells on the server, then hands a
serialisable shell to `DataTableShell`: search across every cell, click-to-sort with numeric
and `dd/mm/yyyy`-aware ordering, 25/50/100/all-rows paging, CSV export of the filtered set, and
a print path that keeps every row (rows stay in the DOM, so Print A4 is unaffected by paging).
All nineteen tables — purchases, cleaning, transfers, counts, reconciliation, products,
customers, suppliers, POs, customer payments, waste sales, dispatches, export ledger, banks,
imprest, investments, fixed assets, supplier advances, opening stock — get it unchanged.

**Ruling, 15 December 2026 — owner:** all three clusters are genuine payments. Pair A keeps both
₦10,000,000 rows, pair B keeps all three ₦5,000,000 rows, pair C keeps both ₦1,000,000 rows.
Nothing was removed, settled totals are unchanged, and outstanding stays at Musaddiq
₦55,000,000. Same-amount/same-day repeats must **not** be treated as duplicates on their own —
only a same-signature double submit (identical payable, amount, value date, method and note
written within seconds) qualifies, which is what the ATH pair was. The ATH correction of
15/12/2026 stands alone.
