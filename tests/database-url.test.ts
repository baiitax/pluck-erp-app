import { describe, expect, it } from 'vitest';
import { explicitPgTlsMode } from '@/lib/database-url';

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
