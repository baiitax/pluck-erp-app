# Phases 4–6: route and control gap matrix

**Audit date:** 2026-12-14. **Status: NOT COMPLETE / NOT APPROVED FOR GO-LIVE.** This is a source-code audit, not a completed end-to-end, browser, concurrent-writer or security certification. `COMPLETE` means the specific item identified has been implemented and verified to the extent stated; `PARTIAL` means present but incomplete, unsafe, unverified or not specification-conformant; `MISSING` means no implementation was found. Page classifications apply to the whole requested page, not merely whether the route renders. An action's transaction is not proof its concurrency or cross-module invariants hold. `writeAudit(tx, ...)` and `recordAuditLog(tx, ...)` both write audit rows, but snapshot completeness still requires review.

## Local rebuild and forensic controls

| Item | Status | Evidence / required action |
|---|---|---|
| Three reported customer overpayments | PARTIAL | Seed generator emitted a full receipt followed by a second receipt. User confirmed synthetic disposable data and authorized rebuild; old records were erased by the guarded reset. Fresh local baseline has no excess across 15 POs; verifier exits 0. Historical snapshot: `docs/PO_PAYMENT_FORENSICS.md`. This is not evidence about any real ledger. |
| Purchase-order arithmetic | PARTIAL | Prior seed calculated totals using pre-rounded unit price; the erased synthetic snapshot had 15 mismatches. Rebuilt 16 contracts pass stored-field arithmetic. ETL rejects mismatches. Three **legacy** orders (`0001`, `2026-001`, `2026-002`) differ from `contractTotal()` by cents/dollars and are **classified** in the anomaly register (`src/lib/legacy-anomaly.ts`, `audit_logs` `LEGACY_ANOMALY_CLASSIFIED`); the verifier excuses only an exact classified pair and no amount moved. Real historical correction still needs evidence and authorization. |
| Receipt transaction | PARTIAL | `createCustomerPaymentAction` locks PO, validates status/currency/bank and computed contract total, checks remaining balance, updates status and audits in one transaction. Real PostgreSQL concurrent receipt action test passes; receipt void/customer-credit allocation and complete FX workflow remain missing. |
| Seed/ETL safety | PARTIAL | Seed is destructive (`TRUNCATE`, temporarily drops audit triggers) and was run only after explicit authorization on confirmed synthetic local data. It requires nonproduction, explicit opt-in, loopback and marker/identity screening; screening is heuristic, not proof that unmarked legacy data is absent. ETL preserves legacy receipt imports and does not enforce current-action concurrency/overpayment rules; it must quarantine/report excess, not fabricate or delete payments. USD receipt no-FX fallback now rejected rather than invented. |
| Cutover verifier | PARTIAL | `scripts/verify-financial-reconciliation.ts` reports roll-forward identities, negative stock, EV, PO arithmetic/payment states and payable states; it fails on actual findings. Current run (2026-12-16): **exit 0, 6 PASS / 0 FAIL** — 4 products × 3 stages, 0 negative stock, EV residual NGN 0.00, 16 POs / 0 unexplained mismatches (3 classified legacy anomalies), 16 PO payment states, 20 corporate payable facilities. `Inv-2025-0002` corrected to `PARTIALLY_SETTLED` (status only, no amount moved) and `payableState()` now derives the label. Inventory identity checks are calculated from the same engine and are not independent reconciliation; **go-live sign-off remains NOT GRANTED** — statuses are not an audit of omitted workflows or all concurrent data changes. |
| Fiscal period enforcement (audit 3.9) | COMPLETE (subject to review) | Migration `0021_fiscal_period_cutoff` adds the `fiscal_periods` register (72 periods, exclusion constraint, bounds check) and `enforce_open_fiscal_period` triggers on 14 dated tables (+5 poultry). Lifecycle OPEN → SOFT_CLOSED → HARD_LOCKED with DIRECTOR-only reopen; `transitionFiscalPeriod` is row-locked, DIRECTOR/CFO only, `PERIOD_<TARGET>` audited; `withSoftClosedOverride` is the only write into SOFT_CLOSED (HARD_LOCKED refuses even the override); `/finance/periods` close register; Topbar pill reads the register. Proven on PGlite PostgreSQL and live (rolled back). Not yet independently reviewed. |
| Feed milling runs (audit 3.10) | COMPLETE (subject to review) | `createFeedMillingRun` (draft: run + PENDING `MILLING_INGREDIENT_ISSUE` lines, no store/ledger movement), `approveFeedMillingRun` (dual control, row locks, AVCO relief, one `MILLING_FEED_OUTPUT` receipt at total batch cost, balanced `millingRunJournalLegs` journal), `rejectFeedMillingRun` (≥3-char reason, cancels issues, reason shown on `/farm/feed-vet`). Queue on `/finance/farm-house`; capture drawer on `/farm/feed-vet`; 32 tests in `tests/feed-milling-and-avco.test.ts`. Live DB currently has 0 runs and 0 raw-feed items, so no end-to-end live approval was exercised. |
| Unattributed farm expense cure (audit 3.11) | COMPLETE | DIRECTOR/CFO `reclassifyUnassignedFarmExpenses` assigns `farm_site_id` to POULTRY_FARM expenses with NULL site, refusing ineligible rows and auditing before/after (`RECLASSIFY_FARM_SITE`). Surfaced on `/finance/farm-house`; 0 rows currently unassigned. |

## Phase 4 — Module C/D batches (2–3 pages each)

| Batch | Route / view | Status | Specific remaining gaps |
|---|---|---|---|
| C1 | `/suppliers` | PARTIAL | Creation present; editable modal, requested filters, full KPI/statement presentation and action-level role/UI consistency need work. |
| C1 | `/suppliers/[id]` | PARTIAL | Supplier engine/statement exists; verify opening/range/running balances, pending callout, full requested details and print behavior against all cases. |
| C1 | `/suppliers/[id]/statement` print | PARTIAL | Existing print route; verify A4, date filters and statement parity. |
| C2 | `/procurement/stock-purchases` | PARTIAL | PENDING and server Decimal total exist; live Decimal form, requested reference, bags/weight sanity checks and complete filters missing. |
| C2 | `/procurement/stock-purchases/approve` | PARTIAL | Decision action now locks purchase and product rows and checks stored arithmetic; real PostgreSQL concurrent same-purchase approval test passes; mandatory rejection reason, batch approval, AVCO/variance and supplier context remain missing. |
| C2 | `/procurement/supplier-advances` | PARTIAL | Record/ledger exists; role-limited page, bank validation, filtered summaries, exact references and concurrency/audit tests needed. |
| D1 | `/inventory/products` | PARTIAL | Clean benchmark create/edit now uses CFO/Director authorization, product-row locking, unique date/currency guard and transactional before/after audit; historical edits require a reason. Unit tests cover authorization, validation and error handling with mocks. Browser and real PostgreSQL concurrency/rollback verification remain outstanding. Product create/edit/deactivation, controlled NRV, cost templates, sparkline and benchmark comparison remain absent. |
| D1 | `/inventory/daily-cleaning` | PARTIAL | Server computes Decimal mass balance/unseen loss and client validates; live stock availability, gauge component, reference, filters, period totals and concurrent tests remain. |
| D1 | `/inventory/daily-cleaning/approve` | PARTIAL | Decision path now locks log and product and revalidates mass balance; stock sufficiency/deficit audit, historical-yield comparison and concurrency tests missing. |
| D2 | `/inventory/transfers` | PARTIAL | Transfers and powder entries exist, but permissions, source availability, parent/product locks, shared concurrency protocol and powder stock accounting need verification. |
| D2 | `/inventory/stock-counts` | PARTIAL | System quantity/variance hidden from OPS on table, but capture still requests and trusts manually entered system quantity; OPS lacks capture permission; DRAFT workflow, bags and authoritative as-of/warehouse ledger snapshot missing. Not a blind-count workflow. |
| D2 | `/inventory/reconciliation` | PARTIAL | Page finance-guarded and posting permission finance-restricted; creation is pending then separate posting, trusts stored variance/user value, no locked authoritative snapshot, automatic IAS 2 valuation or atomic count status transition. |
| D3 | `/tools/cost-calculator` | PARTIAL | Existing calculator uses JS `Number` for weights/currency, lacks required Decimal DTOs/live engine prefills, editable templates, proper template cost basis and print sheet; permission is overly broad. |
| D3 | Shared operations UI | MISSING | `src/components/operations/ApprovalActionModal.tsx`, `MassBalanceGauge.tsx`, `StockAvailabilityBadge.tsx` not found. |
| D3 | `/procurement/stock-purchases/[id]/po` print | PARTIAL | Existing supplemental print route; not independently verified for A4/data accuracy. |

## Phase 5 — Module E batches

| Batch | Route / view | Status | Specific remaining gaps |
|---|---|---|---|
| E1 | `/customers` | PARTIAL | Directory and create form exist; requested search/filter, KPIs, lifecycle edit and buyer distinctions incomplete. |
| E1 | `/customers/[id]` | PARTIAL | Existing account view; full aging periods, tabs, date filter, shipment/FX detail and print need review/implementation. |
| E1 | Customer A4 statement | MISSING | No dedicated customer statement print route/template found. |
| E2 | `/sales/purchase-orders` | PARTIAL | Server Decimal total/PENDING exists; interactive Decimal helper, progress, filtered bank, client margin and edit absent. The rebuilt 15-contract local baseline passes arithmetic. |
| E2 | `/sales/approve-po` | PARTIAL | Role guard and PO lock exist; review modal, warehouse readiness, AVCO margin and full test coverage absent. |
| E2 | `/sales/customer-payments` | PARTIAL | Transaction-side locking/overpay check present; opening FX snapshot, realised FX, void, customer-credit workflow, balance preview absent; a real PostgreSQL concurrent receipt test passes. |
| E3 | `/logistics/dispatches` | PARTIAL | PO/product row locks, 2% ceiling, stock snapshot and audited override implemented; shared locking with all stock-mutating paths, update/cancellation safety, race integration tests and live form missing. |
| E3 | `/logistics/dispatches/[id]/waybill` print | PARTIAL | Awaited params, print route and three signatures exist; requested fourth security escort block, complete gate-pass layout and browser A4 verification missing. |
| E3 | `/logistics/export-ledger` | PARTIAL | Read-only registry exists; validated create/edit actions, document vault write flow and requested summaries absent. |
| E4 | `/sales/waste-sales` | PARTIAL | Historical ledger exists; posting intentionally disabled. Per-product/grade stock lock/validation and atomic bank/imprest proceeds are missing. |
| E4 | Shared sales components | MISSING | Requested `PoFulfillmentProgress`, `AgingBucketBar`, `WaybillPrintTemplate` under `src/components/sales/` not found. |

## Phase 6 — Module F/G batches

| Batch | Route / view | Status | Specific remaining gaps |
|---|---|---|---|
| F1 | `/treasury/banks` | PARTIAL | Single closing upsert, account row lock and transaction audit exist; finance-only page access, atomic batch, full spot-revalued ribbon/history and bank master controls missing. |
| F1 | `/treasury/fx-rates` | PARTIAL | FX create uses transactional advisory lock/audit; finance-only route, sensitivity calculation, chart and concurrent integration tests missing. |
| F2 | `/treasury/bank-instructions` | PARTIAL | Instruction actions exist, but role/enum/types, mandate prose, state transition validation and requested UX are incomplete. `PROCESSED` offered by UI is rejected by `advanceBankInstructionAction`. |
| F2 | `/treasury/bank-instructions/[id]/print` | PARTIAL | Awaited params and two signature blocks exist; finance-only guard, exact mandate types, amount in words, actual metadata, company seal and A4 validation missing. |
| F3 | `/treasury/imprest` | PARTIAL | Basic ledger/action exists; role guard, audited linked bank/waste inflows and approved-cash-expense reconciliation/running float missing. |
| F3 | `/treasury/investments` | PARTIAL | Locked share/lump valuation and liquidation paths exist; full dynamic Decimal UI/native P&L and transaction/action tests missing. |
| F3 | `/treasury/fixed-assets` | PARTIAL | Register with transactional audit/NBV exists; CFO-only page and depreciation, impairment, disposal actions/KPIs missing. |
| G1 | `/finance/expenses` | PARTIAL | Existing tabbed component and batch action; validate all four tabs, bank/imprest source, category management, expense status policy, shared locks and bulk approval. |
| G1 | `/finance/payables` | PARTIAL | Locked settlement/overpayment guard exists; finance-only route, full maturity/repayment UI, void and due-date-derived display/testing missing. Enum uses OUTSTANDING/PARTIALLY_SETTLED/SETTLED, not requested aliases. |
| G2 | `/governance/tickets` | PARTIAL | Create/decision present, but recipient authorization, decision reason, categories, inbox/sent/resolved and prefill shortcuts missing. |
| G2 | `/settings/users` | PARTIAL | Create forces reset, self-deactivation and last-director deactivation guarded; role changes/reset UI, last-director demotion protection and JSON diff/filtering missing. Concurrent lockout testing absent. |
| G2 | Shared mandate/audit components | MISSING | `BankMandatePrintTemplate`, `AuditDiffModal`, amount-in-words formatter not found. |

## Transaction and action inventory

`T+A` = same transaction and audit call observed; this does **not** mean complete before/after snapshots, complete role checks, atomic references, retries or sufficient locks. Classifications are against the full requested action/control, not merely presence of T+A.

| Action(s) | Status | Observed transaction/lock and gaps |
|---|---|---|
| `procurement.createStockPurchaseAction` | PARTIAL | T+A, server-computed total; count-based reference outside tx; no parent lock/test. |
| `procurement.approveStockPurchaseAction` | PARTIAL | T+A; locks purchase and product, rechecks stored total; rejection reason and broader lifecycle tests missing; real PostgreSQL same-purchase concurrent approval passes. |
| `procurement.createSupplierAdvanceAction`, `createSupplierAction` | PARTIAL | T+A; balance/role/bank/refs/edit and integration checks remain. |
| `factory.createCleaningLogAction` | PARTIAL | T+A; Decimal server mass balance; availability and robust reference/approval controls missing. |
| `factory.approveCleaningLogAction` | PARTIAL | T+A; locks log and product and checks mass balance; availability/deficit audit and concurrent tests missing. |
| `factory.createTransferAction`, `createPowderMillingAction` | PARTIAL | T+A; no product stock locks/availability; OPS can capture via current RBAC. |
| `factory.createStockCountAction`, `verifyStockCountAction` | PARTIAL | T+A; manually supplied system quantity, no authoritative ledger snapshot/lock; entry not blind and OPS cannot capture. |
| `factory.createReconciliationAction`, `postReconciliationAction` | PARTIAL | T+A; finance permission, no count/product lock, computed valuation or one-step posting. |
| `factory.createExpenseCategoryAction` | PARTIAL | Local worktree change moves create and audit into one transaction with duplicate handling; mocked unit tests pass, but real-PostgreSQL rollback test and complete category lifecycle remain outstanding. |
| `sales.createPurchaseOrderAction`, `decidePurchaseOrderAction` | PARTIAL | T+A; decision locks PO, validates stored arithmetic; requested UI and concurrency tests incomplete. |
| `sales.createCustomerPaymentAction` | PARTIAL | T+A; PO `FOR UPDATE`, exact status update/overpayment rejection; contract mismatch fails closed; real PostgreSQL receipt race passes, while void/FX/credits and broader tests remain missing. |
| `sales.createDispatchAction`, `updateDispatchStatusAction` | PARTIAL | T+A; PO/product locks on create, PO lock on status. Other stock writers do not share product lock protocol; concurrent tests absent. |
| `sales.createWasteSaleAction` | MISSING | Intentionally returns unavailable, no posting, stock check or linked proceeds. |
| `sales.createCustomerAction` | PARTIAL | T+A; editing and complete DTO/feature validation missing. |
| `treasury.createFxRateAction` | PARTIAL | T+A, advisory lock; no unique DB date enforcement/concurrent tests. |
| `treasury.createBankClosingAction` | PARTIAL | T+A, bank parent lock and unique upsert; batch absent. |
| `treasury.createBankInstructionAction`, `decideBankInstructionAction`, `advanceBankInstructionAction` | PARTIAL | T+A; no locked strict state machine; enums/types and incomplete audit snapshots. |
| `treasury.createImprestAction` | PARTIAL | T+A; funding references, float reconciliation and controls missing. |
| `treasury.createInvestmentAction`, `updateInvestmentPriceAction`, `liquidateInvestmentAction` | PARTIAL | T+A; reprice/liquidate lock investment, no tested robust concurrent lifecycle or complete FX/UI behavior. |
| `treasury.createFixedAssetAction` | PARTIAL | T+A; asset adjustment/disposal absent. |
| `treasury.createPayableAction`, `settlePayableAction` | PARTIAL | T+A; settlement parent lock, remaining-balance and NGN bank validation; void, maturity display and full lifecycle absent; real PostgreSQL competing settlement test passes. |
| `treasury.createExpenseAction`, `finance.createBatchExpensesAction`, `finance.decideExpenseAction` | PARTIAL | T+A; category reads/reference selection outside tx, approval lacks row lock, batch linkage/source/mapping requirements incomplete. |
| `finance.createTicketAction`, `decideTicketAction` | PARTIAL | T+A; targeted authority/reasons, locking, full workflow missing. |
| `admin.createUserAction`, `toggleUserActiveAction` | PARTIAL | T+A; toggle locks directors and target, last-director deactivation protection; role demotion/change and forced reset flows absent. |
| `inventory-audit-actions.getProductAuditTrailAction` | PARTIAL | Read-only action with auth; excluded from mutation audit requirement; DTO/authorization regression tests not verified. |
| Template management, customer edit/credit/receipt void, waste posting, export create/edit/docs, stock-count submit/draft, reconciliation valuation/post, bank master/batch, fixed-asset update/disposal, user role/reset, category update | MISSING | No matching complete actions found. |

## Cross-cutting controls and verification

| Item | Status | Evidence / next step |
|---|---|---|
| Common product-stock locking protocol | MISSING | Dispatch and purchase/cleaning approvals lock products; transfer/powder, reconciliation and waste do not yet follow the same parent-lock protocol. |
| Async dynamic route params | PARTIAL | Waybill and mandate print await `params`; audit all requested routes systematically. |
| Exact Decimal client DTO / arithmetic | PARTIAL | Cost calculator demonstrably converts Decimal to `Number`; other requested clients require audit. |
| Page RBAC and navigation | PARTIAL | NAV_SECTIONS links most top-level routes; finance-only pages guarded by broader read permissions and some UI permissions differ from page guard. Dynamic print/detail views are context-linked. No complete link/role traversal test. |
| `tsc`, build and tests | PARTIAL | 2026-12-14: `npx tsc --noEmit` passed; `npm run build` passed; full `TEST_DATABASE_URL=… npx vitest run` passed 98 tests including 4 real PostgreSQL integration tests. Dispatch races and many other paths remain untested. See `docs/CONCURRENCY_TESTS.md`. |
| Production readiness | MISSING | Phases 4–6 incomplete; local synthetic financial diagnostic exits 0, but is not independent reconciliation; no independent source verification, security/concurrency certification, deployment or sign-off. |

## Phase 4 completion boundary and recommended next four slices

No Phase 4 vertical slice has been promoted to COMPLETE in this iteration. In particular, the passing same-purchase race is only one control within the still-partial stock-purchase workflow. To honor the no-partial-files requirement, no incomplete new page or component was added or represented as complete. The recommended completion order is: (1) blind stock counts plus authorized reconciliation as one inseparable slice, (2) stock purchase creation and approvals, (3) daily cleaning and approvals, and (4) supplier 360/statement. Each still needs its complete route, server actions, shared locking and audit protocol, role and browser-level checks, and end-to-end tests before its status can change. This list is a prioritization, not evidence that any slice is finished.

## Product benchmark increment

Dated clean-price create/edit is available on the product registry for CFO/Director, with input precision checks, audit snapshots and a product lock. It is a limited increment: no product master CRUD, NRV editor, cost template editor, real-database race/rollback test or browser accessibility verification was completed. `/inventory/products` remains PARTIAL.

## Forensic audit in progress

See `docs/SYSTEM_AUDIT_FINDINGS.md`. This audit is preliminary and incomplete; no repository-wide COMPLETE or production-readiness claim is supported. Bank-page decimal/fail-safe and sanitized query errors are fixed locally, while cross-screen parity and all affected call sites remain to be verified.

### Isolated follow-up: valuation, reconciliation and verification

- **Partial, not production sign-off:** supplier positions and Control Center bank and supplier transaction snapshots now use the requested reporting date rather than the period end. Historical fixed assets, investments, account lifecycle, mutable payable/PO statuses and chronological inventory costing remain unsupported by reliable historical records. Do not treat historical valuations as independently reconciled.
- **Partial:** row locks serialize verification of the same stock count and competing decisions on the same reconciliation. These locks do not establish a shared locking protocol with all stock writers, derive an independently verified system snapshot or IAS 2 valuation, establish warehouse-level stock, or validate the complete count-to-post lifecycle. Reconciliation is not yet authoritative.
- **Test evidence:** on disposable local PostgreSQL 17 with five migrations, the complete Vitest suite passed 176 tests, including six tests using real database connections; the two added races cover duplicate count verification and competing decisions only. TypeScript and production build passed. No remote migration or production database change was performed.
- **Browser smoke only:** synthetic CFO and operations users on the isolated database, Chromium at 360px and 1440px: stock counts loaded for both; reconciliation loaded for CFO and redirected operations to stock dashboard; calculator loaded for CFO; no document-level horizontal overflow on these visits. This does not test keyboard access, screen readers, printing, all controls, or end-to-end accounting correctness.
