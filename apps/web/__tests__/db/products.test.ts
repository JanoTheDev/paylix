// First: it sets the database address before anything opens a connection.
import { call, db, makeProduct, makeTeam, signIn, TEST_DB, type Team } from "./setup";
import { auditLogs, checkoutSessions, merchantPayoutWallets, merchantProfiles, products } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST as checkout } from "@/app/api/checkout/route";
import { GET as read, PATCH as update } from "@/app/api/products/[id]/route";
import { POST as create } from "@/app/api/products/route";

// A checkout reads these from the chain.
vi.mock("@/lib/accepted-tokens", () => ({ isTokenAccepted: async () => true }));
vi.mock("@/lib/contract-version", () => ({ areContractsCurrent: async () => true }));
vi.mock("@/app/api/_shared/platform-fee", async (original) => ({
  ...(await original<object>()),
  getPlatformFeeBps: async () => 50n,
}));
process.env.BASE_SEPOLIA_RPC_URL = "http://127.0.0.1:1";
process.env.BASE_SEPOLIA_PAYMENT_VAULT = `0x${"11".repeat(20)}`;
process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = `0x${"22".repeat(20)}`;
process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS = `0x${"33".repeat(20)}`;

const usdc = (amount = "10000000") => ({
  networkKey: "base-sepolia",
  tokenSymbol: "USDC",
  amount,
});

describe.skipIf(!TEST_DB)("products", () => {
  let team: Team;

  beforeEach(async () => {
    signIn(null);
    team = await makeTeam();
  });

  const post = (body: object) =>
    call(create, { key: team.key, body: { name: "Pro", type: "one_time", prices: [usdc()], ...body } });
  const patch = (id: string, body: object) =>
    call(update, { key: team.key, method: "PATCH", params: { id }, body });
  const get = async (id: string) =>
    (await call(read, { key: team.key, params: { id } })).json();
  const code = async (response: Response) => [response.status, (await response.json()).error?.code];

  it("is created by key, read back with prices, and logged under the key", async () => {
    const response = await post({});
    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect(await get(id)).toMatchObject({
      id,
      allowQuantity: false,
      prices: [{ tokenSymbol: "USDC", amount: "10000000" }],
    });
    await expect
      .poll(() => db.select().from(auditLogs).where(eq(auditLogs.organizationId, team.id)))
      .toMatchObject([
        { action: "product.created", livemode: false, userId: null, details: { apiKeyId: team.keyId } },
      ]);
  });

  it("can allow a quantity", async () => {
    const { id } = await (await post({ allowQuantity: true, minQuantity: 2, maxQuantity: 5 })).json();
    expect(await get(id)).toMatchObject({ allowQuantity: true, minQuantity: 2, maxQuantity: 5 });
    expect((await patch(id, { maxQuantity: null })).status).toBe(200);
    expect(await get(id)).toMatchObject({ minQuantity: 2, maxQuantity: null });

    expect(await code(await post({ minQuantity: 5, maxQuantity: 2 }))).toEqual([400, "validation_failed"]);
    expect(await code(await post({ minQuantity: 3_000_000_000 }))).toEqual([400, "validation_failed"]);
    // Checked against what is stored, not only what is sent.
    expect(await code(await patch(id, { maxQuantity: 1 }))).toEqual([400, "validation_failed"]);
  });

  it("can be bought in the quantity it allows", async () => {
    const { id } = await (await post({ allowQuantity: true, maxQuantity: 3 })).json();
    const buy = (quantity: number) =>
      call(checkout, {
        key: team.key,
        body: { productId: id, quantity, networkKey: "base-sepolia", tokenSymbol: "USDC" },
      });
    await db.insert(merchantProfiles).values({
      organizationId: team.id,
      country: "NL",
      defaultPayoutWallet: `0x${"ab".repeat(20)}`,
    });
    await db
      .insert(merchantPayoutWallets)
      .values({ organizationId: team.id, networkKey: "base-sepolia", walletAddress: null });
    const bought = await buy(3);
    expect([bought.status, (await bought.json()).error]).toEqual([201, undefined]);
    expect((await buy(4)).status).toBe(400);
  });

  it("does not become a subscription without an interval", async () => {
    expect(await code(await post({ type: "subscription" }))).toEqual([400, "validation_failed"]);
    expect(await code(await post({ type: "recurring" }))).toEqual([400, "validation_failed"]);
    const { id } = await (await post({})).json();
    expect(await code(await patch(id, { type: "subscription" }))).toEqual([400, "validation_failed"]);
    expect((await patch(id, { type: "subscription", billingInterval: "monthly" })).status).toBe(200);
    expect((await patch(id, { name: "New" })).status).toBe(200);
    expect(await code(await patch(id, { billingInterval: null }))).toEqual([400, "validation_failed"]);
    expect(await get(id)).toMatchObject({ name: "New", billingInterval: "monthly" });
    await patch(id, { type: "one_time" });
    expect((await get(id)).billingInterval).toBeNull();
  });

  it("renews every minute in test mode only", async () => {
    const minutely = { type: "subscription", billingInterval: "minutely" };
    expect((await post(minutely)).status).toBe(201);

    const live = await makeTeam(true);
    const refused = await call(create, {
      key: live.key,
      body: { name: "Pro", prices: [usdc()], ...minutely },
    });
    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toContain("test mode");
    const change = async (interval: "monthly" | "minutely", body: object) => {
      const { id } = await makeProduct(live, { type: "subscription", billingInterval: interval });
      return (await call(update, { key: live.key, method: "PATCH", params: { id }, body })).status;
    };
    expect(await change("monthly", { billingInterval: "minutely" })).toBe(400);
    expect(await change("minutely", { name: "Old" })).toBe(200);
    expect(await change("minutely", { billingInterval: "monthly" })).toBe(200);
  });

  it("keeps its type and interval while a payment is under way", async () => {
    const monthly = { type: "subscription", billingInterval: "monthly" };
    const { id } = await (await post(monthly)).json();
    const [session] = await db
      .insert(checkoutSessions)
      .values({
        organizationId: team.id,
        livemode: false,
        productId: id,
        merchantWallet: "0x1",
        amount: 1n,
        status: "relaying",
        expiresAt: new Date(),
      })
      .returning();
    expect(await code(await patch(id, { billingInterval: "yearly" }))).toEqual([409, "relay_in_flight"]);
    expect(await code(await patch(id, { type: "one_time" }))).toEqual([409, "relay_in_flight"]);
    expect((await patch(id, { ...monthly, name: "New" })).status).toBe(200);
    expect(await get(id)).toMatchObject({ ...monthly, name: "New" });

    await db
      .update(checkoutSessions)
      .set({ status: "completed" })
      .where(eq(checkoutSessions.id, session.id));
    expect((await patch(id, { billingInterval: "yearly" })).status).toBe(200);
  });

  it("refuses prices nobody can pay", async () => {
    const { id } = await (await post({})).json();
    const cases: [object[], number, string][] = [
      [[usdc(), usdc("5")], 400, "invalid_price"],
      [[{ ...usdc(), networkKey: "nowhere" }], 400, "invalid_price"],
      [[{ ...usdc(), tokenSymbol: "constructor" }], 400, "invalid_price"],
      [[{ ...usdc(), networkKey: "base" }], 409, "network_unavailable"],
      [[{ ...usdc(), networkKey: "bitcoin", tokenSymbol: "BTC" }], 409, "network_unavailable"],
      [[usdc("0")], 400, "validation_failed"],
      [[usdc("-5")], 400, "validation_failed"],
      [[usdc("10.00")], 400, "validation_failed"],
    ];
    for (const [prices, status, error] of cases) {
      expect(await code(await post({ prices }))).toEqual([status, error]);
      expect(await code(await patch(id, { prices }))).toEqual([status, error]);
    }
    expect((await get(id)).prices).toHaveLength(1);
  });

  it("replaces prices, and none is fine too", async () => {
    const { id } = await (await post({})).json();
    expect((await patch(id, { prices: [usdc("7")] })).status).toBe(200);
    expect((await get(id)).prices).toMatchObject([{ amount: "7" }]);
    expect((await patch(id, { prices: [] })).status).toBe(200);
    expect((await get(id)).prices).toEqual([]);
  });

  it("stores a price of 1,000,000 in an 18-decimal token", async () => {
    const amount = `1000000${"0".repeat(18)}`;
    const { id } = await (await post({ prices: [usdc(amount)] })).json();
    expect((await get(id)).prices[0].amount).toBe(amount);
  });

  it("asks for an email address when there is a trial", async () => {
    const trial = { type: "subscription", billingInterval: "monthly", trialDays: 14 };
    const { id } = await (await post({ ...trial, checkoutFields: { email: false } })).json();
    expect((await get(id)).checkoutFields.email).toBe(true);
    await patch(id, { checkoutFields: { phone: true } });
    expect((await get(id)).checkoutFields).toEqual({ phone: true, email: true });
  });

  it("cannot be changed or read by another team", async () => {
    const product = await makeProduct(await makeTeam());
    expect((await patch(product.id, { name: "Mine" })).status).toBe(404);
    expect((await call(read, { key: team.key, params: { id: product.id } })).status).toBe(404);
    const [row] = await db.select().from(products).where(eq(products.id, product.id));
    expect(row.name).toBe("Pro");
  });
});
