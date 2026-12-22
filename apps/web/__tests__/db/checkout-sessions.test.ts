import { createHash, randomUUID } from "node:crypto";
import { NETWORKS } from "@paylix/config/networks";
import {
  checkoutSessions,
  coupons,
  customers,
  merchantPayoutWallets,
  merchantProfiles,
  paymentLinks,
  paymentRequests,
  productPrices,
  products,
  subscriptions,
  user,
} from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __clearAllBuckets } from "@/lib/rate-limit";
import {
  call,
  db,
  makeCustomer,
  makeKey,
  makeMember,
  makePayment,
  makeProduct,
  makeTeam,
  signIn,
  TEST_DB,
  type Team,
} from "./setup";

const chain = vi.hoisted(() => {
  process.env.NEXT_PUBLIC_NETWORK = "base-sepolia";
  process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:1";
  process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"11".repeat(20)}`;
  process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = `0x${"22".repeat(20)}`;
  process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS = `0x${"33".repeat(20)}`;
  process.env.BETTER_AUTH_URL = "http://shop.test";
  return { accepted: true, current: true, fee: 50n, down: false, relay: "none" };
});
// Only what asks the chain is replaced.
vi.mock("@/lib/contract-version", () => ({ areContractsCurrent: async () => chain.current }));
vi.mock("@/lib/relayer", async (original) => ({
  ...(await original<object>()),
  settleRelay: async () => chain.relay,
}));
vi.mock("@/lib/accepted-tokens", () => ({ isTokenAccepted: async () => chain.accepted }));
vi.mock("@/app/api/_shared/platform-fee", async (original) => ({
  ...(await original<object>()),
  getPlatformFeeBps: async () => {
    if (chain.down) throw new Error("fetch failed: https://rpc.test/secret-key");
    return chain.fee;
  },
}));
const redirected = vi.hoisted(() => ({ to: "" }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    redirected.to = to;
    throw new Error("REDIRECT");
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

import { POST as applyCoupon, DELETE as removeCoupon } from "@/app/api/checkout/[id]/apply-coupon/route";
import { hasPaymentUnderWay } from "@/app/api/checkout/[id]/edit-session";
import { POST as pickCurrency } from "@/app/api/checkout/[id]/pick-currency/route";
import { PATCH as patchSession, GET as readSession } from "@/app/api/checkout/[id]/route";
import { POST as createCheckout } from "@/app/api/checkout/route";
import { POST as createLink, GET as listLinks } from "@/app/api/checkout-links/route";
import { POST as createPaymentLink, GET as listPaymentLinks } from "@/app/api/payment-links/route";
import PayPage from "@/app/pay/[linkId]/page";
import { createCheckoutSession } from "@/lib/checkout-sessions";
import { paymentLinkHasRoom } from "@/lib/payment-links";
import { resolvePayoutWallet } from "@/lib/payout-wallets";
import { subscriptionTerms } from "@/lib/typed-data";

const TEAM_WALLET = `0x${"aa".repeat(20)}`;
const ZERO = `0x${"00".repeat(20)}`;
const USDC = { networkKey: "base-sepolia", tokenSymbol: "USDC" };
// This network has no token of its own that is approved through Permit2.
const PERMIT2 = { networkKey: "base-sepolia", tokenSymbol: "PTWO" };
Object.assign(NETWORKS["base-sepolia"].tokens, {
  PTWO: { ...NETWORKS["base-sepolia"].tokens.USDC, symbol: "PTWO", signatureScheme: "permit2" },
});

// The restart page also writes a cookie, which the shared mock cannot do.
const browser = new Map<string, string>();
async function restartPage() {
  vi.doMock("next/headers", () => ({
    cookies: async () => ({
      get: (name: string) => {
        const value = browser.get(name);
        return value === undefined ? undefined : { name, value };
      },
      set: (name: string, value: string) => browser.set(name, value),
    }),
    headers: async () => new Headers(),
  }));
  return (await import("@/app/checkout/restart/[sessionId]/page")).default;
}

describe.skipIf(!TEST_DB)("checkout sessions", () => {
  let team: Team;

  beforeEach(async () => {
    __clearAllBuckets();
    signIn(null);
    Object.assign(chain, { accepted: true, current: true, relay: "none", fee: 50n, down: false });
    redirected.to = "";
    browser.clear();
    team = await makeTeam(false);
    await db
      .insert(merchantProfiles)
      .values({ organizationId: team.id, country: "NL", defaultPayoutWallet: TEAM_WALLET });
    // NULL: this network uses the team's default wallet.
    await db.insert(merchantPayoutWallets).values({
      organizationId: team.id,
      networkKey: USDC.networkKey,
      walletAddress: null,
    });
  });

  async function sellable(
    values: Parameters<typeof makeProduct>[1] = {},
    amount = 100_000_000n,
    price: Partial<typeof productPrices.$inferInsert> = {},
  ) {
    const product = await makeProduct(team, values);
    await db
      .insert(productPrices)
      .values({ productId: product.id, ...USDC, amount, livemode: false, ...price });
    return product;
  }
  const load = async (id: string) =>
    (await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, id)))[0];
  async function open(input: Partial<Parameters<typeof createCheckoutSession>[0]> & { productId: string }) {
    const created = await createCheckoutSession({
      organizationId: team.id,
      livemode: false,
      currency: USDC,
      ttlMs: 60_000,
      ...input,
    });
    if (!created.ok) throw new Error(created.code);
    return created.session;
  }
  const byKey = (session: { id: string; clientSecret: string }) => ({
    params: { id: session.id },
    headers: { "x-checkout-key": session.clientSecret },
  });
  const errorOf = async (response: Response) => [
    response.status,
    (await response.json()).error.code,
  ];
  const subscriptionOf = async (productId: string, customerId: string) =>
    (
      await db
        .insert(subscriptions)
        .values({
          productId,
          organizationId: team.id,
          customerId,
          subscriberAddress: ZERO,
          contractAddress: ZERO,
          ...USDC,
          status: "active",
          livemode: false,
        })
        .returning()
    )[0];
  const makeCoupon = async (values: Partial<typeof coupons.$inferInsert> = {}) =>
    (
      await db
        .insert(coupons)
        .values({
          organizationId: team.id,
          code: `C${createHash("sha256").update(String(Math.random())).digest("hex").slice(0, 8).toUpperCase()}`,
          type: "percent",
          percentOff: 10,
          duration: "once",
          livemode: false,
          ...values,
        })
        .returning()
    )[0];

  describe("creating", () => {
    it("gives the API a session with the team wallet, fee ceiling and hash", async () => {
      const product = await sellable();
      const response = await call(createCheckout, {
        key: team.key,
        body: { productId: product.id, ...USDC, metadata: { order: "7" } },
      });
      expect(response.status).toBe(201);
      const body = await response.json();
      const session = await load(body.checkoutId);
      expect(session).toMatchObject({
        merchantWallet: TEAM_WALLET,
        maxFeeBps: 50,
        amount: 100_000_000n,
        subtotalAmount: 100_000_000n,
        status: "active",
        metadata: { order: "7" },
      });
      expect(session.customerIdHash).toMatch(/^0x[0-9a-f]{64}$/);
      expect(body.checkoutUrl).toBe(
        `http://shop.test/checkout/${session.id}?key=${session.clientSecret}`,
      );
      expect(body.trialEndsAt).toBeNull();
    });

    it("stores a real wallet even while the buyer still has to choose", async () => {
      const session = await open({ productId: (await sellable()).id, currency: null });
      expect(session.status).toBe("awaiting_currency");
      expect(session.merchantWallet).toBe(TEAM_WALLET);
      expect(session.maxFeeBps).toBe(50);
    });

    it("ignores a member's own wallet", async () => {
      const member = await makeMember(team.id, "member");
      await db
        .update(user)
        .set({ walletAddress: `0x${"bb".repeat(20)}` })
        .where(eq(user.id, member));
      signIn({ userId: member, organizationId: team.id });
      const response = await call(createLink, { body: { productId: (await sellable()).id } });
      expect(response.status).toBe(201);
      expect((await load((await response.json()).id)).merchantWallet).toBe(TEAM_WALLET);
    });

    it.each([null, "", ZERO, "0x12"])("refuses to sell with team wallet %j", async (wallet) => {
      await db
        .update(merchantProfiles)
        .set({ defaultPayoutWallet: wallet })
        .where(eq(merchantProfiles.organizationId, team.id));
      const product = await sellable();
      expect(
        await errorOf(
          await call(createCheckout, { key: team.key, body: { productId: product.id } }),
        ),
      ).toEqual([400, "payout_wallet_error"]);
      await expect(
        resolvePayoutWallet({ organizationId: team.id, networkKey: USDC.networkKey }),
      ).rejects.toThrow("Settings");
    });

    it.each([
      [{ successUrl: "javascript:alert(1)" }, 400, "validation_failed"],
      [{ cancelUrl: "data:text/html,x" }, 400, "validation_failed"],
      [{ type: "subscription" }, 400, "type_mismatch"],
      [{ quantity: 2 }, 400, "quantity_not_allowed"],
      [{ networkKey: "solana", tokenSymbol: "USDC" }, 409, "network_unavailable"],
      [{ networkKey: "bitcoin", tokenSymbol: "BTC" }, 409, "network_unavailable"],
      [{ networkKey: "op-sepolia", tokenSymbol: "USDC" }, 409, "network_unavailable"],
      [{ networkKey: "nope", tokenSymbol: "USDC" }, 400, "invalid_network_key"],
      [{ networkKey: "base-sepolia", tokenSymbol: "WETH" }, 400, "price_not_available"],
      [{ networkKey: "base-sepolia" }, 400, "invalid_request"],
    ])("refuses %j", async (extra, status, code) => {
      const product = await sellable();
      const response = await call(createCheckout, {
        key: team.key,
        body: { productId: product.id, ...extra },
      });
      expect(await errorOf(response)).toEqual([status, code]);
    });

    it("refuses a token the contract does not take", async () => {
      chain.accepted = false;
      const product = await sellable();
      expect(
        await errorOf(await call(createCheckout, { key: team.key, body: { productId: product.id } })),
      ).toEqual([400, "no_active_prices"]);
    });

    it("refuses while the contracts are older than the app", async () => {
      chain.current = false;
      const product = await sellable();
      expect(
        await errorOf(await call(createCheckout, { key: team.key, body: { productId: product.id } })),
      ).toEqual([503, "contracts_outdated"]);
    });

    it("answers 503 without the RPC address when the chain is down", async () => {
      chain.down = true;
      const product = await sellable();
      const response = await call(createCheckout, {
        key: team.key,
        body: { productId: product.id },
      });
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("secret-key");
    });

    it("hides products of another team, another mode, and internal ones", async () => {
      const product = await sellable();
      const internal = await sellable({ isInternal: true });
      const live = await makeKey(team.id, true);
      const other = await makeTeam(false);
      for (const [key, productId] of [
        [other.key, product.id],
        [live.key, product.id],
        [team.key, internal.id],
      ]) {
        expect(await errorOf(await call(createCheckout, { key, body: { productId } }))).toEqual([
          404,
          "not_found",
        ]);
      }
    });

    it("does not take a login cookie on the route without a cross-site check", async () => {
      signIn({ userId: await makeMember(team.id, "owner"), organizationId: team.id });
      const response = await call(createCheckout, { body: { productId: (await sellable()).id } });
      expect(response.status).toBe(401);
    });

    it("tells when a trial would end", async () => {
      const product = await sellable({
        type: "subscription",
        billingInterval: "monthly",
        trialDays: 14,
      });
      const body = await (
        await call(createCheckout, {
          key: team.key,
          body: { productId: product.id, type: "subscription" },
        })
      ).json();
      const days = (Date.parse(body.trialEndsAt) - Date.now()) / 86_400_000;
      expect(days).toBeCloseTo(14, 2);
      expect(body.subscriptionId).toBe(body.checkoutId);
    });

    it("charges the product's tax from the start and asks for the country", async () => {
      const product = await sellable({ taxRateBps: 2000, taxLabel: "VAT", reverseChargeEligible: true });
      expect(await open({ productId: product.id })).toMatchObject({
        amount: 120_000_000n,
        taxAmount: 20_000_000n,
        collectCountry: true,
        collectTaxId: true,
      });
    });

    it("lists links with amounts, and says expired when they are", async () => {
      const product = await sellable();
      await open({ productId: product.id, ttlMs: -1000 });
      signIn({ userId: await makeMember(team.id, "owner"), organizationId: team.id });
      const response = await call(listLinks);
      expect(response.status).toBe(200);
      const [row] = await response.json();
      expect(row).toMatchObject({ amount: "100000000", status: "expired" });
      expect(row.clientSecret).toBeUndefined();
    });
  });

  describe("changing", () => {
    it("lets the buyer pick a currency after the page was opened", async () => {
      const session = await open({ productId: (await sellable()).id, currency: null });
      const viewed = await call(patchSession, {
        method: "PATCH",
        ...byKey(session),
        body: { status: "viewed" },
      });
      expect((await viewed.json()).status).toBe("awaiting_currency");
      const picked = await call(pickCurrency, { ...byKey(session), body: USDC });
      expect(picked.status).toBe(200);
      expect(await load(session.id)).toMatchObject({
        status: "active",
        amount: 100_000_000n,
        merchantWallet: TEAM_WALLET,
        maxFeeBps: 50,
      });
    });

    it("opens again after the tab was closed, with or without a currency", async () => {
      const product = await sellable();
      for (const [currency, status] of [
        [null, "awaiting_currency"],
        [USDC, "viewed"],
      ] as const) {
        const session = await open({ productId: product.id, currency });
        await call(patchSession, { ...byKey(session), body: { status: "abandoned" } });
        expect((await load(session.id)).status).toBe("abandoned");
        await call(patchSession, { ...byKey(session), body: { status: "viewed" } });
        expect((await load(session.id)).status).toBe(status);
      }
    });

    it("needs the key for every change, and the cookie it sets is enough", async () => {
      const session = await open({ productId: (await sellable()).id });
      const params = { id: session.id };
      const coupon = await makeCoupon();
      const attempts = [
        call(patchSession, { params, body: { status: "abandoned" } }),
        call(patchSession, { params, body: { customer: { country: "DE" } } }),
        call(pickCurrency, { params, body: USDC }),
        call(applyCoupon, { params, body: { code: coupon.code } }),
        call(removeCoupon, { method: "DELETE", params }),
        call(patchSession, {
          params,
          headers: { "x-checkout-key": "0".repeat(64) },
          body: { status: "viewed" },
        }),
      ];
      for (const response of await Promise.all(attempts)) {
        expect(await errorOf(response)).toEqual([401, "checkout_token_required"]);
      }
      expect(await load(session.id)).toMatchObject({ status: "active", buyerCountry: null });

      const plain = await call(readSession, { params });
      expect(plain.headers.get("set-cookie")).toBeNull();
      const cookie = (await call(readSession, byKey(session))).headers.get("set-cookie")!;
      expect(cookie).toContain("HttpOnly");
      const again = await call(patchSession, {
        params,
        headers: { cookie: cookie.split(";")[0] },
        body: { status: "viewed" },
      });
      expect(again.status).toBe(200);
      const other = await open({ productId: session.productId });
      expect(
        (
          await call(patchSession, {
            params: { id: other.id },
            headers: { cookie: cookie.split(";")[0] },
            body: { status: "viewed" },
          })
        ).status,
      ).toBe(401);
    });

    it("gives 108 for 100, 20% tax and 10% off in any order", async () => {
      const product = await sellable({ taxRateBps: 2000, taxLabel: "VAT" });
      const coupon = await makeCoupon();
      const steps = {
        coupon: (s: { id: string; clientSecret: string }) =>
          call(applyCoupon, { ...byKey(s), body: { code: coupon.code } }),
        country: (s: { id: string; clientSecret: string }) =>
          call(patchSession, { ...byKey(s), body: { customer: { country: "FR" } } }),
        currency: (s: { id: string; clientSecret: string }) =>
          call(pickCurrency, { ...byKey(s), body: USDC }),
      };
      for (const order of [
        ["coupon", "country", "currency"],
        ["currency", "country", "coupon"],
        ["country", "coupon", "coupon", "country"],
      ] as const) {
        __clearAllBuckets();
        const session = await open({ productId: product.id });
        for (const step of order) expect((await steps[step](session)).status).toBe(200);
        expect(await load(session.id)).toMatchObject({
          subtotalAmount: 100_000_000n,
          discountAmount: 10_000_000n,
          discountCents: 1000,
          taxAmount: 18_000_000n,
          amount: 108_000_000n,
        });
        expect((await call(removeCoupon, { method: "DELETE", ...byKey(session) })).status).toBe(200);
        expect(await load(session.id)).toMatchObject({
          amount: 120_000_000n,
          taxAmount: 20_000_000n,
          discountAmount: null,
          discountCents: null,
          appliedCouponId: null,
        });
      }
    });

    it("applies 50% to $5,000, which the old column could not hold", async () => {
      const session = await open({ productId: (await sellable({}, 5_000_000_000n)).id });
      const coupon = await makeCoupon({ percentOff: 50 });
      const response = await call(applyCoupon, { ...byKey(session), body: { code: coupon.code } });
      expect(await response.json()).toMatchObject({
        discountCents: 250_000,
        discountAmount: "2500000000",
        amount: "2500000000",
      });
    });

    it("refuses coupons that are free, spent or foreign", async () => {
      const session = await open({ productId: (await sellable()).id });
      const other = await makeTeam(false);
      const cases = [
        [await makeCoupon({ percentOff: 100 }), "zero_amount"],
        [await makeCoupon({ maxRedemptions: 1, redemptionCount: 1 }), "coupon_invalid"],
        [await makeCoupon({ organizationId: other.id }), "coupon_invalid"],
        [await makeCoupon({ livemode: true }), "coupon_invalid"],
      ] as const;
      for (const [coupon, code] of cases) {
        expect(
          await errorOf(await call(applyCoupon, { ...byKey(session), body: { code: coupon.code } })),
        ).toEqual([409, code]);
      }
      expect((await load(session.id)).amount).toBe(100_000_000n);
    });

    it("takes no coupon on a bill, which is paid as it was sent", async () => {
      const product = await sellable();
      const [bill] = await db
        .insert(paymentRequests)
        .values({
          organizationId: team.id,
          tokenHash: randomUUID(),
          lines: [],
          subtotalAmount: 100_000_000n,
          amount: 100_000_000n,
          ...USDC,
          livemode: false,
        })
        .returning();
      const coupon = await makeCoupon();
      const session = await open({
        productId: product.id,
        paymentRequestId: bill.id,
        couponId: coupon.id,
      });
      const full = { appliedCouponId: null, amount: 100_000_000n };
      expect(session).toMatchObject(full);
      expect(
        await errorOf(await call(applyCoupon, { ...byKey(session), body: { code: coupon.code } })),
      ).toEqual([409, "coupon_invalid"]);
      expect(await load(session.id)).toMatchObject(full);
    });

    it("changes nothing on a session that is being paid, paid or expired", async () => {
      const product = await sellable();
      for (const [values, status, code] of [
        [{ relayInFlightAt: new Date() }, 409, "relay_in_flight"],
        [{ relayTxHash: `0x${"ab".repeat(32)}`, relayInFlightAt: null }, 409, "relay_in_flight"],
        [{ status: "relaying" as const }, 409, "relay_in_flight"],
        [{ status: "completed" as const }, 409, "invalid_state"],
        [{ expiresAt: new Date(Date.now() - 1) }, 410, "session_expired"],
        [{ status: "viewed" as const, expiresAt: new Date(Date.now() - 1) }, 410, "session_expired"],
      ] as const) {
        const session = await open({ productId: product.id });
        await db.update(checkoutSessions).set(values).where(eq(checkoutSessions.id, session.id));
        const before = await load(session.id);
        for (const response of [
          await call(patchSession, { ...byKey(session), body: { customer: { country: "DE" } } }),
          await call(pickCurrency, { ...byKey(session), body: USDC }),
          await call(removeCoupon, { method: "DELETE", ...byKey(session) }),
        ]) {
          expect(await errorOf(response)).toEqual([status, code]);
        }
        expect(await load(session.id)).toEqual(before);
        __clearAllBuckets();
      }
    });

    it("keeps the sum right when twelve edits arrive at once", async () => {
      const product = await sellable({ taxRateBps: 2000 });
      const coupon = await makeCoupon();
      const session = await open({ productId: product.id });
      await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          i % 3 === 0
            ? call(applyCoupon, { ...byKey(session), body: { code: coupon.code } })
            : i % 3 === 1
              ? call(removeCoupon, { method: "DELETE", ...byKey(session) })
              : call(patchSession, { ...byKey(session), body: { customer: { country: "FR" } } }),
        ),
      );
      const s = await load(session.id);
      expect(s.subtotalAmount! - (s.discountAmount ?? 0n) + s.taxAmount!).toBe(s.amount);
      expect(s.appliedCouponId === null).toBe(s.discountAmount === null);
    });

    it("lets the buyer correct and clear details", async () => {
      const product = await sellable({ taxRateBps: 2000, reverseChargeEligible: true });
      const session = await open({ productId: product.id });
      const send = (customer: Record<string, string>) =>
        call(patchSession, { ...byKey(session), body: { customer } });
      await send({ country: "de", taxId: "DE123456789", email: "A@Example.com" });
      expect(await load(session.id)).toMatchObject({
        amount: 100_000_000n,
        taxLabel: "Reverse charge",
        buyerCountry: "DE",
      });
      await send({ taxId: "" });
      expect(await load(session.id)).toMatchObject({
        amount: 120_000_000n,
        buyerTaxId: null,
        buyerCountry: "DE",
        buyerEmail: "a@example.com",
      });
    });

    it("lets the owning team's key apply a coupon, and nobody else's", async () => {
      const session = await open({ productId: (await sellable()).id });
      const coupon = await makeCoupon();
      const other = await makeTeam(false);
      const live = await makeKey(team.id, true);
      const send = (key: string) =>
        call(applyCoupon, { key, params: { id: session.id }, body: { code: coupon.code } });
      expect((await send(other.key)).status).toBe(404);
      expect((await send(live.key)).status).toBe(404);
      expect((await send("sk_test_wrongwrongwrongwrong")).status).toBe(401);
      const applied = await send(team.key);
      expect(applied.status).toBe(200);
      expect(applied.headers.get("RateLimit-Limit")).toEqual(expect.any(String));
      const removed = await call(removeCoupon, {
        method: "DELETE",
        key: team.key,
        params: { id: session.id },
      });
      expect(removed.status).toBe(200);
      expect(removed.headers.get("RateLimit-Limit")).toEqual(expect.any(String));
    });

    it("writes details to the customer only for the merchant's own sessions", async () => {
      const product = await sellable();
      const customer = await makeCustomer(team, { email: "owner@example.com" });
      const [link] = await db
        .insert(paymentLinks)
        .values({
          organizationId: team.id,
          productId: product.id,
          name: "l",
          customerId: customer.customerId,
          livemode: false,
        })
        .returning();
      const emailAfter = async (extra: object) => {
        const session = await open({
          productId: product.id,
          customerId: customer.customerId,
          ...extra,
        });
        await call(patchSession, {
          ...byKey(session),
          body: { customer: { email: "new@example.com" } },
        });
        return (await db.select().from(customers).where(eq(customers.id, customer.id)))[0].email;
      };
      expect(await emailAfter({ paymentLinkId: link.id })).toBe("owner@example.com");
      const source = await open({ productId: product.id });
      expect(await emailAfter({ restartedFrom: source.id })).toBe("owner@example.com");
      expect(await emailAfter({})).toBe("new@example.com");
    });
  });

  describe("coupons for the first charges of a subscription", () => {
    const KINDS = [
      ["once", { duration: "once" }, 1n],
      ["repeating", { duration: "repeating", durationInCycles: 3 }, 3n],
    ] as const;
    const planOf = async (values: Parameters<typeof makeProduct>[1] = {}) => {
      const plan = await sellable({ type: "subscription", billingInterval: "monthly", ...values });
      await db
        .insert(productPrices)
        .values({ productId: plan.id, ...PERMIT2, amount: 100_000_000n, livemode: false });
      return plan;
    };
    const fullPrice = { appliedCouponId: null, discountAmount: null, amount: 100_000_000n };

    describe.each(KINDS)("%s", (_, values, cycles) => {
      it.each([{}, { trialDays: 14 }])("lowers the first charge, not the price (%j)", async (trial) => {
        const plan = await planOf({ ...trial, taxRateBps: 2000, allowQuantity: true });
        const coupon = await makeCoupon(values);
        const typed = await open({ productId: plan.id, quantity: 2 });
        const applied = await call(applyCoupon, { ...byKey(typed), body: { code: coupon.code } });
        expect(applied.status).toBe(200);
        expect(await applied.json()).toMatchObject({
          duration: values.duration,
          durationInCycles: coupon.durationInCycles,
          amount: "216000000",
        });
        const given = await open({ productId: plan.id, quantity: 2, couponId: coupon.id });
        for (const { id } of [typed, given]) {
          const session = await load(id);
          expect(session).toMatchObject({ appliedCouponId: coupon.id, amount: 216_000_000n });
          // What the buyer signs: 200 plus 20% tax, and what comes off it.
          expect(subscriptionTerms(session, coupon)).toEqual({
            amount: 240_000_000n,
            discount: { amount: 24_000_000n, cycles },
          });
        }
      });

      it("is not used with a token the contract cannot discount", async () => {
        const plan = await planOf();
        const coupon = await makeCoupon(values);
        const other = await open({ productId: plan.id, currency: PERMIT2 });
        expect(
          await errorOf(await call(applyCoupon, { ...byKey(other), body: { code: coupon.code } })),
        ).toEqual([409, "invalid_currency"]);
        const given = await open({ productId: plan.id, currency: PERMIT2, couponId: coupon.id });
        expect(await load(given.id)).toMatchObject(fullPrice);

        const session = await open({ productId: plan.id, couponId: coupon.id });
        expect((await load(session.id)).amount).toBe(90_000_000n);
        const picked = await call(pickCurrency, { ...byKey(session), body: PERMIT2 });
        expect(picked.status).toBe(200);
        expect(await load(session.id)).toMatchObject({ ...fullPrice, ...PERMIT2 });
      });

      it("is not given again when a subscription is changed", async () => {
        const plan = await planOf();
        const coupon = await makeCoupon(values);
        const old = await subscriptionOf(plan.id, (await makeCustomer(team)).id);
        const change = { productId: plan.id, replacesSubscriptionId: old.id };
        const session = await open({ ...change, couponId: coupon.id });
        expect(await load(session.id)).toMatchObject(fullPrice);
        expect(
          await errorOf(await call(applyCoupon, { ...byKey(session), body: { code: coupon.code } })),
        ).toEqual([409, "not_supported"]);
        const forever = await makeCoupon({ duration: "forever" });
        expect(await open({ ...change, couponId: forever.id })).toMatchObject({
          appliedCouponId: forever.id,
          amount: 90_000_000n,
        });
      });
    });
  });

  describe("reading", () => {
    async function paid(extra: object = {}, completedAt = new Date()) {
      const product = await sellable();
      const session = await open({
        productId: product.id,
        metadata: { note: "internal" },
        ...extra,
      });
      // As in real life: the payment makes the record.
      const customer = await makeCustomer(team);
      const payment = await makePayment(team, product.id, customer.id);
      await db
        .update(checkoutSessions)
        .set({ status: "completed", completedAt, paymentId: payment.id })
        .where(eq(checkoutSessions.id, session.id));
      return session;
    }

    it("gives a portal token only to the buyer's link, and only for an hour", async () => {
      const session = await paid();
      const token = async (options: object) =>
        (await (await call(readSession, options)).json()).portalToken;
      expect(await token({ params: { id: session.id } })).toBeNull();
      expect(await token(byKey(session))).toEqual(expect.any(String));
      const old = await paid({}, new Date(Date.now() - 61 * 60_000));
      expect(await token(byKey(old))).toBeNull();
      const named = await paid({ customerId: "cust_x", restartedFrom: old.id });
      expect(await token(byKey(named))).toBeNull();
    });

    it("keeps the merchant's data from people who only know the id", async () => {
      const session = await paid();
      const text = await (await call(readSession, { params: { id: session.id } })).text();
      expect(JSON.parse(text)).toMatchObject({ metadata: {}, customerUuid: null, status: "completed" });
      expect(text).not.toContain(session.clientSecret);
      const own = await (
        await call(readSession, { key: team.key, params: { id: session.id } })
      ).json();
      expect(own.metadata).toEqual({ note: "internal" });
      expect(own.paymentId).toEqual(expect.any(String));
      expect(own.portalToken).toBeNull();
      const other = await makeTeam(false);
      expect(
        (await call(readSession, { key: other.key, params: { id: session.id } })).status,
      ).toBe(404);
    });

    it.each([
      ["confirmed", { seen: true }],
      ["reverted", { reverted: true }],
      ["dropped", { reverted: true }],
      ["pending", {}],
    ])("tells the waiting page about a payment that is %s", async (relay, shown) => {
      const session = await open({ productId: (await sellable()).id });
      await db
        .update(checkoutSessions)
        .set({ status: "relaying", relayTxHash: `0x${"cd".repeat(32)}` })
        .where(eq(checkoutSessions.id, session.id));
      chain.relay = relay;
      const { seen, reverted } = await (await call(readSession, byKey(session))).json();
      expect({ seen, reverted }).toEqual({ seen: undefined, reverted: undefined, ...shown });
    });

    it("says expired in every open state, but not while a payment is on its way", async () => {
      const product = await sellable();
      const status = async (values: Partial<typeof checkoutSessions.$inferInsert>) => {
        const session = await open({ productId: product.id, ttlMs: -1000 });
        await db.update(checkoutSessions).set(values).where(eq(checkoutSessions.id, session.id));
        return (await (await call(readSession, { params: { id: session.id } })).json()).status;
      };
      expect(await status({ status: "viewed" })).toBe("expired");
      expect(await status({ status: "awaiting_currency" })).toBe("expired");
      expect(await status({ status: "viewed", relayInFlightAt: new Date() })).toBe("viewed");
      expect(await status({ status: "relaying" })).toBe("relaying");
      expect((await call(readSession, { params: { id: "nope" } })).status).toBe(404);
    });
  });

  describe("payment links and restarts", () => {
    const visit = async (linkId: string) => {
      redirected.to = "";
      const page = await PayPage({ params: Promise.resolve({ linkId }) }).catch((e: Error) => {
        if (e.message !== "REDIRECT") throw e;
        return null;
      });
      if (!redirected.to) return { page, session: null };
      const [, id, key] = /^\/checkout\/([^?]+)\?key=(.+)$/.exec(redirected.to)!;
      const session = await load(id);
      expect(session.clientSecret).toBe(key);
      return { page: null, session };
    };
    const makeLink = async (body: object) => {
      const response = await call(createPaymentLink, { key: team.key, body: { name: "l", ...body } });
      expect(response.status).toBe(201);
      return response.json();
    };

    it("makes payable sessions from a link with and without a currency", async () => {
      const product = await sellable();
      const { session: fixed } = await visit((await makeLink({ productId: product.id, ...USDC })).id);
      expect(fixed).toMatchObject({ status: "active", maxFeeBps: 50, merchantWallet: TEAM_WALLET });
      const { session: free } = await visit((await makeLink({ productId: product.id })).id);
      expect(free).toMatchObject({ status: "awaiting_currency", merchantWallet: TEAM_WALLET });
    });

    it("counts payments, not visits", async () => {
      const product = await sellable();
      const link = await makeLink({ productId: product.id, ...USDC, maxRedemptions: 1 });
      const count = async () =>
        (await (await call(listPaymentLinks, { key: team.key })).json())[0].redemptionCount;
      const { session } = await visit(link.id);
      await visit(link.id);
      expect(await count()).toBe(0);
      expect(await paymentLinkHasRoom(link.id)).toBe(true);
      await db
        .update(checkoutSessions)
        .set({ status: "completed" })
        .where(eq(checkoutSessions.id, session!.id));
      expect(await count()).toBe(1);
      expect(await paymentLinkHasRoom(link.id)).toBe(false);
      expect((await visit(link.id)).session).toBeNull();
    });

    it.each([
      [{ networkKey: "solana", tokenSymbol: "USDC" }, 409],
      [{ networkKey: "nope", tokenSymbol: "USDC" }, 400],
      [{ networkKey: "base-sepolia", tokenSymbol: "DAI" }, 400],
    ])("refuses a link for %j", async (currency, status) => {
      const product = await sellable();
      const response = await call(createPaymentLink, {
        key: team.key,
        body: { name: "l", productId: product.id, ...currency },
      });
      expect(response.status).toBe(status);
    });

    it.each([
      "solana",
      "solana-devnet",
      "bitcoin",
      "bitcoin-testnet",
      "litecoin",
      "litecoin-testnet",
    ])("does not offer %s anywhere", async (networkKey) => {
      const product = await sellable();
      const currency = { networkKey, tokenSymbol: "USDC" };
      const session = await open({ productId: product.id, currency: null });
      for (const response of [
        await call(createCheckout, { key: team.key, body: { productId: product.id, ...currency } }),
        await call(createPaymentLink, {
          key: team.key,
          body: { name: "l", productId: product.id, ...currency },
        }),
        await call(pickCurrency, { ...byKey(session), body: currency }),
      ]) {
        expect(await errorOf(response)).toEqual([409, "network_unavailable"]);
      }
      // A link stored before the gate existed shows a message, not a checkout.
      const [old] = await db
        .insert(paymentLinks)
        .values({
          organizationId: team.id,
          productId: product.id,
          name: "old",
          ...currency,
          livemode: false,
        })
        .returning();
      const { page, session: none } = await visit(old.id);
      expect(none).toBeNull();
      expect(page?.props.problem.code).toBe("network_unavailable");
    });

    const restart = async (id: string, pageOf = id) => {
      const RestartPage = await restartPage();
      const page = await RestartPage({
        params: Promise.resolve({ sessionId: pageOf }),
        searchParams: Promise.resolve({}),
      });
      type Form = ReactElement<{ action: (data: FormData) => Promise<void> }>;
      const form = Children.toArray(
        (page as ReactElement<{ children: ReactNode }>).props.children,
      ).find((child): child is Form => isValidElement(child) && child.type === "form");
      if (!form) throw new Error("The page has no form");
      const data = new FormData();
      data.set("sessionId", id);
      redirected.to = "";
      await form.props.action(data).catch((e: Error) => {
        if (e.message !== "REDIRECT") throw e;
      });
      const id2 = /^\/checkout\/([0-9a-f-]{36})\?key=/.exec(redirected.to)?.[1];
      return id2 ? load(id2) : null;
    };

    it("restarts at the full price of today, once per source", async () => {
      const product = await sellable({ allowQuantity: true, taxRateBps: 2000 });
      const spent = await makeCoupon({ maxRedemptions: 1 });
      const expired = async () => {
        const session = await open({ productId: product.id, quantity: 2, couponId: spent.id });
        await call(patchSession, { ...byKey(session), body: { customer: { email: "a@b.co" } } });
        await db
          .update(checkoutSessions)
          .set({ status: "expired" })
          .where(eq(checkoutSessions.id, session.id));
        return session;
      };
      const [a, b] = [await expired(), await expired()];
      expect(a.amount).toBe(216_000_000n);
      await db.update(coupons).set({ redemptionCount: 1 }).where(eq(coupons.id, spent.id));

      const first = await restart(a.id);
      expect(first).toMatchObject({
        amount: 240_000_000n,
        quantity: 2,
        appliedCouponId: null,
        maxFeeBps: 50,
        restartedFrom: a.id,
        buyerEmail: null,
      });
      expect((await restart(a.id))?.id).toBe(first?.id);
      expect((await restart(b.id))?.id).not.toBe(first?.id);

      // Somebody else who knows the old id gets a checkout of their own.
      browser.clear();
      const stranger = await restart(a.id);
      expect(stranger?.restartedFrom).toBe(a.id);
      expect(stranger?.id).not.toBe(first?.id);
    });

    it("does not restart into a product that is off", async () => {
      const product = await sellable();
      const session = await open({ productId: product.id });
      await db
        .update(checkoutSessions)
        .set({ status: "expired" })
        .where(eq(checkoutSessions.id, session.id));
      await db
        .update(productPrices)
        .set({ isActive: false })
        .where(eq(productPrices.productId, product.id));
      expect(await restart(session.id)).toBeNull();
      expect(redirected.to).toContain("problem=no_active_prices");
    });

  describe("what a key does not give", () => {
    const expire = (id: string) =>
      db.update(checkoutSessions).set({ status: "expired" }).where(eq(checkoutSessions.id, id));
    const read = async (session: { id: string; clientSecret: string }) =>
      (await call(readSession, byKey(session))).json();

    it("the merchant's data, after a restart by somebody who knows the old id", async () => {
      const session = await open({
        productId: (await sellable()).id,
        customerId: "vip-7",
        metadata: { note: "internal" },
      });
      await expire(session.id);
      const next = await restart(session.id);
      expect(await read(next!)).toMatchObject({ metadata: {}, customerId: null });
      expect(await load(next!.id)).toMatchObject({ customerId: "vip-7", metadata: { note: "internal" } });
    });

    it("the payer's other payments, to whoever opened the link first", async () => {
      const product = await sellable();
      const link = await makeLink({ productId: product.id, ...USDC });
      const paid = async (customer: Awaited<ReturnType<typeof makeCustomer>>) => {
        const { session } = await visit(link.id);
        const payment = await makePayment(team, product.id, customer.id);
        await db
          .update(checkoutSessions)
          .set({ status: "completed", completedAt: new Date(), paymentId: payment.id })
          .where(eq(checkoutSessions.id, session!.id));
        return read(session!);
      };
      const nobody = { portalToken: null, customerUuid: null };
      // Known before the checkout was opened.
      const old = await makeCustomer(team, {
        customerId: "anon_0xold",
        createdAt: new Date(Date.now() - 86_400_000),
      });
      expect(await paid(old)).toMatchObject(nobody);
      // Made after it, but by another checkout.
      const busy = await makeCustomer(team, {
        customerId: "anon_0xbusy",
        createdAt: new Date(Date.now() + 60_000),
      });
      await makePayment(team, product.id, busy.id);
      expect(await paid(busy)).toMatchObject(nobody);
      // Made by this checkout: the buyer gets the portal link.
      const fresh = await makeCustomer(team, {
        customerId: "anon_0xnew",
        createdAt: new Date(Date.now() + 60_000),
      });
      expect(await paid(fresh)).toMatchObject({
        portalToken: expect.any(String),
        customerUuid: fresh.id,
      });
      // The same for a subscription this checkout started, but not next to another.
      const subscriber = await makeCustomer(team, {
        customerId: "anon_0xsub",
        createdAt: new Date(Date.now() + 60_000),
      });
      const { session } = await visit(link.id);
      const payment = await makePayment(team, product.id, subscriber.id);
      const subscription = await subscriptionOf(product.id, subscriber.id);
      await db
        .update(checkoutSessions)
        .set({
          status: "completed",
          completedAt: new Date(),
          paymentId: payment.id,
          subscriptionId: subscription.id,
        })
        .where(eq(checkoutSessions.id, session!.id));
      expect(await read(session!)).toMatchObject({ customerUuid: subscriber.id });
      await subscriptionOf(product.id, subscriber.id);
      expect(await read(session!)).toMatchObject(nobody);
    });

    it("a use of the merchant's idempotency keys", async () => {
      const product = await sellable();
      const session = await open({ productId: product.id });
      const { code } = await makeCoupon();
      const headers = { "idempotency-key": "order-1001" };
      const buyer = byKey(session);
      const applied = await call(applyCoupon, {
        ...buyer,
        headers: { ...buyer.headers, ...headers },
        body: { code },
      });
      expect(applied.status).toBe(200);
      const created = await call(createCheckout, {
        key: team.key,
        headers,
        body: { productId: product.id },
      });
      expect(created.status).toBe(201);
    });
  });

  describe("edges", () => {
    const expire = (id: string) =>
      db.update(checkoutSessions).set({ status: "expired" }).where(eq(checkoutSessions.id, id));

    it("restarts nothing of an archived link", async () => {
      const link = await makeLink({ productId: (await sellable()).id, ...USDC });
      const { session } = await visit(link.id);
      await db.update(paymentLinks).set({ isActive: false }).where(eq(paymentLinks.id, link.id));
      await expire(session!.id);
      expect(await restart(session!.id)).toBeNull();
      expect(redirected.to).toContain("problem=not_found");
    });

    it("sells an archived plan only to who already has it", async () => {
      const product = await sellable({ type: "subscription", billingInterval: "monthly" });
      const old = await subscriptionOf(product.id, (await makeCustomer(team)).id);
      await db.update(products).set({ isActive: false }).where(eq(products.id, product.id));
      const ask = (replacesSubscriptionId: string | null) =>
        createCheckoutSession({
          organizationId: team.id,
          livemode: false,
          productId: product.id,
          currency: USDC,
          ttlMs: 60_000,
          replacesSubscriptionId,
        });
      expect(await ask(null)).toMatchObject({ ok: false, code: "product_inactive" });
      expect(await ask(old.id)).toMatchObject({ ok: true });
    });

    it("sends a change of plan back to the portal instead of selling it twice", async () => {
      const product = await sellable({ type: "subscription", billingInterval: "monthly" });
      const old = await subscriptionOf(product.id, (await makeCustomer(team)).id);
      const session = await open({ productId: product.id, replacesSubscriptionId: old.id });
      await expire(session.id);
      const RestartPage = await restartPage();
      const page = await RestartPage({
        params: Promise.resolve({ sessionId: session.id }),
        searchParams: Promise.resolve({}),
      });
      expect(JSON.stringify(page)).toContain("customer portal");
      expect(JSON.stringify(page)).not.toContain('"form"');
      // The form of another checkout can still name this one.
      const other = await open({ productId: (await sellable()).id });
      await expire(other.id);
      expect(await restart(session.id, other.id)).toBeNull();
      expect(redirected.to).toContain("problem=subscription_change");
    });

    it("drops a coupon that has become worth the whole price", async () => {
      const product = await sellable({}, 10_000_000n);
      const coupon = await makeCoupon({ type: "fixed", percentOff: null, amountOffCents: 500 });
      const session = await open({ productId: product.id, couponId: coupon.id });
      await expire(session.id);
      await db
        .update(productPrices)
        .set({ amount: 5_000_000n })
        .where(eq(productPrices.productId, product.id));
      expect(await restart(session.id)).toMatchObject({ amount: 5_000_000n, appliedCouponId: null });
    });

    it.each(["once", "repeating"] as const)(
      "restarts a subscription with a coupon for %s, or at the full price",
      async (duration) => {
        const plan = await sellable({ type: "subscription", billingInterval: "monthly" });
        await db
          .insert(productPrices)
          .values({ productId: plan.id, ...PERMIT2, amount: 100_000_000n, livemode: false });
        const coupon = await makeCoupon({ duration, durationInCycles: 3, maxRedemptions: 1 });
        const expired = async () => {
          const session = await open({ productId: plan.id, couponId: coupon.id });
          await expire(session.id);
          return session.id;
        };
        const [first, second, third] = [await expired(), await expired(), await expired()];
        expect(await restart(first)).toMatchObject({ appliedCouponId: coupon.id, amount: 90_000_000n });

        // The currency is gone, and the one that is left cannot take the coupon.
        const usdc = and(eq(productPrices.productId, plan.id), eq(productPrices.tokenSymbol, "USDC"));
        await db.update(productPrices).set({ isActive: false }).where(usdc);
        const next = await restart(second);
        expect(next?.status).toBe("awaiting_currency");
        await call(pickCurrency, { ...byKey(next!), body: PERMIT2 });
        const full = { appliedCouponId: null, discountAmount: null, amount: 100_000_000n };
        expect(await load(next!.id)).toMatchObject({ ...full, ...PERMIT2 });

        await db.update(productPrices).set({ isActive: true }).where(usdc);
        await db.update(coupons).set({ redemptionCount: 1 }).where(eq(coupons.id, coupon.id));
        expect(await restart(third)).toMatchObject({ ...full, ...USDC });
      },
    );

    it("takes the tax while the merchant's own country is unknown", async () => {
      await db
        .update(merchantProfiles)
        .set({ country: "" })
        .where(eq(merchantProfiles.organizationId, team.id));
      const session = await open({
        productId: (await sellable({ taxRateBps: 2000, reverseChargeEligible: true })).id,
      });
      await call(patchSession, {
        ...byKey(session),
        body: { customer: { country: "NL", taxId: "NL123456789B01" } },
      });
      expect((await load(session.id)).amount).toBe(120_000_000n);
    });

    it("refuses a change when a payment starts between the check and the change", async () => {
      const session = await open({ productId: (await sellable()).id });
      const { code } = await makeCoupon();
      let edit!: Promise<Response>;
      await db.transaction(async (tx) => {
        await tx
          .update(checkoutSessions)
          .set({ relayInFlightAt: new Date() })
          .where(eq(checkoutSessions.id, session.id));
        edit = call(applyCoupon, { ...byKey(session), body: { code } });
        await new Promise((resolve) => setTimeout(resolve, 1500));
      });
      expect((await edit).status).toBe(409);
      expect((await load(session.id)).amount).toBe(100_000_000n);
    });

    it("keeps the address of the RPC provider out of the log", async () => {
      chain.down = true;
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      await call(createCheckout, { key: team.key, body: { productId: (await sellable()).id } });
      const logged = spy.mock.calls.flat().map((a) => (a instanceof Error ? a.message : String(a)));
      spy.mockRestore();
      expect(logged.join(" ")).toContain("[url]");
      expect(logged.join(" ")).not.toContain("secret-key");
    });

    it("refuses a quantity and a customer id the database cannot hold", async () => {
      const product = await sellable({ allowQuantity: true });
      const create = (body: object) =>
        call(createCheckout, { key: team.key, body: { productId: product.id, ...body } });
      expect(await errorOf(await create({ quantity: 3_000_000_000 }))).toEqual([
        400,
        "quantity_above_max",
      ]);
      const customerId = "x".repeat(501);
      expect(await errorOf(await create({ customerId }))).toEqual([400, "validation_failed"]);
      signIn({ userId: await makeMember(team.id, "admin"), organizationId: team.id });
      const link = await call(createPaymentLink, {
        key: team.key,
        body: { productId: product.id, name: "Long", customerId },
      });
      expect(await errorOf(link)).toEqual([400, "validation_failed"]);
    });

    it("does not let visitors without a known address shut each other out", async () => {
      const product = await sellable();
      const link = await makeLink({ productId: product.id, ...USDC });
      for (let i = 0; i < 65; i++) expect((await visit(link.id)).session).not.toBeNull();
      for (let i = 0; i < 65; i++) {
        const session = await open({ productId: product.id });
        const response = await call(patchSession, { ...byKey(session), body: { status: "viewed" } });
        expect(response.status).toBe(200);
      }
    });

    it("limits how often one checkout is restarted", async () => {
      const session = await open({ productId: (await sellable()).id });
      await expire(session.id);
      let made = 0;
      for (let i = 0; i < 35; i++) {
        browser.clear();
        if (await restart(session.id)) made++;
      }
      expect(made).toBe(30);
      expect(redirected.to).toContain("problem=rate_limited");
    });

    it("knows when a payment for a product is under way", async () => {
      const product = await sellable();
      const session = await open({ productId: product.id });
      const underWay = () => db.transaction((tx) => hasPaymentUnderWay(tx, product.id));
      const set = (values: Partial<typeof checkoutSessions.$inferInsert>) =>
        db.update(checkoutSessions).set(values).where(eq(checkoutSessions.id, session.id));
      expect(await underWay()).toBe(false);
      await set({ relayInFlightAt: new Date() });
      expect(await underWay()).toBe(true);
      await set({ relayInFlightAt: null, status: "relaying" });
      expect(await underWay()).toBe(true);
      await set({ status: "completed", relayTxHash: "0x1" });
      expect(await underWay()).toBe(false);
    });
  });
  });
});
