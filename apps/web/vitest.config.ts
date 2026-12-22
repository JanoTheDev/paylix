import { defineConfig } from "vitest/config";
import path from "path";

export default defineConfig({
  // tsconfig leaves JSX to Next; tests that render a page need it compiled.
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    globals: true,
    environment: "node",
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
