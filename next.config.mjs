
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  typedRoutes: false,
  // Engine imports use explicit .ts extensions so it also runs under plain Node for tests.
};

export default nextConfig;
