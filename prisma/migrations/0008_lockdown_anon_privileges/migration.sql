-- ============================================================================
--  0008 — LOCK DOWN SUPABASE anon / authenticated PRIVILEGES
--  ---------------------------------------------------------------------------
--  Supabase grants anon and authenticated full DML on every table created in
--  the public schema (SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES,
--  TRIGGER). The ERP does not use the Supabase data API: it connects as the
--  `postgres` owner over the transaction pooler, so it needs none of those.
--
--  Until this migration, the ONLY thing keeping the data private was the
--  absence of RLS policies:
--
--    • TRUNCATE is not subject to row level security. A single policy added by
--      hand, or one table whose RLS is toggled off, turns the standing grants
--      into a delete/truncate primitive reachable with the public anon key
--      through PostgREST.
--    • The 10 reporting views were created without `security_invoker`, so they
--      ran with the owner's privileges and exposed supplier costs, contract
--      values and payable balances to anon even with RLS enabled on the base
--      tables. This migration pins them to security_invoker.
--    • rls_auto_enable() (SECURITY DEFINER, created by Supabase) was EXECUTE-
--      grantable to anon.
--
--  Safe to run more than once: every statement is a revoke or an idempotent
--  ALTER. It reads and rewrites no rows.
-- ============================================================================

BEGIN;

-- 1. Views must run with the caller's privileges, so RLS on the base tables
--    applies to anyone reading through them.
DO $$
DECLARE
  view_name text;
BEGIN
  FOR view_name IN
    SELECT c.relname
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind = 'v'
  LOOP
    EXECUTE format('ALTER VIEW public.%I SET (security_invoker = true)', view_name);
  END LOOP;
END $$;

-- 2. Drop every privilege anon / authenticated hold in public.
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL ROUTINES  IN SCHEMA public FROM anon, authenticated;

-- Postgres 15+: stop ROUTINES covering procedures under an older name.
DO $$
BEGIN
  REVOKE ALL ON ALL PROCEDURES IN SCHEMA public FROM anon, authenticated;
EXCEPTION WHEN feature_not_supported THEN
  NULL; -- pre-11: no standalone procedures
END $$;

-- 3. The public schema itself is only for the application role.
REVOKE CREATE ON SCHEMA public FROM anon, authenticated;
REVOKE USAGE  ON SCHEMA public FROM anon, authenticated;

-- 4. Default privileges: anything created later starts locked down.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES    FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;

-- 5. SECURITY DEFINER functions created by Supabase are not for the data API.
DO $$
DECLARE
  fn record;
BEGIN
  FOR fn IN
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosecdef
  LOOP
    EXECUTE format(
      'REVOKE ALL ON FUNCTION public.%I(%s) FROM anon, authenticated',
      fn.proname, fn.args
    );
  END LOOP;
END $$;

COMMIT;

-- ============================================================================
--  Verify (run manually):
--    SELECT has_table_privilege('anon', 'public.users', 'SELECT');   -- false
--    SELECT has_table_privilege('anon', 'public.audit_logs', 'TRUNCATE'); -- false
--    SET ROLE anon; SELECT count(*) FROM public.v_stock_purchase_ledger; -- 0
--    SET ROLE anon; SELECT count(*) FROM public.purchase_orders;         -- 0
--  The application role is untouched:
--    SELECT count(*) FROM public.v_stock_purchase_ledger;  -- unchanged
-- ============================================================================
