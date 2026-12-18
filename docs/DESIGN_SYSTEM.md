# Pluck Agro ERP — Institutional Design System

**Status:** foundation, shell and shared primitives shipped (`c818827`). Module-specific
page work is tracked at the bottom.
**Live:** https://pluck-erp.vercel.app

This document is the contract. If a screen disagrees with it, the screen is wrong.

---

## 1. Type pairing

| Role | Face | Where |
|---|---|---|
| UI, headings, prose | **Plus Jakarta Sans** (`--font-jakarta`) | everything textual |
| Figures, weights, FX, reference codes | **JetBrains Mono** (`--font-jetbrains`) | money, KG/MT, %, FX, `STCK-*` / `INV-*` / `PLC-*` / `LOG-*` / `INST-*` |

Both are loaded by `next/font/google` in `src/app/layout.tsx` and **self-hosted at build
time** — no runtime request to Google, no flash of fallback type, works behind a firewall.

Rules:

* Money, quantities, percentages and document codes carry `.num` (mono + `tabular-nums
  lining-nums`) so digits align to the kobo down a column.
* Headings use `tracking-[-0.02em]`; body copy never goes below `11px`, and `10px` is
  reserved for uppercase micro-labels.
* Never hardcode a font stack in a component — use `font-sans` / `font-mono`, which resolve
  to the tokens above.

## 2. Four-tier surfaces

| Tier | Token / class | Use |
|---|---|---|
| 0 — Canvas | `bg-cfo-bg` (`#F4F6F9`) on `<body>` and the shell | page background, so white cards lift |
| 1 — Content | `.surface` / `.cfo-card` — white, hairline `slate-200/85`, `rounded-2xl`, two-layer shadow | every card, panel, table |
| 2 — Recessed | `.well` — `slate-50/80`, hairline `slate-200/60`, `rounded-xl` | live calculated totals, filter bars, mass-balance gauges |
| 3 — Command | `.obsidian` — `linear-gradient(135deg,#080E1A,#0D1729,#132038)` + inset `ring-white/10` | sidebar rail, executive mastheads, EV hero vault |

No full-card colour fills, no thick left borders, no nested cards inside cards — use a
`.well` inside a `.surface`.

## 3. Semantic colour

State is communicated by a **jewel inset pill**: tinted text, tinted background, 1px inset
ring. Never by colouring the whole card.

| Meaning | Class | Text / bg / ring |
|---|---|---|
| Positive, approved, paid, reconciled | `jewel jewel-pos` (or `.cfo-pill-green`) | `#047857` / `#ECFDF5` / emerald 20% |
| Pending, in transit, soft-closed, NRV basis | `jewel jewel-warn` | `#B45309` / `#FFFBEB` / amber 20% |
| Deficit, overdue, rejected, frozen | `jewel jewel-danger` | `#BE123C` / `#FFF1F2` / rose 20% |
| Informational, USD, draft | `jewel jewel-info` | `#1D4ED8` / `#EFF6FF` / blue 20% |
| Neutral, closed, disposed | `jewel jewel-neutral` | `#475569` / `#F8FAFC` / slate 35% |

`jewel-dot` adds the leading status dot. Legacy `.cfo-pill-*` classes were retuned to the
same geometry, so existing `<Pill status="…" />` call sites need no change.

Brand green (`--color-cfo-green`) survives **only** as a semantic token and in the logo.

## 4. Primitive catalogue (`src/components/ui/`)

### `KpiStatCard` — `KpiStatCard.tsx`
Uppercase micro-label, 36px rounded medallion, mono headline, footer strip for the period
delta and the ledger that produced the number. Pass `exact` to expose the unrounded kobo on
hover/long-press. `Kpi.tsx` is a back-compatible alias, so older call sites inherit the new
card automatically.

### `PageHeader` — `PageHeader.tsx`
`breadcrumb[]` trail, `title`, optional live `badge` (e.g. `Period OPEN`, `Audit Freeze
Active`), `description`, then an action cluster: `actions` → `secondaryAction` → `primaryAction`.
`PrimaryAction` is the obsidian CTA; `SecondaryAction` the hairline button. The print-only
company letterhead is emitted before the interactive header and survives A4 output.

### `EnterpriseDataTable` — `DataTable.tsx` + `DataTableShell.tsx`
Cells are rendered **on the server** and handed to a client shell, so every cell keeps its
server-rendered pills, links and formatting.

* Debounced search across all cells
* **Status facet pills with live counts**, derived automatically from the column keyed
  `status` (override with `facetKey`); suppressed when a column has only one distinct value
* Click-to-sort: numeric columns sort numerically, `dd/mm/yyyy` sorts chronologically,
  everything else locale-aware
* Density toggle — Comfortable ⇄ Compact
* CSV export of the filtered set
* Touch-card fallback below `md`: the same cells re-laid as labelled record cards
* Print prints **every** row regardless of paging or density — rows stay in the DOM

### `SlideOverDrawer` — `SlideOverDrawer.tsx`
Right-hand drawer for multi-field entry: `max-w-xl | max-w-2xl`, `Esc` to close, focus moves
in and returns to the trigger, Tab is trapped, body scroll locked, sticky footer via
`DrawerFooter` (Cancel + loading-aware Submit), sectioned body via `DrawerSection`
(`1. Counterparty & Date`, `2. Quantities & Pricing`, `3. Live Financial Summary Well`).

> Server-action forms must keep their existing `<input name="…">` names. The drawer is a
> presentation wrapper — it never renames a field.

### `ConfirmDialog` — `ConfirmDialog.tsx`
For irreversible actions. Cancel receives focus, never the destructive button. `children`
carries the ledger effect ("this posts a ₦X variance to stock_reconciliations").

### `FormPrimitives` — `FormPrimitives.tsx`
`CurrencyInput` (₦/$ badge, live thousands grouping, raw value submitted),
`WeightInput` (KG/MT pill + live bag-equivalent), `SearchableSelect` (keyboard-filterable
combobox that submits through a hidden input, so server actions and tests are unaffected),
`TotalWell` (Tier-2 live summary), `FieldShell` (label + inline error).

### `CommandPalette` — `CommandPalette.tsx`
`⌘K` / `Ctrl+K` anywhere. Searches only routes the signed-in role may open (same allow-list
as the sidebar) plus the quick-create actions it can reach. Arrow keys move, `↵` opens,
`Esc` closes. Opened from the topbar trigger too.

### `ToastViewport` / `EmptyState`
`toast({ message, tone, detail })` fires a non-blocking confirmation after a mutation —
bottom-right on desktop, top-centre on phones, auto-dismissed after 5s. `EmptyState` renders
the architectural zero-row state with a single corrective CTA.

## 5. Motion, focus, print, mobile

* Transitions are `150–200ms ease-out` and only on colour, border, transform and opacity.
  Sprite-free, no layout animation on data-entry surfaces.
* Every interactive element has `focus-visible:ring-2 ring-blue-600/30`; inputs also flip
  their border to blue-600.
* **Print (A4)** is a first-class target: `[data-cfo-chrome="true"]`, `nav`, `aside`, `.no-print`
  are removed, cards lose shadow and radius, tables repeat headers and never split a row,
  and figures stay tabular.
* **Phones (360–430px)** must not scroll sideways. Verified with Playwright:
  `document.documentElement.scrollWidth === viewport width` on `/`, `/dashboard/executive`,
  `/procurement/stock-purchases`, `/treasury/imprest` and `/tools/cost-calculator`.
  Wide legacy statement tables are contained by the screen-only rule in `globals.css`
  (`@media screen and (max-width: 1023px)`) which turns each table into its own scroll
  region — columns are never hidden, because hiding a column loses a figure.

## 6. Non-negotiables for future work

1. **Never** touch `prisma/schema.prisma`, SQL triggers, `src/services/*` Decimal math,
   `src/actions/*` validation/locking, or the `/api/reports/*` PDF generators for styling.
2. **Never** rename a form field, a URL search param (`year`, `season`, `status`, `tab`,
   `page`, `q`), an RBAC guard or a `data-testid`.
3. Every number on screen must be attributable to a ledger column, and formatted through
   `src/lib/money.ts` — no ad-hoc `toFixed` on money.
4. Every new list gets `DataTable`, not a hand-rolled `<table>`.

## 7. Verification gates

```
npx prisma validate                       # OK
npx tsc --noEmit                          # clean
npx next build                            # ✓ (fonts resolve at build)
npx vitest run                            # 62 files, 644 passed, 6 skipped, 0 failed
npx tsx scripts/verify-financial-reconciliation.ts   # exit 0 — 6 PASS, 0 FAIL
```

`verify-financial-reconciliation.ts` now exits **0** (6 PASS / 0 FAIL):

* **PO contract arithmetic** — 16 orders checked; **0 unexplained mismatches**, with the
  3 legacy anomalies (`0001`, `2026-001`, `2026-002`) classified in the anomaly register
  (`src/lib/legacy-anomaly.ts`, backed by `audit_logs` rows written by
  `scripts/reconcile-legacy-anomalies.ts`) rather than silently excused. No amount was moved.
* **Corporate payable states** — 20 facilities, 0 mismatches. `Inv-2025-0002` was corrected
  from `OUTSTANDING` to `PARTIALLY_SETTLED` (₦219,725,000 of ₦274,725,000 settled) by the ETL
  reconciliation `reconcilePayableStatuses()`.

Sign-off remains **not granted**: an exit-0 diagnostic is not an independent reconciliation.

`Pill` now carries two closed states the close register uses: `SOFT_CLOSED` → amber
(`jewel jewel-warn`, label "Soft Closed") and `HARD_LOCKED` → rose (`jewel jewel-danger`,
label "Hard Locked"). The Topbar period chip reads the `fiscal_periods` register through
`fiscalPeriodPill()` and falls back to the date-derived `periodStatus()` when a date sits
outside the seeded calendar.

## 8. Outstanding module work

The shell and primitives are done; these page-level jobs are not, and are deliberately
sequenced by traffic:

1. ~~**Procurement**~~ — **done (`7b4c001`+)**: stock purchase and supplier advance are
   slide-overs with live financial wells; the approval queue is AVCO-variance decision
   cards. Raw AVCO comes from `getRawAvcoByProduct(2020-01-01, tomorrow)`, i.e. the same
   costing basis the engine uses, so the card, the drawer badge and the confirm dialog all
   quote one number. Variance tone: >15% spike (rose), >5% above (amber), ±5% in line (emerald).
2. ~~**Sales & logistics**~~ — **done**: the PO ledger carries two independent bars per row
   (physical = Σ`dispatches.qty_kg` ÷ `purchase_orders.qty_kg`, financial = Σ
   `customer_payments` in PO currency ÷ `total_amount`), so a shipped-but-unpaid contract is
   visible at a glance. PO capture and the approve/decline decision are drawers
   (`CreatePoDrawer`, `DealAuthorizationDrawer`) whose wells quote the IAS 2 clean unit cost
   from `getDealBasis()` (the management-pack engine) and the FX on file — with the same
   `qty × unit + freight = total` identity the approve action enforces shown as a jewel.
   Dispatches carry a three-stage milestone stepper driven by `dispatches.status` (dates only
   from `dispatch_date` / `expected_arrival_date`); the export ledger renders per-container
   compliance pills from `export_documents.document_type`, with a missing mandatory
   instrument printed as MISSING rather than left blank.
3. **Treasury** — NGN operational vs USD domiciliary account cards, bank mandate A4 preview,
   investment mode switcher with `Units × Unit Price` P&L.
4. **Finance** — spreadsheet-grade batch expense grid (`Enter`/`Tab`, sticky batch total).
5. **Milling & audit** — blind tally cards, live stacked mass-balance bar, CFO variance
   workbench (frozen book KG vs verified physical KG, signed variance, ₦ GL impact).
6. **Governance** — inbox split view for tickets, highlighted diff viewer in `AuditDiffModal`.
7. **Executive** — boardroom what-if simulator (`Baseline` vs `Simulated` → `Net Impact`).
