import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL = "postgres://unused:unused@127.0.0.1:1/unused";
  process.env.KEEPER_PRIVATE_KEY = "AB".repeat(32);
  process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:1";
  process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"a1".repeat(20)}`;
  process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = `0x${"b2".repeat(20)}`;
});
const { config, parsePrivateKey } = await import("../config");

describe("private keys in the settings", () => {
  it("work with and without 0x", () => {
    expect(config.keeperPrivateKey).toBe(`0x${"AB".repeat(32)}`);
    expect(parsePrivateKey("K", ` 0x${"ab".repeat(32)} `)).toBe(`0x${"ab".repeat(32)}`);
  });
  it("name the setting when wrong, never the value", () => {
    expect(() => parsePrivateKey("KEEPER_PRIVATE_KEY", "my-secret")).toThrow(
      /^\[Config\] KEEPER_PRIVATE_KEY is not a private key: expected 64 hex characters$/,
    );
  });
});
