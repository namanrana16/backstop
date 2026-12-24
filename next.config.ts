import type { NextConfig } from 'next';

const config: NextConfig = {
  poweredByHeader: false,
  // The policy for scripts differs for each request, so it is in proxy.ts.
  headers: async () => [{
    source: '/:path*',
    headers: [
      // The address of a workspace is the key to it. A link to another site must not pass it on.
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
    ],
  }],
};

export default config;
