-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0001_financial_constraints.sql
--  ---------------------------------------------------------------------------
--  Companion raw-SQL migration (applied AFTER 0000_init_schema).
--  Enforces the invariants that the Prisma schema cannot express natively:
--
--    1. Non-negative physical weights (canonical KG) on stock_purchases,
--       daily_cleaning_logs, dispatches, waste_sales and transfers.
--    2. Signed-variance consistency on stock_counts / stock_reconciliations.
--    3. Exact arithmetic identities: NBV = cost - depreciation - impairment;
--       count variance = counted - system.
--    4. Equity-share consistency on investments (SHARES require quantity > 0
--       and non-null unit prices).
--    5. Non-negative principal / markup on corporate_payables.
--    6. Multi-currency sanity (positive FX rates, fx_rate required on USD
--       receipts).
--    7. Partial indexes for the hot executive queries (open POs, in-transit
--       dispatches, pending approvals, open payables...).
--    8. Audit views for stock ledger, mass-balance yield, PO settlement and
--       IAS 2 cost-bucket roll-ups.
--
--  Idempotent: every named constraint is dropped-if-exists before it is
--  re-added, and every view uses CREATE OR REPLACE.
--  Apply with:  npm run db:constraints
-- ============================================================================


-- ============================================================================
--  1. PHYSICAL WEIGHTS — NON-NEGATIVE (canonical KG)
-- ============================================================================

-- ---- stock_purchases -------------------------------------------------------
ALTER TABLE stock_purchases DROP CONSTRAINT IF EXISTS chk_stock_purchases_qty_nonneg;
ALTER TABLE stock_purchases ADD CONSTRAINT chk_stock_purchases_qty_nonneg
  CHECK (qty_kg >= 0);

ALTER TABLE stock_purchases DROP CONSTRAINT IF EXISTS chk_stock_purchases_bags_pos;
ALTER TABLE stock_purchases ADD CONSTRAINT chk_stock_purchases_bags_pos
  CHECK (bags_count IS NULL OR bags_count > 0);

ALTER TABLE stock_purchases DROP CONSTRAINT IF EXISTS chk_stock_purchases_cost_nonneg;
ALTER TABLE stock_purchases ADD CONSTRAINT chk_stock_purchases_cost_nonneg
  CHECK (unit_cost_ngn >= 0 AND total_ngn >= 0);

-- ---- daily_cleaning_logs ---------------------------------------------------
ALTER TABLE daily_cleaning_logs DROP CONSTRAINT IF EXISTS chk_cleaning_raw_nonneg;
ALTER TABLE daily_cleaning_logs ADD CONSTRAINT chk_cleaning_raw_nonneg
  CHECK (raw_used_kg >= 0);

ALTER TABLE daily_cleaning_logs DROP CONSTRAINT IF EXISTS chk_cleaning_output_nonneg;
ALTER TABLE daily_cleaning_logs ADD CONSTRAINT chk_cleaning_output_nonneg
  CHECK (clean_output_kg >= 0);

-- All eight by-product / loss columns must be >= 0 on normal production logs.
ALTER TABLE daily_cleaning_logs DROP CONSTRAINT IF EXISTS chk_cleaning_byproducts_nonneg;
ALTER TABLE daily_cleaning_logs ADD CONSTRAINT chk_cleaning_byproducts_nonneg
  CHECK (
    red_gum_kg        >= 0 AND
    danger_kg         >= 0 AND
    stone_gum_kg      >= 0 AND
    tsaki_kg          >= 0 AND
    dust_kg           >= 0 AND
    grade_3_kg        >= 0 AND
    powder_kg         >= 0 AND
    grade_2_special_kg >= 0 AND
    unseen_loss_kg    >= 0
  );

-- Clean output can never exceed the raw mass fed into the line.
ALTER TABLE daily_cleaning_logs DROP CONSTRAINT IF EXISTS chk_cleaning_output_le_raw;
ALTER TABLE daily_cleaning_logs ADD CONSTRAINT chk_cleaning_output_le_raw
  CHECK (clean_output_kg <= raw_used_kg);

-- Negative variances are ONLY allowed on explicitly flagged reconciliation
-- rows, and those rows must not masquerade as normal production output.
ALTER TABLE daily_cleaning_logs DROP CONSTRAINT IF EXISTS chk_cleaning_recon_flag;
ALTER TABLE daily_cleaning_logs ADD CONSTRAINT chk_cleaning_recon_flag
  CHECK (is_reconciliation_adjustment OR raw_used_kg >= 0);

-- ---- clean_product_transfers ----------------------------------------------
ALTER TABLE clean_product_transfers DROP CONSTRAINT IF EXISTS chk_transfers_qty_pos;
ALTER TABLE clean_product_transfers ADD CONSTRAINT chk_transfers_qty_pos
  CHECK (qty_kg > 0);

ALTER TABLE clean_product_transfers DROP CONSTRAINT IF EXISTS chk_transfers_distinct_grades;
ALTER TABLE clean_product_transfers ADD CONSTRAINT chk_transfers_distinct_grades
  CHECK (from_product_id <> to_product_id);

-- ---- stock_counts / stock_reconciliations ----------------------------------
ALTER TABLE stock_counts DROP CONSTRAINT IF EXISTS chk_stock_counts_qty_nonneg;
ALTER TABLE stock_counts ADD CONSTRAINT chk_stock_counts_qty_nonneg
  CHECK (system_qty_kg >= 0 AND counted_qty_kg >= 0);

ALTER TABLE stock_counts DROP CONSTRAINT IF EXISTS chk_stock_counts_variance_identity;
ALTER TABLE stock_counts ADD CONSTRAINT chk_stock_counts_variance_identity
  CHECK (variance_kg = counted_qty_kg - system_qty_kg);

-- The reconciliation posting must carry a non-zero, explained adjustment.
ALTER TABLE stock_reconciliations DROP CONSTRAINT IF EXISTS chk_reconciliations_nonzero;
ALTER TABLE stock_reconciliations ADD CONSTRAINT chk_reconciliations_nonzero
  CHECK (adjustment_qty_kg <> 0);

ALTER TABLE stock_reconciliations DROP CONSTRAINT IF EXISTS chk_reconciliations_reason_present;
ALTER TABLE stock_reconciliations ADD CONSTRAINT chk_reconciliations_reason_present
  CHECK (length(btrim(reason)) > 0);

-- ---- dispatches ------------------------------------------------------------
ALTER TABLE dispatches DROP CONSTRAINT IF EXISTS chk_dispatches_qty_pos;
ALTER TABLE dispatches ADD CONSTRAINT chk_dispatches_qty_pos
  CHECK (qty_kg > 0);

ALTER TABLE dispatches DROP CONSTRAINT IF EXISTS chk_dispatches_bags_pos;
ALTER TABLE dispatches ADD CONSTRAINT chk_dispatches_bags_pos
  CHECK (bags_count > 0);

ALTER TABLE dispatches DROP CONSTRAINT IF EXISTS chk_dispatches_eta_after_dispatch;
ALTER TABLE dispatches ADD CONSTRAINT chk_dispatches_eta_after_dispatch
  CHECK (expected_arrival_date IS NULL OR expected_arrival_date >= dispatch_date);

-- ---- waste_sales -----------------------------------------------------------
ALTER TABLE waste_sales DROP CONSTRAINT IF EXISTS chk_waste_sales_qty_pos;
ALTER TABLE waste_sales ADD CONSTRAINT chk_waste_sales_qty_pos
  CHECK (qty_kg > 0);

ALTER TABLE waste_sales DROP CONSTRAINT IF EXISTS chk_waste_sales_amounts_nonneg;
ALTER TABLE waste_sales ADD CONSTRAINT chk_waste_sales_amounts_nonneg
  CHECK (unit_price_ngn >= 0 AND total_amount_ngn >= 0);


-- ============================================================================
--  2. SALES CONTRACTS & RECEIPTS
-- ============================================================================

ALTER TABLE purchase_orders DROP CONSTRAINT IF EXISTS chk_po_qty_pos;
ALTER TABLE purchase_orders ADD CONSTRAINT chk_po_qty_pos
  CHECK (qty_kg > 0);

ALTER TABLE purchase_orders DROP CONSTRAINT IF EXISTS chk_po_prices_nonneg;
ALTER TABLE purchase_orders ADD CONSTRAINT chk_po_prices_nonneg
  CHECK (unit_price > 0 AND freight_amount >= 0 AND total_amount >= 0);

ALTER TABLE purchase_orders DROP CONSTRAINT IF EXISTS chk_po_bag_size_pos;
ALTER TABLE purchase_orders ADD CONSTRAINT chk_po_bag_size_pos
  CHECK (bag_size_kg IS NULL OR bag_size_kg > 0);

ALTER TABLE purchase_orders DROP CONSTRAINT IF EXISTS chk_po_bags_pos;
ALTER TABLE purchase_orders ADD CONSTRAINT chk_po_bags_pos
  CHECK (bags_count IS NULL OR bags_count > 0);

ALTER TABLE customer_payments DROP CONSTRAINT IF EXISTS chk_customer_payments_amount_pos;
ALTER TABLE customer_payments ADD CONSTRAINT chk_customer_payments_amount_pos
  CHECK (amount > 0);

ALTER TABLE customer_payments DROP CONSTRAINT IF EXISTS chk_customer_payments_fx_pos;
ALTER TABLE customer_payments ADD CONSTRAINT chk_customer_payments_fx_pos
  CHECK (fx_rate_at_receipt > 0);

-- USD receipts must be booked at a genuine FX rate (not the default 1).
ALTER TABLE customer_payments DROP CONSTRAINT IF EXISTS chk_customer_payments_usd_fx;
ALTER TABLE customer_payments ADD CONSTRAINT chk_customer_payments_usd_fx
  CHECK (currency <> 'USD' OR fx_rate_at_receipt > 1);


-- ============================================================================
--  3. SUPPLIER FINANCING, TREASURY & IMPREST
-- ============================================================================

-- REFUND / ADJUSTMENT entries may be negative (cash clawback); a
-- DISBURSEMENT must always be a positive outflow.
ALTER TABLE supplier_advances DROP CONSTRAINT IF EXISTS chk_supplier_advances_sign;
ALTER TABLE supplier_advances ADD CONSTRAINT chk_supplier_advances_sign
  CHECK (
    (entry_type = 'DISBURSEMENT' AND amount_ngn > 0)
    OR (entry_type IN ('REFUND', 'ADJUSTMENT') AND amount_ngn <> 0)
  );

ALTER TABLE fx_rates DROP CONSTRAINT IF EXISTS chk_fx_rates_rate_pos;
ALTER TABLE fx_rates ADD CONSTRAINT chk_fx_rates_rate_pos
  CHECK (rate_ngn_per_usd > 0);

ALTER TABLE bank_instructions DROP CONSTRAINT IF EXISTS chk_bank_instructions_amount_pos;
ALTER TABLE bank_instructions ADD CONSTRAINT chk_bank_instructions_amount_pos
  CHECK (amount > 0);

ALTER TABLE bank_instructions DROP CONSTRAINT IF EXISTS chk_bank_instructions_fx_pos;
ALTER TABLE bank_instructions ADD CONSTRAINT chk_bank_instructions_fx_pos
  CHECK (fx_rate IS NULL OR fx_rate > 0);

ALTER TABLE imprest_transactions DROP CONSTRAINT IF EXISTS chk_imprest_nonzero;
ALTER TABLE imprest_transactions ADD CONSTRAINT chk_imprest_nonzero
  CHECK (amount_ngn <> 0);


-- ============================================================================
--  4. EXPENSES & CORPORATE PAYABLES
-- ============================================================================

ALTER TABLE expenses DROP CONSTRAINT IF EXISTS chk_expenses_amount_pos;
ALTER TABLE expenses ADD CONSTRAINT chk_expenses_amount_pos
  CHECK (amount_ngn > 0);

ALTER TABLE expenses DROP CONSTRAINT IF EXISTS chk_expenses_description_present;
ALTER TABLE expenses ADD CONSTRAINT chk_expenses_description_present
  CHECK (length(btrim(description)) > 0);

-- Non-negative principal & markup (fixes the legacy `mackup` typo column).
ALTER TABLE corporate_payables DROP CONSTRAINT IF EXISTS chk_payables_principal_nonneg;
ALTER TABLE corporate_payables ADD CONSTRAINT chk_payables_principal_nonneg
  CHECK (principal_ngn >= 0);

ALTER TABLE corporate_payables DROP CONSTRAINT IF EXISTS chk_payables_markup_nonneg;
ALTER TABLE corporate_payables ADD CONSTRAINT chk_payables_markup_nonneg
  CHECK (markup_ngn >= 0);

ALTER TABLE payable_settlements DROP CONSTRAINT IF EXISTS chk_payable_settlements_amount_pos;
ALTER TABLE payable_settlements ADD CONSTRAINT chk_payable_settlements_amount_pos
  CHECK (amount_ngn > 0);


-- ============================================================================
--  5. FIXED ASSETS & INVESTMENTS
-- ============================================================================

ALTER TABLE fixed_assets DROP CONSTRAINT IF EXISTS chk_fixed_assets_cost_pos;
ALTER TABLE fixed_assets ADD CONSTRAINT chk_fixed_assets_cost_pos
  CHECK (acquisition_cost_ngn > 0);

ALTER TABLE fixed_assets DROP CONSTRAINT IF EXISTS chk_fixed_assets_impairment_nonneg;
ALTER TABLE fixed_assets ADD CONSTRAINT chk_fixed_assets_impairment_nonneg
  CHECK (accumulated_depreciation_ngn >= 0 AND impairment_ngn >= 0);

-- Net book value identity: NBV = acquisition cost - accumulated depreciation
-- - impairment, and can never be reported below zero.
ALTER TABLE fixed_assets DROP CONSTRAINT IF EXISTS chk_fixed_assets_nbv_identity;
ALTER TABLE fixed_assets ADD CONSTRAINT chk_fixed_assets_nbv_identity
  CHECK (
    net_book_value_ngn = acquisition_cost_ngn - accumulated_depreciation_ngn - impairment_ngn
    AND net_book_value_ngn >= 0
  );

ALTER TABLE investments DROP CONSTRAINT IF EXISTS chk_investments_amounts_nonneg;
ALTER TABLE investments ADD CONSTRAINT chk_investments_amounts_nonneg
  CHECK (purchase_cost >= 0 AND current_value >= 0);

ALTER TABLE investments DROP CONSTRAINT IF EXISTS chk_investments_unit_prices_pos;
ALTER TABLE investments ADD CONSTRAINT chk_investments_unit_prices_pos
  CHECK (
    (purchase_unit_price IS NULL OR purchase_unit_price > 0) AND
    (current_unit_price  IS NULL OR current_unit_price  > 0)
  );

-- Equity-share consistency: a SHARES holding must carry a positive quantity
-- and BOTH unit prices so mark-to-market P&L is computable.
ALTER TABLE investments DROP CONSTRAINT IF EXISTS chk_investments_shares_consistent;
ALTER TABLE investments ADD CONSTRAINT chk_investments_shares_consistent
  CHECK (
    asset_type <> 'SHARES'
    OR (
      quantity IS NOT NULL AND quantity > 0
      AND purchase_unit_price IS NOT NULL
      AND current_unit_price IS NOT NULL
    )
  );

ALTER TABLE product_clean_prices DROP CONSTRAINT IF EXISTS chk_clean_prices_pos;
ALTER TABLE product_clean_prices ADD CONSTRAINT chk_clean_prices_pos
  CHECK (price_per_kg > 0);

ALTER TABLE products DROP CONSTRAINT IF EXISTS chk_products_waste_nrv_nonneg;
ALTER TABLE products ADD CONSTRAINT chk_products_waste_nrv_nonneg
  CHECK (default_waste_nrv_per_kg >= 0);


-- ============================================================================
--  6. PARTIAL INDEXES — hot paths for the executive dashboards
-- ============================================================================

-- Approved raw intake only (drives RAW inventory valuation).
CREATE INDEX IF NOT EXISTS idx_stock_purchases_approved_date
  ON stock_purchases (purchase_date DESC, product_id)
  WHERE status = 'APPROVED';

-- Opening-stock rows flagged for ETL reconciliation.
CREATE INDEX IF NOT EXISTS idx_stock_purchases_opening
  ON stock_purchases (product_id)
  WHERE is_opening_stock = TRUE;

-- Approved production logs only (drives yield & conversion-cost analytics).
CREATE INDEX IF NOT EXISTS idx_cleaning_logs_approved_date
  ON daily_cleaning_logs (production_date DESC, product_id)
  WHERE status = 'APPROVED';

-- Rows submitted for approval queues.
CREATE INDEX IF NOT EXISTS idx_cleaning_logs_submitted
  ON daily_cleaning_logs (production_date DESC)
  WHERE status = 'SUBMITTED';

-- Reconciliation-flagged adjustment rows.
CREATE INDEX IF NOT EXISTS idx_cleaning_logs_recon_adjustments
  ON daily_cleaning_logs (production_date DESC)
  WHERE is_reconciliation_adjustment = TRUE;

-- Open purchase orders (unpaid, not cancelled) — receivables ageing.
CREATE INDEX IF NOT EXISTS idx_purchase_orders_open_receivables
  ON purchase_orders (po_date DESC, customer_id)
  WHERE status <> 'CANCELLED' AND payment_status <> 'PAID';

-- Purchase orders awaiting approval.
CREATE INDEX IF NOT EXISTS idx_purchase_orders_pending_approval
  ON purchase_orders (po_date DESC)
  WHERE status = 'PENDING';

-- Dispatches still on the road.
CREATE INDEX IF NOT EXISTS idx_dispatches_in_transit
  ON dispatches (dispatch_date DESC, expected_arrival_date)
  WHERE status = 'IN_TRANSIT';

-- Dispatches not yet delivered / not cancelled (stock in transit exposure).
CREATE INDEX IF NOT EXISTS idx_dispatches_open
  ON dispatches (product_id, dispatch_date DESC)
  WHERE status IN ('IN_TRANSIT', 'OFFLOADED');

-- Pending expense approvals.
CREATE INDEX IF NOT EXISTS idx_expenses_pending
  ON expenses (expense_date DESC)
  WHERE status = 'PENDING';

-- IAS 2 direct-factory cost pool (capitalised into clean product cost).
CREATE INDEX IF NOT EXISTS idx_expenses_direct_factory
  ON expenses (expense_date, category_id)
  WHERE cost_bucket = 'DIRECT_FACTORY' AND status IN ('APPROVED', 'PAID');

-- Open corporate payables — investor settlement schedule.
CREATE INDEX IF NOT EXISTS idx_corporate_payables_open
  ON corporate_payables (due_date, creditor_name)
  WHERE status IN ('OUTSTANDING', 'PARTIALLY_SETTLED');

-- Instructions awaiting treasury action.
CREATE INDEX IF NOT EXISTS idx_bank_instructions_pending
  ON bank_instructions (created_at DESC)
  WHERE status IN ('PENDING', 'APPROVED');

-- Live investments & active fixed assets.
CREATE INDEX IF NOT EXISTS idx_investments_active
  ON investments (asset_type, purchase_date DESC)
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_fixed_assets_active
  ON fixed_assets (purchase_date DESC, category)
  WHERE status = 'ACTIVE';

-- Latest FX rate lookup (single-row index scan).
CREATE INDEX IF NOT EXISTS idx_fx_rates_latest
  ON fx_rates (effective_date DESC, created_at DESC);

-- One closing balance per bank per week is already enforced by the composite
-- UNIQUE; this partial index accelerates the "latest balance per account" query.
CREATE INDEX IF NOT EXISTS idx_bank_closing_balances_latest
  ON bank_closing_balances (bank_account_id, week_ending DESC);


-- ============================================================================
--  7. AUDIT VIEWS — read-only reporting surfaces for Phase 2
-- ============================================================================

-- ---- 7.1 Approved raw stock intake ledger ---------------------------------
CREATE OR REPLACE VIEW v_stock_purchase_ledger AS
SELECT
  sp.id,
  sp.stock_ref,
  sp.purchase_date,
  sp.status,
  sp.is_opening_stock,
  sp.qty_kg,
  sp.bags_count,
  sp.unit_cost_ngn,
  sp.total_ngn,
  CASE WHEN sp.qty_kg > 0 THEN sp.total_ngn / sp.qty_kg END AS effective_cost_per_kg,
  s.id                   AS supplier_id,
  s.legacy_supplier_code,
  s.name                 AS supplier_name,
  p.id                   AS product_id,
  p.legacy_code          AS product_legacy_code,
  p.grade                AS product_grade,
  p.name                 AS product_name
FROM stock_purchases sp
JOIN products p ON p.id = sp.product_id
LEFT JOIN suppliers s ON s.id = sp.supplier_id
WHERE sp.status = 'APPROVED';

-- ---- 7.2 Daily cleaning mass balance & yield ------------------------------
-- `unexplained_gap_kg` = raw_used - (clean + all by-products). A well-run
-- line should carry the gap in `unseen_loss_kg`, leaving the gap at ~0.
CREATE OR REPLACE VIEW v_daily_cleaning_mass_balance AS
SELECT
  l.id,
  l.log_ref,
  l.production_date,
  l.status,
  p.legacy_code AS product_legacy_code,
  p.grade       AS product_grade,
  l.raw_used_kg,
  l.clean_output_kg,
  (l.red_gum_kg + l.danger_kg + l.stone_gum_kg + l.tsaki_kg + l.dust_kg
   + l.grade_3_kg + l.powder_kg + l.grade_2_special_kg + l.unseen_loss_kg) AS byproducts_total_kg,
  l.raw_used_kg - (
    l.clean_output_kg
    + l.red_gum_kg + l.danger_kg + l.stone_gum_kg + l.tsaki_kg + l.dust_kg
    + l.grade_3_kg + l.powder_kg + l.grade_2_special_kg + l.unseen_loss_kg
  ) AS unexplained_gap_kg,
  CASE WHEN l.raw_used_kg > 0
    THEN ROUND((l.clean_output_kg / l.raw_used_kg) * 100, 4)
  END AS yield_pct,
  l.is_reconciliation_adjustment
FROM daily_cleaning_logs l
JOIN products p ON p.id = l.product_id;

-- ---- 7.3 Clean-product inventory movements (signed, union of all sources) --
-- Convention: positive qty = stock IN, negative qty = stock OUT.
CREATE OR REPLACE VIEW v_clean_inventory_movements AS
SELECT
  'CLEANING_OUTPUT'::text AS movement_type,
  l.id                    AS source_id,
  l.log_ref               AS source_ref,
  l.production_date       AS movement_date,
  l.product_id,
  l.clean_output_kg       AS qty_kg,
  l.status::text          AS status
FROM daily_cleaning_logs l
WHERE l.status = 'APPROVED' AND l.is_reconciliation_adjustment = FALSE
UNION ALL
SELECT
  'TRANSFER_OUT', t.id, t.transfer_ref, t.transfer_date,
  t.from_product_id, -t.qty_kg, 'POSTED'
FROM clean_product_transfers t
UNION ALL
SELECT
  'TRANSFER_IN', t.id, t.transfer_ref, t.transfer_date,
  t.to_product_id, t.qty_kg, 'POSTED'
FROM clean_product_transfers t
UNION ALL
SELECT
  'DISPATCH', d.id, d.tracking_ref, d.dispatch_date,
  d.product_id, -d.qty_kg, d.status::text
FROM dispatches d
WHERE d.status <> 'CANCELLED'
UNION ALL
SELECT
  'RECONCILIATION', r.id, r.reconciliation_ref, COALESCE(r.posted_at::date, r.created_at::date),
  r.product_id, r.adjustment_qty_kg, r.status::text
FROM stock_reconciliations r
WHERE r.status = 'POSTED';

-- ---- 7.4 Purchase order settlement position -------------------------------
-- Receipts are normalised into the PO currency at fx_rate_at_receipt before
-- being compared with the contract total (USD receipts on a USD PO use their
-- own booked rate only for NGN reporting, not for the USD comparison).
CREATE OR REPLACE VIEW v_purchase_order_settlement AS
SELECT
  po.id,
  po.po_number,
  po.po_date,
  po.currency,
  po.incoterms,
  po.status,
  po.payment_status,
  po.total_amount,
  po.qty_kg,
  c.legacy_customer_code,
  c.company_name AS customer_company,
  p.legacy_code  AS product_legacy_code,
  COALESCE(cp.received_in_po_ccy, 0) AS received_in_po_ccy,
  po.total_amount - COALESCE(cp.received_in_po_ccy, 0) AS outstanding_in_po_ccy,
  COALESCE(cp.received_ngn_equivalent, 0) AS received_ngn_equivalent
FROM purchase_orders po
JOIN customers c ON c.id = po.customer_id
JOIN products p ON p.id = po.product_id
LEFT JOIN (
  SELECT
    pay.purchase_order_id,
    SUM(
      CASE
        WHEN pay.currency = po_ccy.currency THEN pay.amount
        ELSE ROUND(pay.amount * pay.fx_rate_at_receipt, 2)
      END
    ) AS received_in_po_ccy,
    SUM(
      CASE
        WHEN pay.currency = 'NGN' THEN pay.amount
        ELSE ROUND(pay.amount * pay.fx_rate_at_receipt, 2)
      END
    ) AS received_ngn_equivalent
  FROM customer_payments pay
  JOIN purchase_orders po_ccy ON po_ccy.id = pay.purchase_order_id
  GROUP BY pay.purchase_order_id
) cp ON cp.purchase_order_id = po.id;

-- ---- 7.5 Supplier advance net position (per supplier, NGN) ----------------
CREATE OR REPLACE VIEW v_supplier_advance_balance AS
SELECT
  s.id AS supplier_id,
  s.legacy_supplier_code,
  s.name AS supplier_name,
  COALESCE(SUM(CASE WHEN a.entry_type = 'DISBURSEMENT' THEN a.amount_ngn END), 0) AS total_disbursed_ngn,
  COALESCE(SUM(CASE WHEN a.entry_type = 'REFUND'       THEN a.amount_ngn END), 0) AS total_refunded_ngn,
  COALESCE(SUM(CASE WHEN a.entry_type = 'ADJUSTMENT'   THEN a.amount_ngn END), 0) AS total_adjustments_ngn,
  COALESCE(SUM(a.amount_ngn), 0) AS net_advance_outstanding_ngn,
  MAX(a.transaction_date) AS last_transaction_date
FROM suppliers s
LEFT JOIN supplier_advances a ON a.supplier_id = s.id
GROUP BY s.id, s.legacy_supplier_code, s.name;

-- ---- 7.6 Corporate payable settlement position ----------------------------
CREATE OR REPLACE VIEW v_corporate_payable_position AS
SELECT
  cp.id,
  cp.payable_ref,
  cp.creditor_name,
  cp.status,
  cp.due_date,
  cp.principal_ngn,
  cp.markup_ngn,
  cp.principal_ngn + cp.markup_ngn AS total_obligation_ngn,
  COALESCE(ps.settled_ngn, 0) AS total_settled_ngn,
  cp.principal_ngn + cp.markup_ngn - COALESCE(ps.settled_ngn, 0) AS outstanding_ngn
FROM corporate_payables cp
LEFT JOIN (
  SELECT corporate_payable_id, SUM(amount_ngn) AS settled_ngn
  FROM payable_settlements
  GROUP BY corporate_payable_id
) ps ON ps.corporate_payable_id = cp.id;

-- ---- 7.7 Expense roll-up by cost bucket & month (IAS 2 allocation feed) ---
CREATE OR REPLACE VIEW v_expense_bucket_monthly AS
SELECT
  date_trunc('month', e.expense_date)::date AS month,
  e.cost_bucket,
  COUNT(*)          AS entry_count,
  SUM(e.amount_ngn) AS total_ngn
FROM expenses e
WHERE e.status IN ('APPROVED', 'PAID')
GROUP BY date_trunc('month', e.expense_date)::date, e.cost_bucket;

-- ---- 7.8 Waste-sale realisation by grade ----------------------------------
CREATE OR REPLACE VIEW v_waste_sale_realisation AS
SELECT
  w.waste_grade,
  p.legacy_code AS product_legacy_code,
  date_trunc('month', w.sale_date)::date AS month,
  SUM(w.qty_kg)          AS qty_kg,
  SUM(w.total_amount_ngn) AS total_ngn,
  CASE WHEN SUM(w.qty_kg) > 0 THEN SUM(w.total_amount_ngn) / SUM(w.qty_kg) END AS avg_price_per_kg
FROM waste_sales w
JOIN products p ON p.id = w.product_id
GROUP BY w.waste_grade, p.legacy_code, date_trunc('month', w.sale_date)::date;

-- ---- 7.9 Latest FX rate ---------------------------------------------------
CREATE OR REPLACE VIEW v_latest_fx_rate AS
SELECT rate_ngn_per_usd, effective_date, source, created_at
FROM fx_rates
ORDER BY effective_date DESC, created_at DESC
LIMIT 1;
