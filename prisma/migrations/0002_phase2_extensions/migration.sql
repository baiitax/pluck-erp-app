-- CreateEnum
CREATE TYPE "ExportStatus" AS ENUM ('OPEN', 'SHIPPED', 'CLOSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FulfillmentStatus" AS ENUM ('UNFULFILLED', 'PARTIALLY_DISPATCHED', 'FULFILLED');

-- CreateEnum
CREATE TYPE "ImprestAccountStatus" AS ENUM ('ACTIVE', 'CLOSED');

-- CreateEnum
CREATE TYPE "FiscalPeriodType" AS ENUM ('MAIN_SEASON', 'OFF_SEASON', 'FULL_YEAR');

-- CreateEnum
CREATE TYPE "WarehouseSection" AS ENUM ('KANO_MAIN', 'KANO_MILLING', 'LAGOS_PORT', 'TRANSIT', 'OTHER');

-- CreateEnum
CREATE TYPE "ExportDocumentType" AS ENUM ('BILL_OF_LADING', 'FORM_NXP', 'PHYTOSANITARY', 'CERTIFICATE_OF_ORIGIN', 'COMMERCIAL_INVOICE', 'PACKING_LIST', 'OTHER');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "StockCountStatus" ADD VALUE 'SUBMITTED';
ALTER TYPE "StockCountStatus" ADD VALUE 'VERIFIED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "InstructionStatus" ADD VALUE 'SENT';
ALTER TYPE "InstructionStatus" ADD VALUE 'COMPLETED';

-- AlterTable
ALTER TABLE "stock_counts" ADD COLUMN     "counter_name" VARCHAR(160),
ADD COLUMN     "fiscal_year" INTEGER,
ADD COLUMN     "verified_at" TIMESTAMPTZ(6),
ADD COLUMN     "verified_by_id" UUID,
ADD COLUMN     "warehouse_section" "WarehouseSection" NOT NULL DEFAULT 'KANO_MAIN';

-- AlterTable
ALTER TABLE "purchase_orders" ADD COLUMN     "fulfillment_status" "FulfillmentStatus" NOT NULL DEFAULT 'UNFULFILLED';

-- AlterTable
ALTER TABLE "fx_rates" ADD COLUMN     "approved_at" TIMESTAMPTZ(6),
ADD COLUMN     "approved_by_id" UUID;

-- AlterTable
ALTER TABLE "imprest_transactions" ADD COLUMN     "imprest_account_id" UUID;

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "actor_id" UUID,
    "actor_role" "Role",
    "entity_type" VARCHAR(60) NOT NULL,
    "entity_id" VARCHAR(80) NOT NULL,
    "action" VARCHAR(60) NOT NULL,
    "before_json" JSONB,
    "after_json" JSONB,
    "ip_address" VARCHAR(64),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_reset_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_reset_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "powder_milling_logs" (
    "id" UUID NOT NULL,
    "milling_ref" VARCHAR(40) NOT NULL,
    "from_product_id" UUID NOT NULL,
    "to_product_id" UUID NOT NULL,
    "milling_date" DATE NOT NULL,
    "input_kg" DECIMAL(15,3) NOT NULL,
    "output_kg" DECIMAL(15,3) NOT NULL,
    "loss_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "powder_milling_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_ledger" (
    "id" UUID NOT NULL,
    "container_no" VARCHAR(30) NOT NULL,
    "dispatch_id" UUID,
    "purchase_order_id" UUID,
    "product_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "seal_no" VARCHAR(40),
    "vessel_name" VARCHAR(160),
    "bill_of_lading_no" VARCHAR(60),
    "port_of_loading" VARCHAR(120) NOT NULL DEFAULT 'Lagos, Nigeria',
    "port_of_discharge" VARCHAR(120),
    "qty_kg" DECIMAL(15,3) NOT NULL,
    "usd_value" DECIMAL(20,2) NOT NULL,
    "fx_rate" DECIMAL(18,4) NOT NULL,
    "ngn_value" DECIMAL(20,2) NOT NULL,
    "shipment_date" DATE NOT NULL,
    "status" "ExportStatus" NOT NULL DEFAULT 'OPEN',
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "export_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_documents" (
    "id" UUID NOT NULL,
    "export_ledger_id" UUID NOT NULL,
    "document_type" "ExportDocumentType" NOT NULL,
    "document_no" VARCHAR(80),
    "file_url" VARCHAR(600) NOT NULL,
    "file_size_bytes" INTEGER,
    "uploaded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "export_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imprest_accounts" (
    "id" UUID NOT NULL,
    "account_code" VARCHAR(30) NOT NULL,
    "custodian_name" VARCHAR(160) NOT NULL,
    "location" VARCHAR(120) NOT NULL DEFAULT 'Kano Factory',
    "float_ceiling_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "status" "ImprestAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "custodian_id" UUID,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "imprest_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_created_at_idx" ON "audit_logs"("entity_type", "entity_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_created_at_idx" ON "audit_logs"("actor_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs"("action", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "password_reset_tokens_token_hash_key" ON "password_reset_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "password_reset_tokens_user_id_expires_at_idx" ON "password_reset_tokens"("user_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "powder_milling_logs_milling_ref_key" ON "powder_milling_logs"("milling_ref");

-- CreateIndex
CREATE INDEX "powder_milling_logs_from_product_id_milling_date_idx" ON "powder_milling_logs"("from_product_id", "milling_date");

-- CreateIndex
CREATE INDEX "powder_milling_logs_to_product_id_milling_date_idx" ON "powder_milling_logs"("to_product_id", "milling_date");

-- CreateIndex
CREATE UNIQUE INDEX "export_ledger_container_no_key" ON "export_ledger"("container_no");

-- CreateIndex
CREATE INDEX "export_ledger_customer_id_shipment_date_idx" ON "export_ledger"("customer_id", "shipment_date");

-- CreateIndex
CREATE INDEX "export_ledger_product_id_shipment_date_idx" ON "export_ledger"("product_id", "shipment_date");

-- CreateIndex
CREATE INDEX "export_ledger_purchase_order_id_idx" ON "export_ledger"("purchase_order_id");

-- CreateIndex
CREATE INDEX "export_ledger_shipment_date_idx" ON "export_ledger"("shipment_date");

-- CreateIndex
CREATE INDEX "export_documents_export_ledger_id_document_type_idx" ON "export_documents"("export_ledger_id", "document_type");

-- CreateIndex
CREATE UNIQUE INDEX "imprest_accounts_account_code_key" ON "imprest_accounts"("account_code");

-- CreateIndex
CREATE INDEX "imprest_accounts_status_idx" ON "imprest_accounts"("status");

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_verified_by_id_fkey" FOREIGN KEY ("verified_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imprest_transactions" ADD CONSTRAINT "imprest_transactions_imprest_account_id_fkey" FOREIGN KEY ("imprest_account_id") REFERENCES "imprest_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "powder_milling_logs" ADD CONSTRAINT "powder_milling_logs_from_product_id_fkey" FOREIGN KEY ("from_product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "powder_milling_logs" ADD CONSTRAINT "powder_milling_logs_to_product_id_fkey" FOREIGN KEY ("to_product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "powder_milling_logs" ADD CONSTRAINT "powder_milling_logs_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_ledger" ADD CONSTRAINT "export_ledger_dispatch_id_fkey" FOREIGN KEY ("dispatch_id") REFERENCES "dispatches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_ledger" ADD CONSTRAINT "export_ledger_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_ledger" ADD CONSTRAINT "export_ledger_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_ledger" ADD CONSTRAINT "export_ledger_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_ledger" ADD CONSTRAINT "export_ledger_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_documents" ADD CONSTRAINT "export_documents_export_ledger_id_fkey" FOREIGN KEY ("export_ledger_id") REFERENCES "export_ledger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_documents" ADD CONSTRAINT "export_documents_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imprest_accounts" ADD CONSTRAINT "imprest_accounts_custodian_id_fkey" FOREIGN KEY ("custodian_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
