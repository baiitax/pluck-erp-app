# Pluck Agro Allied Limited — Phase 2 Architecture Blueprint

Companion to `README.md`. Covers the six deliverables requested for Phase 2:
architecture & data flow, folder/file tree, schema + SQL constraints, domain
services + CTE blueprint, RBAC matrix + typed sidebar nav, and the build/migration
execution plan.

---

## 1. Architecture & data flow

### 1.1 System diagram

```mermaid
flowchart TD
  subgraph Browser["Browser (React 19)"]
    UI["Server-rendered pages<br/>?season=&year= search params"]
    CC["Client islands<br/>PeriodFilter · charts · FormShell<br/>DecisionForm · CleaningLogForm<br/>ExpenseTabs · CostCalculator"]
  end

  subgraph Next["Next.js 16 App Router"]
    RSC["Server Components<br/>src/app/(dashboard) · (print)"]
    AUTH["(auth) routes<br/>login / forgot / reset"]
    SA["Server Actions<br/>src/actions/*.ts"]
    ZOD["zod schemas<br/>src/schemas/index.ts"]
    RBAC["session + RBAC<br/>src/lib/session.ts · rbac.ts"]
    QR["Query layer<br/>src/lib/queries/*.ts"]
    ENG["Domain engines (pure TS)<br/>inventory · costing · supplier-ledger · fx · valuation"]
  end

  subgraph DB["PostgreSQL 18 (Prisma 7 adapter)"]
    TBL["41 tables / 31 enums"]
    CON["CHECK constraints + composite indexes"]
    VIEW["10 views<br/>v_corporate_payable_position · v_clean/waste_inventory_movements"]
    AUD["audit_logs (immutable triggers)"]
  end

  UI --> RSC
  CC -->|"form / useActionState"| SA
  RSC --> RBAC --> QR
  RSC --> QR
  QR --> ENG
  QR --> TBL
  QR --> VIEW
  QR --> CON
  SA --> ZOD --> RBAC --> DB
  SA -->|"writeAudit in same $transaction"| AUD
  SA -->|"revalidatePath()"| RSC
  AUTH --> RBAC
```

### 1.2 Write path (one mutation)

```mermaid
sequenceDiagram
  participant U as User (client form)
  participant A as Server Action
  participant S as session/RBAC
  participant TX as prisma.$transaction
  participant DB as PostgreSQL
  participant R as revalidatePath
  U->>A: submit FormData (useActionState)
  A->>A: schema.safeParse()  → error state on failure
  A->>S: requireActionSession(permission)
  S-->>A: session or throws UNAUTHENTICATED / FORBIDDEN
  A->>TX: open transaction
  TX->>DB: create/update ledger row (NUMERIC strings)
  TX->>DB: INSERT audit_logs (actor, entity, action, before/after JSON)
  TX-->>A: commit
  A->>R: revalidatePath(list + approve queue)
  A-->>U: { ok, message } or { error }
```

### 1.3 Read path & fail-safe

```mermaid
flowchart LR
  Page["Page (Server Component)"] --> Guard["requirePermissionOrRedirect(perm)"]
  Guard -->|missing perm| Denied["redirect /?denied=1"]
  Guard --> Loader["runQuery(fn, context)"]
  Loader -->|ok| Data["DataResult<ok> → render KPIs / charts / tables"]
  Loader -->|error| Banner["<DataUnavailable message detail>"]
  Page -.->|thrown during render| Err["error.tsx → DATA UNAVAILABLE + Retry"]
```

Invariant: a failed query **never** renders `₦0` or `0 kg`. It renders an explicit
red **DATA UNAVAILABLE** banner (`DataUnavailable.tsx`) or the route-level
`error.tsx` boundary.

---

## 2. Folder / file tree

```
pluck-agro-erp/
├── prisma/
│   ├── schema.prisma                              # 41 models · 31 enums
│   ├── seed.ts                                    # idempotent seed + mass-balanced demo ledger
│   └── migrations/
│       ├── 0000_init_schema/migration.sql         # normalized tables, FKs, indexes
│       ├── 0001_financial_constraints.sql         # CHECKs, partial indexes, views
│       ├── 0002_phase2_extensions/migration.sql   # powder milling, export ledger, imprest, tickets→instructions
│       └── 0003_phase2_constraints.sql            # audit immutability triggers + extra CHECKs
├── prisma.config.ts                               # Prisma 7 config (schema, migrations, seed, datasource)
├── next.config.ts
├── tsconfig.json
├── package.json
├── .env.example
├── README.md
├── docs/PHASE2_BLUEPRINT.md
└── src/
    ├── app/
    │   ├── layout.tsx
    │   ├── globals.css                            # --cfo-* tokens, .cfo-card/.cfo-table/.cfo-pill, A4 @media print
    │   ├── (auth)/
    │   │   ├── layout.tsx                         # split-screen shell
    │   │   ├── login/{page.tsx, LoginForm.tsx}
    │   │   ├── forgot-password/{page.tsx, ForgotForm.tsx}
    │   │   └── reset-password/{page.tsx, ResetForm.tsx}
    │   ├── (dashboard)/
    │   │   ├── layout.tsx                         # session + per-role allowedHrefs
    │   │   ├── loading.tsx · error.tsx            # skeleton + DATA UNAVAILABLE boundary
    │   │   ├── page.tsx                           # /  CFO Control Center
    │   │   ├── dashboard/stock/page.tsx
    │   │   ├── dashboard/liquidity/page.tsx
    │   │   ├── reports/management/page.tsx
    │   │   ├── reports/closing-year/page.tsx
    │   │   ├── suppliers/{page.tsx, [id]/page.tsx}
    │   │   ├── procurement/stock-purchases/{page.tsx, approve/page.tsx}
    │   │   ├── procurement/supplier-advances/page.tsx
    │   │   ├── inventory/products/page.tsx
    │   │   ├── inventory/daily-cleaning/{page.tsx, approve/page.tsx}
    │   │   ├── inventory/transfers/page.tsx
    │   │   ├── inventory/stock-counts/page.tsx
    │   │   ├── inventory/reconciliation/page.tsx
    │   │   ├── tools/cost-calculator/page.tsx
    │   │   ├── customers/{page.tsx, [id]/page.tsx}
    │   │   ├── sales/{purchase-orders, approve-po, customer-payments, waste-sales}/page.tsx
    │   │   ├── logistics/dispatches/page.tsx
    │   │   ├── logistics/export-ledger/page.tsx
    │   │   ├── treasury/{banks, fx-rates, bank-instructions, imprest, investments, fixed-assets}/page.tsx
    │   │   ├── finance/{expenses, payables}/page.tsx
    │   │   ├── governance/tickets/page.tsx
    │   │   ├── settings/users/page.tsx
    │   │   └── profile/page.tsx
    │   └── (print)/                               # A4 documents, no chrome
    │       ├── layout.tsx
    │       ├── logistics/dispatches/[id]/waybill/page.tsx
    │       ├── procurement/stock-purchases/[id]/po/page.tsx
    │       ├── suppliers/[id]/statement/page.tsx
    │       ├── treasury/bank-instructions/[id]/print/page.tsx
    │       ├── reports/management/print/page.tsx
    │       └── reports/closing-year/print/page.tsx
    ├── actions/                                   # all 'use server'
    │   ├── auth.ts            # login, logout, forgot, reset, updateProfile
    │   ├── procurement.ts     # stock purchase create/approve, supplier advance, supplier
    │   ├── factory.ts         # cleaning log, transfer, powder milling, stock count, reconciliation, expense category
    │   ├── sales.ts           # purchase order, customer payment, dispatch, waste sale, customer
    │   ├── treasury.ts        # fx, bank closing, bank instruction, imprest, investment, fixed asset, payable, settlement, expense
    │   ├── finance.ts         # batch expenses, expense decision, tickets
    │   └── admin.ts           # users + active toggle
    ├── components/
    │   ├── ui/                # DataUnavailable · DataTable · Kpi · PageHeader · Pill · Money · PeriodFilter · Section · PrintButton · PrintToolbar
    │   ├── charts/            # ChartFrame · RevenueCogsChart · InventoryDoughnut · FxChart · ThroughputChart · ExpenseBucketChart
    │   ├── forms/             # FormShell · FormField (Field/TextInput/Select/TextArea) · SubmitButton · DecisionForm · CleaningLogForm · ExpenseTabs · CostCalculator · RepriceForm
    │   └── layout/            # Sidebar · Topbar · DashboardShell
    ├── lib/
    │   ├── db.ts              # PrismaPg adapter, DB_POOL_MAX knob
    │   ├── money.ts           # Decimal.js wrappers, toMoneyString/toRateString/toKgString
    │   ├── period.ts          # season/year resolution, monthsBetween
    │   ├── data-result.ts     # runQuery / unwrap / DataResult<T>
    │   ├── auth.ts · password.ts   # signed cookie session, scrypt password hash
    │   ├── session.ts         # requireSessionOrRedirect / requirePermissionOrRedirect / requireActionSession
    │   ├── rbac.ts            # 4 roles × 54 permissions
    │   ├── audit.ts           # writeAudit(tx, …)
    │   ├── nav.ts             # 6 sections, typed NavIconName
    │   └── queries/           # inventory · dashboard · finance · customers
    ├── schemas/index.ts       # 31 zod schemas
    ├── services/
    │   ├── errors.ts                    # AccountingException, ExceptionCode
    │   ├── inventory-engine.ts          # 4 SQL CTE constants + computeMovements + splitOpeningFromMovements
    │   ├── costing-engine.ts            # rawAvco · costRun · cleanAvcoPool · dispatchCogs · contractMargin
    │   ├── supplier-ledger-engine.ts    # computeSupplierLedger
    │   ├── fx-engine.ts                 # resolveFx · revalueUsdAtClosing · realisedFxGainLoss
    │   └── valuation-engine.ts          # computeEnterpriseValuation · valuationBridge · valuationTiesOut
    └── generated/prisma/      # Prisma client output (git-ignored)
```

---

## 3. Schema & SQL constraints

### 3.1 Model groups (41 models / 31 enums)

| Group | Models |
| --- | --- |
| Identity & RBAC | `User`, `AuditLog`, `PasswordResetToken`, `ApprovalTicket` |
| Masters | `Product`, `ProductCleanPrice`, `ProductCostTemplate`, `Supplier`, `Customer`, `BankAccount`, `ExpenseCategory`, `ImprestAccount` |
| Procurement | `StockPurchase`, `SupplierAdvance` |
| Factory | `DailyCleaningLog`, `CleanProductTransfer`, `PowderMillingLog`, `StockCount`, `StockReconciliation` |
| Sales & Logistics | `PurchaseOrder`, `CustomerPayment`, `Dispatch`, `WasteSale`, `ExportLedger`, `ExportDocument` |
| Treasury & Assets | `FxRate`, `BankClosingBalance`, `BankInstruction`, `ImprestTransaction`, `CorporatePayable`, `PayableSettlement`, `FixedAsset`, `Investment` |
| Expenses | `Expense` |

Precision conventions (zero `Float`/`Double` anywhere):

- Money totals & balances — `NUMERIC(20, 2)`
- Unit prices, FX rates, investment quantities — `NUMERIC(18, 4)`
- Physical mass — `NUMERIC(15, 3)` in canonical **kg**
- Per-kg NRV / benchmarks — `NUMERIC(12, 2)`

### 3.2 SQL constraint migrations

**`0001_financial_constraints.sql`** — representative CHECKs:

| Table | Constraint |
| --- | --- |
| `stock_purchases` | `qty_kg > 0`, `unit_cost_ngn >= 0`, `total_ngn = round(qty_kg * unit_cost_ngn, 2)` |
| `daily_cleaning_logs` | `raw_used_kg > 0`, `clean_output_kg >= 0`, every by-product `>= 0`, `clean + Σ by-products <= raw` (mass balance) |
| `stock_counts` | `variance_kg = system_qty_kg - counted_qty_kg` |
| `purchase_orders` | `qty_kg > 0`, `unit_price > 0`, `total_amount = round(qty_kg * unit_price + freight_amount, 2)` |
| `export_ledger` | `ngn_value = round(usd_value * fx_rate, 2)` |
| `fixed_assets` | `net_book_value_ngn = greatest(acquisition_cost - accumulated_depreciation - impairment, 0)` |
| `corporate_payables` | `principal_ngn >= 0`, `markup_ngn >= 0` |

Views: `v_corporate_payable_position`, `v_clean_inventory_movements`,
`v_waste_inventory_movements`, plus 7 helper views.

**`0003_phase2_constraints.sql`** — audit immutability:

```sql
CREATE FUNCTION fn_audit_logs_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% rejected)', TG_OP;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_immutable
  BEFORE DELETE OR UPDATE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION fn_audit_logs_immutable();

CREATE TRIGGER trg_audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION fn_audit_logs_immutable();
```

---

## 4. Domain services — interfaces & SQL CTE blueprint

### 4.1 Inventory engine (single-query CTE, no clamping)

```ts
export function computeMovements(
  stage: 'RAW' | 'CLEAN' | 'WASTE',
  opening: Map<string, { qtyKg: string }>,
  movements: readonly StockMovement[],
  opts?: { raiseOnDeficit?: boolean },
): MovementSummary;   // per-product opening + inflow - outflow = closing;
                      // raises AccountingException on negative closing (never Math.max(0,…))
```

CTE blueprint (one of `RAW_MOVEMENTS_SQL` / `CLEAN_MOVEMENTS_SQL` / `WASTE_MOVEMENTS_SQL`):

```sql
WITH movements AS (
  SELECT 'PURCHASE' AS movement_type, sp.id AS source_id, sp.stock_ref AS source_ref,
         sp.purchase_date AS movement_date, sp.product_id, sp.qty_kg
  FROM stock_purchases sp WHERE sp.status = 'APPROVED'
    AND sp.purchase_date >= $1::date AND sp.purchase_date < $2::date
  UNION ALL
  SELECT 'CLEANING_OUT', l.id, l.log_ref, l.production_date, l.product_id, -l.raw_used_kg
  FROM daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
    AND l.production_date >= $1::date AND l.production_date < $2::date
  UNION ALL
  SELECT 'RECON_ADJUST', r.id, r.reconciliation_ref, r.created_at::date, r.product_id, r.adjustment_qty_kg
  FROM stock_reconciliations r WHERE r.status = 'POSTED'
    AND r.created_at::date >= $1::date AND r.created_at::date < $2::date
)
SELECT p.id AS product_id, p.legacy_code, p.name, p.grade,
       m.movement_type, m.source_id, m.source_ref, m.movement_date, m.qty_kg::text
FROM movements m JOIN products p ON p.id = m.product_id
ORDER BY m.movement_date, m.source_id;
```

`OPENING_BALANCE_SQL` computes everything before `$1` with the same union logic
so `Closing = Opening + Σ movements` ties to the bin card, and any deficit is
surfaced as an exception row on the dashboards.

### 4.2 Costing engine (IAS 2 AVCO + waste NRV offset)

```ts
costRun({
  rawUsedKg, cleanOutputKg, rawAvcoPerKg,
  periodConversionPoolNgn, periodTotalCleanOutputKg,
  byProducts, nrvPerKg,
}) → {
  rawCostNgn, conversionAllocatedNgn, byProductNrvCreditNgn,
  netCleanCostNgn, cleanUnitCostPerKg, yieldPct, wastePct,
  unexplainedGapKg, byProductBreakdown,
}
// netCleanCost = rawCost + conversionAllocated - byProductNrvCredit
// conversionAllocated = pool × (this run clean kg / period clean kg)
```

Also exposes `rawAvco`, `cleanAvcoPool`, `dispatchCogs(qtyKg, cleanAvcoPerKg)`,
`contractMargin` (returns `fobUsdPerMt` breakeven).

### 4.3 Supplier ledger engine

```ts
computeSupplierLedger(advances, deliveries) → {
  prepaidAdvanceNgn,      // asset: net advances - approved deliveries when positive
  tradeCreditorNgn,       // liability: approved deliveries - net advances when positive
  totalDeliveredNgn, totalAdvancesNetNgn, totalDeliveredKg,
  statement,              // chronological interleaved entries with running balances
  exceptions,             // flags negative net advances
}
```

### 4.4 FX engine

```ts
resolveFx(rows, { reportingDate, periodStart, periodEnd }) → {
  spot, closing, average, asOf,
}
revalueUsdAtClosing(amountUsd, bundle) → Decimal
realisedFxGainLoss(amountUsd, rateAtReceipt, rateAtSettlement) → Decimal
unrealisedFxRevaluation(amountUsd, rateAtBooking, rateAtClosing) → Decimal
```

### 4.5 Valuation engine

```ts
computeEnterpriseValuation(input) → {
  fixedAssetsNgn, inventoriesNgn, supplierCreditNgn, bankBalancesNgn,
  receivablesNgn, investmentsNgn, corporatePayablesNgn, tradeCreditorsNgn,
  totalAssetsNgn, totalLiabilitiesNgn, enterpriseValueNgn,
}
// EV = (Fixed Assets + Inventories + Supplier Credit + Bank + Receivables + Investments)
//      - (Corporate Payables + Trade Creditors)
valuationBridge(v) → Array<{ label, amountNgn, kind: 'ADD'|'SUB', runningNgn }>
valuationTiesOut(v) → boolean   // asserts Assets - Liabilities = EV
```

---

## 5. RBAC matrix & typed sidebar nav

### 5.1 Permission matrix (4 roles × 54 permissions)

```
Permission family                         DIRECTOR  CFO  HOD  OPS
─────────────────────────────────────────────────────────────────────
master.read / master.write                  ✓✓     ✓✓   ✓·    ✓·
stock.read / capture / approve              ✓✓✓    ✓✓✓  ✓✓✓   ✓✓·
advances.read / capture / approve           ✓✓✓    ✓✓✓  ✓✓·   ✓··
cleaning.read / capture / approve           ✓✓✓    ✓✓✓  ✓✓✓   ✓✓·
transfers.read / capture                    ✓✓     ✓✓   ✓✓    ✓✓
reconciliation.read / capture / approve     ✓✓✓    ✓✓✓  ✓··   ✓··
po.read / capture / approve                 ✓✓✓    ✓✓✓  ✓·    ✓··
payments.read / capture                     ✓✓     ✓✓   ✓·    ··
dispatches.read / capture                   ✓✓     ✓✓   ✓✓    ✓✓
waste.read / capture                        ✓✓     ✓✓   ✓✓    ✓✓
banks.read / write                          ✓✓     ✓✓   ✓·    ··
fx.read / write / fx.approve                ✓✓✓    ✓✓✓  ✓··   ···
instructions.read / create / approve        ✓✓✓    ✓✓✓  ✓·    ···
imprest.read / capture                      ✓✓     ✓✓   ✓✓    ✓✓
investments.read / write                    ✓✓     ✓✓   ✓·    ··
assets.read / write                         ✓✓     ✓✓   ✓·    ··
expenses.read / capture / approve           ✓✓✓    ✓✓✓  ✓✓✓   ✓✓·
payables.read / write / settlements.capture ✓✓✓    ✓✓✓  ✓··   ···
reports.view / export_audit / audit_view    ✓✓✓    ✓✓✓  ✓··   ✓··
tickets.create / approve                    ✓✓     ✓✓   ✓✓    ✓·
customers.write / suppliers.write           ✓      ✓    ✓     ·
users.manage                                ✓      ·    ·     ·
```

(✓ = granted, · = denied. `reports.audit_view` belongs to CFO and DIRECTOR.)

### 5.2 Typed sidebar nav (`src/lib/nav.ts` → `Sidebar.tsx`)

```ts
export type NavIconName = 'dashboard' | 'stock' | 'liquidity' | … | 'profile';
export interface NavItem {
  label: string; href: string; icon: NavIconName;
  permission?: Permission; badge?: 'pending' | 'new';
}
export const NAV_SECTIONS: readonly NavSection[] = [
  { id:'control-center', title:'Executive Analytics', icon:'dashboard', items:[
      { label:'CFO Control Center', href:'/', icon:'dashboard', permission:'reports.view' },
      { label:'Stock & Milling',   href:'/dashboard/stock', icon:'milling', permission:'stock.read' },
      { label:'Liquidity',         href:'/dashboard/liquidity', icon:'liquidity', permission:'reports.view' },
      { label:'Management Report', href:'/reports/management', icon:'report', permission:'reports.view' },
      { label:'Closing Year Pack', href:'/reports/closing-year', icon:'closing', permission:'reports.view' },
  ]},
  { id:'procurement', title:'Procurement & Suppliers', icon:'supplier', items:[ … ] },
  { id:'factory',     title:'Milling & Warehouse',      icon:'cleaning', items:[ … ] },
  { id:'sales',       title:'Sales & Export',           icon:'customer', items:[ … ] },
  { id:'treasury',    title:'Treasury & Capital',       icon:'bank',     items:[ … ] },
  { id:'governance',  title:'Finance & Governance',     icon:'expense',  items:[ … ] },
];
```

`Sidebar.tsx` maps each `NavIconName` to a `react-icons/bs` component, filters
sections by the `allowedHrefs` prop computed in `(dashboard)/layout.tsx` via
`can(role, item.permission)`, and renders collapsible sections with
`aria-current` on the active route.

---

## 6. Build & migration execution plan (sequential)

| Step | Command / action | Expected result |
| --- | --- | --- |
| 1 | `npx prisma validate` | schema valid (41 models, 31 enums) |
| 2 | `npx prisma migrate deploy` | 0000→0003 applied; 34 tables, 10 views |
| 3 | `psql -f prisma/migrations/0001_financial_constraints.sql` (or `npm run db:constraints`) | CHECKs, composite indexes, views installed |
| 4 | `npm run db:seed` | idempotent seed — RAW 671,874 kg · CLEAN 59,810 kg · WASTE 40,461 kg |
| 5 | `npm run test` | vitest 33/33 (money + 5 engines) |
| 6 | `npm run typecheck` | `tsc --noEmit` clean |
| 7 | `npm run build` | 45 routes compile, 0 errors |
| 8 | `npm start` → smoke test all 45 routes | every route HTTP 200, 0 DATA UNAVAILABLE banners |
| 9 | RBAC click-through | OPS denied admin/treasury-approve; HOD denied user admin & PO approve |
| 10 | Write-path E2E | create stock purchase → PENDING → approve → APPROVED + two audit rows |

### Verified against the live dev database (this build)

- `prisma validate` ✅ · migrations 0000–0003 ✅ · seed ✅
- `vitest run` ✅ **33/33**
- `tsc --noEmit` ✅ clean
- `next build` ✅ **45 routes**
- production server smoke test ✅ 45/45 HTTP 200, zero fail-safe banners
- RBAC redirects ✅ (OPS → denied on `/settings/users`, `/treasury/banks`, `/sales/approve-po`, `/inventory/daily-cleaning/approve`; HOD → denied on `/settings/users`, `/sales/approve-po`)
- Server Action E2E ✅ `STK-2026-0073` created (PENDING, ₦11,250,000) → audit `STOCK_PURCHASE/CREATE/CFO` → approved (APPROVED, `approved_by` set) → audit `STOCK_PURCHASE/APPROVE/CFO`


---

## 7. Phase 2b companion

For the post-build additions — DB-backed calculation engines (`computeInventoryPosition`,
`assignCleanCost`, `getPeriodCosting`, `getSupplierPositions`,
`computeReceivables`/`computeCorporatePayables`, `getValuationPayload`), the
hardened auth layer (`getCurrentUser`/`requireAuth`/`requireRole`/`authenticateUser`),
`recordAuditLog`, the idempotent forensic MySQL→PostgreSQL ETL
(`scripts/etl-mysql-to-pg.ts`), migration `0004`, and the 82-test suite — see
[`docs/PHASE2B_ENGINES_ETL.md`](./PHASE2B_ENGINES_ETL.md).
