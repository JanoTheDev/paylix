/**
 * Runs the real event handling against a real Postgres. Only the chain read
 * and the mail senders are replaced.
 *
 * Needs a throwaway server; every test file gets a migrated database of its own:
 *   TEST_DATABASE_URL=postgres://postgres:pg@127.0.0.1:5432/postgres
 */
import { randomBytes, randomUUID } from "node:crypto";
import { createDb } from "@paylix/db/client";
import {
  checkoutSessions,
  customers,
  organization,
  products,
  subscriptions,
  unmatchedEvents,
  webhookDeliveries,
  webhooks,
} from "@paylix/db/schema";
import { WEBHOOK_EVENT_NAMES } from "@paylix/config/api-contract";
import { eq } from "drizzle-orm";
import { afterAll, vi } from "vitest";
import type { ChainEvent } from "../events";
import { hashSessionId } from "../session-match";

export const HAS_DB = Boolean(process.env.TEST_DATABASE_URL);

const { state, testDatabase } = await vi.hoisted(async () => {
  const testDatabase = process.env.TEST_DATABASE_URL
    ? await (await import("./test-db")).createTestDatabase()
    : null;
  process.env.DATABASE_URL ??= "postgres://unused:unused@127.0.0.1:1/unused";
  process.env.KEEPER_PRIVATE_KEY = `0x${"11".repeat(32)}`;
  process.env.PUBLIC_APP_URL = "https://pay.example.com/";
  process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS = `0x${"c0".repeat(20)}`;
  process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:1";
  process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"a1".repeat(20)}`;
  process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = `0x${"b2".repeat(20)}`;
  const state = {
    /** What the chain answers for the next subscription read. */
    chain: {} as Record<string, unknown>,
    alertFails: false,
    alerts: [] as Array<{ event: string; data: Record<string, unknown> }>,
    mails: [] as Array<Record<string, unknown>>,
  };
  return { state, testDatabase };
});
afterAll(() => testDatabase?.drop(), 60_000);

vi.mock("../chain-subscription", () => ({
  readChainSubscription: async () => {
    if (state.chain.error) throw state.chain.error;
    return state.chain;
  },
  findRoute: () => undefined,
}));
vi.mock("../operator-alert", () => ({
  alertOperator: async (event: string, data: Record<string, unknown>) => {
    if (state.alertFails) throw new Error("the mail queue is down");
    state.alerts.push({ event, data });
  },
}));
vi.mock("../invoices/send-email", () => ({
  sendInvoiceEmail: async (args: Record<string, unknown>) => {
    state.mails.push({ kind: "invoice", ...args });
  },
}));
vi.mock("../emails/send-subscription-email", () => ({
  sendSubscriptionEmail: async (args: Record<string, unknown>) => {
    state.mails.push(args);
  },
}));
vi.mock("../emails/send-trial-email", () => ({
  sendTrialEmail: async (args: Record<string, unknown>) => {
    state.mails.push(args);
  },
}));

export { state };
export const db = createDb(process.env.DATABASE_URL!);

export const VAULT = `0x${"a1".repeat(20)}` as const;
export const MANAGER = `0x${"b2".repeat(20)}` as const;
export const USDC = `0x${"c0".repeat(20)}` as const;
export const MONTH = 30 * 24 * 60 * 60;
export const hex = (bytes: number) => `0x${randomBytes(bytes).toString("hex")}` as `0x${string}`;

let block = 1_000n;

export async function makeTeam(livemode = false) {
  const id = `org_${randomUUID()}`;
  await db.insert(organization).values({ id, name: id, slug: id, createdAt: new Date() });
  await db.insert(webhooks).values({
    organizationId: id,
    url: "https://merchant.example.com/hook",
    secret: "s",
    events: [...WEBHOOK_EVENT_NAMES],
    livemode,
  });
  const [product] = await db
    .insert(products)
    .values({ organizationId: id, livemode, name: "Pro", type: "one_time" })
    .returning();
  const [plan] = await db
    .insert(products)
    .values({
      organizationId: id,
      livemode,
      name: "Plan",
      type: "subscription",
      billingInterval: "monthly",
    })
    .returning();
  return { id, livemode, product, plan, wallet: hex(20) };
}
export type Team = Awaited<ReturnType<typeof makeTeam>>;

export async function makeSession(
  team: Team,
  values: Partial<typeof checkoutSessions.$inferInsert> = {},
) {
  const id = randomUUID();
  const subscription = values.type === "subscription";
  const [row] = await db
    .insert(checkoutSessions)
    .values({
      id,
      customerIdHash: hashSessionId(id),
      organizationId: team.id,
      livemode: team.livemode,
      productId: subscription ? team.plan.id : team.product.id,
      merchantWallet: team.wallet,
      customerId: `cust_${id.slice(0, 8)}`,
      amount: 10_000_000n,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      status: "viewed",
      expiresAt: new Date(Date.now() + 30 * 60_000),
      metadata: { orderId: "order_42" },
      ...values,
    })
    .returning();
  return row;
}

export async function makeSubscription(
  team: Team,
  values: Partial<typeof subscriptions.$inferInsert> = {},
) {
  const [customer] = await db
    .insert(customers)
    .values({
      organizationId: team.id,
      livemode: team.livemode,
      customerId: `cust_${randomUUID()}`,
    })
    .returning();
  const [row] = await db
    .insert(subscriptions)
    .values({
      organizationId: team.id,
      livemode: team.livemode,
      productId: team.plan.id,
      customerId: customer.id,
      subscriberAddress: hex(20),
      contractAddress: MANAGER,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      status: "active",
      onChainId: String(Math.floor(Math.random() * 1e12)),
      intervalSeconds: MONTH,
      ...values,
    })
    .returning();
  return { ...row, externalCustomerId: customer.customerId };
}

export function event<T extends ChainEvent["type"]>(
  type: T,
  args: Record<string, unknown>,
  values: Partial<ChainEvent> = {},
): ChainEvent {
  block += 1n;
  return {
    type,
    args,
    networkKey: "base-sepolia",
    livemode: false,
    contract: type === "PaymentReceived" ? VAULT : MANAGER,
    txHash: hex(32),
    blockNumber: block,
    logIndex: 3,
    ...values,
  } as ChainEvent;
}

/** The event a buyer's correct payment of `session` causes. */
export function paymentFor(
  session: { id: string; merchantWallet: string; amount: bigint },
  args: Record<string, unknown> = {},
  values: Partial<ChainEvent> = {},
) {
  return event(
    "PaymentReceived",
    {
      payer: hex(20),
      merchant: session.merchantWallet,
      token: USDC,
      amount: session.amount,
      fee: session.amount / 200n,
      productId: hex(32),
      customerId: hashSessionId(session.id),
      timestamp: BigInt(Math.floor(Date.now() / 1000)),
      ...args,
    },
    values,
  );
}

/** The event a buyer's correct first payment of a subscription causes. */
export function creationFor(
  session: { id: string; merchantWallet: string; amount: bigint },
  args: Record<string, unknown> = {},
  values: Partial<ChainEvent> = {},
) {
  const amount = (args.amount as bigint | undefined) ?? session.amount;
  return event(
    "SubscriptionCreated",
    {
      subscriptionId: BigInt(Math.floor(Math.random() * 1e12)),
      subscriber: hex(20),
      merchant: session.merchantWallet,
      token: USDC,
      amount,
      interval: BigInt(MONTH),
      productId: hex(32),
      customerId: hashSessionId(session.id),
      charge: {
        amount,
        fee: amount / 200n,
        timestamp: BigInt(Math.floor(Date.now() / 1000)),
        logIndex: 2,
      },
      ...args,
    },
    values,
  );
}

export async function reloadSession(id: string) {
  const [row] = await db.select().from(checkoutSessions).where(eq(checkoutSessions.id, id));
  return row;
}
export async function reloadSubscription(id: string) {
  const [row] = await db.select().from(subscriptions).where(eq(subscriptions.id, id));
  return row;
}
export async function keptEvent(txHash: string) {
  const [row] = await db.select().from(unmatchedEvents).where(eq(unmatchedEvents.txHash, txHash));
  return row;
}
/** Webhook events written for the team, oldest first. */
export async function webhooksOf(team: { id: string }) {
  const rows = await db
    .select({ event: webhookDeliveries.event, payload: webhookDeliveries.payload })
    .from(webhookDeliveries)
    .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
    .where(eq(webhooks.organizationId, team.id))
    .orderBy(webhookDeliveries.createdAt);
  return rows.map((row) => ({
    event: row.event,
    data: (row.payload as { data: Record<string, unknown> }).data,
  }));
}
