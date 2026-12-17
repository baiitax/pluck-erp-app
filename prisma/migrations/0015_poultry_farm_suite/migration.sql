-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0015_poultry_farm_suite
--  ---------------------------------------------------------------------------
--  ADDITIVE, NON-DESTRUCTIVE. Adds the Poultry Farm Operations & Financial
--  Governance Suite alongside the gum-arabic export business:
--
--    • Role enum gains FARM_MANAGER.
--    • BusinessDivision enum + a `division` column (DEFAULT 'AGRO_EXPORT') on
--      expenses, imprest_transactions, approval_tickets and stock_counts, so
--      the entire existing ledger classifies itself with no backfill and no
--      rewrite.
--    • 13 new poultry tables: farm_sites, farm_managers, poultry_houses,
--      flock_batches, farm_input_items, farm_input_transactions,
--      feed_milling_runs, daily_flock_logs, daily_egg_collections,
--      egg_room_stocks, vaccination_schedules, farm_sale_orders,
--      farm_sale_lines, gl_accounts, journal_entries, journal_lines.
--    • CHECK constraints and triggers are appended in the companion block
--      (0016) so the table DDL stays a straight Prisma-shaped migration.
--
--  Two statements produced by `prisma migrate diff` were REMOVED by hand
--  because they are unrelated drift and destructive:
--    · DROP TABLE rate_limit_counters  (a runtime-created login limiter, not
--      a Prisma model — Prisma does not know it exists)
--    · ALTER TABLE fixed_asset_depreciations ALTER COLUMN id DROP DEFAULT
--      (pre-existing column default drift, not part of this work)
--  Neither belongs to this feature, and neither is safe to run blind.
-- ============================================================================

-- CreateEnum
CREATE TYPE "BusinessDivision" AS ENUM ('AGRO_EXPORT', 'POULTRY_FARM', 'CORPORATE_HQ');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PoultryHouseType" AS ENUM ('BROODER', 'LAYER_PEN', 'BROILER_PEN', 'BREEDER_PEN', 'ISOLATION');

-- CreateEnum
CREATE TYPE "HouseBiosecurityStatus" AS ENUM ('EMPTY_CLEAN', 'ACTIVE_FLOCK', 'SANITIZING', 'QUARANTINE', 'MAINTENANCE');

-- CreateEnum
CREATE TYPE "FlockType" AS ENUM ('LAYER', 'PULLET', 'BROILER', 'COCKEREL', 'BREEDER');

-- CreateEnum
CREATE TYPE "FlockLifecycleStatus" AS ENUM ('PENDING_APPROVAL', 'BROODING', 'GROWING', 'LAYING', 'DEPLETION_IN_PROGRESS', 'DEPLETED', 'REJECTED');

-- CreateEnum
CREATE TYPE "FarmInputCategory" AS ENUM ('FINISHED_FEED', 'RAW_FEED_INGREDIENT', 'VACCINE', 'MEDICATION', 'DISINFECTANT', 'PACKAGING_CRATES', 'BEDDING_LITTER');

-- CreateEnum
CREATE TYPE "FarmInputTxType" AS ENUM ('PURCHASE_RECEIPT', 'MILLING_INGREDIENT_ISSUE', 'MILLING_FEED_OUTPUT', 'FLOCK_CONSUMPTION', 'RECONCILIATION_ADJUSTMENT', 'SPOILAGE_WRITEOFF');

-- CreateEnum
CREATE TYPE "EggGrade" AS ENUM ('JUMBO_LARGE', 'MEDIUM', 'SMALL_PULLET', 'CRACKED', 'BROKEN_SPOILED');

-- CreateEnum
CREATE TYPE "FarmSaleLineType" AS ENUM ('EGG_CRATES', 'LIVE_BIRDS', 'DRESSED_BIRDS', 'SPENT_LAYERS', 'POULTRY_MANURE', 'EMPTY_FEED_SACKS');

-- CreateEnum
CREATE TYPE "FarmPaymentMethod" AS ENUM ('CASH_IMPREST', 'BANK_TRANSFER', 'CREDIT_INVOICE');

-- CreateEnum
CREATE TYPE "VaccinationStatus" AS ENUM ('UPCOMING', 'COMPLETED', 'OVERDUE', 'SKIPPED');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'FARM_MANAGER';

-- AlterTable
ALTER TABLE "approval_tickets" ADD COLUMN     "division" "BusinessDivision" NOT NULL DEFAULT 'AGRO_EXPORT';

-- AlterTable
ALTER TABLE "expenses" ADD COLUMN     "division" "BusinessDivision" NOT NULL DEFAULT 'AGRO_EXPORT';


-- AlterTable
ALTER TABLE "imprest_transactions" ADD COLUMN     "division" "BusinessDivision" NOT NULL DEFAULT 'AGRO_EXPORT';

-- AlterTable
ALTER TABLE "stock_counts" ADD COLUMN     "division" "BusinessDivision" NOT NULL DEFAULT 'AGRO_EXPORT';


-- CreateTable
CREATE TABLE "farm_sites" (
    "id" UUID NOT NULL,
    "site_code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "location" VARCHAR(200) NOT NULL,
    "linked_fixed_asset_id" UUID,
    "imprest_float_limit_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "farm_sites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "farm_managers" (
    "id" UUID NOT NULL,
    "manager_code" VARCHAR(40) NOT NULL,
    "user_id" UUID NOT NULL,
    "primary_farm_site_id" UUID NOT NULL,
    "assigned_site_ids" UUID[],
    "can_view_all_sites" BOOLEAN NOT NULL DEFAULT false,
    "specialization" VARCHAR(200),
    "license_or_vet_reg_no" VARCHAR(80),
    "daily_expense_request_limit_ngn" DECIMAL(20,2) NOT NULL DEFAULT 250000,
    "mortality_alert_threshold_pct" DECIMAL(5,2) NOT NULL DEFAULT 0.50,
    "appointed_at" DATE NOT NULL,
    "appointed_by_id" UUID,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "farm_managers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "poultry_houses" (
    "id" UUID NOT NULL,
    "farm_site_id" UUID NOT NULL,
    "house_code" VARCHAR(40) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "house_type" "PoultryHouseType" NOT NULL,
    "bird_capacity" INTEGER NOT NULL,
    "current_bird_count" INTEGER NOT NULL DEFAULT 0,
    "biosecurity_status" "HouseBiosecurityStatus" NOT NULL DEFAULT 'EMPTY_CLEAN',
    "last_sanitized_date" DATE,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "poultry_houses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "flock_batches" (
    "id" UUID NOT NULL,
    "batch_ref" VARCHAR(40) NOT NULL,
    "farm_site_id" UUID NOT NULL,
    "poultry_house_id" UUID NOT NULL,
    "supplier_id" UUID,
    "flockType" "FlockType" NOT NULL,
    "breed_name" VARCHAR(120) NOT NULL,
    "intake_date" DATE NOT NULL,
    "hatch_date" DATE,
    "initial_bird_count" INTEGER NOT NULL,
    "current_live_birds" INTEGER NOT NULL,
    "cumulative_mortality" INTEGER NOT NULL DEFAULT 0,
    "cumulative_culled" INTEGER NOT NULL DEFAULT 0,
    "cumulative_sold_birds" INTEGER NOT NULL DEFAULT 0,
    "unit_acquisition_cost_ngn" DECIMAL(18,4) NOT NULL,
    "initial_acquisition_total_ngn" DECIMAL(20,2) NOT NULL,
    "capitalized_feed_cost_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "capitalized_vet_direct_cost_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "capitalized_point_of_lay_total_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "residual_value_per_bird_ngn" DECIMAL(18,4) NOT NULL DEFAULT 1500,
    "expected_laying_months" INTEGER,
    "point_of_lay_date" DATE,
    "accumulated_amortization_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "abnormal_mortality_write_off_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "carrying_biological_value_ngn" DECIMAL(20,2) NOT NULL,
    "daily_normal_mortality_cap_pct" DECIMAL(5,2) NOT NULL DEFAULT 0.50,
    "withdrawal_until_date" DATE,
    "status" "FlockLifecycleStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "flock_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "farm_input_items" (
    "id" UUID NOT NULL,
    "item_code" VARCHAR(40) NOT NULL,
    "farm_site_id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "category" "FarmInputCategory" NOT NULL,
    "unit_of_measure" VARCHAR(20) NOT NULL,
    "bag_size_kg" DECIMAL(18,3),
    "reorder_level" DECIMAL(18,3),
    "current_qty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "moving_avg_unit_cost_ngn" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "carrying_value_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "default_withdrawal_days" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "farm_input_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "farm_input_transactions" (
    "id" UUID NOT NULL,
    "tx_ref" VARCHAR(40) NOT NULL,
    "item_id" UUID NOT NULL,
    "tx_type" "FarmInputTxType" NOT NULL,
    "tx_date" DATE NOT NULL,
    "supplier_id" UUID,
    "flock_batch_id" UUID,
    "milling_run_id" UUID,
    "qty_delta" DECIMAL(18,3) NOT NULL,
    "unit_cost_ngn" DECIMAL(18,4) NOT NULL,
    "total_cost_ngn" DECIMAL(20,2) NOT NULL,
    "batch_lot_no" VARCHAR(80),
    "expiry_date" DATE,
    "payment_source" VARCHAR(60),
    "bank_account_id" UUID,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "farm_input_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "feed_milling_runs" (
    "id" UUID NOT NULL,
    "run_ref" VARCHAR(40) NOT NULL,
    "farm_site_id" UUID NOT NULL,
    "milling_date" DATE NOT NULL,
    "output_feed_item_id" UUID NOT NULL,
    "total_input_ingredients_kg" DECIMAL(18,3) NOT NULL,
    "output_finished_feed_kg" DECIMAL(18,3) NOT NULL,
    "milling_loss_kg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "direct_milling_cost_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "total_batch_cost_ngn" DECIMAL(20,2) NOT NULL,
    "computed_output_unit_cost_ngn" DECIMAL(18,4) NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "feed_milling_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_flock_logs" (
    "id" UUID NOT NULL,
    "log_ref" VARCHAR(40) NOT NULL,
    "flock_batch_id" UUID NOT NULL,
    "poultry_house_id" UUID NOT NULL,
    "log_date" DATE NOT NULL,
    "age_in_weeks" INTEGER NOT NULL DEFAULT 0,
    "opening_birds" INTEGER NOT NULL,
    "mortality_count" INTEGER NOT NULL DEFAULT 0,
    "culled_count" INTEGER NOT NULL DEFAULT 0,
    "closing_birds" INTEGER NOT NULL,
    "mortality_cause" VARCHAR(200),
    "is_abnormal_mortality" BOOLEAN NOT NULL DEFAULT false,
    "abnormal_write_off_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "feed_item_id" UUID,
    "feed_consumed_kg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "feed_cost_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "water_consumed_liters" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "avg_sample_weight_grams" DECIMAL(10,2),
    "house_temp_celsius" DECIMAL(5,2),
    "medication_item_id" UUID,
    "medication_qty_used" DECIMAL(12,3) NOT NULL DEFAULT 0,
    "medication_cost_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "daily_flock_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_egg_collections" (
    "id" UUID NOT NULL,
    "collection_ref" VARCHAR(40) NOT NULL,
    "flock_batch_id" UUID NOT NULL,
    "farm_site_id" UUID NOT NULL,
    "collection_date" DATE NOT NULL,
    "opening_live_hens" INTEGER NOT NULL,
    "morning_eggs" INTEGER NOT NULL DEFAULT 0,
    "midday_eggs" INTEGER NOT NULL DEFAULT 0,
    "evening_eggs" INTEGER NOT NULL DEFAULT 0,
    "total_eggs_collected" INTEGER NOT NULL,
    "jumbo_large_eggs" INTEGER NOT NULL DEFAULT 0,
    "medium_eggs" INTEGER NOT NULL DEFAULT 0,
    "small_pullet_eggs" INTEGER NOT NULL DEFAULT 0,
    "cracked_eggs" INTEGER NOT NULL DEFAULT 0,
    "broken_spoiled_eggs" INTEGER NOT NULL DEFAULT 0,
    "good_salable_eggs" INTEGER NOT NULL,
    "hen_day_production_pct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "unit_cost_per_egg_ngn" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "total_transferred_cost_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "daily_egg_collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "egg_room_stocks" (
    "id" UUID NOT NULL,
    "farm_site_id" UUID NOT NULL,
    "egg_grade" "EggGrade" NOT NULL,
    "available_eggs" INTEGER NOT NULL DEFAULT 0,
    "moving_avg_cost_per_egg_ngn" DECIMAL(18,4) NOT NULL DEFAULT 0,
    "carrying_value_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "egg_room_stocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vaccination_schedules" (
    "id" UUID NOT NULL,
    "flock_batch_id" UUID NOT NULL,
    "vaccine_name" VARCHAR(120) NOT NULL,
    "target_age_days" INTEGER NOT NULL,
    "scheduled_date" DATE NOT NULL,
    "completed_date" DATE,
    "vaccine_item_id" UUID,
    "doses_administered" INTEGER,
    "withdrawal_days_applied" INTEGER NOT NULL DEFAULT 0,
    "administered_by_id" UUID,
    "status" "VaccinationStatus" NOT NULL DEFAULT 'UPCOMING',
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "vaccination_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "farm_sale_orders" (
    "id" UUID NOT NULL,
    "sale_ref" VARCHAR(40) NOT NULL,
    "farm_site_id" UUID NOT NULL,
    "sale_date" DATE NOT NULL,
    "customer_id" UUID,
    "buyer_name" VARCHAR(160) NOT NULL,
    "buyer_phone" VARCHAR(40),
    "payment_method" "FarmPaymentMethod" NOT NULL,
    "receiving_bank_id" UUID,
    "subtotal_ngn" DECIMAL(20,2) NOT NULL,
    "discount_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "total_amount_ngn" DECIMAL(20,2) NOT NULL,
    "amount_paid_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "approval_status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "gate_pass_waybill_no" VARCHAR(60),
    "requires_executive_approval" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "farm_sale_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "farm_sale_lines" (
    "id" UUID NOT NULL,
    "sale_order_id" UUID NOT NULL,
    "line_type" "FarmSaleLineType" NOT NULL,
    "flock_batch_id" UUID,
    "egg_grade" "EggGrade",
    "crates_count" INTEGER NOT NULL DEFAULT 0,
    "loose_eggs_count" INTEGER NOT NULL DEFAULT 0,
    "total_eggs_sold" INTEGER NOT NULL DEFAULT 0,
    "birds_headcount" INTEGER NOT NULL DEFAULT 0,
    "live_or_dressed_weight_kg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "bags_or_units_count" INTEGER NOT NULL DEFAULT 0,
    "unit_price_ngn" DECIMAL(18,4) NOT NULL,
    "line_total_ngn" DECIMAL(20,2) NOT NULL,
    "cogs_relief_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "farm_sale_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gl_accounts" (
    "id" UUID NOT NULL,
    "account_code" VARCHAR(20) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "account_type" VARCHAR(20) NOT NULL,
    "division" "BusinessDivision" NOT NULL DEFAULT 'POULTRY_FARM',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "gl_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_entries" (
    "id" UUID NOT NULL,
    "entry_ref" VARCHAR(40) NOT NULL,
    "entry_date" DATE NOT NULL,
    "division" "BusinessDivision" NOT NULL DEFAULT 'AGRO_EXPORT',
    "source_type" VARCHAR(60) NOT NULL,
    "source_id" VARCHAR(80),
    "memo" VARCHAR(300) NOT NULL,
    "posted_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_lines" (
    "id" UUID NOT NULL,
    "journal_entry_id" UUID NOT NULL,
    "gl_account_id" UUID NOT NULL,
    "debit_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "credit_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "memo" VARCHAR(300),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_lines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "farm_sites_site_code_key" ON "farm_sites"("site_code");

-- CreateIndex
CREATE INDEX "farm_sites_is_active_idx" ON "farm_sites"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "farm_managers_manager_code_key" ON "farm_managers"("manager_code");

-- CreateIndex
CREATE UNIQUE INDEX "farm_managers_user_id_key" ON "farm_managers"("user_id");

-- CreateIndex
CREATE INDEX "farm_managers_primary_farm_site_id_is_active_idx" ON "farm_managers"("primary_farm_site_id", "is_active");

-- CreateIndex
CREATE INDEX "farm_managers_is_active_idx" ON "farm_managers"("is_active");

-- CreateIndex
CREATE INDEX "poultry_houses_farm_site_id_biosecurity_status_idx" ON "poultry_houses"("farm_site_id", "biosecurity_status");

-- CreateIndex
CREATE UNIQUE INDEX "poultry_houses_farm_site_id_house_code_key" ON "poultry_houses"("farm_site_id", "house_code");

-- CreateIndex
CREATE UNIQUE INDEX "flock_batches_batch_ref_key" ON "flock_batches"("batch_ref");

-- CreateIndex
CREATE INDEX "flock_batches_farm_site_id_status_idx" ON "flock_batches"("farm_site_id", "status");

-- CreateIndex
CREATE INDEX "flock_batches_poultry_house_id_status_idx" ON "flock_batches"("poultry_house_id", "status");

-- CreateIndex
CREATE INDEX "flock_batches_status_intake_date_idx" ON "flock_batches"("status", "intake_date");

-- CreateIndex
CREATE UNIQUE INDEX "farm_input_items_item_code_key" ON "farm_input_items"("item_code");

-- CreateIndex
CREATE INDEX "farm_input_items_farm_site_id_category_idx" ON "farm_input_items"("farm_site_id", "category");

-- CreateIndex
CREATE INDEX "farm_input_items_is_active_idx" ON "farm_input_items"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "farm_input_transactions_tx_ref_key" ON "farm_input_transactions"("tx_ref");

-- CreateIndex
CREATE INDEX "farm_input_transactions_item_id_tx_date_idx" ON "farm_input_transactions"("item_id", "tx_date");

-- CreateIndex
CREATE INDEX "farm_input_transactions_tx_type_tx_date_idx" ON "farm_input_transactions"("tx_type", "tx_date");

-- CreateIndex
CREATE INDEX "farm_input_transactions_status_tx_date_idx" ON "farm_input_transactions"("status", "tx_date");

-- CreateIndex
CREATE UNIQUE INDEX "feed_milling_runs_run_ref_key" ON "feed_milling_runs"("run_ref");

-- CreateIndex
CREATE INDEX "feed_milling_runs_farm_site_id_milling_date_idx" ON "feed_milling_runs"("farm_site_id", "milling_date");

-- CreateIndex
CREATE INDEX "feed_milling_runs_status_milling_date_idx" ON "feed_milling_runs"("status", "milling_date");

-- CreateIndex
CREATE UNIQUE INDEX "daily_flock_logs_log_ref_key" ON "daily_flock_logs"("log_ref");

-- CreateIndex
CREATE INDEX "daily_flock_logs_log_date_status_idx" ON "daily_flock_logs"("log_date", "status");

-- CreateIndex
CREATE INDEX "daily_flock_logs_poultry_house_id_log_date_idx" ON "daily_flock_logs"("poultry_house_id", "log_date");

-- CreateIndex
CREATE UNIQUE INDEX "daily_flock_logs_flock_batch_id_log_date_key" ON "daily_flock_logs"("flock_batch_id", "log_date");

-- CreateIndex
CREATE UNIQUE INDEX "daily_egg_collections_collection_ref_key" ON "daily_egg_collections"("collection_ref");

-- CreateIndex
CREATE INDEX "daily_egg_collections_farm_site_id_collection_date_idx" ON "daily_egg_collections"("farm_site_id", "collection_date");

-- CreateIndex
CREATE INDEX "daily_egg_collections_status_collection_date_idx" ON "daily_egg_collections"("status", "collection_date");

-- CreateIndex
CREATE UNIQUE INDEX "daily_egg_collections_flock_batch_id_collection_date_key" ON "daily_egg_collections"("flock_batch_id", "collection_date");

-- CreateIndex
CREATE UNIQUE INDEX "egg_room_stocks_farm_site_id_egg_grade_key" ON "egg_room_stocks"("farm_site_id", "egg_grade");

-- CreateIndex
CREATE INDEX "vaccination_schedules_flock_batch_id_scheduled_date_idx" ON "vaccination_schedules"("flock_batch_id", "scheduled_date");

-- CreateIndex
CREATE INDEX "vaccination_schedules_status_scheduled_date_idx" ON "vaccination_schedules"("status", "scheduled_date");

-- CreateIndex
CREATE UNIQUE INDEX "farm_sale_orders_sale_ref_key" ON "farm_sale_orders"("sale_ref");

-- CreateIndex
CREATE INDEX "farm_sale_orders_farm_site_id_sale_date_idx" ON "farm_sale_orders"("farm_site_id", "sale_date");

-- CreateIndex
CREATE INDEX "farm_sale_orders_approval_status_sale_date_idx" ON "farm_sale_orders"("approval_status", "sale_date");

-- CreateIndex
CREATE INDEX "farm_sale_orders_payment_status_idx" ON "farm_sale_orders"("payment_status");

-- CreateIndex
CREATE INDEX "farm_sale_lines_sale_order_id_idx" ON "farm_sale_lines"("sale_order_id");

-- CreateIndex
CREATE INDEX "farm_sale_lines_flock_batch_id_idx" ON "farm_sale_lines"("flock_batch_id");

-- CreateIndex
CREATE UNIQUE INDEX "gl_accounts_account_code_key" ON "gl_accounts"("account_code");

-- CreateIndex
CREATE INDEX "gl_accounts_division_account_type_idx" ON "gl_accounts"("division", "account_type");

-- CreateIndex
CREATE UNIQUE INDEX "journal_entries_entry_ref_key" ON "journal_entries"("entry_ref");

-- CreateIndex
CREATE INDEX "journal_entries_entry_date_division_idx" ON "journal_entries"("entry_date", "division");

-- CreateIndex
CREATE INDEX "journal_entries_source_type_source_id_idx" ON "journal_entries"("source_type", "source_id");

-- CreateIndex
CREATE INDEX "journal_lines_journal_entry_id_idx" ON "journal_lines"("journal_entry_id");

-- CreateIndex
CREATE INDEX "journal_lines_gl_account_id_idx" ON "journal_lines"("gl_account_id");

-- AddForeignKey
ALTER TABLE "farm_sites" ADD CONSTRAINT "farm_sites_linked_fixed_asset_id_fkey" FOREIGN KEY ("linked_fixed_asset_id") REFERENCES "fixed_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_managers" ADD CONSTRAINT "farm_managers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_managers" ADD CONSTRAINT "farm_managers_primary_farm_site_id_fkey" FOREIGN KEY ("primary_farm_site_id") REFERENCES "farm_sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_managers" ADD CONSTRAINT "farm_managers_appointed_by_id_fkey" FOREIGN KEY ("appointed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "poultry_houses" ADD CONSTRAINT "poultry_houses_farm_site_id_fkey" FOREIGN KEY ("farm_site_id") REFERENCES "farm_sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flock_batches" ADD CONSTRAINT "flock_batches_farm_site_id_fkey" FOREIGN KEY ("farm_site_id") REFERENCES "farm_sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flock_batches" ADD CONSTRAINT "flock_batches_poultry_house_id_fkey" FOREIGN KEY ("poultry_house_id") REFERENCES "poultry_houses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flock_batches" ADD CONSTRAINT "flock_batches_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flock_batches" ADD CONSTRAINT "flock_batches_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "flock_batches" ADD CONSTRAINT "flock_batches_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_input_items" ADD CONSTRAINT "farm_input_items_farm_site_id_fkey" FOREIGN KEY ("farm_site_id") REFERENCES "farm_sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_input_transactions" ADD CONSTRAINT "farm_input_transactions_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "farm_input_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_input_transactions" ADD CONSTRAINT "farm_input_transactions_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_input_transactions" ADD CONSTRAINT "farm_input_transactions_flock_batch_id_fkey" FOREIGN KEY ("flock_batch_id") REFERENCES "flock_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_input_transactions" ADD CONSTRAINT "farm_input_transactions_milling_run_id_fkey" FOREIGN KEY ("milling_run_id") REFERENCES "feed_milling_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_input_transactions" ADD CONSTRAINT "farm_input_transactions_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_input_transactions" ADD CONSTRAINT "farm_input_transactions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_input_transactions" ADD CONSTRAINT "farm_input_transactions_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feed_milling_runs" ADD CONSTRAINT "feed_milling_runs_farm_site_id_fkey" FOREIGN KEY ("farm_site_id") REFERENCES "farm_sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feed_milling_runs" ADD CONSTRAINT "feed_milling_runs_output_feed_item_id_fkey" FOREIGN KEY ("output_feed_item_id") REFERENCES "farm_input_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feed_milling_runs" ADD CONSTRAINT "feed_milling_runs_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feed_milling_runs" ADD CONSTRAINT "feed_milling_runs_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_flock_logs" ADD CONSTRAINT "daily_flock_logs_flock_batch_id_fkey" FOREIGN KEY ("flock_batch_id") REFERENCES "flock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_flock_logs" ADD CONSTRAINT "daily_flock_logs_poultry_house_id_fkey" FOREIGN KEY ("poultry_house_id") REFERENCES "poultry_houses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_flock_logs" ADD CONSTRAINT "daily_flock_logs_feed_item_id_fkey" FOREIGN KEY ("feed_item_id") REFERENCES "farm_input_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_flock_logs" ADD CONSTRAINT "daily_flock_logs_medication_item_id_fkey" FOREIGN KEY ("medication_item_id") REFERENCES "farm_input_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_flock_logs" ADD CONSTRAINT "daily_flock_logs_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_flock_logs" ADD CONSTRAINT "daily_flock_logs_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_egg_collections" ADD CONSTRAINT "daily_egg_collections_flock_batch_id_fkey" FOREIGN KEY ("flock_batch_id") REFERENCES "flock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_egg_collections" ADD CONSTRAINT "daily_egg_collections_farm_site_id_fkey" FOREIGN KEY ("farm_site_id") REFERENCES "farm_sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_egg_collections" ADD CONSTRAINT "daily_egg_collections_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_egg_collections" ADD CONSTRAINT "daily_egg_collections_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "egg_room_stocks" ADD CONSTRAINT "egg_room_stocks_farm_site_id_fkey" FOREIGN KEY ("farm_site_id") REFERENCES "farm_sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vaccination_schedules" ADD CONSTRAINT "vaccination_schedules_flock_batch_id_fkey" FOREIGN KEY ("flock_batch_id") REFERENCES "flock_batches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vaccination_schedules" ADD CONSTRAINT "vaccination_schedules_vaccine_item_id_fkey" FOREIGN KEY ("vaccine_item_id") REFERENCES "farm_input_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vaccination_schedules" ADD CONSTRAINT "vaccination_schedules_administered_by_id_fkey" FOREIGN KEY ("administered_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_sale_orders" ADD CONSTRAINT "farm_sale_orders_farm_site_id_fkey" FOREIGN KEY ("farm_site_id") REFERENCES "farm_sites"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_sale_orders" ADD CONSTRAINT "farm_sale_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_sale_orders" ADD CONSTRAINT "farm_sale_orders_receiving_bank_id_fkey" FOREIGN KEY ("receiving_bank_id") REFERENCES "bank_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_sale_orders" ADD CONSTRAINT "farm_sale_orders_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_sale_orders" ADD CONSTRAINT "farm_sale_orders_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_sale_lines" ADD CONSTRAINT "farm_sale_lines_sale_order_id_fkey" FOREIGN KEY ("sale_order_id") REFERENCES "farm_sale_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "farm_sale_lines" ADD CONSTRAINT "farm_sale_lines_flock_batch_id_fkey" FOREIGN KEY ("flock_batch_id") REFERENCES "flock_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_posted_by_id_fkey" FOREIGN KEY ("posted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_journal_entry_id_fkey" FOREIGN KEY ("journal_entry_id") REFERENCES "journal_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_gl_account_id_fkey" FOREIGN KEY ("gl_account_id") REFERENCES "gl_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RenameIndex
ALTER INDEX "fixed_asset_depreciations_asset_month_key" RENAME TO "fixed_asset_depreciations_fixed_asset_id_period_month_key";

