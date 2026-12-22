-- ============================================================================
--  0028 — FP&A: EXECUTIVE TARGET-SETTING ENGINE & ENTERPRISE BUDGET ENGINE
--  ---------------------------------------------------------------------------
--  ADDITIVE ONLY. No table is dropped, no column is dropped or renamed, no row
--  is deleted. Every statement is idempotent so a partial re-run is safe. This
--  migration:
--
--    1. extends two existing enums in place (`BudgetStatus` gains the review /
--       approval / lock / supersession states; `KpiTargetUnit` gains `MT` so a
--       tonnage target on the shelling floor is expressible);
--    2. creates the `ExecutiveTargetPlanStatus` lifecycle enum;
--    3. creates `executive_target_plans` — the governing target plan a Director
--       or CFO activates for a fiscal year and (optionally) a division scope,
--       with an optional link to the budget header that derives it;
--    4. creates `executive_kpi_target_revisions` — the immutable audit trail of
--       every target value change (what it was, what it became, why, by whom);
--    5. extends `board_kpi_targets` with plan linkage, stretch value, budget
--       derivation metadata, scorecard weight and owner role;
--    6. extends `budget_headers` with versioning (baseline / reforecast), the
--       planning FX & inflation assumptions, the pre-spend enforcement mode,
--       the watch-utilisation threshold and the review / approval / lock
--       stamps, plus the partial unique index that allows exactly ONE
--       `ACTIVE_APPROVED` budget per (fiscal_year, division_scope);
--    7. extends `budget_lines` with the virement net and the revised amount
--       (CHECK: revised = original + virement), the 12-month spread method and
--       variance commentary — the original `budget_amount_ngn` is preserved
--       untouched and stays the contractual original;
--    8. creates `budget_operational_drivers` — the non-financial volume driver
--       layer (FOB containers, hen-days, crates, milling tons) that compiles
--       DOWN to GL budget lines;
--    9. creates `budget_virements` (`VIR-YYMM-XXX`) — maker-checker budget
--       transfers between lines;
--   10. creates `budget_override_logs` — every pre-spend guard evaluation that
--       needed (or was refused) a CFO override.
--
--  Rollback: the five new tables reference existing tables outward and are
--  self-contained; drop them in reverse order, drop the new enum, and drop the
--  added columns. No existing data is lost by the rollback.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1. Enum extensions (in place — ADD VALUE never rewrites existing rows)
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ExecutiveTargetPlanStatus') THEN
    CREATE TYPE "ExecutiveTargetPlanStatus" AS ENUM (
      'DRAFT','PENDING_APPROVAL','ACTIVE_APPROVED','SUPERSEDED','ARCHIVED'
    );
  END IF;
END $$;

ALTER TYPE "BudgetStatus" ADD VALUE IF NOT EXISTS 'IN_REVIEW';
ALTER TYPE "BudgetStatus" ADD VALUE IF NOT EXISTS 'PENDING_APPROVAL';
ALTER TYPE "BudgetStatus" ADD VALUE IF NOT EXISTS 'LOCKED_CLOSED';
ALTER TYPE "BudgetStatus" ADD VALUE IF NOT EXISTS 'REJECTED';
ALTER TYPE "BudgetStatus" ADD VALUE IF NOT EXISTS 'SUPERSEDED';

ALTER TYPE "KpiTargetUnit" ADD VALUE IF NOT EXISTS 'MT';

-- ---------------------------------------------------------------------------
--  2. executive_target_plans
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.executive_target_plans (
  id                             uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  plan_ref                       varchar(40) NOT NULL,
  name                           varchar(160) NOT NULL,
  fiscal_year                    integer NOT NULL,
  division_scope                 "BusinessDivision",
  status                         "ExecutiveTargetPlanStatus" NOT NULL DEFAULT 'DRAFT',
  board_resolution_ref           varchar(80) NOT NULL,
  mandate_narrative              text,
  linked_budget_header_id        uuid,
  auto_sync_financial_targets    boolean NOT NULL DEFAULT FALSE,
  parent_baseline_plan_id        uuid,
  effective_from                 date,
  effective_to                   date,
  notes                          text,
  version                        integer NOT NULL DEFAULT 1,
  created_by_id                  uuid NOT NULL,
  submitted_by_id                uuid,
  submitted_at                   timestamptz(6),
  approved_by_id                 uuid,
  approved_at                    timestamptz(6),
  archived_at                    timestamptz(6),
  created_at                     timestamptz(6) NOT NULL DEFAULT now(),
  updated_at                     timestamptz(6) NOT NULL DEFAULT now()
);

--  The reference shape `TGT-YYYY-XX` is enforced so a hand-typed plan ref
--  cannot collide with the allocator's own sequence.
ALTER TABLE public.executive_target_plans DROP CONSTRAINT IF EXISTS chk_exec_target_plan_ref;
ALTER TABLE public.executive_target_plans
  ADD CONSTRAINT chk_exec_target_plan_ref
  CHECK (plan_ref ~ '^TGT-[0-9]{4}-[0-9]{2,4}$');

ALTER TABLE public.executive_target_plans DROP CONSTRAINT IF EXISTS chk_exec_target_plan_fiscal_year;
ALTER TABLE public.executive_target_plans
  ADD CONSTRAINT chk_exec_target_plan_fiscal_year
  CHECK (fiscal_year >= 2000 AND fiscal_year <= 2100);

ALTER TABLE public.executive_target_plans DROP CONSTRAINT IF EXISTS chk_exec_target_plan_name_nonempty;
ALTER TABLE public.executive_target_plans
  ADD CONSTRAINT chk_exec_target_plan_name_nonempty
  CHECK (length(btrim(name)) > 0);

ALTER TABLE public.executive_target_plans DROP CONSTRAINT IF EXISTS chk_exec_target_plan_resolution_nonempty;
ALTER TABLE public.executive_target_plans
  ADD CONSTRAINT chk_exec_target_plan_resolution_nonempty
  CHECK (length(btrim(board_resolution_ref)) > 0);

ALTER TABLE public.executive_target_plans DROP CONSTRAINT IF EXISTS chk_exec_target_plan_version;
ALTER TABLE public.executive_target_plans
  ADD CONSTRAINT chk_exec_target_plan_version
  CHECK (version >= 1);

--  An approved plan must carry the approval stamp — a plan cannot be
--  ACTIVE_APPROVED with nobody accountable for activating it.
ALTER TABLE public.executive_target_plans DROP CONSTRAINT IF EXISTS chk_exec_target_plan_approved_stamp;
ALTER TABLE public.executive_target_plans
  ADD CONSTRAINT chk_exec_target_plan_approved_stamp
  CHECK (status <> 'ACTIVE_APPROVED' OR approved_at IS NOT NULL);

ALTER TABLE public.executive_target_plans DROP CONSTRAINT IF EXISTS chk_exec_target_plan_effective_window;
ALTER TABLE public.executive_target_plans
  ADD CONSTRAINT chk_exec_target_plan_effective_window
  CHECK (effective_to IS NULL OR effective_from IS NULL OR effective_to >= effective_from);

--  ONE active plan per (fiscal year, division scope). NULLS NOT DISTINCT so
--  the group-wide scope (division_scope IS NULL) collides with itself the same
--  way a division scope does — a plain UNIQUE would let two group-wide active
--  plans coexist because NULL <> NULL. An expression index over
--  COALESCE(division_scope::text, …) is not usable: the enum-to-text cast is
--  STABLE, not IMMUTABLE (42P17).
CREATE UNIQUE INDEX IF NOT EXISTS uq_exec_target_plans_active_scope
  ON public.executive_target_plans (fiscal_year, division_scope)
  NULLS NOT DISTINCT
  WHERE status = 'ACTIVE_APPROVED';

CREATE UNIQUE INDEX IF NOT EXISTS uq_exec_target_plans_plan_ref
  ON public.executive_target_plans (plan_ref);

CREATE INDEX IF NOT EXISTS idx_exec_target_plans_fiscal_year_status
  ON public.executive_target_plans (fiscal_year, status);
CREATE INDEX IF NOT EXISTS idx_exec_target_plans_division
  ON public.executive_target_plans (division_scope);

-- ---------------------------------------------------------------------------
--  3. executive_kpi_target_revisions — immutable target change trail
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.executive_kpi_target_revisions (
  id                       uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  plan_id                  uuid NOT NULL,
  board_kpi_target_id      uuid,
  metric_key               varchar(64) NOT NULL,
  revision_no              integer NOT NULL DEFAULT 1,
  previous_target_value    numeric(18, 4),
  new_target_value         numeric(18, 4) NOT NULL,
  previous_warning         numeric(18, 4),
  new_warning              numeric(18, 4),
  previous_critical        numeric(18, 4),
  new_critical             numeric(18, 4),
  change_reason            varchar(400) NOT NULL,
  source                   varchar(40) NOT NULL DEFAULT 'MANUAL',
  changed_by_id            uuid,
  created_at               timestamptz(6) NOT NULL DEFAULT now()
);

ALTER TABLE public.executive_kpi_target_revisions DROP CONSTRAINT IF EXISTS chk_exec_kpi_revision_metric_key;
ALTER TABLE public.executive_kpi_target_revisions
  ADD CONSTRAINT chk_exec_kpi_revision_metric_key
  CHECK (metric_key ~ '^[A-Z][A-Z0-9_]{2,63}$');

ALTER TABLE public.executive_kpi_target_revisions DROP CONSTRAINT IF EXISTS chk_exec_kpi_revision_no;
ALTER TABLE public.executive_kpi_target_revisions
  ADD CONSTRAINT chk_exec_kpi_revision_no
  CHECK (revision_no >= 1);

ALTER TABLE public.executive_kpi_target_revisions DROP CONSTRAINT IF EXISTS chk_exec_kpi_revision_source;
ALTER TABLE public.executive_kpi_target_revisions
  ADD CONSTRAINT chk_exec_kpi_revision_source
  CHECK (source IN ('MANUAL','BUDGET_DERIVED','SEED','SYNC','IMPORT'));

ALTER TABLE public.executive_kpi_target_revisions DROP CONSTRAINT IF EXISTS chk_exec_kpi_revision_reason;
ALTER TABLE public.executive_kpi_target_revisions
  ADD CONSTRAINT chk_exec_kpi_revision_reason
  CHECK (length(btrim(change_reason)) > 0);

CREATE INDEX IF NOT EXISTS idx_exec_kpi_revisions_plan_metric
  ON public.executive_kpi_target_revisions (plan_id, metric_key, revision_no);
CREATE INDEX IF NOT EXISTS idx_exec_kpi_revisions_metric_created
  ON public.executive_kpi_target_revisions (metric_key, created_at);

-- ---------------------------------------------------------------------------
--  4. board_kpi_targets — plan linkage, stretch, derivation, weight, owner
--  Every column is nullable or defaulted so existing rows are untouched.
-- ---------------------------------------------------------------------------
ALTER TABLE public.board_kpi_targets ADD COLUMN IF NOT EXISTS plan_id                 uuid;
ALTER TABLE public.board_kpi_targets ADD COLUMN IF NOT EXISTS stretch_target_value    numeric(18, 4);
ALTER TABLE public.board_kpi_targets ADD COLUMN IF NOT EXISTS is_derived_from_budget boolean NOT NULL DEFAULT FALSE;
ALTER TABLE public.board_kpi_targets ADD COLUMN IF NOT EXISTS derived_formula_key     varchar(64);
ALTER TABLE public.board_kpi_targets ADD COLUMN IF NOT EXISTS scorecard_weight        numeric(6, 3) NOT NULL DEFAULT 0;
ALTER TABLE public.board_kpi_targets ADD COLUMN IF NOT EXISTS owner_role              varchar(40);

ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_scorecard_weight;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_scorecard_weight
  CHECK (scorecard_weight >= 0 AND scorecard_weight <= 100);

ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_owner_role;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_owner_role
  CHECK (owner_role IS NULL OR owner_role IN ('DIRECTOR','CFO','ACCOUNTANT','HOD','OPERATIONS_STAFF','FARM_MANAGER','HR_MANAGER'));

--  A target that claims to be budget-derived must name the formula it came
--  from, otherwise the coherence panel cannot trace or re-derive it.
ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_derivation;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_derivation
  CHECK (is_derived_from_budget = FALSE OR (derived_formula_key IS NOT NULL AND length(btrim(derived_formula_key)) > 0));

--  Stretch must be at least as demanding as the base target on an up-is-good
--  metric, and no looser than it on a down-is-good metric.
ALTER TABLE public.board_kpi_targets DROP CONSTRAINT IF EXISTS chk_board_kpi_target_stretch;
ALTER TABLE public.board_kpi_targets
  ADD CONSTRAINT chk_board_kpi_target_stretch
  CHECK (
    stretch_target_value IS NULL
    OR direction = 'TARGET_BAND'
    OR (direction = 'HIGHER_IS_BETTER' AND stretch_target_value >= target_value)
    OR (direction = 'LOWER_IS_BETTER' AND stretch_target_value <= target_value)
  );

CREATE INDEX IF NOT EXISTS idx_board_kpi_targets_plan
  ON public.board_kpi_targets (plan_id);
CREATE INDEX IF NOT EXISTS idx_board_kpi_targets_derived
  ON public.board_kpi_targets (is_derived_from_budget);

-- ---------------------------------------------------------------------------
--  5. budget_headers — versioning, planning assumptions, enforcement, stamps
-- ---------------------------------------------------------------------------
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS version_type              varchar(24) NOT NULL DEFAULT 'BASELINE';
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS parent_baseline_budget_id  uuid;
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS planning_fx_rate_usd_ngn  numeric(18, 4) NOT NULL DEFAULT 1;
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS inflation_escalation_pct  numeric(6, 3) NOT NULL DEFAULT 0;
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS enforcement_mode          varchar(40) NOT NULL DEFAULT 'ADVISORY_WARNING';
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS watch_utilization_pct     numeric(6, 3) NOT NULL DEFAULT 85;
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS revision_no               integer NOT NULL DEFAULT 1;
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS submitted_by_id           uuid;
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS submitted_at              timestamptz(6);
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS reviewed_by_id            uuid;
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS reviewed_at               timestamptz(6);
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS approved_at               timestamptz(6);
ALTER TABLE public.budget_headers ADD COLUMN IF NOT EXISTS locked_at                 timestamptz(6);

ALTER TABLE public.budget_headers DROP CONSTRAINT IF EXISTS chk_budget_header_version_type;
ALTER TABLE public.budget_headers
  ADD CONSTRAINT chk_budget_header_version_type
  CHECK (version_type IN ('BASELINE','REFORECAST','ROLLING','SUPPLEMENTARY'));

ALTER TABLE public.budget_headers DROP CONSTRAINT IF EXISTS chk_budget_header_enforcement_mode;
ALTER TABLE public.budget_headers
  ADD CONSTRAINT chk_budget_header_enforcement_mode
  CHECK (enforcement_mode IN ('ADVISORY_WARNING','SOFT_BLOCK_REQUIRES_CFO_OVERRIDE','STRICT_HARD_CAP'));

ALTER TABLE public.budget_headers DROP CONSTRAINT IF EXISTS chk_budget_header_watch_pct;
ALTER TABLE public.budget_headers
  ADD CONSTRAINT chk_budget_header_watch_pct
  CHECK (watch_utilization_pct >= 0 AND watch_utilization_pct <= 200);

ALTER TABLE public.budget_headers DROP CONSTRAINT IF EXISTS chk_budget_header_fx_rate;
ALTER TABLE public.budget_headers
  ADD CONSTRAINT chk_budget_header_fx_rate
  CHECK (planning_fx_rate_usd_ngn > 0);

ALTER TABLE public.budget_headers DROP CONSTRAINT IF EXISTS chk_budget_header_inflation;
ALTER TABLE public.budget_headers
  ADD CONSTRAINT chk_budget_header_inflation
  CHECK (inflation_escalation_pct >= -100 AND inflation_escalation_pct <= 100);

ALTER TABLE public.budget_headers DROP CONSTRAINT IF EXISTS chk_budget_header_revision_no;
ALTER TABLE public.budget_headers
  ADD CONSTRAINT chk_budget_header_revision_no
  CHECK (revision_no >= 1);

--  ONE live budget per (fiscal year, division scope). A reforecast supersedes
--  the baseline by moving it to SUPERSEDED/ARCHIVED before it is activated, so
--  the index never has to tolerate two live rows. NULLS NOT DISTINCT makes the
--  group-wide scope (division_scope IS NULL) behave like any other scope.
CREATE UNIQUE INDEX IF NOT EXISTS uq_budget_headers_active_scope
  ON public.budget_headers (fiscal_year, division_scope)
  NULLS NOT DISTINCT
  WHERE status = 'ACTIVE_APPROVED';

CREATE INDEX IF NOT EXISTS idx_budget_headers_version_type
  ON public.budget_headers (version_type);
CREATE INDEX IF NOT EXISTS idx_budget_headers_parent
  ON public.budget_headers (parent_baseline_budget_id);

-- ---------------------------------------------------------------------------
--  6. budget_lines — virement net, revised amount, spread method, commentary
--  `budget_amount_ngn` stays the contractual original. `revised_amount_ngn`
--  starts equal to it and only moves when a virement is approved.
-- ---------------------------------------------------------------------------
ALTER TABLE public.budget_lines ADD COLUMN IF NOT EXISTS virement_net_ngn    numeric(20, 2) NOT NULL DEFAULT 0;
ALTER TABLE public.budget_lines ADD COLUMN IF NOT EXISTS revised_amount_ngn  numeric(20, 2) NOT NULL DEFAULT 0;
ALTER TABLE public.budget_lines ADD COLUMN IF NOT EXISTS spread_method       varchar(40) NOT NULL DEFAULT 'EVEN_12';
ALTER TABLE public.budget_lines ADD COLUMN IF NOT EXISTS variance_commentary text;

--  Back-fill the revised amount for any pre-existing line so the CHECK below
--  holds for old rows the moment it is added.
UPDATE public.budget_lines
   SET revised_amount_ngn = budget_amount_ngn + COALESCE(virement_net_ngn, 0)
 WHERE revised_amount_ngn = 0
   AND (budget_amount_ngn + COALESCE(virement_net_ngn, 0)) <> 0;

ALTER TABLE public.budget_lines DROP CONSTRAINT IF EXISTS chk_budget_line_revised_identity;
ALTER TABLE public.budget_lines
  ADD CONSTRAINT chk_budget_line_revised_identity
  CHECK (revised_amount_ngn = budget_amount_ngn + virement_net_ngn);

ALTER TABLE public.budget_lines DROP CONSTRAINT IF EXISTS chk_budget_line_revised_nonneg;
ALTER TABLE public.budget_lines
  ADD CONSTRAINT chk_budget_line_revised_nonneg
  CHECK (revised_amount_ngn >= 0);

ALTER TABLE public.budget_lines DROP CONSTRAINT IF EXISTS chk_budget_line_spread_method;
ALTER TABLE public.budget_lines
  ADD CONSTRAINT chk_budget_line_spread_method
  CHECK (spread_method IN ('EVEN_12','GUM_SEASONAL_CURVE','PRIOR_YEAR_ACTUALS','MANUAL','DRIVER_BASED','FRONT_LOADED','BACK_LOADED'));

CREATE INDEX IF NOT EXISTS idx_budget_lines_header
  ON public.budget_lines (budget_header_id);

-- ---------------------------------------------------------------------------
--  7. budget_operational_drivers — the volume layer under the money layer
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.budget_operational_drivers (
  id                 uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  budget_header_id   uuid NOT NULL,
  driver_key         varchar(64) NOT NULL,
  label              varchar(160) NOT NULL,
  unit               varchar(24) NOT NULL,
  division           "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  driver_quantity    numeric(18, 4) NOT NULL DEFAULT 0,
  rate_ngn           numeric(18, 4) NOT NULL DEFAULT 0,
  rate_usd           numeric(18, 4),
  gl_account_id      uuid,
  gl_account_code    varchar(20),
  period_scope       varchar(20) NOT NULL DEFAULT 'FULL_YEAR',
  notes              text,
  created_at         timestamptz(6) NOT NULL DEFAULT now(),
  updated_at         timestamptz(6) NOT NULL DEFAULT now()
);

ALTER TABLE public.budget_operational_drivers DROP CONSTRAINT IF EXISTS chk_budget_driver_key;
ALTER TABLE public.budget_operational_drivers
  ADD CONSTRAINT chk_budget_driver_key
  CHECK (driver_key ~ '^[A-Z][A-Z0-9_]{2,63}$');

ALTER TABLE public.budget_operational_drivers DROP CONSTRAINT IF EXISTS chk_budget_driver_quantity;
ALTER TABLE public.budget_operational_drivers
  ADD CONSTRAINT chk_budget_driver_quantity
  CHECK (driver_quantity >= 0);

ALTER TABLE public.budget_operational_drivers DROP CONSTRAINT IF EXISTS chk_budget_driver_rate;
ALTER TABLE public.budget_operational_drivers
  ADD CONSTRAINT chk_budget_driver_rate
  CHECK (rate_ngn >= 0 AND (rate_usd IS NULL OR rate_usd >= 0));

ALTER TABLE public.budget_operational_drivers DROP CONSTRAINT IF EXISTS chk_budget_driver_period_scope;
ALTER TABLE public.budget_operational_drivers
  ADD CONSTRAINT chk_budget_driver_period_scope
  CHECK (period_scope IN ('FULL_YEAR','MONTHLY','SEASONAL','QUARTERLY'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_budget_driver_scope
  ON public.budget_operational_drivers (budget_header_id, driver_key, division);
CREATE INDEX IF NOT EXISTS idx_budget_drivers_header
  ON public.budget_operational_drivers (budget_header_id);

-- ---------------------------------------------------------------------------
--  8. budget_virements — maker-checker transfers between budget lines
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.budget_virements (
  id                  uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  virement_ref        varchar(40) NOT NULL,
  budget_header_id    uuid NOT NULL,
  from_budget_line_id uuid,
  to_budget_line_id   uuid,
  from_gl_account_id  uuid,
  to_gl_account_id    uuid,
  from_division       "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  to_division         "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  amount_ngn          numeric(20, 2) NOT NULL,
  reason              varchar(400) NOT NULL,
  status              "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
  requested_by_id     uuid NOT NULL,
  reviewed_by_id      uuid,
  reviewed_at         timestamptz(6),
  approval_notes      text,
  created_at          timestamptz(6) NOT NULL DEFAULT now(),
  updated_at          timestamptz(6) NOT NULL DEFAULT now()
);

ALTER TABLE public.budget_virements DROP CONSTRAINT IF EXISTS chk_budget_virement_ref;
ALTER TABLE public.budget_virements
  ADD CONSTRAINT chk_budget_virement_ref
  CHECK (virement_ref ~ '^VIR-[0-9]{4}-[0-9]{2,4}$');

ALTER TABLE public.budget_virements DROP CONSTRAINT IF EXISTS chk_budget_virement_amount;
ALTER TABLE public.budget_virements
  ADD CONSTRAINT chk_budget_virement_amount
  CHECK (amount_ngn > 0);

ALTER TABLE public.budget_virements DROP CONSTRAINT IF EXISTS chk_budget_virement_reason;
ALTER TABLE public.budget_virements
  ADD CONSTRAINT chk_budget_virement_reason
  CHECK (length(btrim(reason)) > 0);

--  A transfer must actually move money somewhere else — the same account in
--  the same division on both sides is a no-op dressed up as a virement.
ALTER TABLE public.budget_virements DROP CONSTRAINT IF EXISTS chk_budget_virement_distinct_gl;
ALTER TABLE public.budget_virements
  ADD CONSTRAINT chk_budget_virement_distinct_gl
  CHECK (
    from_gl_account_id IS NULL
    OR to_gl_account_id IS NULL
    OR from_gl_account_id <> to_gl_account_id
    OR from_division <> to_division
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_budget_virements_ref
  ON public.budget_virements (virement_ref);
CREATE INDEX IF NOT EXISTS idx_budget_virements_header_status
  ON public.budget_virements (budget_header_id, status);
CREATE INDEX IF NOT EXISTS idx_budget_virements_requested_by
  ON public.budget_virements (requested_by_id);

-- ---------------------------------------------------------------------------
--  9. budget_override_logs — every pre-spend guard decision that mattered
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.budget_override_logs (
  id                    uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  budget_header_id      uuid,
  budget_line_id        uuid,
  gl_account_id         uuid,
  division              "BusinessDivision",
  fiscal_year           integer,
  fiscal_period_id      uuid,
  requested_amount_ngn  numeric(20, 2) NOT NULL DEFAULT 0,
  available_budget_ngn  numeric(20, 2) NOT NULL DEFAULT 0,
  utilization_pct       numeric(8, 3),
  guard_status          varchar(40) NOT NULL,
  enforcement_mode      varchar(40) NOT NULL,
  override_granted      boolean NOT NULL DEFAULT FALSE,
  source_type           varchar(60) NOT NULL,
  source_ref            varchar(80),
  source_id             uuid,
  reason                varchar(400),
  actor_id              uuid,
  created_at            timestamptz(6) NOT NULL DEFAULT now()
);

ALTER TABLE public.budget_override_logs DROP CONSTRAINT IF EXISTS chk_budget_override_guard_status;
ALTER TABLE public.budget_override_logs
  ADD CONSTRAINT chk_budget_override_guard_status
  CHECK (guard_status IN ('OK','WATCH','WARN','BLOCK','NO_BUDGET'));

ALTER TABLE public.budget_override_logs DROP CONSTRAINT IF EXISTS chk_budget_override_enforcement_mode;
ALTER TABLE public.budget_override_logs
  ADD CONSTRAINT chk_budget_override_enforcement_mode
  CHECK (enforcement_mode IN ('ADVISORY_WARNING','SOFT_BLOCK_REQUIRES_CFO_OVERRIDE','STRICT_HARD_CAP'));

ALTER TABLE public.budget_override_logs DROP CONSTRAINT IF EXISTS chk_budget_override_amount;
ALTER TABLE public.budget_override_logs
  ADD CONSTRAINT chk_budget_override_amount
  CHECK (requested_amount_ngn >= 0 AND available_budget_ngn >= 0);

CREATE INDEX IF NOT EXISTS idx_budget_override_logs_header
  ON public.budget_override_logs (budget_header_id, created_at);
CREATE INDEX IF NOT EXISTS idx_budget_override_logs_source
  ON public.budget_override_logs (source_type, source_ref);
CREATE INDEX IF NOT EXISTS idx_budget_override_logs_account_period
  ON public.budget_override_logs (gl_account_id, fiscal_period_id);

-- ---------------------------------------------------------------------------
-- 10. Foreign keys (all point OUT of the new tables into existing ones)
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'executive_target_plans_created_by_id_fkey') THEN
    ALTER TABLE public.executive_target_plans
      ADD CONSTRAINT executive_target_plans_created_by_id_fkey
      FOREIGN KEY (created_by_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE RESTRICT;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'executive_target_plans_submitted_by_id_fkey') THEN
    ALTER TABLE public.executive_target_plans
      ADD CONSTRAINT executive_target_plans_submitted_by_id_fkey
      FOREIGN KEY (submitted_by_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'executive_target_plans_approved_by_id_fkey') THEN
    ALTER TABLE public.executive_target_plans
      ADD CONSTRAINT executive_target_plans_approved_by_id_fkey
      FOREIGN KEY (approved_by_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'executive_target_plans_linked_budget_header_id_fkey') THEN
    ALTER TABLE public.executive_target_plans
      ADD CONSTRAINT executive_target_plans_linked_budget_header_id_fkey
      FOREIGN KEY (linked_budget_header_id) REFERENCES public.budget_headers(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'executive_target_plans_parent_baseline_plan_id_fkey') THEN
    ALTER TABLE public.executive_target_plans
      ADD CONSTRAINT executive_target_plans_parent_baseline_plan_id_fkey
      FOREIGN KEY (parent_baseline_plan_id) REFERENCES public.executive_target_plans(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'executive_kpi_target_revisions_plan_id_fkey') THEN
    ALTER TABLE public.executive_kpi_target_revisions
      ADD CONSTRAINT executive_kpi_target_revisions_plan_id_fkey
      FOREIGN KEY (plan_id) REFERENCES public.executive_target_plans(id)
      ON UPDATE CASCADE ON DELETE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'executive_kpi_target_revisions_board_kpi_target_id_fkey') THEN
    ALTER TABLE public.executive_kpi_target_revisions
      ADD CONSTRAINT executive_kpi_target_revisions_board_kpi_target_id_fkey
      FOREIGN KEY (board_kpi_target_id) REFERENCES public.board_kpi_targets(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'executive_kpi_target_revisions_changed_by_id_fkey') THEN
    ALTER TABLE public.executive_kpi_target_revisions
      ADD CONSTRAINT executive_kpi_target_revisions_changed_by_id_fkey
      FOREIGN KEY (changed_by_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'board_kpi_targets_plan_id_fkey') THEN
    ALTER TABLE public.board_kpi_targets
      ADD CONSTRAINT board_kpi_targets_plan_id_fkey
      FOREIGN KEY (plan_id) REFERENCES public.executive_target_plans(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_headers_parent_baseline_budget_id_fkey') THEN
    ALTER TABLE public.budget_headers
      ADD CONSTRAINT budget_headers_parent_baseline_budget_id_fkey
      FOREIGN KEY (parent_baseline_budget_id) REFERENCES public.budget_headers(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_headers_submitted_by_id_fkey') THEN
    ALTER TABLE public.budget_headers
      ADD CONSTRAINT budget_headers_submitted_by_id_fkey
      FOREIGN KEY (submitted_by_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_headers_reviewed_by_id_fkey') THEN
    ALTER TABLE public.budget_headers
      ADD CONSTRAINT budget_headers_reviewed_by_id_fkey
      FOREIGN KEY (reviewed_by_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_operational_drivers_budget_header_id_fkey') THEN
    ALTER TABLE public.budget_operational_drivers
      ADD CONSTRAINT budget_operational_drivers_budget_header_id_fkey
      FOREIGN KEY (budget_header_id) REFERENCES public.budget_headers(id)
      ON UPDATE CASCADE ON DELETE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_operational_drivers_gl_account_id_fkey') THEN
    ALTER TABLE public.budget_operational_drivers
      ADD CONSTRAINT budget_operational_drivers_gl_account_id_fkey
      FOREIGN KEY (gl_account_id) REFERENCES public.gl_accounts(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_virements_budget_header_id_fkey') THEN
    ALTER TABLE public.budget_virements
      ADD CONSTRAINT budget_virements_budget_header_id_fkey
      FOREIGN KEY (budget_header_id) REFERENCES public.budget_headers(id)
      ON UPDATE CASCADE ON DELETE CASCADE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_virements_from_budget_line_id_fkey') THEN
    ALTER TABLE public.budget_virements
      ADD CONSTRAINT budget_virements_from_budget_line_id_fkey
      FOREIGN KEY (from_budget_line_id) REFERENCES public.budget_lines(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_virements_to_budget_line_id_fkey') THEN
    ALTER TABLE public.budget_virements
      ADD CONSTRAINT budget_virements_to_budget_line_id_fkey
      FOREIGN KEY (to_budget_line_id) REFERENCES public.budget_lines(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_virements_from_gl_account_id_fkey') THEN
    ALTER TABLE public.budget_virements
      ADD CONSTRAINT budget_virements_from_gl_account_id_fkey
      FOREIGN KEY (from_gl_account_id) REFERENCES public.gl_accounts(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_virements_to_gl_account_id_fkey') THEN
    ALTER TABLE public.budget_virements
      ADD CONSTRAINT budget_virements_to_gl_account_id_fkey
      FOREIGN KEY (to_gl_account_id) REFERENCES public.gl_accounts(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_virements_requested_by_id_fkey') THEN
    ALTER TABLE public.budget_virements
      ADD CONSTRAINT budget_virements_requested_by_id_fkey
      FOREIGN KEY (requested_by_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE RESTRICT;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_virements_reviewed_by_id_fkey') THEN
    ALTER TABLE public.budget_virements
      ADD CONSTRAINT budget_virements_reviewed_by_id_fkey
      FOREIGN KEY (reviewed_by_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_override_logs_budget_header_id_fkey') THEN
    ALTER TABLE public.budget_override_logs
      ADD CONSTRAINT budget_override_logs_budget_header_id_fkey
      FOREIGN KEY (budget_header_id) REFERENCES public.budget_headers(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_override_logs_budget_line_id_fkey') THEN
    ALTER TABLE public.budget_override_logs
      ADD CONSTRAINT budget_override_logs_budget_line_id_fkey
      FOREIGN KEY (budget_line_id) REFERENCES public.budget_lines(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_override_logs_gl_account_id_fkey') THEN
    ALTER TABLE public.budget_override_logs
      ADD CONSTRAINT budget_override_logs_gl_account_id_fkey
      FOREIGN KEY (gl_account_id) REFERENCES public.gl_accounts(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_override_logs_fiscal_period_id_fkey') THEN
    ALTER TABLE public.budget_override_logs
      ADD CONSTRAINT budget_override_logs_fiscal_period_id_fkey
      FOREIGN KEY (fiscal_period_id) REFERENCES public.fiscal_periods(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'budget_override_logs_actor_id_fkey') THEN
    ALTER TABLE public.budget_override_logs
      ADD CONSTRAINT budget_override_logs_actor_id_fkey
      FOREIGN KEY (actor_id) REFERENCES public.users(id)
      ON UPDATE CASCADE ON DELETE SET NULL;
  END IF;
END $$;
