import { randomUUID } from "node:crypto";
import { checkoutSessions, faucetMints } from "@paylix/db/schema";
import { eq, sql } from "drizzle-orm";
import { getAddress, HttpRequestError } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Team, TEST_DB, call, db, hex, makeProduct, makeTeam } from "./setup";

const chain = vi.hoisted(() => {
  Object.assign(process.env, {
    BASE_SEPOLIA_RPC_URL: "http://127.0.0.1:1",
    BASE_SEPOLIA_PAYMENT_VAULT: `0x${"11".repeat(20)}`,
    BASE_SEPOLIA_SUBSCRIPTION_MANAGER: `0x${"22".repeat(20)}`,
    NEXT_PUBLIC_MOCK_USDC_ADDRESS: `0x${"33".repeat(20)}`,
    // A made-up key: nothing is sent, viem's clients are replaced below.
    MOCK_USDC_MINTER_PRIVATE_KEY: `0x${"01".repeat(32)}`,
  });
  return { send: vi.fn(), receipt: vi.fn() };
});
vi.mock("viem", async (original) => ({
  ...(await original<typeof import("viem")>()),
  createWalletClient: () => ({ writeContract: chain.send }),
  createPublicClient: () => ({
    waitForTransactionReceipt: chain.receipt,
  }),
}));

import { POST as FUND } from "@/app/api/checkout/[id]/fund-wallet/route";
import { POST as FAUCET } from "@/app/api/test/faucet/route";

describe.skipIf(!TEST_DB)("test tokens", () => {
  let team: Team;
  let n = 0;
  beforeEach(async () => {
    team = await makeTeam();
    await db.execute(sql`truncate faucet_mints`);
    chain.receipt.mockReset().mockResolvedValue({ status: "success", blockNumber: 1n });
    chain.send.mockReset().mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return hex(32);
    });
  });
  // Every call from its own address, or the limit per address answers first.
  const from = () => ({ "x-forwarded-for": `203.0.113.${++n}` });
  const ask = (address: string, extra: { amount?: number; headers?: Record<string, string> } = {}) =>
    call(FAUCET, {
      key: team.key,
      headers: { ...from(), ...extra.headers },
      body: { address, amount: extra.amount },
    });

  it("sends one wallet tokens once, however often and however it is written", async () => {
    const address = hex(20);
    const answers = await Promise.all([
      ask(address),
      ask(address),
      ask(getAddress(address)),
      ask(address.toUpperCase().replace("0X", "0x")),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 429, 429, 429]);
    expect(chain.send).toHaveBeenCalledTimes(1);
  });

  it("keeps to the daily total when many ask at once", async () => {
    await db.insert(faucetMints).values({
      walletAddress: hex(20), amount: 98_500_000_000n, txHash: hex(32), chainId: 84532, source: "sdk", livemode: false,
    });
    const answers = await Promise.all([1, 2, 3, 4].map(() => ask(hex(20))));
    expect(answers.filter((a) => a.status === 200)).toHaveLength(1);
  });

  it("lets a wallet try again after a mint that failed", async () => {
    const address = hex(20);
    chain.send.mockRejectedValueOnce(new Error("connection refused at http://rpc.test/secret-key"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await ask(address);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("rpc.test");
    expect((await ask(address)).status).toBe(200);
  });

  it("counts a mint that may have been sent, although nobody knows how it ended", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const lost = (method: string) => new HttpRequestError({ url: "http://rpc.test", body: { method } });

    const noReceipt = hex(20);
    chain.receipt.mockRejectedValueOnce(new Error("Timed out while waiting for the transaction"));
    expect((await ask(noReceipt)).status).toBe(503);
    expect((await ask(noReceipt)).status).toBe(429);
    const [row] = await db.select().from(faucetMints).where(eq(faucetMints.walletAddress, noReceipt));
    expect(row.txHash).toMatch(/^0x/);

    const noAnswer = hex(20);
    chain.send.mockRejectedValueOnce(lost("eth_sendRawTransaction"));
    expect((await ask(noAnswer)).status).toBe(503);
    expect((await ask(noAnswer)).status).toBe(429);

    const neverSent = hex(20);
    chain.send.mockRejectedValueOnce(lost("eth_estimateGas"));
    expect((await ask(neverSent)).status).toBe(503);
    expect((await ask(neverSent)).status).toBe(200);

    const reverted = hex(20);
    chain.receipt.mockResolvedValueOnce({ status: "reverted", blockNumber: 1n });
    expect((await ask(reverted)).status).toBe(503);
    expect((await ask(reverted)).status).toBe(200);
  });

  it("takes at most 1000 at a time and answers a repeat with the same mint", async () => {
    expect((await ask(hex(20), { amount: 1001 })).status).toBe(400);
    const headers = { "idempotency-key": randomUUID() };
    const address = hex(20);
    const first = await (await ask(address, { headers })).json();
    expect(first).toMatchObject({ success: true, amountMinted: 1000 });
    expect(await (await ask(address, { headers })).json()).toEqual(first);
  });

  it("counts the checkout's button and the API together", async () => {
    const product = await makeProduct(team);
    const [session] = await db
      .insert(checkoutSessions)
      .values({
        organizationId: team.id, livemode: false, productId: product.id, amount: 1000n,
        networkKey: "base-sepolia", tokenSymbol: "USDC", type: "one_time",
        merchantWallet: hex(20), expiresAt: new Date(Date.now() + 60_000),
      } as typeof checkoutSessions.$inferInsert)
      .returning();
    const address = hex(20);
    const fund = () => call(FUND, { headers: from(), params: { id: session.id }, body: { address } });
    expect((await fund()).status).toBe(200);
    expect((await fund()).status).toBe(429);
    expect((await ask(address)).status).toBe(429);
    const [row] = await db.select().from(faucetMints).where(eq(faucetMints.checkoutSessionId, session.id));
    expect(row).toMatchObject({ organizationId: team.id, source: "checkout" });
    expect(row.txHash).toMatch(/^0x/);
  });
});
