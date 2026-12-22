import { afterEach, describe, expect, it, vi } from "vitest";
import { readSecret, serverEnvProblems } from "./server-env";

const good = {
  BETTER_AUTH_SECRET: "a-secret-only-for-this-test-0123456789",
  DATABASE_URL: "postgres://x",
  BETTER_AUTH_URL: "http://localhost:3000",
};
const EXAMPLE = "CHANGE_ME_RUN_openssl_rand_base64_32";

afterEach(() => vi.unstubAllEnvs());

describe("serverEnvProblems", () => {
  it("accepts a complete setup", () => {
    expect(serverEnvProblems(good)).toEqual([]);
  });

  it.each([
    [{ BETTER_AUTH_SECRET: EXAMPLE }, "example value"],
    [{ BETTER_AUTH_SECRET: "short" }, "at least 32"],
    [{ BETTER_AUTH_SECRET: "" }, "BETTER_AUTH_SECRET is not set"],
    [{ CHECKOUT_TOKEN_SECRET: EXAMPLE }, "CHECKOUT_TOKEN_SECRET"],
    [{ DATABASE_URL: undefined }, "DATABASE_URL"],
    [{ BETTER_AUTH_URL: undefined }, "BETTER_AUTH_URL"],
    [{ BETTER_AUTH_URL: "app.example.com" }, "must start with"],
  ])("names what is wrong with %o, never the value", (change, text) => {
    const problems = serverEnvProblems({ ...good, ...change });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(text);
    expect(problems[0]).not.toContain(EXAMPLE);
  });
});

describe("readSecret", () => {
  it("refuses the example value and falls back only when a secret is not set", () => {
    vi.stubEnv("BETTER_AUTH_SECRET", good.BETTER_AUTH_SECRET);
    vi.stubEnv("PORTAL_TOKEN_SECRET", "");
    expect(readSecret("PORTAL_TOKEN_SECRET", "BETTER_AUTH_SECRET")).toBe(good.BETTER_AUTH_SECRET);
    vi.stubEnv("PORTAL_TOKEN_SECRET", EXAMPLE);
    expect(() => readSecret("PORTAL_TOKEN_SECRET", "BETTER_AUTH_SECRET")).toThrow("example value");
  });
});
