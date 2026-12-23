import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // sharp and mongoose are native/server-only packages: keep them out of the bundle.
  serverExternalPackages: ["sharp", "mongoose"],
};

export default nextConfig;
