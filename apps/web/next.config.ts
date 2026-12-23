import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";
import { securityHeaders } from "./lib/security-headers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  // apps/web/Dockerfile's runner stage copies `.next/standalone`; without this
  // Next never emits that directory and the image build fails on COPY.
  output: "standalone",
  // In a monorepo Next has to be told where the workspace root is, otherwise
  // file tracing starts at apps/web and the standalone bundle misses the
  // hoisted node_modules at the repo root.
  outputFileTracingRoot: path.join(__dirname, "../../"),
  transpilePackages: ["@paylix/db"],
  // Going back to a page within 30 seconds shows it at once. Signing out and
  // switching team or mode load the site anew (components/workspace.tsx), so
  // a kept page never outlives the person or team it was made for.
  experimental: {
    staleTimes: { dynamic: 30 },
    // One package with every Radix part: a button would bring them all along.
    optimizePackageImports: ["radix-ui"],
  },
  headers: async () => securityHeaders(),
  // A portal link signs in with its first answer: from the page itself it would
  // take one more trip to the server.
  rewrites: async () => [
    {
      source: "/portal/:customerId",
      has: [{ type: "query", key: "token" }],
      destination: "/api/portal/session/:customerId",
    },
  ],
  webpack: (config, { webpack }) => {
    config.externals.push("pino-pretty", "lokijs", "encoding");
    // @wagmi/connectors statically imports several optional peer deps
    // (porto, @coinbase/wallet-sdk, @metamask/connect-evm) for connectors
    // we don't use. Ignore them at compile time so webpack never tries to
    // resolve or evaluate them. @base-org/account is installed, but its smart
    // wallet is switched off (components/providers.tsx) and it brings every
    // chain viem knows into each wallet page.
    config.plugins = config.plugins || [];
    config.plugins.push(
      new webpack.IgnorePlugin({
        resourceRegExp:
          /^(porto(\/.*)?|@coinbase\/wallet-sdk|@metamask\/connect-evm|@base-org\/account(\/.*)?)$/,
      }),
    );
    return config;
  },
};

export default nextConfig;
