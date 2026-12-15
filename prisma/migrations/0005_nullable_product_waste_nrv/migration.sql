-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0005_nullable_product_waste_nrv
--  ---------------------------------------------------------------------------
--  This migration was applied to the Neon production database from a branch
--  that was never pushed, so it is reconstructed here to keep the migration
--  history complete and reproducible. Its effect is reverted by
--  0007_reconcile_nrv_not_null, which restores the NOT NULL DEFAULT 0
--  invariant the application code depends on.
--
--  Idempotent: safe to re-run.
-- ============================================================================

ALTER TABLE products
  ALTER COLUMN default_waste_nrv_per_kg DROP DEFAULT;

ALTER TABLE products
  ALTER COLUMN default_waste_nrv_per_kg DROP NOT NULL;
