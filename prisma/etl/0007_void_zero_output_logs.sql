-- 0007 — Clear the zero-output production logs, on the owner's instruction.
--
-- These four rows debit raw gum but produce nothing: no clean product, no
-- by-product, no unseen loss recorded. They are not plausible cleaning runs, and
-- they were the last thing left over from the import that was waiting for a
-- human decision (see addendum, section 4.1).
--
--   legacy id  daily_log_id        grade            date        raw kg    clean
--   118        LOG-260105-469      GR-II            2025-09-30   6,238.00      0
--   119        LOG-260105-780      GR-II            2025-08-31       0.00      0
--   164        LOG-260504-416      GR-I             2026-02-24   1,852.30      0
--   169        LOG-260721-643      GR-II Special    2026-07-21     674.00      0
--
--                                                              8,764.30 kg
--
-- 119 never entered PostgreSQL: the importer skips a row whose raw and clean are
-- both zero, so there is nothing to clear here beyond noting it. The archive row
-- stays untouched on purpose — `legacy_mysql_archive` is evidence, not bookkeeping.
--
-- The three live rows are VOIDED rather than DELETEd. Both give identical
-- numbers, but a cancelled row keeps the trace back to the source id and lets the
-- run be reinstated from the weighbridge tickets if the gum really was cleaned.
-- Nothing is lost by keeping it; something is lost by dropping it.

BEGIN;

UPDATE daily_cleaning_logs l
SET status     = 'CANCELLED',
    notes      = concat_ws(' ',
                   NULLIF(l.notes, ''),
                   '[CLEARED 2026-12-15] Zero clean output: this row debits raw gum and records no',
                   'product, no by-product and no unseen loss, so it cannot be a real cleaning run.',
                   'Cleared on the owner''s instruction (legacy ref ' ||
                   CASE l.log_ref
                     WHEN '118' THEN 'LOG-260105-469'
                     WHEN '164' THEN 'LOG-260504-416'
                     WHEN '169' THEN 'LOG-260721-643'
                   END || ').',
                   'Excluded from every stock formula. Re-enter as a new log with the correct weights if',
                   'the run did happen.'),
    updated_at = now()
WHERE l.log_ref IN ('118', '164', '169')
  AND l.status <> 'CANCELLED';

\echo '--- voided ---'
SELECT log_ref, product_id, production_date, raw_used_kg, clean_output_kg, status
FROM daily_cleaning_logs WHERE log_ref IN ('118', '164', '169') ORDER BY log_ref;

COMMIT;
