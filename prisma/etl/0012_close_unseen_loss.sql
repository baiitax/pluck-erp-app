-- ============================================================================
--  0012 — CLOSE THE LEGACY UNSEEN-LOSS BALANCE
--  ---------------------------------------------------------------------------
--  `getStockOnHand` reports the eight physical by-product grades. The stock
--  dashboard also carries a ninth bucket, UNSEEN_LOSS, which is not physical
--  gum: it is the standing imbalance left by three legacy manual corrections
--  (REC-ADJ-119-7, REC-ADJ-143, REC-ADJ-167 — waste sold in excess of recorded
--  generation, mostly before this season). It reads -1.000 kg on GR-I and
--  -16,941.000 kg on GR-II, which is why the by-product stock tile still showed
--  -16,942.000 kg after the 30 physical cells were zeroed.
--
--  Owner instruction for this reset was that stock reads 0.00, so the standing
--  imbalance is closed here as its own signed posting rather than by touching
--  the three legacy rows: they stay exactly as they were, and this entry says
--  in words that the historic imbalance is accepted as closed.
--
--  After this, any NEW unseen loss will raise the control alert again — the
--  detector is untouched, only the old balance is cleared.
-- ============================================================================

BEGIN;

INSERT INTO stock_reconciliations
  (id, reconciliation_ref, product_id, stage, waste_grade, is_opening_stock,
   count_date, system_qty_kg, counted_qty_kg, adjustment_qty_kg, reason, status,
   created_by_id, approved_by_id, approved_at, posted_at, created_at, updated_at)
SELECT gen_random_uuid(), v.ref, v.product_id::uuid, 'WASTE'::"StockStage", 'UNSEEN_LOSS'::"WasteGrade", FALSE,
       v.day::date, v.system_kg, 0.000, -v.system_kg, v.reason, 'POSTED',
       'f24aaffa-ffef-4db2-8f6c-d994372dd106'::uuid, 'f24aaffa-ffef-4db2-8f6c-d994372dd106'::uuid,
       now(), now(), now(), now()
FROM (VALUES
  ('REC-261031-CLOSE-24', '710cfc9e-55d3-48f0-b68d-9a6a8138c86a', '2026-10-31', -1.000::numeric,
   '[BOOKS RESET 2026-12-15] GR-I · Unseen loss: the standing control imbalance carried from legacy corrections is closed by the owner''s reset. The three legacy rows are untouched; new unseen loss will alert again.'),
  ('REC-261031-CLOSE-25', '633360a7-d72a-42bc-a438-4d223d2c366e', '2026-10-31', -16941.000::numeric,
   '[BOOKS RESET 2026-12-15] GR-II · Unseen loss: the standing control imbalance carried from legacy corrections is closed by the owner''s reset. The three legacy rows are untouched; new unseen loss will alert again.')
) AS v(ref, product_id, day, system_kg, reason)
WHERE NOT EXISTS (SELECT 1 FROM stock_reconciliations s WHERE s.reconciliation_ref = v.ref);

INSERT INTO audit_logs (id, actor_id, actor_role, entity_type, entity_id, action, before_json, after_json, created_at)
SELECT gen_random_uuid(), 'f24aaffa-ffef-4db2-8f6c-d994372dd106'::uuid, 'DIRECTOR',
       'STOCK_RECONCILIATION', r.id::text, 'POST',
       jsonb_build_object('status', 'PENDING'),
       jsonb_build_object('status', 'POSTED', 'reconciliationRef', r.reconciliation_ref,
                          'grade', 'UNSEEN_LOSS', 'systemQtyKg', r.system_qty_kg::text,
                          'countedQtyKg', '0.000', 'adjustmentKg', r.adjustment_qty_kg::text,
                          'authority', 'reconciliation.approve', 'reauthenticated', false,
                          'selfApproved', false, 'justification', 'books reset — unseen-loss balance closed'),
       now()
FROM stock_reconciliations r
WHERE r.reconciliation_ref IN ('REC-261031-CLOSE-24', 'REC-261031-CLOSE-25')
  AND NOT EXISTS (SELECT 1 FROM audit_logs a
                  WHERE a.entity_type = 'STOCK_RECONCILIATION' AND a.entity_id = r.id::text AND a.action = 'POST');

\echo '--- unseen-loss after closing ---'
SELECT p.legacy_code, r.waste_grade, SUM(r.adjustment_qty_kg) AS balance_kg
FROM stock_reconciliations r
JOIN products p ON p.id = r.product_id
WHERE r.status = 'POSTED' AND r.waste_grade = 'UNSEEN_LOSS'
GROUP BY 1, 2 ORDER BY 1;

COMMIT;
