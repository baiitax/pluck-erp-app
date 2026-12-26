import { describe, expect, it } from 'vitest';

import nextConfig from '@/../next.config';

/**
 * Security headers, pinned by behaviour rather than by string.
 *
 * The document preview drawer frames the PDF endpoint on the same origin, so
 * `/api/pdf/**` must allow `frame-ancestors 'self'` — while every other route
 * keeps `frame-ancestors 'none'` (the binding control in modern browsers).
 * X-Frame-Options is SAMEORIGIN app-wide per the Cloudflare migration edge
 * policy (public/_headers mirrors it for static assets). A later config edit
 * that flips the order of these rules, or hands the PDF route the catch-all,
 * would silently either break the preview or open clickjacking on the
 * invoice endpoint ('none' removed). Both are caught here.
 */

type HeaderRule = { source: string; headers: Array<{ key: string; value: string }> };

async function rules(): Promise<HeaderRule[]> {
  const headers = nextConfig.headers;
  if (typeof headers !== 'function') throw new Error('next.config.headers must be a function');
  return (await headers()) as HeaderRule[];
}

function headerValue(rule: HeaderRule, key: string): string | undefined {
  return rule.headers.find((header) => header.key.toLowerCase() === key.toLowerCase())?.value;
}

describe('frame policy for the PDF preview', () => {
  it('allows the PDF endpoints to be framed by this origin only', async () => {
    const pdfRule = (await rules()).find((rule) => rule.source === '/api/pdf/:path*');
    expect(pdfRule).toBeDefined();
    expect(headerValue(pdfRule!, 'Content-Security-Policy')).toContain("frame-ancestors 'self'");
    expect(headerValue(pdfRule!, 'X-Frame-Options')).toBe('SAMEORIGIN');
  });

  it('keeps every other route unframeable', async () => {
    const catchAll = (await rules()).find((rule) => rule.source === '/(.*)');
    expect(catchAll).toBeDefined();
    expect(headerValue(catchAll!, 'Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(headerValue(catchAll!, 'X-Frame-Options')).toBe('SAMEORIGIN');
  });

  it('applies the PDF exception AFTER the catch-all, since Next lets a later rule win', async () => {
    const all = await rules();
    const catchAllIndex = all.findIndex((rule) => rule.source === '/(.*)');
    const pdfIndex = all.findIndex((rule) => rule.source === '/api/pdf/:path*');
    expect(catchAllIndex).toBeGreaterThanOrEqual(0);
    expect(pdfIndex).toBeGreaterThan(catchAllIndex);
  });

  it('keeps the rest of the hardening intact on both rules', async () => {
    for (const rule of (await rules()).filter((r) => r.source === '/(.*)' || r.source === '/api/pdf/:path*')) {
      const csp = headerValue(rule, 'Content-Security-Policy') ?? '';
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'self'");
      expect(csp).toContain("form-action 'self'");
      expect(headerValue(rule, 'X-Content-Type-Options')).toBe('nosniff');
    }
  });
});
