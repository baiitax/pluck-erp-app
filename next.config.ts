import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // A self-contained server bundle for the Cloudflare container image
  // (.next/standalone/server.js). Vercel ignores this and builds as usual.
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
    const csp = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://*.vercel-insights.com",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' https://*.vercel-insights.com",
      "worker-src 'self' blob:",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
      'upgrade-insecure-requests',
    ].join('; ');
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'X-DNS-Prefetch-Control', value: 'off' },
        ],
      },
    ];
  },
  experimental: {
    // Server Actions payload ceiling for uploaded shipping documents (5 MB).
    serverActions: {
      bodySizeLimit: '5mb',
    },
  },
};

export default nextConfig;
