import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    '/api/**/*': ['./vm/**/*', './src/skills/**/*'],
  },
};

export default nextConfig;
