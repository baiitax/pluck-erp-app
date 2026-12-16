-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0009_stock_write_off_bucket
--  ---------------------------------------------------------------------------
--  Adds a dedicated CostBucket for carrying value destroyed by a stock-count
--  reset. Season 2026 posted 25 zero-counts on 15 Dec 2026 that removed
--  64,150.1 kg with NO value: the balance sheet dropped, the P&L stayed silent,
--  and the write-off existed only as a computed exception.
--
--  Charging it under ADMIN_OVERHEAD would have buried ₦191 M inside "overhead".
--  Its own bucket keeps it on its own line below operating profit, where a
--  reader can see it and a query can find it.
--
--  ALTER TYPE ... ADD VALUE is not transactional before PostgreSQL 12; this
--  database is 18, and the value is added inside a transaction-scoped block by
--  the migrator anyway. Guarded with IF NOT EXISTS so it is re-runnable.
-- ============================================================================

ALTER TYPE "CostBucket" ADD VALUE IF NOT EXISTS 'STOCK_WRITE_OFF';

-- The write-off is posted as an expense under its own category, created once.
INSERT INTO expense_categories (id, name, cost_bucket, description, is_active, created_at, updated_at)
SELECT gen_random_uuid(), 'Stock Write-off — Count Reset', 'STOCK_WRITE_OFF',
       'Carrying value removed by a stock-count reset posted without a value. Charged below operating profit.',
       TRUE, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM expense_categories WHERE name = 'Stock Write-off — Count Reset');
