/** @type {import('next').NextConfig} */
const backendTarget =
  process.env.BACKEND_URL?.replace(/\/$/, "") || "http://127.0.0.1:4000";

const nextConfig = {
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
  async rewrites() {
    return [
      {
        source: "/casting-api/:path*",
        destination: `${backendTarget}/:path*`,
      },
    ];
  },
};

module.exports = nextConfig;
