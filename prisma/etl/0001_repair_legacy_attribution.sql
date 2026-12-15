-- 0001_repair_legacy_attribution.sql
--
-- Repairs data defects introduced by the first pass of the MySQL -> Postgres
-- ETL. Every statement is idempotent and every change is traceable to a legacy
-- source column; nothing here invents a value that the source does not carry.
--
-- Defects addressed
--   1. expenses.description  : 'Legacy expense <id>' placeholders. The legacy
--                              column is `general_expenses.expense_name` and
--                              the ETL never looked at it.
--   2. expenses.bank_account_id : `general_expenses` and `logistics_expenses`
--                              have no bank column, so ensureBank() fell back to
--                              a bank sorted by `currency desc` and booked all
--                              2,297 rows onto the USD ZENITH account.
--   3. supplier_advances.bank_account_id : same fallback, `credit_sheet` has no
--                              bank column. 149 rows on the USD account.
--   4. products.legacy_code  : held the numeric surrogate id (1..4) instead of
--                              the business code (`Plck-Prd-000N`) that every
--                              other legacy table references, which silently
--                              breaks every product join in later migrations.
--   5. purchase_orders.receiving_bank_id : never mapped, although the source
--                              carries `bank_id_fk` (and a free-text bank_name).
--
-- Deliberately NOT changed (see the audit report):
--   * expenses.vendor_name / supplier_advances free text - the source has no
--     vendor column at all; leaving it blank is honest, filling it is not.
--   * daily_cleaning_logs with raw_used_kg > 0 and clean_output_kg = 0 - real
--     business records, flagged for human review rather than rewritten.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Real expense descriptions
-- ---------------------------------------------------------------------------
-- `expenses.expense_ref` holds the legacy `general_expenses.id` for migrated
-- rows (the two hand-entered logistics rows use a `LEX-` prefix and already
-- carry a real description).
UPDATE expenses e
   SET description = btrim(s.expense_name),
       updated_at  = now()
  FROM legacy_mysql_archive.general_expenses s
 WHERE e.expense_ref = s.id::text
   AND e.description LIKE 'Legacy expense %'
   AND s.expense_name IS NOT NULL
   AND btrim(s.expense_name) <> ''
   -- guard: only rewrite when the row really is the same transaction
   AND round(s.amount::numeric, 2) = round(e.amount_ngn, 2);

-- ---------------------------------------------------------------------------
-- 2. Expenses: stop attributing spend to a bank the source never named
-- ---------------------------------------------------------------------------
UPDATE expenses
   SET bank_account_id = NULL,
       updated_at      = now()
 WHERE bank_account_id IS NOT NULL
   AND bank_account_id IN (
         SELECT id FROM bank_accounts WHERE legacy_bank_code = 'Pluck-Acc-454193374'
       )
   AND expense_ref IN (
         SELECT id::text FROM legacy_mysql_archive.general_expenses
         UNION ALL
         SELECT 'LEX-' || id::text FROM legacy_mysql_archive.logistics_expenses
       );

-- ---------------------------------------------------------------------------
-- 3. Supplier advances: `credit_sheet` has no bank reference at all
-- ---------------------------------------------------------------------------
UPDATE supplier_advances
   SET bank_account_id = NULL,
       updated_at      = now()
 WHERE bank_account_id IS NOT NULL
   AND bank_account_id IN (
         SELECT id FROM bank_accounts WHERE legacy_bank_code = 'Pluck-Acc-454193374'
       );

-- ---------------------------------------------------------------------------
-- 4. Products: adopt the business code
-- ---------------------------------------------------------------------------
UPDATE products p
   SET legacy_code = s.product_id,
       updated_at  = now()
  FROM legacy_mysql_archive.product_category s
 WHERE lower(btrim(s.product_name)) = lower(btrim(p.name))
   AND p.legacy_code <> s.product_id;

-- ---------------------------------------------------------------------------
-- 5. Purchase orders: map the receiving bank the source already records
-- ---------------------------------------------------------------------------
-- 5a. Preferred: the explicit FK.
UPDATE purchase_orders po
   SET receiving_bank_id = b.id,
       updated_at        = now()
  FROM legacy_mysql_archive.purchase_order s
  JOIN bank_accounts b ON b.legacy_bank_code = btrim(s.bank_id_fk)
 WHERE po.po_number = s.po_number
   AND btrim(coalesce(s.bank_id_fk, '')) <> ''
   AND po.receiving_bank_id IS DISTINCT FROM b.id;

-- 5b. Fallback: bank_name is free text, so require an exact case-insensitive
--     name match *and* an unambiguous currency match. Three POs need this.
UPDATE purchase_orders po
   SET receiving_bank_id = (
         SELECT b.id
           FROM bank_accounts b
          WHERE lower(btrim(b.bank_name)) = lower(btrim(s.bank_name))
            AND b.currency = po.currency
          ORDER BY b.created_at
          LIMIT 1
       ),
       updated_at        = now()
  FROM legacy_mysql_archive.purchase_order s
 WHERE po.po_number = s.po_number
   AND po.receiving_bank_id IS NULL
   AND btrim(coalesce(s.bank_id_fk, '')) = ''
   -- exactly one candidate account, otherwise stay NULL rather than guess
   AND (SELECT count(*) FROM bank_accounts b2
         WHERE lower(btrim(b2.bank_name)) = lower(btrim(s.bank_name))
           AND b2.currency = po.currency) = 1;

COMMIT;
