-- 0006 — Annotate the two voided Powder (PP) production rows with the evidence
--        that identifies them, so the owner can reinstate them from the
--        weighbridge tickets without re-investigating.
--
-- 0004 voided `daily_cleaning_logs` 166 and 170. This migration only rewrites
-- their notes; it moves no stock and changes no status.
--
-- What the archive actually shows:
--
--   log 170 / LOG-260721-941  PP  2026-07-21  raw = clean = 18,229,165
--     pairs with dispatch_sheet id 28 (Plck-Log-258-885), created two minutes
--     later, PP, customer Golden Alchemy, 3,211 bags, truck XA-123-KMC, whose
--     `tonnage` cell is also 18,229,165 and whose `quantity` cell is 3,211.
--     The first ETL already refused that tonnage as implausible and imported
--     the dispatch as 3,211 bags x 25 kg = 80,275 kg. A cleaning log has no
--     bags column, so the same corrupted number had no correction path and
--     entered the stock formulas at face value.
--
--   log 166 / LOG-260622-155  PP  2026-06-22  raw = clean = 80,000
--     the same corruption pattern (100% yield, no by-product, no bosse).
--
-- Because the true weights are not in the archive, the rows stay CANCELLED
-- rather than being re-guessed. Two candidate readings are recorded for the
-- owner: 18,229,165 g = 18,229.165 kg, or the dispatch's own 3,211-bag
-- quantity = 80,275 kg.

BEGIN;

UPDATE daily_cleaning_logs
SET notes = concat_ws(' ',
      notes,
      'Evidence: dispatch_sheet id 28 (Plck-Log-258-885), same product, created 2026-07-21 17:12,',
      '3,211 bags, truck XA-123-KMC, carries the same 18,229,165 in its tonnage cell; the dispatch was',
      'imported as 3,211 x 25 kg = 80,275 kg. Candidate readings for this log: 18,229.165 kg (if the',
      'legacy cell were grams) or 80,275 kg (if it is the dispatch weight). PP production is therefore',
      'under-recorded by at least 84,233 kg against the 102,275 kg already dispatched.')
WHERE log_ref = '170' AND notes LIKE '%VOIDED%' AND notes NOT LIKE '%Evidence:%';

UPDATE daily_cleaning_logs
SET notes = concat_ws(' ',
      notes,
      'Evidence: same corruption pattern as LOG-260721-941 — 80,000 kg raw and 80,000 kg clean with zero',
      'by-product and zero unseen loss, so 100% of the raw became product. No bags count survives on',
      '`daily_log_sheet`, so the true weight cannot be reconstructed from the archive.')
WHERE log_ref = '166' AND notes LIKE '%VOIDED%' AND notes NOT LIKE '%Evidence:%';

COMMIT;
