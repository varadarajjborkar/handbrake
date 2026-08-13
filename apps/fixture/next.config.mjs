/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output keeps the Docker image small and the container start
  // instant -- the fixture has to be up before the worker's healthcheck passes.
  output: 'standalone',
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  reactStrictMode: true,
  // The fixture is a test target, not a product. Nothing here should ever be
  // cached between runs, or `?seed=` stops being reproducible.
  headers: async () => [
    {
      source: '/:path*',
      headers: [{ key: 'Cache-Control', value: 'no-store, must-revalidate' }],
    },
  ],
};

export default nextConfig;
