-- ============================================================================
--  PLUCK AGRO ALLIED LIMITED — 0007_reconcile_nrv_not_null
--  ---------------------------------------------------------------------------
--  Restores the `products.default_waste_nrv_per_kg` invariant that the Prisma
--  schema and application code assume:
--
--    * `prisma/schema.prisma` declares `Decimal @default(0)` (non-nullable),
--      and the committed Prisma client types the field as `Decimal`.
--    * `src/lib/queries/dashboard.ts:141` calls `.toString()` on it directly,
--      and `/inventory/products` formats it as a currency amount.
--
--  0005 dropped NOT NULL and the default, which left the database able to
--  store NULL. A NULL row would make Prisma throw
--  "Inconsistent query result: Field defaultWasteNrvPerKg is required to
--  return data, got `null`" on any product query.
--
--  Guarded so it cannot fail on a database that still holds NULLs: those rows
--  are backfilled to 0 first (0 is the schema default and the safe by-product
--  NRV assumption — it credits no recovery rather than inventing one).
-- ============================================================================

UPDATE products
   SET default_waste_nrv_per_kg = 0
 WHERE default_waste_nrv_per_kg IS NULL;

ALTER TABLE products
  ALTER COLUMN default_waste_nrv_per_kg SET DEFAULT 0;

ALTER TABLE products
  ALTER COLUMN default_waste_nrv_per_kg SET NOT NULL;
