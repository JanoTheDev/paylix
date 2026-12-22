import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const pkg = fileURLToPath(new URL("../..", import.meta.url));
const { NODE_ENV: _, ...env } = process.env;

describe("starting the service", () => {
  it.each(["src/index.ts", "src/backfill-cli.ts"])("%s stops with one clear line", (entry) => {
    const run = spawnSync(process.execPath, ["--import", "tsx", entry], {
      cwd: pkg,
      env: { ...env, CHAIN_KEY: "bitcoin", DATABASE_URL: "postgres://127.0.0.1:1/x" },
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr.trim().split("\n")).toEqual([
      expect.stringContaining("Bitcoin and Litecoin payments are not available yet"),
    ]);
  }, 30_000);
});
