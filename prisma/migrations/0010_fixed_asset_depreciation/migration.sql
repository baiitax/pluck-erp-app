-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0010_fixed_asset_depreciation
--  ---------------------------------------------------------------------------
--  All seven fixed assets carry zero accumulated depreciation and no useful
--  life, so net book value equals gross cost (₦698,371,857) and the P&L has no
--  depreciation charge at all. Book net assets are overstated by the
--  depreciation that should have been charged since each asset was acquired.
--
--  This migration adds what is needed to post depreciation properly:
--    • a DEPRECIATION cost bucket, so the charge is its own P&L line rather
--      than hidden inside Admin Overhead;
--    • a fixed_asset_depreciations ledger — one row per asset per month, in
--      the same transaction that raises accumulated_depreciation_ngn, so the
--      register, the ledger and the income statement cannot drift apart.
--
--  It does NOT backfill charges. What was under-depreciated is a decision for
--  the owner (catch up in one charge, or run forward from here) and is done by
--  the depreciation run in the UI / script, which posts real, audited rows.
-- ============================================================================

ALTER TYPE "CostBucket" ADD VALUE IF NOT EXISTS 'DEPRECIATION';

INSERT INTO expense_categories (id, name, cost_bucket, description, is_active, created_at, updated_at)
SELECT gen_random_uuid(), 'Depreciation', 'DEPRECIATION',
       'Periodic depreciation of fixed assets. A non-cash charge, raised by the fixed-asset depreciation run.',
       TRUE, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM expense_categories WHERE name = 'Depreciation');

CREATE TABLE IF NOT EXISTS fixed_asset_depreciations (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fixed_asset_id             uuid NOT NULL REFERENCES fixed_assets(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  period_month               date NOT NULL,
  amount_ngn                 numeric(20,2) NOT NULL,
  accumulated_after_ngn      numeric(20,2) NOT NULL,
  net_book_value_after_ngn   numeric(20,2) NOT NULL,
  method                     varchar(40) NOT NULL DEFAULT 'STRAIGHT_LINE',
  expense_id                 uuid,
  notes                      text,
  posted_by_id               uuid REFERENCES users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  created_at                 timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fixed_asset_depreciations_amount_pos CHECK (amount_ngn > 0),
  CONSTRAINT fixed_asset_depreciations_nbv_nonneg CHECK (net_book_value_after_ngn >= 0),
  CONSTRAINT fixed_asset_depreciations_month_first CHECK (period_month = date_trunc('month', period_month)::date)
);

CREATE UNIQUE INDEX IF NOT EXISTS fixed_asset_depreciations_asset_month_key
  ON fixed_asset_depreciations (fixed_asset_id, period_month);
CREATE INDEX IF NOT EXISTS fixed_asset_depreciations_period_month_idx ON fixed_asset_depreciations (period_month);
CREATE INDEX IF NOT EXISTS fixed_asset_depreciations_expense_id_idx ON fixed_asset_depreciations (expense_id);
