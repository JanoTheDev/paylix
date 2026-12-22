/** A buyer without a browser: talks to the checkout as the page does. */
import { randomBytes, randomInt } from "node:crypto";
import type { NetworkKey } from "@paylix/config/networks";
import { type Address, maxUint256 } from "viem";
import { labTokenAbi, PERMIT2, waitFor, write } from "./contracts";
import { labAccount } from "./env";
import type { Lab } from "./lab";
import { units } from "./merchant";
import { signTerms, type Terms } from "./sign";

const DAY = 86_400;
const INTERVALS: Record<string, number> = {
  minutely: 60, weekly: 7 * DAY, biweekly: 14 * DAY, monthly: 30 * DAY, quarterly: 90 * DAY, yearly: 365 * DAY,
};

export type Answer = { status: number; body: any };
export type Buyer = Awaited<ReturnType<typeof createBuyer>>;

export async function createBuyer(lab: Lab, funds: Record<string, string> = { USDC: "1000" }, networkKey: NetworkKey = lab.live.networkKey) {
  const id = randomBytes(5).toString("hex");
  const account = labAccount(`buyer ${id}`);
  const chain = networkKey === lab.live.networkKey ? lab.live : lab.test;
  // Requests come from an address of their own, as through a proxy, so one
  // test's rate limit is not another's.
  const ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  let cookies: Record<string, string> = {};
  // Checkouts opened through their link, whose key is needed for every change.
  const keys: Record<string, string> = {};

  const http = async (method: string, path: string, body?: unknown): Promise<Answer> => {
    const res = await fetch(lab.url + path, {
      method,
      redirect: "manual",
      headers: {
        "x-forwarded-for": ip,
        ...Object.fromEntries(Object.entries(keys).filter(([k]) => path.startsWith(`/api/checkout/${k}`)).map(([, v]) => ["x-checkout-key", v])),
        cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; "),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      cookies = { ...cookies, [pair.slice(0, pair.indexOf("="))]: pair.slice(pair.indexOf("=") + 1) };
    }
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) };
    } catch {
      return { status: res.status, body: res.headers.get("location") ?? text };
    }
  };

  const buyer = {
    account,
    address: account.address,
    id,
    http,

    /** Gives (or, negative, takes away) whole tokens. */
    async fund(symbol: string, whole: string) {
      const token = chain.tokens[symbol];
      const amount = units(networkKey, symbol, whole);
      // The test chain's USDC is the repo's MockUSDC: only its owner can mint.
      await write(chain.client, labAccount("deployer"), token, labTokenAbi, "mint", [account.address, amount]);
    },
    /** Sends everything elsewhere, so the next charge cannot be paid. */
    async empty(symbol = "USDC") {
      await chain.client.setBalance({ address: account.address, value: 10n ** 18n });
      await write(chain.client, account, chain.tokens[symbol], labTokenAbi, "transfer", [labAccount("elsewhere").address, await buyer.balance(symbol)]);
    },
    /** Lets Permit2 use a token, once per token and wallet; needs gas. */
    async approvePermit2(symbol: string) {
      await chain.client.setBalance({ address: account.address, value: 10n ** 18n });
      await write(chain.client, account, chain.tokens[symbol], labTokenAbi, "approve", [PERMIT2, maxUint256]);
    },
    balance: (symbol = "USDC"): Promise<bigint> =>
      chain.client.readContract({ address: chain.tokens[symbol], abi: labTokenAbi, functionName: "balanceOf", args: [account.address] }),

    /** Opens the checkout page, as the browser does. */
    async open(checkoutId: string): Promise<Answer> {
      const [row] = await lab.sql`SELECT client_secret FROM checkout_sessions WHERE id = ${checkoutId}`;
      if (row) keys[checkoutId] = row.client_secret;
      const page = await http("GET", `/checkout/${checkoutId}?key=${row?.client_secret}`);
      if (page.status !== 200) return page;
      const session = await http("GET", `/api/checkout/${checkoutId}`);
      await http("PATCH", `/api/checkout/${checkoutId}`, { status: "viewed" });
      return session;
    },
    pick: (checkoutId: string, tokenSymbol: string, network: string = networkKey) =>
      http("POST", `/api/checkout/${checkoutId}/pick-currency`, { networkKey: network, tokenSymbol }),
    coupon: (checkoutId: string, code: string) => http("POST", `/api/checkout/${checkoutId}/apply-coupon`, { code }),
    details: (checkoutId: string, customer: Record<string, string>) => http("PATCH", `/api/checkout/${checkoutId}`, { customer }),

    /** Signs what the checkout shows right now. `change` signs something else instead. */
    async sign(checkoutId: string, change: Partial<Terms> = {}) {
      const { body: s } = await http("GET", `/api/checkout/${checkoutId}`);
      const [product] = await lab.sql`SELECT trial_minutes, trial_days FROM products WHERE id = ${s.productId}`;
      const [row] = await lab.sql`SELECT s.subtotal_amount, s.tax_rate_bps, c.duration, c.duration_in_cycles
        FROM checkout_sessions s LEFT JOIN coupons c ON c.id = s.applied_coupon_id WHERE s.id = ${checkoutId}`;
      const amount = BigInt(s.amount);
      // The contract takes such a coupon off itself, so the full price is signed.
      const firstChargesOnly = s.type === "subscription" && row.duration && row.duration !== "forever";
      const subtotal = BigInt(row.subtotal_amount ?? 0);
      const full = subtotal + (subtotal * BigInt(row.tax_rate_bps ?? 0)) / 10_000n;
      return signTerms(lab, account, {
        sessionId: s.id,
        productId: s.productId,
        networkKey: s.networkKey,
        tokenSymbol: s.tokenSymbol,
        merchantWallet: s.merchantWallet as Address,
        amount: firstChargesOnly ? full : amount,
        discount: firstChargesOnly
          ? { amount: full - amount, cycles: BigInt(row.duration === "once" ? 1 : row.duration_in_cycles) }
          : undefined,
        maxFeeBps: s.maxFeeBps,
        interval: s.type === "subscription" ? INTERVALS[s.billingInterval] : undefined,
        trialSeconds: product.trial_minutes ? product.trial_minutes * 60 : (product.trial_days ?? 0) * DAY,
        ...change,
      });
    },
    relay: (checkoutId: string, signed: unknown) => http("POST", `/api/checkout/${checkoutId}/relay`, signed),

    /** Opens, signs and pays; fails when the relay refuses. */
    async pay(checkoutId: string, change: Partial<Terms> = {}) {
      await buyer.open(checkoutId);
      const answer = await buyer.relay(checkoutId, await buyer.sign(checkoutId, change));
      if (answer.status !== 200) throw new Error(`relay refused: ${answer.status} ${JSON.stringify(answer.body)}`);
      return answer.body as { txHash?: `0x${string}`; trial?: boolean; subscriptionId?: string; portalToken?: string };
    },
    /** Waits until the shop sees the order as paid. */
    completed: (checkoutId: string, timeoutMs = 25_000) =>
      waitFor(async () => `checkout ${checkoutId} to complete, indexer: ${await lab.indexerState().catch(String)}`, async () => {
        const { body } = await http("GET", `/api/checkout/${checkoutId}`);
        return body.status === "completed" && body;
      }, timeoutMs),
  };
  for (const [symbol, whole] of Object.entries(funds)) await buyer.fund(symbol, whole);
  return buyer;
}
