// First: it sets the database address before anything opens a connection.
import {
  call,
  db,
  hex,
  makeCustomer,
  makeMember,
  makePayment,
  makeProduct,
  makeTeam,
  signIn,
  TEST_DB,
  type Team,
} from "./setup";
import { payments, refundRequests, refunds, webhookDeliveries, webhooks } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as refund } from "@/app/api/payments/[id]/refund/route";
import { POST as approve } from "@/app/api/refund-requests/[id]/approve/route";
import { POST as decline } from "@/app/api/refund-requests/[id]/decline/route";
import { GET as listRefunds } from "@/app/api/refunds/route";
import { startRpc, USDC } from "./rpc";

const CENT = 10_000n;

describe.skipIf(!TEST_DB)("refunds", () => {
  let rpc: Awaited<ReturnType<typeof startRpc>>;
  let team: Team;
  let customerId: string;
  let payment: typeof payments.$inferSelect;

  beforeAll(async () => {
    rpc = await startRpc();
    process.env.BASE_SEPOLIA_RPC_URL = rpc.url;
    process.env.BASE_SEPOLIA_PAYMENT_VAULT = hex(20);
    process.env.BASE_SEPOLIA_SUBSCRIPTION_MANAGER = hex(20);
    process.env.NEXT_PUBLIC_MOCK_USDC_ADDRESS = USDC;
  });
  afterAll(() => rpc.close());

  beforeEach(async () => {
    rpc.setDown(false);
    signIn(null);
    team = await makeTeam();
    const product = await makeProduct(team);
    const customer = await makeCustomer(team, { customerId: "alice" });
    customerId = customer.id;
    payment = await makePayment(team, product.id, customer.id, { blockNumber: 500 });
  });

  const back = (cents: number) => ({
    from: payment.toAddress as string,
    to: payment.fromAddress as string,
    value: BigInt(cents) * CENT,
  });
  const send = (txHash: string, amount: number, paymentId = payment.id) =>
    call(refund, { key: team.key, params: { id: paymentId }, body: { txHash, amount } });
  const code = async (response: Response) => (await response.json()).error?.code;
  const refunded = async () =>
    (await db.select().from(payments).where(eq(payments.id, payment.id)))[0].refundedCents;
  const rows = () => db.select().from(refunds).where(eq(refunds.paymentId, payment.id));
  const ask = async (amount: number) =>
    (
      await db
        .insert(refundRequests)
        .values({ organizationId: team.id, livemode: false, paymentId: payment.id, customerId, amount })
        .returning()
    )[0];

  it("records a refund by key, with its network and place in the transaction", async () => {
    const hash = rpc.mine([back(400)]);
    const response = await send(hash, 400);
    expect(response.status).toBe(201);
    expect(await rows()).toMatchObject([
      { amount: 400, networkKey: "base-sepolia", logIndex: 3, txHash: hash, createdBy: null },
    ]);
    expect(await refunded()).toBe(400);
    const list = await (await call(listRefunds, { key: team.key })).json();
    expect(list).toMatchObject({ refunds: [{ paymentId: payment.id }], has_more: false });
  });

  it("takes a transfer once, also in other letter case", async () => {
    const hash = rpc.mine([back(400)]);
    await send(hash, 400);
    const upper = `0x${hash.slice(2).toUpperCase()}`;
    const again = await send(upper, 400);
    expect([again.status, await code(again)]).toEqual([409, "duplicate"]);
    expect(await refunded()).toBe(400);
  });

  it("lets one transaction with two transfers prove two refunds, not three", async () => {
    const hash = rpc.mine([back(300), back(300)]);
    const answers = [await send(hash, 300), await send(hash, 300), await send(hash, 300)];
    expect(answers.map((a) => a.status)).toEqual([201, 201, 409]);
    expect(await refunded()).toBe(600);
  });

  it("takes the transfer that fits best when they differ in size", async () => {
    const hash = rpc.mine([back(500), back(300)]);
    expect((await send(hash, 300)).status).toBe(201);
    expect((await send(hash, 500)).status).toBe(201);
    expect((await rows()).map((row) => row.logIndex).sort()).toEqual([3, 4]);
  });

  it("treats a refund from before positions were kept as the whole transaction", async () => {
    const hash = rpc.mine([back(300), back(300)]);
    await db.insert(refunds).values({
      paymentId: payment.id,
      organizationId: team.id,
      amount: 300,
      txHash: hash,
      networkKey: "base-sepolia",
      status: "confirmed",
      livemode: false,
    });
    expect(await code(await send(hash, 300))).toBe("duplicate");
  });

  it("never refunds more than the payment when refunds arrive together", async () => {
    const hashes = Array.from({ length: 6 }, () => rpc.mine([back(1000)]));
    const answers = await Promise.all(hashes.map((hash) => send(hash, 1000)));
    expect(answers.filter((a) => a.status === 201)).toHaveLength(1);
    expect(await refunded()).toBe(1000);
    expect(await rows()).toHaveLength(1);
  });

  it("records one refund when the same transfer arrives many times at once", async () => {
    const hash = rpc.mine([back(100)]);
    const answers = await Promise.all(Array.from({ length: 6 }, () => send(hash, 100)));
    expect(answers.filter((a) => a.status === 201)).toHaveLength(1);
    expect(await refunded()).toBe(100);
  });

  it("refuses transfers that do not prove a refund", async () => {
    const stranger = hex(20);
    const cases: [string, number, string][] = [
      [rpc.mine([back(400)], { block: 499 }), 400, "refund_invalid"],
      [rpc.mine([back(400)], { reverted: true }), 400, "tx_reverted"],
      [rpc.mine([back(399)]), 400, "refund_invalid"],
      [rpc.mine([{ ...back(400), token: hex(20) }]), 400, "refund_invalid"],
      [rpc.mine([{ ...back(400), from: stranger }]), 400, "refund_invalid"],
      [rpc.mine([{ ...back(400), to: stranger }]), 400, "refund_invalid"],
      [rpc.mine([]), 400, "refund_invalid"],
      [rpc.mine([back(1001)]), 1001, "over_refund"],
      [hex(32), 400, "tx_not_found"],
    ];
    for (const [hash, amount, expected] of cases) {
      expect(await code(await send(hash, amount))).toBe(expected);
    }
    expect(await refunded()).toBe(0);
  });

  it("accepts the same request with the same key once the transaction is mined", async () => {
    const hash = hex(32);
    const again = () =>
      call(refund, {
        key: team.key,
        headers: { "idempotency-key": "r1" },
        params: { id: payment.id },
        body: { txHash: hash, amount: 100 },
      });
    expect(await code(await again())).toBe("tx_not_found");
    rpc.mine([back(100)], { hash });
    expect((await again()).status).toBe(201);
    expect((await again()).status).toBe(201);
    expect(await refunded()).toBe(100);
  });

  it("does not take the payment itself as its refund", async () => {
    const wallet = hex(20);
    const hash = rpc.mine([{ from: wallet, to: wallet, value: 1000n * CENT }]);
    await db
      .update(payments)
      .set({ fromAddress: wallet, toAddress: wallet, txHash: hash })
      .where(eq(payments.id, payment.id));
    expect(await code(await send(hash, 1000))).toBe("refund_invalid");
  });

  it("says when the network is down or is not this server's", async () => {
    const hash = rpc.mine([back(100)]);
    rpc.setDown(true);
    const down = await send(hash, 100);
    expect(down.status).toBe(503);
    expect(await down.text()).not.toContain(rpc.url);
    rpc.setDown(false);
    await db.update(payments).set({ chain: "polygon" }).where(eq(payments.id, payment.id));
    expect(await code(await send(hash, 100))).toBe("network_unavailable");
  });

  it("hides another team's payment", async () => {
    const other = await makeTeam();
    const hash = rpc.mine([back(100)]);
    const response = await call(refund, {
      key: other.key,
      params: { id: payment.id },
      body: { txHash: hash, amount: 100 },
    });
    expect(response.status).toBe(404);
    expect((await send(hash, 100, "pay_abc")).status).toBe(404);
  });

  it("is for owners and admins", async () => {
    const userId = await makeMember(team.id, "member");
    signIn({ userId, organizationId: team.id });
    const response = await call(refund, {
      params: { id: payment.id },
      body: { txHash: hex(32), amount: 100 },
    });
    expect(response.status).toBe(403);
  });

  it("approves or declines a request, never both, and tells the endpoint once", async () => {
    await db.insert(webhooks).values({
      organizationId: team.id,
      livemode: false,
      url: "https://example.com/hook",
      secret: "whsec_x",
      events: ["refund.approved", "refund.declined", "payment.refunded"],
    });
    signIn({ userId: await makeMember(team.id, "admin"), organizationId: team.id });
    const request = await ask(250);
    const hash = rpc.mine([back(250)]);
    const params = { id: request.id };
    const [yes, no] = await Promise.all([
      call(approve, { params, body: { txHash: hash } }),
      call(decline, { params, body: { reason: "no" } }),
    ]);
    expect([yes.status, no.status].sort()).toEqual([200, 404]);

    const approved = yes.status === 200;
    expect(await refunded()).toBe(approved ? 250 : 0);
    expect(await rows()).toHaveLength(approved ? 1 : 0);
    const [row] = await db.select().from(refundRequests).where(eq(refundRequests.id, request.id));
    expect(row.status).toBe(approved ? "approved" : "declined");

    const sent = await db
      .select({ event: webhookDeliveries.event, payload: webhookDeliveries.payload })
      .from(webhookDeliveries)
      .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
      .where(eq(webhooks.organizationId, team.id));
    expect(sent.map((s) => s.event).sort()).toEqual(
      approved ? ["payment.refunded", "refund.approved"] : ["refund.declined"],
    );
    for (const { payload } of sent) {
      expect((payload as { data: { customerId: string } }).data.customerId).toBe("alice");
    }
  });
});
