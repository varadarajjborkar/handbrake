/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  reactStrictMode: true,
  // The design system ships as TypeScript source rather than a build step, so
  // Next compiles it along with the app.
  transpilePackages: ['@handbrake/ui'],
};

export default nextConfig;
