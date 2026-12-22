/** Makes a merchant with everything a payment needs, straight in the database. */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { NETWORKS, type NetworkKey } from "@paylix/config/networks";
import type { Address } from "viem";
import { labTokenAbi } from "./contracts";
import { BUILD_ENV, labAccount } from "./env";
import type { Lab } from "./lab";
import { startReceiver } from "./receiver";
import { WEBHOOK_EVENTS } from "../../config/src/api-contract";

export type ProductInput = {
  name?: string;
  /** Price in whole tokens, per symbol. Default: 10 USDC. */
  prices?: Record<string, string>;
  /** Makes it a subscription. */
  every?: "minutely" | "weekly" | "biweekly" | "monthly" | "quarterly" | "yearly";
  trialMinutes?: number;
  trialDays?: number;
  taxRateBps?: number;
  checkoutFields?: { firstName?: boolean; lastName?: boolean; email?: boolean; phone?: boolean };
  networkKey?: NetworkKey;
};

export type CheckoutInput = {
  customerId?: string;
  /** Leave out to let the buyer choose. */
  token?: string;
  networkKey?: NetworkKey;
  metadata?: Record<string, string>;
  successUrl?: string;
  quantity?: number;
};

export const units = (networkKey: NetworkKey, symbol: string, whole: string): bigint => {
  const { decimals } = (NETWORKS[networkKey].tokens as Record<string, { decimals: number }>)[symbol];
  const [a, b = ""] = whole.split(".");
  return BigInt(a + b.padEnd(decimals, "0"));
};

export type Merchant = Awaited<ReturnType<typeof createMerchant>>;

export async function createMerchant(lab: Lab, input: { livemode?: boolean; defaultWallet?: boolean } = {}) {
  const { sql } = lab;
  const livemode = input.livemode ?? true;
  const chain = livemode ? lab.live : lab.test;
  const id = randomBytes(5).toString("hex");
  const org = `org_${id}`;
  const user = `user_${id}`;
  const account = labAccount(`merchant ${id}`);
  const wallet = account.address;
  const mode = livemode ? "live" : "test";
  const apiKey = `sk_${mode}_${randomBytes(24).toString("base64url")}`;
  const secret = `whsec_${randomBytes(16).toString("hex")}`;
  const receiver = await startReceiver(secret);
  const email = `owner-${id}@merchant.test`;

  await sql`INSERT INTO "user" (id, name, email, email_verified) VALUES (${user}, 'Lab Merchant', ${email}, true)`;
  await sql`INSERT INTO organization (id, name, slug) VALUES (${org}, ${`Shop ${id}`}, ${id})`;
  await sql`INSERT INTO member (id, organization_id, user_id, role) VALUES (${`member_${id}`}, ${org}, ${user}, 'owner')`;
  await sql`INSERT INTO merchant_profiles (organization_id, legal_name, country, support_email, default_payout_wallet)
    VALUES (${org}, ${`Shop ${id} Ltd`}, 'DE', ${email}, ${input.defaultWallet ? wallet : null})`;
  await sql`INSERT INTO merchant_payout_wallets (organization_id, network_key, wallet_address)
    VALUES (${org}, ${chain.networkKey}, ${input.defaultWallet ? null : wallet})`;
  await sql`INSERT INTO api_keys (organization_id, name, key_hash, prefix, type, livemode)
    VALUES (${org}, 'lab', ${createHash("sha256").update(apiKey).digest("hex")}, ${apiKey.slice(0, 12)}, 'secret', ${livemode})`;

  const addWebhook = async (url: string, live = livemode) => {
    const [row] = await sql`INSERT INTO webhooks (organization_id, url, secret, events, livemode)
      VALUES (${org}, ${url}, ${secret}, ${Object.keys(WEBHOOK_EVENTS)}, ${live}) RETURNING id`;
    return row.id as string;
  };
  const webhookId = await addWebhook(receiver.url);

  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(lab.url + path, {
      method,
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };

  return {
    lab, org, user, email, account, wallet, livemode, chain, apiKey, secret, receiver, webhookId, addWebhook, api,

    async product(p: ProductInput = {}): Promise<string> {
      const network = p.networkKey ?? chain.networkKey;
      const [row] = await sql`
        INSERT INTO products (organization_id, name, type, billing_interval, trial_minutes, trial_days, tax_rate_bps, checkout_fields, livemode)
        VALUES (${org}, ${p.name ?? "Lab product"}, ${p.every ? "subscription" : "one_time"}, ${p.every ?? null},
          ${p.trialMinutes ?? null}, ${p.trialDays ?? null}, ${p.taxRateBps ?? null}, ${sql.json(p.checkoutFields ?? {})}, ${livemode})
        RETURNING id`;
      for (const [symbol, price] of Object.entries(p.prices ?? { USDC: "10" })) {
        await sql`INSERT INTO product_prices (product_id, network_key, token_symbol, amount, livemode)
          VALUES (${row.id}, ${network}, ${symbol}, ${units(network, symbol, price).toString()}, ${livemode})`;
      }
      return row.id;
    },

    /** Creates a checkout as a shop does, with the secret key. Returns its id. */
    async checkout(productId: string, c: CheckoutInput = {}): Promise<string> {
      const { token, networkKey, ...rest } = c;
      const res = await api("POST", "/api/checkout", {
        productId,
        ...rest,
        ...(token ? { networkKey: networkKey ?? chain.networkKey, tokenSymbol: token } : {}),
      });
      if (res.status !== 201) throw new Error(`checkout refused: ${res.status} ${JSON.stringify(res.body)}`);
      return res.body.checkoutId;
    },

    async coupon(c: { percent?: number; cents?: number; duration?: "once" | "forever" | "repeating"; cycles?: number; max?: number }): Promise<string> {
      const code = `C${randomBytes(4).toString("hex").toUpperCase()}`;
      await sql`INSERT INTO coupons (organization_id, code, type, percent_off, amount_off_cents, duration, duration_in_cycles, max_redemptions, livemode)
        VALUES (${org}, ${code}, ${c.percent ? "percent" : "fixed"}, ${c.percent ?? null}, ${c.cents ?? null},
          ${c.duration ?? "once"}, ${c.cycles ?? null}, ${c.max ?? null}, ${livemode})`;
      return code;
    },

    async paymentLink(productId: string, l: { token?: string; max?: number } = {}): Promise<string> {
      const [row] = await sql`INSERT INTO payment_links (organization_id, product_id, name, network_key, token_symbol, max_redemptions, livemode)
        VALUES (${org}, ${productId}, 'Lab link', ${l.token ? chain.networkKey : null}, ${l.token ?? null}, ${l.max ?? null}, ${livemode}) RETURNING id`;
      return row.id;
    },

    /** Opens a payment link as a visitor does. Returns the id of the checkout it makes. */
    async openLink(linkId: string): Promise<string> {
      await fetch(`${lab.url}/pay/${linkId}`, { redirect: "manual" }).then((r) => r.text());
      const [row] = await sql`SELECT id FROM checkout_sessions WHERE payment_link_id = ${linkId} ORDER BY created_at DESC LIMIT 1`;
      if (!row) throw new Error("the payment link made no checkout");
      return row.id;
    },

    session: async (checkoutId: string) => (await sql`SELECT * FROM checkout_sessions WHERE id = ${checkoutId}`)[0],
    payments: () => sql`SELECT * FROM payments WHERE organization_id = ${org} ORDER BY created_at`,
    subscriptions: () => sql`SELECT * FROM subscriptions WHERE organization_id = ${org} ORDER BY created_at`,

    /** Calls a portal route as the customer does who followed the portal link. */
    async portal(customerId: string, action: string, subscriptionId: string) {
      const link = await api("GET", `/api/customers/${customerId}/portal-url`);
      const url = new URL(link.body.url);
      const res = await fetch(`${lab.url}/api/portal/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ customerId: url.pathname.split("/").pop(), token: url.searchParams.get("token"), subscriptionId }),
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as any };
    },

    /** A signed-in dashboard session, as a Cookie header. */
    async cookie(): Promise<string> {
      const token = randomBytes(24).toString("base64url");
      await sql`INSERT INTO session (id, expires_at, token, updated_at, user_id, active_organization_id)
        VALUES (${randomUUID()}, now() + interval '6 days', ${token}, now(), ${user}, ${org})`;
      const mac = createHmac("sha256", BUILD_ENV.BETTER_AUTH_SECRET).update(token).digest("base64");
      return `better-auth.session_token=${encodeURIComponent(`${token}.${mac}`)}; paylix_mode=${mode}`;
    },

    async balance(symbol = "USDC", of: Address = wallet): Promise<bigint> {
      return chain.client.readContract({ address: chain.tokens[symbol], abi: labTokenAbi, functionName: "balanceOf", args: [of] });
    },
  };
}
