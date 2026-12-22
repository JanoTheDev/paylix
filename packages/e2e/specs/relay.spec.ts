/** Sending the payment: fast, once, and only for the buyer who signed. */
import fs from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { createBuyer } from "../src/buyer";
import { waitFor } from "../src/contracts";
import { labAccount } from "../src/env";
import { type Lab, startLab } from "../src/lab";
import { createMerchant, type Merchant } from "../src/merchant";
import { LAB_DIR } from "../src/snapshot";

let lab: Lab;
let shop: Merchant;
beforeAll(async () => {
  lab = await startLab({ name: "relay" });
  shop = await createMerchant(lab);
});
afterEach(() => {
  lab.live.rpc.mode = "ok";
});
afterAll(() => lab?.stop());

const DAY = 86_400;
const ready = async (product?: string, seller = shop) => {
  const [buyer, checkout] = await Promise.all([
    createBuyer(lab),
    seller.checkout(product ?? (await seller.product()), { token: "USDC" }),
  ]);
  await buyer.open(checkout);
  return { buyer, checkout };
};
const paymentsOf = async (address: string) =>
  (await shop.payments()).filter((p) => p.from_address?.toLowerCase() === address.toLowerCase());

describe("never twice, never stranded", () => {
  test("A10 closing the tab before or after signing, or after the relay, charges once", async () => {
    const { buyer, checkout } = await ready();
    const unused = await buyer.sign(checkout);
    // Closed and opened again: the page signs anew.
    await buyer.http("PATCH", `/api/checkout/${checkout}`, { status: "abandoned" });
    await buyer.open(checkout);
    const first = await buyer.relay(checkout, await buyer.sign(checkout));
    expect(first.status).toBe(200);
    // Closed before the answer arrived, so the page sends once more.
    await buyer.open(checkout);
    const again = await buyer.relay(checkout, unused);
    expect(again).toMatchObject({ status: 409, body: { txHash: first.body.txHash } });
    await buyer.completed(checkout);
    expect(await buyer.balance()).toBe(990_000_000n);
    expect(await paymentsOf(buyer.address)).toHaveLength(1);
  });

  test("A11 two tabs pay the same checkout", async () => {
    const { buyer, checkout } = await ready();
    const signed = await Promise.all([buyer.sign(checkout), buyer.sign(checkout)]);
    const answers = await Promise.all(signed.map((s) => buyer.relay(checkout, s)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    await buyer.completed(checkout);
    expect(await buyer.balance()).toBe(990_000_000n);
  });

  test("A12 ten buyers pay in the same second, each answered within 1.5 s when alone", async () => {
    const product = await shop.product();
    const all = await Promise.all(Array.from({ length: 10 }, () => ready(product)));
    const signed = await Promise.all(all.map((p) => p.buyer.sign(p.checkout)));
    const answers = await Promise.all(all.map((p, i) => p.buyer.relay(p.checkout, signed[i])));
    expect(answers.map((a) => a.status)).toEqual(Array(10).fill(200));
    expect(new Set(answers.map((a) => a.body.txHash)).size).toBe(10);
    await Promise.all(all.map((p) => p.buyer.completed(p.checkout)));

    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      const { buyer, checkout } = await ready(product);
      const body = await buyer.sign(checkout);
      const start = performance.now();
      expect((await buyer.relay(checkout, body)).status).toBe(200);
      times.push(Math.round(performance.now() - start));
    }
    fs.writeFileSync(path.join(LAB_DIR, "logs", "relay-times.txt"), times.join(" ms\n"));
    expect(Math.max(...times)).toBeLessThan(1_500);
  });

  test("A13 the RPC dies right after the transaction went out", async () => {
    const { buyer, checkout } = await ready();
    const signed = await buyer.sign(checkout);
    lab.live.rpc.mode = "lost";
    const answer = await buyer.relay(checkout, signed);
    expect(answer.status).toBe(200);
    lab.live.rpc.mode = "ok";
    expect(await buyer.relay(checkout, signed)).toMatchObject({
      status: 409,
      body: { txHash: answer.body.txHash },
    });
    await buyer.completed(checkout);
    expect(await buyer.balance()).toBe(990_000_000n);
  });

  test("A13 the RPC is gone before anything is sent", async () => {
    const { buyer, checkout } = await ready();
    const signed = await buyer.sign(checkout);
    lab.live.rpc.mode = "down";
    const refused = await buyer.relay(checkout, signed);
    expect(refused.status).toBe(503);
    expect(JSON.stringify(refused.body)).not.toContain("127.0.0.1");
    lab.live.rpc.mode = "ok";
    expect((await buyer.relay(checkout, signed)).status).toBe(200);
    await buyer.completed(checkout);
  });
});

describe("never for a stranger", () => {
  test("B4 another merchant's wallet or checkout", async () => {
    const { buyer, checkout } = await ready();
    const other = await ready(undefined, await createMerchant(lab));
    const elsewhere = await buyer.sign(checkout, { merchantWallet: buyer.address });
    expect((await buyer.relay(checkout, elsewhere)).body.error.code).toBe("invalid_signature");
    const signed = await buyer.sign(checkout);
    expect((await buyer.relay(other.checkout, signed)).body.error.code).toBe("invalid_signature");
    expect(await buyer.balance()).toBe(1_000_000_000n);
  });

  test("B5 a replayed signature, an old deadline, another chain", async () => {
    const { buyer, checkout } = await ready();
    const past = BigInt(Math.floor(lab.now().getTime() / 1000) - 10);
    const old = await buyer.relay(checkout, await buyer.sign(checkout, { deadline: past }));
    expect(old.body.error.code).toBe("deadline_passed");
    const signed = await buyer.sign(checkout);
    // Everything the same but the chain the wallet signs for.
    const { chainId } = lab.live;
    lab.live.chainId = lab.test.chainId;
    const elsewhere = await buyer.sign(checkout).finally(() => {
      lab.live.chainId = chainId;
    });
    expect((await buyer.relay(checkout, elsewhere)).body.error.code).toBe("invalid_signature");
    expect((await buyer.relay(checkout, signed)).status).toBe(200);
    await buyer.completed(checkout);
    expect((await buyer.relay(checkout, signed)).status).toBe(409);
    expect(await buyer.balance()).toBe(990_000_000n);
  });

  test("B6 a trial with a forged signature gives no portal token", async () => {
    const plan = await shop.product({ every: "monthly", trialDays: 7 });
    const checkout = await shop.checkout(plan, { token: "USDC", customerId: "victim" });
    const [victim, thief] = await Promise.all([createBuyer(lab), createBuyer(lab)]);
    await lab.sql`INSERT INTO customers (organization_id, customer_id, livemode, wallet_address)
      SELECT organization_id, 'victim', livemode, ${victim.address} FROM checkout_sessions WHERE id = ${checkout}`;
    await thief.open(checkout);
    await thief.details(checkout, { email: "thief@shop.test" });
    const signed = await thief.sign(checkout);
    const forged = await thief.relay(checkout, { ...signed, buyer: victim.address });
    expect(forged.status).toBe(400);
    expect(JSON.stringify(forged.body)).not.toContain("portalToken");
    const badPermit = await thief.relay(checkout, { ...signed, r: `0x${"1".repeat(64)}` });
    expect(badPermit.body.error.code).toBe("invalid_signature");
    expect(await shop.subscriptions()).toHaveLength(0);

    // Whoever signs for themselves gets the trial, but not the victim's portal.
    const answer = await thief.relay(checkout, signed);
    expect(answer).toMatchObject({ status: 200, body: { trial: true, portalToken: null, customerUuid: null } });
    // The approval is on chain, so another purchase cannot void it.
    const [subscription] = await shop.subscriptions();
    expect(subscription.status).toBe("trialing");
    const [{ customers }] = await lab.sql`SELECT count(*)::int AS customers FROM customers WHERE organization_id = ${shop.org} AND customer_id = 'victim'`;
    expect(customers).toBe(1);
    expect(await thief.balance()).toBe(1_000_000_000n);
    expect(Number(signed.deadline) - lab.now().getTime() / 1000).toBeGreaterThan(18 * DAY);
  });

  test("B9 a coupon for 3 with 20 buyers at once", async () => {
    const product = await shop.product();
    const code = await shop.coupon({ percent: 10, max: 3 });
    const all = await Promise.all(Array.from({ length: 20 }, () => ready(product)));
    const applied = await Promise.all(all.map((p) => p.buyer.coupon(p.checkout, code)));
    expect(applied.map((a) => a.status)).toEqual(Array(20).fill(200));
    const signed = await Promise.all(all.map((p) => p.buyer.sign(p.checkout)));
    const answers = await Promise.all(all.map((p, i) => p.buyer.relay(p.checkout, signed[i])));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(3);
    expect(answers.filter((a) => a.body.error?.code === "coupon_exhausted")).toHaveLength(17);
    const uses = async () =>
      (await lab.sql`SELECT redemption_count FROM coupons WHERE code = ${code}`)[0].redemption_count;
    expect(await uses()).toBe(3);
    const paid = all.filter((_, i) => answers[i].status === 200);
    const state = async () => ({
      sessions: await Promise.all(
        paid.map(async (p) => {
          const { status, amount, relay_tx_hash } = await shop.session(p.checkout);
          return { status, amount, relay_tx_hash };
        }),
      ),
      // A gap between these two is a transaction that can never be mined.
      nonces: await Promise.all(
        (["latest", "pending"] as const).map((blockTag) =>
          lab.live.client.getTransactionCount({ address: labAccount("relayer").address, blockTag }),
        ),
      ),
      sent: await lab.sql`SELECT key, value, updated_at FROM system_status WHERE key LIKE 'relayer_nonce%' OR key LIKE 'cursor%'`,
      head: Number(await lab.live.client.getBlockNumber({ cacheTime: 0 })),
      receipts: await Promise.all(
        paid.map(async (p) => {
          const hash = (await shop.session(p.checkout)).relay_tx_hash;
          return lab.live.client
            .getTransactionReceipt({ hash })
            .then((x) => `${x.status} in ${x.blockNumber}`, (e) => e.shortMessage);
        }),
      ),
      unmatched: await lab.sql`SELECT * FROM unmatched_events WHERE organization_id = ${shop.org}`,
    });
    await waitFor("the three payments", async () =>
      (await state()).sessions.every((s) => s.status === "completed"),
    ).catch(async (err) => {
      throw new Error(`${err.message}: ${JSON.stringify(await state(), null, 1)}`);
    });
    // The indexer does not count them a second time.
    expect(await uses()).toBe(3);
  });
});
