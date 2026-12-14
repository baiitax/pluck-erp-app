# Phase 2b — Calculation Engines, RBAC Auth/Audit, Forensic ETL & Parity Tests

Companion to `README.md` and `docs/PHASE2_BLUEPRINT.md`. Describes the modules
added after the 45-route Phase 2 build: the DB-backed engines, the MySQL →
PostgreSQL ETL, the hardened auth layer and the automated accounting parity
suite.

---

## 1. Module map

```
src/services/
  errors.ts                     AccountingException, DataUnavailableException, ExceptionCode
  fx-engine.ts                  pure resolveFx + DB getClosingFxRate / getPeriodAverageFxRate
  inventory-engine.ts           pure computeMovements + computeInventoryPosition, getInventoryPosition, getProductAuditTrail
  costing-engine.ts             pure rawAvco/costRun/assignCleanCost, getPeriodCosting
  supplier-ledger-engine.ts     pure computeSupplierLedger, getSupplierPositions, getSupplierStatement
  receivables-payables-engine.ts computeReceivables, computeCorporatePayables + loaders
  valuation-engine.ts           pure computeEnterpriseValuation + getValuationPayload orchestration
  audit-service.ts              recordAuditLog(tx, …), recordAuditLogMany

src/lib/
  auth.ts                       signed cookie + getCurrentUser / requireAuth / requireRole / authenticateUser
  password.ts                   scrypt hash/verify + bcrypt ($2a/$2b/$2y) verify + legacy upgrade
  session.ts                    page/action guards (unchanged)

scripts/
  etl-mysql-to-pg.ts            idempotent MySQL → PostgreSQL ETL runner
  etl-legacy.ts                 pure cleansing rules (unit-tested, no I/O)

tests/
  financial-engines.test.ts     8 mandatory parity scenarios + supporting assertions
  etl-legacy.test.ts            legacy anomaly rules
  fixtures/legacy-dump.json     offline dump exercising every anomaly
```

All DB-backed functions import `@/lib/db` **lazily** (inside the function), so
importing a service for pure unit tests never constructs a Prisma client and
never needs `DATABASE_URL`. Money/weight maths is always `Decimal`; no `number`
touches currency or mass.

---

## 2. Engine API reference

### 2.1 FX — `src/services/fx-engine.ts`

| Function | Behaviour |
| --- | --- |
| `resolveFx(rates, {reportingDate, periodStart, periodEnd})` | pure; spot/closing/average from a pre-loaded history |
| `timeWeightedAverageFx(rates, start, end)` | pure; each rate weighted by the days it was in force |
| `getClosingFxRate(asOfDate)` | latest `fx_rates.effective_date <= asOf`; **throws `DataUnavailableException`** if none — never returns 1 |
| `getPeriodAverageFxRate(start, end)` | time-weighted average; falls back to `getClosingFxRate(end)` if no rate inside the window |

### 2.2 Inventory — `src/services/inventory-engine.ts`

`computeInventoryPosition(products, movements, {start,end}, {raiseOnDeficit})` is
the pure reducer over **all** movements (it splits opening vs in-period itself):

- **RAW**: `opening + purchases − rawUsed + reconciliation = closing`
- **CLEAN**: `opening + cleanOutput ± transfers ± powder − dispatches + reconciliation = closing`
- **WASTE**: per grade, `opening + generated − sold + reconciliation = closing` (8 by-product columns), summed to a stage total

Each product row carries `yieldPct`, `wastePct`, `unaccountedPct`, `unaccountedKg`,
`reconciliationCount` and an `exceptions[]` list:

| Code | When |
| --- | --- |
| `NEGATIVE_STOCK` | RAW or CLEAN closing < 0 — **never clamped** |
| `NEGATIVE_WASTE` | a waste grade closing < 0 |
| `MASS_BALANCE_GAP` | clean + waste generated > raw used for the period |
| `RECONCILIATION_VARIANCE` | a PENDING / REJECTED reconciliation exists (does not move stock) |

`getInventoryPosition(start,end)` runs **one** grouped CTE (`INVENTORY_POSITION_SQL`
— a `UNION ALL` movement extract) and reduces it in JS. `getProductAuditTrail(productId,
start, end, {page,pageSize})` returns paginated movement rows + opening-by-stage.

### 2.3 Costing — `src/services/costing-engine.ts`

`assignCleanCost({ rawConsumedKg, rawAvcoPerKg, directFactoryPoolNgn, cleanGeneratedKg, wasteGeneratedKg, wasteNrvPerKg })`:

```
rawCost        = rawConsumedKg      × rawAvcoPerKg
conversion     = directFactoryPool  (allocated to the product)
wasteNrvCredit = wasteGeneratedKg   × wasteNrvPerKg
netCost        = rawCost + conversion − wasteNrvCredit
cleanUnitCost  = netCost ÷ cleanGeneratedKg        (NOT clamped to rawAvco)
```

`getPeriodCosting(start,end)` (a bounded number of grouped queries, no per-product loop)
returns per-product raw AVCO, conversion allocation (DIRECT_FACTORY split by
clean-output share), clean unit cost, dispatch-matched COGS, closing valuations,
and exceptions (`DISPATCH_REVENUE_MISMATCH` for approved/completed POs in the
period with no dispatch — PO tonnage is **never** substituted for missing
dispatch).

### 2.4 Supplier ledger — `src/services/supplier-ledger-engine.ts`

`computeSupplierLedger(advances, deliveries)` is pure. `getSupplierPositions(endDate)`
loads every supplier in two grouped queries. `getSupplierStatement(supplierId,
start, end)` returns opening/closing advance and creditor balances with a
running statement.
`prepaidAdvance = max(netAdvances − delivered, 0)`, `tradeCreditor = max(delivered − netAdvances, 0)`.

### 2.5 Receivables / payables — `src/services/receivables-payables-engine.ts`

`computeReceivables(rows, asOf, closingFx, {onOrBefore})`:

- A/R = APPROVED/COMPLETED POs up to the date, net of receipts (in the PO currency).
- **PENDING POs are NOT receivables** — returned as `poPipeline`.
- Aging buckets: `CURRENT / 1–30 / 31–60 / 61–90 / 90+` by PO date → asOf.
- Over-payment raises an `OVER_PAYMENT` exception.

`computeCorporatePayables(rows, asOf)`: `principal + markup − settlements` split
into `currentPayablesNgn`, `overduePayablesNgn`, `maturing30DaysNgn`.

### 2.6 Valuation — `src/services/valuation-engine.ts`

`getValuationPayload(periodStart, periodEnd, reportingDate, {season,label})` calls the
sub-engines with `Promise.all` and returns:

- `balanceSheet` — bank balances, trade receivables, inventories (kg + value),
  supplier advances, investments, fixed assets, corporate payables (+ overdue /
  maturing-30), trade creditors, total assets/payables, net working capital.
- `valuation` — the strict asset-backed EV (`computeEnterpriseValuation`).
- `bridge` + `bridgeCheck` — `totalAssets − totalPayables − EV` computed (never
  hardcoded); `ties === true` when the residual is zero.
- `incomeStatement` — net export revenue, COGS (raw + conversion − waste NRV),
  gross profit, export logistics, admin overhead, director draw, operating and
  net profit.
- `monthly` trend, `aging`, and consolidated `exceptions`.

---

## 3. Auth & audit

`src/lib/auth.ts`:

- `getCurrentUser()` — verifies the signed cookie **and** re-reads the user row
  (role, `isActive`, `mustChangePassword` are DB-authoritative).
- `requireAuth()` — throws `UNAUTHENTICATED`.
- `requireRole(allowedRoles)` — throws `FORBIDDEN`.
- `authenticateUser(identifier, password)` — verifies scrypt **or** migrated
  bcrypt (`$2a/$2b/$2y`); transparently re-hashes a bcrypt password with scrypt
  and forces `mustChangePassword`.
- `setUserPassword(userId, newPassword)` — atomic password set + clear flag.

Login redirects to `/profile?forcePassword=1` when `mustChangePassword` is set;
`/profile` shows a banner and clears the flag on the next password change.

`src/services/audit-service.ts`:

```ts
await db.$transaction(async (tx) => {
  await tx.stockPurchase.update({ ... });
  await recordAuditLog(tx, {
    actorId: session.userId, actorRole: session.role,
    entityType: 'STOCK_PURCHASE', entityId: id, action: 'APPROVE',
    before, after,
  });
});
```

Rows land in the append-only `audit_logs` table (BEFORE UPDATE/DELETE and
BEFORE TRUNCATE triggers raise). `recordAuditLogMany` batches writes for the ETL.

---

## 4. Forensic ETL — `scripts/etl-mysql-to-pg.ts`

Run:

```bash
npx tsx scripts/etl-mysql-to-pg.ts              # full migration
npx tsx scripts/etl-mysql-to-pg.ts --dry-run    # classify only, no writes
npx tsx scripts/etl-mysql-to-pg.ts --only=users,stock_sheet
npx tsx scripts/etl-mysql-to-pg.ts --from-json=tests/fixtures/legacy-dump.json
```

Environment: `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE` (default
`pluckag1_erp_system`), `DATABASE_URL`.

### 4.1 Legacy → target tables

| Legacy table | Destination | Notes |
| --- | --- | --- |
| `employee_table` | `users` | role map: `Director`/`Director -- 2`→`DIRECTOR`; `Head of Department`→`HOD`; `Operation Staff`→`OPERATIONS_STAFF`; `CFO`→`CFO`. Password: `$2y$`→`$2b$`; plaintext → bcrypt cost 12 + `must_change_password = true`; empty → random secret + forced change. |
| `product_category` | `products` | grade from name/code; NRV default per grade |
| `supplier_sheet` | `suppliers` | trim, `MU\'AZU`→`MU'AZU`, keep `legacy_supplier_code` |
| `customer_sheet` | `customers` | trim, keep `legacy_customer_code` |
| `bank_accounts` | `bank_accounts` | trim, keep `legacy_bank_code` |
| `stock_sheet` | `stock_purchases` + `stock_reconciliations` | see §4.2 |
| `daily_log_sheet` | `daily_cleaning_logs` + `stock_reconciliations` | see §4.3 |
| `credit_sheet` | `supplier_advances` | see §4.4 |
| `purchase_order` | `purchase_orders` | PO record |
| `payment_records` | `payable_settlements` / `customer_payments` | see §4.5 |
| `expense_cat`, `general_expenses`, `logistics_expenses` | `expense_categories`, `expenses` | see §4.6 |

### 4.2 Opening-stock interception

A `stock_sheet` row whose date is `'0000-00-00'` and/or whose supplier is the
sentinel `'NILL'`, **and** whose description mentions closing/opening stock, is
not a purchase. It is posted to `stock_reconciliations` with
`is_opening_stock = true`, dated **2024-12-31**:

- `'Closing Stock -- Clean'` → `stage = CLEAN`
- `'Closing Stock -- Stone Gum'` → `stage = WASTE`, `waste_grade = STONE_GUM`
- other named by-products → matching `WASTE` grade

Reason text cites the legacy ref, the source supplier/date and explains why it
is not a raw purchase. `stock_count_id` is NULL (migration `0004` allows this).

### 4.3 Negative-adjustment split in daily logs

`splitDailyLog` (pure):

- `raw_qty = 0` → the whole row is a manual reconciliation: non-zero clean → CLEAN
  reconciliation; each non-zero by-product column → WASTE reconciliation for that
  grade (signed).
- production row with any negative by-product cell (e.g. `LOG-260105-780` on
  `2025-08-31` with negative `danger`, `stone_gum`, `grade_3`, `unseen`) → the
  negative cells are stripped out into signed WASTE reconciliations and set to
  `0` on the log; the log keeps non-negative weights only.

`daily_cleaning_logs` is therefore always CHECK-clean (non-negative, clean ≤ raw).

### 4.4 Supplier advance direction

`normaliseAdvanceEntry`: positive → `DISBURSEMENT` (positive amount); negative
(e.g. `−20,000,000.00` on `PLC-CRD-8D261F`) → `REFUND` with a **positive**
`amount_ngn` and `sign = −1` (the ledger applies the sign). Zero → rejected.

### 4.5 payment_records split

`classifyPaymentRecord(payableId, payableRefs, poMatcher)`:

1. `payableId` matches a `corporate_payables.payable_ref` (`Inv-*`/`INV-*`,
   case/separator-insensitive) → `payable_settlements`.
2. otherwise try the PO matcher: exact normalised number → suffix-stripped
   (`/000`, `-000`, `/0`) → digits-only. Handles `7558`, `7556-000`, `7713/000`,
   `26-12897/0`, `2026-001`, `2026-25-55`.
3. otherwise UNMATCHED (reported, never guessed).

After loading receipts, every PO's `payment_status` is recomputed from actual
receipts (`UNPAID | PARTIALLY_PAID | PAID`). USD receipts missing an FX rate
receive the rate effective on the receipt date (noted for audit).

### 4.6 Expense normalisation

`canonicalCategory` merges `'Checking & Scalling'`→`'Checking & Scaling'`,
`'Repairs and Maintainace'`→`'Repairs and Maintenance'`,
`'Data Subscription & Bandwidth'`→`'Data Subscription'`, `'Staff -- Welfare '`→
`'Staff Welfare'`, and assigns a `CostBucket` (`DIRECT_FACTORY`,
`EXPORT_LOGISTICS`, `ADMIN_OVERHEAD`, `DIRECTOR_DRAW`, `OTHER_REVENUE_OFFSET`).
`logistics_expenses` rows are unified into `expenses` with `EXPORT_LOGISTICS`
(the bucket is snapshotted on the row so historic IAS 2 allocations survive).

### 4.7 Idempotency

- Masters upserted on `legacy_code` / natural name.
- Ledger rows checked against an in-memory set of existing natural refs
  (`stock_ref`, `log_ref`, `transaction_ref`, `payment_ref`, `expense_ref`,
  `reconciliation_ref`, `po_number`).
- A bcrypt-hashed user with `must_change_password = true` is not re-hashed on a
  second run.
- Each run appends one `ETL_RUN / ETL_IMPORT` audit row with counters + notes.

---

## 5. Automated parity suite — `tests/financial-engines.test.ts`

| # | Scenario | Assertion |
| --- | --- | --- |
| 1 | Normal raw purchase | 100,000 − 40,000 = 60,000 kg closing raw, no exceptions |
| 2 | Clean production & dispatch | +32,000 − 20,000 = 12,000 kg closing clean, yield 80% |
| 3 | Waste generation & sale | +5,000 − 2,000 = 3,000 kg closing waste, per-grade balances exact |
| 4 | Inter-grade transfer | 4,800 kg GR-II Special → GR-II: 200 / 7,800 kg, transfer nets to 0 |
| 5 | Supplier advance asset | ₦50M funded, ₦40M delivered → ₦10M prepaid, ₦0 creditor |
| 6 | Direct unfunded purchase | ₦20M delivered, ₦5M paid → ₦15M creditor, 1,800 kg RAW in full |
| 7 | Negative stock | 100,000 − 110,000 = **−10,000 kg** raw, `NEGATIVE_STOCK` CRITICAL, never 0 |
| 8 | Seasonal carryover & partial A/R | 30,000 kg Main→Off opening; $155,732 − $108,147 = **$47,585** receivable |

Supporting assertions: IAS 2 clean unit cost (and no clamp to raw AVCO), COGS at
unit cost, time-weighted FX avg, corporate payable current/overdue/maturing-30,
EV identity + bridge tie.

`tests/etl-legacy.test.ts` covers the cleansing rules (text, roles, bcrypt
prefix, dates, opening-stock routing, the `LOG-260105-780` split, advance
sign, payment split with every listed PO format, category merge).

Run: `npx vitest run` (or `npm run test:engines` for the parity scenarios only).

---

## 6. Verification evidence (live)

- `tsc --noEmit` — clean.
- `vitest run` — **82/82** pass (4 files).
- `next build` — 44 dynamic routes compile.
- Production smoke — `/`, `/profile`, `/inventory/reconciliation`,
  `/inventory/daily-cleaning`, `/suppliers`, `/dashboard/stock`,
  `/reports/management`, `/treasury/banks` all 200 with 0 DATA UNAVAILABLE.
- `getValuationPayload` on live data — bridge residual `0.00`, `ties = true`;
  IAS 2 income statement + 12 monthly rows + aging buckets returned.
- ETL against the fixture (live Postgres) — opening stock routed to
  reconciliations (CLEAN 4,000 / WASTE STONE_GUM 1,350), `LOG-260105-780`
  negatives reconciled, `PLC-CRD-8D261F` → REFUND, PO `2026-25-55` →
  PARTIALLY_PAID ($108,147 of $155,732), `Inv-2024-001` → payable settlement,
  orphan suppliers auto-registered, categories merged, re-run idempotent;
  test rows removed and baseline restored.
- Auth — migrated `$2b$12$` hash verifies; seeded scrypt hash verifies;
  wrong passwords rejected.
