-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0023_accounting_reconciliation_cutoff
--  ---------------------------------------------------------------------------
--  Completes the IAS 1 cutoff coverage for migration 0022: one more dated
--  accounting table — `bank_reconciliations`, dated by its `statement_end_date`
--  — now carries the `enforce_open_fiscal_period` trigger like every other new
--  accounting table.
--
--  Additive only: one trigger on a table created by 0022. No column, row or
--  object is removed. The trigger function is the one from 0021, so no override
--  path is introduced here — a reconciliation must land in an OPEN period.
-- ============================================================================

DROP TRIGGER IF EXISTS trg_bank_reconciliations_open_period ON public.bank_reconciliations;
CREATE TRIGGER trg_bank_reconciliations_open_period
  BEFORE INSERT OR UPDATE ON public.bank_reconciliations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_open_fiscal_period('statement_end_date', 'ANY');
