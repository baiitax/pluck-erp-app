-- ============================================================================
--  0013 — a dispatch may draw its stock from a previous season's ledger
--  ---------------------------------------------------------------------------
--  Stock cleaned, counted and closed in season 2026 can be loaded a day or two
--  into season 2027. The dispatch date is when the truck moved; the stock it
--  carries belongs to the season that closed it. `stock_season_year` records
--  the season (its closing year) whose ledger the quantity comes out of.
--  NULL means the season of dispatch_date, so nothing changes by default.
-- ============================================================================

ALTER TABLE public.dispatches
  ADD COLUMN IF NOT EXISTS stock_season_year integer;

ALTER TABLE public.dispatches
  DROP CONSTRAINT IF EXISTS chk_dispatches_stock_season_year;

ALTER TABLE public.dispatches
  ADD CONSTRAINT chk_dispatches_stock_season_year
  CHECK (stock_season_year IS NULL OR stock_season_year BETWEEN 2015 AND 2100);
