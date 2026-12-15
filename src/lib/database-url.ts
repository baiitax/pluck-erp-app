/**
 * Preserve node-postgres' current TLS behavior for its legacy aliases.
 *
 * Without libpq compatibility, pg-connection-string currently interprets
 * prefer/require/verify-ca as verify-full and warns this will change. Make
 * that existing behavior explicit. An explicit libpq compatibility setting,
 * other SSL modes, and non-URL connection strings are left untouched.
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
  if (last('uselibpqcompat') === 'true') return connectionString;
  const mode = last('sslmode');
  if (mode !== 'prefer' && mode !== 'require' && mode !== 'verify-ca') return connectionString;
  url.searchParams.set('sslmode', 'verify-full');
  return url.toString();
}
