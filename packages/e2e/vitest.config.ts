import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const sdk = (file: string) => fileURLToPath(new URL(`../sdk/src/${file}`, import.meta.url));

export default defineConfig({
  resolve: { alias: { "@paylix/sdk/webhooks": sdk("webhooks.ts"), "@paylix/sdk": sdk("index.ts") } },
  test: {
    include: ["specs/**/*.spec.ts"],
    globalSetup: "./src/setup.ts",
    testTimeout: 60_000,
    hookTimeout: 90_000,
    // Every spec file starts a Paylix of its own, about 600 MB.
    maxWorkers: Number(process.env.LAB_WORKERS ?? 3),
  },
});
