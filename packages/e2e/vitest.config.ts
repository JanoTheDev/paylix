import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["specs/**/*.spec.ts"],
    globalSetup: "./src/setup.ts",
    testTimeout: 60_000,
    hookTimeout: 90_000,
    // Every spec file starts a Paylix of its own, about 600 MB.
    maxWorkers: Number(process.env.LAB_WORKERS ?? 3),
  },
});
