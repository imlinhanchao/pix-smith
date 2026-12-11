import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Release 流水线用 standalone 产物打包成「自带 Node 运行时」的压缩包；
  // 普通 `next build && next start` 仍然可用，不受影响。
  output: "standalone",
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
