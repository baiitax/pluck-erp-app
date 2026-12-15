-- 0009 — Clear every Powder (PP) transaction.
--
-- PP carries three live records and no purchases:
--
--   daily_cleaning_logs 171  2026-09-01  18,042 kg raw -> 18,042 kg clean  APPROVED
--   dispatches Plck-Log-714-458  2026-06-10  22,000 kg  IN_TRANSIT
--   dispatches Plck-Log-258-885  2026-07-21  80,275 kg  IN_TRANSIT
--
-- The two other PP logs (166, 170) were voided in 0004 as corrupt, so this
-- leaves the PP product with no live movement in either direction.
--
-- CLEARED, NOT DELETED. Deleting production rows destroys the only record that
-- the gum was ever processed or shipped; CANCELLED removes them from every
-- calculation (the inventory engine and the movement extract both exclude
-- CANCELLED rows) while keeping the trail and the reversal reason.
--
-- Effect on the PP balances:
--   raw    0 bought  - 18,042 used        = -18,042  ->  0
--   clean  18,042 generated - 102,275 dispatched = -84,233  ->  0
--
-- Idempotent: already-cancelled rows are skipped.

BEGIN;

-- 1. The one approved PP cleaning log.
UPDATE daily_cleaning_logs
SET status = 'CANCELLED',
    notes = concat_ws(' ',
      NULLIF(notes, ''),
      '[CLEARED 2026-12-15] Powder transactions cleared on the owner''s instruction.',
      'This was the last approved PP log (18,042 kg raw -> 18,042 kg clean, 2026-09-01).',
      'Cancelled rather than deleted so the reversal stays on the record; re-enter it if the run',
      'actually happened.'),
    updated_at = now()
WHERE product_id = (SELECT id FROM products WHERE legacy_code = 'Plck-Prd-0003')
  AND status = 'APPROVED';

-- 2. Both PP dispatches.
UPDATE dispatches
SET status = 'CANCELLED',
    notes = concat_ws(' ',
      NULLIF(notes, ''),
      '[CLEARED 2026-12-15] Powder transactions cleared on the owner''s instruction.',
      'Cancelled rather than deleted; the container/waybill detail is preserved above.'),
    updated_at = now()
WHERE product_id = (SELECT id FROM products WHERE legacy_code = 'Plck-Prd-0003')
  AND status <> 'CANCELLED';

-- 3. Audit rows — one per cleared document, written as the acting director.
INSERT INTO audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
SELECT gen_random_uuid(), v.actor_id, 'DIRECTOR', v.entity_type, v.entity_id, 'CANCEL',
       jsonb_build_object('status', v.was), 
       jsonb_build_object('status', 'CANCELLED', 'reason', 'PP transactions cleared (etl 0009)', 'reference', v.ref),
       now()
FROM (
  SELECT 'f24aaffa-ffef-4db2-8f6c-d994372dd106'::uuid AS actor_id, 'DAILY_CLEANING_LOG' AS entity_type,
         l.id::text AS entity_id, l.log_ref AS ref, 'APPROVED' AS was
  FROM daily_cleaning_logs l
  WHERE l.product_id = (SELECT id FROM products WHERE legacy_code = 'Plck-Prd-0003')
    AND l.status = 'CANCELLED'
    AND l.notes LIKE '%[CLEARED 2026-12-15]%'
  UNION ALL
  SELECT 'f24aaffa-ffef-4db2-8f6c-d994372dd106'::uuid, 'DISPATCH', d.id::text, d.tracking_ref, 'IN_TRANSIT'
  FROM dispatches d
  WHERE d.product_id = (SELECT id FROM products WHERE legacy_code = 'Plck-Prd-0003')
    AND d.status = 'CANCELLED'
    AND d.notes LIKE '%[CLEARED 2026-12-15]%'
) v
WHERE NOT EXISTS (
  SELECT 1 FROM audit_logs a
  WHERE a.entity_type = v.entity_type AND a.entity_id = v.entity_id
    AND a.action = 'CANCEL' AND a.after_json->>'reason' = 'PP transactions cleared (etl 0009)'
);

\echo '--- PP after clearing ---'
SELECT l.status, count(*) AS logs, COALESCE(SUM(l.raw_used_kg) FILTER (WHERE l.status = 'APPROVED'), 0) AS approved_raw_kg
FROM daily_cleaning_logs l
WHERE l.product_id = (SELECT id FROM products WHERE legacy_code = 'Plck-Prd-0003')
GROUP BY l.status;

SELECT d.status, count(*) AS dispatches, COALESCE(SUM(d.qty_kg) FILTER (WHERE d.status <> 'CANCELLED'), 0) AS live_kg
FROM dispatches d
WHERE d.product_id = (SELECT id FROM products WHERE legacy_code = 'Plck-Prd-0003')
GROUP BY d.status;

COMMIT;
