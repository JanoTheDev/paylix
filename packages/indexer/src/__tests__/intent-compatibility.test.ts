import { describe, expect, it, vi } from "vitest";

const { MANAGER } = vi.hoisted(() => {
  const MANAGER = `0x${"b2".repeat(20)}`;
  process.env.DATABASE_URL = "postgres://unused:unused@127.0.0.1:1/unused";
  process.env.KEEPER_PRIVATE_KEY = "11".repeat(32);
  process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:1";
  process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"a1".repeat(20)}`;
  process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = MANAGER;
  return { MANAGER };
});
const { checkIntentCompatibility } = await import("../trial-converter");
type TrialRow = Parameters<typeof checkIntentCompatibility>[0];

function row(intentOverrides: Record<string, unknown> = {}, contractAddress = MANAGER): TrialRow {
  return {
    networkKey: "base-sepolia",
    id: "sub-1",
    subscriberAddress: "0xbuyer",
    contractAddress,
    intervalSeconds: 2592000,
    trialConversionAttempts: 0,
    pendingPermitSignature: {
      permit: { value: "1000000", deadline: 9999999999, v: 27, r: "0xr", s: "0xs" },
      intent: {
        merchantId: "0xmerchant",
        amount: "1000000",
        interval: 2592000,
        nonce: "n1",
        deadline: 9999999999,
        signature: "0xsig",
        productIdBytes: `0x${"11".repeat(32)}`,
        customerIdBytes: `0x${"22".repeat(32)}`,
        maxFeeBps: "50",
        flow: 1,
        ...intentOverrides,
      },
      priceSnapshot: { networkKey: "base-sepolia", tokenSymbol: "USDC", amount: "1000000" },
    },
  } as unknown as TrialRow;
}

describe("checkIntentCompatibility", () => {
  it("accepts an intent signed under the current typehash", () => {
    const result = checkIntentCompatibility(row());
    expect(result).toEqual({ replayable: true, maxFeeBps: 50n });
  });

  it("rejects an intent with no maxFeeBps (signed under the old typehash)", () => {
    const legacy = row();
    delete (legacy.pendingPermitSignature as { intent: { maxFeeBps?: unknown } }).intent.maxFeeBps;
    const result = checkIntentCompatibility(legacy);
    expect(result.replayable).toBe(false);
    expect((result as { detail: string }).detail).toContain("fee limit");
  });

  it("rejects an intent whose maxFeeBps is null", () => {
    expect(checkIntentCompatibility(row({ maxFeeBps: null })).replayable).toBe(false);
  });

  it("rejects an intent signed against a retired SubscriptionManager", () => {
    const result = checkIntentCompatibility(row({}, `0x${"0d".repeat(20)}`));
    expect(result.replayable).toBe(false);
    expect((result as { detail: string }).detail).toContain("not in use");
  });

  it("compares manager addresses case-insensitively", () => {
    expect(checkIntentCompatibility(row({}, MANAGER.toUpperCase().replace("0X", "0x"))).replayable).toBe(true);
  });

  it("rejects an intent signed for a different settlement flow", () => {
    // FLOW_PERMIT2 = 2. Replaying it through the EIP-2612 entrypoint would be a
    // flow mismatch — exactly what binding `flow` into the digest prevents.
    const result = checkIntentCompatibility(row({ flow: 2 }));
    expect(result.replayable).toBe(false);
    expect((result as { detail: string }).detail).toContain("flow");
  });

  it("accepts an intent that omits flow (contract substitutes FLOW_EIP2612)", () => {
    const noFlow = row();
    delete (noFlow.pendingPermitSignature as { intent: { flow?: unknown } }).intent.flow;
    expect(checkIntentCompatibility(noFlow).replayable).toBe(true);
  });

  it("rejects a non-integer maxFeeBps rather than submitting garbage", () => {
    expect(checkIntentCompatibility(row({ maxFeeBps: "not-a-number" })).replayable).toBe(
      false,
    );
  });

  it("rejects a row with no stored signature", () => {
    const bare = { ...row(), pendingPermitSignature: null } as TrialRow;
    expect(checkIntentCompatibility(bare).replayable).toBe(false);
  });
});
