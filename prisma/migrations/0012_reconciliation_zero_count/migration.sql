-- ============================================================================
--  0012 — allow a reconciliation that moves nothing
--  ---------------------------------------------------------------------------
--  The inventory ledger is a season ledger: it opens at 0.00 kg on 1 November
--  and counts only season-dated purchases and cleaning. When a store check
--  finds the cell already agrees with the books, the count is still a real
--  record — "counted 0.000 kg, book 0.000 kg, no adjustment" — and it must be
--  able to exist. The old constraint forced every count to carry a non-zero
--  movement, which is only true on the pre-season carry-forward basis.
--
--  Replacement rule: the adjustment may be zero ONLY when the system quantity
--  and the counted quantity agree (including both being zero). Any other
--  count must still state a movement.
-- ============================================================================

ALTER TABLE public.stock_reconciliations
  DROP CONSTRAINT IF EXISTS chk_reconciliations_nonzero;

ALTER TABLE public.stock_reconciliations
  ADD CONSTRAINT chk_reconciliations_nonzero
  CHECK (
    adjustment_qty_kg <> 0
    OR (system_qty_kg IS NOT NULL AND counted_qty_kg IS NOT NULL AND system_qty_kg = counted_qty_kg)
  );
