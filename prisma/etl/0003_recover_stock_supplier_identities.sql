-- 0003_recover_stock_supplier_identities.sql
--
-- Companion to 0002. The remaining 17 auto-registered orphan suppliers are the
-- counterparties of the migrated `stock_purchases` rows. `stock_sheet` carries
-- both `supplier_id` and `supplier_name`, but the importer put the code in the
-- name slot here too, so those suppliers show up as `Plck-Spl-8086-1296`
-- instead of "Lawan Babaldu".
--
-- Each of the 17 maps to exactly one legacy code, so the rename is unambiguous.
-- Some recovered "names" are really ledger categories ("Recociliation", "DR");
-- they are reproduced verbatim rather than guessed at, and are listed in the
-- audit report for human review.
--
-- `stock_purchases.stock_ref` holds the legacy `stock_sheet.id`.
-- Idempotent and transactional.

BEGIN;

WITH identity AS (
  SELECT s.id                            AS supplier_id,
         min(btrim(x.supplier_name))     AS real_name,
         min(btrim(x.supplier_id))       AS real_code
    FROM suppliers s
    JOIN stock_purchases p ON p.supplier_id = s.id
    JOIN legacy_mysql_archive.stock_sheet x ON x.id::text = p.stock_ref
   WHERE s.legacy_supplier_code LIKE 'Plck-Spl-ORPH-%'
     AND x.supplier_name IS NOT NULL
     AND btrim(x.supplier_name) <> ''
     AND x.supplier_id IS NOT NULL
     AND btrim(x.supplier_id) <> ''
   GROUP BY s.id
  HAVING count(DISTINCT btrim(x.supplier_id)) = 1
)
UPDATE suppliers s
   SET name                 = i.real_name,
       legacy_supplier_code = i.real_code,
       notes                = 'Name and code recovered from legacy stock_sheet (the ETL had stored the code in the name field).',
       updated_at           = now()
  FROM identity i
 WHERE s.id = i.supplier_id
   -- never shadow an existing master-sheet supplier code
   AND NOT EXISTS (
         SELECT 1 FROM suppliers o
          WHERE o.id <> s.id AND o.legacy_supplier_code = i.real_code
       );

COMMIT;
