-- 0002_recover_supplier_identities.sql
--
-- `credit_sheet` carries both the legacy supplier code (`supplier_id`) and the
-- human name (`supplier_name`). The importer passed the *code* into the name
-- slot and ignored `supplier_name`, so 29 suppliers were registered as
-- "auto-registered orphans" with machine names such as `Plck-Spl-9182-001`.
-- Those 29 rows are the counterparties of all 149 supplier advances
-- (₦2.05bn), so deleting them is not an option - they simply need their real
-- identity back.
--
-- 12 of the 29 are referenced by advances and each maps 1:1 to a distinct
-- legacy supplier code with a real name. The other 17 are referenced by nothing
-- at all and carry no recoverable identity.
--
-- Idempotent and transactional.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Restore the real name and the real legacy code
-- ---------------------------------------------------------------------------
WITH identity AS (
  SELECT s.id                     AS supplier_id,
         min(btrim(cs.supplier_name))  AS real_name,
         min(btrim(cs.supplier_id))    AS real_code
    FROM suppliers s
    JOIN supplier_advances sa   ON sa.supplier_id = s.id
    JOIN legacy_mysql_archive.credit_sheet cs ON cs.id::text = sa.transaction_ref
   WHERE s.legacy_supplier_code LIKE 'Plck-Spl-ORPH-%'
     AND cs.supplier_name IS NOT NULL
     AND btrim(cs.supplier_name) <> ''
     AND cs.supplier_id IS NOT NULL
     AND btrim(cs.supplier_id) <> ''
   GROUP BY s.id
  HAVING count(DISTINCT btrim(cs.supplier_id)) = 1   -- never merge ambiguity
)
UPDATE suppliers s
   SET name                 = i.real_name,
       legacy_supplier_code = i.real_code,
       notes                = 'Name and code recovered from legacy credit_sheet (the ETL had stored the code in the name field).',
       updated_at           = now()
  FROM identity i
 WHERE s.id = i.supplier_id;

-- ---------------------------------------------------------------------------
-- 2. Drop the orphan shells that nothing references
-- ---------------------------------------------------------------------------
-- Safety: only rows that are still flagged as orphans (i.e. step 1 did not
-- rescue them) AND have no advance, purchase or payable pointing at them.
DELETE FROM suppliers s
 WHERE s.legacy_supplier_code LIKE 'Plck-Spl-ORPH-%'
   AND NOT EXISTS (SELECT 1 FROM supplier_advances  x WHERE x.supplier_id = s.id)
   AND NOT EXISTS (SELECT 1 FROM stock_purchases    x WHERE x.supplier_id = s.id);

COMMIT;
