import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  // tsconfig leaves JSX to Next; tests that render a page need it compiled.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    // Database tests make many calls; a busy machine needs more than 5 seconds.
    testTimeout: 20_000,
    globals: true,
    environment: "node",
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
