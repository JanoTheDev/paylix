/** The relay route against a real Postgres and a chain node that misbehaves on demand. */
import { randomInt, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  getAddress,
  type Hex,
  keccak256,
  parseTransaction,
  stringToBytes,
  toFunctionSelector,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { releaseRelay } from "@paylix/db/relay-state";
import { withRelayerNonce } from "@paylix/db/relayer-queue";
import {
  checkoutSessions,
  couponRedemptions,
  coupons,
  customers,
  paymentLinks,
  paymentRequests,
  products,
  subscriptions,
  webhookDeliveries,
  webhooks,
} from "@paylix/db/schema";
import { startNode } from "./relay-node";
import { call, db, makeCustomer, makePayment, makeProduct, makeTeam, TEST_DB, type Team } from "./setup";

const node = await startNode();
const VAULT = "0x0000000000000000000000000000000000000789" as const;
const MANAGER = "0x0000000000000000000000000000000000000123" as const;
const USDC = "0x0000000000000000000000000000000000000456" as const;
const MERCHANT = getAddress("0x00000000000000000000000000000000000000aa");
const DAY = 86_400;
Object.assign(process.env, {
  NEXT_PUBLIC_NETWORK: "base-sepolia",
  NEXT_PUBLIC_MOCK_USDC_ADDRESS: USDC,
  BASE_SEPOLIA_RPC_URL: node.url,
  BASE_SEPOLIA_PAYMENT_VAULT: VAULT,
  BASE_SEPOLIA_SUBSCRIPTION_MANAGER: MANAGER,
  RELAYER_PRIVATE_KEY: generatePrivateKey(),
});

const { POST } = await import("@/app/api/checkout/[id]/relay/route");
const { createRelayerClient, safeMessage, settleRelay } = await import("@/lib/relayer");
const { resolveDeploymentForMode } = await import("@/lib/deployment");
const { SUBSCRIPTION_MANAGER_ABI } = await import("@/lib/contracts");
const typed = await import("@/lib/typed-data");
const { clearContractVersionCache } = await import("@/lib/contract-version");
const { clearPlatformFeeCache } = await import("@/app/api/_shared/platform-fee");
const { __clearAllBuckets } = await import("@/lib/rate-limit");

const { termsOf } = await import("@/app/api/checkout/[id]/relay/terms");

type Session = typeof checkoutSessions.$inferSelect;
let team: Team;

const newBuyer = () => privateKeyToAccount(generatePrivateKey());
type Buyer = ReturnType<typeof newBuyer>;

async function makeSession(
  values: Partial<typeof checkoutSessions.$inferInsert> = {},
  product: Parameters<typeof makeProduct>[1] = {},
): Promise<Session> {
  const { id: productId } = values.productId
    ? { id: values.productId }
    : await makeProduct(team, product);
  const [session] = await db
    .insert(checkoutSessions)
    .values({
      organizationId: team.id,
      livemode: false,
      productId,
      merchantWallet: MERCHANT,
      amount: 10_000_000n,
      subtotalAmount: 10_000_000n,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      maxFeeBps: 50,
      expiresAt: new Date(Date.now() + 30 * 60_000),
      ...values,
    })
    .returning();
  return session;
}

const PLAN = { type: "subscription", billingInterval: "monthly" } as const;
const TRIAL = { ...PLAN, trialDays: 14 } as const;
const makePlan = (values: Parameters<typeof makeSession>[0] = {}, product: object = PLAN) =>
  makeSession({ type: "subscription", buyerEmail: `${randomUUID()}@shop.test`, ...values }, product);

/** Signs as the page does; `change` signs something else than the checkout says. */
async function sign(
  session: Session,
  buyer: Buyer,
  change: Record<string, unknown> = {},
  discount?: { amount: bigint; cycles: bigint },
) {
  const plan = session.type === "subscription";
  const amount = session.amount + (discount?.amount ?? 0n);
  const terms = {
    chainId: 84532,
    contract: plan ? MANAGER : VAULT,
    settlement: "eip2612" as const,
    buyer: buyer.address,
    token: USDC,
    merchant: MERCHANT,
    amount,
    ...typed.sessionHashes(session),
    maxFeeBps: 50n,
    nonce: typed.sessionIntentNonce(session.id),
    deadline: typed.paymentDeadline(),
    interval: BigInt(30 * DAY),
    permitValue: plan ? amount * 1000n : amount,
    ...change,
  };
  const message = !plan
    ? typed.paymentIntent(terms)
    : discount
      ? typed.discountedSubscriptionIntent({ ...terms, discount })
      : typed.subscriptionIntent(terms);
  return {
    buyer: buyer.address,
    deadline: terms.deadline.toString(),
    permitValue: terms.permitValue.toString(),
    v: 27,
    r: `0x${"1".repeat(64)}`,
    s: `0x${"2".repeat(64)}`,
    intentSignature: await buyer.signTypedData(message as never),
    networkKey: "base-sepolia",
    tokenSymbol: "USDC",
  };
}

const trialEnd = (days = 14) => new Date(Date.now() + days * DAY * 1000);
const signTrial = (session: Session, buyer: Buyer, change = {}) =>
  sign(session, buyer, { deadline: typed.trialDeadline(trialEnd()), ...change });

/** Sends as the page does, with the key of the buyer's link. */
async function relay(session: Session, body: unknown, headers: Record<string, string> = {}) {
  __clearAllBuckets();
  // Every buyer has an address of their own, as behind the proxy.
  const ip = `10.0.${randomInt(256)}.${randomInt(256)}`;
  const response = await call(POST, {
    params: { id: session.id },
    body,
    headers: { "x-forwarded-for": ip, "x-checkout-key": session.clientSecret, ...headers },
  });
  const text = await response.text();
  // Whatever happens, the RPC address with its key stays inside.
  expect(text).not.toMatch(/secret-rpc-key|127\.0\.0\.1/);
  return { status: response.status, code: undefined, ...flat(JSON.parse(text)) };
}
const flat = (body: { error?: { code: string } }) =>
  ({ ...body, code: body.error?.code }) as {
    code?: string;
    txHash?: Hex;
    trial?: boolean;
    subscriptionId?: string;
    portalToken?: string | null;
    customerUuid?: string | null;
  };

async function pay(session: Session, buyer = newBuyer(), extra = {}) {
  return relay(session, { ...(await sign(session, buyer)), ...extra });
}

const reload = async ({ id }: { id: string }) =>
  (await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, id)))[0];
const uses = async (id: string) =>
  (await db.select().from(coupons).where(eq(coupons.id, id)))[0].redemptionCount;

async function makeCoupon(values: Partial<typeof coupons.$inferInsert> = {}) {
  const [row] = await db
    .insert(coupons)
    .values({
      organizationId: team.id,
      livemode: false,
      code: randomUUID(),
      type: "percent",
      percentOff: 10,
      duration: "forever",
      ...values,
    })
    .returning();
  return row;
}

/** A subscription the buyer already has. */
async function makeOld(
  productId: string,
  customerId: string,
  buyer: Buyer,
  values: Partial<typeof subscriptions.$inferInsert> = {},
) {
  const [row] = await db
    .insert(subscriptions)
    .values({
      productId,
      organizationId: team.id,
      livemode: false,
      customerId,
      subscriberAddress: buyer.address,
      contractAddress: MANAGER,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      status: "active",
      ...values,
    })
    .returning();
  return row;
}

describe.skipIf(!TEST_DB)("POST /api/checkout/[id]/relay", () => {
  beforeAll(async () => {
    team = await makeTeam();
  });
  beforeEach(() => {
    node.reset();
    clearPlatformFeeCache();
  });
  afterAll(() => node.close());

  describe("payment", () => {
    it("sends exactly what the checkout says and stores the hash", async () => {
      const session = await makeSession();
      const buyer = newBuyer();
      const { status, txHash } = await pay(session, buyer);
      expect(status).toBe(200);

      const stored = await reload(session);
      expect(stored).toMatchObject({ status: "relaying", relayTxHash: txHash, relayInFlightAt: null });
      expect(keccak256(stored.relayRawTx as Hex)).toBe(txHash);

      const { functionName, args } = node.call(txHash!);
      expect(functionName).toBe("createPaymentWithPermit");
      expect(args![0]).toMatchObject({
        buyer: buyer.address,
        token: "0x0000000000000000000000000000000000000456",
        merchant: MERCHANT,
        amount: 10_000_000n,
        customerId: keccak256(stringToBytes(session.id)),
        maxFeeBps: 50n,
      });
      expect((args![2] as string).length).toBe(2 + 97 * 2);
    });

    it("refuses a signature over other terms before asking the network", async () => {
      const session = await makeSession();
      const buyer = newBuyer();
      for (const change of [
        { amount: 1n },
        { merchant: buyer.address },
        { token: buyer.address },
        { chainId: 1 },
        { nonce: 1n },
        { customerId: keccak256("0x01") },
        { contract: MANAGER },
      ]) {
        const answer = await relay(session, await sign(session, buyer, change));
        expect(answer).toMatchObject({ status: 400, code: "invalid_signature" });
      }
      const stranger = { ...(await sign(session, buyer)), buyer: newBuyer().address };
      expect((await relay(session, stranger)).code).toBe("invalid_signature");
      expect(node.attempts).toBe(0);
      expect(await reload(session)).toMatchObject({ relayTxHash: null, relayInFlightAt: null });
    });

    it("sends one transaction when two tabs pay at once", async () => {
      const session = await makeSession();
      const answers = await Promise.all([pay(session), pay(session), pay(session)]);
      expect(answers.filter((a) => a.status === 200)).toHaveLength(1);
      expect(node.attempts).toBe(1);
      const late = await pay(session);
      expect(late).toMatchObject({ status: 409, code: "session_already_relayed" });
      expect(late.txHash).toBe((await reload(session)).relayTxHash);
    });

    it("gives 12 buyers in the same second a nonce of their own", async () => {
      const sessions = await Promise.all(Array.from({ length: 12 }, () => makeSession()));
      const answers = await Promise.all(sessions.map((s) => pay(s)));
      expect(answers.map((a) => a.status)).toEqual(Array(12).fill(200));
      const nonces = answers.map((a) => node.sent.get(a.txHash!)!.nonce);
      expect(new Set(nonces).size).toBe(12);
    });

    it("signs again when another program used the nonce", async () => {
      const session = await makeSession();
      const { txHash: before } = await pay(await makeSession());
      const taken = node.sent.get(before!)!.nonce + 1;
      node.takenNonces.add(taken);
      node.attempts = 0;
      const { status, txHash } = await pay(session);
      expect(status).toBe(200);
      expect(node.attempts).toBe(2);
      expect(node.sent.get(txHash!)!.nonce).toBe(taken + 1);
      expect((await reload(session)).relayTxHash).toBe(txHash);
    });

    it("keeps two processes apart", async () => {
      const wallet = { chainId: 84532, address: newBuyer().address };
      vi.resetModules();
      const other = await import("@paylix/db/relayer-queue");
      expect(other.withRelayerNonce).not.toBe(withRelayerNonce);
      const used: number[] = [];
      const send = async (nonce: number) => {
        await new Promise((r) => setTimeout(r, 5));
        used.push(nonce);
      };
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          (i % 2 ? other : { withRelayerNonce }).withRelayerNonce(db, wallet, async () => 7, send),
        ),
      );
      expect(used).toEqual(Array.from({ length: 20 }, (_, i) => 7 + i));
    });

    it("never signs a second payment after a timeout", async () => {
      const session = await makeSession();
      node.mode = "silent";
      const { status, txHash } = await pay(session);
      expect(status).toBe(200);
      expect(node.sent.has(txHash!)).toBe(true);
      node.mode = "accept";
      expect(await pay(session)).toMatchObject({ code: "session_already_relayed", txHash });
      expect([...node.sent.keys()].filter((h) => h === txHash)).toHaveLength(1);
    });

    it("sends lost bytes again, the same ones", async () => {
      const session = await makeSession();
      node.mode = "lose";
      const { txHash } = await pay(session);
      expect(node.sent.has(txHash!)).toBe(false);
      node.mode = "accept";
      expect(await settleRelay(session.id)).toBe("pending");
      expect(node.sent.has(txHash!)).toBe(true);
      node.mine(txHash!);
      expect(await settleRelay(session.id)).toBe("confirmed");
    });

    it("frees nothing while the chain cannot be read", async () => {
      const session = await makeSession();
      const { txHash } = await pay(session);
      node.down = true;
      expect(await settleRelay(session.id)).toBe("pending");
      expect((await reload(session)).relayTxHash).toBe(txHash);
    });

    it("lets the buyer sign again after a revert", async () => {
      const session = await makeSession();
      const buyer = newBuyer();
      const first = await pay(session, buyer);
      node.mine(first.txHash!, false);
      const second = await pay(session, buyer);
      expect(second.status).toBe(200);
      expect(second.txHash).not.toBe(first.txHash);
    });

    it("ends the lock once the signature is too old to land", async () => {
      const session = await makeSession();
      node.mode = "lose";
      await pay(session);
      await db
        .update(checkoutSessions)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(checkoutSessions.id, session.id));
      expect(await settleRelay(session.id)).toBe("pending");
      node.time += 2 * 3600;
      expect(await settleRelay(session.id)).toBe("dropped");
      // Not "expired" yet: closing it is up to the sweep, which sends the event.
      expect(await reload(session)).toMatchObject({ status: "viewed", relayTxHash: null });
      expect((await pay(session)).code).toBe("session_expired");
    });

    it("takes over a lock that died, but not a fresh one", async () => {
      const session = await makeSession({ relayInFlightAt: new Date() });
      expect((await pay(session)).code).toBe("relay_in_flight");
      await db
        .update(checkoutSessions)
        .set({ relayInFlightAt: new Date(Date.now() - 61_000) })
        .where(eq(checkoutSessions.id, session.id));
      expect((await pay(session)).status).toBe(200);
    });

    it("answers with plain codes and frees the checkout when nothing was sent", async () => {
      const cases: [string, number, () => void][] = [
        ["insufficient_balance", 409, () => (node.balance = 1n)],
        ["contracts_outdated", 503, () => (node.version = "")],
        ["fee_above_signed_max", 409, () => (node.fee = 51n)],
        ["gasless_unavailable", 503, () => (node.refuse = "Gasless paused")],
        ["relay_failed", 502, () => (node.refuse = "Token not accepted")],
        ["network_unreachable", 503, () => (node.down = true)],
        ["gasless_unavailable", 503, () => (node.mode = "broke")],
      ];
      for (const [code, status, prepare] of cases) {
        node.reset();
        clearPlatformFeeCache();
        clearContractVersionCache();
        prepare();
        const session = await makeSession();
        expect(await pay(session)).toMatchObject({ code, status });
        expect(await reload(session)).toMatchObject({ relayTxHash: null, relayInFlightAt: null });
      }
    });

    it("does not pay for a transaction of any size", async () => {
      node.gas = 2_000_001;
      const session = await makeSession();
      expect((await pay(session)).code).toBe("relay_failed");
      expect(node.attempts).toBe(0);
      node.gas = 2_000_000;
      expect((await pay(session)).status).toBe(200);
    });

    it("sends no more for a wallet than it holds, however many checkouts it signs", async () => {
      const buyer = newBuyer();
      const sessions = await Promise.all([makeSession(), makeSession(), makeSession()]);
      node.balance = 25_000_000n;
      const answers = await Promise.all(sessions.map((session) => pay(session, buyer)));
      expect(answers.map((a) => a.code ?? a.status).sort()).toEqual([200, 200, "insufficient_balance"]);
      expect(node.attempts).toBe(2);
      // Others are not held up, and neither is this one once a payment has failed.
      expect((await pay(await makeSession())).status).toBe(200);
      node.mine(answers.find((a) => a.txHash)!.txHash!, false);
      const refused = sessions[answers.findIndex((a) => a.code)];
      expect((await pay(refused, buyer)).status).toBe(200);
    });

    it("refuses checkouts that cannot be paid", async () => {
      const cases: [string, Parameters<typeof makeSession>[0]][] = [
        ["session_expired", { expiresAt: new Date(Date.now() - 1000) }],
        ["session_not_payable", { status: "completed" }],
        ["payout_wallet_error", { merchantWallet: `0x${"0".repeat(40)}` }],
        ["country_required", { collectCountry: true }],
        ["fee_ceiling_missing", { maxFeeBps: null }],
        ["currency_not_selected", { networkKey: null, tokenSymbol: null }],
      ];
      for (const [code, values] of cases) {
        expect((await pay(await makeSession(values))).code).toBe(code);
      }
      const known = await makeSession();
      const body = await sign(known, newBuyer());
      expect((await relay({ ...known, id: "nope" }, body)).status).toBe(404);
      expect(node.attempts).toBe(0);
    });

    it("waits for a product change that is being saved, and judges by the new plan", async () => {
      const session = await makePlan();
      const product = eq(products.id, session.productId);
      let paying!: ReturnType<typeof pay>;
      await db.transaction(async (tx) => {
        await tx.update(products).set({ billingInterval: "yearly" }).where(product);
        paying = pay(session);
        await new Promise((r) => setTimeout(r, 1500));
      });
      // Signed for a month: sending it would be a payment the indexer refuses.
      expect(await paying).toMatchObject({ status: 400, code: "invalid_signature" });
      expect(await reload(session)).toMatchObject({ relayTxHash: null, relayInFlightAt: null });
      expect(node.attempts).toBe(0);
    });

    it("refuses a wallet that already paid this checkout on chain", async () => {
      const session = await makeSession();
      const buyer = newBuyer();
      const nonce = typed.sessionIntentNonce(session.id).toString(16).padStart(64, "0");
      node.usedNonces.add(buyer.address.slice(2).toLowerCase().padStart(64, "0") + nonce);
      expect((await pay(session, buyer)).code).toBe("session_already_relayed");
      expect(node.attempts).toBe(0);
    });

    it("pays an abandoned checkout and counts a link's payments", async () => {
      const { id: productId } = await makeProduct(team);
      const [link] = await db
        .insert(paymentLinks)
        .values({ organizationId: team.id, livemode: false, productId, name: "x", maxRedemptions: 2 })
        .returning();
      const sessions = await Promise.all(
        Array.from({ length: 6 }, () =>
          makeSession({ productId, paymentLinkId: link.id, status: "abandoned" }),
        ),
      );
      const codes = (await Promise.all(sessions.map((s) => pay(s)))).map((a) => a.code ?? "paid");
      expect(codes.filter((c) => c === "paid")).toHaveLength(2);
      expect(codes.filter((c) => c === "link_exhausted")).toHaveLength(4);
    });
  });

  describe("bills", () => {
    const makeBill = async (amount = 10_000_000n) => {
      const [bill] = await db
        .insert(paymentRequests)
        .values({
          organizationId: team.id,
          livemode: false,
          tokenHash: randomUUID(),
          lines: [],
          subtotalAmount: amount,
          amount,
          networkKey: "base-sepolia",
          tokenSymbol: "USDC",
        })
        .returning();
      return bill;
    };

    it("takes one payment from two windows, and the next one after a failure", async () => {
      const bill = await makeBill();
      const windows = await Promise.all([1, 2, 3].map(() => makeSession({ paymentRequestId: bill.id })));
      const answers = await Promise.all(windows.map((s) => pay(s)));
      expect(answers.map((a) => a.code ?? "sent").sort()).toEqual(["invalid_state", "invalid_state", "sent"]);
      expect(node.attempts).toBe(1);
      const paid = answers.findIndex((a) => a.status === 200);
      node.mine(answers[paid].txHash!, false);
      expect(await settleRelay(windows[paid].id)).toBe("reverted");
      expect((await pay(windows[(paid + 1) % 3])).status).toBe(200);
    });

    it("refuses a bill that was withdrawn or changed", async () => {
      const changed = await makeBill(11_000_000n);
      expect((await pay(await makeSession({ paymentRequestId: changed.id }))).code).toBe("invalid_state");
      const bill = await makeBill();
      const session = await makeSession({ paymentRequestId: bill.id });
      await db.update(paymentRequests).set({ status: "void" }).where(eq(paymentRequests.id, bill.id));
      expect((await pay(session)).code).toBe("invalid_state");
      expect(await reload(session)).toMatchObject({ relayTxHash: null, relayInFlightAt: null });
      expect(node.attempts).toBe(0);
    });
  });

  it("frees the subscription a dead payment was to replace, unless a charge is out", async () => {
    const until = new Date(Date.now() + 30 * 60_000);
    for (const [lastChargeTxHash, expected] of [[null, null], ["0xabc", until]] as const) {
      const session = await makePlan();
      const customer = await makeCustomer(team, { walletAddress: newBuyer().address });
      const [old] = await db
        .insert(subscriptions)
        .values({
          productId: session.productId,
          organizationId: team.id,
          livemode: false,
          customerId: customer.id,
          subscriberAddress: customer.walletAddress!,
          contractAddress: MANAGER,
          networkKey: "base-sepolia",
          tokenSymbol: "USDC",
          status: "past_due",
          chargeLeaseUntil: until,
          lastChargeTxHash,
        })
        .returning();
      await db
        .update(checkoutSessions)
        .set({ status: "relaying", relayTxHash: "0x01", replacesSubscriptionId: old.id })
        .where(eq(checkoutSessions.id, session.id));
      expect(await db.transaction((tx) => releaseRelay(tx, session.id, "0x01"))).toBe(true);
      const [after] = await db.select().from(subscriptions).where(eq(subscriptions.id, old.id));
      expect(after.chargeLeaseUntil).toEqual(expected);
    }
  });

  describe("coupons", () => {
    const withCoupon = (id: string) =>
      makeSession({ appliedCouponId: id, amount: 9_000_000n, discountAmount: 1_000_000n, discountCents: 100 });

    it("holds the limit with 20 buyers at once and announces nothing yet", async () => {
      const [hook] = await db
        .insert(webhooks)
        .values({
          organizationId: team.id,
          livemode: false,
          url: "https://shop.test",
          secret: "s",
          events: ["coupon.redeemed"],
        })
        .returning();
      const coupon = await makeCoupon({ maxRedemptions: 3 });
      const sessions = await Promise.all(Array.from({ length: 20 }, () => withCoupon(coupon.id)));
      const answers = await Promise.all(sessions.map((s) => pay(s)));
      expect(answers.filter((a) => a.status === 200)).toHaveLength(3);
      expect(answers.filter((a) => a.code === "coupon_exhausted")).toHaveLength(17);
      expect(await uses(coupon.id)).toBe(3);
      expect(node.attempts).toBe(3);
      const events = await db
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.webhookId, hook.id));
      // They can still fail; the indexer tells it when they are confirmed.
      expect(events).toHaveLength(0);
    });

    it("gets a payment recorded that keeps the coupon of the subscription it replaces", async () => {
      const { takeLimits } = await import("../../../../packages/indexer/src/limits");
      const buyer = newBuyer();
      const customer = await makeCustomer(team, { walletAddress: buyer.address });
      for (const values of [{ firstTimeCustomerOnly: true }, { isActive: false }]) {
        const coupon = await makeCoupon({ ...values, redemptionCount: 1 });
        const { id: productId } = await makeProduct(team, PLAN);
        await makePayment(team, productId, customer.id);
        const old = await makeOld(productId, customer.id, buyer, {
          status: "past_due",
          appliedCouponId: coupon.id,
        });
        const session = await makePlan({
          productId,
          customerId: customer.customerId,
          appliedCouponId: coupon.id,
          amount: 9_000_000n,
          replacesSubscriptionId: old.id,
        });
        expect((await pay(session, buyer)).status).toBe(200);
        const sent = await reload(session);
        for (const status of ["relaying", "viewed"] as const) {
          const problem = await db.transaction((tx) =>
            takeLimits(tx, { ...sent, status }, buyer.address),
          );
          expect(problem).toBeNull();
        }
        expect(await uses(coupon.id)).toBe(1);
        // Typed again for another plan it is a new use.
        const elsewhere = { ...sent, productId: randomUUID(), status: "viewed" as const };
        const problem = await db.transaction((tx) => takeLimits(tx, elsewhere, buyer.address));
        expect(problem).toMatch(/^The coupon is/);
      }
    });

    it("gives the use back once when the payment fails", async () => {
      const coupon = await makeCoupon({ maxRedemptions: 1 });
      const session = await withCoupon(coupon.id);
      node.mode = "broke";
      await pay(session);
      expect(await uses(coupon.id)).toBe(0);

      node.mode = "accept";
      const { txHash } = await pay(session);
      expect(await uses(coupon.id)).toBe(1);
      node.mine(txHash!, false);
      await Promise.all([settleRelay(session.id), settleRelay(session.id)]);
      expect(await uses(coupon.id)).toBe(0);
      expect(await db.transaction((tx) => releaseRelay(tx, session.id, txHash!))).toBe(false);
      expect(
        await db.select().from(couponRedemptions).where(eq(couponRedemptions.couponId, coupon.id)),
      ).toHaveLength(0);
    });

    it("refuses a coupon that ended after it was applied", async () => {
      for (const values of [{ isActive: false }, { redeemBy: new Date(Date.now() - 1000) }]) {
        const coupon = await makeCoupon(values);
        expect((await pay(await withCoupon(coupon.id))).code).toBe("coupon_exhausted");
      }
    });

    it("sends a repeating coupon as full price and discount", async () => {
      const coupon = await makeCoupon({ duration: "repeating", durationInCycles: 3 });
      const session = await makePlan({ appliedCouponId: coupon.id, amount: 9_000_000n });
      const discount = { amount: 1_000_000n, cycles: 3n };
      const { status, txHash } = await relay(session, await sign(session, newBuyer(), {}, discount));
      expect(status).toBe(200);
      const { functionName, args } = node.call(txHash!);
      expect(functionName).toBe("createSubscriptionWithPermitDiscount");
      expect(args![0]).toMatchObject({
        amount: 10_000_000n,
        discountAmount: 1_000_000n,
        discountCycles: 3n,
      });
    });
  });

  describe("trial", () => {
    it("stores what was signed, charges nothing and puts the approval on chain", async () => {
      const session = await makePlan({ metadata: { plan: "pro" }, taxAmount: 1_000_000n, taxRateBps: 1000 }, TRIAL);
      const buyer = newBuyer();
      const answer = await relay(session, await signTrial(session, buyer));
      expect(answer).toMatchObject({ status: 200, trial: true });
      expect(answer.portalToken).toBeTruthy();
      const [row] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.id, answer.subscriptionId!));
      expect(row).toMatchObject({
        status: "trialing",
        metadata: { plan: "pro" },
        amount: 10_000_000n,
        subtotalCents: 900,
        taxCents: 100,
      });
      const { intent } = row.pendingPermitSignature!;
      expect(intent.signature.length).toBe(2 + 97 * 2);
      expect(BigInt(intent.nonce)).toBe(typed.sessionIntentNonce(session.id));
      // Alive after the last retry, eleven days after the trial.
      expect(intent.deadline).toBeGreaterThan(row.trialEndsAt!.getTime() / 1000 + 11 * DAY - 1);
      expect(await reload(session)).toMatchObject({ status: "completed", subscriptionId: row.id });
      expect(node.attempts).toBe(1);
      const { to, data } = parseTransaction([...node.sent.values()].at(-1)!.raw as `0x02${string}`);
      expect(to).toBe(USDC);
      expect(data!.slice(0, 10)).toBe(toFunctionSelector("permit(address,address,uint256,uint256,uint8,bytes32,bytes32)"));
    });

    it("starts the trial although the approval could not be sent", async () => {
      node.mode = "broke";
      const session = await makePlan({}, TRIAL);
      expect((await relay(session, await signTrial(session, newBuyer()))).trial).toBe(true);
    });

    it("asks for an email address, and not a throwaway one", async () => {
      for (const [buyerEmail, code] of [
        [null, "email_required"],
        ["a@mailinator.com", "disposable_email"],
      ]) {
        const session = await makePlan({ buyerEmail }, TRIAL);
        expect((await relay(session, await signTrial(session, newBuyer()))).code).toBe(code);
        expect(await reload(session)).toMatchObject({ relayInFlightAt: null, status: "active" });
      }
    });

    it("knows a buyer by customer id or email with another wallet", async () => {
      const { id: productId } = await makeProduct(team, TRIAL);
      const email = `${randomUUID()}@shop.test`;
      const known = await makeCustomer(team, { walletAddress: null, email });
      const first = await makePlan({ productId, customerId: known.customerId, buyerEmail: email });
      expect((await relay(first, await signTrial(first, newBuyer()))).trial).toBe(true);
      for (const values of [{ customerId: known.customerId }, { buyerEmail: email }]) {
        const session = await makePlan({ productId, ...values });
        const answer = await relay(session, await signTrial(session, newBuyer()));
        expect(answer.code).toBe("trial_unavailable");
      }
      const other = await makePlan({ productId });
      expect((await relay(other, await signTrial(other, newBuyer()))).trial).toBe(true);
    });

    it("gives a forger nothing: no row, no customer, no portal token", async () => {
      const session = await makePlan({}, TRIAL);
      const victim = newBuyer();
      const forged = { ...(await signTrial(session, newBuyer())), buyer: victim.address };
      expect(await relay(session, forged)).toMatchObject({ status: 400, code: "invalid_signature" });
      node.permitValid = false;
      const badPermit = await signTrial(session, victim);
      expect((await relay(session, badPermit)).code).toBe("invalid_signature");
      const rows = await db
        .select()
        .from(customers)
        .where(eq(customers.customerId, `anon_${victim.address}`));
      expect(rows).toHaveLength(0);
      expect(await reload(session)).toMatchObject({ status: "active", relayInFlightAt: null });
    });

    it("gives no portal token for a customer whose wallet is another one", async () => {
      const known = await makeCustomer(team, { walletAddress: newBuyer().address, email: "a@shop.test" });
      const session = await makePlan({ customerId: known.customerId }, TRIAL);
      const answer = await relay(session, await signTrial(session, newBuyer()));
      expect(answer).toMatchObject({ status: 200, portalToken: null, customerUuid: null });
    });

    it("opens the portal of a customer without a wallet to the holder of the link", async () => {
      const known = await makeCustomer(team, { walletAddress: null });
      const session = await makePlan({ customerId: known.customerId }, TRIAL);
      const answer = await relay(session, await signTrial(session, newBuyer()));
      expect(answer).toMatchObject({ status: 200, customerUuid: known.id });
      expect(answer.portalToken).toBeTruthy();
    });

    it("gives a public checkout nothing of the customer it names", async () => {
      const customerId = `user_${randomUUID()}`;
      const old = await makePlan({ customerId, status: "expired" }, TRIAL);
      const stranger = newBuyer();
      const named = async () => {
        const [row] = await db.select().from(customers).where(eq(customers.customerId, customerId));
        return row;
      };
      // The second time with a wallet that is already known.
      for (const walletAddress of [null, stranger.address]) {
        const { id: productId } = await makeProduct(team, TRIAL);
        const session = await makePlan({ productId, customerId, restartedFrom: old.id });
        const answer = await relay(session, await signTrial(session, stranger));
        expect(answer).toMatchObject({ status: 200, portalToken: null, customerUuid: null });
        expect((await named()).walletAddress).toBe(walletAddress);
        await db
          .update(customers)
          .set({ walletAddress: stranger.address })
          .where(eq(customers.customerId, customerId));
      }
      await db.update(customers).set({ walletAddress: null }).where(eq(customers.customerId, customerId));
      const own = await makePlan({ customerId }, TRIAL);
      const real = await relay(own, await signTrial(own, newBuyer()));
      expect(real.portalToken).toBeTruthy();
    });

    it("makes a deleted customer a customer again", async () => {
      const buyer = newBuyer();
      const gone = await makeCustomer(team, {
        customerId: `anon_${buyer.address}`,
        walletAddress: buyer.address,
        deletedAt: new Date(),
      });
      const session = await makePlan({}, TRIAL);
      const answer = await relay(session, await signTrial(session, buyer));
      expect(answer).toMatchObject({ status: 200, customerUuid: gone.id });
      const [row] = await db.select().from(customers).where(eq(customers.id, gone.id));
      expect(row.deletedAt).toBeNull();
    });

    it("needs the key of the link, also for a change of plan", async () => {
      const owner = newBuyer();
      const customer = await makeCustomer(team, { walletAddress: owner.address });
      const { id: productId } = await makeProduct(team, PLAN);
      const values = { onChainId: String(randomInt(1e12)), nextChargeDate: trialEnd(20) };
      const old = await makeOld(productId, customer.id, owner, values);
      const change = await makePlan({
        productId,
        customerId: customer.customerId,
        replacesSubscriptionId: old.id,
      });
      for (const session of [change, await makePlan({}, TRIAL)]) {
        const body = await signTrial(session, newBuyer(), { deadline: typed.trialDeadline(trialEnd(20)) });
        const answer = await relay(session, body, { "x-checkout-key": "wrong" });
        expect(answer).toMatchObject({ status: 401, code: "checkout_token_required" });
      }
      const [after] = await db.select().from(subscriptions).where(eq(subscriptions.id, old.id));
      expect(after).toMatchObject({ status: "active", cancelRequestedAt: null });
    });

    it("is refused for a coin whose approval cannot wait", async () => {
      const deployment = { networkKey: "ethereum" } as Parameters<typeof termsOf>[3];
      const session = await makePlan({ networkKey: "ethereum", tokenSymbol: "USDT" }, TRIAL);
      const input = { networkKey: "ethereum", tokenSymbol: "USDT" } as Parameters<typeof termsOf>[2];
      const product = { billingInterval: "monthly", trialDays: 14, trialMinutes: null, coupon: null };
      expect(() => termsOf(session, product, input, deployment, true)).toThrow(/Free trials are not/);
    });

    it("never turns a refused trial into a charge without a new press", async () => {
      const email = `${randomUUID()}@shop.test`;
      const { id: productId } = await makeProduct(team, TRIAL);
      const first = await makePlan({ productId, buyerEmail: email });
      expect((await relay(first, await signTrial(first, newBuyer()))).status).toBe(200);
      await db.update(subscriptions).set({ status: "cancelled" }).where(eq(subscriptions.productId, productId));

      const again = await makePlan({ productId, buyerEmail: email });
      const buyer = newBuyer();
      const trialSignature = await signTrial(again, buyer);
      expect(await relay(again, trialSignature)).toMatchObject({ status: 409, code: "trial_unavailable" });
      // Not even with the flag: that signature was given for a free trial.
      const misused = await relay(again, { ...trialSignature, acceptPaid: true });
      expect(misused.code).toBe("deadline_out_of_window");
      // The one attempt is the first trial's approval.
      expect(node.attempts).toBe(1);

      const paid = await relay(again, { ...(await sign(again, buyer)), acceptPaid: true });
      expect(paid.status).toBe(200);
      expect(node.call(paid.txHash!).functionName).toBe("createSubscriptionWithPermit");
    });

    it("refuses a signature that ends before the trial does", async () => {
      const session = await makePlan({}, TRIAL);
      const answer = await pay(session);
      expect(answer).toMatchObject({ status: 400, code: "trial_signature_too_short" });
    });

    it("starts one trial when a buyer opens five checkouts", async () => {
      const { id: productId } = await makeProduct(team, TRIAL);
      const buyer = newBuyer();
      const sessions = await Promise.all(Array.from({ length: 5 }, () => makePlan({ productId })));
      const answers = await Promise.all(
        sessions.map(async (s) => relay(s, await signTrial(s, buyer))),
      );
      expect(answers.filter((a) => a.trial)).toHaveLength(1);
      expect(answers.filter((a) => a.code === "trial_unavailable")).toHaveLength(4);
    });

    it("counts a coupon and keeps the discount for the first charge", async () => {
      const coupon = await makeCoupon({ duration: "once", maxRedemptions: 1 });
      const session = await makePlan({ appliedCouponId: coupon.id, amount: 9_000_000n }, TRIAL);
      const body = await sign(
        session,
        newBuyer(),
        { deadline: typed.trialDeadline(trialEnd()) },
        { amount: 1_000_000n, cycles: 1n },
      );
      const { subscriptionId } = await relay(session, body);
      const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, subscriptionId!));
      expect(row.pendingPermitSignature!.intent).toMatchObject({
        amount: "10000000",
        discountAmount: "1000000",
        discountCycles: 1,
      });
      expect(await uses(coupon.id)).toBe(1);
    });
  });

  it("keeps an unexpected error to itself", async () => {
    const session = await makeSession();
    const spy = vi.spyOn(db, "update").mockImplementationOnce(() => {
      throw new Error("at https://rpc.test/secret-rpc-key");
    });
    // `relay` looks for the key in the answer.
    expect(await pay(session)).toMatchObject({ status: 500, code: "internal_error" });
    spy.mockRestore();
  });

  it("logs a refused payment without its signatures", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    node.refuse = "Token not accepted";
    await pay(await makeSession());
    const lines = log.mock.calls.flat().map(String).join(" ");
    log.mockRestore();
    expect(lines).toContain("Token not accepted");
    expect(lines).not.toMatch(/1{64}|2{64}/);
  });

  it("logs a failed query without its values", async () => {
    const failed = await db
      .select()
      .from(checkoutSessions)
      .where(eq(checkoutSessions.id, "signed-bytes"))
      .catch((err: unknown) => err);
    expect(String(failed)).toContain("params: signed-bytes");
    expect(safeMessage(failed)).toMatch(/^Database: /);
    expect(safeMessage(failed)).not.toMatch(/select|params/i);
  });

  it("offers a trial only where one can start", async () => {
    const { GET } = await import("@/app/api/checkout/[id]/trial-eligibility/route");
    const ask = async (session: Session) => {
      const path = `/api/x?buyer=${newBuyer().address}`;
      return (await call(GET, { params: { id: session.id }, path })).json();
    };
    expect(await ask(await makePlan({}, TRIAL))).toEqual({ eligible: true, productHasTrial: true });
    expect(await ask(await makePlan())).toEqual({ eligible: false, productHasTrial: false });
    const other = await makePlan({ networkKey: "ethereum", tokenSymbol: "USDT" }, TRIAL);
    expect(await ask(other)).toMatchObject({ eligible: false, reason: "token_not_supported" });
    const path = `/api/x?buyer=${newBuyer().address}`;
    expect((await call(GET, { params: { id: "nope" }, path })).status).toBe(404);
  });

  it("stops one visitor after ten tries a minute", async () => {
    __clearAllBuckets();
    const session = await makeSession();
    const headers = { "x-forwarded-for": "10.9.9.9" };
    const tries = [];
    for (let i = 0; i < 11; i++) {
      tries.push(await call(POST, { params: { id: session.id }, body: {}, headers }));
    }
    expect(tries.map((t) => t.status)).toEqual([...Array(10).fill(400), 429]);
    expect(Number(tries[10].headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("does not count visitors together when it cannot tell them apart", async () => {
    process.env.TRUSTED_PROXY_HOPS = "0";
    try {
      __clearAllBuckets();
      for (let i = 0; i < 12; i++) {
        await call(POST, { params: { id: (await makeSession()).id }, body: {} });
      }
      const session = await makeSession();
      const answer = await call(POST, { params: { id: session.id }, body: await sign(session, newBuyer()) });
      expect(answer.status).toBe(200);
      const tries = [];
      for (let i = 0; i < 31; i++) {
        tries.push((await call(POST, { params: { id: session.id }, body: {} })).status);
      }
      expect(tries.at(-1)).toBe(429);
      // They have used up the tries of whoever has only the id, not the buyer's.
      const own = await makeSession();
      for (let i = 0; i < 31; i++) await call(POST, { params: { id: own.id }, body: {} });
      const headers = { "x-checkout-key": own.clientSecret };
      const body = await sign(own, newBuyer());
      expect((await call(POST, { params: { id: own.id }, body, headers })).status).toBe(200);
    } finally {
      delete process.env.TRUSTED_PROXY_HOPS;
    }
  });

  it("pays for no call of any size, also outside a checkout", async () => {
    const client = createRelayerClient(resolveDeploymentForMode(false));
    const cancel = () =>
      client.writeContract({
        address: MANAGER,
        abi: SUBSCRIPTION_MANAGER_ABI,
        functionName: "cancelSubscriptionByRelayerForMerchant",
        args: [1n, MERCHANT],
      } as never);
    node.gas = 2_000_001;
    await expect(cancel()).rejects.toThrow(/gas/);
    expect(node.attempts).toBe(0);
    node.gas = 2_000_000;
    await cancel();
    expect(node.attempts).toBe(1);
  });

  it("stops a team that used up its gas for the day, before anything is sent", async () => {
    process.env.RELAYER_DAILY_LIMIT_PER_TEAM = "2";
    try {
      const own = await makeTeam();
      const { id: productId } = await makeProduct(own);
      const sessions = [];
      for (let i = 0; i < 3; i++) {
        sessions.push(await makeSession({ organizationId: own.id, productId }));
      }
      const answers = [];
      __clearAllBuckets();
      // A checkout that is refused sends nothing and uses up nothing.
      const coupon = await makeCoupon({ organizationId: own.id, isActive: false });
      const spoiled = await makeSession({ organizationId: own.id, productId, appliedCouponId: coupon.id });
      for (let i = 0; i < 3; i++) {
        const refused = await call(POST, {
          params: { id: spoiled.id },
          body: await sign(spoiled, newBuyer()),
          headers: { "x-forwarded-for": `10.8.7.${i}` },
        });
        expect(refused.status).toBe(409);
      }
      for (const [i, session] of sessions.entries()) {
        const response = await call(POST, {
          params: { id: session.id },
          body: await sign(session, newBuyer()),
          headers: { "x-forwarded-for": `10.8.8.${i}` },
        });
        answers.push(response.status);
      }
      expect(answers).toEqual([200, 200, 429]);
      expect(node.attempts).toBe(2);
      expect(await reload(sessions[2])).toMatchObject({ relayTxHash: null, relayInFlightAt: null });
    } finally {
      delete process.env.RELAYER_DAILY_LIMIT_PER_TEAM;
    }
  });

  it("sells a plan once to a buyer with two checkouts", async () => {
    const { id: productId } = await makeProduct(team, PLAN);
    const buyer = newBuyer();
    const two = [await makePlan({ productId }), await makePlan({ productId })];
    const answers = await Promise.all(two.map((s) => pay(s, buyer)));
    expect(answers.map((a) => a.code ?? "sent").sort()).toEqual(["duplicate_subscription", "sent"]);
    expect(node.attempts).toBe(1);
    // Another buyer is not held up, but another wallet of the same customer is.
    const shared = { productId, customerId: `user_${randomUUID()}` };
    expect((await pay(await makePlan(shared))).status).toBe(200);
    expect((await pay(await makePlan(shared))).code).toBe("duplicate_subscription");
  });

  it("starts no trial next to a paid checkout that is on its way", async () => {
    const { id: productId } = await makeProduct(team, TRIAL);
    const buyer = newBuyer();
    const paid = await makePlan({ productId });
    expect((await pay(paid, buyer, { acceptPaid: true })).status).toBe(200);
    const trial = await makePlan({ productId });
    expect((await relay(trial, await signTrial(trial, buyer))).code).toBe("duplicate_subscription");
  });

  it("does not hold a failed payment against its buyer", async () => {
    const { id: productId } = await makeProduct(team, PLAN);
    const buyer = newBuyer();
    const first = await pay(await makePlan({ productId }), buyer);
    expect((await pay(await makePlan({ productId }), buyer)).code).toBe("duplicate_subscription");
    node.mine(first.txHash!, false);
    expect((await pay(await makePlan({ productId }), buyer)).status).toBe(200);
  });

  it("does not count for a customer what anybody started in their name", async () => {
    const { id: productId } = await makeProduct(team, TRIAL);
    const known = await makeCustomer(team, { walletAddress: null, email: `${randomUUID()}@shop.test` });
    const { customerId } = known;
    const old = await makePlan({ productId, customerId, status: "expired" });
    const stranger = newBuyer();
    const restart = () => makePlan({ productId, customerId, restartedFrom: old.id });
    const taken = await restart();
    expect((await relay(taken, await signTrial(taken, stranger))).trial).toBe(true);
    // The stranger's wallet has had its trial.
    const again = await restart();
    expect((await relay(again, await signTrial(again, stranger))).code).toBe("trial_unavailable");
    // A payment they send in that name does not stand in the way either.
    const paid = await restart();
    expect((await pay(paid, newBuyer(), { acceptPaid: true })).status).toBe(200);
    const own = await makePlan({ productId, customerId, buyerEmail: known.email });
    expect((await relay(own, await signTrial(own, newBuyer()))).trial).toBe(true);
  });

  it("refuses a change to a plan the customer has already", async () => {
    const buyer = newBuyer();
    const customer = await makeCustomer(team, { walletAddress: buyer.address });
    const [{ id: a }, { id: b }] = [await makeProduct(team, PLAN), await makeProduct(team, PLAN)];
    const old = await makeOld(a, customer.id, buyer, { nextChargeDate: trialEnd(20) });
    const other = await makeOld(b, customer.id, buyer);
    const change = async (productId: string, from = old) => {
      const session = await makePlan({
        productId,
        customerId: customer.customerId,
        replacesSubscriptionId: from.id,
      });
      return relay(session, await signTrial(session, buyer, { deadline: typed.trialDeadline(trialEnd(20)) }));
    };
    for (const status of ["active", "past_due"] as const) {
      await db.update(subscriptions).set({ status }).where(eq(subscriptions.id, other.id));
      expect((await change(b)).code).toBe("duplicate_subscription");
    }
    // The same plan again, as for a new wallet.
    expect((await change(a)).trial).toBe(true);
    // Nothing is charged any more for one that is being cancelled.
    await db
      .update(subscriptions)
      .set({ status: "active", cancelRequestedAt: new Date() })
      .where(eq(subscriptions.id, other.id));
    const { id: c } = await makeProduct(team, PLAN);
    const third = await makeOld(c, customer.id, buyer, { nextChargeDate: trialEnd(20) });
    expect((await change(b, third)).trial).toBe(true);
  });

  it("signs a plan again for a customer who has it twice", async () => {
    const buyer = newBuyer();
    const customer = await makeCustomer(team, { walletAddress: buyer.address });
    const { id: productId } = await makeProduct(team, PLAN);
    const values = { nextChargeDate: trialEnd(20) };
    const running = await makeOld(productId, customer.id, buyer, values);
    const unpaid = await makeOld(productId, customer.id, buyer, { ...values, status: "past_due" });
    const { id: otherPlan } = await makeProduct(team, PLAN);
    const elsewhere = await makeOld(otherPlan, customer.id, buyer, { ...values, status: "past_due" });
    const change = (old: { id: string }) =>
      makePlan({ productId, customerId: customer.customerId, replacesSubscriptionId: old.id });

    // From another plan it would be one more, also when it is paid now.
    expect((await pay(await change(elsewhere), buyer)).code).toBe("duplicate_subscription");
    const again = await change(running);
    const body = await signTrial(again, buyer, { deadline: typed.trialDeadline(trialEnd(20)) });
    expect((await relay(again, body)).trial).toBe(true);
    expect((await pay(await change(unpaid), buyer)).status).toBe(200);
    // Not while a payment for the plan is on its way.
    const third = await makeOld(productId, customer.id, buyer, { ...values, status: "past_due" });
    expect((await pay(await change(third), buyer)).code).toBe("duplicate_subscription");
  });

  it("lets one wallet pay a plan for two customers of the merchant, once each", async () => {
    const { id: productId } = await makeProduct(team, PLAN);
    const wallet = newBuyer();
    const names = [`a_${randomUUID()}`, `b_${randomUUID()}`];
    const buy = async (customerId: string | null, values = {}) =>
      (await pay(await makePlan({ productId, customerId, ...values }), wallet)).code ?? "sent";
    // On its way for the first one, and recorded for them.
    expect(await buy(names[0])).toBe("sent");
    expect(await buy(names[0])).toBe("duplicate_subscription");
    const first = await makeCustomer(team, { customerId: names[0], walletAddress: null });
    await makeOld(productId, first.id, wallet);
    expect(await buy(names[1])).toBe("sent");
    expect(await buy(names[1])).toBe("duplicate_subscription");
    // Nobody vouches for the name in a public checkout, so there the wallet counts.
    const old = await makePlan({ productId, status: "expired" });
    expect(await buy(`c_${randomUUID()}`, { restartedFrom: old.id })).toBe("duplicate_subscription");
    expect(await buy(null)).toBe("duplicate_subscription");
  });

  describe("a new purchase next to an unpaid subscription", () => {
    const unpaid = async (values: Parameters<typeof makeOld>[3] = {}) => {
      const buyer = newBuyer();
      const customer = await makeCustomer(team, { walletAddress: buyer.address });
      const { id: productId } = await makeProduct(team, PLAN);
      const onChainId = String(randomInt(1e12));
      const old = await makeOld(productId, customer.id, buyer, { status: "past_due", onChainId, ...values });
      return { buyer, customer, productId, old };
    };
    const leaseOf = async ({ id }: { id: string }) =>
      (await db.select().from(subscriptions).where(eq(subscriptions.id, id)))[0].chargeLeaseUntil;
    const soon = () => new Date(Date.now() + 5 * 60_000);

    it("keeps the retry of the old one away until the payment is through", async () => {
      for (const values of [
        // A keeper that has not sent yet checks its own lease before it does.
        { chargeLeaseUntil: soon() },
        { status: "trial_conversion_failed" as const, onChainId: null },
      ]) {
        const { buyer, customer, productId, old } = await unpaid(values);
        const other = await makeCustomer(team, { walletAddress: null });
        const theirs = await makeOld(productId, other.id, buyer, { status: "past_due" });
        const session = await makePlan({ productId, customerId: customer.customerId });
        const body = await sign(session, buyer);
        expect((await relay(session, body)).status).toBe(200);
        // Longer than the indexer needs to see a payment of the last second.
        const signedUntil = Number(body.deadline) * 1000;
        expect((await leaseOf(old))!.getTime()).toBeGreaterThan(signedUntil + 20 * 60_000);
        // The same wallet pays for another customer of the merchant.
        expect(await leaseOf(theirs)).toBeNull();
      }
    });

    it("knows the wallet where anybody could have named the customer", async () => {
      const { buyer, productId, old } = await unpaid();
      const ended = await makePlan({ productId, status: "expired" });
      const session = await makePlan({ productId, customerId: `x_${randomUUID()}`, restartedFrom: ended.id });
      expect((await pay(session, buyer)).status).toBe(200);
      expect(await leaseOf(old)).not.toBeNull();
    });

    it("waits while a charge for the old one is under way", async () => {
      const lease = soon();
      const { buyer, customer, productId, old } = await unpaid({
        lastChargeTxHash: `0x${"ab".repeat(32)}`,
        chargeLeaseUntil: lease,
      });
      const session = await makePlan({ productId, customerId: customer.customerId });
      expect((await pay(session, buyer)).code).toBe("invalid_state");
      expect(node.attempts).toBe(0);
      expect(await leaseOf(old)).toEqual(lease);
    });

    it("can be tried again after it failed", async () => {
      const { buyer, customer, productId } = await unpaid();
      const buy = async () => pay(await makePlan({ productId, customerId: customer.customerId }), buyer);
      const first = await buy();
      node.mine(first.txHash!, false);
      expect((await buy()).status).toBe(200);
    });

    it("lets a failed change be followed by another one", async () => {
      const { buyer, customer, old } = await unpaid();
      const change = async () => {
        const { id: productId } = await makeProduct(team, PLAN);
        const replaces = { customerId: customer.customerId, replacesSubscriptionId: old.id };
        return pay(await makePlan({ productId, ...replaces }), buyer);
      };
      const first = await change();
      expect((await change()).code).toBe("invalid_state");
      node.mine(first.txHash!, false);
      expect((await change()).status).toBe(200);
    });

    it("waits for a change of the old one, and is not harmed by one that failed", async () => {
      const { buyer, customer, productId, old } = await unpaid();
      const { customerId } = customer;
      const { id: other } = await makeProduct(team, PLAN);
      const change = await makePlan({ productId: other, customerId, replacesSubscriptionId: old.id });
      const first = await pay(change, buyer);
      const buy = async () => pay(await makePlan({ productId, customerId }), buyer);
      expect((await buy()).code).toBe("duplicate_subscription");
      node.mine(first.txHash!, false);
      expect((await buy()).status).toBe(200);
      // The tab of the change asks what became of it.
      await settleRelay(change.id);
      expect(await leaseOf(old)).not.toBeNull();
    });

    it("stops a change that was about to be sent", async () => {
      const { storeRelay } = await import("@/app/api/checkout/[id]/relay/store");
      const { holdOldCharge } = await import("@/lib/subscription-change");
      const { buyer, customer, productId, old } = await unpaid();
      const { customerId } = customer;
      const { id: other } = await makeProduct(team, PLAN);
      const change = await makePlan({ productId: other, customerId, replacesSubscriptionId: old.id });
      const session = await makePlan({ productId, customerId });
      const body = await sign(session, buyer);
      // Signed in the same second, so both hold it for equally long.
      const until = BigInt(body.deadline);
      const planned = { old } as Parameters<typeof holdOldCharge>[0];
      expect(await holdOldCharge(planned, until)).not.toBeNull();
      expect((await relay(session, body)).status).toBe(200);
      const signed = { hash: `0x${"cd".repeat(32)}`, raw: "0x" } as Parameters<typeof storeRelay>[4];
      await expect(
        db.transaction((tx) => storeRelay(tx, change, new Date(), buyer.address, signed, until)),
      ).rejects.toMatchObject({ code: "invalid_state" });
    });

    it.each(["a change", "a purchase", "a purchase through a link"])(
      "sends no change next to %s that is paid and not recorded yet",
      async (kind) => {
        const { buyer, customer, productId, old } = await unpaid();
        const { customerId } = customer;
        const change = async (wallet = buyer) => {
          const { id } = await makeProduct(team, PLAN);
          const session = await makePlan({ productId: id, customerId, replacesSubscriptionId: old.id });
          return pay(session, wallet);
        };
        const buy = async (values: Parameters<typeof makePlan>[0]) =>
          pay(await makePlan({ productId, ...values }), buyer);
        // Also when another wallet signs the change than the one that paid.
        const another = newBuyer();
        const first = async () => {
          if (kind === "a change") return change();
          if (kind === "a purchase") return buy({ customerId });
          const ended = await makePlan({ productId, status: "expired" });
          return buy({ customerId: null, restartedFrom: ended.id });
        };
        const { txHash } = await first();
        // The signature has ended, and the indexer is still behind.
        const holdEnds = () =>
          db
            .update(subscriptions)
            .set({ chargeLeaseUntil: new Date(Date.now() - 1000) })
            .where(eq(subscriptions.id, old.id));
        await holdEnds();
        node.mine(txHash!, true);
        expect((await change(another)).code).toBe("duplicate_subscription");
        // One that failed is in nobody's way.
        node.mine(txHash!, false);
        await holdEnds();
        expect((await change(another)).status).toBe(200);
      },
    );

    it.each([
      // What the indexer writes once it has read another payment for the old one.
      ["trial_conversion_failed" as const, { status: "cancelled" as const }],
      ["past_due" as const, { cancelRequestedAt: new Date() }],
    ])("sends no change of a %s one that ends just before", async (status, ended) => {
      const { storeRelay } = await import("@/app/api/checkout/[id]/relay/store");
      const { holdOldCharge } = await import("@/lib/subscription-change");
      const { buyer, customer, old } = await unpaid({ status });
      const { id: productId } = await makeProduct(team, PLAN);
      const lock = new Date();
      const change = await makePlan({
        productId,
        customerId: customer.customerId,
        replacesSubscriptionId: old.id,
        relayInFlightAt: lock,
      });
      const until = BigInt(Math.floor(Date.now() / 1000) + 1800);
      const signed = { hash: `0x${"cd".repeat(32)}`, raw: "0x" } as Parameters<typeof storeRelay>[4];
      const store = () =>
        db.transaction(async (tx) => {
          await storeRelay(tx, change, lock, buyer.address, signed, until);
          throw new Error("stored");
        });
      const planned = { old } as Parameters<typeof holdOldCharge>[0];
      expect(await holdOldCharge(planned, until)).not.toBeNull();
      await expect(store()).rejects.toThrow("stored");
      await db.update(subscriptions).set(ended).where(eq(subscriptions.id, old.id));
      await expect(store()).rejects.toMatchObject({ code: "invalid_state" });
    });

    it("is held only for who was given the link of the customer's checkout", async () => {
      const { buyer, customer, productId, old } = await unpaid();
      const session = await makePlan({ productId, customerId: customer.customerId });
      const stranger = newBuyer();
      const noKey = { "x-checkout-key": "" };
      const refused = await relay(session, await sign(session, stranger), noKey);
      expect(refused).toMatchObject({ status: 401, code: "checkout_token_required" });
      expect(node.attempts).toBe(0);
      expect(await leaseOf(old)).toBeNull();
      expect((await pay(session, buyer)).status).toBe(200);
      // Where nothing is held, the id is enough, as it was.
      const free = await makePlan({ productId, customerId: `new_${randomUUID()}` });
      expect((await relay(free, await sign(free, stranger), noKey)).status).toBe(200);
    });

    it("takes over only from one that has not ended meanwhile", async () => {
      const { requireNoSubscription } = await import("@/app/api/checkout/[id]/relay/store");
      const { buyer, customer, productId, old } = await unpaid();
      await makeOld(productId, customer.id, buyer);
      const session = await makePlan({
        productId,
        customerId: customer.customerId,
        replacesSubscriptionId: old.id,
      });
      const check = () => db.transaction((tx) => requireNoSubscription(tx, session, buyer.address));
      await expect(check()).resolves.toBeUndefined();
      await db.update(subscriptions).set({ cancelRequestedAt: new Date() }).where(eq(subscriptions.id, old.id));
      await expect(check()).rejects.toMatchObject({ code: "duplicate_subscription" });
    });
  });

  it("offers a plan that only a stranger started in the customer's name", async () => {
    const { createChangeCheckout } = await import("@/lib/subscription-change");
    const buyer = newBuyer();
    const customer = await makeCustomer(team, { walletAddress: buyer.address });
    const { customerId } = customer;
    const [{ id: x }, { id: y }] = [await makeProduct(team, PLAN), await makeProduct(team, TRIAL)];
    const old = await makeOld(x, customer.id, buyer, { nextChargeDate: trialEnd(20) });
    const ended = await makePlan({ productId: y, customerId, status: "expired" });
    const start = async (wallet: Buyer) => {
      const session = await makePlan({ productId: y, customerId, restartedFrom: ended.id });
      expect((await relay(session, await signTrial(session, wallet))).trial).toBe(true);
      const answer = await createChangeCheckout(old, { productId: y });
      return answer.ok ? "ok" : answer.message;
    };
    // The plan has no price here, so a change that is allowed stops at that.
    expect(await start(newBuyer())).not.toMatch(/already has/);
    expect(await start(buyer)).toMatch(/already has/);
  });

  it("lets a past_due customer buy again, but not an active one", async () => {
    const { id: productId } = await makeProduct(team, PLAN);
    const buyer = newBuyer();
    const customer = await makeCustomer(team, { walletAddress: buyer.address });
    const [old] = await db
      .insert(subscriptions)
      .values({
        productId,
        organizationId: team.id,
        livemode: false,
        customerId: customer.id,
        subscriberAddress: buyer.address,
        contractAddress: MANAGER,
        networkKey: "base-sepolia",
        tokenSymbol: "USDC",
        status: "active",
      })
      .returning();
    const session = await makePlan({ productId });
    expect((await pay(session, buyer)).code).toBe("duplicate_subscription");
    await db.update(subscriptions).set({ status: "past_due" }).where(eq(subscriptions.id, old.id));
    expect((await pay(session, buyer)).status).toBe(200);
  });
});
