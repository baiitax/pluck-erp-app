# Pluck Agro Allied Limited — Executive ERP (Phase 2 complete + Phase 2b engines/ETL)

Audit-grade ERP replacing the legacy PHP/MySQL system for an agro-processing and
Gum Arabic (GR-I / GR-II / GR-II Special / PP) export business. Built as
Next.js 16 App Router with React 19 Server Components, typed Server Actions
validated by zod, decimal.js/PostgreSQL NUMERIC financial math, and a pure-TS
domain engine layer covered by vitest.

| Layer | Choice |
| --- | --- |
| Framework | Next.js 16.5 (App Router, React 19.3, TypeScript strict, Turbopack) |
| Database | PostgreSQL 18 + Prisma ORM 7.10 (driver adapter, rust-free client) |
| Financial math | `decimal.js` (ROUND_HALF_UP, 30-digit precision) + PostgreSQL `NUMERIC` — **zero float/number math on money or weight** |
| Validation | `zod` 4 |
| Server Actions | `'use server'` + `prisma.$transaction` + immutability-triggered `audit_logs` written in the same transaction |
| Styling | Tailwind CSS v4 `--cfo-*` tokens + `@media print` A4 statement rules |
| Icons / Charts | `react-icons` (`bs` / `lu`) · `recharts` (client-only, hydration-safe) |
| Tests | `vitest` 4 (**82 unit tests** — money, 9 domain engines, 8 mandatory accounting parity scenarios, ETL cleansing rules) |
| ETL | `scripts/etl-mysql-to-pg.ts` — idempotent forensic MySQL → PostgreSQL migration (`mysql2` + `bcryptjs`) |

---

## 1. Quick start

```bash
cp .env.example .env          # set DATABASE_URL + AUTH_SECRET
npm install
npm run db:setup              # prisma generate + migrate deploy + constraints + seed
npm run dev                   # http://localhost:3000

# Optional: migrate the legacy system (requires MYSQL_* + DATABASE_URL)
npm run etl:legacy:dry        # classify-only, no writes
npm run etl:legacy            # idempotent full migration
npm run test:engines          # the 8 accounting parity scenarios
```

### Legacy ETL (`scripts/etl-mysql-to-pg.ts`)

| Step | Legacy source | Destination | Anomaly resolved |
| --- | --- | --- | --- |
| 1 | `employee_table` | `users` | `$2y$`→`$2b$` bcrypt; plaintext → bcrypt(12) + `must_change_password`; deterministic role map |
| 2 | `product_category`, `supplier_sheet`, `customer_sheet`, `bank_accounts` | masters | trim/unescape, keep `legacy_code`, **auto-register orphan supplier names** referenced by ledgers |
| 3 | `stock_sheet` | `stock_purchases` **+** `stock_reconciliations` | `'0000-00-00'` / `'NILL'` closing stock (4,000 kg clean, 1,350 kg stone gum) → opening reconciliations dated 2024-12-31, **not** raw purchases |
| 4 | `daily_log_sheet` | `daily_cleaning_logs` **+** `stock_reconciliations` | `raw_qty = 0` / negative by-product rows (e.g. `LOG-260105-780`) → signed reconciliations; logs stay non-negative |
| 5 | `credit_sheet` | `supplier_advances` | positive → `DISBURSEMENT`; negative (e.g. `−20,000,000` `PLC-CRD-8D261F`) → `REFUND` (positive amount, sign −1) |
| 6 | `payment_records` | `payable_settlements` **vs** `customer_payments` | ref match against `Inv-*` payables vs PO numbers (`7558`, `7556-000`, `7713/000`, `26-12897/0`, `2026-001`, `2026-25-55`); PO `payment_status` recomputed (PO `2026-25-55`: $155,732 − $108,147 = **$47,585**) |
| 7 | `expense_cat`, `general_expenses`, `logistics_expenses` | `expense_categories`, `expenses` | merge spelling variants; deterministic `CostBucket`; unify logistics into `expenses` |

Re-running is idempotent (upserted on natural keys + in-memory ref caches); user passwords are not re-hashed on a second pass. `--from-json=<file>` runs the full pipeline from an offline JSON dump (used by the fixture `tests/fixtures/legacy-dump.json`).

| Script | Purpose |
| --- | --- |
| `npm run prisma:validate` | Validate `prisma/schema.prisma` |
| `npm run prisma:generate` | Generate the client into `src/generated/prisma` |
| `npm run prisma:migrate` | Create/apply migrations in development |
| `npm run db:constraints` | Apply `0001_financial_constraints.sql` (CHECKs, partial indexes, views) |
| `npm run db:seed` | Idempotent reference data + sample documents |
| `npm run test` | Vitest: Decimal.js money/weight + 5 domain engines (33 tests) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run build` | Production build — **45 routes compile** |

Dev DB note: the sandbox runs PostgreSQL via the embedded `pglite-server`
socket on `127.0.0.1:55432`. Because PGlite serves one pooled connection at a
time, `.env` sets `DB_POOL_MAX=1` (default is 10 for a real Postgres 18).
Start it with a long shutdown delay so it doesn't reap itself between requests:

```bash
npx pglite-server --host=127.0.0.1 --port=55432 --db=/tmp/pgdata \
  --shutdown-timeout=86400000 --max-connections=20
```

Demo logins (shown on `/login`):

| Role | Email | Password |
| --- | --- | --- |
| DIRECTOR | `director@pluckagro.ng` | `Director@2026` |
| CFO | `cfo@pluckagro.ng` | `Cfo@2026` |
| HOD | `hod@pluckagro.ng` | `Hod@2026` |
| OPERATIONS_STAFF | `ops@pluckagro.ng` | `Ops@2026` |

---

## 2. Route map (45 routes)

### (auth) — public
| Route | Page |
| --- | --- |
| `/login` | Split-screen sign-in (email **or** staff code) |
| `/forgot-password` | Request reset token |
| `/reset-password` | Consume token, set new password |

### Executive Analytics — 6 sections in the sidebar
| Route | Page |
| --- | --- |
| `/` | **CFO Control Center** — period filter (Main Season Nov–Jun / Off Season Jul–Oct / Full Year), closing-FX header, EV hero + valuation bridge, 6-KPI balance-sheet grid (Cash/Receivables/Inventories/Payables/Fixed Assets/Supplier Credit), IAS 2 P&L, Recharts revenue/COGS/GP trend, inventory doughnut, exceptions grid |
| `/dashboard/stock` | Warehouse tonnage (KG+MT per product & stage), 8 waste classes, yield/waste/unseen-loss gauges, daily throughput chart |
| `/dashboard/liquidity` | NGN+USD cash position, burn runway, NWC ratios (current/quick/cash), 30/60/90-day Sukuk & investor payable maturity calendar vs export A/R |
| `/reports/management` (+ `/print`) | Management report pack — P&L, balance sheet, stock, exceptions |
| `/reports/closing-year` (+ `/print`) | Closing year pack — financial position, P&L, inventory, fixed-asset roll-forward, stock counts, FX trail |

### Procurement & Suppliers
`/suppliers` · `/suppliers/[id]` (360° interleaved advance+delivery statement) · `/suppliers/[id]/statement` (print) · `/procurement/stock-purchases` · `/procurement/stock-purchases/approve` · `/procurement/stock-purchases/[id]/po` (print) · `/procurement/supplier-advances`

### Milling & Warehouse
`/inventory/products` · `/inventory/daily-cleaning` (live client-side mass-balance validator, blocks clean+waste > raw) · `/inventory/daily-cleaning/approve` · `/inventory/transfers` (grade transfers + powder milling) · `/inventory/stock-counts` (DRAFT→SUBMITTED→VERIFIED) · `/inventory/reconciliation` · `/tools/cost-calculator` (container & unit-cost simulator → breakeven FOB USD/MT)

### Sales & Export
`/customers` · `/customers/[id]` (receivable aging Current / 1–30 / 31–60 / 61–90 / 90+) · `/sales/purchase-orders` · `/sales/approve-po` · `/sales/customer-payments` (recomputes UNPAID→PARTIALLY_PAID→PAID, stores FX at receipt) · `/logistics/dispatches` · `/logistics/dispatches/[id]/waybill` (A4 print) · `/logistics/export-ledger` (container registry + doc vault) · `/sales/waste-sales`

### Treasury & Capital
`/treasury/banks` · `/treasury/fx-rates` · `/treasury/bank-instructions` · `/treasury/bank-instructions/[id]/print` (formal A4 letterhead, dual-director signature blocks) · `/treasury/imprest` · `/treasury/investments` (share repricing) · `/treasury/fixed-assets`

### Finance & Governance
`/finance/expenses` (tabbed: single+logistics entry, batch daily factory sheet, director approval queue, category cost-bucket mapper) · `/finance/payables` (settlements, over-settlement blocked) · `/governance/tickets` · `/settings/users` (user admin + paginated audit-log viewer) · `/profile`

---

## 3. Architecture

### 3.1 Layers

```
┌───────────────────────────────────────────────────────────────────────┐
│ 1. PRESENTATION  src/app/                                             │
│    route groups: (auth) · (dashboard) · (print)                       │
│    Server Components read ?season=&year= from searchParams            │
│    every loader: runQuery() → DataResult<T> → <DataUnavailable>       │
│    error.tsx + loading.tsx = fail-safe boundary (never ₦0)            │
├───────────────────────────────────────────────────────────────────────┤
│ 2. ACTIONS  src/actions/  ·  SCHEMAS  src/schemas/ (zod)              │
│    'use server' → requireActionSession(perm) → safeParse →            │
│    prisma.$transaction(create/update + writeAudit) → revalidatePath   │
├───────────────────────────────────────────────────────────────────────┤
│ 3. DOMAIN  src/services/  (pure TS, no DB, vitest-covered)            │
│    inventory-engine · costing-engine · supplier-ledger-engine         │
│    fx-engine · valuation-engine · errors (AccountingException)        │
├───────────────────────────────────────────────────────────────────────┤
│ 4. QUERIES  src/lib/queries/  (Prisma + raw SQL CTEs → typed shapes)  │
│    db.ts (PrismaPg adapter) · money.ts (Decimal) · period.ts          │
├───────────────────────────────────────────────────────────────────────┤
│ 5. DATA  PostgreSQL 18 ← prisma/migrations/0000–0003                  │
│    CHECK constraints · composite indexes · audit immutability triggers │
└───────────────────────────────────────────────────────────────────────┘
```

### 3.2 Data flow (one write)

```
User form (client component, useActionState)
  └─▶ Server Action (zod safeParse)
        └─▶ requireActionSession(permission)          ← RBAC from signed cookie
              └─▶ prisma.$transaction
                    ├─ create/update ledger row  (NUMERIC strings via toMoneyString/toKgString)
                    └─ writeAudit(tx, {actorId, actorRole, entityType, entityId, action, before?, after?})
                          └─ audit_logs (append-only, trigger rejects UPDATE/DELETE/TRUNCATE)
              └─▶ revalidatePath(list) + revalidatePath(approve)
                    └─▶ Server Component re-renders through runQuery()
```

### 3.3 Domain engines (pure TS)

| Engine | Responsibility | Key rule |
| --- | --- | --- |
| `inventory-engine.ts` | Opening + Inflow − Outflow = Closing across RAW / CLEAN / WASTE via 4 SQL CTE constants | **No `Math.max(0,…)` clamping**; a negative balance raises `AccountingException` and is surfaced as an alert grid row |
| `costing-engine.ts` | IAS 2 AVCO; DIRECT_FACTORY pool allocated per clean KG; waste NRV credit offsets clean cost → `cleanUnitCostPerKg`; `dispatchCogs` | `netCleanCost = rawCost + conversionAllocated − byProductNrvCredit` |
| `supplier-ledger-engine.ts` | Prepaid advances (asset) vs approved deliveries (trade creditor), interleaved chronological statement | Never nets the two ledgers silently; negative net advances flagged |
| `valuation-engine.ts` | EV = Fixed Assets + Inventories + Supplier Credit + Bank Balances + Receivables + Investments − (Corporate Payables + Trade Creditors) | `valuationTiesOut()` proves the identity; `valuationBridge()` builds the waterfall |
| `fx-engine.ts` | Spot / closing / period-average NGN/USD; **time-weighted** period average; DB-backed `getClosingFxRate` / `getPeriodAverageFxRate` | Missing closing rate throws `DataUnavailableException` — never falls back to `1` |
| `inventory-engine.ts` (extended) | `computeInventoryPosition` multi-product reducer over a single grouped CTE; `getInventoryPosition`, `getProductAuditTrail` (paginated) | Exact signed balances, `yieldPct`/`wastePct`/`unaccountedPct`, `NEGATIVE_STOCK` / `NEGATIVE_WASTE` / `MASS_BALANCE_GAP` / `RECONCILIATION_VARIANCE` exceptions |
| `costing-engine.ts` (extended) | `assignCleanCost` (IAS 2: raw×AVCO + DIRECT_FACTORY − waste NRV, **not clamped to raw cost**); `allocateConversionByOutput`; `getPeriodCosting` | COGS = dispatched clean KG × clean unit cost; approved POs with no dispatch raise `DISPATCH_REVENUE_MISMATCH` (never substitutes PO tonnage) |
| `supplier-ledger-engine.ts` (extended) | `getSupplierPositions` (2 grouped queries, no per-supplier loop), `getSupplierStatement` with running balances | Prepaid advance vs trade creditor kept separate |
| `receivables-payables-engine.ts` | `computeReceivables` (aging Current/1–30/31–60/61–90/90+; PENDING POs returned as `poPipeline`); `computeCorporatePayables` (current / overdue / maturing-30) | Over-settlement and over-payment raise exceptions |
| `valuation-engine.ts` (extended) | `getValuationPayload` — `Promise.all` orchestration of all engines → Balance Sheet snapshot, EV, **dynamic bridge check** (`totalAssets − totalPayables − EV === 0`), IAS 2 income statement + monthly trend | Bridge ties to the kobo (verified live: residual 0.00) |
| `audit-service.ts` | `recordAuditLog(tx, …)` / `recordAuditLogMany` — transaction-scoped immutable audit rows | Called inside `$transaction`; ROUND_HALF_UP money; append-only table |

### 3.4 Database invariants (SQL, not app code)

- `0000_init_schema` — 41 models / 31 enums, all `NUMERIC(20,2)` money, `NUMERIC(18,4)` prices/FX, `NUMERIC(15,3)` kg; `customer_payments` + `payable_settlements` split out of the legacy `payment_records`.
- `0001_financial_constraints.sql` — CHECK constraints (positive qty/amount, export NGN identity `ngn_value = usd_value * fx_rate`, stock-count variance identity `variance_kg = system_qty_kg − counted_qty_kg`, non-negative NBV), composite indexes, views (`v_corporate_payable_position`, `v_clean_inventory_movements`, `v_waste_inventory_movements`).
- `0002_phase2_extensions` — powder milling, export ledger + document vault, imprest accounts, ticket→instruction link, FX approval columns.
- `0003_phase2_constraints.sql` — audit immutability (`trg_audit_logs_immutable` blocks UPDATE/DELETE; `trg_audit_logs_no_truncate` blocks TRUNCATE), additional CHECKs.
- `0004_legacy_etl_support/migration.sql` — `users.must_change_password`; `stock_reconciliations.stock_count_id` nullable + `is_opening_stock` + `waste_grade` (WASTE-stage postings must name their grade); refreshed `v_waste_inventory_movements` including signed WASTE reconciliations.

### 3.5 RBAC

`src/lib/rbac.ts` — 4 roles × 54 permissions. Enforcement is triple-layered:

1. **Pages** — `requirePermissionOrRedirect(perm)`; missing permission streams a redirect to `/?denied=1` (Control Center shows an "Access denied" banner).
2. **Actions** — `requireActionSession(perm)` throws `UNAUTHENTICATED` / `FORBIDDEN: <perm>`, caught and returned as form error state.
3. **UI** — the sidebar filters `NAV_SECTIONS` by `can(role, item.permission)`; capture vs approve forms are conditionally rendered via `sessionCan`.

| Capability | DIRECTOR | CFO | HOD | OPERATIONS_STAFF |
| --- | :-: | :-: | :-: | :-: |
| View Control Center / dashboards / reports | ✓ | ✓ | ✓ | ✓ |
| Capture stock purchases, cleaning, transfers, dispatches, waste sales | ✓ | ✓ | ✓ | ✓ |
| Approve stock purchases / cleaning logs / stock counts | ✓ | ✓ | ✓ | — |
| Approve purchase orders | ✓ | ✓ | — | — |
| Bank instructions, FX, investments, fixed assets, payables | ✓ | ✓ | read-only | — |
| Expenses: capture / approve | ✓ / ✓ | ✓ / ✓ | ✓ / ✓ | ✓ / — |
| Tickets: create / approve | ✓ / ✓ | ✓ / ✓ | ✓ / ✓ | ✓ / — |
| Users & audit log | ✓ | audit only | — | — |

### 3.6 Financial fail-safe

- Every page loader returns `runQuery(fn, context)` → `{ ok:true, data } | { ok:false, error }`.
- On failure the page renders `<DataUnavailable message="…" detail={error} />` — an explicit red **DATA UNAVAILABLE** banner. No `₦0`, no `0 kg`.
- `src/app/(dashboard)/error.tsx` catches thrown render errors with the same message and a Retry button.
- `loading.tsx` renders skeleton cards during navigation.

---

## 4. Repository map

```
pluck-agro-erp/
├── prisma/
│   ├── schema.prisma                     # 41 models, 31 enums
│   ├── seed.ts                           # idempotent RBAC/masters + mass-balanced demo ledger
│   └── migrations/
│       ├── 0000_init_schema/migration.sql
│       ├── 0001_financial_constraints/migration.sql
│       ├── 0002_phase2_extensions/migration.sql
│       ├── 0003_phase2_constraints/migration.sql
│       └── 0004_legacy_etl_support/migration.sql
├── scripts/
│   ├── etl-mysql-to-pg.ts                # forensic MySQL → PostgreSQL ETL (idempotent)
│   └── etl-legacy.ts                     # pure cleansing rules (unit-tested)
├── tests/
│   ├── financial-engines.test.ts         # 8 mandatory accounting parity scenarios
│   ├── etl-legacy.test.ts                # legacy cleansing rules
│   └── fixtures/legacy-dump.json         # offline dump exercising every anomaly
├── src/
│   ├── app/
│   │   ├── (auth)/                       # login, forgot-password, reset-password + split-screen layout
│   │   ├── (dashboard)/                  # 37 pages + layout, loading.tsx, error.tsx
│   │   ├── (print)/                      # 6 A4 documents (waybill, bank letter, PO, supplier statement, mgmt pack, closing pack)
│   │   ├── globals.css                   # --cfo-* tokens, .cfo-card/.cfo-table/.cfo-pill, A4 @media print
│   │   └── layout.tsx
│   ├── actions/                          # auth · procurement · factory · sales · treasury · finance · admin
│   ├── components/
│   │   ├── ui/                           # DataUnavailable, DataTable, Kpi, PageHeader, Pill, Money, PeriodFilter, Section, PrintButton, PrintToolbar
│   │   ├── charts/                       # ChartFrame, RevenueCogsChart, InventoryDoughnut, FxChart, ThroughputChart, ExpenseBucketChart
│   │   ├── forms/                        # FormShell, FormField, SubmitButton, DecisionForm, CleaningLogForm, ExpenseTabs, CostCalculator, RepriceForm
│   │   └── layout/                       # Sidebar (6 sections), Topbar, DashboardShell
│   ├── lib/
│   │   ├── db.ts · money.ts · period.ts · data-result.ts
│   │   ├── auth.ts (getCurrentUser/requireAuth/requireRole/authenticateUser) · password.ts (scrypt + bcrypt verify/upgrade) · session.ts · rbac.ts · audit.ts · nav.ts
│   │   └── queries/                      # inventory · dashboard · finance · customers
│   ├── schemas/index.ts                  # 31 zod schemas
│   ├── services/                         # inventory-engine, costing-engine, supplier-ledger-engine, fx-engine, valuation-engine, receivables-payables-engine, audit-service, errors
│   └── generated/prisma/                 # Prisma client output (git-ignored)
├── src/services/__tests__/engines.test.ts
├── src/lib/__tests__/money.test.ts
├── docs/PHASE2_BLUEPRINT.md              # §6 architecture pack (diagrams, trees, schema, SQL CTE blueprint, RBAC matrix, build plan)
└── next.config.ts · prisma.config.ts · package.json · tsconfig.json
```

---

## 5. Verification status

| Check | Result |
| --- | --- |
| `prisma validate` | ✅ passes |
| Migrations 0000–0003 on live DB | ✅ 34 tables, 10 views, audit triggers active |
| Seed (idempotent) | ✅ RAW 671,874 kg · CLEAN 59,810 kg · WASTE 40,461 kg |
| `vitest run` | ✅ **82/82** (22 financial parity + 27 ETL rules + 17 engines + 16 money) |
| ETL live run (fixture) | ✅ opening-stock routing, negative-adjustment split, REFUND mapping, payment split, orphan suppliers, category merge, idempotent re-run verified against Postgres (test rows removed, baseline restored) |
| Valuation payload (live) | ✅ EV bridge residual 0.00; IAS 2 P&L + 12 monthly rows + aging buckets computed |
| bcrypt/scrypt auth | ✅ migrated `$2b$12$` hash verifies; scrypt seed hash still verifies |
| `tsc --noEmit` | ✅ clean |
| `next build` | ✅ **45 routes** compiled |
| Route smoke test (production server) | ✅ 45/45 return 200 with live data, zero DATA UNAVAILABLE banners |
| RBAC redirect test | ✅ OPS denied `/settings/users`, `/treasury/banks`, `/sales/approve-po`, `/inventory/daily-cleaning/approve`; HOD denied `/settings/users`, `/sales/approve-po` |
| Server Action write E2E | ✅ created `STK-2026-0073` (PENDING, ₦11,250,000) → audit row `STOCK_PURCHASE/CREATE/CFO` → approved (APPROVED, approved_by set) → audit row `STOCK_PURCHASE/APPROVE/CFO` → test rows removed |

---

## 6. Phase 1 → Phase 2 delta

- Replaced 16 Phase-1 placeholder pages with the full 45-route business application.
- Added 5 pure domain engines + vitest coverage; wired them into the Control Center, stock/liquidity dashboards, supplier 360 and closing pack.
- Added session-backed auth (signed cookie, staff-code or email login, password reset tokens, profile/password change).
- Added `runQuery`/`DataUnavailable` fail-safe contract across every page, and `error.tsx`.
- Added 7 Server Action modules (auth, procurement, factory, sales, treasury, finance, admin) — all transactional with audit rows.
- Added `(print)` route group: 6 A4 documents with letterhead, signature blocks, `no-print` toolbars, `@media print` chrome stripping.
- Added `DB_POOL_MAX` knob in `db.ts` for the single-connection dev socket.

---

## 7. Phase 2b delta (engines, ETL, auth hardening, parity suite)

- **FX engine**: DB-backed `getClosingFxRate` (throws `DataUnavailableException` instead of falling back to 1) and time-weighted `getPeriodAverageFxRate`.
- **Inventory engine**: multi-product `computeInventoryPosition` over one grouped CTE (RAW + CLEAN + WASTE, waste by-grade), signed balances never clamped, yield/waste/unaccounted %, `getProductAuditTrail` (paginated).
- **Costing engine**: IAS 2 `assignCleanCost` (no clamp to raw AVCO), output-share conversion allocation, `getPeriodCosting`, `DISPATCH_REVENUE_MISMATCH` control.
- **Supplier ledger**: grouped `getSupplierPositions` / `getSupplierStatement`.
- **New receivables-payables engine**: aging buckets, PO pipeline, corporate payable split.
- **Valuation engine**: `getValuationPayload` orchestration with dynamic bridge identity check and IAS 2 income statement.
- **Auth**: `getCurrentUser`, `requireAuth`, `requireRole`, `authenticateUser` (scrypt + migrated bcrypt, transparent upgrade), `must_change_password` flow; `recordAuditLog` service.
- **ETL**: `scripts/etl-mysql-to-pg.ts` + pure `scripts/etl-legacy.ts`; migration `0004`.
- **Tests**: `tests/financial-engines.test.ts` (8 mandatory scenarios + supporting engine assertions) and `tests/etl-legacy.test.ts`; total 82.
