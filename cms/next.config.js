/** @type {import('next').NextConfig} */
const backendTarget =
  process.env.BACKEND_URL?.replace(/\/$/, "") || "http://127.0.0.1:4000";

const nextConfig = {
  // Turns off /_next/image. The console doesn't use it, and next 14 has known remote code execution flaws there.
  images: { unoptimized: true },
  ...(process.env.APPLIANCE_BUILD === "1" ? { output: "standalone" } : {}),
  experimental: {
    optimizePackageImports: ["lucide-react"],
  },
  async redirects() {
    return process.env.FLEET_CONSOLE === "1" ? [{ source: "/", destination: "/fleet", permanent: false }] : [];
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
