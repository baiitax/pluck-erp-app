# Executive Dashboard Review — "CFO Financial Control Center"

**Application:** Pluck Agro Allied Ltd ERP · `src/app/(dashboard)/page.tsx`
**Reviewed:** 16 December 2026 · **Build:** `694e817` (matches production `https://pluck-erp.vercel.app`)
**Scope:** three lenses — **Design** (visual/UI), **Calculation** (are the numbers right), **UX** (does it work as a tool for a CFO/Director)
**Method:** source read of `page.tsx`, `src/lib/queries/control-center.ts`, `src/services/{valuation,costing,inventory}-engine.ts`, `src/lib/period.ts`, all `src/components/cfo/*`, `globals.css`; plus **live execution** against production Postgres (MAIN_SEASON 2026, MAIN_SEASON 2025, FULL_YEAR 2026), a headless render of the real page (1440 / 1024 / 768 / 390 px), and an A4 print export (9 pages).

> **§1–§6 are the original review**, written against build `694e817`, when no code had been changed. **§7–§9 are the remediation record**: what was fixed, in three passes — commit `ca91746` (first pass), `9ff3d03` (write-off posted, dispatches linked, fail-safe hardened) and `d3f6c94` (P&L hero, treasury split, investment tie-out, remaining UX). Findings in §1–§6 are kept as written so the before-state stays readable; where later evidence corrected a finding (C1 was overstated, C6 was a tautology) the correction is stated in the pass that made it. Every §5 item is now addressed — see §9.9.

---

## 0. Verdict at a glance

| Lens | Grade | One-line |
|---|---|---|
| **Calculation** | **F** | The page is internally inconsistent in ways a board member would find in ten minutes: revenue booked with no dispatch, two different COGS, a monthly chart that does not add up, and a balance sheet whose inventory reads ₦0.00 only because 25 counts written six weeks late zeroed every kilogram. |
| **Design** | **B−** | Genuinely strong craft — disciplined type scale, tabular figures, one real "hero" (the EV bridge), a coherent institutional palette. Held back by technical leakage (`stock_purchases → daily_cleaning_logs`), a broken print layout, and a 1024 px overflow. |
| **UX** | **C** | Everything is on one 6,800 px scroll with no summary, no "what changed", no drill-down for the exceptions that matter, and a season that fails entirely if one bank has no closing balance. It reads like a reconciliation worksheet, not a control centre. |

**The single sentence to take away:** *the dashboard is a beautiful rendering of a ledger that has not been closed properly, and it presents unclosed numbers with the visual confidence of audited ones.*

---

## 1. CALCULATION — findings

All figures below were read from live production data for **MAIN_SEASON 2026** (window 01 Nov 2025 → 31 Oct 2026, reporting date 31 Oct 2026) unless stated.

### C1 · CRITICAL — Revenue of ₦787.4 M is booked for four POs that were never dispatched

| PO | Date | Qty (kg) | Amount (USD) | Dispatched kg |
|---|---|---:|---:|---:|
| `7713/000` | 12 Jan 2026 | 44,000 | 220,000 | **0** |
| `26-12897/0` | 28 Jan 2026 | 44,000 | 213,400 | **0** |
| `CFL261135` | 10 Feb 2026 | 22,000 | 104,500 | **0** |
| `CFL261135-` | 16 Feb 2026 | 23,000 | 27,600 | **0** |
| `2026-001` | 30 Apr 2026 | 9,496 | 8,451 | 9,496 |
| `2026-002` | 18 May 2026 | 25,545 | 21,713 | 25,545 |

- Total period revenue booked: **₦830,006,053.41** = USD 595,664.00 @ period-average 1392.4208 + waste ₦591,110.00.
- Of that, only **USD 30,164 (₦42,000,981)** belongs to a PO that shipped. **USD 565,500 ≈ ₦787,413,962** is booked as revenue on orders with no dispatch.
- The engine *knows* this — it emits 4 `DISPATCH_REVENUE_MISMATCH` DANGER cards on the same screen — **but it does not reduce revenue**, and the card's own wording ("Revenue cannot be matched to COGS") quietly reframes a hard error as a note.
- Worse, the period revenue is **95 % unmatched by construction**: only **10 of 25 dispatches** carry a `purchase_order_id` at all (7 with no PO link; 133,575 kg of 168,616 kg dispatched is unlinked).

**Impact:** gross profit of ₦72.2 M (8.7 %) is arithmetically right only if you accept ₦787 M of invoiced-but-unsent revenue against ₦758 M of COGS. On a shipped basis GP collapses to roughly **−₦715 M**. This is the first question any Director will ask and the page has no answer.

**Fix (in order):**
1. Recognise revenue on **dispatch**, not on PO approval — join `dispatches.purchase_order_id → purchase_orders` and sum dispatched qty × PO unit price. Keep PO value as "order book", not revenue.
2. Where a dispatch has no PO link, surface it as `UNLINKED_DISPATCH` (value at contract price if resolvable, else at cost) — do not let it fall out of revenue silently.
3. Until (1) ships, add a visible tie-out line on the statement: *"Revenue includes ₦787.4 M on 4 undispatched POs"* with a red delta against the gross-profit card.

---

### C2 · CRITICAL — Inventory of ₦0.00 is manufactured by 25 zero-counts posted on 15 December

This is the most serious finding on the page.

- The balance sheet shows **Inventories ₦0.00** ("0 kg clean · 0 kg raw") with the footnote *"Closed to zero by 25 posted stock counts on 31 Oct 2026 (net −61,223.1 kg)"*.
- Those 25 `stock_reconciliations` rows have `count_date = 2026-10-31` but **`posted_at` between 22:33 and 22:50 on 2026-12-15** — forty-six days after the period end and **one day before this review**.
- **All 25 have `counted_qty_kg = 0`** against a non-zero system quantity. Every one carries the reason string `[BOOKS RESET 2026-12-15] … the books carry no verified physical balance, so the season closes at zero`.
- One user created all 25 and one approved all 25 (`COUNT(DISTINCT created_by_id)=1`, `approved_by_id=1`). The dual-control added in commit `694e817` did not gate these — the whole batch was one session.
- `adjustment_value_ngn` on all 25 rows is **0** — the quantity was zeroed but **no value was written off** anywhere.

**What disappeared, valued at the page's own unit costs:**

| Stage / product | kg zeroed | Unit cost ₦/kg | Value removed |
|---|---:|---:|---:|
| GR-I raw | 1,852.3 | 5,305.49 | 9,827,359 |
| GR-I clean | 22,364.8 | 5,713.97 | 127,791,796 |
| GR-I waste | 11,836.9 | 1,200.00 | 14,204,280 |
| GR-II raw | 5,903.0 | 1,354.47 | 7,995,436 |
| GR-II clean | 26,159.0 | 1,517.27 | 39,690,266 |
| GR-II waste | (12,222.9) | 1,000.00 | (12,222,900) |
| GR-II Special raw | 674.0 | 1,743.99 | 1,175,449 |
| GR-II Special clean | 5,008.0 | 0.00 | 0 |
| GR-II Special waste | 1,224.0 | 1,100.00 | 1,346,400 |
| **Total** | **61,223.1 kg** | | **₦189,808,087** |

**The articulation break:** ₦189.8 M of inventory value left the balance sheet and **no expense, no COGS adjustment, and no exception** appeared in the income statement. EV of ₦625.3 M and claimed net profit of ₦58.7 M are two different claims about the same ₦189.8 M — the page makes both, silently.

- The "Closed to zero by 25 posted stock counts" note reads as *reassurance* ("this zero is legitimate"). It is in fact a **disclosure of a books reset**, and the page should say that word.
- No exception is raised for the reset. `position.exceptions` is `[]`.

**Fix:**
1. Block `count_date` posting for a closed/distant period unless the count is genuinely a period-end count; require an explicit `posting_period` and route late counts to the current period with a `PRIOR_PERIOD_ADJUSTMENT` exception.
2. Always post `adjustment_value_ngn` — a count that removes kg must remove value, and that value must land in COGS or a "stock write-off" P&L line.
3. Emit a `BOOKS_RESET` / `STOCK_WRITE_OFF` exception with kg and ₦ so the exception grid forces the reader to see it.
4. The "Closed to zero" note must show the write-off value and the posting date, not just the net kg.

---

### C3 · HIGH — Two different COGS; gross profit is understated by ~₦40.3 M

- **P&L COGS (what is shown):** ₦757,772,549.51 — a *global* split of raw AVCO + conversion − waste NRV by the period dispatch/clean share **(0.8937)**.
- **Costing engine `totalCogs`:** ₦717,473,483.39 — the sum of **per-product** `dispatchedKg × cleanUnitCost`.
- The gap is ₦40,299,066.11. The per-product share is wrong for GR-II: **dispatched 58,616 kg exceeds generated 54,845 kg** (share **1.0688**) because opening clean stock is not in the denominator base; GR-I's share is 0.8219.
- Using the engine's own per-product COGS, **gross profit is ₦112.5 M (13.6 %)** — not ₦72.2 M (8.7 %) shown on the KPI card.
- Both numbers are on the same page: the ledger's `Unit Cost` column and the statement's `Total COGS` cannot both be right, and the page never compares them.

**Fix:** pick one method. If per-product AVCO is the standard, the statement must consume `costing.totalCogsNgn` and the split rows must be derived from the same per-product cost, not from a global share. Delete the `void cogsRaw;` dead variable at `valuation-engine.ts:407` — it is the fossil of the abandoned attempt to use the engine figure.

---

### C4 · HIGH — The monthly chart does not reconcile to the statement

Summing the 12 monthly rows versus the period totals:

| | Monthly Σ | Statement | Δ |
|---|---:|---:|---:|
| Revenue | 829,414,943.41 | 830,006,053.41 | **591,110.00** |
| COGS | 717,473,483.40 | 757,772,549.51 | **40,299,066.11** |

- Monthly revenue is **PO-only** (`'0'::text AS waste` is a literal zero in the SQL at `valuation-engine.ts:340`) — waste sales of ₦591,110 never appear in any month.
- Monthly COGS = monthly dispatched kg × (period COGS ÷ period dispatched kg), so it inherits C3's per-product figure while the statement uses the global split.
- The result is **GP that swings absurdly by month**: July 2026 shows revenue ₦0 against COGS ₦191,478,310 → **−₦191.5 M**, while January 2026 shows **+₦416 M**. A Director reading the trend line sees a business that goes from spectacular to catastrophic, when in fact it is a bucketing artefact (revenue on PO date, COGS on dispatch date).

**Fix:** allocate COGS monthly on the *same basis* as revenue (or use a ratio that closes to the period total by construction), include waste sales in monthly revenue, and add a visible "Σ months = period total" tie-out row under the chart.

---

### C5 · HIGH — Nothing lands where it was booked: revenue on PO date, COGS on dispatch date

The two series in the trend chart use different event dates. POs are recognised on `po_date`; COGS is recognised on `dispatch_date`. Combined with C1 (4 POs with no dispatch) this produces the January +₦416 M / July −₦191 M pattern. Any ratio derived from these two series (gross margin by month, monthly GP %) is meaningless.

---

### C6 · MEDIUM — The EV "residual" jewel can never show a variance

`valuation-engine.ts` computes:

```
residual = totalAssets − totalLiabilities − EV
```

where `EV` is *defined* as `totalAssets − totalLiabilities`. The residual is **identically zero by construction**. The "Asset-Backed Bridge Control — Balanced · Residual ₦0.00" ribbon card and the "Bridge balanced · residual ₦0.00" pill on the hero are therefore **tautologies presented as controls**. A genuine control would compare EV against an independently sourced figure (e.g. a trial balance, or last period's EV + profit − dividends ± revaluation). As built, the green tick cannot turn red under any data condition.

**Fix:** either relabel the card as a *derivation check* ("EV recomputed from the 8 ledgers — internal arithmetic reconciles"), or replace the residual with a real cross-check: EV(balance sheet) − EV(prior period) − net profit − contributions + withdrawals, which should be zero and will not be.

---

### C7 · MEDIUM — Negative waste opening stock of −21,325 kg with no exception raised

- Waste opening balances: GR-I `GRADE_2_SPECIAL` −374 kg; GR-II `GRADE_2_SPECIAL` −6,287, `POWDER` −6,238, `STONE_GUM` −1,280, `UNSEEN_LOSS` −14,015 kg. Total **−21,325 kg** of "by-product" opening stock that cannot physically exist.
- The inventory engine has `NEGATIVE_WASTE` exceptions that fire on **closing**, and it fires none here because the 31 Oct reset drove every closing to zero. The negative **opening** is never flagged — yet it is the thing that makes the season's mass balance close.

**Fix:** add an `OPENING_NEGATIVE` exception on any opening bucket < 0, and stop the ledger's `Carrying Value` column showing ₦1,000–1,500/kg against a negative kg that renders as `−27,332.900` with no sign treatment or red state.

---

### C8 · MEDIUM — The closed season does not render at all

Selecting **Main Season 2025/26 → 2025** or any period where an active bank account lacks a closing balance on or before the reporting date throws `DataUnavailableException('BANK')` and the **entire dashboard** is replaced by `<FinancialFailSafe />`.

- A single missing weekly balance on one account takes out all 12 sections, including the income statement and the exception grid, which do not depend on bank data.
- `getControlCenterDataResilient` retries twice (400 ms, transient only) — it does not degrade per section.

**Fix:** make the loaders return `{ value, gap }` per section so a missing bank balance blanks the *Cash* card and *Liquidity* section with a "no closing balance ≤ 31 Oct 2025 for JAIZ BANK" note, and leaves the rest of the page intact. Reserve the full fail-safe for a genuinely unavailable database.

---

### C9 · MEDIUM — "Paid after period" counts a withdrawn/written-off payable as settled

The payables section treats any `WITHDRAWN` or `WRITTEN_OFF` settlement row as money paid. The **"Unpaid today (₦55.00 M)"** chip is therefore overstated by whatever was written off rather than paid. `PAID_AFTER_PERIOD` should require a settlement with an actual payment record.

---

### C10 · MEDIUM — Closing FX is stale (18 April 2026) and presented as the period's closing rate

- Ribbon: **₦1387.00 / USD**, sub-line `fx_rates effective 2026-04-18`.
- The period closed **31 October 2026** — the "closing" rate is six months old, and it is used to revalue USD receivables (₦73.4 M at 1387) and USD bank balances.
- The period-average rate (1392.4208) is used for revenue. So the same USD balance is valued at two rates in the same statement.

**Fix:** show the rate date as part of the headline ("₦1,387 · set 18 Apr 2026 · 196 days before period end") and raise a `STALE_CLOSING_FX` exception when the effective date is more than, say, 14 days before the reporting date.

---

### C11 · LOW/MEDIUM — Cash card is built from inconsistently dated statements

The Treasury table lists balances dated 2025-04-05 (JAIZ), 2025-12-06 (ZENITH), 2026-01-27 (First Bank USD), 2026-06-11 (FIRST BANK) alongside a Summit Bank balance of ₦274 M dated **2026-12-14** (six weeks *after* the reporting date). The cash total ₦29.45 M on the balance sheet excludes Summit's ₦274 M (correct — it is after the reporting date) but the table renders both without distinguishing "as at reporting date" from "latest available". A reader cannot tell which rows are in the ₦29.45 M.

**Fix:** split the table into "Balances at 31 Oct 2026" and "Statements after the reporting date (not in the balance sheet)", and show the age of each balance in days, flagging anything > 60 days as stale.

---

### C12 · MEDIUM — Inventories ₦0 with `0 kg` is presented as a success state

The Balance Sheet KPI card shows **₦0.00** in normal (not alarming) type with a reassuring footnote. Combined with C2, a Director reading only the top row of the page concludes stock is zero, recorded, and fine. There is no red state, no "written off" flag, and the `InventoryComposition` column chart says **"No inventory carrying value to display."** — an empty-well treatment that reads as *nothing to see* rather than *₦189.8 M removed*.

---

### C13 · LOW — Investments line does not tie to its source table

The EV bridge shows **Investments ₦48,545,000.00** via `investments.current_value @ closing FX`, while a direct read of the `investments` table returns one active row summing to **₦35,000** — a three-orders-of-magnitude gap on its face. This is very likely a currency/FX-basis question (USD-denominated row translated at 1387), but the bridge does not show the source currency or the rate, so the reader cannot reconcile it. Show `USD x,xxx @ ₦1,387` inline.

---

### C14 · LOW — Supplier credit shows a 100 % bar against an over-delivered supplier

`Alh Bulama` shows `CREDIT APPLIED 100%` (orange bar) with `NET POSITION ₦−27,026,332.50 · Over-delivered`. The "100 %" is clamped at the top of the bar but the net position is negative — the progress bar saturates at the wrong end and communicates "fully applied" while ₦27 M is over-delivered. Use a signed bar or a red "over-delivered" track.

---

## 2. DESIGN — findings

The visual system is the strongest part of this dashboard, so this section is mostly polish; two items are structural.

### D1 · HIGH — The print layout is broken

A 9-page A4 export of the live page shows:

- **Page 1 is almost entirely blank** after the 4 ribbon cards — the Physical Movement Chain, Balance Sheet, and everything else are forced to page 2. Every section after the ribbon lands on a fresh page, producing **9 pages for content that fits in ~4**.
- The page header prints as *"CFO Financial Control Center — Main Season 2025/26"* at the top of **every** page (fine), but the brand line above it repeats on each page as a duplicate `<h2>` (`print:` variant at `page.tsx:69` renders the title twice with the on-screen `<h2>` at the same time — visible on page 1 as "PLUCK AGRO ALLIED LIMITED / CFO Financial Control Center" then again "CFO Financial Control Center").
- The `.cfo-print-only` statement header never appears — `display:none` in the component layer and the `@media print` override at `globals.css:464` does not flip it to `block` for these cards, so the printed report has no company letterhead/masthead block except the browser title.
- Section headings are **not** kept with their tables (`print-avoid-break` is not applied to the `SectionHeading`), so headings sit at the foot of one page with their table on the next (visible on page 2: "Balance Sheet Snapshot" header, table overleaf).
- Links print with their full URL inline (`.cfo-print-only` aside, `globals.css:533` adds `href` after links) — the printed statement is littered with `pluck-erp.vercel.app/...` strings.
- `Period OPEN` jewel and the Period Filter bar correctly hide, but the **topbar (search / USD-NGN / Sign out / Print)** showing on page 1 suggests `[data-cfo-print="hide"]` is not covering the app shell.

**Fix:** scope `print:hidden` to the app shell topbar/sidebar; remove the duplicate print `<h2>`; apply `break-inside: avoid` to `.cfo-card` and `SectionHeading`; switch `.cfo-print-only` to `display:block` under `@media print`; suppress link URLs except in the exceptions grid; and set `break-before: page` only on the four statement-level cards.

### D2 · MEDIUM — 1024 px viewport overflows horizontally

At **1024 px** `documentElement.scrollWidth = 1028 > clientWidth 1024`. The 5-card Performance row and the 6-card Balance Sheet row do not reflow — the 6-column BS grid stays 6-up and clips. At 768 px and 390 px it is clean (cards stack correctly), so the breakpoint logic is off by one step: the BS grid should drop to 3-up below ~1200 px and 2-up below ~768 px.

### D3 · MEDIUM — Raw database identifiers are shown to the CFO

The ribbon's Closing FX sub-line reads **`fx_rates effective 2026-04-18`**. The EV bridge prints a mono `source` string under **every** line: `fixed_assets.net_book_value_ngn`, `stock_purchases · daily_cleaning_logs · waste_sales (IAS 2)`, `supplier_advances · stock_purchases (prepaid)`, `bank_closing_balances (latest weekly) @ closing FX`, `purchase_orders · customer_payments (approved)`, `corporate_payables · payable_settlements`. The movement chain's subtitle reads `stock_purchases → daily_cleaning_logs → dispatches / waste_sales`.

These strings are useful to an engineer and noise to an executive; on a printed board pack they read as unfinished. **Fix:** move source strings into a `title` tooltip / "source" disclosure, and use human labels ("Fixed asset register", "Stock ledger → Cleaning log → Dispatch register") as the visible text.

### D4 · MEDIUM — The "hero" is the least important number on the page

The largest, darkest, most prominent element on the page is the **Asset-Backed Enterprise Value (₦625,287,343.76)** card — a derived number that (a) is mechanical (Assets − Payables) and (b) has a tautological control (C6). Meanwhile **Net Profit**, **Gross Margin**, and the **₦40 M discrepancy between the two COGS** are small KPI cards half a screen above. The visual hierarchy elevates a figleaf over the numbers a Director is accountable for.

**Fix:** promote the P&L headline (Revenue · Gross Profit · Net Profit) to the hero band; demote EV to a secondary card; and give the bridge *collapsed by default* behind "Show the 8 components".

### D5 · LOW — The donut appears three times

Inventory composition is rendered as a donut in three places (KPI sub-panel, the composition card, and the EV bridge context). It is also **empty** — "No inventory carrying value to display." One instance (the composition card) is enough; the other two are dead chrome.

### D6 · LOW — "Period OPEN" is a hard-coded jewel

`page.tsx:81` renders `<span className="jewel jewel-info jewel-dot">Period OPEN</span>` unconditionally. MAIN_SEASON 2026 closed on 31 Oct 2026; today is 16 Dec 2026. The badge is **factually wrong** and it appears at the top of the page, in the app topbar, and on the printed report. There is a `periodStatus` field in the backend that is never consulted.

### D7 · LOW — Layout fragility in the movement chain

Row 2 of the Physical Movement Chain (3B Waste Generated → 4B Waste Sold → Control) is aligned to row 1 by empty spacer divs (`hidden flex-1 lg:block`), not by a grid. It works at 1440 but is one copy change from drifting; at 1024 the arrows (→) between nodes overlap the card edges. Use a single 4-column CSS grid with explicit row placement.

### D8 · LOW — Numbers rendered without signs/colour where they should carry them

- `wasteOpen −21,325.000` is shown in the ledger as plain `−27,332.900` in the same grey as positive numbers (D-negatives should be red and the row flagged).
- `Unaccounted 4,040.900 kg` is a control gap shown in neutral style; anything unaccounted should carry the warning tone used for `Waste 12.2%`.
- The `0.000` UNIT COST on `GR-II Special CLEAN` renders as `0.00` with no "cost basis missing" flag — a zero unit cost is a silent division-by-zero signal.

### D9 · LOW — Typography is good; tighten three things

The Plus Jakarta / JetBrains Mono pairing and `tabular-nums` everywhere are excellent and should be kept. Three polish items: the `KPI` footnote block mixes 3 different sizes (`0.6875 / 0.65 / 0.55 rem`) in one card and is hard to scan; the mono `source` strings wrap mid-identifier (`fx_rates effective 2026-\n04-18`); and the hero gradient (`#1d3218 → #314a27`) is the only dark surface on the page, which makes it look like a *selected* state rather than a hierarchy choice — either apply the dark treatment to the header band as well or lighten the hero to match.

---

## 3. UX — findings

### U1 · HIGH — 6,800 px of scroll, no summary, no "what changed"

The page is a single scroll of 12 sections. There is **no top-of-page summary** ("5 exceptions · inventory written off ₦189.8 M · revenue ₦787 M unmatched · closing FX 196 days stale"), no **delta vs prior period**, and no **anchor navigation**. The 4 ribbon cards are the only attempt at a summary and they are all *neutral-to-green* — nothing on screen says "read this page with suspicion". A Director who gives this page 30 seconds leaves with "Balanced, ₦58.7 M profit, ₦625 M EV".

**Fix:** a "Control summary" strip directly under the header: exception counts by severity, prior-period deltas for the 5 headline KPIs, and a "Read this first" callout listing the top 3 breaks with jump links.

### U2 · HIGH — Exceptions are raised but not actionable, and the worst breaks are not raised at all

- 4 of the 5 exceptions on screen are the **same code** (`DISPATCH_REVENUE_MISMATCH`) rendered as 4 identical cards — no grouping, no ordering by value, no summary ("4 POs, USD 565,500 / ₦787 M unmatched"). The grid is FIFO, not by impact.
- Each card's **"Open module →"** link goes to `/inventory/reconciliation`, `/logistics/dispatches` etc. with no query string — it does not open **the offending PO**, so the reader cannot act.
- The **three largest breaks (C2 books reset, C3 dual COGS, C4 monthly non-reconciliation) produce no exception at all** — the exception grid is silent on them while shouting about 4 POs.
- Empty state is a green card ("no exceptions") — that is the right tone, but the same green is used for "Balanced" so the page has one success colour for both "nothing wrong" and "control cannot fail".

**Fix:** group exceptions by code with a count and total ₦/kg; sort by value descending; deep-link each card to the specific record (`/logistics/dispatches?po=<id>`); and add exceptions for the three missing controls.

### U3 · HIGH — The failure mode is total, not partial

Covered in C8 — one missing bank balance takes all 12 sections out. From a UX standpoint: there is no "retry", no partial render, no "show what we have, flag the gap", and the fail-safe screen gives the user no way to change the season or report the missing account.

### U4 · MEDIUM — Season / year filter is a dead end on error

`PeriodFilterBar` uses `router.push` inside `useTransition`. If the selected period fails (as MAIN_SEASON 2025 does), the whole page becomes the fail-safe and the filter bar is not rendered — **the user cannot navigate back to a working period without editing the URL**. The filter bar must survive the fail-safe (render it above the boundary) or the fail-safe must include the season/year switchers.

### U5 · MEDIUM — No drill-down from KPI card to the number behind it

Every KPI card has a footnote but no link. "Paid after period", "Trade creditors ₦142.9 M", "Waste sold 4,547 kg" are all dead ends on a control page whose whole job is to let you chase a number to its ledger. The EV bridge is the only element with a source trail (albeit as raw SQL names, D3).

### U6 · MEDIUM — No period-over-period comparison anywhere

There is no prior-season column, no variance chips, no sparkline. `yearOptions` supports 2023 → current+1, so the data is there. For a "Control Centre" the absence of "vs last season" on every figure is the single biggest UX gap after the missing summary.

### U7 · LOW — The `Stock Ledger` expand drawer is desktop-only and undiscoverable

`ExpandableInventoryLedger` uses a `<button>` styled as a text link ("Click to expand source transactions") with a chevron on the left of the row; on mobile the tap target is the product name only. Add a clear "View ledger" affordance in the last column and a min-44 px tap target.

### U8 · LOW — Filter labels do not state the year boundary clearly

The season dropdown reads **"Main Season — 01 Nov (prev. year) – 31 Oct"** — "prev. year" is developer notation. Label it with the resolved range ("01 Nov 2025 – 31 Oct 2026") for the selected year, and show the resolved **reporting date** next to it (currently only in the footer).

### U9 · LOW — Charts have no accessible table fallback and no value labels

`FinancialCharts` renders recharts SVGs with a dark tooltip; there is no `<table>` fallback (screen-reader hostile), no data labels, and the monthly chart's y-axis goes to **−₦250 M** because of the July artefact (C4) — visually implying a loss that does not exist. Fix C4 and cap the axis.

### U10 · LOW — Print button placement and label

"Print Report" sits in the page body next to the filters, while a second "Print A4" lives in the topbar — two print buttons, different labels, same action. Keep one.

---

## 4. What is working well (keep it)

- **Design system:** the `cfo-*` token layer (`globals.css`) is coherent and disciplined; `tabular-nums` on every financial figure; `focus-visible` rings; `prefers-reduced-motion` handled; a real print stylesheet exists.
- **The EV bridge as an idea** — a step-by-step, running-total derivation with a tie-out pill — is exactly the right pattern for a Director's page. It just needs to be honest about being a derivation rather than a control (C6), and should not be the hero (D4).
- **The Physical Movement Chain** communicates mass balance in one glance better than any table could; fix the raw table names (D3) and the spacer-div alignment (D7) and it is a standout element.
- **`getControlCenterDataResilient`** with a transient-error retry is the right instinct — it needs to go further to per-section degradation (C8/U3).
- **Freshness-aware copy** (`inventoryClosingNote`, "settlement record as at …") shows the team is thinking about disclosure. The problem is what the copy chooses to disclose.

---

## 5. Prioritised fix list

| # | Sev | Area | Item | Est. |
|---|---|---|---|---|
| 1 | CRIT | Calc | **C2** — books reset: value the 31 Oct zero-counts (₦189.8 M), post the write-off to P&L, gate late counts, emit a `BOOKS_RESET` exception | L |
| 2 | CRIT | Calc | **C1** — recognise revenue on dispatch; stop booking ₦787 M of undispatched POs; flag unlinked dispatches | L |
| 3 | HIGH | Calc | **C3** — single COGS methodology; kill the global-share split (`void cogsRaw`) | M |
| 4 | HIGH | Calc | **C4/C5** — monthly buckets must reconcile to the statement and include waste; align revenue/COGS event dates | M |
| 5 | HIGH | Design | **D1** — fix the A4 print layout (9 pages → 4, no blank page, no duplicate title, letterhead, break-avoid) | M |
| 6 | HIGH | UX | **U1** — control summary strip + prior-period deltas + "read this first" | M |
| 7 | HIGH | UX | **U2** — group/sort exceptions by value, deep-link to the record, add the three missing controls | M |
| 8 | HIGH | Calc/UX | **C8/U3/U4** — per-section degradation; keep the period filter reachable when a period fails | M |
| 9 | MED | Calc | **C6** — replace the tautological residual with a real cross-check (or relabel) | S |
| 10 | MED | Calc | **C7** — `OPENING_NEGATIVE` exception; red-state negatives in the ledger | S |
| 11 | MED | Calc | **C10** — stale closing FX: surface the rate age, raise `STALE_CLOSING_FX` | S |
| 12 | MED | Calc | **C9** — "paid after period" must ignore WITHDRAWN/WRITTEN_OFF settlements | S |
| 13 | MED | Calc | **C11** — split treasury table into "at reporting date" vs "after", show balance age | S |
| 14 | MED | Design | **D2** — 1024 px overflow (6-up BS grid → 3-up below 1200 px) | S |
| 15 | MED | Design | **D3** — hide raw table identifiers behind tooltips; human labels | S |
| 16 | MED | Design | **D4** — P&L headline as hero; EV demoted, bridge collapsed by default | M |
| 17 | MED | UX | **U6** — prior-season comparison column / variance chips | M |
| 18 | LOW | Design | **D6** — drive "Period OPEN" from real period status, not hard-coded | S |
| 19 | LOW | Design | **D5/D7/D8/D9** — one donut; grid-align row 2; sign/colour negatives; type polish | S |
| 20 | LOW | UX | **U5/U7/U8/U9/U10** — KPI drill-throughs, drawer affordance, filter labels, chart table fallback, one print button | S |

---

## 6. Data caveats for whoever picks this up

- All live figures were read on **16 December 2026** from production (`mcztjbcyycflbgfmsyyy`, eu-west-1). The 31 Oct counts were posted **15 December 2026, 22:33–22:50**; if further resets or corrections are posted, the numbers in §1 will move.
- Period definitions: MAIN_SEASON = 01 Nov [y−1] → 01 Nov [y] exclusive (last day 31 Oct); FULL_YEAR = 01 Jan → 01 Jan.
- The 9-page print PDF and the viewport screenshots were produced from a local `next start` of `694e817` against production Postgres; the render time observed was **3.1–4.8 s** for the initial HTML (backend does the same engine work 2–3× because `getValuationPayload` and `control-center.ts` call `getInventoryPosition` / `getPeriodCosting` / receivables / payables / supplier positions independently — worth collapsing into one shared per-request load, which would also remove the need for `maxDuration = 30`).

---

## 7. Remediation status — first pass (16 December 2026)

The top of the prioritised list has been implemented on branch `main`. **Test suite: 278 passed / 6 skipped (was 276). `tsc --noEmit` clean. `next build` clean.**

### 7.1 The one correction to §1 that matters

**C1 was overstated, and the code now says so precisely.** The four "undispatched" POs (44,000 kg each for WILLY BENECKE and Norevo GmBH, 22,000 + 23,000 kg for NEXIRA — **133,000 kg / USD 565,500**) do have shipments: **7 unlinked dispatches carrying 133,575 kg** sit against those same customers in January, February and July 2026. The goods moved; the dispatches were captured without a `purchase_order_id`.

So the defect is a **linkage defect, not missing revenue**:

- the old message ("Revenue cannot be matched to COGS") was wrong — COGS *is* matched to the shipment;
- the engine now distinguishes the two cases: `DISPATCH_PO_UNLINKED` (MEDIUM, the tonnage exists — add the link) versus `DISPATCH_REVENUE_MISMATCH` (HIGH, nothing shipped);
- the match is done on **customer-wide tonnage**, not row-for-row, because 44,000 kg was shipped as 22,000 + 22,000, and NEXIRA's 45,000 kg as 22,000 + 23,000;
- it also flags that the dispatches were booked against a **different product** (`Plck-Prd-0001` vs the PO's `Plck-Prd-0002`) — a second correction is needed on the dispatch itself.

In season 2026 all four POs now classify as `DISPATCH_PO_UNLINKED`. The dashboard shows a **"Revenue support: every PO in the period has a shipment behind it"** banner naming the 133,000 kg to link.

### 7.2 What was fixed

| Ref | Item | What changed |
|---|---|---|
| **C2** | Books reset, ₦191.2 M written off with no expense | New `BOOKS_RESET` exception (CRITICAL): counts that move kg with `adjustment_value_ngn` NULL/0 are valued at the ledger's own unit cost and **charged below operating profit** as "Stock write-off — unvalued count resets". Season 2026: 27 postings, 64,150.1 kg, **₦191,159,531.70**. Flags the ones posted >7 days after the count date (23 of 27) as a back-dated reset. |
| **C3** | Two COGS | One methodology: statement COGS is now `costing.totalCogsNgn` (₦717,473,483.39). The raw/conversion/NRV split is allocated from the same per-product rows and **sums to the total to the kobo**. Removed the global `Decimal.min(1, share)` cap that clipped GR-II's >1.0 dispatch ratio and dropped the dead `void cogsRaw`. |
| **C4** | Monthly chart ≠ statement | Monthly revenue now includes waste sales; monthly COGS uses the same per-kg rate as the statement. **Σ months = period total: revenue Δ ₦0.00, COGS Δ ₦0.01.** |
| **C6** | Bridge residual tautology | The pill and ribbon now compare **EV against the bridge's own running total** (`bridgeGapNgn`, the only figure that can be non-zero), and say "Bridge recomputes to EV · variance ₦0.00" instead of "Balanced". `VALUATION_BRIDGE_VARIANCE` reports the gap. |
| **C7** | Negative openings silent | New `OPENING_NEGATIVE` exception (HIGH) — GR-I −1,842 kg, GR-II −27,820 kg now shown by product with the grade breakdown. |
| **C9** | Written-off payable counted as paid | A row that leaves the schedule because it was `WRITTEN_OFF`/`CANCELLED` no longer inflates "settled after period". |
| **C10** | Stale closing FX | New `STALE_CLOSING_FX` exception (WARNING) when the closing rate is >14 days older than the reporting date: *"set 2026-04-18 — 196 days before the 2026-10-31 reporting date"*. |
| **C-IS** | Income statement didn't add up | "Export Sales" printed `revenueNgn` alone (₦0.00) and did not reconcile to the revenue total below it. Now shows `exportRevenueNgn` (₦829,414,943.41) and the KPI footnote matches. |
| **D1** | 9-page print, blank page 1 | Removed the blanket `break-inside: avoid` from every card (kept only on short tiles); added `break-after: avoid` to headings; internal links no longer print their URL. **9 pages → 7, no blank first page.** |
| **D2** | 1024 px overflow | `min-w-0` on the movement-chain node; BS/Performance grids drop to 3-up below 2xl. **No horizontal scroll at 1024 / 768 / 390 px.** |
| **D3** | Raw table names on screen | Bridge lines now read "Fixed asset register", "Stock ledger (purchases → cleaning → waste)" etc.; the physical reference moved to the tooltip. Ribbon says "Rate effective 2026-04-18"; chain subtitle is in plain English. |
| **D6** | Hard-coded "Period OPEN" | Derived from the period bounds: now reads **"Period CLOSED · 45d ago"** for a season that ended 31 October. |

### 7.3 What changed on the page (season 2026, live)

| | Before | After |
|---|---:|---:|
| Gross profit | ₦72,233,503.90 (8.7 %) | **₦112,532,570.02 (13.6 %)** |
| Operating profit | ₦58,849,263.90 | **₦99,148,330.02** |
| Net profit | ₦58,664,263.90 | **−₦92,196,201.68** (after the ₦191.2 M write-off) |
| Exceptions | 5 (4 DANGER `DISPATCH_REVENUE_MISMATCH`) | **9** — 1 CRITICAL `BOOKS_RESET`, 4 `DISPATCH_PO_UNLINKED`, 2 `OPENING_NEGATIVE`, 1 `STALE_CLOSING_FX`, 1 `WORKING_CAPITAL_SHORTFALL` |

Net profit turning negative is the point of the C2 fix: the business cannot show a ₦58.7 M profit while ₦191.2 M of inventory has left the balance sheet without an expense. Either the write-off is real (and the loss is what the page now shows) or the count was wrong and should be reversed — the dashboard now forces that choice instead of hiding it.

### 7.4 Still open (from §5)

Items **4 (partly — timing), 5 (partly), 6–8, 10 (partly), 11–20** remain: the control-summary strip, exception grouping/deep-links, per-section degradation instead of the whole-page fail-safe, the season filter surviving a failed period, prior-period comparison, KPI drill-throughs, the duplicated donut, and the remaining typographic polish. Two known remainders inside the fixed items: the monthly series still lands revenue on the PO date and COGS on the dispatch date (a timing artefact, now captioned), and the closing FX age is surfaced but the rate itself is still stale.

---

## 8. Second pass — the write-off posted, the dispatches linked, the page hardened (16 December 2026)

Commit `9ff3d03`. Three follow-ups: finish the C2 remediation by posting the write-off as a real entry, close the C1 linkage defect properly, and pick up the remaining §5 UX items (U1, C8/U3/U4, U6).

### 8.1 The write-off is now a posted article of account, not a computed exception

§7 valued the 27 unvalued counts at ₦191,159,531.70 and put it on the P&L as a computed line. This pass posts it:

| What | Where | Value |
|---|---|---|
| New cost bucket | `CostBucket.STOCK_WRITE_OFF` (migration `0009`) | — |
| New category | `Stock Write-off — Count Reset` | — |
| Expense | `WO-2026-0001`, APPROVED, dated 2026-10-31 | **₦191,159,531.70** |
| Valued rows | 27 `stock_reconciliations` now carry a signed `adjustment_value_ngn` | Σ = −₦191,159,531.70 (ties to the expense to the kobo) |
| Audit | 27 `VALUATION_POSTED` + 1 `CREATE_WRITE_OFF` | 28 rows |

**The engine can no longer double-count.** `getPeriodCosting` reads the posted `STOCK_WRITE_OFF` expense first and only computes a residual from counts whose value is still `NULL`. The P&L line is the posted expense; `unpostedWriteOffNgn` survives as a control total and is zero. `BOOKS_RESET` therefore clears when the expense exists — it fires again the moment an unvalued reset is posted without one.

Two data notes from the run:

- One row, `REC-261031-CLOSE-21` (GR-II Special clean, 5,008 kg), values at **₦0.00** because that product has no clean production in the season and so carries a zero clean unit cost. The engine now treats an explicit `0.00` as a valuation, not a gap — only `NULL` is an unvalued row. That is correct accounting (the stock was already carried at zero) but it means the write-off is ₦0 out of a nominal 5,008 kg; worth revisiting only if that product is expected to carry cost.
- The 7 `REC-ADJ-119-*` waste rows (net 0 kg, gross 20,406 kg between grades, no count date, posted 2025-08-31) are grade reclassifications, not a write-off. `BOOKS_RESET` now requires a **net loss** (`unpostedWriteOffNgn > 0`) — the earlier version raised "₦0.00 of inventory left the balance sheet" as a CRITICAL break on the 2024/25 season.

Headline unchanged from §7.3, as it should be — this is a presentation/ledger-quality fix, not a re-measure: revenue ₦830,006,053.41 · COGS ₦717,473,483.39 · GP ₦112,532,570.02 · operating ₦99,148,330.02 · write-off ₦191,159,531.70 · **net −₦92,196,201.68** · EV ₦625,287,343.76, bridge ties.

The management report (`reports/management` and its print page) now carries the same write-off line below operating profit, so its net profit agrees with the Control Center instead of disagreeing by ₦191.2 M.

### 8.2 Six dispatches linked to their POs; the seventh left alone on purpose

| Dispatch | PO | kg | Customer | Fulfilment after |
|---|---|---|---|---|
| Plck-Log-331-674 + Plck-Log-535-552 | `7713/000` | 2 × 22,000 | WILLY BENECKE | UNFULFILLED → **FULFILLED** |
| Plck-Log-826-762 + Plck-Log-623-248 | `26-12897/0` | 2 × 22,000 | Norevo GmBH | UNFULFILLED → **FULFILLED** |
| Plck-Log-598-402 | `CFL261135` | 22,000 | NEXIRA | UNFULFILLED → **FULFILLED** |
| Plck-Log-855-676 | `CFL261135-` |23,000 | NEXIRA | UNFULFILLED → **FULFILLED** |

Season 2026 now has **8 of 9 dispatches linked**; every one of its six approved POs reads FULFILLED. Two POs (`2026-001` 9,496 kg, `2026-002` 25,545 kg) had been linked to their dispatches on 15 Dec but their `fulfillment_status` was never recomputed — the link script now derives fulfilment from the actual dispatch sum and corrects any PO that disagrees.

**The seventh dispatch, `Plck-Log-474-607` (575 kg, Local Markets, 2026-05-04), is deliberately not linked.** Local Markets has one PO — `0001`, dated **2025-08-14**, for 4,308 kg. That is a prior-season order 7.5× the tonnage; linking it would invent evidence. It stays unlinked and raises no exception (it falls outside the customer-wide tonnage test).

Two deliberate design calls, both recorded in the audit row:

- **Product is not required to match.** Every PO in the season carries the default product master `Plck-Prd-0002` even where the shipment was `Plck-Prd-0001` — a master-data default, not a shipment defect. A product test in the repair path would have rejected all six correct links. `linkDispatchToPoAction` requires the PO APPROVED/COMPLETED **and the customer to match**, checks the 2 % over-shipment tolerance, and records `productMismatch` in the audit entry. It is Director/CFO only and demands a written reason.
- The mismatch is still surfaced to the reader through the existing `DISPATCH_PO_UNLINKED` exception text, and the fix belongs on the PO master data (15 of 16 POs on one product), not on the dispatches.

**Exceptions fell 10 → 4** as a result: the four `DISPATCH_PO_UNLINKED` and two `DISPATCH_REVENUE_MISMATCH` cleared (the latter because both POs already had their dispatch linked — the engine was right; the POs' fulfilment flag was the stale part). Remaining: `OPENING_NEGATIVE` ×2 (HIGH), `WORKING_CAPITAL_SHORTFALL` (MEDIUM), `STALE_CLOSING_FX` (MEDIUM).

The repair is a real path, not only a script: `linkDispatchToPoAction` + an inline **Link PO** control on the Dispatches page, offered only for rows with no PO and only with POs for the *same customer*; the reason is written to `audit_logs`.

### 8.3 The §5 UX items

**U1 — control-summary strip** (`ControlSummaryStrip.tsx`, directly under the ribbon). A verdict bar (exceptions by severity: "4 open exceptions — 2 critical"), the worst three exceptions as cards with record deep-links, and prior-period delta chips on the five headline figures (revenue, gross, operating, net, EV) with the direction, the absolute move and the % change. Percentage change is suppressed against a zero or negative base (prints the direction and absolute move instead of ±∞ %). If the prior period cannot be read the chip says "not comparable" and the reason is printed under the strip.

> Season 2026 vs 2024/25: revenue −₦785.8 M (−48.6 %), net −₦520.5 M. That is a real difference in the data (2024/25 booked USD 1,016,601 of POs at avg FX 1,527; 2026 booked USD 595,664 at 1,376) — the chips are not comparing mismatched exposure.

**C8 / U3 / U4 — per-section fail-safe.** `getControlCenterData` no longer awaits every engine in one `Promise.all`; each settles independently (`settle()`), a failed section is recorded as a `SectionGap` (section, plain-English label, source engine, scrubbed reason — never a driver message) and is substituted with a **safe empty value**, never a plausible number. The page renders a degraded card for that section and a "Partially loaded" banner naming the gaps; every other section is live. Implemented for chain, ledger, receivables, suppliers, payables and banks, with the valuation-dependent sections (balance sheet, P&L strip, bridge, IAS 2 statement) guarded as a group.

The concrete payoff: **MAIN_SEASON 2024/25 used to render nothing at all** — one bank account (`JAIZ BANK`) has no closing balance before 2025-10-31, and the valuation engine threw `DataUnavailableException`, taking all twelve sections down. `getValuationPayload` gained `onMissingBankBalance: 'throw' | 'exclude'`; the Control Center passes `'exclude'`, which leaves that account out of cash and raises a named **`BANK_BALANCE_MISSING`** exception ("1 active bank account(s) have no statement closing on or before 2025-10-31: JAIZ BANK (NGN). They are excluded from the cash balance — cash is understated, not complete."). 2024/25 now renders in full with 13 exceptions and the cash figure correctly understated rather than the page dead. The default remains `'throw'` so every other caller keeps the strict behaviour.

The period filter survives the fail-safe (it renders above the boundary), and the fail-safe now states the real reason: `runQuery` passes through the application's own `DataUnavailableException` message (whitelisted to a safe character set; a driver-authored message is still refused — covered by a new test). Choosing a period with no FX rate now reads *"No USD/NGN rate is effective on or before 2024-10-31. Record a rate in the FX registry…"* instead of *"contact an administrator"*.

**Exception routing (the §5 item 7 remainder).** Exceptions are sorted worst-first (`DANGER` before `WARNING` before `INFO`, then by raw severity) instead of FIFO in engine order — the ₦191 M books reset had been sitting below a decimal advisory. `exceptionHref` now deep-links to the record: PO-level dispatch exceptions → `/sales/purchase-orders?po=<id>`, dispatch-level → `/logistics/dispatches?dispatch=<id>`, reconciliation → `/inventory/reconciliation?ref=<ref>`. The three target pages honour the param and pin the offending row to the top with a banner. (Route order fixed: the generic `/DISPATCH/` rule matched `DISPATCH_REVENUE_MISMATCH` first and would have sent a PO id to the dispatch list.)

### 8.4 Still open

Left from §5: **D4** (P&L headline as hero — the EV card is still the hero), **U5** (KPI drill-throughs beyond the exception cards), **U7** (ledger drawer affordance), **U8** (filter labels — still "01 Nov (prev. year)"), **U9** (chart table fallback / value labels), **U10**, **D5/D7/D8/D9** (one donut; typographic polish), **C11** (treasury table split at reporting date), **C13** (investments tie-out). Data-side, unchanged: closing FX is still the 18 Apr rate (196 d stale), 15 of 16 POs still carry the default product master, and `Plck-Log-474-607` is still unlinked by design. Also noted this pass: the seven `REC-ADJ-119-*` rows carry no `count_date` and no value (they nets to zero, so they no longer raise an exception, but the rows themselves are untidy).

---

## 9. Third pass — the P&L is the hero; the page stops implying what it cannot tie (16 December 2026)

Commit `d3f6c94`. The remaining §5 items: **D4, D5, D7, D8, D9, U5, U7, U8, U9, U10, C11, C13**, plus the PO product master. The stale closing FX was **disclosed, not revalued** — on instruction, the FX registry was left on ₦1,387 (18 Apr 2026) so no balance moved.

### 9.1 D4 — the hierarchy is back the right way up

The largest, darkest, most prominent element on a Director's control page was **Asset-Backed Enterprise Value** — an identity (Assets − Payables) whose only control was tautological — while Revenue, Gross Profit and Net Profit were small cards half a screen above it.

A new **P&L hero band** (`PnlHeroBand.tsx`) is now the single dark surface on the page:

| | Net Export Revenue | Cost of Sales | Gross Profit | Net Profit |
|---|---:|---:|---:|---:|
| 2026 | ₦830.01 M | ₦717.47 M | ₦112.53 M | −₦92.20 M |
| margin | — | 86.4 % of revenue | 13.6 % | −11.1 % |
| vs 2024/25 | −₦785.8 M (48.6 %) | −₦460.0 M (39.1 %) | −₦325.8 M (74.3 %) | −₦520.5 M (121.5 %) |

Each column carries the interim arithmetic (export + waste; raw + conversion − waste NRV; after opex, the ₦191.2 M write-off and ₦185,000 of director draws) and its prior-period move. The COGS move is coloured as a cost (down = green, up = red) — the arrow keeps its direction, the colour flips.

**EV is demoted** to a secondary card and **collapsed by default** behind *"Show the 8 components"*. It is still always printed, so a board pack keeps the derivation. The five duplicate delta chips from §8 were removed — the hero carries all six moves (including operating profit and EV, in its footer line).

### 9.2 C11 — the treasury table no longer mixes dates

The table was one list of statements dated **2025-04-05 → 2026-12-14** with nothing to say which rows were in the ₦ cash figure. Now split:

- **At the reporting date — included in the cash figure.** Six accounts: FIRST BANK ₦4.24 M (142 d stale), JAIZ ₦89,780 (574 d), TAJ ₦202,838 (59 d), TAJ OPS ₦15.17 M (60 d), First Bank USD $430.78 (277 d), ZENITH USD $38.00 (329 d) → **cash ₦20,360,667.88**. Every balance is aged in days; >60 d is flagged **STALE**.
- **Statements after the reporting date — NOT in the balance sheet.** Summit Bank ₦274.0 M (14 Dec), ZENITH ₦528,683 (19 Nov), First Bank USD $1,957.62 (13 Nov) → **₦277,257,946.43**. Previously invisible as a separate class; now named and excluded.
- The balance-sheet cash total sums only the first group (it already did at the engine level — the table implied otherwise).

### 9.3 C13 — the investments line ties to its source

The bridge showed **₦48,545,000.00** against an `investments` table summing to **₦35,000** with no way to reconcile. The line now carries its evidence, expanded with the bridge:

> **Dangote Shares — USD 35,000.00 @ ₦1,387.00/USD = ₦48,545,000.00**

Ties to the kobo. It is a USD holding translated at closing FX; the gap was a currency basis, and the bridge now says so.

### 9.4 D5 / D7 / D8 / D9 — the polish pass

- **D5** — the inventory donut appeared three times (KPI panel, charts row, supplier card), two of them empty. **One** remains, beside the monthly trend, and its empty state now explains itself: *"Inventory is nil because ₦191,159,531.70 was written off in the count reset of 31 Oct"* rather than "No inventory carrying value to display".
- **D7** — the movement chain's row 2 was aligned with empty spacer divs. Both rows now share the same column template, so **3B sits exactly under 3A**. (A single 7-column grid with auto-placement was tried first and collapsed in the browser — interleaved rows need two grids over one template.)
- **D8** — unaccounted loss carries the warning tone, not neutral grey; a negative figure is red; a **zero unit cost** is flagged ⚠ with *"no cost basis"* instead of printing a quiet `0.00`.
- **D9** — the KPI footnote block is one type scale; the full-precision figure under the hero value is 10.5 px.

### 9.5 U5 / U7 / U8 / U9 / U10

| Ref | What changed |
|---|---|
| **U5** | Every KPI card links to the ledger behind it: balance-sheet cards → treasury liquidity, customer payments, stock reconciliation, payables, fixed assets, supplier advances; P&L supporting cards → expenses, the IAS 2 statement, reconciliation. |
| **U7** | The ledger expand is a **44 px "View ledger"** bordered control in the last column, not an 11 px text link. |
| **U8** | The season filter reads the real range — **"Main Season — 01 Nov 2025 – 31 Oct 2026"** — with the resolved **reporting date** shown beside the year selector. |
| **U9** | Both charts offer **"View … as a table"** (accessible `<table>` fallback). The monthly line chart's y-axis is anchored to the largest revenue/COGS month — the July timing artefact can no longer drive the scale to −₦250 M; the dip is capped at 35 % of peak and still visible. |
| **U10** | The duplicate **"Print A4"** in the app topbar is gone. One print control, in the period filter. |

### 9.6 PO product master corrected (data)

`scripts/fix-po-product-master.ts` sets `purchase_orders.product_id` from the linked dispatches, where **every** dispatch agrees and disagrees with the PO:

`7556-000`, `7579-000`, `7633`, `7713/000`, `26-12897/0`, `CFL261135` → **GR-I (`Plck-Prd-0001`)**. Six POs corrected, six audit rows (`UPDATE_PO_PRODUCT`). Nothing financial moved — revenue is the approved PO total, COGS is dispatched KG at clean unit cost, and neither reads `purchase_orders.product_id`. What changed is that the PO screen, the approval queue and the printed PO stop naming the wrong commodity. The one PO whose dispatches disagree (`CFL261135-`, GR-II shipped) was left alone.

### 9.7 Stale closing FX — disclosed, not revalued

On instruction, **no FX rate was inserted**. The registry stays on ₦1,387 (effective 18 Apr 2026). The staleness is now stated where it is read:

- Ribbon card: **"Rate effective 2026-04-18 · 196 days before the reporting date"** + *"Stale — USD balances are revalued at this rate. Record a later rate in the FX registry to revalue at the period end."*
- `STALE_CLOSING_FX` exception (WARNING) unchanged since §7.

### 9.8 Verified

`tsc --noEmit` clean · **291 tests pass** (38 files, 6 skipped) · `next build` clean · Vercel deploy of `d3f6c94` succeeded, `/api/health/db` 200 · live probe at 1440 px: season 2026 renders, **0 page errors**, hero band + collapsed bridge + one donut + split treasury + ledger affordance; **season 2025** still renders in full (13 exceptions); a no-FX period (2024) still fails safe with the curated reason. Print: **7–8 A4 pages, no blank first page**, hero band and bridge present.

### 9.9 Still open (none from §5)

Every item in the §5 prioritised list is now addressed. Remaining, not in that list: the closing FX rate itself is still stale (a data decision left with the owner); the seven `REC-ADJ-119-*` reconciliation rows carry no count date; and the July monthly timing artefact (revenue on PO date, COGS on dispatch date) is captioned but not eliminated — it would need a period-allocation policy decision, not a code change.

---

## 10. The regression C11 introduced, and the fix (`e03e1e3`)

Reported from a screenshot of `/dashboard/executive`: **"Book net assets: Unavailable"**, **"Cash & equivalents: Unavailable"**, and the rose alert *"Bank evidence incomplete or outside the reporting date"*.

### 10.1 What was wrong

The C11 treasury split (§9) rewrote the bank query to return the **latest statement overall** so post-date balances could be shown. It dropped the `x.week_ending <= $1::date` predicate in the same edit. With the reporting date at 2026-10-31, **five of nine active accounts** then carried a `weekEnding` after that date:

| Account | Statement now returned | Date |
|---|---|---|
| Summit Bank | ₦274,014,044.55 | 2026-12-14 |
| ZENITH BANK | ₦528,682.94 | 2026-11-19 |
| TAJ BANK | ₦260,347.62 | 2026-12-16 |
| TAJ BANK (OPS) | ₦15,694.65 | 2026-12-16 |
| First Bank USD | $1,957.62 | 2026-11-13 |

`hasIncompleteBankEvidence` is `banks.length === 0 || banks.some(b => !b.weekEnding || b.weekEnding > reportingDate)`. A future-dated *at-date balance* is exactly what it is meant to catch, so it fired — and `page.tsx` withheld Book net assets, Cash & equivalents, Total assets and the valuation tie-out.

**The second, quieter half:** because the query returned only the latest row per account, those five accounts lost their at-date snapshot entirely. Cash would have read **₦4,983,471.31** instead of **₦29,452,898.76** — understated by **₦24,469,427.45**. Relaxing the guard would have shipped a wrong number, not fixed the page.

### 10.2 The fix

`hasIncompleteBankEvidence` is **unchanged** — the guard was right. The query now returns **both facts per account**, via two lateral subqueries:

- `cb` — latest statement with `week_ending <= reportingDate` → drives `weekEnding`, `closingBalance`, `closingNgn`, and the balance-sheet cash total;
- `lb` — latest statement overall → drives `latestWeekEnding`, `latestClosingBalance`, `latestClosingNgn` and the "statements after the reporting date" split, only when it post-dates the reporting date.

The DTO's `afterReporting` boolean was replaced by `hasLaterStatement`; the treasury table renders each account **once** under *At the reporting date* (with a `later stmt ↓` chip) and the later statements as a **separate, flagged block, excluded from cash**. `stale` once again means "the at-date balance is more than 60 days old".

### 10.3 Verified

`tsc --noEmit` clean · **292 tests pass** (38 files, 6 skipped; one new regression test in `tests/executive-accounting.test.ts`) · `next build` clean.

| Check | Result |
|---|---|
| `/dashboard/executive` 2026 | 200, **0 page errors**, alert **gone**, **0** "Unavailable" |
| Book net assets | **₦625,287,343.76** |
| Cash & equivalents | **₦29,452,898.76** — ties to the EV bridge, residual ₦0.00 |
| Control Center treasury | cash per balance sheet **₦29,452,898.76**; 9 at-date accounts; **5** later statements flagged, **₦277,533,988.70**, excluded |
| Season 2025 | still withholds **correctly** — three accounts genuinely have no statement ≤ 2025-10-31 (13 exceptions, 12 critical) |
| Season 2024 | fail-safe with the curated reason, as before |

Commit **`e03e1e3`** pushed; both Vercel checks success; `/api/health/db` 200.

> Note: an earlier working figure of ₦277,257,946.43 for the after-reporting block was mis-recorded; independent arithmetic gives ₦274,818,769.76 NGN + $1,957.62 @ ₦1,387 = **₦277,533,988.70**.
