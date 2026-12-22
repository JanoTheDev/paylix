import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ["@paylix/config"],
  redirects: async () => [
    { source: "/testnet", destination: "/test-mode", permanent: true },
    { source: "/sdk-reference/portal", destination: "/sdk-reference/customers", permanent: true },
  ],
};

export default nextConfig;
