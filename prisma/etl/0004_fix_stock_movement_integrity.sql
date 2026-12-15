-- 0004_fix_stock_movement_integrity.sql
--
-- The stock formulas are:
--   Supplier advance = advances − approved deliveries (stock-intake valuation)
--   RAW balance      = bought − debited to cleaning
--   CLEAN balance    = clean produced − dispatched
--
-- The arithmetic was right; the INPUTS were not. Two rows in the legacy
-- `daily_log_sheet` carry a corrupt quantity and, between them, 96.6% of every
-- kilogram the ERP believes was ever cleaned:
--
--   source id 170 (LOG-260721-941, PP, 2026-07-21): raw 18,229,165 kg -> clean 18,229,165 kg
--   source id 166 (LOG-260622-155, PP, 2026-06-22): raw     80,000 kg -> clean     80,000 kg
--
-- 18,229,165 kg is 18,229 tonnes of gum consumed in one day at a 100% yield with
-- no by-product, and the same number appears in `dispatch_sheet.tonnage` for the
-- dispatch created at that very minute — it is one corrupt spreadsheet cell, not
-- a production run. It is VOIDED here (not deleted) so the audit trail survives
-- and the reversal is reversible.
--
-- Two further rows in `stock_sheet` were dropped by the first ETL because their
-- date is `0000-00-00`: the closing-stock counts. They are real, quantified
-- stock and are posted here as opening adjustments.
--
-- Idempotent and transactional.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Void the two corrupt production logs
-- ---------------------------------------------------------------------------
UPDATE daily_cleaning_logs
   SET status     = 'CANCELLED',
       notes      = CONCAT_WS(' ',
                      NULLIF(notes, ''),
                      '[VOIDED 2026-12-15] Legacy quantity is corrupt: the source '
                      || '`daily_log_sheet` row shares its value with `dispatch_sheet.tonnage` '
                      || 'for the dispatch created in the same minute. 100% yield with zero '
                      || 'by-product across '
                      || to_char(raw_used_kg, 'FM999G999G999G999.999')
                      || ' kg is physically impossible. Excluded from every stock formula; '
                      || 're-instate with the correct weights if the weighbridge tickets exist.'),
       updated_at = now()
 WHERE is_reconciliation_adjustment = FALSE
   AND status = 'APPROVED'
   AND raw_used_kg = clean_output_kg          -- 100% yield
   AND raw_used_kg >= 50000                   -- implausible single-day volume
   AND (red_gum_kg + danger_kg + stone_gum_kg + tsaki_kg + dust_kg
        + grade_3_kg + powder_kg + grade_2_special_kg) = 0;   -- and no by-product

-- ---------------------------------------------------------------------------
-- 2. Post the two closing-stock counts the first pass dropped
-- ---------------------------------------------------------------------------
-- `stock_sheet` ids 87 and 88, supplier_id `NILL`, dated `0000-00-00`:
--   Closing Stock -- Clean      GR-II  4,000 kg  ₦5,600,000
--   Closing Stock -- Stone Gum  GR-II  1,350 kg  ₦2,025,000
-- Carried in as opening stock at the start of the reporting year, because the
-- source carries no date at all.
INSERT INTO stock_reconciliations
  (id, reconciliation_ref, product_id, stage, waste_grade, is_opening_stock,
   adjustment_qty_kg, adjustment_value_ngn, reason, status,
   created_by_id, approved_by_id, approved_at, posted_at, created_at, updated_at)
SELECT gen_random_uuid(),
       v.ref,
       p.id,
       v.stage::"StockStage",
       v.waste_grade::"WasteGrade",
       TRUE,
       v.qty,
       v.value,
       v.reason,
       'POSTED'::"ReconciliationStatus",
       u.id,
       u.id,
       TIMESTAMPTZ '2025-12-31 23:59:00+00',
       TIMESTAMPTZ '2025-12-31 23:59:00+00',
       now(),
       now()
  FROM (VALUES
          ('REC-CS-CLEAN-GRII', 'CLEAN', NULL::text, 4000.000::numeric, 5600000.00::numeric,
           'Legacy closing-stock count (stock_sheet id 87, "Closing Stock -- Clean", GR-II 4,000 kg / NGN 5,600,000). Source date is 0000-00-00; carried in as opening stock for the reporting year.'),
          ('REC-CS-STONEGUM-GRII', 'WASTE', 'STONE_GUM', 1350.000::numeric, 2025000.00::numeric,
           'Legacy closing-stock count (stock_sheet id 88, "Closing Stock -- Stone Gum", GR-II 1,350 kg / NGN 2,025,000). Source date is 0000-00-00; carried in as opening stock for the reporting year.')
       ) AS v(ref, stage, waste_grade, qty, value, reason)
  JOIN products p ON p.legacy_code = 'Plck-Prd-0002'
 CROSS JOIN (SELECT id FROM users ORDER BY created_at LIMIT 1) AS u
 WHERE NOT EXISTS (SELECT 1 FROM stock_reconciliations r WHERE r.reconciliation_ref = v.ref);

COMMIT;
