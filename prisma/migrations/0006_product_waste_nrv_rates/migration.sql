-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0006_product_waste_nrv_rates
--  ---------------------------------------------------------------------------
--  Reconstructed: applied to Neon from an unpushed branch. Introduces the
--  audited by-product NRV rate registry plus the reporting indexes that back
--  the liquidity dashboards.
--
--  Idempotent: every statement is guarded.
-- ============================================================================

CREATE TABLE IF NOT EXISTS product_waste_nrv_rates (
    id              UUID NOT NULL,
    product_id      UUID NOT NULL,
    effective_date  DATE NOT NULL,
    price_per_kg    DECIMAL(12,2) NOT NULL,
    evidence        VARCHAR(500) NOT NULL,
    recorded_by_id  UUID NOT NULL,
    created_at      TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT product_waste_nrv_rates_pkey PRIMARY KEY (id)
);

CREATE INDEX IF NOT EXISTS product_waste_nrv_rates_product_id_effective_date_idx
  ON product_waste_nrv_rates (product_id, effective_date DESC);

CREATE UNIQUE INDEX IF NOT EXISTS product_waste_nrv_rates_product_id_effective_date_key
  ON product_waste_nrv_rates (product_id, effective_date);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'product_waste_nrv_rates_product_id_fkey'
  ) THEN
    ALTER TABLE product_waste_nrv_rates
      ADD CONSTRAINT product_waste_nrv_rates_product_id_fkey
      FOREIGN KEY (product_id) REFERENCES products(id)
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'product_waste_nrv_rates_recorded_by_id_fkey'
  ) THEN
    ALTER TABLE product_waste_nrv_rates
      ADD CONSTRAINT product_waste_nrv_rates_recorded_by_id_fkey
      FOREIGN KEY (recorded_by_id) REFERENCES users(id)
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- Reporting indexes used by the liquidity / control-center engines.
CREATE INDEX IF NOT EXISTS idx_reconciliations_stage_grade
  ON stock_reconciliations (stage, waste_grade);

CREATE INDEX IF NOT EXISTS idx_fx_rates_latest
  ON fx_rates (effective_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_bank_closing_balances_latest
  ON bank_closing_balances (bank_account_id, week_ending DESC);

CREATE INDEX IF NOT EXISTS idx_powder_milling_date
  ON powder_milling_logs (milling_date DESC);
