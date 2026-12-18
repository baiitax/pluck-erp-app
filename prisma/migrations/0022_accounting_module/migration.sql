-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0022_accounting_module
--  ---------------------------------------------------------------------------
--  COMPANY-WIDE ACCOUNTING MODULE — the unified General Ledger.
--
--  Additive, non-destructive. It:
--    * extends Role with ACCOUNTANT (maker in the accounting sub-ledger);
--    * adds the accounting enums (normal balance, cash-flow section, journal
--      type/approval, reconciliation, bank feed, tax, billing, budgets);
--    * extends gl_accounts / journal_entries / journal_lines with the columns a
--      real chart of accounts, journal studio and divisional ledger need;
--    * creates the sub-ledger documents: TaxCode, RecurringJournalTemplate(+lines),
--      BankStatementImport, BankStatementFeedLine, BankFeedRule, BankTransaction,
--      BankReconciliation, VendorBill(+lines/payments/allocations/credit note),
--      AccountingInvoice(+lines/receipts/credit note), BudgetHeader/BudgetLine;
--    * attaches CHECK constraints and the enforce_open_fiscal_period triggers.
--
--  Nothing existing is dropped or rewritten. Every added column carries a
--  DEFAULT so existing rows classify themselves.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1. Role — ACCOUNTANT
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'Role' AND e.enumlabel = 'ACCOUNTANT'
  ) THEN
    ALTER TYPE "Role" ADD VALUE 'ACCOUNTANT';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
--  2. Accounting enums
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'NormalBalanceSide') THEN
    CREATE TYPE "NormalBalanceSide" AS ENUM ('DEBIT', 'CREDIT');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'CashFlowSection') THEN
    CREATE TYPE "CashFlowSection" AS ENUM ('OPERATING', 'INVESTING', 'FINANCING', 'CASH_EQUIVALENT');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'JournalEntryType') THEN
    CREATE TYPE "JournalEntryType" AS ENUM ('AUTO_SUBLEDGER', 'MANUAL_GENERAL', 'ADJUSTING', 'REVERSING', 'RECURRING', 'OPENING_BALANCE', 'CLOSING_YEAR_END');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'JournalApprovalStatus') THEN
    CREATE TYPE "JournalApprovalStatus" AS ENUM ('AUTO_POSTED', 'DRAFT', 'PENDING_APPROVAL', 'APPROVED_POSTED', 'REJECTED', 'REVERSED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'LineReconcileStatus') THEN
    CREATE TYPE "LineReconcileStatus" AS ENUM ('UNRECONCILED', 'CLEARED', 'RECONCILED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'BankFeedLineStatus') THEN
    CREATE TYPE "BankFeedLineStatus" AS ENUM ('FOR_REVIEW', 'MATCHED', 'CATEGORIZED', 'EXCLUDED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'BankRuleMatchMode') THEN
    CREATE TYPE "BankRuleMatchMode" AS ENUM ('CONTAINS', 'STARTS_WITH', 'EXACT', 'REGEX');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'BankRuleActionType') THEN
    CREATE TYPE "BankRuleActionType" AS ENUM ('CATEGORIZE_EXPENSE_OR_INCOME', 'RECORD_TRANSFER', 'FLAG_FOR_MANUAL_REVIEW');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'TaxKind') THEN
    CREATE TYPE "TaxKind" AS ENUM ('VAT_OUTPUT', 'VAT_INPUT', 'VAT_ZERO_RATED', 'VAT_EXEMPT', 'WHT_PAYABLE', 'WHT_RECEIVABLE');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'BillOrInvoiceStatus') THEN
    CREATE TYPE "BillOrInvoiceStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'OPEN', 'PARTIALLY_PAID', 'PAID', 'VOIDED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'RecurringFrequency') THEN
    CREATE TYPE "RecurringFrequency" AS ENUM ('WEEKLY', 'MONTHLY', 'QUARTERLY', 'ANNUALLY');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'BudgetStatus') THEN
    CREATE TYPE "BudgetStatus" AS ENUM ('DRAFT', 'ACTIVE_APPROVED', 'ARCHIVED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'BankTransactionDirection') THEN
    CREATE TYPE "BankTransactionDirection" AS ENUM ('INFLOW', 'OUTFLOW');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
--  3. Extend gl_accounts (chart of accounts)
-- ---------------------------------------------------------------------------
ALTER TABLE public.gl_accounts ADD COLUMN IF NOT EXISTS parent_account_id uuid;
ALTER TABLE public.gl_accounts ADD COLUMN IF NOT EXISTS normal_balance "NormalBalanceSide" NOT NULL DEFAULT 'DEBIT';
ALTER TABLE public.gl_accounts ADD COLUMN IF NOT EXISTS cash_flow_section "CashFlowSection" NOT NULL DEFAULT 'OPERATING';
ALTER TABLE public.gl_accounts ADD COLUMN IF NOT EXISTS detail_type varchar(80) NOT NULL DEFAULT 'General';
ALTER TABLE public.gl_accounts ADD COLUMN IF NOT EXISTS description varchar(255);
ALTER TABLE public.gl_accounts ADD COLUMN IF NOT EXISTS currency "Currency" NOT NULL DEFAULT 'NGN';
ALTER TABLE public.gl_accounts ADD COLUMN IF NOT EXISTS default_tax_code_id uuid;
ALTER TABLE public.gl_accounts ADD COLUMN IF NOT EXISTS is_control_account boolean NOT NULL DEFAULT false;
ALTER TABLE public.gl_accounts ADD COLUMN IF NOT EXISTS is_system_locked boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
--  4. Extend journal_entries
-- ---------------------------------------------------------------------------
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS journal_type "JournalEntryType" NOT NULL DEFAULT 'AUTO_SUBLEDGER';
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS approval_status "JournalApprovalStatus" NOT NULL DEFAULT 'AUTO_POSTED';
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS reference_no varchar(80);
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS is_auto_reversing boolean NOT NULL DEFAULT false;
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS auto_reverse_date date;
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS recurring_template_id uuid;
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS attachment_url varchar(500);
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS rejection_reason text;
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS created_by_id uuid;
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS approved_by_id uuid;
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS approved_at timestamptz(6);
ALTER TABLE public.journal_entries ADD COLUMN IF NOT EXISTS control_override_reason text;

-- ---------------------------------------------------------------------------
--  5. Extend journal_lines
-- ---------------------------------------------------------------------------
ALTER TABLE public.journal_lines ADD COLUMN IF NOT EXISTS line_no integer NOT NULL DEFAULT 1;
ALTER TABLE public.journal_lines ADD COLUMN IF NOT EXISTS division "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ';
ALTER TABLE public.journal_lines ADD COLUMN IF NOT EXISTS farm_site_id uuid;
ALTER TABLE public.journal_lines ADD COLUMN IF NOT EXISTS customer_id uuid;
ALTER TABLE public.journal_lines ADD COLUMN IF NOT EXISTS supplier_id uuid;
ALTER TABLE public.journal_lines ADD COLUMN IF NOT EXISTS tax_code_id uuid;
ALTER TABLE public.journal_lines ADD COLUMN IF NOT EXISTS reconcile_status "LineReconcileStatus" NOT NULL DEFAULT 'UNRECONCILED';

-- ---------------------------------------------------------------------------
--  6. New models
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tax_codes (
  id uuid PRIMARY KEY,
  code varchar(40) NOT NULL UNIQUE,
  name varchar(160) NOT NULL,
  tax_kind "TaxKind" NOT NULL,
  rate_pct numeric(6,3) NOT NULL,
  gl_account_id uuid NOT NULL,
  description varchar(255),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT tax_codes_gl_account_id_fkey FOREIGN KEY (gl_account_id) REFERENCES public.gl_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_tax_rate_nonneg CHECK (rate_pct >= 0)
);

CREATE TABLE IF NOT EXISTS public.recurring_journal_templates (
  id uuid PRIMARY KEY,
  template_ref varchar(40) NOT NULL UNIQUE,
  template_name varchar(160) NOT NULL,
  frequency "RecurringFrequency" NOT NULL,
  start_date date NOT NULL,
  next_run_date date NOT NULL,
  end_date date,
  auto_submit_for_approval boolean NOT NULL DEFAULT true,
  memo varchar(300),
  is_active boolean NOT NULL DEFAULT true,
  created_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT recurring_journal_templates_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.recurring_journal_template_lines (
  id uuid PRIMARY KEY,
  template_id uuid NOT NULL,
  line_no integer NOT NULL,
  gl_account_id uuid NOT NULL,
  division "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  farm_site_id uuid,
  debit_ngn numeric(20,2) NOT NULL DEFAULT 0,
  credit_ngn numeric(20,2) NOT NULL DEFAULT 0,
  memo varchar(300),
  CONSTRAINT recurring_journal_template_lines_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.recurring_journal_templates(id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT recurring_journal_template_lines_gl_account_id_fkey FOREIGN KEY (gl_account_id) REFERENCES public.gl_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT recurring_journal_template_lines_farm_site_id_fkey FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id) ON UPDATE CASCADE ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.bank_statement_imports (
  id uuid PRIMARY KEY,
  import_ref varchar(40) NOT NULL UNIQUE,
  bank_account_id uuid NOT NULL,
  file_name varchar(240) NOT NULL,
  statement_from_date date NOT NULL,
  statement_to_date date NOT NULL,
  total_rows_imported integer NOT NULL DEFAULT 0,
  duplicate_rows_skipped integer NOT NULL DEFAULT 0,
  imported_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT bank_statement_imports_bank_account_id_fkey FOREIGN KEY (bank_account_id) REFERENCES public.bank_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT bank_statement_imports_imported_by_id_fkey FOREIGN KEY (imported_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.bank_statement_feed_lines (
  id uuid PRIMARY KEY,
  import_id uuid NOT NULL,
  bank_account_id uuid NOT NULL,
  row_fingerprint varchar(128) NOT NULL UNIQUE,
  tx_date date NOT NULL,
  value_date date,
  description varchar(400) NOT NULL,
  external_reference varchar(120),
  direction "BankTransactionDirection" NOT NULL,
  amount numeric(20,2) NOT NULL,
  running_statement_balance numeric(20,2),
  status "BankFeedLineStatus" NOT NULL DEFAULT 'FOR_REVIEW',
  suggested_bank_tx_id uuid,
  match_confidence_pct integer,
  matched_bank_transaction_id uuid UNIQUE,
  posted_journal_entry_id uuid,
  applied_rule_id uuid,
  excluded_reason varchar(300),
  processed_by_id uuid,
  processed_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT bank_statement_feed_lines_import_id_fkey FOREIGN KEY (import_id) REFERENCES public.bank_statement_imports(id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT bank_statement_feed_lines_bank_account_id_fkey FOREIGN KEY (bank_account_id) REFERENCES public.bank_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_bank_feed_amount_nonneg CHECK (amount >= 0)
);

CREATE TABLE IF NOT EXISTS public.bank_feed_rules (
  id uuid PRIMARY KEY,
  rule_name varchar(160) NOT NULL,
  priority integer NOT NULL DEFAULT 100,
  bank_account_id uuid,
  direction "BankTransactionDirection",
  match_field varchar(20) NOT NULL DEFAULT 'DESCRIPTION',
  match_mode "BankRuleMatchMode" NOT NULL DEFAULT 'CONTAINS',
  match_pattern varchar(200) NOT NULL,
  min_amount numeric(20,2),
  max_amount numeric(20,2),
  action_type "BankRuleActionType" NOT NULL,
  target_account_id uuid,
  target_bank_account_id uuid,
  target_division "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  tax_code_id uuid,
  auto_confirm boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT bank_feed_rules_bank_account_id_fkey FOREIGN KEY (bank_account_id) REFERENCES public.bank_accounts(id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT bank_feed_rules_target_account_id_fkey FOREIGN KEY (target_account_id) REFERENCES public.gl_accounts(id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT bank_feed_rules_target_bank_account_id_fkey FOREIGN KEY (target_bank_account_id) REFERENCES public.bank_accounts(id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT bank_feed_rules_tax_code_id_fkey FOREIGN KEY (tax_code_id) REFERENCES public.tax_codes(id) ON UPDATE CASCADE ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.bank_transactions (
  id uuid PRIMARY KEY,
  tx_ref varchar(40) NOT NULL UNIQUE,
  bank_account_id uuid NOT NULL,
  tx_date date NOT NULL,
  direction "BankTransactionDirection" NOT NULL,
  amount numeric(20,2) NOT NULL,
  currency "Currency" NOT NULL DEFAULT 'NGN',
  description varchar(400) NOT NULL,
  reference varchar(120),
  counterparty varchar(200),
  source_type varchar(60) NOT NULL,
  source_id varchar(80),
  journal_entry_id uuid,
  reconcile_status "LineReconcileStatus" NOT NULL DEFAULT 'UNRECONCILED',
  bank_reconciliation_id uuid,
  created_by_id uuid,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT bank_transactions_bank_account_id_fkey FOREIGN KEY (bank_account_id) REFERENCES public.bank_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_bank_tx_amount_nonneg CHECK (amount >= 0)
);

CREATE TABLE IF NOT EXISTS public.bank_reconciliations (
  id uuid PRIMARY KEY,
  reconciliation_ref varchar(40) NOT NULL UNIQUE,
  bank_account_id uuid NOT NULL,
  statement_start_date date NOT NULL,
  statement_end_date date NOT NULL,
  statement_ending_balance numeric(20,2) NOT NULL,
  opening_cleared_balance numeric(20,2) NOT NULL DEFAULT 0,
  cleared_balance numeric(20,2) NOT NULL DEFAULT 0,
  difference numeric(20,2) NOT NULL DEFAULT 0,
  status varchar(30) NOT NULL DEFAULT 'DRAFT',
  notes text,
  created_by_id uuid NOT NULL,
  completed_by_id uuid,
  completed_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT bank_reconciliations_bank_account_id_fkey FOREIGN KEY (bank_account_id) REFERENCES public.bank_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT
);

-- ---------------------------------------------------------------------------
--  7. Foreign keys on the extended ledger columns
-- ---------------------------------------------------------------------------
ALTER TABLE public.gl_accounts DROP CONSTRAINT IF EXISTS gl_accounts_parent_account_id_fkey;
ALTER TABLE public.gl_accounts ADD CONSTRAINT gl_accounts_parent_account_id_fkey
  FOREIGN KEY (parent_account_id) REFERENCES public.gl_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.gl_accounts DROP CONSTRAINT IF EXISTS chk_gl_account_no_self_parent;
ALTER TABLE public.gl_accounts ADD CONSTRAINT chk_gl_account_no_self_parent
  CHECK (parent_account_id IS NULL OR parent_account_id <> id);

ALTER TABLE public.journal_entries DROP CONSTRAINT IF EXISTS journal_entries_recurring_template_id_fkey;
ALTER TABLE public.journal_entries ADD CONSTRAINT journal_entries_recurring_template_id_fkey
  FOREIGN KEY (recurring_template_id) REFERENCES public.recurring_journal_templates(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.journal_entries DROP CONSTRAINT IF EXISTS journal_entries_created_by_id_fkey;
ALTER TABLE public.journal_entries ADD CONSTRAINT journal_entries_created_by_id_fkey
  FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.journal_entries DROP CONSTRAINT IF EXISTS journal_entries_approved_by_id_fkey;
ALTER TABLE public.journal_entries ADD CONSTRAINT journal_entries_approved_by_id_fkey
  FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.journal_lines DROP CONSTRAINT IF EXISTS journal_lines_division_check;
ALTER TABLE public.journal_lines DROP CONSTRAINT IF EXISTS journal_lines_farm_site_id_fkey;
ALTER TABLE public.journal_lines ADD CONSTRAINT journal_lines_farm_site_id_fkey
  FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.journal_lines DROP CONSTRAINT IF EXISTS journal_lines_customer_id_fkey;
ALTER TABLE public.journal_lines ADD CONSTRAINT journal_lines_customer_id_fkey
  FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.journal_lines DROP CONSTRAINT IF EXISTS journal_lines_supplier_id_fkey;
ALTER TABLE public.journal_lines ADD CONSTRAINT journal_lines_supplier_id_fkey
  FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.journal_lines DROP CONSTRAINT IF EXISTS journal_lines_tax_code_id_fkey;
ALTER TABLE public.journal_lines ADD CONSTRAINT journal_lines_tax_code_id_fkey
  FOREIGN KEY (tax_code_id) REFERENCES public.tax_codes(id) ON UPDATE CASCADE ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
--  8. Vendor bills, invoices, credit notes, budgets
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vendor_bills (
  id uuid PRIMARY KEY,
  bill_ref varchar(40) NOT NULL UNIQUE,
  vendor_invoice_no varchar(80),
  supplier_id uuid NOT NULL,
  bill_date date NOT NULL,
  due_date date NOT NULL,
  currency "Currency" NOT NULL DEFAULT 'NGN',
  fx_rate numeric(18,4) NOT NULL DEFAULT 1,
  subtotal_amount numeric(20,2) NOT NULL,
  vat_amount numeric(20,2) NOT NULL DEFAULT 0,
  wht_deducted_amount numeric(20,2) NOT NULL DEFAULT 0,
  gross_total_amount numeric(20,2) NOT NULL,
  net_payable_to_vendor numeric(20,2) NOT NULL,
  amount_paid numeric(20,2) NOT NULL DEFAULT 0,
  credits_applied numeric(20,2) NOT NULL DEFAULT 0,
  status "BillOrInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
  journal_entry_id uuid,
  notes text,
  attachment_url varchar(500),
  version integer NOT NULL DEFAULT 1,
  created_by_id uuid NOT NULL,
  approved_by_id uuid,
  approved_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT vendor_bills_supplier_id_fkey FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT vendor_bills_journal_entry_id_fkey FOREIGN KEY (journal_entry_id) REFERENCES public.journal_entries(id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT vendor_bills_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT vendor_bills_approved_by_id_fkey FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT chk_vendor_bill_nonneg CHECK (subtotal_amount >= 0 AND vat_amount >= 0 AND wht_deducted_amount >= 0 AND net_payable_to_vendor >= 0),
  CONSTRAINT chk_vendor_bill_gross CHECK (gross_total_amount = subtotal_amount + vat_amount),
  CONSTRAINT chk_vendor_bill_net CHECK (net_payable_to_vendor = gross_total_amount - wht_deducted_amount),
  CONSTRAINT chk_vendor_bill_not_overpaid CHECK (amount_paid + credits_applied <= net_payable_to_vendor)
);

CREATE TABLE IF NOT EXISTS public.vendor_bill_lines (
  id uuid PRIMARY KEY,
  vendor_bill_id uuid NOT NULL,
  line_no integer NOT NULL,
  gl_account_id uuid NOT NULL,
  division "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  farm_site_id uuid,
  description varchar(300) NOT NULL,
  qty numeric(18,3) NOT NULL DEFAULT 1,
  unit_price numeric(18,4) NOT NULL,
  line_subtotal numeric(20,2) NOT NULL,
  vat_tax_code_id uuid,
  vat_amount numeric(20,2) NOT NULL DEFAULT 0,
  wht_tax_code_id uuid,
  wht_amount numeric(20,2) NOT NULL DEFAULT 0,
  CONSTRAINT vendor_bill_lines_vendor_bill_id_fkey FOREIGN KEY (vendor_bill_id) REFERENCES public.vendor_bills(id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT vendor_bill_lines_gl_account_id_fkey FOREIGN KEY (gl_account_id) REFERENCES public.gl_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.vendor_bill_payments (
  id uuid PRIMARY KEY,
  payment_ref varchar(40) NOT NULL UNIQUE,
  supplier_id uuid NOT NULL,
  payment_date date NOT NULL,
  currency "Currency" NOT NULL DEFAULT 'NGN',
  fx_rate numeric(18,4) NOT NULL DEFAULT 1,
  total_amount numeric(20,2) NOT NULL,
  bank_account_id uuid,
  imprest_account_id uuid,
  payment_method varchar(40) NOT NULL DEFAULT 'BANK_TRANSFER',
  reference varchar(120),
  journal_entry_id uuid,
  notes text,
  created_by_id uuid NOT NULL,
  approved_by_id uuid,
  approved_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT vendor_bill_payments_supplier_id_fkey FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_vendor_payment_amount_nonneg CHECK (total_amount >= 0)
);

CREATE TABLE IF NOT EXISTS public.vendor_bill_payment_allocations (
  id uuid PRIMARY KEY,
  vendor_bill_payment_id uuid NOT NULL,
  vendor_bill_id uuid NOT NULL,
  amount numeric(20,2) NOT NULL,
  CONSTRAINT vendor_bill_payment_allocations_payment_id_fkey FOREIGN KEY (vendor_bill_payment_id) REFERENCES public.vendor_bill_payments(id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT vendor_bill_payment_allocations_bill_id_fkey FOREIGN KEY (vendor_bill_id) REFERENCES public.vendor_bills(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT vendor_bill_payment_allocations_unique UNIQUE (vendor_bill_payment_id, vendor_bill_id),
  CONSTRAINT chk_allocation_amount_nonneg CHECK (amount >= 0)
);

CREATE TABLE IF NOT EXISTS public.vendor_credit_notes (
  id uuid PRIMARY KEY,
  credit_ref varchar(40) NOT NULL UNIQUE,
  supplier_id uuid NOT NULL,
  vendor_bill_id uuid,
  credit_date date NOT NULL,
  currency "Currency" NOT NULL DEFAULT 'NGN',
  fx_rate numeric(18,4) NOT NULL DEFAULT 1,
  amount numeric(20,2) NOT NULL,
  remaining_amount numeric(20,2) NOT NULL DEFAULT 0,
  reason varchar(300),
  status "BillOrInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
  journal_entry_id uuid,
  created_by_id uuid NOT NULL,
  approved_by_id uuid,
  approved_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT vendor_credit_notes_supplier_id_fkey FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT vendor_credit_notes_vendor_bill_id_fkey FOREIGN KEY (vendor_bill_id) REFERENCES public.vendor_bills(id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT chk_vendor_credit_amount_nonneg CHECK (amount >= 0 AND remaining_amount >= 0)
);

CREATE TABLE IF NOT EXISTS public.accounting_invoices (
  id uuid PRIMARY KEY,
  invoice_ref varchar(40) NOT NULL UNIQUE,
  customer_id uuid NOT NULL,
  invoice_date date NOT NULL,
  due_date date NOT NULL,
  currency "Currency" NOT NULL DEFAULT 'NGN',
  fx_rate numeric(18,4) NOT NULL DEFAULT 1,
  subtotal_amount numeric(20,2) NOT NULL,
  vat_amount numeric(20,2) NOT NULL DEFAULT 0,
  wht_receivable_amount numeric(20,2) NOT NULL DEFAULT 0,
  gross_total_amount numeric(20,2) NOT NULL,
  net_receivable_to_company numeric(20,2) NOT NULL,
  amount_received numeric(20,2) NOT NULL DEFAULT 0,
  credits_applied numeric(20,2) NOT NULL DEFAULT 0,
  status "BillOrInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
  journal_entry_id uuid,
  notes text,
  attachment_url varchar(500),
  version integer NOT NULL DEFAULT 1,
  created_by_id uuid NOT NULL,
  approved_by_id uuid,
  approved_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT accounting_invoices_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT chk_accounting_invoice_nonneg CHECK (subtotal_amount >= 0 AND vat_amount >= 0 AND wht_receivable_amount >= 0 AND net_receivable_to_company >= 0),
  CONSTRAINT chk_accounting_invoice_gross CHECK (gross_total_amount = subtotal_amount + vat_amount),
  CONSTRAINT chk_accounting_invoice_net CHECK (net_receivable_to_company = gross_total_amount - wht_receivable_amount),
  CONSTRAINT chk_accounting_invoice_not_overpaid CHECK (amount_received + credits_applied <= net_receivable_to_company)
);

CREATE TABLE IF NOT EXISTS public.accounting_invoice_lines (
  id uuid PRIMARY KEY,
  accounting_invoice_id uuid NOT NULL,
  line_no integer NOT NULL,
  gl_account_id uuid NOT NULL,
  division "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  farm_site_id uuid,
  description varchar(300) NOT NULL,
  qty numeric(18,3) NOT NULL DEFAULT 1,
  unit_price numeric(18,4) NOT NULL,
  line_subtotal numeric(20,2) NOT NULL,
  vat_tax_code_id uuid,
  vat_amount numeric(20,2) NOT NULL DEFAULT 0,
  wht_tax_code_id uuid,
  wht_amount numeric(20,2) NOT NULL DEFAULT 0,
  CONSTRAINT accounting_invoice_lines_invoice_id_fkey FOREIGN KEY (accounting_invoice_id) REFERENCES public.accounting_invoices(id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT accounting_invoice_lines_gl_account_id_fkey FOREIGN KEY (gl_account_id) REFERENCES public.gl_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS public.accounting_invoice_receipts (
  id uuid PRIMARY KEY,
  receipt_ref varchar(40) NOT NULL UNIQUE,
  accounting_invoice_id uuid NOT NULL,
  amount numeric(20,2) NOT NULL,
  receipt_date date NOT NULL,
  bank_account_id uuid,
  bank_reference varchar(120),
  journal_entry_id uuid,
  notes text,
  created_by_id uuid NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT accounting_invoice_receipts_invoice_id_fkey FOREIGN KEY (accounting_invoice_id) REFERENCES public.accounting_invoices(id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT chk_invoice_receipt_amount_nonneg CHECK (amount >= 0)
);

CREATE TABLE IF NOT EXISTS public.customer_credit_notes (
  id uuid PRIMARY KEY,
  credit_ref varchar(40) NOT NULL UNIQUE,
  customer_id uuid NOT NULL,
  accounting_invoice_id uuid,
  credit_date date NOT NULL,
  currency "Currency" NOT NULL DEFAULT 'NGN',
  fx_rate numeric(18,4) NOT NULL DEFAULT 1,
  amount numeric(20,2) NOT NULL,
  remaining_amount numeric(20,2) NOT NULL DEFAULT 0,
  reason varchar(300),
  status "BillOrInvoiceStatus" NOT NULL DEFAULT 'DRAFT',
  journal_entry_id uuid,
  created_by_id uuid NOT NULL,
  approved_by_id uuid,
  approved_at timestamptz(6),
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT customer_credit_notes_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.customers(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT customer_credit_notes_invoice_id_fkey FOREIGN KEY (accounting_invoice_id) REFERENCES public.accounting_invoices(id) ON UPDATE CASCADE ON DELETE SET NULL,
  CONSTRAINT chk_customer_credit_amount_nonneg CHECK (amount >= 0 AND remaining_amount >= 0)
);

CREATE TABLE IF NOT EXISTS public.budget_headers (
  id uuid PRIMARY KEY,
  budget_code varchar(40) NOT NULL UNIQUE,
  name varchar(160) NOT NULL,
  fiscal_year integer NOT NULL,
  division_scope "BusinessDivision",
  status "BudgetStatus" NOT NULL DEFAULT 'DRAFT',
  notes text,
  created_by_id uuid NOT NULL,
  approved_by_id uuid,
  created_at timestamptz(6) NOT NULL DEFAULT now(),
  updated_at timestamptz(6) NOT NULL DEFAULT now(),
  CONSTRAINT budget_headers_created_by_id_fkey FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT budget_headers_approved_by_id_fkey FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.budget_lines (
  id uuid PRIMARY KEY,
  budget_header_id uuid NOT NULL,
  gl_account_id uuid NOT NULL,
  division "BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  fiscal_period_id uuid NOT NULL,
  budget_amount_ngn numeric(20,2) NOT NULL,
  notes varchar(300),
  CONSTRAINT budget_lines_header_id_fkey FOREIGN KEY (budget_header_id) REFERENCES public.budget_headers(id) ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT budget_lines_gl_account_id_fkey FOREIGN KEY (gl_account_id) REFERENCES public.gl_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT budget_lines_period_id_fkey FOREIGN KEY (fiscal_period_id) REFERENCES public.fiscal_periods(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT budget_lines_unique UNIQUE (budget_header_id, gl_account_id, division, fiscal_period_id),
  CONSTRAINT chk_budget_amount_nonneg CHECK (budget_amount_ngn >= 0)
);

-- ---------------------------------------------------------------------------
--  9. Indexes
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_gl_accounts_parent ON public.gl_accounts(parent_account_id);
CREATE INDEX IF NOT EXISTS idx_gl_accounts_control ON public.gl_accounts(is_control_account);
CREATE INDEX IF NOT EXISTS idx_journal_entries_type_status ON public.journal_entries(journal_type, approval_status);
CREATE INDEX IF NOT EXISTS idx_journal_entries_template ON public.journal_entries(recurring_template_id);
CREATE INDEX IF NOT EXISTS idx_journal_entries_approved_by ON public.journal_entries(approved_by_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_division_account ON public.journal_lines(division, gl_account_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_reconcile ON public.journal_lines(reconcile_status);
CREATE INDEX IF NOT EXISTS idx_bank_feed_lines_bank_status ON public.bank_statement_feed_lines(bank_account_id, status);
CREATE INDEX IF NOT EXISTS idx_bank_feed_lines_import ON public.bank_statement_feed_lines(import_id);
CREATE INDEX IF NOT EXISTS idx_bank_feed_rules_active_priority ON public.bank_feed_rules(is_active, priority);
CREATE INDEX IF NOT EXISTS idx_bank_transactions_bank_date ON public.bank_transactions(bank_account_id, tx_date);
CREATE INDEX IF NOT EXISTS idx_bank_reconciliations_bank_date ON public.bank_reconciliations(bank_account_id, statement_end_date);
CREATE INDEX IF NOT EXISTS idx_vendor_bills_supplier_status ON public.vendor_bills(supplier_id, status);
CREATE INDEX IF NOT EXISTS idx_vendor_bills_due ON public.vendor_bills(due_date, status);
CREATE INDEX IF NOT EXISTS idx_vendor_bill_lines_bill ON public.vendor_bill_lines(vendor_bill_id);
CREATE INDEX IF NOT EXISTS idx_accounting_invoices_customer_status ON public.accounting_invoices(customer_id, status);
CREATE INDEX IF NOT EXISTS idx_accounting_invoices_due ON public.accounting_invoices(due_date, status);
CREATE INDEX IF NOT EXISTS idx_budget_lines_period ON public.budget_lines(fiscal_period_id);
CREATE INDEX IF NOT EXISTS idx_tax_codes_kind ON public.tax_codes(tax_kind);

-- ---------------------------------------------------------------------------
--  10. Remaining foreign keys for the accounting tables
-- ---------------------------------------------------------------------------
ALTER TABLE public.bank_statement_feed_lines DROP CONSTRAINT IF EXISTS bank_statement_feed_lines_rule_fkey;
ALTER TABLE public.bank_statement_feed_lines ADD CONSTRAINT bank_statement_feed_lines_rule_fkey
  FOREIGN KEY (applied_rule_id) REFERENCES public.bank_feed_rules(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.bank_statement_feed_lines DROP CONSTRAINT IF EXISTS bank_statement_feed_lines_tx_fkey;
ALTER TABLE public.bank_statement_feed_lines ADD CONSTRAINT bank_statement_feed_lines_tx_fkey
  FOREIGN KEY (matched_bank_transaction_id) REFERENCES public.bank_transactions(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.bank_statement_feed_lines DROP CONSTRAINT IF EXISTS bank_statement_feed_lines_journal_fkey;
ALTER TABLE public.bank_statement_feed_lines ADD CONSTRAINT bank_statement_feed_lines_journal_fkey
  FOREIGN KEY (posted_journal_entry_id) REFERENCES public.journal_entries(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.bank_transactions DROP CONSTRAINT IF EXISTS bank_transactions_reconciliation_fkey;
ALTER TABLE public.bank_transactions ADD CONSTRAINT bank_transactions_reconciliation_fkey
  FOREIGN KEY (bank_reconciliation_id) REFERENCES public.bank_reconciliations(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.vendor_bill_lines DROP CONSTRAINT IF EXISTS vendor_bill_lines_farm_site_id_fkey;
ALTER TABLE public.vendor_bill_lines ADD CONSTRAINT vendor_bill_lines_farm_site_id_fkey
  FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.vendor_bill_lines DROP CONSTRAINT IF EXISTS vendor_bill_lines_vat_tax_code_id_fkey;
ALTER TABLE public.vendor_bill_lines ADD CONSTRAINT vendor_bill_lines_vat_tax_code_id_fkey
  FOREIGN KEY (vat_tax_code_id) REFERENCES public.tax_codes(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.vendor_bill_lines DROP CONSTRAINT IF EXISTS vendor_bill_lines_wht_tax_code_id_fkey;
ALTER TABLE public.vendor_bill_lines ADD CONSTRAINT vendor_bill_lines_wht_tax_code_id_fkey
  FOREIGN KEY (wht_tax_code_id) REFERENCES public.tax_codes(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.vendor_bill_payments DROP CONSTRAINT IF EXISTS vendor_bill_payments_bank_account_id_fkey;
ALTER TABLE public.vendor_bill_payments ADD CONSTRAINT vendor_bill_payments_bank_account_id_fkey
  FOREIGN KEY (bank_account_id) REFERENCES public.bank_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.vendor_bill_payments DROP CONSTRAINT IF EXISTS vendor_bill_payments_imprest_account_id_fkey;
ALTER TABLE public.vendor_bill_payments ADD CONSTRAINT vendor_bill_payments_imprest_account_id_fkey
  FOREIGN KEY (imprest_account_id) REFERENCES public.imprest_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.vendor_bill_payments DROP CONSTRAINT IF EXISTS vendor_bill_payments_created_by_id_fkey;
ALTER TABLE public.vendor_bill_payments ADD CONSTRAINT vendor_bill_payments_created_by_id_fkey
  FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.vendor_bill_payments DROP CONSTRAINT IF EXISTS vendor_bill_payments_approved_by_id_fkey;
ALTER TABLE public.vendor_bill_payments ADD CONSTRAINT vendor_bill_payments_approved_by_id_fkey
  FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.vendor_credit_notes DROP CONSTRAINT IF EXISTS vendor_credit_notes_created_by_id_fkey;
ALTER TABLE public.vendor_credit_notes ADD CONSTRAINT vendor_credit_notes_created_by_id_fkey
  FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.vendor_credit_notes DROP CONSTRAINT IF EXISTS vendor_credit_notes_approved_by_id_fkey;
ALTER TABLE public.vendor_credit_notes ADD CONSTRAINT vendor_credit_notes_approved_by_id_fkey
  FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.accounting_invoices DROP CONSTRAINT IF EXISTS accounting_invoices_created_by_id_fkey;
ALTER TABLE public.accounting_invoices ADD CONSTRAINT accounting_invoices_created_by_id_fkey
  FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.accounting_invoices DROP CONSTRAINT IF EXISTS accounting_invoices_approved_by_id_fkey;
ALTER TABLE public.accounting_invoices ADD CONSTRAINT accounting_invoices_approved_by_id_fkey
  FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.accounting_invoice_lines DROP CONSTRAINT IF EXISTS accounting_invoice_lines_farm_site_id_fkey;
ALTER TABLE public.accounting_invoice_lines ADD CONSTRAINT accounting_invoice_lines_farm_site_id_fkey
  FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.accounting_invoice_lines DROP CONSTRAINT IF EXISTS accounting_invoice_lines_vat_tax_code_id_fkey;
ALTER TABLE public.accounting_invoice_lines ADD CONSTRAINT accounting_invoice_lines_vat_tax_code_id_fkey
  FOREIGN KEY (vat_tax_code_id) REFERENCES public.tax_codes(id) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE public.accounting_invoice_lines DROP CONSTRAINT IF EXISTS accounting_invoice_lines_wht_tax_code_id_fkey;
ALTER TABLE public.accounting_invoice_lines ADD CONSTRAINT accounting_invoice_lines_wht_tax_code_id_fkey
  FOREIGN KEY (wht_tax_code_id) REFERENCES public.tax_codes(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.accounting_invoice_receipts DROP CONSTRAINT IF EXISTS accounting_invoice_receipts_bank_account_id_fkey;
ALTER TABLE public.accounting_invoice_receipts ADD CONSTRAINT accounting_invoice_receipts_bank_account_id_fkey
  FOREIGN KEY (bank_account_id) REFERENCES public.bank_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.accounting_invoice_receipts DROP CONSTRAINT IF EXISTS accounting_invoice_receipts_created_by_id_fkey;
ALTER TABLE public.accounting_invoice_receipts ADD CONSTRAINT accounting_invoice_receipts_created_by_id_fkey
  FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE public.customer_credit_notes DROP CONSTRAINT IF EXISTS customer_credit_notes_created_by_id_fkey;
ALTER TABLE public.customer_credit_notes ADD CONSTRAINT customer_credit_notes_created_by_id_fkey
  FOREIGN KEY (created_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.customer_credit_notes DROP CONSTRAINT IF EXISTS customer_credit_notes_approved_by_id_fkey;
ALTER TABLE public.customer_credit_notes ADD CONSTRAINT customer_credit_notes_approved_by_id_fkey
  FOREIGN KEY (approved_by_id) REFERENCES public.users(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.recurring_journal_template_lines DROP CONSTRAINT IF EXISTS recurring_journal_template_lines_template_id_fkey;
ALTER TABLE public.recurring_journal_template_lines DROP CONSTRAINT IF EXISTS recurring_journal_template_lines_gl_account_id_fkey;
ALTER TABLE public.recurring_journal_template_lines DROP CONSTRAINT IF EXISTS recurring_journal_template_lines_farm_site_id_fkey;
ALTER TABLE public.recurring_journal_template_lines ADD CONSTRAINT recurring_journal_template_lines_template_id_fkey
  FOREIGN KEY (template_id) REFERENCES public.recurring_journal_templates(id) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE public.recurring_journal_template_lines ADD CONSTRAINT recurring_journal_template_lines_gl_account_id_fkey
  FOREIGN KEY (gl_account_id) REFERENCES public.gl_accounts(id) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE public.recurring_journal_template_lines ADD CONSTRAINT recurring_journal_template_lines_farm_site_id_fkey
  FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id) ON UPDATE CASCADE ON DELETE SET NULL;

-- The default_tax_code_id FK on gl_accounts is created last (tax_codes depends on gl_accounts).
ALTER TABLE public.gl_accounts DROP CONSTRAINT IF EXISTS gl_accounts_default_tax_code_id_fkey;
ALTER TABLE public.gl_accounts ADD CONSTRAINT gl_accounts_default_tax_code_id_fkey
  FOREIGN KEY (default_tax_code_id) REFERENCES public.tax_codes(id) ON UPDATE CASCADE ON DELETE SET NULL;

-- ---------------------------------------------------------------------------
--  11. IAS 1 cutoff triggers on the new dated accounting tables
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_vendor_bills_open_period ON public.vendor_bills;
CREATE TRIGGER trg_vendor_bills_open_period
  BEFORE INSERT OR UPDATE ON public.vendor_bills
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('bill_date', 'ANY');

DROP TRIGGER IF EXISTS trg_vendor_bill_payments_open_period ON public.vendor_bill_payments;
CREATE TRIGGER trg_vendor_bill_payments_open_period
  BEFORE INSERT OR UPDATE ON public.vendor_bill_payments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('payment_date', 'ANY');

DROP TRIGGER IF EXISTS trg_vendor_credit_notes_open_period ON public.vendor_credit_notes;
CREATE TRIGGER trg_vendor_credit_notes_open_period
  BEFORE INSERT OR UPDATE ON public.vendor_credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('credit_date', 'ANY');

DROP TRIGGER IF EXISTS trg_accounting_invoices_open_period ON public.accounting_invoices;
CREATE TRIGGER trg_accounting_invoices_open_period
  BEFORE INSERT OR UPDATE ON public.accounting_invoices
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('invoice_date', 'ANY');

DROP TRIGGER IF EXISTS trg_customer_credit_notes_open_period ON public.customer_credit_notes;
CREATE TRIGGER trg_customer_credit_notes_open_period
  BEFORE INSERT OR UPDATE ON public.customer_credit_notes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('credit_date', 'ANY');

DROP TRIGGER IF EXISTS trg_bank_transactions_open_period ON public.bank_transactions;
CREATE TRIGGER trg_bank_transactions_open_period
  BEFORE INSERT OR UPDATE ON public.bank_transactions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('tx_date', 'ANY');

DROP TRIGGER IF EXISTS trg_bank_statement_feed_lines_open_period ON public.bank_statement_feed_lines;
CREATE TRIGGER trg_bank_statement_feed_lines_open_period
  BEFORE INSERT OR UPDATE ON public.bank_statement_feed_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('tx_date', 'ANY');

-- ---------------------------------------------------------------------------
--  12. Seed — the company-wide IFRS chart of accounts + tax codes
-- ---------------------------------------------------------------------------
INSERT INTO public.gl_accounts (id, account_code, name, account_type, division, is_active, normal_balance, cash_flow_section, detail_type, is_control_account, is_system_locked, created_at, updated_at)
VALUES
  (gen_random_uuid(), '1010', 'Cash on Hand',                   'ASSET',     'CORPORATE_HQ', TRUE, 'DEBIT',  'CASH_EQUIVALENT', 'Cash on Hand',             TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '1130', 'Cash & Bank — Corporate Operations','ASSET',   'CORPORATE_HQ', TRUE, 'DEBIT',  'CASH_EQUIVALENT', 'Bank',                     TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '1210', 'Trade Receivables — Export',      'ASSET',     'AGRO_EXPORT',  TRUE, 'DEBIT',  'OPERATING',       'Accounts Receivable',       TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '1220', 'Trade Receivables — Domestic',    'ASSET',     'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Accounts Receivable',       TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '1310', 'Supplier Advances / Prepayments','ASSET',     'AGRO_EXPORT',  TRUE, 'DEBIT',  'OPERATING',       'Prepaid Expenses',          FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '1350', 'Input VAT Recoverable',           'ASSET',     'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Tax Receivable',            FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '1360', 'WHT Credit Receivable',           'ASSET',     'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Tax Receivable',            FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '1410', 'Raw Materials Inventory — Export','ASSET',     'AGRO_EXPORT',  TRUE, 'DEBIT',  'OPERATING',       'Inventory',                 TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '1420', 'Work in Progress — Milling',     'ASSET',     'AGRO_EXPORT',  TRUE, 'DEBIT',  'OPERATING',       'Inventory',                 TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '1430', 'Finished Goods — Export',        'ASSET',     'AGRO_EXPORT',  TRUE, 'DEBIT',  'OPERATING',       'Inventory',                 TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '1610', 'Land & Buildings',                'ASSET',     'CORPORATE_HQ', TRUE, 'DEBIT',  'INVESTING',       'Fixed Asset',               FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '1620', 'Plant & Machinery',               'ASSET',     'AGRO_EXPORT',  TRUE, 'DEBIT',  'INVESTING',       'Fixed Asset',               FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '1630', 'Motor Vehicles & Equipment',      'ASSET',     'CORPORATE_HQ', TRUE, 'DEBIT',  'INVESTING',       'Fixed Asset',               FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '1690', 'Accumulated Depreciation',        'CONTRA_ASSET','CORPORATE_HQ', TRUE,'CREDIT', 'INVESTING',       'Fixed Asset',               FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '1710', 'Long-Term Investments',           'ASSET',     'CORPORATE_HQ', TRUE, 'DEBIT',  'INVESTING',       'Investment',                TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '2110', 'Trade Payables — Vendors',        'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING',       'Accounts Payable',          TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '2210', 'Corporate & Sukuk Payables',      'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'FINANCING',       'Other Liability',           TRUE,  FALSE, now(), now()),
  (gen_random_uuid(), '2310', 'Output VAT Payable',              'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING',       'Tax Payable',               FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '2320', 'WHT Payable',                     'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING',       'Tax Payable',               FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '2330', 'PAYE & Pension Payable',          'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING',       'Payroll Liability',         FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '2410', 'Accrued Expenses',                'LIABILITY', 'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING',       'Other Liability',           FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '3110', 'Share Capital',                   'EQUITY',    'CORPORATE_HQ', TRUE, 'CREDIT', 'FINANCING',       'Equity',                    FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '3120', 'Retained Earnings',               'EQUITY',    'CORPORATE_HQ', TRUE, 'CREDIT', 'FINANCING',       'Equity',                    FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '3130', 'Director Draws',                  'EQUITY',    'CORPORATE_HQ', TRUE, 'DEBIT',  'FINANCING',       'Equity',                    FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '4110', 'Export Sales — Gum Arabic',       'REVENUE',   'AGRO_EXPORT',  TRUE, 'CREDIT', 'OPERATING',       'Income',                    FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '4120', 'Local Sales — Gum Arabic',        'REVENUE',   'AGRO_EXPORT',  TRUE, 'CREDIT', 'OPERATING',       'Income',                    FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '4150', 'Processing & Service Revenue',    'REVENUE',   'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING',       'Income',                    FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '4160', 'Storage & Logistics Revenue',     'REVENUE',   'AGRO_EXPORT',  TRUE, 'CREDIT', 'OPERATING',       'Income',                    FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '4190', 'Other Income',                    'REVENUE',   'CORPORATE_HQ', TRUE, 'CREDIT', 'OPERATING',       'Other Income',              FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '5110', 'Cost of Goods Sold — Export',     'EXPENSE',   'AGRO_EXPORT',  TRUE, 'DEBIT',  'OPERATING',       'Cost of Goods Sold',        FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '5120', 'Freight & Export Logistics',      'EXPENSE',   'AGRO_EXPORT',  TRUE, 'DEBIT',  'OPERATING',       'Expense',                   FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '5210', 'Salaries & Wages',                'EXPENSE',   'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Payroll Expense',           FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '5220', 'Rent & Rates',                    'EXPENSE',   'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Expense',                   FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '5230', 'Diesel, Power & Utilities',       'EXPENSE',   'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Expense',                   FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '5240', 'Professional & Audit Fees',       'EXPENSE',   'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Expense',                   FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '5250', 'Insurance',                       'EXPENSE',   'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Expense',                   FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '5310', 'Depreciation Expense',            'EXPENSE',   'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Depreciation',              FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '6210', 'Bank Charges & Commissions',      'EXPENSE',   'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Expense',                   FALSE, FALSE, now(), now()),
  (gen_random_uuid(), '7110', 'Foreign Exchange (Gain) / Loss',  'EXPENSE',   'CORPORATE_HQ', TRUE, 'DEBIT',  'OPERATING',       'Other Expense',             FALSE, FALSE, now(), now())
ON CONFLICT (account_code) DO NOTHING;

-- Mark the pre-existing sub-ledger control accounts (added by 0016–0018) as control
-- accounts so the chart presents one consistent control-account matrix.
UPDATE public.gl_accounts SET is_control_account = TRUE, is_system_locked = TRUE
 WHERE account_code IN ('1110', '1120', '1440', '1450', '1470', '1550', '1560', '1569', '2110');

-- Seed the Nigerian tax codes if their VAT/WHT GL accounts exist.
INSERT INTO public.tax_codes (id, code, name, tax_kind, rate_pct, gl_account_id, description)
SELECT gen_random_uuid(), 'VAT-7.5', 'VAT — Standard 7.5%', 'VAT_OUTPUT', 7.5, g.id,
       'Nigerian VAT on standard-rated taxable supplies.'
  FROM public.gl_accounts g WHERE g.account_code = '2310'
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.tax_codes (id, code, name, tax_kind, rate_pct, gl_account_id, description)
SELECT gen_random_uuid(), 'VAT-IN-7.5', 'Input VAT Recoverable 7.5%', 'VAT_INPUT', 7.5, g.id,
       'Input VAT recovered on valid vendor tax invoices.'
  FROM public.gl_accounts g WHERE g.account_code = '1350'
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.tax_codes (id, code, name, tax_kind, rate_pct, gl_account_id, description)
SELECT gen_random_uuid(), 'EXP-ZERO', 'Zero-Rated Export', 'VAT_ZERO_RATED', 0, g.id,
       'Zero-rated exports under the Nigerian VAT Act.'
  FROM public.gl_accounts g WHERE g.account_code = '2310'
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.tax_codes (id, code, name, tax_kind, rate_pct, gl_account_id, description)
SELECT gen_random_uuid(), 'AGRO-EXEMPT', 'Agricultural Produce — Exempt', 'VAT_EXEMPT', 0, g.id,
       'Exempt staple agricultural produce (VAT Act s.1).'
  FROM public.gl_accounts g WHERE g.account_code = '2310'
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.tax_codes (id, code, name, tax_kind, rate_pct, gl_account_id, description)
SELECT gen_random_uuid(), 'WHT-SUP-5', 'Withholding Tax — Supplier 5%', 'WHT_PAYABLE', 5, g.id,
       'WHT withheld from a supplier on goods/services.'
  FROM public.gl_accounts g WHERE g.account_code = '2320'
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.tax_codes (id, code, name, tax_kind, rate_pct, gl_account_id, description)
SELECT gen_random_uuid(), 'WHT-PROF-10', 'Withholding Tax — Professional 10%', 'WHT_PAYABLE', 10, g.id,
       'WHT withheld from professional / consulting fees.'
  FROM public.gl_accounts g WHERE g.account_code = '2320'
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.tax_codes (id, code, name, tax_kind, rate_pct, gl_account_id, description)
SELECT gen_random_uuid(), 'WHT-RENT-10', 'Withholding Tax — Rent 10%', 'WHT_PAYABLE', 10, g.id,
       'WHT withheld from rent payable.'
  FROM public.gl_accounts g WHERE g.account_code = '2320'
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.tax_codes (id, code, name, tax_kind, rate_pct, gl_account_id, description)
SELECT gen_random_uuid(), 'WHT-DIR-10', 'Withholding Tax — Director 10%', 'WHT_PAYABLE', 10, g.id,
       'WHT withheld from fees paid to a director.'
  FROM public.gl_accounts g WHERE g.account_code = '2320'
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.tax_codes (id, code, name, tax_kind, rate_pct, gl_account_id, description)
SELECT gen_random_uuid(), 'WHT-REC-5', 'WHT Credit Receivable — 5%', 'WHT_RECEIVABLE', 5, g.id,
       'WHT a customer withheld from our invoice (credit recoverable against tax).'
  FROM public.gl_accounts g WHERE g.account_code = '1360'
ON CONFLICT (code) DO NOTHING;
