import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    // Server Actions payload ceiling for uploaded shipping documents (5 MB).
    serverActions: {
      bodySizeLimit: '5mb',
    },
  },
};

export default nextConfig;
