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
  },
});
