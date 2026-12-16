/**
 * ============================================================================
 *  DATABASE PRIVILEGE PROBE — is the Supabase `anon` lockdown in force?
 *  ---------------------------------------------------------------------------
 *  The Supabase schema grants `anon` SELECT/INSERT/UPDATE/DELETE/TRUNCATE on
 *  every table in `public` by default. RLS with no policies currently blocks
 *  row access, so nothing leaks — but `TRUNCATE` ignores RLS, and a single
 *  accidental policy would turn those standing grants into a data-access or
 *  deletion primitive reachable with the project's public anon key through
 *  PostgREST.
 *
 *  Migration `0008_lockdown_anon_privileges` revokes them. This probe reports
 *  whether that has actually happened for THIS database, so:
 *
 *    • `/api/health/db` can show it (an operator can see the state), and
 *    • the application can refuse high-value operations while it is unsafe
 *      (fail CLOSED rather than trusting that someone ran the migration).
 *
 *  Cost: one catalog query. `has_table_privilege` is a function call on
 *  pg_class/pg_authid data — no table data is read.
 * ============================================================================
 */

import { db } from '@/lib/db';

export interface PrivilegeCheck {
  /** False when `anon` still holds table privileges (lockdown not applied). */
  anonLockedDown: boolean;
  /** True when any public view lacks `security_invoker` (RLS bypassable). */
  viewsExposed: boolean;
  checkedAt: string;
}

/**
 * Read the privilege state. Never throws: an unreadable catalog is reported as
 * "not locked down" so callers fail closed.
 */
export async function checkPublicPrivileges(): Promise<PrivilegeCheck> {
  const checkedAt = new Date().toISOString();
  try {
    const [privilege] = await db.$queryRawUnsafe<
      Array<{ anon_table_privs: string; exposed_views: string }>
    >(`
      SELECT
        (SELECT count(*)::text
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relkind = 'r'
            AND has_table_privilege('anon', c.oid, 'SELECT')) AS anon_table_privs,
        (SELECT count(*)::text
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relkind = 'v'
            AND NOT coalesce('security_invoker=true' = ANY(c.reloptions), false)) AS exposed_views
    `);
    const anonTablePrivs = Number(privilege?.anon_table_privs ?? '1');
    const exposedViews = Number(privilege?.exposed_views ?? '1');
    return { anonLockedDown: anonTablePrivs === 0, viewsExposed: exposedViews > 0, checkedAt };
  } catch {
    // Fail closed: an unknown state is treated as unsafe.
    return { anonLockedDown: false, viewsExposed: true, checkedAt };
  }
}

/**
 * Guard for high-value operations (full database export, backup download):
 * throw unless the lockdown is confirmed. Both routes were already gated on a
 * DIRECTOR session — this adds "and the database is not standing open".
 */
export async function requireLockedDownPrivileges(): Promise<void> {
  const state = await checkPublicPrivileges();
  if (!state.anonLockedDown || state.viewsExposed) {
    throw new Error('DATABASE_PRIVILEGES_NOT_LOCKED_DOWN');
  }
}
