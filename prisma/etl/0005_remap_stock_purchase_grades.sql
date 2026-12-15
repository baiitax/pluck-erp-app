-- 0005 — Re-grade the imported stock purchases.
--
-- The first import booked ALL 139 stock_sheet rows to GR-II (634,288 kg). The
-- source sheet records three grades:
--     GR-I            74 rows  322,449 kg
--     GR-II           47 rows  284,715 kg
--     GR-II Special   20 rows   32,474 kg
--
-- Cause: `resolveProduct` was called with the product *code* in both argument
-- slots, so the name slot held "Plck-Prd-0001" (no grade token). Every lookup
-- missed and the code fell through to `mapProductGrade`, which answers GR_II
-- for anything it does not recognise. So an unmapped code became GR-II instead
-- of a rejection.
--
-- Effect: GR-II appeared to hold +354,588 kg while GR-I / PP / GR-II Special
-- showed -322,449 / -18,042 / -32,474 kg. Per-grade quantities, the by-product
-- matrix, yield-by-grade and the per-product valuation were all wrong even
-- though the *total* raw balance (-18,377 kg) was right.
--
-- This migration re-points each purchase at the grade the source recorded.
-- Idempotent: rows already on the correct product are not touched.

BEGIN;

CREATE TEMP TABLE _regrade AS
SELECT sp.id                       AS purchase_id,
       sp.stock_ref                AS stock_ref,
       src.grade                   AS want_grade,
       p.legacy_code               AS have_grade
FROM stock_purchases sp
JOIN products p ON p.id = sp.product_id
JOIN (
  SELECT s.id::text AS ref,
         CASE
           WHEN lower(btrim(s.product_name)) LIKE 'gr-i%special%' THEN 'Plck-Prd-0004'
           WHEN lower(btrim(s.product_name)) LIKE 'gr-ii%special%' THEN 'Plck-Prd-0004'
           WHEN lower(btrim(s.product_name)) LIKE 'gr-ii%'         THEN 'Plck-Prd-0002'
           WHEN lower(btrim(s.product_name)) LIKE 'gr-i%'          THEN 'Plck-Prd-0001'
           ELSE NULL
         END AS grade
  FROM legacy_mysql_archive.stock_sheet s
) src ON src.ref = sp.stock_ref
WHERE src.grade IS NOT NULL
  AND src.grade <> p.legacy_code;

-- Only re-grade rows whose source grade resolves to a product that exists.
DELETE FROM _regrade r
WHERE NOT EXISTS (SELECT 1 FROM products p2 WHERE p2.legacy_code = r.want_grade);

\echo '--- rows to re-grade, by target grade ---'
SELECT want_grade, count(*) AS rows, sum(sp.qty_kg) AS kg
FROM _regrade r JOIN stock_purchases sp ON sp.id = r.purchase_id
GROUP BY want_grade ORDER BY want_grade;

UPDATE stock_purchases sp
SET product_id = p.id,
    updated_at = now()
FROM _regrade r
JOIN products p ON p.legacy_code = r.want_grade
WHERE sp.id = r.purchase_id;

-- Audit note on the moved rows so the change is traceable in the record itself.
UPDATE stock_purchases sp
SET notes = concat_ws(' | ', NULLIF(sp.notes, ''),
      'Grade corrected from source stock_sheet.product_name (etl 0005): was ' || r.have_grade)
FROM _regrade r
WHERE sp.id = r.purchase_id
  AND (sp.notes IS NULL OR sp.notes NOT LIKE '%etl 0005%');

DROP TABLE _regrade;

COMMIT;
