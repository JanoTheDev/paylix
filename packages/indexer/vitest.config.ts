import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // One test compares the links in mails with the web app's own code.
  resolve: { alias: { "@": fileURLToPath(new URL("../../apps/web", import.meta.url)) } },
  test: {
    globals: true,
    environment: "node",
    // Making and dropping a test database takes long on a busy machine.
    hookTimeout: 60_000,
    // One of them handles 60 events, one after the other.
    testTimeout: 20_000,
    // Postgres takes 100 connections and each worker opens 10 or more: one worker per
    // CPU thread is too many on a large machine.
    maxWorkers: process.env.TEST_DATABASE_URL ? 4 : undefined,
  },
});
