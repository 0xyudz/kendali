import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  serverExternalPackages: ["@prisma/client"],
  // Allow the dev server's internal assets/HMR to be loaded from the LAN address.
  allowedDevOrigins: ["192.168.56.1"],
};

export default nextConfig;
