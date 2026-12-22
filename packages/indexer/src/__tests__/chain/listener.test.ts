import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { payments, unmatchedEvents } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { type Abi, zeroHash } from "viem";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { hashSessionId } from "../../session-match";
import { canRun, type Lab, MONTH, PRICE, startLab } from "./lab";

type Hex = `0x${string}`;
const out =
  process.env.TEST_CONTRACTS_OUT ??
  fileURLToPath(new URL("../../../../contracts/out", import.meta.url));

/** The real listener polls a real chain; only the mail senders stay off. */
describe.skipIf(!canRun)("the listener on a real chain", () => {
  let lab: Lab;
  let vault: Hex;
  let vaultAbi: Abi;
  let listener: typeof import("../../listener");
  let newManager: Hex;
  let productId: string;

  const deploy = async (name: string, args: unknown[]) => {
    const json = JSON.parse(readFileSync(`${out}/${name}.sol/${name}.json`, "utf8"));
    const hash = await lab.chain.deployContract({
      abi: json.abi,
      bytecode: json.bytecode.object,
      args,
    });
    const { contractAddress } = await lab.chain.waitForTransactionReceipt({ hash });
    return { address: contractAddress as Hex, abi: json.abi as Abi };
  };

  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    lab = await startLab();
    const paid = await deploy("PaymentVault", [lab.merchant, 50n]);
    vault = paid.address;
    vaultAbi = paid.abi;
    await lab.chain.waitForTransactionReceipt({
      hash: await lab.chain.writeContract({
        address: vault,
        abi: vaultAbi,
        functionName: "setAcceptedToken",
        args: [lab.usdcAddress, true],
      } as never),
    });
    // The lab's manager plays the old contract, which still has subscribers.
    newManager = (await deploy("SubscriptionManager", [lab.merchant, 50n])).address;
    Object.assign(process.env, {
      BASE_SEPOLIA_PAYMENT_VAULT: vault,
      BASE_SEPOLIA_SUBSCRIPTION_MANAGER: newManager,
      BASE_SEPOLIA_RETIRED_SUBSCRIPTION_MANAGERS: lab.managerAddress,
      INDEXER_CONFIRMATIONS: "2",
      RPC_POLL_INTERVAL_MS: "50",
      BACKFILL_DELAY_MS: "0",
      BACKFILL_CHUNK_SIZE: "500",
    });
    listener = await import("../../listener");
    const [product] = await lab.db
      .insert(lab.schema.products)
      .values({
        organizationId: lab.organizationId,
        livemode: false,
        name: "Shoes",
        type: "one_time",
      })
      .returning();
    productId = product.id;
  }, 60_000);

  const stop = async () => {
    listener.stopListener();
    await listener.waitForListenerDrain();
  };
  afterAll(async () => {
    if (listener) await stop();
    await lab?.stop();
  });

  const order = async () => {
    const id = crypto.randomUUID();
    await lab.db.insert(lab.schema.checkoutSessions).values({
      id,
      customerIdHash: hashSessionId(id),
      organizationId: lab.organizationId,
      livemode: false,
      productId,
      merchantWallet: lab.merchant,
      customerId: `cust_${id}`,
      amount: PRICE,
      networkKey: "base-sepolia",
      tokenSymbol: "USDC",
      status: "viewed",
      expiresAt: new Date(Date.now() + 30 * 60_000),
    });
    return id;
  };

  const pay = async (id: string, amount: bigint) => {
    const buyer = await lab.makeBuyer();
    await lab.chain.waitForTransactionReceipt({
      hash: await lab.token("approve", [vault, amount], buyer),
    });
    const hash = await lab.chain.writeContract({
      address: vault,
      abi: vaultAbi,
      functionName: "createPayment",
      args: [lab.usdcAddress, lab.merchant, amount, zeroHash, hashSessionId(id)],
      account: buyer,
    } as never);
    await lab.chain.waitForTransactionReceipt({ hash });
    return hash;
  };

  const statusOf = async (id: string) => {
    const { checkoutSessions } = lab.schema;
    const [row] = await lab.db.select().from(checkoutSessions).where(eq(checkoutSessions.id, id));
    return row.status;
  };
  const paymentsIn = (hash: string) =>
    lab.db.select().from(payments).where(eq(payments.txHash, hash));
  const soon = { timeout: 15_000, interval: 100 };

  it("settles the order that was paid, and not the one paid with a cent", async () => {
    listener.startListener();
    await vi.waitFor(() => expect(listener.isChainCaughtUp("base-sepolia")).toBe(true), soon);
    const [good, cheated] = [await order(), await order()];
    const cent = await pay(cheated, 10_000n);
    const hash = await pay(good, PRICE);
    expect(await statusOf(good)).toBe("viewed");
    await lab.chain.mine({ blocks: 3 });
    await vi.waitFor(async () => expect(await statusOf(good)).toBe("completed"), soon);
    expect(await paymentsIn(hash)).toMatchObject([{ amount: 1000, fee: 5 }]);

    const [kept] = await lab.db
      .select()
      .from(unmatchedEvents)
      .where(eq(unmatchedEvents.txHash, cent));
    expect(kept).toMatchObject({ organizationId: lab.organizationId, status: "pending" });
    expect(await statusOf(cheated)).toBe("viewed");
    expect(await paymentsIn(cent)).toEqual([]);
  }, 40_000);

  it("finds a payment made during a stop of more than 5000 blocks", async () => {
    await stop();
    const id = await order();
    const hash = await pay(id, PRICE);
    // In parts: anvil needs longer for all of them than one request may take.
    for (let mined = 0; mined < 6_000; mined += 500) await lab.chain.mine({ blocks: 500 });
    listener.startListener();
    await vi.waitFor(async () => expect(await statusOf(id)).toBe("completed"), soon);

    // The command for the operator changes nothing any more.
    const { main } = await import("../../ops");
    await main(["rescan", "--network", "base-sepolia", "--tx", hash, "--apply"]);
    expect(await paymentsIn(hash)).toHaveLength(1);
  }, 60_000);

  it("still serves a subscription of the old contract", async () => {
    const buyer = await lab.makeBuyer();
    const sub = await lab.subscribe(buyer);
    await lab.travel(MONTH);
    await lab.send("chargeSubscription", [BigInt(sub.onChainId as string)], lab.keeper);
    await lab.chain.mine({ blocks: 3 });
    await vi.waitFor(async () => {
      const events = await lab.events(sub.id);
      expect(events.map(({ event }) => event)).toContain("subscription.charged");
    }, soon);
    const chain = await lab.onChain(sub.onChainId as string);
    expect((await lab.reload(sub.id)).nextChargeDate).toEqual(chain.next);

    await lab.send("cancelSubscription", [BigInt(sub.onChainId as string)], buyer.address);
    await lab.chain.mine({ blocks: 3 });
    await vi.waitFor(async () => expect((await lab.reload(sub.id)).status).toBe("cancelled"), soon);
  }, 40_000);
});
