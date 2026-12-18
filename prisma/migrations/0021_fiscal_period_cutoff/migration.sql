-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0021_fiscal_period_cutoff
--  ---------------------------------------------------------------------------
--  FULL-LEDGER IAS 1 CUTOFF, ALL DIVISIONS.
--
--  Until now the period lock was a poultry-only table (`fiscal_period_locks`,
--  migration 0016) with an OPEN/CLOSED flag, and only five POULTRY_FARM tables
--  carried the `enforce_open_fiscal_period` trigger. Nothing stopped a
--  back-dated write into a closed month on `journal_entries`, on the
--  AGRO_EXPORT purchase/cleaning/dispatch tables or on the treasury tables.
--
--  This migration adds the real close register — `fiscal_periods`, one row per
--  calendar month, non-overlapping by EXCLUDE constraint — and attaches the
--  trigger to `journal_entries` and every dated operational/treasury table in
--  the AGRO_EXPORT and treasury families. The same trigger already sits on the
--  five poultry tables from 0016; because the function is replaced in place
--  they switch to the new authority automatically.
--
--  Lifecycle: OPEN -> SOFT_CLOSED -> HARD_LOCKED (forward only).
--    SOFT_CLOSED  routine writes refused; a DIRECTOR / CFO adjusting entry
--                 may post by setting `app.allow_soft_closed_override = 'true'`
--                 for the transaction (SET LOCAL), and the application records
--                 the override on the audit trail.
--    HARD_LOCKED  every write refused, override or not.
--
--  Additive only: new table, new enum, replaced function body (same signature
--  and same TG_ARGV contract), new triggers on existing tables. No existing
--  column, row or object is removed.
-- ============================================================================

-- ---------------------------------------------------------------------------
--  1. btree_gist — required by the non-overlap EXCLUDE constraint below
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- ---------------------------------------------------------------------------
--  2. The enum + the close register
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'FiscalPeriodStatus') THEN
    CREATE TYPE "FiscalPeriodStatus" AS ENUM ('OPEN', 'SOFT_CLOSED', 'HARD_LOCKED');
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.fiscal_periods (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_code       varchar(10) NOT NULL,
  name              varchar(80) NOT NULL,
  fiscal_year       integer     NOT NULL,
  start_date        date        NOT NULL,
  end_date          date        NOT NULL,
  status            "FiscalPeriodStatus" NOT NULL DEFAULT 'OPEN',
  soft_closed_by_id uuid,
  soft_closed_at    timestamptz(6),
  hard_locked_by_id uuid,
  hard_locked_at    timestamptz(6),
  closing_notes     text,
  version           integer     NOT NULL DEFAULT 1,
  CONSTRAINT chk_fiscal_period_bounds CHECK (end_date >= start_date),
  CONSTRAINT uq_fiscal_period_code   UNIQUE (period_code)
);

ALTER TABLE public.fiscal_periods
  DROP CONSTRAINT IF EXISTS fiscal_periods_soft_closed_by_id_fkey;
ALTER TABLE public.fiscal_periods
  ADD CONSTRAINT fiscal_periods_soft_closed_by_id_fkey
  FOREIGN KEY (soft_closed_by_id) REFERENCES public.users(id)
  ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE public.fiscal_periods
  DROP CONSTRAINT IF EXISTS fiscal_periods_hard_locked_by_id_fkey;
ALTER TABLE public.fiscal_periods
  ADD CONSTRAINT fiscal_periods_hard_locked_by_id_fkey
  FOREIGN KEY (hard_locked_by_id) REFERENCES public.users(id)
  ON UPDATE CASCADE ON DELETE SET NULL;

-- NON-OVERLAP: two fiscal periods may not cover the same day. `daterange` with
-- an inclusive upper bound ('[]') so a single-day period is valid and adjacent
-- months (…-01..-31, next -01..) do not touch.
ALTER TABLE public.fiscal_periods
  DROP CONSTRAINT IF EXISTS excl_fiscal_periods_no_overlap;
ALTER TABLE public.fiscal_periods
  ADD CONSTRAINT excl_fiscal_periods_no_overlap
  EXCLUDE USING gist (daterange(start_date, end_date, '[]') WITH &&);

CREATE INDEX IF NOT EXISTS fiscal_periods_year_start_idx
  ON public.fiscal_periods (fiscal_year, start_date);
CREATE INDEX IF NOT EXISTS fiscal_periods_status_start_idx
  ON public.fiscal_periods (status, start_date);

COMMENT ON TABLE public.fiscal_periods IS
  'The close register for the whole ledger (all divisions). One row per calendar month, non-overlapping. Read by the enforce_open_fiscal_period trigger attached to journal_entries and the operational/treasury dated tables.';
COMMENT ON COLUMN public.fiscal_periods.status IS
  'OPEN: writable. SOFT_CLOSED: writable only with SET LOCAL app.allow_soft_closed_override = true (DIRECTOR/CFO adjusting entries). HARD_LOCKED: never writable.';

-- ---------------------------------------------------------------------------
--  3. Seed monthly periods — historical + current, all OPEN
-- ---------------------------------------------------------------------------
--  Covers the earliest legacy movement (a Dec-2024 supplier advance) through
--  two years ahead, so a legitimate current posting always has a period and a
--  write outside the calendar fails loudly rather than slipping through.
INSERT INTO public.fiscal_periods (id, period_code, name, fiscal_year, start_date, end_date, status, version)
SELECT
  gen_random_uuid(),
  to_char(m, 'YYYY-MM'),
  to_char(m, 'FMMonth YYYY'),
  EXTRACT(YEAR FROM m)::int,
  m::date,
  (m + INTERVAL '1 month - 1 day')::date,
  'OPEN',
  1
FROM generate_series('2023-01-01'::date, '2028-12-01'::date, INTERVAL '1 month') AS m
ON CONFLICT (period_code) DO NOTHING;

-- ---------------------------------------------------------------------------
--  4. The trigger function — now reads `fiscal_periods`
-- ---------------------------------------------------------------------------
--  Same signature and TG_ARGV contract as migration 0016:
--    TG_ARGV[0] = the column holding the posting date
--    TG_ARGV[1] = division label (kept for the existing poultry triggers; the
--                 close register is ledger-wide, so it is not consulted)
CREATE OR REPLACE FUNCTION public.enforce_open_fiscal_period()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_date     date;
  v_period   record;
  v_override text;
BEGIN
  v_date := (to_jsonb(NEW) ->> TG_ARGV[0])::date;
  IF v_date IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT period_code, status, start_date, end_date
    INTO v_period
    FROM public.fiscal_periods
   WHERE v_date BETWEEN start_date AND end_date
   LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'FISCAL_PERIOD_NOT_OPEN: no fiscal period is open for % dated %; open the period before posting',
      TG_TABLE_NAME, v_date
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_period.status = 'HARD_LOCKED' THEN
    RAISE EXCEPTION 'FISCAL_PERIOD_LOCKED: fiscal period % (% to %) is HARD_LOCKED; % dated % cannot be written',
      v_period.period_code, v_period.start_date, v_period.end_date, TG_TABLE_NAME, v_date
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_period.status = 'SOFT_CLOSED' THEN
    v_override := current_setting('app.allow_soft_closed_override', true);
    IF v_override IS DISTINCT FROM 'true' THEN
      RAISE EXCEPTION 'FISCAL_PERIOD_LOCKED: fiscal period % (% to %) is SOFT_CLOSED; % dated % needs a DIRECTOR or CFO adjusting override',
        v_period.period_code, v_period.start_date, v_period.end_date, TG_TABLE_NAME, v_date
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
--  5. Attach the trigger — journal_entries + the dated operational tables
-- ---------------------------------------------------------------------------
--  ledger: journal_entries
DROP TRIGGER IF EXISTS trg_journal_entries_open_period ON public.journal_entries;
CREATE TRIGGER trg_journal_entries_open_period
  BEFORE INSERT OR UPDATE ON public.journal_entries
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('entry_date', 'ANY');

--  AGRO_EXPORT operational
DROP TRIGGER IF EXISTS trg_stock_purchases_open_period ON public.stock_purchases;
CREATE TRIGGER trg_stock_purchases_open_period
  BEFORE INSERT OR UPDATE ON public.stock_purchases
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('purchase_date', 'ANY');

DROP TRIGGER IF EXISTS trg_daily_cleaning_logs_open_period ON public.daily_cleaning_logs;
CREATE TRIGGER trg_daily_cleaning_logs_open_period
  BEFORE INSERT OR UPDATE ON public.daily_cleaning_logs
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('production_date', 'ANY');

DROP TRIGGER IF EXISTS trg_clean_product_transfers_open_period ON public.clean_product_transfers;
CREATE TRIGGER trg_clean_product_transfers_open_period
  BEFORE INSERT OR UPDATE ON public.clean_product_transfers
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('transfer_date', 'ANY');

DROP TRIGGER IF EXISTS trg_stock_reconciliations_open_period ON public.stock_reconciliations;
CREATE TRIGGER trg_stock_reconciliations_open_period
  BEFORE INSERT OR UPDATE ON public.stock_reconciliations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('count_date', 'ANY');

DROP TRIGGER IF EXISTS trg_purchase_orders_open_period ON public.purchase_orders;
CREATE TRIGGER trg_purchase_orders_open_period
  BEFORE INSERT OR UPDATE ON public.purchase_orders
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('po_date', 'ANY');

DROP TRIGGER IF EXISTS trg_customer_payments_open_period ON public.customer_payments;
CREATE TRIGGER trg_customer_payments_open_period
  BEFORE INSERT OR UPDATE ON public.customer_payments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('receipt_date', 'ANY');

DROP TRIGGER IF EXISTS trg_dispatches_open_period ON public.dispatches;
CREATE TRIGGER trg_dispatches_open_period
  BEFORE INSERT OR UPDATE ON public.dispatches
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('dispatch_date', 'ANY');

DROP TRIGGER IF EXISTS trg_waste_sales_open_period ON public.waste_sales;
CREATE TRIGGER trg_waste_sales_open_period
  BEFORE INSERT OR UPDATE ON public.waste_sales
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('sale_date', 'ANY');

DROP TRIGGER IF EXISTS trg_supplier_advances_open_period ON public.supplier_advances;
CREATE TRIGGER trg_supplier_advances_open_period
  BEFORE INSERT OR UPDATE ON public.supplier_advances
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('transaction_date', 'ANY');

DROP TRIGGER IF EXISTS trg_expenses_open_period ON public.expenses;
CREATE TRIGGER trg_expenses_open_period
  BEFORE INSERT OR UPDATE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('expense_date', 'ANY');

--  treasury
DROP TRIGGER IF EXISTS trg_payable_settlements_open_period ON public.payable_settlements;
CREATE TRIGGER trg_payable_settlements_open_period
  BEFORE INSERT OR UPDATE ON public.payable_settlements
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('settlement_date', 'ANY');

DROP TRIGGER IF EXISTS trg_bank_closing_balances_open_period ON public.bank_closing_balances;
CREATE TRIGGER trg_bank_closing_balances_open_period
  BEFORE INSERT OR UPDATE ON public.bank_closing_balances
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('week_ending', 'ANY');

DROP TRIGGER IF EXISTS trg_imprest_transactions_open_period ON public.imprest_transactions;
CREATE TRIGGER trg_imprest_transactions_open_period
  BEFORE INSERT OR UPDATE ON public.imprest_transactions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('transaction_date', 'ANY');

-- ---------------------------------------------------------------------------
--  6. Privilege lockdown — match 0008 / 0016 on the new table
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.fiscal_periods FROM anon, authenticated;
ALTER TABLE public.fiscal_periods ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------
--  7. NOTE on the legacy poultry lock table
-- ---------------------------------------------------------------------------
--  `fiscal_period_locks` is left in place, empty and unused, so nothing that
--  referenced it breaks. `fiscal_periods` is now the single authority the
--  trigger reads.
