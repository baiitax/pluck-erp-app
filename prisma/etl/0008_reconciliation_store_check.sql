-- 0008 — Give a stock reconciliation enough memory to survive.
--
-- A reconciliation that only stores `adjustment_qty_kg` proves nothing on its
-- own: six months later you cannot tell whether the store counted 4,000 kg or
-- whether somebody typed an adjustment of −335. The record has to carry what
-- the ERP believed and what the store counted, at the moment of the check.
--
--   count_date       the day the store was physically checked
--   system_qty_kg    what the ERP held that day (snapshotted)
--   counted_qty_kg   what the store counted
--   adjustment_qty_kg = counted − system   (already exists, signed)
--
-- All three are NULLABLE: every existing row (the two opening-stock postings
-- from 0004 and the waste adjustments) predates store checks and has no count,
-- and NULL is the honest value for those.
--
-- Idempotent.

ALTER TABLE stock_reconciliations
  ADD COLUMN IF NOT EXISTS count_date      date,
  ADD COLUMN IF NOT EXISTS system_qty_kg   numeric(15, 3),
  ADD COLUMN IF NOT EXISTS counted_qty_kg  numeric(15, 3);

-- A store check is only meaningful for a product+stage+grade that resolves, and
-- a counted quantity can never be negative.
ALTER TABLE stock_reconciliations
  DROP CONSTRAINT IF EXISTS chk_reconciliation_counted_non_negative;
ALTER TABLE stock_reconciliations
  ADD CONSTRAINT chk_reconciliation_counted_non_negative
  CHECK (counted_qty_kg IS NULL OR counted_qty_kg >= 0);

-- A WASTE posting must name its grade; a RAW/CLEAN posting must not.
ALTER TABLE stock_reconciliations
  DROP CONSTRAINT IF EXISTS chk_reconciliation_grade_by_stage;
ALTER TABLE stock_reconciliations
  ADD CONSTRAINT chk_reconciliation_grade_by_stage
  CHECK ((stage = 'WASTE') OR (waste_grade IS NULL));

-- One live store check per product, stage, grade and date. A second check on the
-- same day for the same cell is an EDIT of the first, not a new posting — this is
-- what stops the same count being applied twice.
-- RAW / CLEAN: one live check per product+stage+day.
CREATE UNIQUE INDEX IF NOT EXISTS uq_reconciliation_count_raw_clean
  ON stock_reconciliations (product_id, stage, count_date)
  WHERE count_date IS NOT NULL AND status <> 'REJECTED' AND waste_grade IS NULL;

-- WASTE: one live check per product+grade+day (eight grades per product).
CREATE UNIQUE INDEX IF NOT EXISTS uq_reconciliation_count_waste
  ON stock_reconciliations (product_id, waste_grade, count_date)
  WHERE count_date IS NOT NULL AND status <> 'REJECTED' AND waste_grade IS NOT NULL;

\echo '--- stock_reconciliations now ---'
SELECT column_name, data_type, is_nullable
FROM information_schema.columns
WHERE table_name = 'stock_reconciliations'
  AND column_name IN ('count_date', 'system_qty_kg', 'counted_qty_kg', 'adjustment_qty_kg')
ORDER BY column_name;
