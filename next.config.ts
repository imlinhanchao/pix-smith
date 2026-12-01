import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // node:sqlite and node:crypto are Node built-ins; keep them out of the bundle path.
  serverExternalPackages: [],
  poweredByHeader: false,
  eslint: { ignoreDuringBuilds: true },
  experimental: {
    // Large base64 image payloads travel through route handlers.
    serverActions: { bodySizeLimit: "64mb" },
  },
};

export default nextConfig;
