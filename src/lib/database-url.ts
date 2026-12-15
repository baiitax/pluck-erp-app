/**
 * Normalise a PostgreSQL connection string for `node-postgres`.
 *
 * Two Neon-specific adjustments, both backwards compatible:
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
 * Never log the input or include it in an error message: it contains secrets.
 */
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
