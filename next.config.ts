import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // OpenNext (@opennextjs/cloudflare) reads the standard Next build output;
  // 'standalone' is kept so `next start` parity is preserved for local
  // container-style runs and the traced files below remain available.
  output: 'standalone',
  outputFileTracingIncludes: {
    // Prisma reads its generated client from disk at runtime; keep it in the
    // traced output even though it lives under src/.
    '/**': ['./src/generated/prisma/**/*'],
    // The PDF engine embeds Plus Jakarta Sans and JetBrains Mono from disk.
    // Without these the server bundle would ship without the .ttf files and
    // every PDF endpoint would throw at runtime in production only.
    '/api/pdf/**': ['./src/lib/pdf/fonts/*.ttf'],
  },
  // Baseline browser hardening for every response. HSTS is already asserted by
  // the platform; these close the gaps the review found (no CSP, no frame
  // protection, no nosniff, no referrer policy).
  //
  // CSP: Next.js inlines bootstrap scripts and a nonce-based policy needs
  // middleware cooperation, so `script-src` keeps `'unsafe-inline'`; the value
  // is in `frame-ancestors 'none'` (clickjacking), `object-src 'none'`,
  // `base-uri 'self'` and `form-action 'self'`, which are what an injected form
  // or frame would need. Tighten to a nonce when there is bandwidth for it.
  async headers() {
    /**
     * `frameAncestors` is the only part that differs between responses. The
     * default is 'none' everywhere; the PDF endpoints allow 'self' so the
     * document preview drawer can frame the very file the download button
     * serves. A server-rendered PDF is a document, not code, and it still
     * cannot be framed by any other origin.
     */
    const cspFor = (frameAncestors: string) =>
      [
        "default-src 'self'",
        "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "font-src 'self' data:",
        "connect-src 'self'",
        "worker-src 'self' blob:",
        `frame-ancestors ${frameAncestors}`,
        "base-uri 'self'",
        "form-action 'self'",
        "object-src 'none'",
        'upgrade-insecure-requests',
      ].join('; ');

    const base = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()' },
      { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      { key: 'X-DNS-Prefetch-Control', value: 'off' },
    ];

    return [
      {
        // Catch-all first, then the PDF exception: Next applies rules in the
        // order they appear, and a later rule wins for the same header.
        source: '/(.*)',
        headers: [
          { key: 'Content-Security-Policy', value: cspFor("'none'") },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          ...base,
        ],
      },
      {
        source: '/api/pdf/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: cspFor("'self'") },
          // SAMEORIGIN, not DENY: the catch-all's DENY would otherwise still be
          // sent alongside frame-ancestors 'self' and block the preview frame.
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          ...base,
        ],
      },
      {
        // Public share portal + report exports must never be indexed or
        // leak referrers (tokens travel in the URL path).
        source: '/share/:path*',
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
      {
        source: '/api/reports/:path*',
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ];
  },
  // Node drivers are bundled by OpenNext's Worker pass rather than webpack.
  // pg + the Prisma adapter must stay importable from the request-scoped
  // Hyperdrive pool in src/lib/db.ts inside workerd (nodejs_compat).
  serverExternalPackages: ['pg', '@prisma/adapter-pg', '@prisma/client'],
  experimental: {
    // Server Actions payload ceiling for uploaded shipping documents (5 MB).
    serverActions: {
      bodySizeLimit: '5mb',
    },
  },
};

export default nextConfig;
