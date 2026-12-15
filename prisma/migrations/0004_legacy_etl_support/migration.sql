-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0004_legacy_etl_support.sql
--  ---------------------------------------------------------------------------
--  Columns and constraints required by the forensic MySQL -> PostgreSQL ETL
--  (scripts/etl-mysql-to-pg.ts) and by the opening-balance reconciliation path:
--
--    * users.must_change_password — TRUE when a legacy plaintext password was
--      upgraded to a bcrypt hash and the holder must choose a new one.
--    * stock_reconciliations.stock_count_id becomes NULLABLE: opening stock
--      and legacy signed adjustments are posted from a reconciliation document
--      that has no physical stock count behind it.
--    * stock_reconciliations.is_opening_stock — marks opening-balance rows.
--    * stock_reconciliations.waste_grade      — by-product grade for WASTE
--      stage postings so stone-gum / grade-3 opening stock can be reconciled
--      per grade without distorting raw or clean balances.
--    * CHECK: an opening-stock posting must NOT reference a stock count.
--    * CHECK: WASTE-stage reconciliations must name their by-product grade;
--      RAW / CLEAN postings must not.
--
--  The waste movement view is refreshed so signed WASTE reconciliations join
--  the waste ledger alongside by-product generation and waste sales.
--
--  Idempotent: every statement is guarded.
-- ============================================================================

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE stock_reconciliations
  ALTER COLUMN stock_count_id DROP NOT NULL;

ALTER TABLE stock_reconciliations
  ADD COLUMN IF NOT EXISTS is_opening_stock BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE stock_reconciliations
  ADD COLUMN IF NOT EXISTS waste_grade "WasteGrade";

ALTER TABLE stock_reconciliations DROP CONSTRAINT IF EXISTS chk_reconciliations_count_link;
ALTER TABLE stock_reconciliations ADD CONSTRAINT chk_reconciliations_count_link
  CHECK (NOT is_opening_stock OR stock_count_id IS NULL);

ALTER TABLE stock_reconciliations DROP CONSTRAINT IF EXISTS chk_reconciliations_waste_grade;
ALTER TABLE stock_reconciliations ADD CONSTRAINT chk_reconciliations_waste_grade
  CHECK (
    (stage = 'WASTE' AND waste_grade IS NOT NULL)
    OR (stage <> 'WASTE' AND waste_grade IS NULL)
  );

CREATE INDEX IF NOT EXISTS idx_reconciliations_stage_grade
  ON stock_reconciliations (stage, waste_grade);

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
FROM waste_sales w
UNION ALL
SELECT 'RECONCILIATION', r.id, r.reconciliation_ref,
       COALESCE(r.posted_at::date, r.created_at::date), r.product_id,
       r.waste_grade::text, r.adjustment_qty_kg
FROM stock_reconciliations r
WHERE r.status = 'POSTED' AND r.stage = 'WASTE' AND r.waste_grade IS NOT NULL;
