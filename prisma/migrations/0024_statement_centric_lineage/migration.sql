-- ============================================================================
--  0024 — STATEMENT-CENTRIC LINEAGE & TRACEABILITY
--  ---------------------------------------------------------------------------
--  The uploaded Excel bank statement becomes a first-class provenance anchor
--  across the General Ledger.
--
--  Everything here is ADDITIVE and BACKFILL-SAFE. Existing columns are never
--  dropped or re-typed; every new NOT NULL column carries a DEFAULT that is
--  correct for the rows already in the table:
--
--   · bank_statement_feed_lines — three live probe rows may carry
--     amount/direction without debit_amount/credit_amount. The backfill
--     populates debit/credit from (direction, amount) BEFORE the CHECK
--     constraint is added so no existing row can fail validation.
--   · bank_statement_imports — file/format provenance defaults are honest
--     ('', 'XLSX', 1, 'DD/MM/YYYY'), which is exactly what those legacy rows
--     were read as.
--
--  Rollback: the CHECK constraints can be dropped independently of the
--  columns; no data is destroyed by this migration.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1. BankAccount — saved Excel column preset + last statement position
-- ---------------------------------------------------------------------------

ALTER TABLE public.bank_accounts
  ADD COLUMN IF NOT EXISTS statement_column_preset jsonb,
  ADD COLUMN IF NOT EXISTS last_statement_balance numeric(20,2),
  ADD COLUMN IF NOT EXISTS last_statement_date date;

COMMENT ON COLUMN public.bank_accounts.statement_column_preset IS
  'Saved Excel column arrangement for this bank: { headerRow, sheetName, dateOrder, amountMode, columns { transactionDate, valueDate, narration, reference, debit, credit, amount, drCrIndicator, runningBalance } }.';
COMMENT ON COLUMN public.bank_accounts.last_statement_balance IS
  'Closing running balance of the most recently imported Excel statement for this account. Used to detect statement gaps/overlaps on the next upload.';
COMMENT ON COLUMN public.bank_accounts.last_statement_date IS
  'Statement date of the most recent Excel statement row imported for this account.';

-- ---------------------------------------------------------------------------
--  2. BankStatementImport — upload provenance and continuity proof
-- ---------------------------------------------------------------------------

ALTER TABLE public.bank_statement_imports
  ADD COLUMN IF NOT EXISTS file_sha256 character varying(64) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS file_format character varying(12) NOT NULL DEFAULT 'XLSX',
  ADD COLUMN IF NOT EXISTS sheet_name character varying(120),
  ADD COLUMN IF NOT EXISTS detected_header_row integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS date_format_used character varying(20) NOT NULL DEFAULT 'DD/MM/YYYY',
  ADD COLUMN IF NOT EXISTS opening_statement_balance numeric(20,2),
  ADD COLUMN IF NOT EXISTS closing_statement_balance numeric(20,2),
  ADD COLUMN IF NOT EXISTS total_debits_imported numeric(20,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_credits_imported numeric(20,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS balance_continuity_passed boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS continuity_warning_notes text,
  ADD COLUMN IF NOT EXISTS column_mapping_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.bank_statement_imports.file_sha256 IS
  'SHA-256 of the uploaded workbook bytes; a re-upload of an identical file is recognised immediately.';
COMMENT ON COLUMN public.bank_statement_imports.balance_continuity_passed IS
  'TRUE when every imported row satisfied priorRunningBalance + credit - debit = runningBalance. FALSE stores the first divergence in continuity_warning_notes and every row still records its own balance_check_delta.';

-- ---------------------------------------------------------------------------
--  3. BankStatementFeedLine — trace code, raw spreadsheet provenance,
--     debit/credit split, continuity delta, resolution mode, transfer pairing
-- ---------------------------------------------------------------------------

ALTER TABLE public.bank_statement_feed_lines
  ADD COLUMN IF NOT EXISTS trace_code character varying(50),
  ADD COLUMN IF NOT EXISTS excel_row_number integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS raw_date_text character varying(40),
  ADD COLUMN IF NOT EXISTS raw_narration text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS debit_amount numeric(20,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS credit_amount numeric(20,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS balance_check_delta numeric(20,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS resolution_mode character varying(40),
  ADD COLUMN IF NOT EXISTS paired_transfer_feed_line_id uuid;

-- Backfill debit/credit from the existing (direction, amount) pair. Rows that
-- pre-date 0024 were stored with a direction and a positive amount only.
UPDATE public.bank_statement_feed_lines
   SET debit_amount  = CASE WHEN direction = 'OUTFLOW' THEN amount ELSE 0 END,
       credit_amount = CASE WHEN direction = 'INFLOW'  THEN amount ELSE 0 END
 WHERE debit_amount = 0 AND credit_amount = 0 AND amount > 0;

UPDATE public.bank_statement_feed_lines
   SET raw_narration = description
 WHERE raw_narration = '' AND description <> '';

-- A deterministic trace code is minted for pre-existing rows from their import
-- batch and creation order. New rows receive one at insert time.
-- The window's row number is written back as excel_row_number AND used in the
-- trace code, so the two never disagree (using the row's pre-update value of
-- excel_row_number made every legacy row collide on '...-00000').
UPDATE public.bank_statement_feed_lines f
   SET excel_row_number = r.seq,
       trace_code = 'STM-' || lpad(substring(f.import_id::text from 1 for 6), 6, '0') || '-00000-' || lpad(r.seq::text, 5, '0')
  FROM (
    SELECT id, row_number() OVER (PARTITION BY import_id ORDER BY created_at, id) AS seq
      FROM public.bank_statement_feed_lines
  ) r
 WHERE f.id = r.id AND f.trace_code IS NULL;

UPDATE public.bank_statement_feed_lines SET excel_row_number = 1 WHERE excel_row_number = 0;

ALTER TABLE public.bank_statement_feed_lines
  ALTER COLUMN trace_code SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_feed_lines_trace_code
  ON public.bank_statement_feed_lines(trace_code);

ALTER TABLE public.bank_statement_feed_lines
  DROP CONSTRAINT IF EXISTS bank_statement_feed_lines_paired_transfer_fkey;
ALTER TABLE public.bank_statement_feed_lines
  ADD CONSTRAINT bank_statement_feed_lines_paired_transfer_fkey
  FOREIGN KEY (paired_transfer_feed_line_id)
  REFERENCES public.bank_statement_feed_lines(id)
  ON UPDATE CASCADE ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_feed_lines_paired_transfer
  ON public.bank_statement_feed_lines(paired_transfer_feed_line_id)
  WHERE paired_transfer_feed_line_id IS NOT NULL;

COMMENT ON COLUMN public.bank_statement_feed_lines.trace_code IS
  'Deterministic audit trace ref, e.g. STM-202611-FBN-0001-00042 (import seq, bank, Excel row). Printed on registers, reports and the Statement Trace drawer.';
COMMENT ON COLUMN public.bank_statement_feed_lines.balance_check_delta IS
  'actualRunningBalance - expectedRunningBalance (prior balance + credit - debit). Zero means the row reconciled to the previous line.';
COMMENT ON COLUMN public.bank_statement_feed_lines.excel_row_number IS
  'Exact 1-based row in the uploaded worksheet, so an auditor can open the original Excel and find the same line immediately.';

-- ---------------------------------------------------------------------------
--  4. BankFeedAllocation — line-level statement-to-GL bridge
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.bank_feed_allocations (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  feed_line_id       uuid NOT NULL,
  line_no            integer NOT NULL DEFAULT 1,
  account_id         uuid NOT NULL,
  division           public."BusinessDivision" NOT NULL DEFAULT 'CORPORATE_HQ',
  farm_site_id       uuid,
  tax_code_id        uuid,
  tax_amount_ngn     numeric(20,2) NOT NULL DEFAULT 0,
  supplier_id        uuid,
  customer_id        uuid,
  linked_entity_type character varying(60),
  linked_entity_id   uuid,
  amount_native      numeric(20,2) NOT NULL,
  fx_rate            numeric(18,4) NOT NULL DEFAULT 1,
  amount_ngn         numeric(20,2) NOT NULL,
  memo               character varying(255),
  journal_line_id    uuid,
  created_at         timestamptz(6) NOT NULL DEFAULT now(),

  CONSTRAINT bank_feed_allocations_feed_line_fkey
    FOREIGN KEY (feed_line_id) REFERENCES public.bank_statement_feed_lines(id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT bank_feed_allocations_account_fkey
    FOREIGN KEY (account_id) REFERENCES public.gl_accounts(id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT bank_feed_allocations_farm_site_fkey
    FOREIGN KEY (farm_site_id) REFERENCES public.farm_sites(id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT bank_feed_allocations_tax_code_fkey
    FOREIGN KEY (tax_code_id) REFERENCES public.tax_codes(id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT bank_feed_allocations_supplier_fkey
    FOREIGN KEY (supplier_id) REFERENCES public.suppliers(id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT bank_feed_allocations_customer_fkey
    FOREIGN KEY (customer_id) REFERENCES public.customers(id)
    ON UPDATE CASCADE ON DELETE RESTRICT,
  CONSTRAINT bank_feed_allocations_journal_line_fkey
    FOREIGN KEY (journal_line_id) REFERENCES public.journal_lines(id)
    ON UPDATE CASCADE ON DELETE SET NULL,

  -- Every allocation must be a positive amount at a positive rate; a zero leg
  -- is a data-entry mistake, not a split.
  CONSTRAINT chk_bank_feed_allocation_positive
    CHECK (amount_native > 0 AND fx_rate > 0 AND amount_ngn > 0),
  CONSTRAINT chk_bank_feed_allocation_line_no
    CHECK (line_no >= 1)
);

CREATE INDEX IF NOT EXISTS idx_bank_feed_allocations_feed_line
  ON public.bank_feed_allocations(feed_line_id, line_no);
CREATE INDEX IF NOT EXISTS idx_bank_feed_allocations_account
  ON public.bank_feed_allocations(account_id);
CREATE INDEX IF NOT EXISTS idx_bank_feed_allocations_journal_line
  ON public.bank_feed_allocations(journal_line_id);

COMMENT ON TABLE public.bank_feed_allocations IS
  'Line-level bridge from an uploaded bank statement row to the General Ledger and to any operational sub-ledger voucher it settled. A direct categorisation writes one row; an N-way split writes N; every row points at its JournalLine.';

-- ---------------------------------------------------------------------------
--  5. Provenance links on BankTransaction and JournalEntry
-- ---------------------------------------------------------------------------

ALTER TABLE public.bank_transactions
  ADD COLUMN IF NOT EXISTS statement_feed_line_id uuid;
ALTER TABLE public.bank_transactions
  DROP CONSTRAINT IF EXISTS bank_transactions_statement_feed_line_fkey;
ALTER TABLE public.bank_transactions
  ADD CONSTRAINT bank_transactions_statement_feed_line_fkey
  FOREIGN KEY (statement_feed_line_id)
  REFERENCES public.bank_statement_feed_lines(id)
  ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_bank_transactions_statement_feed_line
  ON public.bank_transactions(statement_feed_line_id);

ALTER TABLE public.journal_entries
  ADD COLUMN IF NOT EXISTS statement_feed_line_id uuid;
ALTER TABLE public.journal_entries
  DROP CONSTRAINT IF EXISTS journal_entries_statement_feed_line_fkey;
ALTER TABLE public.journal_entries
  ADD CONSTRAINT journal_entries_statement_feed_line_fkey
  FOREIGN KEY (statement_feed_line_id)
  REFERENCES public.bank_statement_feed_lines(id)
  ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_journal_entries_statement_feed_line
  ON public.journal_entries(statement_feed_line_id);

COMMENT ON COLUMN public.journal_entries.statement_feed_line_id IS
  'The uploaded bank statement row that produced this journal entry. NULL for non-cash entries. A cash entry with NULL here and no sub-ledger source is a book-only posting.';
COMMENT ON COLUMN public.bank_transactions.statement_feed_line_id IS
  'The uploaded bank statement row that cleared this bank transaction. NULL means the transaction exists in the book but has not appeared on any uploaded statement yet.';

-- ---------------------------------------------------------------------------
--  6. Database-layer invariants
-- ---------------------------------------------------------------------------

-- Debit XOR credit, matching the direction, and the line amount equal to the
-- populated side. Applied AFTER the backfill above so every existing row
-- satisfies it by construction.
ALTER TABLE public.bank_statement_feed_lines
  DROP CONSTRAINT IF EXISTS chk_bank_feed_line_debit_credit;
ALTER TABLE public.bank_statement_feed_lines
  ADD CONSTRAINT chk_bank_feed_line_debit_credit
  CHECK (
    (debit_amount > 0 AND credit_amount = 0 AND direction = 'OUTFLOW' AND amount = debit_amount)
    OR
    (credit_amount > 0 AND debit_amount = 0 AND direction = 'INFLOW' AND amount = credit_amount)
  );

-- The bridge rows must sum back to the line they belong to when the line is
-- CATEGORIZED through allocations. Enforced by the engine; recorded here as a
-- comment because the invariant spans two tables (a CHECK cannot reference
-- another table in PostgreSQL).
COMMENT ON CONSTRAINT chk_bank_feed_line_debit_credit ON public.bank_statement_feed_lines IS
  'A statement line carries exactly one of debit or credit, matching its direction, and amount must equal the populated side.';
