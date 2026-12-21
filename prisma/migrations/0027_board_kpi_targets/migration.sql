-- ============================================================================
--  0027 — BOARD KPI TARGETS & ANALYTICAL DASHBOARD GOVERNANCE
--  ---------------------------------------------------------------------------
--  ADDITIVE ONLY. Nothing existing is removed, renamed or rewritten. This
--  migration:
--
--    1. creates two enums — `KpiTargetDirection` (which side of a target is
--       good news) and `KpiTargetUnit` (the unit the thresholds are in);
--    2. creates `board_kpi_targets` — one row per metric per scope: a group
--       evergreen default, a division default, a single-site override
--       (farm_site_id) or a fiscal-year-specific variant (fiscal_year);
--    3. attaches the scope-uniqueness index that makes the upsert idempotent
--       and the four directional CHECK constraints that make an inverted
--       threshold set (target below warning on a HIGHER_IS_BETTER metric, a
--       band without an upper bound, …) impossible at the database layer;
--    4. indexes the lookup columns the resolver reads.
--
--  The 20 Board metrics themselves are seeded by the application
--  (`services/analytics/board-targets-engine.ts#seedBoardKpiTargets`), which
--  never overwrites a row a Director/CFO has edited.
--
--  Rollback: `board_kpi_targets` is self-contained (FKs point OUT to users and
--  farm_sites). Drop it and the two enums; nothing else references them.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1. The two governance enums
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'KpiTargetDirection') THEN
    CREATE TYPE "KpiTargetDirection" AS ENUM ('HIGHER_IS_BETTER','LOWER_IS_BETTER','TARGET_BAND');
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'KpiTargetUnit') THEN
    CREATE TYPE "KpiTargetUnit" AS ENUM ('PERCENT','DAYS','RATIO','MONTHS','USD','NGN');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
--  2. The board_kpi_targets table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.board_kpi_targets (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  metric_key            varchar(64) NOT NULL,
  category              varchar(40) NOT NULL,
  label                 varchar(120) NOT NULL,
  description           varchar(255) NOT NULL,
  division              "BusinessDivision",
  farm_site_id          uuid,
  fiscal_year           integer,
  direction             "KpiTargetDirection" NOT NULL,
  unit                  "KpiTargetUnit" NOT NULL,
  target_value          numeric(18, 4) NOT NULL,
  warning_threshold     numeric(18, 4) NOT NULL,
  critical_threshold    numeric(18, 4) NOT NULL,
  band_upper_target     numeric(18, 4),
  board_resolution_ref  varchar(80) NOT NULL,
  notes                 text,
  is_active             boolean NOT NULL DEFAULT TRUE,
  version               integer NOT NULL DEFAULT 1,
  updated_by_id         uuid,
  created_at            timestamptz(6) NOT NULL DEFAULT now(),
  updated_at            timestamptz(6) NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
--  3. Directional threshold integrity
--  ---------------------------------------------------------------------------
--  HIGHER_IS_BETTER — the good side is up, so the target is the highest
--  number and the thresholds step DOWN to the critical floor.
ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_hib_order;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_hib_order
  CHECK (
    direction <> 'HIGHER_IS_BETTER'
    OR (target_value >= warning_threshold AND warning_threshold >= critical_threshold)
  );

--  LOWER_IS_BETTER — the good side is down (DSO, FCR, mortality), so the
--  target is the lowest number and the thresholds step UP to the critical cap.
ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_lib_order;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_lib_order
  CHECK (
    direction <> 'LOWER_IS_BETTER'
    OR (target_value <= warning_threshold AND warning_threshold <= critical_threshold)
  );

--  TARGET_BAND — must carry an upper bound, and the band must be
--  critical <= warning <= target <= band_upper_target.
ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_band;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_band
  CHECK (
    direction <> 'TARGET_BAND'
    OR (
      band_upper_target IS NOT NULL
      AND critical_threshold <= warning_threshold
      AND warning_threshold <= target_value
      AND target_value <= band_upper_target
    )
  );

--  A band upper bound is meaningless outside TARGET_BAND — reject it there
--  rather than carrying a stray number that looks like a second target.
ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_band_only;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_band_only
  CHECK (direction = 'TARGET_BAND' OR band_upper_target IS NULL);

--  The Board resolution reference is what makes a target auditable; a blank
--  string is not a resolution.
ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_resolution_ref;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_resolution_ref
  CHECK (length(btrim(board_resolution_ref)) > 0);

ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_category;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_category
  CHECK (category IN ('AGRO_EXPORT','POULTRY_FARM','WORKING_CAPITAL','GROUP_FINANCIAL'));

ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_metric_key;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_metric_key
  CHECK (metric_key ~ '^[A-Z][A-Z0-9_]{2,63}$');

ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_version;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_version
  CHECK (version >= 1);

--  A site override belongs to the poultry farm division — an export metric
--  cannot be scoped to a poultry house.
ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_site_division;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_site_division
  CHECK (farm_site_id IS NULL OR division = 'POULTRY_FARM');

-- ---------------------------------------------------------------------------
--  4. The scope-uniqueness index
--  ---------------------------------------------------------------------------
--  ONE active row per (metric, division, site, fiscal year). NULLS NOT
--  DISTINCT (PostgreSQL 15+) makes the NULL sentinels compare equal, so a
--  group-evergreen row (division IS NULL, farm_site_id IS NULL, fiscal_year IS
--  NULL) cannot be inserted twice — a plain UNIQUE() would allow it, because
--  NULL <> NULL. An expression index over COALESCE(division::text, …) cannot be
--  used here: the enum-to-text cast is STABLE, not IMMUTABLE, and PostgreSQL
--  rejects it in an index expression (42P17).
CREATE UNIQUE INDEX IF NOT EXISTS uq_board_kpi_targets_scope
  ON public.board_kpi_targets (metric_key, division, farm_site_id, fiscal_year)
  NULLS NOT DISTINCT;

-- ---------------------------------------------------------------------------
--  5. Foreign keys & lookup indexes
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'board_kpi_targets_farm_site_id_fkey') THEN
    ALTER TABLE public.board_kpi_targets
      ADD CONSTRAINT board_kpi_targets_farm_site_id_fkey
      FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id)
      ON UPDATE CASCADE ON DELETE RESTRICT;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'board_kpi_targets_updated_by_id_fkey') THEN
    ALTER TABLE public.board_kpi_targets
      ADD CONSTRAINT board_kpi_targets_updated_by_id_fkey
      FOREIGN KEY (updated_by_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_board_kpi_targets_metric_active
  ON public.board_kpi_targets (metric_key, is_active);
CREATE INDEX IF NOT EXISTS idx_board_kpi_targets_category_active
  ON public.board_kpi_targets (category, is_active);
CREATE INDEX IF NOT EXISTS idx_board_kpi_targets_division_active
  ON public.board_kpi_targets (division, is_active);
CREATE INDEX IF NOT EXISTS idx_board_kpi_targets_site_active
  ON public.board_kpi_targets (farm_site_id, is_active);
CREATE INDEX IF NOT EXISTS idx_board_kpi_targets_fiscal_year
  ON public.board_kpi_targets (fiscal_year);
