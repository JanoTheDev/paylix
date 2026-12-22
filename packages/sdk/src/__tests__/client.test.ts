import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import { Paylix } from "../client";

describe("Paylix", () => {
  const validConfig = {
    apiKey: "sk_test_abc123",
    network: "base-sepolia" as const,
    backendUrl: "http://localhost:3000",
  };

  it("creates instance with valid config", () => {
    const paylix = new Paylix(validConfig);
    expect(paylix).toBeInstanceOf(Paylix);
  });

  it("throws if apiKey is missing", () => {
    expect(() => new Paylix({ ...validConfig, apiKey: "" })).toThrow("apiKey is required");
  });

  it.each(["pk_test_1", "pk_live_1"])("throws on the publishable key %s", (apiKey) => {
    expect(() => new Paylix({ ...validConfig, apiKey })).toThrow("publishable key");
  });

  it("never shows the key", () => {
    const broken = "sk_live_SECRET\nX=1";
    let message = "";
    try {
      new Paylix({ ...validConfig, apiKey: broken });
    } catch (err) {
      message = String(err);
    }
    expect(message).toContain("line break");
    expect(message).not.toContain("SECRET");

    const paylix = new Paylix({ ...validConfig, apiKey: "sk_test_SECRET" });
    expect(inspect(paylix, { depth: 5 }) + JSON.stringify(paylix)).not.toContain("SECRET");
  });

  it("takes a key that ends in a line break", async () => {
    const spy = vi.fn(async (_url: string, _init: RequestInit) => new Response("[]"));
    await new Paylix({ ...validConfig, apiKey: "sk_test_1\n", fetch: spy as unknown as typeof fetch }).listPayments();
    expect(spy.mock.calls[0][1].headers).toMatchObject({ Authorization: "Bearer sk_test_1" });
  });

  it("throws if backendUrl is missing", () => {
    expect(() => new Paylix({ ...validConfig, backendUrl: "" })).toThrow("backendUrl is required");
  });

  it("throws if network is unsupported", () => {
    // "solana-fake" isn't in the SDK's NETWORKS table; polygon is now a
    // real entry so using it wouldn't trigger the error path any more.
    expect(() => new Paylix({ ...validConfig, network: "solana-fake" as any })).toThrow("unsupported network");
  });

  it("exposes network config", () => {
    const paylix = new Paylix(validConfig);
    expect(paylix.network?.chainId).toBe(84532);
    expect(paylix.network?.isEvm).toBe(true);
    expect(paylix.network?.explorerUrl).toBe("https://sepolia.basescan.org");
  });

  it("allows omitting network entirely", () => {
    const paylix = new Paylix({
      apiKey: "sk_test_1",
      backendUrl: "http://localhost:3000",
    });
    expect(paylix.network).toBeUndefined();
  });
});
