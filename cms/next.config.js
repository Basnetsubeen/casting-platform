/** @type {import('next').NextConfig} */
const backendTarget =
  process.env.BACKEND_URL?.replace(/\/$/, "") || "http://127.0.0.1:4000";

const nextConfig = {
  // Turns off /_next/image. The console doesn't use it, and older versions had remote code execution flaws there.
  images: { unoptimized: true },
  // docker-compose runs `next dev`, which refuses to load fully on other devices unless their address is listed.
  allowedDevOrigins: [
    "10.*.*.*",
    "192.168.*.*",
    ...Array.from({ length: 16 }, (_, i) => `172.${16 + i}.*.*`),
    "*.local",
  ],
  // Stops `next dev` writing an AGENTS.md into this folder.
  agentRules: false,
  // The `next dev` badge covers the Bedside button on the room tablet.
  devIndicators: false,
  ...(process.env.APPLIANCE_BUILD === "1" ? { output: "standalone" } : {}),
  experimental: {
    agentUpgrade: false,
    // A packet recording and the fleet assistant can take over a minute. The default is 30 seconds.
    proxyTimeout: 120_000,
    optimizePackageImports: ["lucide-react"],
  },
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "no-referrer" },
      ],
    }];
  },
  async redirects() {
    return process.env.FLEET_CONSOLE === "1" ? [{ source: "/", destination: "/fleet", permanent: false, missing: [{ type: "cookie", key: "cx-remote" }] }] : [];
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
