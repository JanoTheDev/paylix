import { type Hex, maxUint256, recoverTypedDataAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it, vi } from "vitest";
import { PERMIT2_ADDRESS, TRIAL_RETRY_SECONDS } from "@/lib/typed-data";
import {
  needsApproval,
  type PayableCheckout,
  readWallet,
  signCheckout,
  type WalletReads,
} from "./sign-checkout";

const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const NOW = new Date("2027-01-01T00:00:00Z");
const NOW_S = NOW.getTime() / 1000;
const VAULT = "0x00000000000000000000000000000000000000a1";
const MANAGER = "0x00000000000000000000000000000000000000b2";
const TOKEN = "0x00000000000000000000000000000000000000c3";

function checkout(change: {
  type?: "one_time" | "subscription";
  scheme?: "eip2612" | "permit2" | "dai-permit";
  trialSeconds?: number;
  state?: Partial<PayableCheckout["state"]>;
  coupon?: PayableCheckout["coupon"];
}): PayableCheckout {
  return {
    id: "3f0f0a52-0f5e-4b7e-9f3a-111111111111",
    productId: "3f0f0a52-0f5e-4b7e-9f3a-222222222222",
    type: change.type ?? "one_time",
    livemode: true,
    quantity: 1,
    state: {
      status: "viewed",
      amount: "10000000",
      subtotalAmount: "10000000",
      discountAmount: null,
      taxAmount: null,
      taxRateBps: null,
      taxLabel: null,
      tokenSymbol: "USDC",
      merchantWallet: "0x00000000000000000000000000000000000000D4",
      maxFeeBps: 50,
      expiresAt: "2027-01-01T00:30:00Z",
      ...change.state,
    },
    coupon: change.coupon ?? null,
    token: {
      symbol: "USDC",
      name: "USD Coin",
      decimals: 6,
      address: TOKEN,
      scheme: change.scheme ?? "eip2612",
      eip712Version: "2",
    },
    product: {
      name: "Plan",
      description: null,
      billingInterval: change.type === "subscription" ? "monthly" : null,
      trialSeconds: change.trialSeconds ?? 0,
      trialLabel: null,
    },
    network: {
      key: "base",
      name: "Base",
      chainId: 8453,
      explorer: "https://basescan.org",
      gasSymbol: "ETH",
      paymentVault: VAULT,
      subscriptionManager: MANAGER,
    },
    prices: [],
    successUrl: null,
    cancelUrl: null,
    txHash: null,
    subscription: null,
    change: null,
    bill: null,
    takesCoupon: true,
    fields: [],
    buyer: { firstName: "", lastName: "", email: "", phone: "", country: "", taxId: "" },
  };
}

const READS: WalletReads = {
  balance: 100_000_000n,
  permitNonce: 4n,
  allowance: 0n,
  permit2Approval: null,
  permit2Nonce: 0,
};

type TypedData = Parameters<typeof recoverTypedDataAddress>[0];
type Request = Omit<TypedData, "message" | "signature"> & {
  message: Record<string, unknown> & { permitted: { amount: bigint } };
};
type Body = Record<string, unknown> & { intentSignature: Hex; daiPermit: { nonce: string } };

async function signed(order: PayableCheckout, reads: Partial<WalletReads> = {}, firstCharge: Date | null = null) {
  const requests: Request[] = [];
  const body = await signCheckout({
    checkout: order,
    buyer: account.address,
    reads: { ...READS, ...reads },
    firstCharge,
    now: NOW,
    sign: (request) => {
      requests.push(request as unknown as Request);
      return account.signTypedData(request as Parameters<typeof account.signTypedData>[0]);
    },
  });
  return { body: body as Body, approval: requests[0], intent: requests[1], requests };
}

describe("signCheckout", () => {
  it("approves exactly the amount for one payment, for half an hour", async () => {
    const { body, approval, intent } = await signed(checkout({}));
    expect(approval.message).toMatchObject({ spender: VAULT, value: 10_000_000n, nonce: 4n });
    expect(approval.message.deadline).toBe(BigInt(NOW_S + 1800));
    expect(intent.message).toMatchObject({ amount: 10_000_000n, maxFeeBps: 50n, flow: 1 });
    expect(body).toMatchObject({ permitValue: "10000000", networkKey: "base", acceptPaid: true });
    expect(body.v === 27 || body.v === 28).toBe(true);
    expect(await recoverTypedDataAddress({ ...intent, signature: body.intentSignature } as TypedData)).toBe(
      account.address,
    );
  });

  it("signs for a trial longer than the trial and its retries", async () => {
    const days14 = 14 * 86_400;
    const order = checkout({ type: "subscription", trialSeconds: days14 });
    const { body, approval, intent } = await signed(order, {}, new Date((NOW_S + days14) * 1000));
    const deadline = BigInt(NOW_S + days14 + TRIAL_RETRY_SECONDS);
    expect(approval.message.deadline).toBe(deadline);
    expect(intent.message.deadline).toBe(deadline);
    expect(body.acceptPaid).toBe(false);
  });

  it("signs a short deadline when the buyer pays instead of taking the trial", async () => {
    const order = checkout({ type: "subscription", trialSeconds: 86_400 });
    const { body } = await signed(order);
    expect(body).toMatchObject({ deadline: String(NOW_S + 1800), acceptPaid: true });
  });

  it("adds a subscription to what the wallet's others still need", async () => {
    const { body, approval, intent } = await signed(checkout({ type: "subscription" }), {
      allowance: 100_000_000_000n,
    });
    expect(approval.message).toMatchObject({ spender: MANAGER, value: 110_000_000_000n });
    expect(intent.message.permitValue).toBe(110_000_000_000n);
    expect(intent.message.interval).toBe(2_592_000n);
    expect(body.permitValue).toBe("110000000000");
  });

  it("uses Permit2's own counter for a second subscription", async () => {
    const order = checkout({ type: "subscription", scheme: "permit2" });
    const { body, approval, intent } = await signed(order, {
      permit2Approval: maxUint256,
      permit2Nonce: 1,
      allowance: 5_000n,
    });
    expect(approval.message.details).toMatchObject({ nonce: 1, amount: 10_000_005_000n });
    expect(approval.message.sigDeadline).toBe(intent.message.deadline);
    expect(body.permit2Allowance).toMatchObject({ nonce: 1, amount: "10000005000" });
    expect(intent.message.flow).toBe(2);
  });

  it("takes a new random number for each single Permit2 payment", async () => {
    const order = checkout({ scheme: "permit2" });
    const [a, b] = [await signed(order), await signed(order)];
    expect(a.body.permit2Nonce).not.toBe(b.body.permit2Nonce);
    expect(a.approval.message.permitted.amount).toBe(10_000_000n);
  });

  it("signs DAI's own permit", async () => {
    const { body, approval, intent } = await signed(checkout({ scheme: "dai-permit" }));
    expect(approval.message).toMatchObject({ holder: account.address, allowed: true, nonce: 4n });
    expect(body.daiPermit.nonce).toBe("4");
    expect(intent.message.flow).toBe(3);
  });

  it("signs the full price and the discount for a coupon on the first payments", async () => {
    const { intent } = await signed(
      checkout({
        type: "subscription",
        trialSeconds: 86_400,
        coupon: { duration: "repeating", durationInCycles: 3 },
        state: { amount: "8000000", discountAmount: "2000000" },
      }),
      {},
      new Date((NOW_S + 86_400) * 1000),
    );
    expect(intent.primaryType).toBe("SubscriptionIntentDiscount");
    expect(intent.message).toMatchObject({
      amount: 10_000_000n,
      discountAmount: 2_000_000n,
      discountCycles: 3n,
    });
  });

  it("signs the lowered price when a coupon is used on a single purchase", async () => {
    const { approval, intent } = await signed(
      checkout({
        coupon: { duration: "once", durationInCycles: null },
        state: { amount: "9000000", discountAmount: "1000000" },
      }),
    );
    expect(approval.message.value).toBe(9_000_000n);
    expect(intent.message.amount).toBe(9_000_000n);
  });

  it("asks for nothing when the fee ceiling is missing", async () => {
    const sign = vi.fn();
    await expect(
      signCheckout({
        checkout: checkout({ state: { maxFeeBps: null } }),
        buyer: account.address,
        reads: READS,
        firstCharge: null,
        now: NOW,
        sign,
      }),
    ).rejects.toThrow(/can no longer be paid/);
    expect(sign).not.toHaveBeenCalled();
  });
});

describe("needsApproval", () => {
  const permit2 = (type: "one_time" | "subscription", permit2Approval: bigint | null) =>
    needsApproval(checkout({ type, scheme: "permit2" }), { ...READS, permit2Approval });

  it("is needed by a wallet that never let Permit2 use the coin", () => {
    expect(permit2("one_time", 0n)).toBe(true);
    expect(permit2("one_time", 10_000_000n)).toBe(false);
  });
  it("must cover the later payments of a subscription too", () => {
    expect(permit2("subscription", 10_000_000n)).toBe(true);
    expect(permit2("subscription", maxUint256)).toBe(false);
  });
  it("is not needed by a coin with its own permit", () => {
    expect(permit2("one_time", null)).toBe(false);
  });
});

describe("readWallet", () => {
  const reader = (answers: Record<string, unknown>) => ({
    readContract: vi.fn(async (call: { address: string; functionName: string }) => {
      const key = `${call.address === PERMIT2_ADDRESS ? "permit2." : ""}${call.functionName}`;
      if (!(key in answers)) throw new Error(`unexpected read ${key}`);
      return answers[key];
    }),
  });
  const read = (order: PayableCheckout, answers: Record<string, unknown>) =>
    readWallet(reader(answers) as unknown as Parameters<typeof readWallet>[0], order, account.address, NOW);

  it("does not ask a coin without a permit for its counter", async () => {
    const reads = await read(checkout({ scheme: "permit2" }), { balanceOf: 7n, allowance: 0n });
    expect(reads).toMatchObject({ balance: 7n, permit2Approval: 0n, permitNonce: 0n });
  });

  it("ignores a Permit2 allowance that has run out, but keeps its counter", async () => {
    const order = checkout({ type: "subscription", scheme: "permit2" });
    const answers = { balanceOf: 7n, allowance: maxUint256 };
    const running = { ...answers, "permit2.allowance": [500n, NOW_S + 10, 3] };
    const ended = { ...answers, "permit2.allowance": [500n, NOW_S - 10, 3] };
    expect(await read(order, running)).toMatchObject({ allowance: 500n, permit2Nonce: 3 });
    expect(await read(order, ended)).toMatchObject({ allowance: 0n, permit2Nonce: 3 });
  });
});
