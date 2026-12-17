-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0016_poultry_integrity
--  ---------------------------------------------------------------------------
--  The invariants the Prisma schema cannot express, enforced in PostgreSQL so
--  a bad write is rejected at the database, not merely hidden in the UI:
--
--    1. Non-negative headcounts and mass on flocks, daily pen logs, egg
--       collections and feed.
--    2. Arithmetic identities written as CHECK constraints:
--         closing_birds   = opening_birds - mortality_count - culled_count
--         total_eggs      = morning + midday + evening
--         total_eggs      = sum of the five grades
--         good_salable    = total_eggs - broken_spoiled
--         journal balance = SUM(debit) = SUM(credit) per entry
--    3. A fiscal-period lock table + `enforce_open_fiscal_period()` trigger
--       so a closed period cannot be posted into after the CFO closes it.
--    4. The poultry IFRS chart of accounts (1440 … 6120) and the two farm
--       sites bootstrapped against the existing farm-land fixed assets.
--
--  Idempotent: every object is created IF NOT EXISTS or dropped-if-exists
--  before re-adding, so re-running the file does not fail.
-- ============================================================================


-- ============================================================================
--  1. CHECK CONSTRAINTS — HEADCOUNTS, MASS, EGG ARITHMETIC
-- ============================================================================

-- ---- flock_batches ---------------------------------------------------------
ALTER TABLE public.flock_batches DROP CONSTRAINT IF EXISTS chk_flock_initial_birds_pos;
ALTER TABLE public.flock_batches ADD CONSTRAINT chk_flock_initial_birds_pos
  CHECK (initial_bird_count > 0);

ALTER TABLE public.flock_batches DROP CONSTRAINT IF EXISTS chk_flock_counts_nonneg;
ALTER TABLE public.flock_batches ADD CONSTRAINT chk_flock_counts_nonneg
  CHECK (
    current_live_birds >= 0 AND
    cumulative_mortality >= 0 AND
    cumulative_culled >= 0 AND
    cumulative_sold_birds >= 0
  );

-- Live birds can never exceed the birds that were put in.
ALTER TABLE public.flock_batches DROP CONSTRAINT IF EXISTS chk_flock_live_le_initial;
ALTER TABLE public.flock_batches ADD CONSTRAINT chk_flock_live_le_initial
  CHECK (current_live_birds <= initial_bird_count);

ALTER TABLE public.flock_batches DROP CONSTRAINT IF EXISTS chk_flock_carrying_nonneg;
ALTER TABLE public.flock_batches ADD CONSTRAINT chk_flock_carrying_nonneg
  CHECK (
    carrying_biological_value_ngn >= 0 AND
    initial_acquisition_total_ngn >= 0 AND
    capitalized_feed_cost_ngn >= 0 AND
    capitalized_vet_direct_cost_ngn >= 0 AND
    accumulated_amortization_ngn >= 0 AND
    abnormal_mortality_write_off_ngn >= 0
  );

ALTER TABLE public.flock_batches DROP CONSTRAINT IF EXISTS chk_flock_mortality_cap_pct;
ALTER TABLE public.flock_batches ADD CONSTRAINT chk_flock_mortality_cap_pct
  CHECK (daily_normal_mortality_cap_pct >= 0 AND daily_normal_mortality_cap_pct <= 100);

-- ---- poultry_houses --------------------------------------------------------
ALTER TABLE public.poultry_houses DROP CONSTRAINT IF EXISTS chk_house_counts;
ALTER TABLE public.poultry_houses ADD CONSTRAINT chk_house_counts
  CHECK (bird_capacity > 0 AND current_bird_count >= 0 AND current_bird_count <= bird_capacity);

-- ---- daily_flock_logs ------------------------------------------------------
ALTER TABLE public.daily_flock_logs DROP CONSTRAINT IF EXISTS chk_flocklog_counts_nonneg;
ALTER TABLE public.daily_flock_logs ADD CONSTRAINT chk_flocklog_counts_nonneg
  CHECK (opening_birds >= 0 AND mortality_count >= 0 AND culled_count >= 0 AND closing_birds >= 0);

-- The headcount roll-forward: closing = opening − mortality − culled.
ALTER TABLE public.daily_flock_logs DROP CONSTRAINT IF EXISTS chk_flocklog_closing_identity;
ALTER TABLE public.daily_flock_logs ADD CONSTRAINT chk_flocklog_closing_identity
  CHECK (closing_birds = (opening_birds - mortality_count - culled_count));

ALTER TABLE public.daily_flock_logs DROP CONSTRAINT IF EXISTS chk_flocklog_mass_nonneg;
ALTER TABLE public.daily_flock_logs ADD CONSTRAINT chk_flocklog_mass_nonneg
  CHECK (feed_consumed_kg >= 0 AND water_consumed_liters >= 0 AND medication_qty_used >= 0
         AND feed_cost_ngn >= 0 AND medication_cost_ngn >= 0 AND abnormal_write_off_ngn >= 0);

-- ---- daily_egg_collections -------------------------------------------------
ALTER TABLE public.daily_egg_collections DROP CONSTRAINT IF EXISTS chk_eggs_nonneg;
ALTER TABLE public.daily_egg_collections ADD CONSTRAINT chk_eggs_nonneg
  CHECK (
    opening_live_hens >= 0 AND
    morning_eggs >= 0 AND midday_eggs >= 0 AND evening_eggs >= 0 AND
    total_eggs_collected >= 0 AND
    jumbo_large_eggs >= 0 AND medium_eggs >= 0 AND small_pullet_eggs >= 0 AND
    cracked_eggs >= 0 AND broken_spoiled_eggs >= 0 AND
    good_salable_eggs >= 0
  );

-- Shifts must sum to the total.
ALTER TABLE public.daily_egg_collections DROP CONSTRAINT IF EXISTS chk_eggs_shift_sum;
ALTER TABLE public.daily_egg_collections ADD CONSTRAINT chk_eggs_shift_sum
  CHECK (total_eggs_collected = (morning_eggs + midday_eggs + evening_eggs));

-- Grades must sum to the total.
ALTER TABLE public.daily_egg_collections DROP CONSTRAINT IF EXISTS chk_eggs_grade_sum;
ALTER TABLE public.daily_egg_collections ADD CONSTRAINT chk_eggs_grade_sum
  CHECK (
    total_eggs_collected = (
      jumbo_large_eggs + medium_eggs + small_pullet_eggs + cracked_eggs + broken_spoiled_eggs
    )
  );

-- Good salable = total − broken/spoiled.
ALTER TABLE public.daily_egg_collections DROP CONSTRAINT IF EXISTS chk_eggs_salable_identity;
ALTER TABLE public.daily_egg_collections ADD CONSTRAINT chk_eggs_salable_identity
  CHECK (good_salable_eggs = (total_eggs_collected - broken_spoiled_eggs));

ALTER TABLE public.daily_egg_collections DROP CONSTRAINT IF EXISTS chk_eggs_cost_nonneg;
ALTER TABLE public.daily_egg_collections ADD CONSTRAINT chk_eggs_cost_nonneg
  CHECK (unit_cost_per_egg_ngn >= 0 AND total_transferred_cost_ngn >= 0 AND hen_day_production_pct >= 0);

-- ---- egg_room_stocks -------------------------------------------------------
ALTER TABLE public.egg_room_stocks DROP CONSTRAINT IF EXISTS chk_eggroom_nonneg;
ALTER TABLE public.egg_room_stocks ADD CONSTRAINT chk_eggroom_nonneg
  CHECK (available_eggs >= 0 AND carrying_value_ngn >= 0 AND moving_avg_cost_per_egg_ngn >= 0);

-- ---- farm_input_items ------------------------------------------------------
ALTER TABLE public.farm_input_items DROP CONSTRAINT IF EXISTS chk_input_item_nonneg;
ALTER TABLE public.farm_input_items ADD CONSTRAINT chk_input_item_nonneg
  CHECK (current_qty >= 0 AND moving_avg_unit_cost_ngn >= 0 AND carrying_value_ngn >= 0
         AND default_withdrawal_days >= 0);

-- ---- farm_input_transactions ----------------------------------------------
ALTER TABLE public.farm_input_transactions DROP CONSTRAINT IF EXISTS chk_input_tx_cost_nonneg;
ALTER TABLE public.farm_input_transactions ADD CONSTRAINT chk_input_tx_cost_nonneg
  CHECK (unit_cost_ngn >= 0 AND total_cost_ngn >= 0);

-- ---- feed_milling_runs ----------------------------------------------------
ALTER TABLE public.feed_milling_runs DROP CONSTRAINT IF EXISTS chk_milling_mass;
ALTER TABLE public.feed_milling_runs ADD CONSTRAINT chk_milling_mass
  CHECK (
    total_input_ingredients_kg >= 0 AND
    output_finished_feed_kg >= 0 AND
    output_finished_feed_kg <= total_input_ingredients_kg AND
    milling_loss_kg >= 0 AND
    direct_milling_cost_ngn >= 0 AND
    total_batch_cost_ngn >= 0 AND
    computed_output_unit_cost_ngn >= 0
  );

-- Mass balance: loss is exactly what did not become finished feed.
ALTER TABLE public.feed_milling_runs DROP CONSTRAINT IF EXISTS chk_milling_loss_identity;
ALTER TABLE public.feed_milling_runs ADD CONSTRAINT chk_milling_loss_identity
  CHECK (milling_loss_kg = (total_input_ingredients_kg - output_finished_feed_kg));

-- ---- farm_sale_orders / lines ---------------------------------------------
ALTER TABLE public.farm_sale_orders DROP CONSTRAINT IF EXISTS chk_farm_sale_money_nonneg;
ALTER TABLE public.farm_sale_orders ADD CONSTRAINT chk_farm_sale_money_nonneg
  CHECK (subtotal_ngn >= 0 AND discount_ngn >= 0 AND total_amount_ngn >= 0 AND amount_paid_ngn >= 0);

ALTER TABLE public.farm_sale_lines DROP CONSTRAINT IF EXISTS chk_farm_sale_line_qty_nonneg;
ALTER TABLE public.farm_sale_lines ADD CONSTRAINT chk_farm_sale_line_qty_nonneg
  CHECK (
    crates_count >= 0 AND loose_eggs_count >= 0 AND total_eggs_sold >= 0 AND
    birds_headcount >= 0 AND live_or_dressed_weight_kg >= 0 AND bags_or_units_count >= 0 AND
    unit_price_ngn >= 0 AND line_total_ngn >= 0 AND cogs_relief_ngn >= 0
  );

-- A crate is 30 eggs: total_eggs_sold must equal crates*30 + loose.
ALTER TABLE public.farm_sale_lines DROP CONSTRAINT IF EXISTS chk_farm_sale_line_egg_identity;
ALTER TABLE public.farm_sale_lines ADD CONSTRAINT chk_farm_sale_line_egg_identity
  CHECK (total_eggs_sold = (crates_count * 30 + loose_eggs_count));

-- ---- vaccination_schedules ------------------------------------------------
ALTER TABLE public.vaccination_schedules DROP CONSTRAINT IF EXISTS chk_vaccination_nonneg;
ALTER TABLE public.vaccination_schedules ADD CONSTRAINT chk_vaccination_nonneg
  CHECK (target_age_days >= 0 AND withdrawal_days_applied >= 0
         AND (doses_administered IS NULL OR doses_administered >= 0));

-- ---- journal_lines --------------------------------------------------------
ALTER TABLE public.journal_lines DROP CONSTRAINT IF EXISTS chk_journal_line_nonneg;
ALTER TABLE public.journal_lines ADD CONSTRAINT chk_journal_line_nonneg
  CHECK (debit_ngn >= 0 AND credit_ngn >= 0);

-- One line is a debit OR a credit, never both.
ALTER TABLE public.journal_lines DROP CONSTRAINT IF EXISTS chk_journal_line_one_sided;
ALTER TABLE public.journal_lines ADD CONSTRAINT chk_journal_line_one_sided
  CHECK (NOT (debit_ngn > 0 AND credit_ngn > 0));

-- ---- farm_managers --------------------------------------------------------
ALTER TABLE public.farm_managers DROP CONSTRAINT IF EXISTS chk_farm_manager_limits;
ALTER TABLE public.farm_managers ADD CONSTRAINT chk_farm_manager_limits
  CHECK (
    daily_expense_request_limit_ngn >= 0 AND
    mortality_alert_threshold_pct >= 0 AND mortality_alert_threshold_pct <= 100
  );


-- ============================================================================
--  2. JOURNAL BALANCE — a JournalEntry must balance to the kobo
-- ----------------------------------------------------------------------------
--  A deferred constraint trigger checks the sum of its lines once the whole
--  transaction commits, so the two sides can be inserted in either order.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_journal_entry_balanced()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_entry uuid;
  v_debit  numeric(20,2);
  v_credit numeric(20,2);
BEGIN
  v_entry := COALESCE(NEW.journal_entry_id, OLD.journal_entry_id);
  IF NOT EXISTS (SELECT 1 FROM public.journal_entries WHERE id = v_entry) THEN
    RETURN NULL; -- parent entry deleted; lines cascade away
  END IF;
  SELECT COALESCE(SUM(debit_ngn),0), COALESCE(SUM(credit_ngn),0)
    INTO v_debit, v_credit
    FROM public.journal_lines WHERE journal_entry_id = v_entry;
  IF v_debit <> v_credit THEN
    RAISE EXCEPTION 'Journal entry % does not balance: debits % <> credits %', v_entry, v_debit, v_credit
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_journal_lines_balanced ON public.journal_lines;
CREATE CONSTRAINT TRIGGER trg_journal_lines_balanced
  AFTER INSERT OR UPDATE OR DELETE ON public.journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.fn_journal_entry_balanced();


-- ============================================================================
--  3. FISCAL PERIOD LOCK — a closed period cannot be posted into
-- ----------------------------------------------------------------------------
--  `fiscal_period_locks` is the close register. A period is CLOSED when a row
--  covers the posting date for the division (or for every division when
--  `division` is NULL). The trigger raises on INSERT or a back-dated UPDATE.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.fiscal_period_locks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_start  date NOT NULL,
  period_end    date NOT NULL,
  division      "BusinessDivision",
  status        varchar(20) NOT NULL DEFAULT 'CLOSED',
  closed_by_id  uuid,
  closed_at     timestamptz(6) NOT NULL DEFAULT now(),
  note          text,
  CONSTRAINT chk_fiscal_period_bounds CHECK (period_end >= period_start),
  CONSTRAINT chk_fiscal_period_status CHECK (status IN ('OPEN','CLOSED'))
);

-- One lock per (period, division). NULL division means "all divisions", so it
-- gets its own partial unique index — a COALESCE expression would not be
-- IMMUTABLE under Postgres' index rules (enum casts are STABLE, not IMMUTABLE).
CREATE UNIQUE INDEX IF NOT EXISTS ux_fiscal_period_locks_range_div
  ON public.fiscal_period_locks (period_start, period_end, division)
  WHERE division IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_fiscal_period_locks_range_all
  ON public.fiscal_period_locks (period_start, period_end)
  WHERE division IS NULL;

CREATE OR REPLACE FUNCTION public.enforce_open_fiscal_period()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_date   date;
  v_div    text;
  v_locked record;
BEGIN
  -- Each table passes its own posting date and division in TG_ARGV:
  --   TG_ARGV[0] = column holding the posting date
  --   TG_ARGV[1] = literal division ('POULTRY_FARM'), or 'ANY'
  v_date := (to_jsonb(NEW) ->> TG_ARGV[0])::date;
  v_div  := CASE WHEN TG_ARGV[1] = 'ANY' THEN NULL ELSE TG_ARGV[1] END;

  IF v_date IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT id, period_start, period_end, note
    INTO v_locked
    FROM public.fiscal_period_locks
   WHERE status = 'CLOSED'
     AND v_date BETWEEN period_start AND period_end
     AND (division IS NULL OR division::text = v_div)
   LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Fiscal period % .. % is CLOSED; cannot post % dated %',
      v_locked.period_start, v_locked.period_end, TG_TABLE_NAME, v_date
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Attach to the five poultry posting tables.
DROP TRIGGER IF EXISTS trg_daily_flock_logs_open_period ON public.daily_flock_logs;
CREATE TRIGGER trg_daily_flock_logs_open_period
  BEFORE INSERT OR UPDATE ON public.daily_flock_logs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('log_date', 'POULTRY_FARM');

DROP TRIGGER IF EXISTS trg_daily_egg_collections_open_period ON public.daily_egg_collections;
CREATE TRIGGER trg_daily_egg_collections_open_period
  BEFORE INSERT OR UPDATE ON public.daily_egg_collections
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('collection_date', 'POULTRY_FARM');

DROP TRIGGER IF EXISTS trg_farm_input_transactions_open_period ON public.farm_input_transactions;
CREATE TRIGGER trg_farm_input_transactions_open_period
  BEFORE INSERT OR UPDATE ON public.farm_input_transactions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('tx_date', 'POULTRY_FARM');

DROP TRIGGER IF EXISTS trg_feed_milling_runs_open_period ON public.feed_milling_runs;
CREATE TRIGGER trg_feed_milling_runs_open_period
  BEFORE INSERT OR UPDATE ON public.feed_milling_runs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('milling_date', 'POULTRY_FARM');

DROP TRIGGER IF EXISTS trg_farm_sale_orders_open_period ON public.farm_sale_orders;
CREATE TRIGGER trg_farm_sale_orders_open_period
  BEFORE INSERT OR UPDATE ON public.farm_sale_orders
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('sale_date', 'POULTRY_FARM');


-- ============================================================================
--  4. SEED — POULTRY IFRS CHART OF ACCOUNTS
-- ============================================================================

INSERT INTO public.gl_accounts (id, account_code, name, account_type, division, is_active, created_at, updated_at)
VALUES
  (gen_random_uuid(), '1440', 'Feed & Vet Store',                    'ASSET',     'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '1450', 'Egg Room & Dressed Produce',          'ASSET',     'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '1550', 'Immature / Broiler Biological Assets','ASSET',     'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '1560', 'Producing Layer Flocks',              'ASSET',     'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '1569', 'Accumulated Flock Amortization',      'ASSET',     'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '4130', 'Egg Sales Revenue',                   'REVENUE',   'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '4140', 'Bird & Manure Revenue',               'REVENUE',   'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '5130', 'Poultry Feed / Vet / Amortization COGS','EXPENSE', 'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '5140', 'Abnormal Mortality Loss',             'EXPENSE',   'POULTRY_FARM', TRUE, now(), now()),
  (gen_random_uuid(), '6120', 'Farm House Overhead',                 'EXPENSE',   'POULTRY_FARM', TRUE, now(), now())
ON CONFLICT (account_code) DO NOTHING;


-- ============================================================================
--  5. SEED — FARM SITES LINKED TO EXISTING FARM-LAND FIXED ASSETS
-- ----------------------------------------------------------------------------
--  Resolution is by asset name (the register's own labels: 'Land -- Farm Kano'
--  and 'Abuja -- Farm'); if a name is absent the site is still created and
--  simply left unlinked — the FK stays NULL and the UI offers to link it.
-- ============================================================================

INSERT INTO public.farm_sites (id, site_code, name, location, linked_fixed_asset_id, imprest_float_limit_ngn, is_active, created_at, updated_at)
SELECT
  gen_random_uuid(),
  'FRM-KANO-01',
  'Kano Poultry Complex',
  'Kano Processing Complex, Kano State, Nigeria',
  (SELECT id FROM public.fixed_assets WHERE asset_name = 'Land -- Farm Kano' ORDER BY created_at LIMIT 1),
  5000000.00,
  TRUE, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM public.farm_sites WHERE site_code = 'FRM-KANO-01');

INSERT INTO public.farm_sites (id, site_code, name, location, linked_fixed_asset_id, imprest_float_limit_ngn, is_active, created_at, updated_at)
SELECT
  gen_random_uuid(),
  'FRM-ABUJA-01',
  'Abuja Integrated Farm',
  'Abuja,FCT, Nigeria',
  (SELECT id FROM public.fixed_assets WHERE asset_name = 'Abuja -- Farm' ORDER BY created_at LIMIT 1),
  5000000.00,
  TRUE, now(), now()
WHERE NOT EXISTS (SELECT 1 FROM public.farm_sites WHERE site_code = 'FRM-ABUJA-01');


-- ============================================================================
--  6. PRIVILEGE LOCKDOWN — match `0008` on the new tables
-- ----------------------------------------------------------------------------
--  The ERP connects as the `postgres` owner over the transaction pooler and
--  never uses the Supabase data API. Revoke the standing anon/authenticated
--  grants on every new table so PostgREST cannot reach them.
-- ============================================================================

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'farm_sites','farm_managers','poultry_houses','flock_batches',
    'farm_input_items','farm_input_transactions','feed_milling_runs',
    'daily_flock_logs','daily_egg_collections','egg_room_stocks',
    'vaccination_schedules','farm_sale_orders','farm_sale_lines',
    'gl_accounts','journal_entries','journal_lines','fiscal_period_locks'
  ]
  LOOP
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name = tbl) THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', tbl);
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    END IF;
  END LOOP;
END;
$$;
