/**
 * Normalise a PostgreSQL connection string for `node-postgres`.
 *
 * Three deployment-specific adjustments, all backwards compatible:
 *
 * 1. TLS MODE. Preserve node-postgres' current behaviour for its legacy
 *    aliases: without libpq compatibility, pg-connection-string interprets
 *    prefer/require/verify-ca as verify-full and warns this will change. Make
 *    that existing behaviour explicit. An explicit libpq compatibility setting,
 *    other SSL modes, and non-URL connection strings are left untouched.
 *
 * 2. `channel_binding`. Neon's dashboard appends `channel_binding=require` to
 *    connection strings, but node-postgres does not implement channel binding;
 *    the parameter is silently ignored. Dropping it keeps the URL portable to
 *    clients that DO understand it and avoids implying a guarantee that is not
 *    being made.
 *
 * 3. TRANSACTION POOLER PORT (Supabase / Supavisor).
 *
 *    A Supabase project exposes two pooler endpoints on the same host:
 *
 *      :5432  SESSION mode   — one server connection pinned per client for the
 *                              whole life of the connection. Capacity is tiny
 *                              (Supavisor reports `pool_size: 15`), and once it
 *                              is reached it refuses new clients with
 *                              `EMAXCONNSESSION max clients reached in session
 *                              mode`. A serverless app cannot live there: every
 *                              concurrent Vercel Function instance holds its own
 *                              pool, so a busy page (the control centre fans out
 *                              to ~48 statements) plus two or three open tabs
 *                              exhausts it and the next request fails outright.
 *
 *      :6543  TRANSACTION mode — the server connection is returned to the pool
 *                              at COMMIT, so hundreds of short-lived clients
 *                              multiplex onto a handful of backends. This is the
 *                              endpoint serverless runtimes must use.
 *
 *    Prisma with `@prisma/adapter-pg` (node-postgres) sends unnamed, one-shot
 *    statements and never caches prepared statements across transactions, so it
 *    is fully compatible with transaction pooling — verified against this
 *    database: model reads, `$transaction`, `pg_advisory_xact_lock` and raw
 *    `$queryRaw` all work through :6543.
 *
 *    Migrations, DDL and `pg_dump` are NOT compatible with transaction pooling
 *    (they need session state and a stable backend), so those tools must keep
 *    using a session endpoint. `isTransactionPoolerUrl` exists for that.
 *
 * Never log the input or include it in an error message: it contains secrets.
 */

/** Port Supavisor uses for transaction-mode pooling. */
export const SUPABASE_TRANSACTION_POOLER_PORT = 6543;

/** Port Supavisor uses for session-mode pooling (also the direct port). */
export const SUPABASE_SESSION_POOLER_PORT = 5432;

/** Host shape of a Supabase pooler endpoint, e.g. `aws-0-eu-west-1.pooler.supabase.com`. */
const SUPABASE_POOLER_HOST = /^(?:[a-z0-9-]+\.)*pooler\.supabase\.com$/i;

export function explicitPgTlsMode(connectionString: string): string {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return connectionString;
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') return connectionString;

  const last = (name: string) => url.searchParams.getAll(name).at(-1);

  if (url.searchParams.has('channel_binding')) url.searchParams.delete('channel_binding');

  if (last('uselibpqcompat') === 'true') return url.toString();

  const mode = last('sslmode');
  if (mode !== 'prefer' && mode !== 'require' && mode !== 'verify-ca') return url.toString();

  url.searchParams.set('sslmode', 'verify-full');
  return url.toString();
}

/**
 * Rewrite a Supabase pooler URL onto the transaction-mode port.
 *
 * Only touches URLs whose host IS a Supabase pooler and whose port is the
 * session port. The direct database host (`db.<ref>.supabase.co`, IPv6-only),
 * other ports (6543 already) and non-Supabase URLs are returned unchanged, so
 * this is safe to apply unconditionally to the runtime connection string.
 *
 * The port may also be pinned with `PLUCK_DB_POOLER_PORT` (e.g. `5432` to force
 * session mode for a long-running non-serverless process).
 */
export function toTransactionPooler(connectionString: string): string {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    return connectionString;
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') return connectionString;
  if (!SUPABASE_POOLER_HOST.test(url.hostname)) return connectionString;

  const override = process.env.PLUCK_DB_POOLER_PORT?.trim();
  const targetPort = override ? Number(override) : SUPABASE_TRANSACTION_POOLER_PORT;
  if (!Number.isInteger(targetPort) || targetPort <= 0) return connectionString;

  const currentPort = Number(url.port || SUPABASE_SESSION_POOLER_PORT);
  if (currentPort !== SUPABASE_SESSION_POOLER_PORT && !override) return connectionString;

  url.port = String(targetPort);
  return url.toString();
}

/** TRUE when the URL already points at a Supabase transaction-mode pooler. */
export function isTransactionPoolerUrl(connectionString: string): boolean {
  try {
    const url = new URL(connectionString);
    return SUPABASE_POOLER_HOST.test(url.hostname) && url.port === String(SUPABASE_TRANSACTION_POOLER_PORT);
  } catch {
    return false;
  }
}
