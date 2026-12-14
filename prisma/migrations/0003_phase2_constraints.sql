-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0003_phase2_constraints.sql
--  ---------------------------------------------------------------------------
--  Phase 2 companion DDL (applied AFTER 0002_phase2_extensions):
--    * CHECK constraints for powder milling, export ledger, imprest accounts,
--      export documents and password reset tokens.
--    * AUDIT LOG immutability trigger (append-only: UPDATE/DELETE raise).
--    * Refreshed clean-inventory movement view including powder milling.
--    * Supporting partial indexes for the new ledger screens.
--  Idempotent: constraints dropped-if-exists, views CREATE OR REPLACE,
--  triggers dropped-if-exists, functions CREATE OR REPLACE.
-- ============================================================================


-- ============================================================================
--  1. POWDER MILLING (clean gum -> PP powder)
-- ============================================================================

ALTER TABLE powder_milling_logs DROP CONSTRAINT IF EXISTS chk_powder_input_pos;
ALTER TABLE powder_milling_logs ADD CONSTRAINT chk_powder_input_pos
  CHECK (input_kg > 0);

ALTER TABLE powder_milling_logs DROP CONSTRAINT IF EXISTS chk_powder_output_nonneg;
ALTER TABLE powder_milling_logs ADD CONSTRAINT chk_powder_output_nonneg
  CHECK (output_kg >= 0 AND loss_kg >= 0);

ALTER TABLE powder_milling_logs DROP CONSTRAINT IF EXISTS chk_powder_mass_balance;
ALTER TABLE powder_milling_logs ADD CONSTRAINT chk_powder_mass_balance
  CHECK (output_kg + loss_kg <= input_kg);

ALTER TABLE powder_milling_logs DROP CONSTRAINT IF EXISTS chk_powder_distinct_grades;
ALTER TABLE powder_milling_logs ADD CONSTRAINT chk_powder_distinct_grades
  CHECK (from_product_id <> to_product_id);


-- ============================================================================
--  2. EXPORT LEDGER & DOCUMENT VAULT
-- ============================================================================

ALTER TABLE export_ledger DROP CONSTRAINT IF EXISTS chk_export_qty_pos;
ALTER TABLE export_ledger ADD CONSTRAINT chk_export_qty_pos
  CHECK (qty_kg > 0);

ALTER TABLE export_ledger DROP CONSTRAINT IF EXISTS chk_export_values_pos;
ALTER TABLE export_ledger ADD CONSTRAINT chk_export_values_pos
  CHECK (usd_value > 0 AND fx_rate > 0 AND ngn_value >= 0);

-- NGN valuation is booked at the transaction FX rate and must square to the
-- kobo (allows a 1 kobo rounding tolerance from Decimal ROUND_HALF_UP).
ALTER TABLE export_ledger DROP CONSTRAINT IF EXISTS chk_export_ngn_identity;
ALTER TABLE export_ledger ADD CONSTRAINT chk_export_ngn_identity
  CHECK (abs(ngn_value - round(usd_value * fx_rate, 2)) <= 0.01);

ALTER TABLE export_documents DROP CONSTRAINT IF EXISTS chk_export_documents_url_present;
ALTER TABLE export_documents ADD CONSTRAINT chk_export_documents_url_present
  CHECK (length(btrim(file_url)) > 0);


-- ============================================================================
--  3. IMPREST ACCOUNTS & PETTY CASH
-- ============================================================================

ALTER TABLE imprest_accounts DROP CONSTRAINT IF EXISTS chk_imprest_ceiling_nonneg;
ALTER TABLE imprest_accounts ADD CONSTRAINT chk_imprest_ceiling_nonneg
  CHECK (float_ceiling_ngn >= 0);


-- ============================================================================
--  4. PASSWORD RESET TOKENS
-- ============================================================================

ALTER TABLE password_reset_tokens DROP CONSTRAINT IF EXISTS chk_reset_expiry_after_creation;
ALTER TABLE password_reset_tokens ADD CONSTRAINT chk_reset_expiry_after_creation
  CHECK (expires_at > created_at);


-- ============================================================================
--  5. AUDIT LOG — APPEND ONLY
--     The application role must not be able to rewrite financial history.
--     Any UPDATE or DELETE on audit_logs raises immediately.
-- ============================================================================

CREATE OR REPLACE FUNCTION fn_audit_logs_immutable()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % is not permitted', TG_OP
    USING ERRCODE = 'restrict_violation';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION fn_audit_logs_immutable();

-- A statement-level TRUNCATE is also blocked.
DROP TRIGGER IF EXISTS trg_audit_logs_no_truncate ON audit_logs;
CREATE TRIGGER trg_audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT
  EXECUTE FUNCTION fn_audit_logs_immutable();


-- ============================================================================
--  6. REFRESHED CLEAN INVENTORY MOVEMENTS — includes powder milling
--     Column shape is unchanged from 0001, so CREATE OR REPLACE is valid.
-- ============================================================================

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
  'POWDER_MILL_OUT', m.id, m.milling_ref, m.milling_date,
  m.from_product_id, -m.input_kg, 'POSTED'
FROM powder_milling_logs m
UNION ALL
SELECT
  'POWDER_MILL_IN', m.id, m.milling_ref, m.milling_date,
  m.to_product_id, m.output_kg, 'POSTED'
FROM powder_milling_logs m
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

-- ============================================================================
--  7. WASTE INVENTORY MOVEMENTS — by-product generation vs. waste sales
--     Waste generation is derived from approved cleaning logs; sales reduce
--     the corresponding grade. Signed in canonical KG.
-- ============================================================================

CREATE OR REPLACE VIEW v_waste_inventory_movements AS
SELECT 'GENERATED'::text AS movement_type, l.id AS source_id, l.log_ref AS source_ref,
       l.production_date AS movement_date, l.product_id,
       'RED_GUM'::text AS waste_grade, l.red_gum_kg AS qty_kg
FROM daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.red_gum_kg > 0
UNION ALL
SELECT 'GENERATED', l.id, l.log_ref, l.production_date, l.product_id, 'DANGER', l.danger_kg
FROM daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.danger_kg > 0
UNION ALL
SELECT 'GENERATED', l.id, l.log_ref, l.production_date, l.product_id, 'STONE_GUM', l.stone_gum_kg
FROM daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.stone_gum_kg > 0
UNION ALL
SELECT 'GENERATED', l.id, l.log_ref, l.production_date, l.product_id, 'TSAKI', l.tsaki_kg
FROM daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.tsaki_kg > 0
UNION ALL
SELECT 'GENERATED', l.id, l.log_ref, l.production_date, l.product_id, 'DUST', l.dust_kg
FROM daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.dust_kg > 0
UNION ALL
SELECT 'GENERATED', l.id, l.log_ref, l.production_date, l.product_id, 'GRADE_3', l.grade_3_kg
FROM daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.grade_3_kg > 0
UNION ALL
SELECT 'GENERATED', l.id, l.log_ref, l.production_date, l.product_id, 'POWDER', l.powder_kg
FROM daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.powder_kg > 0
UNION ALL
SELECT 'GENERATED', l.id, l.log_ref, l.production_date, l.product_id, 'GRADE_2_SPECIAL', l.grade_2_special_kg
FROM daily_cleaning_logs l WHERE l.status = 'APPROVED' AND l.grade_2_special_kg > 0
UNION ALL
SELECT 'SOLD', w.id, w.sales_ref, w.sale_date, w.product_id, w.waste_grade::text, -w.qty_kg
FROM waste_sales w;

-- ============================================================================
--  8. PHASE 2 PARTIAL INDEXES
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_audit_logs_entity
  ON audit_logs (entity_type, entity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_export_ledger_open
  ON export_ledger (shipment_date DESC, customer_id)
  WHERE status IN ('OPEN', 'SHIPPED');

CREATE INDEX IF NOT EXISTS idx_powder_milling_date
  ON powder_milling_logs (milling_date DESC);

-- Password reset tokens: only unused, unexpired rows matter on lookup.
CREATE INDEX IF NOT EXISTS idx_reset_tokens_live
  ON password_reset_tokens (token_hash)
  WHERE used_at IS NULL;

-- Submitted counts awaiting verification.
CREATE INDEX IF NOT EXISTS idx_stock_counts_submitted
  ON stock_counts (count_date DESC)
  WHERE status IN ('SUBMITTED', 'COUNTED');

-- PENDING reconciliations awaiting CFO sign-off.
CREATE INDEX IF NOT EXISTS idx_reconciliations_pending
  ON stock_reconciliations (created_at DESC)
  WHERE status = 'PENDING';

-- Imprest transactions by custodian account.
CREATE INDEX IF NOT EXISTS idx_imprest_transactions_account
  ON imprest_transactions (imprest_account_id, transaction_date DESC)
  WHERE imprest_account_id IS NOT NULL;
