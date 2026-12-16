import { describe, expect, it } from 'vitest';
import { explicitPgTlsMode, isTransactionPoolerUrl, toTransactionPooler } from '@/lib/database-url';

describe('PostgreSQL TLS mode normalization', () => {
  it.each(['prefer', 'require', 'verify-ca'])('makes the existing %s behavior explicit', mode => {
    const original = `postgresql://user:p%40ss@example.test:5432/db?sslmode=${mode}&application_name=erp`;
    const updated = new URL(explicitPgTlsMode(original));
    expect(updated.searchParams.get('sslmode')).toBe('verify-full');
    expect(updated.searchParams.get('application_name')).toBe('erp');
    expect(updated.username).toBe('user');
    expect(updated.password).toBe('p%40ss');
    expect(updated.hostname).toBe('example.test');
  });
  it('preserves explicit libpq compatibility rather than silently changing its semantics', () => {
    const original = 'postgresql://host/db?sslmode=require&uselibpqcompat=true';
    expect(explicitPgTlsMode(original)).toBe(original);
  });
  it.each(['disable', 'verify-full', 'no-verify'])('leaves %s untouched', mode => {
    const original = `postgresql://host/db?sslmode=${mode}`;
    expect(explicitPgTlsMode(original)).toBe(original);
  });
  it('does not force SSL when no mode is supplied', () => {
    const original = 'postgresql://host/db';
    expect(explicitPgTlsMode(original)).toBe(original);
  });
  it('uses the last duplicate query parameter like pg-connection-string', () => {
    const output = new URL(explicitPgTlsMode('postgresql://host/db?sslmode=disable&sslmode=require'));
    expect(output.searchParams.getAll('sslmode')).toEqual(['verify-full']);
    const unchanged = 'postgresql://host/db?sslmode=require&uselibpqcompat=false&uselibpqcompat=true';
    expect(explicitPgTlsMode(unchanged)).toBe(unchanged);
  });
  it('leaves non-URL and unrelated inputs to the driver', () => {
    for (const original of ['/var/run/postgresql dbname', 'not a url', 'https://example.test/?sslmode=require']) expect(explicitPgTlsMode(original)).toBe(original);
  });
});

describe('Supabase transaction pooler rewrite', () => {
  const session = 'postgresql://postgres.abc:pw@aws-0-eu-west-1.pooler.supabase.com:5432/postgres';

  it('moves a session-mode pooler URL onto the transaction port', () => {
    const out = new URL(toTransactionPooler(session));
    expect(out.port).toBe('6543');
    expect(out.hostname).toBe('aws-0-eu-west-1.pooler.supabase.com');
    expect(out.username).toBe('postgres.abc');
    expect(out.pathname).toBe('/postgres');
  });

  it('keeps query parameters intact while rewriting the port', () => {
    const out = new URL(toTransactionPooler(`${session}?sslmode=require&application_name=erp`));
    expect(out.port).toBe('6543');
    expect(out.searchParams.get('sslmode')).toBe('require');
    expect(out.searchParams.get('application_name')).toBe('erp');
  });

  it('is idempotent and leaves an already-pooled URL alone', () => {
    const once = toTransactionPooler(session);
    expect(toTransactionPooler(once)).toBe(once);
  });

  it('never touches the direct database host or non-Supabase hosts', () => {
    for (const original of [
      'postgresql://postgres:pw@db.abc.supabase.co:5432/postgres',
      'postgresql://user:pw@localhost:5432/app',
      'postgresql://user:pw@ep-cool.neon.tech:5432/db',
    ]) {
      expect(toTransactionPooler(original)).toBe(original);
    }
  });

  it('does not rewrite custom ports (a local pgbouncer, a PGlite socket)', () => {
    const original = 'postgresql://user:pw@127.0.0.1:6432/app';
    expect(toTransactionPooler(original)).toBe(original);
  });

  it('leaves non-URL input to the driver', () => {
    expect(toTransactionPooler('not a url')).toBe('not a url');
  });

  it('reports whether a URL is already on the transaction pooler', () => {
    expect(isTransactionPoolerUrl(toTransactionPooler(session))).toBe(true);
    expect(isTransactionPoolerUrl(session)).toBe(false);
    expect(isTransactionPoolerUrl('postgresql://db.example.com:6543/app')).toBe(false);
  });
});
