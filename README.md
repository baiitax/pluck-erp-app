<div align="center">
  <img src="public/brand/pluck-agro-logo.jpg" alt="Pluck Agro Allied Limited" width="190" />
  <h1>Pluck Agro Allied Limited<br />Executive ERP</h1>
  <p><strong>A connected operating platform for procurement, processing, finance, and export.</strong></p>
  <p>
    <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-111111?logo=nextdotjs&logoColor=white" />
    <img alt="React 19" src="https://img.shields.io/badge/React-19-087ea4?logo=react&logoColor=white" />
    <img alt="PostgreSQL 18" src="https://img.shields.io/badge/PostgreSQL-18-4169e1?logo=postgresql&logoColor=white" />
    <img alt="Prisma 7" src="https://img.shields.io/badge/Prisma-7-2d3748?logo=prisma&logoColor=white" />
    <img alt="Vitest" src="https://img.shields.io/badge/Tests-Vitest-6e9f18?logo=vitest&logoColor=white" />
  </p>
  <p>
    <a href="#what-the-system-does">Explore features</a> ·
    <a href="#getting-started">Get started</a> ·
    <a href="#architecture">Architecture</a>
  </p>
</div>

---

This application replaces the legacy PHP/MySQL system used by Pluck Agro Allied
Limited. Built with the Next.js App Router, React Server Components, typed
Server Actions, PostgreSQL, Prisma, and a pure TypeScript domain layer, it brings
daily operations and executive reporting into one reliable workspace.

The system emphasizes traceable ledgers, explicit approvals, role-based access,
immutable audit records, and precise financial calculations. When required data
is missing or inconsistent, it surfaces the issue rather than silently
presenting a misleading zero.

## Contents

- [What the system does](#what-the-system-does)
- [Technology stack](#technology-stack)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Common workflows](#common-workflows)
- [Application areas](#application-areas)
- [Architecture](#architecture)
- [Security and accounting controls](#security-and-accounting-controls)
- [Legacy data migration](#legacy-data-migration)
- [Repository map](#repository-map)
- [Testing and verification](#testing-and-verification)
- [Documentation](#documentation)
- [Deployment notes](#deployment-notes)

## What the system does

Manage the business from procurement through shipment, with executive-level
visibility into operational and financial performance.

| Business area | Capabilities |
| --- | --- |
| **Executive insight** | Control center, management and closing-year reports, stock analytics, liquidity, valuation, and accounting exceptions |
| **Procurement & processing** | Supplier accounts, stock purchases, advances, cleaning, grade transfers, milling, stock counts, and reconciliation |
| **Sales & export** | Customers, purchase orders, receipts, dispatch, export documents, receivable aging, and waste sales |
| **Finance & treasury** | Expenses, payables, bank accounts, FX, bank instructions, imprest, investments, and fixed assets |
| **Governance & controls** | Role-based approvals, approval tickets, audit history, user administration, and database exports |
| **Business documents** | Print-ready waybills, purchase orders, supplier statements, bank instructions, and reporting packs |

The application supports Gum Arabic grades **GR-I, GR-II, GR-II Special, and
PP**, with NGN and USD monetary documents and canonical physical quantities in
kilograms.

## Technology stack

| Layer | Technology |
| --- | --- |
| Web application | Next.js 16.5 App Router · React 19.3 · strict TypeScript |
| Data | PostgreSQL 18 · Prisma ORM 7.10 · PostgreSQL driver adapter |
| Financial precision | `decimal.js` with `ROUND_HALF_UP` · PostgreSQL `NUMERIC` (no floating-point money or weight calculations) |
| Validation & actions | Zod 4 · transactional Next.js Server Actions |
| UI & reporting | Tailwind CSS v4 · Recharts · React Icons · A4 print styles |
| Quality & migration | Vitest 4 · idempotent MySQL-to-PostgreSQL ETL |

---

## Getting started

### Prerequisites

- Node.js `>=20.19.0` (see `engines` in [`package.json`](./package.json)).
- npm.
- PostgreSQL 18, or a compatible PostgreSQL instance for development.
- Git.
- A database user that can run migrations and create the application schema.

For legacy migration, also provide access to the source MySQL database or an
offline JSON dump.

### Install and run locally

**1. Install dependencies**

```bash
npm install
```

**2. Create the local environment file**

```bash
cp .env.example .env
```

On Windows PowerShell, use `Copy-Item .env.example .env` instead. Set at least
`DATABASE_URL`, `DIRECT_DATABASE_URL`, and a strong `AUTH_SECRET` before
starting the application.

**3. Prepare the database and seed reference/demo data**

```bash
npm run db:setup
```

This generates the Prisma client, deploys migrations, applies the financial
constraints, and runs the idempotent seed script.

**4. Start the development server**

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). The seed creates demo
accounts listed below; change or remove these credentials before sharing a
non-development environment.

### Demo accounts

| Role | Email | Password |
| --- | --- | --- |
| DIRECTOR | `director@pluckagro.ng` | `Director@2026` |
| CFO | `cfo@pluckagro.ng` | `Cfo@2026` |
| HOD | `hod@pluckagro.ng` | `Hod@2026` |
| OPERATIONS_STAFF | `ops@pluckagro.ng` | `Ops@2026` |

### Database and Prisma commands

| Command | Purpose |
| --- | --- |
| `npm run prisma:validate` | Validate the Prisma schema |
| `npm run prisma:generate` | Generate the client in `src/generated/prisma` |
| `npm run prisma:migrate` | Create/apply a development migration |
| `npm run prisma:deploy` | Apply committed migrations |
| `npm run db:constraints` | Apply the financial constraint SQL |
| `npm run db:seed` | Seed idempotent reference and demo data |
| `npm run db:setup` | Run the complete local database setup |

Do not edit files under `src/generated/prisma` directly. Regenerate them from
the schema when the database model changes.

## Configuration

Copy [`.env.example`](./.env.example) to `.env`. The main settings are:

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Runtime PostgreSQL connection |
| `DIRECT_DATABASE_URL` | Yes | Direct connection for migrations and transactional ETL |
| `AUTH_SECRET` | Yes | Secret used for signed sessions; use a random 32+ byte value |
| `SESSION_TTL_SECONDS` | No | Session lifetime; defaults to the configured application value |
| `NEXT_PUBLIC_APP_URL` | No | Canonical application URL |
| `NEXT_PUBLIC_FUNCTIONAL_CURRENCY` | No | Presentation currency, normally `NGN` |
| `FX_FALLBACK_NGN_PER_USD` | No | Bootstrap-only FX value when the FX table is empty |
| `ENABLE_DATABASE_BACKUP_DOWNLOAD` | No | Explicit opt-in for database backup downloads |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | No | S3-compatible document storage settings |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | No | Document-storage credentials |

Never commit `.env`, production secrets, database URLs, or downloaded backup
files. The FX fallback is only for an empty table; live reporting must use an
approved database rate.

### Optional single-connection development database

When using the embedded `pglite-server` development setup, point the database
URLs at its socket and set the pool size to one:

```bash
npx pglite-server --host=127.0.0.1 --port=55432 --db=/tmp/pgdata \
 --shutdown-timeout=86400000 --max-connections=20
```

Use a normal PostgreSQL deployment for production. The application is not
intended to use PGlite as its production database.

## Common workflows

### Development and validation

```bash
npm run dev
npm run typecheck
npm test
npm run prisma:validate
npm run build
```

Use `npm run test:engines` for the focused accounting and domain-engine suite.
Run `npm run test:watch` while developing a change that needs repeated test
feedback.

### Production

```bash
npm ci
npm run prisma:generate
npm run prisma:deploy
npm run db:constraints
npm run build
npm run start
```

Run migrations and constraint SQL as a controlled deployment step. Do not run
the development migration command against production.

## Application areas

The full route-by-route reference is in [Application route map](#application-route-map).
At a glance, the navigation is organized into:

- **Executive Analytics** — control center, stock and milling, liquidity,
 management reports, and closing-year pack.
- **Procurement & Suppliers** — supplier records, purchases, approvals, and
 advances.
- **Milling & Warehouse** — product pricing, cleaning, transfers, counts,
 reconciliation, and cost simulation.
- **Sales & Export** — customers, purchase orders, payments, dispatches, export
 ledger, and waste sales.
- **Treasury & Capital** — banks, FX, instructions, imprest, investments, and
 fixed assets.
- **Finance & Governance** — expenses, payables, tickets, users, audit, and
 database exports.

The sidebar and page/action guards apply the same role and permission model, so
hidden navigation is not the only access-control mechanism.

## Legacy data migration

The optional migration pipeline is implemented in
[`scripts/etl-mysql-to-pg.ts`](./scripts/etl-mysql-to-pg.ts) and its pure
cleansing rules in [`scripts/etl-legacy.ts`](./scripts/etl-legacy.ts).

```bash
npm run etl:legacy:dry  # classify and report; no writes
npm run etl:legacy      # idempotent migration
```

The pipeline requires the relevant MySQL connection variables and a PostgreSQL
`DATABASE_URL`. Use `--from-json=<file>` to run from an offline dump, such as
[`tests/fixtures/legacy-dump.json`](./tests/fixtures/legacy-dump.json). Always
run the dry run first, review anomalies, back up the destination, and execute
the full migration only in an explicitly selected environment.

The migration normalizes passwords, masters, opening stock, negative
adjustments, supplier advances, payment destinations, expense categories, and
orphan supplier references. It is designed to be rerunnable using natural-key
upserts and reference caches.

### ETL mapping summary

| Step | Legacy source | Destination | Anomaly resolved |
| --- | --- | --- | --- |
| 1 | `employee_table` | `users` | `$2y$`→`$2b$` bcrypt; plaintext → bcrypt(12) + `must_change_password`; deterministic role map |
| 2 | `product_category`, `supplier_sheet`, `customer_sheet`, `bank_accounts` | masters | trim/unescape, keep `legacy_code`, **auto-register orphan supplier names** referenced by ledgers |
| 3 | `stock_sheet` | `stock_purchases` **+** `stock_reconciliations` | `'0000-00-00'` / `'NILL'` closing stock (4,000 kg clean, 1,350 kg stone gum) → opening reconciliations dated 2024-12-31, **not** raw purchases |
| 4 | `daily_log_sheet` | `daily_cleaning_logs` **+** `stock_reconciliations` | `raw_qty = 0` / negative by-product rows (e.g. `LOG-260105-780`) → signed reconciliations; logs stay non-negative |
| 5 | `credit_sheet` | `supplier_advances` | positive → `DISBURSEMENT`; negative (e.g. `−20,000,000` `PLC-CRD-8D261F`) → `REFUND` (positive amount, sign −1) |
| 6 | `payment_records` | `payable_settlements` **vs** `customer_payments` | ref match against `Inv-*` payables vs PO numbers (`7558`, `7556-000`, `7713/000`, `26-12897/0`, `2026-001`, `2026-25-55`); PO `payment_status` recomputed (PO `2026-25-55`: $155,732 − $108,147 = **$47,585**) |
| 7 | `expense_cat`, `general_expenses`, `logistics_expenses` | `expense_categories`, `expenses` | merge spelling variants; deterministic `CostBucket`; unify logistics into `expenses` |

Re-running is idempotent (upserted on natural keys + in-memory reference
caches); user passwords are not re-hashed on a second pass. The complete
command reference is in [Common workflows](#common-workflows).

---

## Application route map

Routes are grouped by business workflow. Parameterized paths use `[id]` for a
record identifier; print views are designed for A4 output.

### Authentication

| Route | Purpose |
| --- | --- |
| `/login` | Split-screen sign-in (email **or** staff code) |
| `/forgot-password` | Request reset token |
| `/reset-password` | Consume token, set new password |

### Executive analytics

| Route | Highlights |
| --- | --- |
| `/` | **CFO Control Center** — period filter (Main Season Nov–Jun / Off Season Jul–Oct / Full Year), closing-FX header, EV hero + valuation bridge, 6-KPI balance-sheet grid (Cash/Receivables/Inventories/Payables/Fixed Assets/Supplier Credit), IAS 2 P&L, Recharts revenue/COGS/GP trend, inventory doughnut, exceptions grid |
| `/dashboard/stock` | Warehouse tonnage (KG+MT per product & stage), 8 waste classes, yield/waste/unseen-loss gauges, daily throughput chart |
| `/dashboard/liquidity` | NGN+USD cash position, burn runway, NWC ratios (current/quick/cash), 30/60/90-day Sukuk & investor payable maturity calendar vs export A/R |
| `/reports/management` (+ `/print`) | Management report pack — P&L, balance sheet, stock, exceptions |
| `/reports/closing-year` (+ `/print`) | Closing year pack — financial position, P&L, inventory, fixed-asset roll-forward, stock counts, FX trail |

### Procurement & suppliers

| Route | Purpose |
| --- | --- |
| `/suppliers` · `/suppliers/[id]` | Supplier directory and 360° statement combining advances and deliveries |
| `/suppliers/[id]/statement` | Print-ready supplier statement |
| `/procurement/stock-purchases` · `/procurement/stock-purchases/approve` | Purchase entry and approval |
| `/procurement/stock-purchases/[id]/po` | Print-ready purchase order |
| `/procurement/supplier-advances` | Supplier advance ledger |

### Milling & warehouse

| Route | Purpose |
| --- | --- |
| `/inventory/products` | Product and pricing setup |
| `/inventory/daily-cleaning` · `/inventory/daily-cleaning/approve` | Cleaning capture with mass-balance validation and approval |
| `/inventory/transfers` | Grade transfers and powder milling |
| `/inventory/stock-counts` | Stock count workflow (DRAFT → SUBMITTED → VERIFIED) |
| `/inventory/reconciliation` | Review and post stock variances |
| `/tools/cost-calculator` | Container and unit-cost simulator with breakeven FOB USD/MT |

### Sales & export

| Route | Purpose |
| --- | --- |
| `/customers` · `/customers/[id]` | Customer records and receivable aging (Current / 1–30 / 31–60 / 61–90 / 90+) |
| `/sales/purchase-orders` · `/sales/approve-po` | Purchase-order entry and approval |
| `/sales/customer-payments` | Receipts, payment-status recalculation, and FX-at-receipt capture |
| `/logistics/dispatches` · `/logistics/dispatches/[id]/waybill` | Dispatch management and A4 waybill |
| `/logistics/export-ledger` | Container registry and document vault |
| `/sales/waste-sales` | Waste/by-product sales |

### Treasury & capital

| Route | Purpose |
| --- | --- |
| `/treasury/banks` · `/treasury/fx-rates` | Bank accounts and exchange rates |
| `/treasury/bank-instructions` · `/treasury/bank-instructions/[id]/print` | Payment instructions and formal A4 letter |
| `/treasury/imprest` | Petty-cash and imprest ledger |
| `/treasury/investments` | Investment register and share repricing |
| `/treasury/fixed-assets` | Fixed-asset register |

### Finance & governance

| Route | Purpose |
| --- | --- |
| `/finance/expenses` | Expense entry, batch factory expenses, approvals, and cost-bucket mapping |
| `/finance/payables` | Corporate payable settlements with over-settlement controls |
| `/governance/tickets` | Internal approval tickets |
| `/settings/users` | User administration and paginated audit-log viewer |
| `/profile` | Personal profile and account settings |

---

## Architecture

### Application layers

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
│ 5. DATA  PostgreSQL 18 ← prisma/migrations/0000–0004                  │
│    CHECK constraints · composite indexes · audit immutability triggers │
└───────────────────────────────────────────────────────────────────────┘
```

### Transaction and audit flow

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

### Domain engines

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

### Database invariants

- `0000_init_schema` — 41 models / 31 enums, all `NUMERIC(20,2)` money, `NUMERIC(18,4)` prices/FX, `NUMERIC(15,3)` kg; `customer_payments` + `payable_settlements` split out of the legacy `payment_records`.
- `0001_financial_constraints.sql` — CHECK constraints (positive qty/amount, export NGN identity `ngn_value = usd_value * fx_rate`, stock-count variance identity `variance_kg = system_qty_kg − counted_qty_kg`, non-negative NBV), composite indexes, views (`v_corporate_payable_position`, `v_clean_inventory_movements`, `v_waste_inventory_movements`).
- `0002_phase2_extensions` — powder milling, export ledger + document vault, imprest accounts, ticket→instruction link, FX approval columns.
- `0003_phase2_constraints.sql` — audit immutability (`trg_audit_logs_immutable` blocks UPDATE/DELETE; `trg_audit_logs_no_truncate` blocks TRUNCATE), additional CHECKs.
- `0004_legacy_etl_support/migration.sql` — `users.must_change_password`; `stock_reconciliations.stock_count_id` nullable + `is_opening_stock` + `waste_grade` (WASTE-stage postings must name their grade); refreshed `v_waste_inventory_movements` including signed WASTE reconciliations.

### Role-based access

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

### Financial fail-safe

- Every page loader returns `runQuery(fn, context)` → `{ ok:true, data } | { ok:false, error }`.
- On failure the page renders `<DataUnavailable message="…" detail={error} />` — an explicit red **DATA UNAVAILABLE** banner. No `₦0`, no `0 kg`.
- `src/app/(dashboard)/error.tsx` catches thrown render errors with the same message and a Retry button.
- `loading.tsx` renders skeleton cards during navigation.

## Security and accounting controls

The application treats authorization and accounting integrity as server-side
concerns:

- **Authentication** uses signed sessions with configurable expiry. Login
  accepts email or staff code; password reset and forced password-change flows
  are supported.
- **Authorization** is enforced at the page, Server Action, and navigation
  layers through `DIRECTOR`, `CFO`, `HOD`, and `OPERATIONS_STAFF`.
- **Validation** uses Zod schemas before an action enters a database
  transaction.
- **Auditability** records the actor, role, entity, action, and before/after
  values in the same transaction as the business write. Database triggers
  prevent audit-log updates, deletes, and truncation.
- **Financial precision** uses PostgreSQL `NUMERIC` and `decimal.js`; money,
  FX, and physical quantities are not calculated with JavaScript floating-point
  arithmetic.
- **Fail-safe reporting** renders an explicit `DATA UNAVAILABLE` state when a
  query or required rate is unavailable rather than displaying zero-valued
  financial data.
- **Database invariants** enforce positive quantities, currency identities,
  stock-count variance identities, non-negative asset carrying values, and
  other ledger constraints in SQL.

Production deployments should use HTTPS, a secret manager, restricted
database credentials, encrypted backups, least-privilege storage credentials,
and a separate database from development or migration testing.

---

## Repository map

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

## Testing and verification

| Check | Result |
| --- | --- |
| `prisma validate` | ✅ passes |
| Migrations 0000–0004 on live DB | ✅ 34 tables, 10 views, audit triggers active |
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

## Project history: Phase 1 → Phase 2

- Replaced 16 Phase-1 placeholder pages with the full 45-route business application.
- Added 5 pure domain engines + vitest coverage; wired them into the Control Center, stock/liquidity dashboards, supplier 360 and closing pack.
- Added session-backed auth (signed cookie, staff-code or email login, password reset tokens, profile/password change).
- Added `runQuery`/`DataUnavailable` fail-safe contract across every page, and `error.tsx`.
- Added 7 Server Action modules (auth, procurement, factory, sales, treasury, finance, admin) — all transactional with audit rows.
- Added `(print)` route group: 6 A4 documents with letterhead, signature blocks, `no-print` toolbars, `@media print` chrome stripping.
- Added `DB_POOL_MAX` knob in `db.ts` for the single-connection dev socket.

---

## Project history: Phase 2b

- **FX engine**: DB-backed `getClosingFxRate` (throws `DataUnavailableException` instead of falling back to 1) and time-weighted `getPeriodAverageFxRate`.
- **Inventory engine**: multi-product `computeInventoryPosition` over one grouped CTE (RAW + CLEAN + WASTE, waste by-grade), signed balances never clamped, yield/waste/unaccounted %, `getProductAuditTrail` (paginated).
- **Costing engine**: IAS 2 `assignCleanCost` (no clamp to raw AVCO), output-share conversion allocation, `getPeriodCosting`, `DISPATCH_REVENUE_MISMATCH` control.
- **Supplier ledger**: grouped `getSupplierPositions` / `getSupplierStatement`.
- **New receivables-payables engine**: aging buckets, PO pipeline, corporate payable split.
- **Valuation engine**: `getValuationPayload` orchestration with dynamic bridge identity check and IAS 2 income statement.
- **Auth**: `getCurrentUser`, `requireAuth`, `requireRole`, `authenticateUser` (scrypt + migrated bcrypt, transparent upgrade), `must_change_password` flow; `recordAuditLog` service.
- **ETL**: `scripts/etl-mysql-to-pg.ts` + pure `scripts/etl-legacy.ts`; migration `0004`.
- **Tests**: `tests/financial-engines.test.ts` (8 mandatory scenarios + supporting engine assertions) and `tests/etl-legacy.test.ts`; total 82.

## Documentation

The [`docs/`](./docs) directory contains design and audit material that
explains the implementation in more detail:

- [`PHASE2_BLUEPRINT.md`](./docs/PHASE2_BLUEPRINT.md) — architecture, schema,
  SQL CTE, RBAC, and delivery blueprint;
- [`ACCOUNTING_FORMULA_AUDIT.md`](./docs/ACCOUNTING_FORMULA_AUDIT.md) —
  accounting formula review;
- [`SYSTEM_AUDIT_FINDINGS.md`](./docs/SYSTEM_AUDIT_FINDINGS.md) — system audit
  findings and follow-up context;
- [`REMAINING_GAPS_MATRIX.md`](./docs/REMAINING_GAPS_MATRIX.md) — known gaps
  and remaining implementation work;
- [`CONCURRENCY_TESTS.md`](./docs/CONCURRENCY_TESTS.md) — concurrency and
  locking test notes;
- [`PO_PAYMENT_FORENSICS.md`](./docs/PO_PAYMENT_FORENSICS.md) — purchase-order
  and payment reconciliation findings;
- [`EXECUTIVE_DASHBOARD_REVIEW.md`](./docs/EXECUTIVE_DASHBOARD_REVIEW.md) —
  review of the CFO Financial Control Center (design, calculation, UX), its
  §5 prioritised fix list, and the three remediation passes with their
  verified before/after figures.

When changing a financial rule, update the relevant domain test and the
associated audit or design document in the same change.

## Deployment notes

1. Provision PostgreSQL and create separate runtime and migration credentials
   where the hosting model supports it.
2. Configure secrets from a secret manager; do not copy demo `.env` values
   into production.
3. Run `npm ci`, generate Prisma, deploy committed migrations, and apply the
   financial constraint SQL.
4. Build the application and start it with `npm run start`.
5. Verify login, role restrictions, database connectivity, FX-rate
   availability, report rendering, and print routes before opening access.
6. Configure encrypted database backups and test restoration separately from
   the application backup-download feature.

The application expects a writable database connection at startup and does
not replace an operational backup, monitoring, alerting, or disaster-recovery
process. Review the current migration and verification status before
deploying a new release.
