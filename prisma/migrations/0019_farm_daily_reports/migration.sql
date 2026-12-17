-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0019_farm_daily_reports
--  ---------------------------------------------------------------------------
--  The archived farm daily report. One row is a FROZEN snapshot of one farm
--  day: the headcount that moved, what the pen logs recorded, the eggs
--  collected, the cash taken at the gate and the alerts raised. Management can
--  open or print any past day from `/farm/daily-report` and get the numbers as
--  they stood when the report was generated — a later correction to a pen log
--  creates a new version and supersedes the old one rather than rewriting it.
--
--  Additive only: one enum + one table, no change to any existing object.
-- ============================================================================

-- CreateEnum
CREATE TYPE "FarmReportStatus" AS ENUM ('GENERATED', 'SUPERSEDED');

-- CreateTable
CREATE TABLE "farm_daily_reports" (
    "id" TEXT NOT NULL,
    "report_ref" VARCHAR(40) NOT NULL,
    "report_date" DATE NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "FarmReportStatus" NOT NULL DEFAULT 'GENERATED',
    "farm_site_id" UUID,
    "site_label" VARCHAR(200) NOT NULL,
    "total_intake_heads" INTEGER NOT NULL DEFAULT 0,
    "closing_birds" INTEGER NOT NULL DEFAULT 0,
    "total_mortality" INTEGER NOT NULL DEFAULT 0,
    "total_culled" INTEGER NOT NULL DEFAULT 0,
    "feed_consumed_kg" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "eggs_collected" INTEGER NOT NULL DEFAULT 0,
    "good_salable_eggs" INTEGER NOT NULL DEFAULT 0,
    "hen_day_pct" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "gate_sales_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "farm_expenses_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "biological_value_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "egg_room_value_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "alert_count" INTEGER NOT NULL DEFAULT 0,
    "payload" JSONB NOT NULL,
    "prepared_by_name" VARCHAR(160),
    "generated_by_id" UUID NOT NULL,
    "superseded_by_id" UUID,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "farm_daily_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "farm_daily_reports_report_ref_key" ON "farm_daily_reports"("report_ref");
CREATE UNIQUE INDEX "farm_daily_reports_report_date_version_key" ON "farm_daily_reports"("report_date", "version");
CREATE INDEX "farm_daily_reports_report_date_status_idx" ON "farm_daily_reports"("report_date", "status");
CREATE INDEX "farm_daily_reports_status_report_date_idx" ON "farm_daily_reports"("status", "report_date");

-- AddForeignKey
ALTER TABLE "farm_daily_reports"
  ADD CONSTRAINT "farm_daily_reports_generated_by_id_fkey"
  FOREIGN KEY ("generated_by_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Integrity: the money and count columns are non-negative, and an alert count
-- is a count. A negative headcount or egg count is a bug upstream, never data.
ALTER TABLE "farm_daily_reports"
  ADD CONSTRAINT "farm_daily_reports_non_negative"
  CHECK (
    "total_intake_heads" >= 0 AND "closing_birds" >= 0 AND "total_mortality" >= 0
    AND "total_culled" >= 0 AND "feed_consumed_kg" >= 0 AND "eggs_collected" >= 0
    AND "good_salable_eggs" >= 0 AND "hen_day_pct" >= 0 AND "gate_sales_ngn" >= 0
    AND "farm_expenses_ngn" >= 0 AND "biological_value_ngn" >= 0
    AND "egg_room_value_ngn" >= 0 AND "alert_count" >= 0 AND "version" >= 1
  );
