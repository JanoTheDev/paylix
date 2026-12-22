import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDatabase, type TestDatabase, testServerUrl } from "./test-db";

const world = vi.hoisted(() => ({
  balances: {} as Record<string, bigint | Error>,
  told: [] as Array<{ event: string; data: Record<string, unknown> }>,
}));
const network = vi.hoisted(() => (key: string, symbol: string, livemode: boolean) => ({
  networkKey: key,
  livemode,
  rpcUrl: "http://unused",
  chain: { name: key, nativeCurrency: { symbol } },
}));
vi.mock("../config", async () => ({
  config: {
    databaseUrl: process.env.DATABASE_URL,
    keeperPrivateKey: `0x${"1".repeat(64)}`,
    publicAppUrl: "http://x",
  },
  deployments: [
    network("base-sepolia", "ETH", false),
    network("base", "ETH", true),
    network("polygon", "POL", true),
  ],
}));
vi.mock("viem", async (original) => ({
  ...(await original<typeof import("viem")>()),
  createPublicClient: ({ chain }: { chain: { name: string } }) => ({
    getBalance: async () => {
      const balance = world.balances[chain.name];
      if (balance instanceof Error) throw balance;
      return balance;
    },
  }),
}));
vi.mock("../operator-alert", () => ({
  alertOperator: async (event: string, data: Record<string, unknown>) => {
    world.told.push({ event, data });
  },
}));

const RICH = 10n ** 18n;
const EMPTY = 0n;

describe.skipIf(!testServerUrl)("operator alerts", () => {
  let t: TestDatabase;
  let runAlertChecks: typeof import("../alerts").runAlertChecks;
  beforeAll(async () => {
    t = await createTestDatabase();
    ({ runAlertChecks } = await import("../alerts"));
  }, 60_000);
  afterAll(() => t?.drop(), 60_000);
  beforeEach(async () => {
    world.balances = { "base-sepolia": RICH, base: RICH, polygon: RICH };
    world.told = [];
    await t.sql`TRUNCATE organization, system_status, unmatched_events CASCADE`;
  });
  const events = () => world.told.map((x) => x.event);

  it("a low test wallet does not hide a low live one, and each is told once", async () => {
    world.balances["base-sepolia"] = EMPTY;
    await runAlertChecks();
    world.balances.base = EMPTY;
    await runAlertChecks();
    await runAlertChecks();
    expect(world.told.map((x) => x.data.networkKey)).toEqual(["base-sepolia", "base"]);

    world.balances.base = RICH;
    await runAlertChecks();
    world.balances.base = EMPTY;
    await runAlertChecks();
    expect(world.told).toHaveLength(3);
  });

  it("knows the coin of the network, and survives a dead node", async () => {
    world.balances["base-sepolia"] = new Error("https://node.example/secret-key");
    world.balances.polygon = 10n ** 17n;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await runAlertChecks();
    expect(world.told).toMatchObject([
      { event: "system.keeper_balance_low", data: { networkKey: "polygon", balance: "0.1 POL" } },
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-key");
    log.mockRestore();
  });

  it("fires for stuck renewals, webhooks, unmatched events and trials", async () => {
    const org = `org_${randomUUID()}`;
    await t.sql`INSERT INTO organization (id, name, slug, created_at) VALUES (${org}, 'Shop', ${org}, now())`;
    const [product] = await t.sql`INSERT INTO products (organization_id, name, type, livemode)
      VALUES (${org}, 'Pro', 'subscription', true) RETURNING id`;
    const [customer] = await t.sql`INSERT INTO customers (organization_id, customer_id, livemode)
      VALUES (${org}, 'c', true) RETURNING id`;
    const sub = (values: Record<string, unknown>) =>
      t.sql`INSERT INTO subscriptions ${t.sql({
        organization_id: org,
        product_id: product.id,
        customer_id: customer.id,
        subscriber_address: "0x1",
        contract_address: "0x2",
        network_key: "base",
        token_symbol: "USDC",
        livemode: true,
        ...values,
      })}`;
    const hourAgo = new Date(Date.now() - 3_600_000);

    // A customer without money is not the operator's problem.
    await sub({ status: "past_due", last_charge_error: "insufficient_funds", next_charge_date: hourAgo });
    await runAlertChecks();
    expect(events()).toEqual([]);

    await sub({ status: "active", is_gift: true, next_charge_date: hourAgo });
    await sub({ status: "active", network_key: "gone", next_charge_date: hourAgo });
    await runAlertChecks();
    expect(events()).toEqual([]);

    // Never tried, so there is no error on the row.
    await sub({ status: "active", next_charge_date: hourAgo });
    await sub({ status: "trialing", trial_ends_at: hourAgo });
    for (const status of ["active", "active", "trial_conversion_failed"]) {
      await sub({ status, trial_ends_at: hourAgo });
    }
    const [hook] = await t.sql`INSERT INTO webhooks (organization_id, url, secret, events, livemode)
      VALUES (${org}, 'https://x', 's', '{payment.confirmed}', true) RETURNING id`;
    await t.sql`INSERT INTO webhook_deliveries (webhook_id, event, payload, status, livemode)
      SELECT ${hook.id}, 'payment.confirmed', '{}', 'failed', true FROM generate_series(1, 10)`;
    await t.sql`INSERT INTO unmatched_events (event_type, tx_hash, payload, livemode, created_at)
      SELECT 'PaymentReceived', i::text, '{}', true, now() - interval '1 hour' FROM generate_series(1, 51) i`;
    await runAlertChecks();
    expect(world.told.find((x) => x.event.includes("keeper"))?.data.waiting).toBe(2);
    expect(events().sort()).toEqual([
      "system.keeper_failure_rate_high",
      "system.trial_conversion_failure_rate_high",
      "system.unmatched_retry_queue_deep",
      "system.webhook_failure_rate_high",
    ]);
  });
});
