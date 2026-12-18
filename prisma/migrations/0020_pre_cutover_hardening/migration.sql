-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0020_pre_cutover_hardening
--  ---------------------------------------------------------------------------
--  Additive only: one column and one index, no change to any existing object.
--
--  `users.session_version` lets a password rotation revoke every other signed
--  session for that account. The cookie carries the value it was minted at;
--  `getCurrentUser()` refuses a cookie whose value no longer matches the row.
--  Without it a stolen cookie stayed valid for the full 8-hour TTL even after
--  the owner changed their password.
-- ============================================================================

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 0;

-- NOTE: scripts/apply-migration.ts splits this file on ';', so no statement may
-- carry a semicolon inside a string literal or a $$ body.
COMMENT ON COLUMN public.users.session_version IS
  'Incremented on every password rotation. A signed session cookie minted at an older value is refused.';

-- A POULTRY_FARM expense can now be attributed to a farm site. Existing rows
-- stay NULL ("not attributable"), which the single-site daily report treats as
-- a named exclusion rather than folding every site's costs into one figure.
ALTER TABLE public.expenses
  ADD COLUMN IF NOT EXISTS farm_site_id UUID;

ALTER TABLE public.expenses
  DROP CONSTRAINT IF EXISTS expenses_farm_site_id_fkey;
ALTER TABLE public.expenses
  ADD CONSTRAINT expenses_farm_site_id_fkey
  FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id)
  ON UPDATE CASCADE ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS expenses_farm_site_id_expense_date_idx
  ON public.expenses(farm_site_id, expense_date);
