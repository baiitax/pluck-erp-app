-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Role" AS ENUM ('DIRECTOR', 'CFO', 'HOD', 'OPERATIONS_STAFF');

-- CreateEnum
CREATE TYPE "ProductGrade" AS ENUM ('GR_I', 'GR_II', 'PP', 'GR_II_SPECIAL');

-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('NGN', 'USD');

-- CreateEnum
CREATE TYPE "PurchaseStatus" AS ENUM ('PENDING', 'APPROVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "AdvanceEntryType" AS ENUM ('DISBURSEMENT', 'REFUND', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "ProductionLogStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "StockStage" AS ENUM ('RAW', 'CLEAN', 'WASTE');

-- CreateEnum
CREATE TYPE "StockCountStatus" AS ENUM ('DRAFT', 'COUNTED', 'APPROVED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReconciliationStatus" AS ENUM ('PENDING', 'POSTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "Incoterms" AS ENUM ('FOB', 'CIF', 'CFR', 'EXW');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('UNPAID', 'PARTIALLY_PAID', 'PAID');

-- CreateEnum
CREATE TYPE "PurchaseOrderStatus" AS ENUM ('PENDING', 'APPROVED', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "DispatchStatus" AS ENUM ('IN_TRANSIT', 'OFFLOADED', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WasteGrade" AS ENUM ('RED_GUM', 'DANGER', 'STONE_GUM', 'TSAKI', 'DUST', 'GRADE_3', 'POWDER', 'GRADE_2_SPECIAL', 'UNSEEN_LOSS');

-- CreateEnum
CREATE TYPE "InstructionType" AS ENUM ('INTERNAL_TRANSFER', 'SUPPLIER_PAYMENT', 'CUSTOMER_REFUND', 'PAYABLE_SETTLEMENT', 'IMPREST_FUNDING', 'FX_PURCHASE', 'CASH_WITHDRAWAL', 'OTHER');

-- CreateEnum
CREATE TYPE "InstructionStatus" AS ENUM ('PENDING', 'APPROVED', 'PROCESSED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ImprestEntryType" AS ENUM ('FUNDING', 'WASTE_SALE_REPAYMENT', 'REPAYMENT_TO_OFFICE', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "CostBucket" AS ENUM ('DIRECT_FACTORY', 'EXPORT_LOGISTICS', 'ADMIN_OVERHEAD', 'DIRECTOR_DRAW', 'OTHER_REVENUE_OFFSET');

-- CreateEnum
CREATE TYPE "ExpenseStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PayableStatus" AS ENUM ('OUTSTANDING', 'PARTIALLY_SETTLED', 'SETTLED', 'WRITTEN_OFF', 'CANCELLED');

-- CreateEnum
CREATE TYPE "FixedAssetStatus" AS ENUM ('ACTIVE', 'IMPAIRED', 'FULLY_DEPRECIATED', 'DISPOSED');

-- CreateEnum
CREATE TYPE "InvestmentAssetType" AS ENUM ('SHARES', 'REAL_ESTATE', 'BONDS', 'COMMODITIES', 'CRYPTO', 'OTHER');

-- CreateEnum
CREATE TYPE "InvestmentStatus" AS ENUM ('ACTIVE', 'LIQUIDATED');

-- CreateEnum
CREATE TYPE "TicketType" AS ENUM ('ADVANCE_REQUEST', 'PAYMENT_REQUEST', 'EXPENSE_REQUEST', 'BANK_INSTRUCTION', 'OTHER');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "staff_code" VARCHAR(32) NOT NULL,
    "full_name" VARCHAR(160) NOT NULL,
    "email" VARCHAR(160) NOT NULL,
    "phone" VARCHAR(40),
    "password_hash" VARCHAR(255) NOT NULL,
    "role" "Role" NOT NULL DEFAULT 'OPERATIONS_STAFF',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_tickets" (
    "id" UUID NOT NULL,
    "ticket_ref" VARCHAR(40) NOT NULL,
    "ticket_type" "TicketType" NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "amount_ngn" DECIMAL(20,2),
    "amount_usd" DECIMAL(20,2),
    "requested_by_id" UUID NOT NULL,
    "decided_by_id" UUID,
    "status" "TicketStatus" NOT NULL DEFAULT 'PENDING',
    "decision_note" TEXT,
    "requested_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "approval_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" UUID NOT NULL,
    "legacy_code" VARCHAR(40) NOT NULL,
    "grade" "ProductGrade" NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "description" TEXT,
    "default_waste_nrv_per_kg" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_clean_prices" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "currency" "Currency" NOT NULL DEFAULT 'NGN',
    "price_per_kg" DECIMAL(18,4) NOT NULL,
    "effective_date" DATE NOT NULL,
    "source_note" VARCHAR(200),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "product_clean_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_cost_templates" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "template_name" VARCHAR(120) NOT NULL,
    "container_count" INTEGER NOT NULL DEFAULT 1,
    "tonnage_per_container" DECIMAL(12,3) NOT NULL,
    "currency" "Currency" NOT NULL DEFAULT 'NGN',
    "cleaning_cost" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "grading_cost" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "sack_cost" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "inner_bag_cost" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "transport_cost" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "supervisor_cost" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "loading_cost" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "export_charges" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "carriage_inward" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "escort_cost" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "miscellaneous_cost" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "effective_date" DATE NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "product_cost_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suppliers" (
    "id" UUID NOT NULL,
    "legacy_supplier_code" VARCHAR(40),
    "name" VARCHAR(160) NOT NULL,
    "contact_name" VARCHAR(160),
    "phone" VARCHAR(40),
    "email" VARCHAR(160),
    "address_line1" VARCHAR(200),
    "address_line2" VARCHAR(200),
    "city" VARCHAR(80),
    "state" VARCHAR(80),
    "country" VARCHAR(80) NOT NULL DEFAULT 'Nigeria',
    "bank_name" VARCHAR(160),
    "bank_account_name" VARCHAR(160),
    "bank_account_number" VARCHAR(40),
    "bank_sort_code" VARCHAR(20),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "suppliers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "legacy_customer_code" VARCHAR(40),
    "buyer_name" VARCHAR(160) NOT NULL,
    "company_name" VARCHAR(200),
    "email" VARCHAR(160),
    "phone" VARCHAR(40),
    "address_line1" VARCHAR(200),
    "address_line2" VARCHAR(200),
    "city" VARCHAR(80),
    "state" VARCHAR(80),
    "country" VARCHAR(80) NOT NULL DEFAULT 'Nigeria',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_purchases" (
    "id" UUID NOT NULL,
    "stock_ref" VARCHAR(40) NOT NULL,
    "supplier_id" UUID,
    "product_id" UUID NOT NULL,
    "qty_kg" DECIMAL(15,3) NOT NULL,
    "bags_count" INTEGER,
    "unit_cost_ngn" DECIMAL(18,4) NOT NULL,
    "total_ngn" DECIMAL(20,2) NOT NULL,
    "purchase_date" DATE NOT NULL,
    "status" "PurchaseStatus" NOT NULL DEFAULT 'PENDING',
    "is_opening_stock" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "stock_purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supplier_advances" (
    "id" UUID NOT NULL,
    "transaction_ref" VARCHAR(40) NOT NULL,
    "supplier_id" UUID NOT NULL,
    "product_id" UUID,
    "bank_account_id" UUID,
    "entry_type" "AdvanceEntryType" NOT NULL,
    "amount_ngn" DECIMAL(20,2) NOT NULL,
    "description" TEXT,
    "transaction_date" DATE NOT NULL,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "supplier_advances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "daily_cleaning_logs" (
    "id" UUID NOT NULL,
    "log_ref" VARCHAR(40) NOT NULL,
    "product_id" UUID NOT NULL,
    "production_date" DATE NOT NULL,
    "raw_used_kg" DECIMAL(15,3) NOT NULL,
    "clean_output_kg" DECIMAL(15,3) NOT NULL,
    "red_gum_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "danger_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "stone_gum_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "tsaki_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "dust_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "grade_3_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "powder_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "grade_2_special_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "unseen_loss_kg" DECIMAL(15,3) NOT NULL DEFAULT 0,
    "is_reconciliation_adjustment" BOOLEAN NOT NULL DEFAULT false,
    "status" "ProductionLogStatus" NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "daily_cleaning_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "clean_product_transfers" (
    "id" UUID NOT NULL,
    "transfer_ref" VARCHAR(40) NOT NULL,
    "from_product_id" UUID NOT NULL,
    "to_product_id" UUID NOT NULL,
    "qty_kg" DECIMAL(15,3) NOT NULL,
    "transfer_date" DATE NOT NULL,
    "reason" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "clean_product_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_counts" (
    "id" UUID NOT NULL,
    "count_ref" VARCHAR(40) NOT NULL,
    "product_id" UUID NOT NULL,
    "stage" "StockStage" NOT NULL,
    "count_date" DATE NOT NULL,
    "system_qty_kg" DECIMAL(15,3) NOT NULL,
    "counted_qty_kg" DECIMAL(15,3) NOT NULL,
    "variance_kg" DECIMAL(15,3) NOT NULL,
    "status" "StockCountStatus" NOT NULL DEFAULT 'DRAFT',
    "notes" TEXT,
    "counted_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "stock_counts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_reconciliations" (
    "id" UUID NOT NULL,
    "reconciliation_ref" VARCHAR(40) NOT NULL,
    "stock_count_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "stage" "StockStage" NOT NULL,
    "adjustment_qty_kg" DECIMAL(15,3) NOT NULL,
    "adjustment_value_ngn" DECIMAL(20,2),
    "reason" TEXT NOT NULL,
    "status" "ReconciliationStatus" NOT NULL DEFAULT 'PENDING',
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "posted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "stock_reconciliations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_orders" (
    "id" UUID NOT NULL,
    "po_number" VARCHAR(60) NOT NULL,
    "po_date" DATE NOT NULL,
    "customer_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "receiving_bank_id" UUID,
    "qty_kg" DECIMAL(15,3) NOT NULL,
    "bags_count" INTEGER,
    "bag_size_kg" DECIMAL(15,3),
    "unit_price" DECIMAL(18,4) NOT NULL,
    "currency" "Currency" NOT NULL DEFAULT 'USD',
    "freight_amount" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "total_amount" DECIMAL(20,2) NOT NULL,
    "incoterms" "Incoterms" NOT NULL DEFAULT 'FOB',
    "payment_status" "PaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "status" "PurchaseOrderStatus" NOT NULL DEFAULT 'PENDING',
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "purchase_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_payments" (
    "id" UUID NOT NULL,
    "payment_ref" VARCHAR(60) NOT NULL,
    "purchase_order_id" UUID NOT NULL,
    "bank_account_id" UUID NOT NULL,
    "amount" DECIMAL(20,2) NOT NULL,
    "currency" "Currency" NOT NULL DEFAULT 'USD',
    "fx_rate_at_receipt" DECIMAL(18,4) NOT NULL DEFAULT 1,
    "receipt_date" DATE NOT NULL,
    "bank_reference" VARCHAR(120),
    "notes" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "customer_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dispatches" (
    "id" UUID NOT NULL,
    "tracking_ref" VARCHAR(60) NOT NULL,
    "product_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "purchase_order_id" UUID,
    "container_no" VARCHAR(30),
    "batch_no" VARCHAR(40) NOT NULL,
    "waybill_no" VARCHAR(60) NOT NULL,
    "bags_count" INTEGER NOT NULL,
    "qty_kg" DECIMAL(15,3) NOT NULL,
    "truck_no" VARCHAR(40) NOT NULL,
    "agent_name" VARCHAR(160) NOT NULL,
    "agent_phone" VARCHAR(40) NOT NULL,
    "driver_name" VARCHAR(160) NOT NULL,
    "driver_phone" VARCHAR(40) NOT NULL,
    "escort_name" VARCHAR(160),
    "escort_phone" VARCHAR(40),
    "dispatch_date" DATE NOT NULL,
    "expected_arrival_date" DATE,
    "shipping_doc_url" VARCHAR(500),
    "status" "DispatchStatus" NOT NULL DEFAULT 'IN_TRANSIT',
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "dispatches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "waste_sales" (
    "id" UUID NOT NULL,
    "sales_ref" VARCHAR(40) NOT NULL,
    "sale_date" DATE NOT NULL,
    "product_id" UUID NOT NULL,
    "waste_grade" "WasteGrade" NOT NULL,
    "qty_kg" DECIMAL(15,3) NOT NULL,
    "unit_price_ngn" DECIMAL(18,4) NOT NULL,
    "total_amount_ngn" DECIMAL(20,2) NOT NULL,
    "customer_name" VARCHAR(160) NOT NULL,
    "notes" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "waste_sales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fx_rates" (
    "id" UUID NOT NULL,
    "rate_ngn_per_usd" DECIMAL(15,4) NOT NULL,
    "effective_date" DATE NOT NULL,
    "source" VARCHAR(120),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fx_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_accounts" (
    "id" UUID NOT NULL,
    "legacy_bank_code" VARCHAR(40),
    "bank_name" VARCHAR(160) NOT NULL,
    "account_name" VARCHAR(160) NOT NULL,
    "account_number" VARCHAR(40) NOT NULL,
    "currency" "Currency" NOT NULL DEFAULT 'NGN',
    "swift_code" VARCHAR(20),
    "sort_code" VARCHAR(20),
    "intermediary_bank" VARCHAR(200),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bank_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_closing_balances" (
    "id" UUID NOT NULL,
    "bank_account_id" UUID NOT NULL,
    "closing_balance" DECIMAL(20,2) NOT NULL,
    "week_ending" DATE NOT NULL,
    "recorded_by_id" UUID,
    "notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bank_closing_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bank_instructions" (
    "id" UUID NOT NULL,
    "instruction_ref" VARCHAR(60) NOT NULL,
    "source_bank_id" UUID,
    "instruction_type" "InstructionType" NOT NULL,
    "beneficiary_name" VARCHAR(200) NOT NULL,
    "beneficiary_account" VARCHAR(40),
    "beneficiary_bank" VARCHAR(200),
    "amount" DECIMAL(20,2) NOT NULL,
    "currency" "Currency" NOT NULL DEFAULT 'NGN',
    "fx_rate" DECIMAL(18,4),
    "purpose" TEXT,
    "status" "InstructionStatus" NOT NULL DEFAULT 'PENDING',
    "approval_ticket_id" UUID,
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "processed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "bank_instructions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "imprest_transactions" (
    "id" UUID NOT NULL,
    "transaction_ref" VARCHAR(40) NOT NULL,
    "entry_type" "ImprestEntryType" NOT NULL,
    "amount_ngn" DECIMAL(20,2) NOT NULL,
    "transaction_date" DATE NOT NULL,
    "bank_account_id" UUID,
    "waste_sale_id" UUID,
    "description" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "imprest_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expense_categories" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "cost_bucket" "CostBucket" NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "expense_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "expenses" (
    "id" UUID NOT NULL,
    "expense_ref" VARCHAR(40) NOT NULL,
    "category_id" UUID NOT NULL,
    "cost_bucket" "CostBucket" NOT NULL,
    "description" TEXT NOT NULL,
    "amount_ngn" DECIMAL(20,2) NOT NULL,
    "expense_date" DATE NOT NULL,
    "vendor_name" VARCHAR(160),
    "truck_no" VARCHAR(40),
    "bank_account_id" UUID,
    "status" "ExpenseStatus" NOT NULL DEFAULT 'PENDING',
    "receipt_url" VARCHAR(500),
    "notes" TEXT,
    "expense_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "corporate_payables" (
    "id" UUID NOT NULL,
    "payable_ref" VARCHAR(60) NOT NULL,
    "creditor_name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "principal_ngn" DECIMAL(20,2) NOT NULL,
    "markup_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "due_date" DATE,
    "status" "PayableStatus" NOT NULL DEFAULT 'OUTSTANDING',
    "notes" TEXT,
    "created_by_id" UUID NOT NULL,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMPTZ(6),
    "settled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "corporate_payables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payable_settlements" (
    "id" UUID NOT NULL,
    "settlement_ref" VARCHAR(60) NOT NULL,
    "corporate_payable_id" UUID NOT NULL,
    "bank_account_id" UUID NOT NULL,
    "amount_ngn" DECIMAL(20,2) NOT NULL,
    "settlement_date" DATE NOT NULL,
    "notes" TEXT,
    "recorded_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payable_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fixed_assets" (
    "id" UUID NOT NULL,
    "asset_code" VARCHAR(40) NOT NULL,
    "asset_name" VARCHAR(200) NOT NULL,
    "category" VARCHAR(80),
    "purchase_date" DATE NOT NULL,
    "acquisition_cost_ngn" DECIMAL(20,2) NOT NULL,
    "accumulated_depreciation_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "impairment_ngn" DECIMAL(20,2) NOT NULL DEFAULT 0,
    "net_book_value_ngn" DECIMAL(20,2) NOT NULL,
    "useful_life_months" INTEGER,
    "status" "FixedAssetStatus" NOT NULL DEFAULT 'ACTIVE',
    "disposal_date" DATE,
    "disposal_proceeds_ngn" DECIMAL(20,2),
    "notes" TEXT,
    "registered_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "fixed_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "investments" (
    "id" UUID NOT NULL,
    "asset_name" VARCHAR(200) NOT NULL,
    "asset_type" "InvestmentAssetType" NOT NULL,
    "currency" "Currency" NOT NULL DEFAULT 'NGN',
    "quantity" DECIMAL(18,4),
    "purchase_date" DATE NOT NULL,
    "purchase_unit_price" DECIMAL(18,4),
    "purchase_cost" DECIMAL(20,2) NOT NULL,
    "current_unit_price" DECIMAL(18,4),
    "current_value" DECIMAL(20,2) NOT NULL,
    "description" TEXT,
    "status" "InvestmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "disposed_at" TIMESTAMPTZ(6),
    "managed_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "investments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_staff_code_key" ON "users"("staff_code");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_role_is_active_idx" ON "users"("role", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "approval_tickets_ticket_ref_key" ON "approval_tickets"("ticket_ref");

-- CreateIndex
CREATE INDEX "approval_tickets_status_requested_at_idx" ON "approval_tickets"("status", "requested_at");

-- CreateIndex
CREATE INDEX "approval_tickets_requested_by_id_requested_at_idx" ON "approval_tickets"("requested_by_id", "requested_at");

-- CreateIndex
CREATE UNIQUE INDEX "products_legacy_code_key" ON "products"("legacy_code");

-- CreateIndex
CREATE INDEX "products_grade_is_active_idx" ON "products"("grade", "is_active");

-- CreateIndex
CREATE INDEX "product_clean_prices_product_id_effective_date_idx" ON "product_clean_prices"("product_id", "effective_date" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "product_clean_prices_product_id_currency_effective_date_key" ON "product_clean_prices"("product_id", "currency", "effective_date");

-- CreateIndex
CREATE INDEX "product_cost_templates_product_id_effective_date_idx" ON "product_cost_templates"("product_id", "effective_date" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "product_cost_templates_product_id_template_name_effective_d_key" ON "product_cost_templates"("product_id", "template_name", "effective_date");

-- CreateIndex
CREATE UNIQUE INDEX "suppliers_legacy_supplier_code_key" ON "suppliers"("legacy_supplier_code");

-- CreateIndex
CREATE INDEX "suppliers_name_idx" ON "suppliers"("name");

-- CreateIndex
CREATE INDEX "suppliers_is_active_idx" ON "suppliers"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "customers_legacy_customer_code_key" ON "customers"("legacy_customer_code");

-- CreateIndex
CREATE INDEX "customers_buyer_name_idx" ON "customers"("buyer_name");

-- CreateIndex
CREATE INDEX "customers_company_name_idx" ON "customers"("company_name");

-- CreateIndex
CREATE INDEX "customers_is_active_idx" ON "customers"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "stock_purchases_stock_ref_key" ON "stock_purchases"("stock_ref");

-- CreateIndex
CREATE INDEX "stock_purchases_product_id_purchase_date_idx" ON "stock_purchases"("product_id", "purchase_date");

-- CreateIndex
CREATE INDEX "stock_purchases_supplier_id_purchase_date_idx" ON "stock_purchases"("supplier_id", "purchase_date");

-- CreateIndex
CREATE INDEX "stock_purchases_status_purchase_date_idx" ON "stock_purchases"("status", "purchase_date");

-- CreateIndex
CREATE INDEX "stock_purchases_purchase_date_idx" ON "stock_purchases"("purchase_date");

-- CreateIndex
CREATE UNIQUE INDEX "supplier_advances_transaction_ref_key" ON "supplier_advances"("transaction_ref");

-- CreateIndex
CREATE INDEX "supplier_advances_supplier_id_transaction_date_idx" ON "supplier_advances"("supplier_id", "transaction_date");

-- CreateIndex
CREATE INDEX "supplier_advances_product_id_transaction_date_idx" ON "supplier_advances"("product_id", "transaction_date");

-- CreateIndex
CREATE INDEX "supplier_advances_entry_type_transaction_date_idx" ON "supplier_advances"("entry_type", "transaction_date");

-- CreateIndex
CREATE UNIQUE INDEX "daily_cleaning_logs_log_ref_key" ON "daily_cleaning_logs"("log_ref");

-- CreateIndex
CREATE INDEX "daily_cleaning_logs_product_id_production_date_idx" ON "daily_cleaning_logs"("product_id", "production_date");

-- CreateIndex
CREATE INDEX "daily_cleaning_logs_status_production_date_idx" ON "daily_cleaning_logs"("status", "production_date");

-- CreateIndex
CREATE INDEX "daily_cleaning_logs_production_date_idx" ON "daily_cleaning_logs"("production_date");

-- CreateIndex
CREATE UNIQUE INDEX "clean_product_transfers_transfer_ref_key" ON "clean_product_transfers"("transfer_ref");

-- CreateIndex
CREATE INDEX "clean_product_transfers_from_product_id_transfer_date_idx" ON "clean_product_transfers"("from_product_id", "transfer_date");

-- CreateIndex
CREATE INDEX "clean_product_transfers_to_product_id_transfer_date_idx" ON "clean_product_transfers"("to_product_id", "transfer_date");

-- CreateIndex
CREATE UNIQUE INDEX "stock_counts_count_ref_key" ON "stock_counts"("count_ref");

-- CreateIndex
CREATE INDEX "stock_counts_product_id_stage_count_date_idx" ON "stock_counts"("product_id", "stage", "count_date");

-- CreateIndex
CREATE INDEX "stock_counts_status_count_date_idx" ON "stock_counts"("status", "count_date");

-- CreateIndex
CREATE UNIQUE INDEX "stock_reconciliations_reconciliation_ref_key" ON "stock_reconciliations"("reconciliation_ref");

-- CreateIndex
CREATE UNIQUE INDEX "stock_reconciliations_stock_count_id_key" ON "stock_reconciliations"("stock_count_id");

-- CreateIndex
CREATE INDEX "stock_reconciliations_product_id_stage_posted_at_idx" ON "stock_reconciliations"("product_id", "stage", "posted_at");

-- CreateIndex
CREATE INDEX "stock_reconciliations_status_idx" ON "stock_reconciliations"("status");

-- CreateIndex
CREATE UNIQUE INDEX "purchase_orders_po_number_key" ON "purchase_orders"("po_number");

-- CreateIndex
CREATE INDEX "purchase_orders_customer_id_po_date_idx" ON "purchase_orders"("customer_id", "po_date");

-- CreateIndex
CREATE INDEX "purchase_orders_product_id_po_date_idx" ON "purchase_orders"("product_id", "po_date");

-- CreateIndex
CREATE INDEX "purchase_orders_status_po_date_idx" ON "purchase_orders"("status", "po_date");

-- CreateIndex
CREATE INDEX "purchase_orders_payment_status_po_date_idx" ON "purchase_orders"("payment_status", "po_date");

-- CreateIndex
CREATE INDEX "purchase_orders_currency_po_date_idx" ON "purchase_orders"("currency", "po_date");

-- CreateIndex
CREATE UNIQUE INDEX "customer_payments_payment_ref_key" ON "customer_payments"("payment_ref");

-- CreateIndex
CREATE INDEX "customer_payments_purchase_order_id_receipt_date_idx" ON "customer_payments"("purchase_order_id", "receipt_date");

-- CreateIndex
CREATE INDEX "customer_payments_bank_account_id_receipt_date_idx" ON "customer_payments"("bank_account_id", "receipt_date");

-- CreateIndex
CREATE INDEX "customer_payments_receipt_date_idx" ON "customer_payments"("receipt_date");

-- CreateIndex
CREATE UNIQUE INDEX "dispatches_tracking_ref_key" ON "dispatches"("tracking_ref");

-- CreateIndex
CREATE INDEX "dispatches_product_id_dispatch_date_idx" ON "dispatches"("product_id", "dispatch_date");

-- CreateIndex
CREATE INDEX "dispatches_customer_id_dispatch_date_idx" ON "dispatches"("customer_id", "dispatch_date");

-- CreateIndex
CREATE INDEX "dispatches_purchase_order_id_dispatch_date_idx" ON "dispatches"("purchase_order_id", "dispatch_date");

-- CreateIndex
CREATE INDEX "dispatches_status_dispatch_date_idx" ON "dispatches"("status", "dispatch_date");

-- CreateIndex
CREATE INDEX "dispatches_dispatch_date_idx" ON "dispatches"("dispatch_date");

-- CreateIndex
CREATE UNIQUE INDEX "waste_sales_sales_ref_key" ON "waste_sales"("sales_ref");

-- CreateIndex
CREATE INDEX "waste_sales_product_id_sale_date_idx" ON "waste_sales"("product_id", "sale_date");

-- CreateIndex
CREATE INDEX "waste_sales_waste_grade_sale_date_idx" ON "waste_sales"("waste_grade", "sale_date");

-- CreateIndex
CREATE INDEX "waste_sales_sale_date_idx" ON "waste_sales"("sale_date");

-- CreateIndex
CREATE INDEX "fx_rates_effective_date_idx" ON "fx_rates"("effective_date" DESC);

-- CreateIndex
CREATE INDEX "fx_rates_effective_date_created_at_idx" ON "fx_rates"("effective_date", "created_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "bank_accounts_legacy_bank_code_key" ON "bank_accounts"("legacy_bank_code");

-- CreateIndex
CREATE INDEX "bank_accounts_currency_is_active_idx" ON "bank_accounts"("currency", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "bank_accounts_account_number_bank_name_key" ON "bank_accounts"("account_number", "bank_name");

-- CreateIndex
CREATE INDEX "bank_closing_balances_week_ending_idx" ON "bank_closing_balances"("week_ending");

-- CreateIndex
CREATE UNIQUE INDEX "bank_closing_balances_bank_account_id_week_ending_key" ON "bank_closing_balances"("bank_account_id", "week_ending");

-- CreateIndex
CREATE UNIQUE INDEX "bank_instructions_instruction_ref_key" ON "bank_instructions"("instruction_ref");

-- CreateIndex
CREATE INDEX "bank_instructions_status_created_at_idx" ON "bank_instructions"("status", "created_at");

-- CreateIndex
CREATE INDEX "bank_instructions_instruction_type_created_at_idx" ON "bank_instructions"("instruction_type", "created_at");

-- CreateIndex
CREATE INDEX "bank_instructions_source_bank_id_created_at_idx" ON "bank_instructions"("source_bank_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "imprest_transactions_transaction_ref_key" ON "imprest_transactions"("transaction_ref");

-- CreateIndex
CREATE INDEX "imprest_transactions_entry_type_transaction_date_idx" ON "imprest_transactions"("entry_type", "transaction_date");

-- CreateIndex
CREATE INDEX "imprest_transactions_bank_account_id_transaction_date_idx" ON "imprest_transactions"("bank_account_id", "transaction_date");

-- CreateIndex
CREATE UNIQUE INDEX "expense_categories_name_key" ON "expense_categories"("name");

-- CreateIndex
CREATE INDEX "expense_categories_cost_bucket_is_active_idx" ON "expense_categories"("cost_bucket", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "expenses_expense_ref_key" ON "expenses"("expense_ref");

-- CreateIndex
CREATE INDEX "expenses_cost_bucket_expense_date_idx" ON "expenses"("cost_bucket", "expense_date");

-- CreateIndex
CREATE INDEX "expenses_category_id_expense_date_idx" ON "expenses"("category_id", "expense_date");

-- CreateIndex
CREATE INDEX "expenses_status_expense_date_idx" ON "expenses"("status", "expense_date");

-- CreateIndex
CREATE INDEX "expenses_expense_date_idx" ON "expenses"("expense_date");

-- CreateIndex
CREATE UNIQUE INDEX "corporate_payables_payable_ref_key" ON "corporate_payables"("payable_ref");

-- CreateIndex
CREATE INDEX "corporate_payables_status_due_date_idx" ON "corporate_payables"("status", "due_date");

-- CreateIndex
CREATE INDEX "corporate_payables_creditor_name_idx" ON "corporate_payables"("creditor_name");

-- CreateIndex
CREATE UNIQUE INDEX "payable_settlements_settlement_ref_key" ON "payable_settlements"("settlement_ref");

-- CreateIndex
CREATE INDEX "payable_settlements_corporate_payable_id_settlement_date_idx" ON "payable_settlements"("corporate_payable_id", "settlement_date");

-- CreateIndex
CREATE INDEX "payable_settlements_bank_account_id_settlement_date_idx" ON "payable_settlements"("bank_account_id", "settlement_date");

-- CreateIndex
CREATE INDEX "payable_settlements_settlement_date_idx" ON "payable_settlements"("settlement_date");

-- CreateIndex
CREATE UNIQUE INDEX "fixed_assets_asset_code_key" ON "fixed_assets"("asset_code");

-- CreateIndex
CREATE INDEX "fixed_assets_status_purchase_date_idx" ON "fixed_assets"("status", "purchase_date");

-- CreateIndex
CREATE INDEX "fixed_assets_category_idx" ON "fixed_assets"("category");

-- CreateIndex
CREATE INDEX "investments_asset_type_status_idx" ON "investments"("asset_type", "status");

-- CreateIndex
CREATE INDEX "investments_purchase_date_idx" ON "investments"("purchase_date");

-- AddForeignKey
ALTER TABLE "approval_tickets" ADD CONSTRAINT "approval_tickets_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_tickets" ADD CONSTRAINT "approval_tickets_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_clean_prices" ADD CONSTRAINT "product_clean_prices_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_cost_templates" ADD CONSTRAINT "product_cost_templates_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_purchases" ADD CONSTRAINT "stock_purchases_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_purchases" ADD CONSTRAINT "stock_purchases_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_purchases" ADD CONSTRAINT "stock_purchases_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_purchases" ADD CONSTRAINT "stock_purchases_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supplier_advances" ADD CONSTRAINT "supplier_advances_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_cleaning_logs" ADD CONSTRAINT "daily_cleaning_logs_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_cleaning_logs" ADD CONSTRAINT "daily_cleaning_logs_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "daily_cleaning_logs" ADD CONSTRAINT "daily_cleaning_logs_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clean_product_transfers" ADD CONSTRAINT "clean_product_transfers_from_product_id_fkey" FOREIGN KEY ("from_product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clean_product_transfers" ADD CONSTRAINT "clean_product_transfers_to_product_id_fkey" FOREIGN KEY ("to_product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "clean_product_transfers" ADD CONSTRAINT "clean_product_transfers_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_counted_by_id_fkey" FOREIGN KEY ("counted_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reconciliations" ADD CONSTRAINT "stock_reconciliations_stock_count_id_fkey" FOREIGN KEY ("stock_count_id") REFERENCES "stock_counts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reconciliations" ADD CONSTRAINT "stock_reconciliations_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reconciliations" ADD CONSTRAINT "stock_reconciliations_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_reconciliations" ADD CONSTRAINT "stock_reconciliations_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_receiving_bank_id_fkey" FOREIGN KEY ("receiving_bank_id") REFERENCES "bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_payments" ADD CONSTRAINT "customer_payments_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_purchase_order_id_fkey" FOREIGN KEY ("purchase_order_id") REFERENCES "purchase_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dispatches" ADD CONSTRAINT "dispatches_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_sales" ADD CONSTRAINT "waste_sales_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "waste_sales" ADD CONSTRAINT "waste_sales_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fx_rates" ADD CONSTRAINT "fx_rates_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_closing_balances" ADD CONSTRAINT "bank_closing_balances_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_closing_balances" ADD CONSTRAINT "bank_closing_balances_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_instructions" ADD CONSTRAINT "bank_instructions_source_bank_id_fkey" FOREIGN KEY ("source_bank_id") REFERENCES "bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_instructions" ADD CONSTRAINT "bank_instructions_approval_ticket_id_fkey" FOREIGN KEY ("approval_ticket_id") REFERENCES "approval_tickets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_instructions" ADD CONSTRAINT "bank_instructions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bank_instructions" ADD CONSTRAINT "bank_instructions_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imprest_transactions" ADD CONSTRAINT "imprest_transactions_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imprest_transactions" ADD CONSTRAINT "imprest_transactions_waste_sale_id_fkey" FOREIGN KEY ("waste_sale_id") REFERENCES "waste_sales"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "imprest_transactions" ADD CONSTRAINT "imprest_transactions_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "expense_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_expense_by_id_fkey" FOREIGN KEY ("expense_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "corporate_payables" ADD CONSTRAINT "corporate_payables_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "corporate_payables" ADD CONSTRAINT "corporate_payables_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payable_settlements" ADD CONSTRAINT "payable_settlements_corporate_payable_id_fkey" FOREIGN KEY ("corporate_payable_id") REFERENCES "corporate_payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payable_settlements" ADD CONSTRAINT "payable_settlements_bank_account_id_fkey" FOREIGN KEY ("bank_account_id") REFERENCES "bank_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payable_settlements" ADD CONSTRAINT "payable_settlements_recorded_by_id_fkey" FOREIGN KEY ("recorded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_registered_by_id_fkey" FOREIGN KEY ("registered_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "investments" ADD CONSTRAINT "investments_managed_by_id_fkey" FOREIGN KEY ("managed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
