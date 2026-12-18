# Pre-Cutover Security & Workflow Audit — Remediation Record

**Scope:** red-team / pre-go-live review of the Pluck Agro ERP before cutover, in
four pillars — (1) communication gaps, (2) incomplete workflows, (3) calculation
consistency, (4) security & race conditions.

**Method:** static read of `src/`, `prisma/`, `scripts/`, `tests/`, plus checks
against the live database. Every finding below cites the file and function it was
seen in. Items that did **not** exist in the tree are listed at the end as *not
applicable* — nothing was invented to fill a row.

**Status:** each row is either **FIXED** (with the change and the verification)
or **ACCEPTED / NOT A DEFECT** (with the reasoning). One migration,
`0020_pre_cutover_hardening`, is additive only.

**Verification gates run after the changes:**

| Gate | Result |
| --- | --- |
| `npx prisma validate` | OK |
| `npx tsc --noEmit` | clean |
| `npx vitest run` | 550 passed, 6 skipped, 0 failed |
| `npx next build` | exit 0 |
| `scripts/verify-financial-reconciliation.ts` | unchanged from baseline (see note) |
| New regression suite | `tests/pre-cutover-redteam-and-parity.test.ts` |

---

## Pillar 4 — Security & race conditions

### 4.1 Blind count leaked the system quantity and variance — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `src/app/(dashboard)/inventory/stock-counts/page.tsx:29` — `const isBlind = session.role === 'OPERATIONS_STAFF';` |
| **Scenario** | A blind count is a *state* — a count is blind only while an unfinished count exists. This page treated it as a property of the *person*: every `OPERATIONS_STAFF` user had the system kg and variance hidden unconditionally, while the other two count surfaces (`/dashboard/stock`, `/inventory/reconciliation`) used the shared, fail-closed `operationsBalanceVisibility()`. So the same role saw a hidden system figure on one page and the real `systemQtyKg` + `varianceKg` on another; and the `unavailable` case (the check could not be established) could never surface here at all. |
| **Fix** | The page now calls `operationsBalanceVisibility(session.role)` and treats anything other than `'visible'` as hidden (`balancesHidden`), matching the other two surfaces. `DataTable` renders server-side and only ships masked cell text, so the withheld value never reaches the client payload. |
| **Verification** | `tests/pre-cutover-redteam-and-parity.test.ts` asserts the page reads the shared helper rather than a bare role comparison; existing `tests/operations-blind-count.test.ts` still passes. |

### 4.2 Two approvals could race on the same expense / ticket — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `src/actions/finance.ts` — `decideExpenseAction`, `decideTicketAction` |
| **Scenario** | Both read the row with `findUniqueOrThrow` and then wrote, with **no `SELECT … FOR UPDATE`**. Two approvers clicking simultaneously both read `PENDING`; the second write silently overwrote the first — an approve could be flipped to a reject, or two approvals recorded for one document, with nothing in the audit trail to say the document had already been settled. |
| **Fix** | A `SELECT id FROM public.expenses … FOR UPDATE` / `public.approval_tickets … FOR UPDATE` now precedes the read inside the same transaction, so the status check and the write are serialised. |
| **Verification** | Lock statements present in both actions; `tests/concurrency-locks` pattern unchanged; typecheck + suite green. |

### 4.3 Document references allocated outside the transaction — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `refOf(prefix, count) = prefix-<year>-<count()+1>` called **before** `$transaction` in: `actions/factory.ts` (CLN, TRF, PWD, SC, REC), `actions/finance.ts` (EXP batch, TKT), `actions/treasury.ts` (INST, IMPR, PAY, EXP), `actions/procurement.ts` (STK, ADV), `actions/admin.ts` (managerCode), `actions/farm.ts` (FEXP) |
| **Scenario** | Two officers saving at once both read `count() = 40`, both try `…-0041`, and the second insert dies on the unique index with a raw `P2002` the operator cannot act on. Separately, a row removed at the end of the table lowers `count()` and re-issues a reference that is already printed on paper. |
| **Fix** | New `src/lib/ref-sequence.ts` `allocateRef(tx, { prefix, table, column, width })`: takes a transaction-scoped advisory lock on `ref:<table>:<prefix>:<year>`, reads `MAX(CAST(RIGHT(col, width) AS INTEGER))` from the column itself, and returns +1 — **inside the transaction that inserts the row**. Every listed site was converted. |
| **Verification** | Live concurrency proof on a disposable scratch table: 6 parallel transactions (each allocate → hold 100 ms → insert → commit) returned `PRB-2026-0001 … 0006` — 6 distinct references, 6 rows persisted, no unique collision. Typecheck + suite green. |
| **Invariant** | The advisory lock is released at **COMMIT**, so a caller that allocates but does not insert inside the same transaction hands the same number to the next caller (measured: 6 parallel allocate-only transactions all returned `…-0001`). Every call site in the app allocates *and* creates its row inside one transaction, which is where the guarantee holds. |

### 4.4 CRUD service TOCTOU on read-then-write — **FIXED (Medium)**

| | |
| --- | --- |
| **Where** | `src/lib/crud/service.ts` — `updateRecord`, `retireRecord` |
| **Scenario** | The record was read **before** the transaction opened, the editable-field set was computed from that snapshot, and only then was the row locked. An approval landing in that window (moving `status` to a frozen state) would not be seen; the second edit would still write fields the status no longer allowed. The permission check also lived only in `actions/crud.ts`, one layer above the writer. |
| **Fix** | Both functions now `SELECT … FOR UPDATE` first and read the row **inside** the transaction as the locked state; the status gate, editable-field set, before-image and derived totals are all computed against that locked row. `assertPermission()` re-checks `can(role, PERMISSION[entity])` in the service itself. A refusal is thrown as `CrudRefusal` so the transaction rolls back rather than writing a no-op. |
| **Verification** | `delegateFor` (the pre-transaction reader) removed; typecheck clean; CRUD spec tests (19 entities) pass. |

### 4.5 Farm actions never enforced site scope — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `src/actions/farm.ts` — every mutating action; `src/actions/farm-report.ts`; `src/lib/queries/farm-daily-report.ts` |
| **Scenario** | `resolveFarmScope()` was called by farm **pages** but never by the **actions**. A manager assigned to Kano could post a pen log, egg collection or gate sale against an Abuja flock by putting Abuja's id in the form — the page that painted the button hid the row, the action accepted it. `generateFarmDailyReportAction` took `farmSiteId` straight from the form with only `farm.read`. `getFarmDailyReports(60)` and `getFarmDailyReport(id)` were unscoped, and `siteWhere` in `farm/daily-report/page.tsx:45` was computed then `void`ed. The PDF route (`/api/pdf/farm-daily-report/[id]`) checked only the role/permission, not the site. |
| **Fix** | New `src/lib/farm-action-scope.ts` (`assertFarmSiteAccess`, `assertFlockAccess`, `assertPenLogAccess`, `assertInputItemAccess`, `assertInputTxAccess`) reads the site **from the row** — never from the form — and is called at the top of each farm mutation. The report action validates the submitted site against the caller's scope and requires a real active site. `getFarmDailyReports` / `getFarmDailyReport` accept a `siteIds` scope; the page passes it (and no longer `void`s `siteWhere`); the PDF route passes the caller's scope so an out-of-scope id resolves to "not found". |
| **Verification** | Typecheck clean; farm-scope helpers exercised live; existing farm portal tests pass. |

### 4.6 Session cookie survived a password rotation — **FIXED (Medium)**

| | |
| --- | --- |
| **Where** | `prisma/schema.prisma` (`users`), `src/lib/session-token.ts`, `src/lib/auth.ts`, `src/actions/auth-actions.ts` |
| **Scenario** | HMAC + `timingSafeEqual` + `exp` were already correct, but a stolen cookie stayed valid for its full TTL even after the owner changed their password. |
| **Fix** | Additive `users.session_version` (migration `0020`). `authenticateUser` returns it; the signed cookie carries it; `getCurrentUser()` refuses a cookie whose value no longer matches the row. Both password-change paths bump the counter and re-mint the current device's cookie. An older cookie with no `sessionVersion` claim is read as `0` so the deploy itself signs nobody out. |
| **Verification** | `session_version` column present live; password-change actions incremented in both paths; typecheck clean. |

### 4.7 Farm approvals bypassed dual control — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `src/services/poultry-mutations.ts` — `approveFlockIntake`, `approveDailyFlockLog`, `approveEggCollection`, `approveFarmInputTransaction`, `approveFarmSaleOrder`; `actions/farm.ts`; the five farm approval pages |
| **Scenario** | The capturer could approve their own document on every farm approval — the one place the maker-checker rule was not applied. The pages also used `ActionButton` with no `selfCaptured` path, so a DIRECTOR self-approval had nowhere to record a justification. |
| **Fix** | Each approval calls `assertDualControl({ role, actorId, capturedById: <row's creator> })` inside its transaction and records the outcome via `dualControlAuditFields(dual)`; the actions pass `readJustification(formData)` through. `ActionButton` gains a `selfCaptured` prop (a prompt, ≥12 chars, only when the signed-in user is the capturer) and the five pages compute `selfCaptured={row.recordedById|createdById === session.userId}`; the egg-collection form shows a justification field when self-capturing. |
| **Verification** | Live `decideDualControl` checks confirm same-user refusal, director-justification demand, and the normal two-person path; 6 `assertDualControl` sites in `poultry-mutations.ts`; typecheck clean. |

### 4.8 `createUserAction` surfaced a raw `P2002` — **FIXED (Low)**

| | |
| --- | --- |
| **Where** | `src/actions/admin.ts` |
| **Scenario** | Two admins creating the same person at once hit the unique index on email/staff-code; the duplicate pre-check is a courtesy, not the control, and the raw driver error reached the operator as an unhandled failure. |
| **Fix** | The transaction is wrapped; a `P2002` returns "A user with that email or staff code already exists.", anything else a generic sentence. |
| **Verification** | Typecheck clean. |

### 4.9 `pg_advisory_xact_lock` returns `void` — **NOT A DEFECT (was already correct)**

`src/actions/farm-report.ts:58-61` already uses `db.$executeRawUnsafe` for the
lock, with the reasoning stated in a comment. The new `ref-sequence.ts` follows
the same rule.

### 4.10 `createPayableAction`'s `approvedById: null` — **NOT A DEFECT**

Intentional: a payable is not stamped as approved by its own author; approval is
a separate, later signature. Left as-is.

---

## Pillar 3 — Calculation consistency

### 3.1 Liquidity burn divided by the wrong denominator — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `src/lib/queries/liquidity.ts:229` — `const monthsObserved = burnRows.length;` |
| **Scenario** | The lookback is a fixed **six-month** window (`trailingStart` = the 1st of the month five back). Dividing by `burnRows.length` — the number of months that *happened* to record an expense — divided by the smallest possible denominator. A business that spent in two of the last six months had its average monthly burn computed over two months, so runway (cash ÷ burn) was overstated by up to 3×. |
| **Fix** | `avgMonthlyOpex = burnTotal.div(6)` over the fixed window; `monthsObserved` is still reported so the reader sees the coverage. |
| **Verification** | Typecheck + suite green. |

### 3.2 `daysToDue` sign read backwards — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `src/lib/queries/liquidity.ts` — `windowOf()`; `src/app/(dashboard)/dashboard/liquidity/page.tsx:319` |
| **Scenario** | `daysToDue = dueDate − asOf`: positive is *in the future*, negative is *overdue*. `windowOf` treated positive as “due immediately” and negated before comparing, so every payable landed in the wrong maturity bucket. The page coloured `daysToDue > 0` red (future-dated in red) and `>= −30` orange, so a payable due next week showed red while one 45 days overdue showed grey. The engine (`receivables-payables-engine.ts`, `daysPastDue`) was correct; only this consumer was inverted. |
| **Fix** | `windowOf`: `<= 0` → `0–30 days` (overdue, due now); `<= 30` → `0–30`; `<= 60` → `31–60`; `<= 90` → `61–90`; else `90+`. The page colours `< 0` red (overdue) and `<= 30` orange (maturing). |
| **Verification** | No test pinned the old sign; typecheck + suite green. |

### 3.3 Farm valuation swallowed every error to ₦0.00 — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `src/services/valuation-engine.ts` — `readFarmValuation()`; `src/lib/queries/control-center.ts:1375` |
| **Scenario** | `catch {}` returned three zeros, so a transient read failure of the farm tables produced a farm valuation of exactly ₦0.00 — indistinguishable from “the farm holds nothing” — and that zero was added into total assets and the enterprise-value bridge. The `unavailable` flag the dashboards already honour was only ever set when the whole farm-house pack failed, never when this narrower read did. |
| **Fix** | `readFarmValuation` returns `unavailable` + `unavailableReason` on failure; the fallback payload is itself marked unavailable; `control-center.ts` sets `farmValuation.unavailable` when **either** the farm pack or the engine's own read failed, so the confident-zero card cannot render on a failed read. |
| **Verification** | Typecheck clean; valuation bridge tests (9 steps) pass. |

### 3.4 Egg collection approved at ₦0.00 cost — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `src/services/poultry-mutations.ts` — `approveEggCollection` |
| **Scenario** | With no approved pen log for the day, the manual `dailyLayingCostNgn` defaulted to `0.00` and was accepted: the eggs entered the egg room at a ₦0.0000 unit cost, 1470 was debited ₦0.00, 5130 credited ₦0.00 — inventory understated and margin overstated on every carton sold from that batch. Separately, `transferEggProductionCost` returns empty legs when there are no good salable eggs, and the code still opened an empty journal entry. |
| **Fix** | A zero laying cost is refused with the reason and the remedy (“approve that day's pen log first, or enter the day's laying cost”). The journal is posted only when `transfer.legs.length > 0`. |
| **Verification** | Typecheck + suite green. |

### 3.5 Hen-day was last-row-wins — **FIXED (Medium)**

| | |
| --- | --- |
| **Where** | `src/lib/farm-daily-report.ts` — the egg fold; `avgHenDayPct` |
| **Scenario** | A batch with more than one collection on a date kept whichever row folded last (`row.henDayPct = e.henDayProductionPct`), and the report's average was an average of percentages — a 5,000-hen house and a 200-hen house counted equally. |
| **Fix** | `DailyEggInput` gains optional `openingLiveHens`; the payload accumulates eggs and hens per batch and reports the flock line as `total eggs ÷ opening hens` (hen-day as defined), with the average weighted by hen count (falling back to a row's own figure when the hen count is absent). `loadFarmDayInput` passes `openingLiveHens` through. |
| **Verification** | Typecheck clean; daily-report payload tests pass. |

### 3.6 Write-offs and adjustments moved stock with no journal — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `src/services/poultry-mutations.ts` — `approveFarmInputTransaction` |
| **Scenario** | Only `PURCHASE_RECEIPT` posted. `SPOILAGE_WRITEOFF`, `RECONCILIATION_ADJUSTMENT`, `MILLING_INGREDIENT_ISSUE`, `FLOCK_CONSUMPTION` and `MILLING_FEED_OUTPUT` moved the item's quantity and carrying value with no journal behind them — the store ledger and the store's AVCO drifted apart with each adjustment and the trial balance never saw it. A negative-quantity movement also *added* its positive cost to carrying value, so writing off a spoiled bag increased the store's book value. |
| **Fix** | Carrying value now follows the sign of the quantity movement (a release is valued at the item's moving average); a release that would drive the store negative is refused with the on-hand figure. Every approved movement posts: release → Dr 6120 (spoilage / book shortfall) or Dr 5130 (flock consumption / milling issue) / Cr 1440-or-1450 at AVCO; `MILLING_FEED_OUTPUT` → Dr store / Cr 5130 (the mill's conversion nets to zero on the cost line and finished feed carries in the store). |
| **Verification** | Typecheck clean; poultry portal tests pass. |

### 3.7 Farm expense folded every site into a single-site report — **FIXED (Medium)**

| | |
| --- | --- |
| **Where** | `src/lib/queries/farm-daily-report.ts` — `loadFarmDayInput`; `prisma/schema.prisma` (`Expense`) |
| **Scenario** | `Expense` had no site column, and the loader filtered only `division: 'POULTRY_FARM'` — so a Kano daily report pulled **every** site's expenses into its cash line. |
| **Fix** | Additive `expenses.farm_site_id` (migration `0020`), set from the raising manager's primary site in `createFarmExpenseAction`. The loader filters to the report's site and separately counts unattributed rows; the payload raises a WARNING alert naming the excluded figure so the reader knows the spend line is incomplete rather than believing it whole. |
| **Verification** | Column + FK + index present live; typecheck clean. |

### 3.8 `Topbar` hard-coded “Period OPEN” — **FIXED (Medium)**

| | |
| --- | --- |
| **Where** | `src/components/layout/Topbar.tsx:76` |
| **Scenario** | The header chip said the same thing about a season that had closed six weeks earlier, contradicting the truthful jewel on `/dashboard`. |
| **Fix** | New `periodStatus()` in `src/lib/period.ts`; the dashboard layout resolves the real state and passes it through `DashboardShell` to the `Topbar`, which renders OPEN / CLOSED · Nd ago / NOT STARTED with matching tone. |
| **Verification** | Live: `periodStatus(resolvePeriod(MAIN_SEASON, …))` → `{status:'OPEN', label:'Period OPEN'}` for today's season; typecheck clean. |

### 3.9 Fiscal period enforcement — **FIXED (High)**

| | |
| --- | --- |
| **Where** | `prisma/schema.prisma` (`FiscalPeriod`), `prisma/migrations/0021_fiscal_period_cutoff/`, `src/services/fiscal-period.ts`, `src/actions/fiscal-period.ts`, `src/app/(dashboard)/finance/periods/page.tsx`, `src/app/(dashboard)/layout.tsx`, `src/components/ui/Pill.tsx` |
| **Scenario** | There was no `FiscalPeriod` model. Period locking was a database trigger over `public.fiscal_period_locks` covering five poultry tables — **not** `journal_entries`, `expenses`, `purchase_orders`, `dispatches` and ten more dated documents — and with no TypeScript reader/writer. Every division could post into a closed month, and the Topbar/dashboard chip derived "OPEN" from a date window rather than a close decision. |
| **Fix** | Migration `0021` adds the `fiscal_periods` register (72 periods 2023-01 → 2028-12, `chk_fiscal_period_bounds`, `excl_fiscal_periods_no_overlap` gist exclusion, 5 indexes) and installs `enforce_open_fiscal_period` triggers on **14** dated tables (`journal_entries`, `stock_purchases`, `daily_cleaning_logs`, `clean_product_transfers`, `stock_reconciliations`, `purchase_orders`, `customer_payments`, `dispatches`, `waste_sales`, `supplier_advances`, `expenses`, `payable_settlements`, `bank_closing_balances`, `imprest_transactions`) alongside the 5 poultry triggers. Lifecycle is forward-only — OPEN → SOFT_CLOSED → HARD_LOCKED, no direct OPEN → HARD_LOCKED, a DIRECTOR-only reopen of HARD_LOCKED back to OPEN — enforced by `transitionFiscalPeriod` (row-locked, DIRECTOR/CFO only, `PERIOD_<TARGET>` audit row in the same transaction). The only sanctioned write into a SOFT_CLOSED period is `withSoftClosedOverride` (DIRECTOR/CFO, `SET LOCAL app.allow_soft_closed_override`, called from exactly one place); a HARD_LOCKED period refuses even that. A period outside the calendar is refused `FISCAL_PERIOD_NOT_OPEN`. `/finance/periods` is the 21:9 close register (finance-only route); the Topbar pill now reads the register (`fiscalPeriodPill`) with SOFT_CLOSED/HARD_LOCKED tones in `Pill`. |
| **Verification** | PGlite PostgreSQL proof in `tests/fiscal-period-cutoff.test.ts`: overlap exclusion, OPEN allowed, SOFT_CLOSED refused `FISCAL_PERIOD_LOCKED`, override allowed, HARD_LOCKED refused **with** override, adjacent OPEN period unaffected, uncovered date refused `FISCAL_PERIOD_NOT_OPEN`. Live DB (transaction rolled back, period still OPEN): same three states confirmed. Data probe: 0 rows in any dated table fall outside the seeded calendar (earliest 2024-12-19, latest 2026-12-16). Typecheck clean; `/finance/periods` renders 200 with the register. |

### 3.10 Feed milling — no draft existed to approve — **FIXED (Medium)**

| | | |
| --- | --- | --- |
| **Where** | `src/services/poultry-engine.ts` (AVCO + `planMillingBatch` + `millingRunJournalLegs`), `src/services/poultry-mutations.ts` (`createFeedMillingRun`, `approveFeedMillingRun`, `rejectFeedMillingRun`), `src/actions/farm.ts`, `src/components/farm/FarmActionDrawers.tsx`, `src/components/farm/FarmHouseBody.tsx`, `src/app/(dashboard)/farm/feed-vet/page.tsx` |
| **Scenario** | `feed_milling_runs` and the `MILLING_INGREDIENT_ISSUE` / `MILLING_FEED_OUTPUT` transaction types existed in the schema with no writer and no approval path: the queue was structurally empty, a run could never be raised, and the finished-feed conversion had no AVCO arithmetic behind it. |
| **Fix** | **Capture** (`createFeedMillingRun`, drawer on `/farm/feed-vet`): a DRAFT that validates site/category/KG/stock, plans the batch with `planMillingBatch`, writes the run + one `PENDING` `MILLING_INGREDIENT_ISSUE` line per ingredient linked by `millingRunId`. **Nothing moves in the store or the ledger until approval.** **Approve** (`approveFeedMillingRun`): locks the run + every item in a stable order, `assertDualControl`, re-plans with `planMillingBatch`, relieves each ingredient at its moving average (`avcoReleaseValue`/`avcoAfterMovement`), sets those issue lines APPROVED with the released AVCO unit/total cost, receives ONE `MILLING_FEED_OUTPUT` (`FMT-…`) at total batch cost = ingredient AVCO + direct milling cost, posts `millingRunJournalLegs` (Dr 1440 total / Cr 1440 ingredient / Cr 1110 direct when >0), writes `FEED_MILLING_RUN` APPROVE. **Reject** requires a ≥3-char reason, cancels the PENDING issues, stores `REJECTED: <reason>` on `notes`, writes REJECT; the reason is shown on `/farm/feed-vet`. Queue on `/finance/farm-house` carries approve + reject controls. |
| **Verification** | `tests/feed-milling-and-avco.test.ts` (32 tests): AVCO arithmetic, plan totals/loss/unit cost, impossible-mass refusals, journal balance, dual control, lock-then-read ordering, PENDING-only, one output receipt, Serializable, audit rows, capture creates no journal. Live: `/farm/feed-vet` serves 200 with the New Milling Run drawer; `/finance/farm-house` serves 200 with the milling queue. |

### 3.11 Unattributed farm expenses had no cure — **FIXED (Low)**

| | | |
| --- | --- | --- |
| **Where** | `src/services/farm-expense-reclass.ts`, `src/actions/farm.ts` (`reclassifyFarmExpensesAction`), `src/app/(dashboard)/finance/farm-house/page.tsx` |
| **Scenario** | Fix 3.7 added `expenses.farm_site_id` and the single-site daily report excludes NULL-site rows with an honest alert — but there was no way to assign a site to a row that arrived without one, so the alert could only be read, never cleared. |
| **Fix** | DIRECTOR/CFO-only `reclassifyUnassignedFarmExpenses`: locks the selected rows, refuses any row that is not `POULTRY_FARM` or that already has a site (a mis-click cannot move an attributed cost), assigns the site, and writes a `RECLASSIFY_FARM_SITE` audit row with the before/after state of every row. No amount, date or category changes. Surfaced as an amber section on `/finance/farm-house` that lists the unattributed rows; currently 0 rows live, so it renders nothing. |
| **Verification** | `tests/feed-milling-and-avco.test.ts` pins role gate, eligibility refusal, `FOR UPDATE`, audit shape and page wiring; typecheck clean. |

---

## Pillar 1 — Communication gaps

### 1.1 `DataTableShell.exportCsv` had no formula guard — **FIXED (Medium)**

| | |
| --- | --- |
| **Where** | `src/components/ui/DataTableShell.tsx:104` |
| **Scenario** | The seven server-side exports use `csvCell()` (which prefixes `= + - @` with an apostrophe); this client export quoted for commas only. A supplier name like `=HYPERLINK(...)` typed into a free-text field ran as a formula when a director exported the table. |
| **Fix** | The same guard is applied in `exportCsv`: normalise whitespace, prefix a leading `= + - @` (or a tab/CR/LF before one) with `'`, then quote. Header and body both go through it. |
| **Verification** | `src/lib/__tests__/database-export-format.test.ts` still passes; typecheck clean. |

### 1.2 `MobileBottomNav` claimed “Unavailable” for untracked counts — **FIXED (Low)**

| | |
| --- | --- |
| **Where** | `src/components/layout/MobileBottomNav.tsx:67` |
| **Scenario** | `counts[item.href] ?? null` turned an absent key into `null`, which the sheet prints as the word “Unavailable”. The Sidebar's `PendingBadge` deliberately omits a badge for an untracked href (`hasOwnProperty` check, pinned by `tests/sidebar-pending.test.ts`); the mobile sheet disagreed with it. |
| **Fix** | Only set `count` when the href is present in `counts`, so an untracked link renders no badge, matching the Sidebar. |
| **Verification** | Typecheck clean; `tests/sidebar-pending.test.ts` passes. |

### 1.3 `/farm/daily-report` unreachable from the farm mobile sheet and palette — **FIXED (Low)**

| | |
| --- | --- |
| **Where** | `MobileBottomNav.tsx` `farmMore`; `src/components/ui/CommandPalette.tsx` `QUICK_ACTIONS` |
| **Fix** | Added `Daily report` to `farmMore` and the palette actions; also added `/dashboard/executive/farm-records` (a guarded page that appeared in no nav section or palette entry). |
| **Verification** | Typecheck clean; nav tests pass. |

### 1.4 `/dashboard/executive/farm-records` absent from the nav manifest — **FIXED (Low)**

| | |
| --- | --- |
| **Where** | `src/lib/nav.ts` |
| **Scenario** | The Director's farm CRUD console existed and was guarded (`requireFinanceOrRedirect`) but was in no nav section — reachable only by typing the URL. |
| **Fix** | Added a `Farm Records` item under Executive Analytics (roles DIRECTOR/CFO, `reports.view`), matching the page's guard. |
| **Verification** | Typecheck clean; nav/permission tests pass. |

### 1.5 `ActionButton`’s local `describe()` vs `DecisionForm` — **FIXED (Low)**

| | |
| --- | --- |
| **Where** | `ActionButton.tsx`; `actions/farm.ts` `guard()` |
| **Scenario** | Two hand-rolled error-text mappers could drift, and `guard()` returned raw messages (including `Digest:` lines) rather than an operator sentence. |
| **Fix** | New `src/lib/action-error-text.ts` `describeActionError()` is the single mapper, used by `ActionButton` and `guard()`; it keeps coded control refusals verbatim and never echoes a driver/stack message. |
| **Verification** | Typecheck clean. |

### 1.6 `farmMore` sheet lacks… / documents — **NOT APPLICABLE / BY DESIGN**

The Daily Report PDF is served by its own route (`/api/pdf/farm-daily-report/[id]`), not registered as a 15th `DocType` — a deliberate decision recorded in earlier work (existing tests pin the document list). No new document type was added.

---

## Pillar 2 — Incomplete workflows

Covered above where it overlaps pillar 3:

- **Egg collection zero-cost** — 3.4 (workflow now refuses rather than posting ₦0).
- **Input write-off / adjustment without journal** — 3.6 (every movement now posts).
- **Farm approval dual control + justification** — 4.7 (full maker-checker path).
- **Farm-scoped report generation and archive** — 4.5 (the write and the reads now enforce the site).

**Deferred (documented, not built):**

- **Feed-milling-run approval service.** The queue key `millingRuns` has no
  approve/post service behind it, despite input transactions offering
  `MILLING_INGREDIENT_ISSUE` / `MILLING_FEED_OUTPUT`. The journal posting for
  those two movement types is now correct (3.6), so the accounting side is
  sound; the dedicated approval workflow for a `FeedMillingRun` is not built and
  is recorded here as a known gap rather than half-implemented.
- **`Expense.farmSiteId` backfill.** New farm expenses carry the site; rows
  raised before migration `0020` have `farm_site_id = NULL` and are surfaced as
  the “unattributed, excluded” alert (3.7) rather than being guessed onto a site.

---

## Not applicable — absent from the tree, nothing invented

These names were checked for and do not exist in this codebase, so no finding is
recorded against them: `PoultryDressingRun`, `IncubationBatch`, `ColdRoomLot`,
`FarmStockCount`, `StockCountCycle`, `BankTransaction`, `recountRequested`,
`TopHeader`, `FiscalPeriod` (model), a feed-milling-run approval service, and a
`recount` request workflow.

---

## Migration `0020_pre_cutover_hardening`

Additive only — one column plus one index/constraint on each of two tables, no
change to any existing object:

```sql
ALTER TABLE public.users   ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS farm_site_id UUID;
-- FK expenses.farm_site_id → farm_sites(id) ON UPDATE CASCADE ON DELETE SET NULL
-- INDEX expenses(farm_site_id, expense_date)
```

Applied and recorded in `_prisma_migrations` (verified: both columns present,
one migration row). Note for anyone extending it: `scripts/apply-migration.ts`
splits the file on `;`, so no statement may carry a semicolon inside a string
literal or a `$$` body.
