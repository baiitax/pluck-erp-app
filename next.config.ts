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
  },
  experimental: {
    // Server Actions payload ceiling for uploaded shipping documents (5 MB).
    serverActions: {
      bodySizeLimit: '5mb',
    },
  },
};

export default nextConfig;
