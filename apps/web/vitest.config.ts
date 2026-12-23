import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  // tsconfig leaves JSX to Next; tests that render a page need it compiled.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    // Database tests make many calls; a busy machine needs more than 5 seconds.
    testTimeout: 20_000,
    // Postgres takes 100 connections and each worker opens 10 or more: one worker per
    // CPU thread is too many on a large machine.
    maxWorkers: process.env.TEST_DATABASE_URL ? 4 : undefined,
    globals: true,
    environment: "node",
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
