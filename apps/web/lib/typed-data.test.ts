import { readFileSync } from "node:fs";
import path from "node:path";
import { concatHex, numberToHex, recoverTypedDataAddress, size, sliceHex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";
import {
  backupPayerAuth,
  backupPayerConsent,
  discountedSubscriptionIntent,
  isCanonicalSignature,
  packIntentSignature,
  paymentDeadline,
  paymentIntent,
  sessionHashes,
  sessionIntentNonce,
  splitSignature,
  subscriptionAllowance,
  subscriptionIntent,
  subscriptionTerms,
  trialDeadline,
} from "./typed-data";

const A = "0x1111111111111111111111111111111111111111" as const;
const B32 = `0x${"ab".repeat(32)}` as const;
const contract = { chainId: 1, contract: A };
const intent = {
  buyer: A,
  token: A,
  merchant: A,
  amount: 5n,
  productId: B32,
  customerId: B32,
  maxFeeBps: 50n,
  nonce: 1n,
  deadline: 2n,
};
const sub = { ...contract, ...intent, settlement: "eip2612", interval: 60n, permitValue: 9n } as const;

const source = (name: string) =>
  readFileSync(path.resolve(__dirname, `../../../packages/contracts/src/${name}.sol`), "utf8");

describe("messages match the typehashes in the contracts", () => {
  const cases = {
    PaymentVault: [paymentIntent({ ...contract, ...intent, settlement: "permit2" })],
    SubscriptionManager: [
      subscriptionIntent(sub),
      discountedSubscriptionIntent({ ...sub, discount: { amount: 1n, cycles: 3n } }),
      backupPayerAuth({ ...contract, subscriptionId: 1n, backup: A, nonce: 1n, deadline: 2n }),
      backupPayerConsent({
        ...contract,
        subscriptionId: 1n,
        subscriber: A,
        token: A,
        maxAmount: 1n,
        nonce: 1n,
        deadline: 2n,
      }),
    ],
  };
  for (const [name, messages] of Object.entries(cases)) {
    for (const data of messages) {
      it(`${name}: ${data.primaryType}`, () => {
        const fields = Object.values(data.types)[0] as readonly { name: string; type: string }[];
        const encoded = `${data.primaryType}(${fields.map((f) => `${f.type} ${f.name}`).join(",")})`;
        expect(source(name)).toContain(`"${encoded}"`);
        expect(source(name)).toContain(`EIP712("${data.domain.name}", "${data.domain.version}")`);
        expect(Object.keys(data.message)).toEqual(fields.map((f) => f.name));
      });
    }
  }
});

describe("signatures", () => {
  const account = privateKeyToAccount(`0x${"01".repeat(32)}`);

  it("packs the signature and the nonce into 97 bytes, with v as 27 or 28", async () => {
    const data = paymentIntent({ ...contract, ...intent, settlement: "eip2612" });
    const signature = await account.signTypedData(data);
    const { r, s, v } = splitSignature(signature);
    const zeroBased = concatHex([r, s, numberToHex(v - 27, { size: 1 })]);

    const packed = packIntentSignature(zeroBased, 7n);
    expect(size(packed)).toBe(97);
    expect(sliceHex(packed, 0, 65)).toBe(signature);
    expect(BigInt(sliceHex(packed, 65))).toBe(7n);
    expect(await recoverTypedDataAddress({ ...data, signature })).toBe(account.address);
  });

  it("spots the mirrored signature the contracts refuse", async () => {
    const signature = await account.signTypedData(
      paymentIntent({ ...contract, ...intent, settlement: "eip2612" }),
    );
    const { r, s, v } = splitSignature(signature);
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const mirrored = concatHex([
      r,
      numberToHex(n - BigInt(s), { size: 32 }),
      numberToHex(v === 27 ? 28 : 27, { size: 1 }),
    ]);
    expect(isCanonicalSignature(signature)).toBe(true);
    expect(isCanonicalSignature(mirrored)).toBe(false);
  });

  it("refuses the long signatures of contract wallets", () => {
    expect(() => splitSignature(`0x${"aa".repeat(120)}`)).toThrow(/not supported/);
  });
});

describe("rules", () => {
  it("ties the nonce to the checkout", () => {
    expect(sessionIntentNonce("a")).toBe(sessionIntentNonce("a"));
    expect(sessionIntentNonce("a")).not.toBe(sessionIntentNonce("b"));
    expect(sessionIntentNonce("a")).toBe(BigInt(sessionHashes({ id: "a", productId: "p" }).customerId));
  });

  it("keeps a trial signature alive past the last retry", () => {
    const end = new Date("2027-01-01T00:00:00Z");
    const lastRetry = end.getTime() / 1000 + (24 + 72 + 168) * 3600;
    expect(Number(trialDeadline(end))).toBeGreaterThan(lastRetry);
    expect(paymentDeadline(end)).toBe(BigInt(end.getTime() / 1000 + 1800));
  });

  it("adds a new subscription to what is already approved", () => {
    expect(subscriptionAllowance(100n, 5_000n)).toBe(105_000n);
    expect(subscriptionAllowance(1n, 2n ** 256n - 1n)).toBe(2n ** 160n - 1n);
  });

  it("splits a coupon for the first charges into full price and discount", () => {
    // 10.00 minus 10 %, plus 21 % tax: 10.89 now, 12.10 later.
    const session = { amount: 10_890_000n, subtotalAmount: 10_000_000n, taxRateBps: 2100 };
    const plain = { amount: 10_890_000n, discount: null };
    expect(subscriptionTerms(session, null)).toEqual(plain);
    expect(subscriptionTerms(session, { duration: "forever", durationInCycles: null })).toEqual(plain);
    for (const [coupon, cycles] of [
      [{ duration: "once", durationInCycles: null }, 1n],
      [{ duration: "repeating", durationInCycles: 3 }, 3n],
    ] as const) {
      expect(subscriptionTerms(session, coupon)).toEqual({
        amount: 12_100_000n,
        discount: { amount: 1_210_000n, cycles },
      });
    }
  });
});
