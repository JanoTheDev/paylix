/**
 * A real Postgres, a real chain and the real contracts under the billing code.
 * Only mails are replaced. Runs when these are set:
 *
 *   TEST_DATABASE_URL    a throwaway Postgres server
 *   TEST_RPC_URL         an anvil of its own: anvil --chain-id 84532
 *   TEST_CONTRACTS_OUT   forge's output, default packages/contracts/out
 *
 * The clock of this process follows the clock of the chain.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
  createTestClient,
  http,
  keccak256,
  concatHex,
  numberToHex,
  parseSignature,
  publicActions,
  stringToBytes,
  toHex,
  walletActions,
  zeroHash,
  type Abi,
  type Account,
  type Chain,
  type PublicActions,
  type TestClient,
  type Transport,
  type WalletActions,
} from "viem";
import { generatePrivateKey, mnemonicToAccount, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { vi } from "vitest";
import { createTestDatabase, testServerUrl } from "../test-db";

const rpcUrl = process.env.TEST_RPC_URL;
const out =
  process.env.TEST_CONTRACTS_OUT ??
  fileURLToPath(new URL("../../../../contracts/out", import.meta.url));
export const canRun = Boolean(testServerUrl && rpcUrl && existsSync(out));

// Every step waits for real blocks; a busy machine needs its time. A test that
// is cut off would go on under the next one.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
export const DAY = 24 * 60 * 60;
export const MONTH = 30 * DAY;
export const PRICE = 10_000_000n;

type Hex = `0x${string}`;
const artifact = (file: string, name = file) => {
  const json = JSON.parse(readFileSync(`${out}/${file}.sol/${name}.json`, "utf8"));
  return { abi: json.abi as Abi, bytecode: json.bytecode.object as Hex, code: json.deployedBytecode.object as Hex };
};

type LabChain = TestClient<"anvil", Transport, Chain, Account> &
  PublicActions<Transport, Chain, Account> &
  WalletActions<Chain, Account>;

/**
 * The RPC address the billing code uses. A gateway can pass a transaction on
 * and still answer with an error of its own: `lies` makes it do so. `gas` is
 * what it answers to every estimate.
 */
async function startGateway() {
  const gateway = { url: "", lies: false, gas: null as number | null, stop: () => {} };
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    const answer = await fetch(rpcUrl as string, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    const text = await answer.text();
    res.setHeader("content-type", "application/json");
    if (gateway.gas !== null && body.includes("eth_estimateGas")) {
      res.end(JSON.stringify({ jsonrpc: "2.0", id: JSON.parse(body).id, result: numberToHex(gateway.gas) }));
      return;
    }
    res.end(
      gateway.lies && body.includes("eth_sendRawTransaction")
        ? JSON.stringify({
            jsonrpc: "2.0",
            id: JSON.parse(body).id,
            error: { code: -32603, message: "upstream request timeout" },
          })
        : text,
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  gateway.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  gateway.stop = () => {
    server.closeAllConnections();
    server.close();
  };
  return gateway;
}

export async function startLab() {
  const gateway = await startGateway();
  const deployer = mnemonicToAccount("test test test test test test test test test test test junk");
  const chain: LabChain = createTestClient({
    account: deployer,
    chain: baseSepolia,
    mode: "anvil",
    transport: http(rpcUrl),
    pollingInterval: 50,
  })
    .extend(publicActions)
    .extend(walletActions) as never;

  const manager = artifact("SubscriptionManager");
  const usdc = artifact("MockUSDC");
  const deploy = async (abi: Abi, bytecode: Hex, args: unknown[]) => {
    const hash = await chain.deployContract({ abi, bytecode, args });
    const { contractAddress } = await chain.waitForTransactionReceipt({ hash });
    return contractAddress as Hex;
  };
  const platform = privateKeyToAccount(generatePrivateKey()).address;
  const managerAddress = await deploy(manager.abi, manager.bytecode, [platform, 50n]);
  const usdcAddress = await deploy(usdc.abi, usdc.bytecode, []);
  await chain.setCode({
    address: PERMIT2,
    bytecode: artifact("Permit2Stubs", "StubPermit2AllowanceTransfer").code,
  });

  const send = async (functionName: string, args: unknown[], as?: Hex) => {
    if (as) {
      await chain.impersonateAccount({ address: as });
      await chain.setBalance({ address: as, value: 10n ** 18n });
    }
    const hash = await chain.writeContract({
      address: managerAddress,
      abi: manager.abi,
      functionName,
      args,
      account: as ?? deployer,
    } as never);
    return chain.waitForTransactionReceipt({ hash });
  };
  const read = <T>(functionName: string, args: unknown[] = []) =>
    chain.readContract({ address: managerAddress, abi: manager.abi, functionName, args }) as Promise<T>;
  const token = (functionName: string, args: unknown[], account: unknown = deployer) =>
    chain.writeContract({ address: usdcAddress, abi: usdc.abi, functionName, args, account } as never);
  const balance = (owner: Hex) =>
    chain.readContract({ address: usdcAddress, abi: usdc.abi, functionName: "balanceOf", args: [owner] }) as Promise<bigint>;

  const isV2 = manager.abi.some((item) => item.type === "function" && item.name === "setKeeper");
  /** From before the payment flow was signed: counts its status from zero, cannot take our trials. */
  const isFirst = !manager.abi.some((item) => item.type === "function" && item.name === "FLOW_EIP2612");
  const relayerKey = generatePrivateKey();
  // Version 1 knows only one key.
  const keeperKey = isV2 ? generatePrivateKey() : relayerKey;
  const relayer = privateKeyToAccount(relayerKey).address;
  const keeper = privateKeyToAccount(keeperKey).address;
  await chain.setBalance({ address: relayer, value: 10n ** 20n });
  await chain.setBalance({ address: keeper, value: 10n ** 20n });
  await send("setRelayer", [relayer]);
  if (isV2) await send("setKeeper", [keeper]);
  await send("setAcceptedToken", [usdcAddress, true]);

  const database = await createTestDatabase();
  Object.assign(process.env, {
    KEEPER_PRIVATE_KEY: keeperKey,
    RELAYER_PRIVATE_KEY: relayerKey,
    KEEPER_RECEIPT_TIMEOUT_MS: "1500",
    BASE_SEPOLIA_RPC_URL: gateway.url,
    BASE_SEPOLIA_PAYMENT_VAULT: platform,
    BASE_SEPOLIA_SUBSCRIPTION_MANAGER: managerAddress,
    NEXT_PUBLIC_MOCK_USDC_ADDRESS: usdcAddress,
  });

  const { createDb } = await import("@paylix/db/client");
  const schema = await import("@paylix/db/schema");
  const { asc, eq } = await import("drizzle-orm");
  const db = createDb(process.env.DATABASE_URL as string);

  const organizationId = `org_${randomUUID()}`;
  await db.insert(schema.organization).values({
    id: organizationId,
    name: "Shop",
    slug: organizationId,
    createdAt: new Date(),
  });
  const { WEBHOOK_EVENT_NAMES } = await import("@paylix/config/api-contract");
  await db.insert(schema.webhooks).values({
    organizationId,
    url: "https://merchant.example/hook",
    secret: "s",
    events: [...WEBHOOK_EVENT_NAMES],
    livemode: false,
  });
  const [product] = await db
    .insert(schema.products)
    .values({ organizationId, livemode: false, name: "Plan", type: "subscription", billingInterval: "monthly" })
    .returning();

  /** Chain and process go forward together. */
  const travel = async (seconds: number) => {
    if (seconds > 0) await chain.increaseTime({ seconds });
    await chain.mine({ blocks: 1 });
    const block = await chain.getBlock();
    vi.setSystemTime(Number(block.timestamp) * 1000);
  };
  vi.useFakeTimers({ toFake: ["Date"] });
  await travel(0);

  const makeBuyer = async (funds = 1_000n * PRICE) => {
    const account = privateKeyToAccount(generatePrivateKey());
    await chain.setBalance({ address: account.address, value: 10n ** 18n });
    if (funds > 0n) await chain.waitForTransactionReceipt({ hash: await token("mint", [account.address, funds]) });
    return account;
  };
  type Buyer = Awaited<ReturnType<typeof makeBuyer>>;
  const drainWallet = async (buyer: Buyer) => {
    const hash = await token("transfer", [platform, await balance(buyer.address)], buyer);
    await chain.waitForTransactionReceipt({ hash });
  };

  const insert = async (values: Partial<typeof schema.subscriptions.$inferInsert>) => {
    const [customer] = await db
      .insert(schema.customers)
      .values({ organizationId, livemode: false, customerId: `cust_${randomUUID()}` })
      .returning();
    const [row] = await db
      .insert(schema.subscriptions)
      .values({
        organizationId,
        livemode: false,
        productId: product.id,
        customerId: customer.id,
        subscriberAddress: platform,
        contractAddress: managerAddress,
        networkKey: "base-sepolia",
        tokenSymbol: "USDC",
        intervalSeconds: MONTH,
        ...values,
      })
      .returning();
    return row;
  };

  const merchantAccount = privateKeyToAccount(generatePrivateKey());
  /** A subscription that exists on chain and here, first period paid. */
  const subscribe = async (buyer: Buyer, values: Partial<typeof schema.subscriptions.$inferInsert> = {}) => {
    await chain.waitForTransactionReceipt({
      hash: await token("approve", [managerAddress, 1_000n * PRICE], buyer),
    });
    const id = await read<bigint>("nextSubscriptionId");
    await send(
      "createSubscription",
      [usdcAddress, merchantAccount.address, PRICE, BigInt(MONTH), zeroHash, zeroHash],
      buyer.address,
    );
    const next = (await onChain(id)).next;
    // Already recorded: this row stands for a checkout that is done.
    readUpTo = await chain.getBlockNumber();
    return insert({
      status: "active",
      onChainId: id.toString(),
      subscriberAddress: buyer.address,
      currentPeriodStart: new Date(next.getTime() - MONTH * 1000),
      currentPeriodEnd: next,
      nextChargeDate: next,
      ...values,
    });
  };

  const onChain = async (id: string | bigint) => {
    const sub = (await read<unknown[]>("subscriptions", [BigInt(id)])) as [Hex, Hex, Hex, bigint, bigint, bigint, Hex, Hex, bigint, number, bigint];
    return {
      status: ["none", "active", "past_due", "cancelled"][sub[9] + (isFirst ? 1 : 0)],
      next: new Date(Number(sub[5]) * 1000),
      charged: Number(sub[10] / PRICE),
      total: sub[10],
    };
  };

  /** A trial with everything the checkout stores. The buyer signs once, now. */
  const startTrial = async (
    buyer: Buyer,
    options: { days: number; validDays?: number; discount?: bigint; cycles?: number },
  ) => {
    const now = Math.floor(Date.now() / 1000);
    const deadline = BigInt(now + (options.days + (options.validDays ?? 12)) * DAY);
    const session = randomUUID();
    const nonce = isV2
      ? BigInt(keccak256(stringToBytes(session)))
      : await read<bigint>("getIntentNonce", [buyer.address]);
    const customerId = keccak256(stringToBytes(session));
    const permitValue = 1_000n * PRICE;
    const discounted = options.discount !== undefined;
    const field = (type: string, name: string) => ({ type, name });
    const signature = await buyer.signTypedData({
      domain: { name: "Paylix SubscriptionManager", version: "1", chainId: 84532, verifyingContract: managerAddress },
      types: {
        [discounted ? "SubscriptionIntentDiscount" : "SubscriptionIntent"]: [
          field("address", "buyer"),
          field("address", "token"),
          field("address", "merchant"),
          field("uint256", "amount"),
          field("uint256", "interval"),
          field("bytes32", "productId"),
          field("bytes32", "customerId"),
          field("uint256", "permitValue"),
          ...(discounted ? [field("uint256", "discountAmount"), field("uint256", "discountCycles")] : []),
          field("uint256", "maxFeeBps"),
          field("uint8", "flow"),
          field("uint256", "nonce"),
          field("uint256", "deadline"),
        ],
      },
      primaryType: discounted ? "SubscriptionIntentDiscount" : "SubscriptionIntent",
      message: {
        buyer: buyer.address,
        token: usdcAddress,
        merchant: merchantAccount.address,
        amount: PRICE,
        interval: BigInt(MONTH),
        productId: zeroHash,
        customerId,
        permitValue,
        discountAmount: options.discount,
        discountCycles: BigInt(options.cycles ?? 0),
        maxFeeBps: 50n,
        flow: 1,
        nonce,
        deadline,
      },
    } as never);
    const permit = parseSignature(
      await buyer.signTypedData({
        domain: { name: "USD Coin (Mock)", version: "1", chainId: 84532, verifyingContract: usdcAddress },
        types: {
          Permit: [
            field("address", "owner"),
            field("address", "spender"),
            field("uint256", "value"),
            field("uint256", "nonce"),
            field("uint256", "deadline"),
          ],
        },
        primaryType: "Permit",
        message: { owner: buyer.address, spender: managerAddress, value: permitValue, nonce: 0n, deadline },
      } as never),
    );
    return insert({
      status: "trialing",
      subscriberAddress: buyer.address,
      trialEndsAt: new Date((now + options.days * DAY) * 1000),
      pendingPermitSignature: {
        permit: {
          value: permitValue.toString(),
          deadline: Number(deadline),
          v: Number(permit.v),
          r: permit.r,
          s: permit.s,
        },
        intent: {
          merchantId: merchantAccount.address,
          amount: PRICE.toString(),
          interval: MONTH,
          nonce: nonce.toString(),
          deadline: Number(deadline),
          signature: isV2 ? concatHex([signature, numberToHex(nonce, { size: 32 })]) : signature,
          productIdBytes: zeroHash,
          customerIdBytes: customerId,
          maxFeeBps: "50",
          flow: 1,
          ...(discounted
            ? { discountAmount: options.discount?.toString(), discountCycles: options.cycles }
            : {}),
        },
        priceSnapshot: { networkKey: "base-sepolia", tokenSymbol: "USDC", amount: PRICE.toString() },
      },
    });
  };

  const reload = async (id: string) => {
    const [row] = await db.select().from(schema.subscriptions).where(eq(schema.subscriptions.id, id));
    return row;
  };
  const change = (id: string, values: Partial<typeof schema.subscriptions.$inferInsert>) =>
    db.update(schema.subscriptions).set(values).where(eq(schema.subscriptions.id, id));

  /** What the merchant was told about this subscription, oldest first. */
  const events = async (id: string) => {
    const rows = await db
      .select()
      .from(schema.webhookDeliveries)
      .orderBy(asc(schema.webhookDeliveries.createdAt));
    return rows
      .map((row) => ({ event: row.event, data: (row.payload as { data: Record<string, unknown> }).data }))
      .filter((row) => row.data.subscriptionId === id);
  };

  let readUpTo = await chain.getBlockNumber();
  /** The listener's work: every new event of the chain goes to the real handlers. */
  const listen = async () => {
    const { fetchEvents } = await import("../../listener");
    const { handleEvent } = await import("../../handlers");
    const { deployments } = await import("../../config");
    const deployment = deployments.find((d) => d.networkKey === "base-sepolia");
    if (!deployment) throw new Error("base-sepolia is not configured");
    const head = await chain.getBlockNumber({ cacheTime: 0 });
    const events = await fetchEvents(chain as never, deployment, readUpTo + 1n, head);
    readUpTo = head;
    for (const event of events) await handleEvent(event);
  };

  return {
    chain,
    db,
    schema,
    eq,
    isV2,
    isFirst,
    gateway,
    managerAddress,
    usdcAddress,
    relayer,
    keeper,
    merchant: merchantAccount.address,
    organizationId,
    send,
    read,
    token,
    balance,
    travel,
    makeBuyer,
    drainWallet,
    insert,
    subscribe,
    startTrial,
    onChain,
    reload,
    change,
    events,
    listen,
    randomHash: () => toHex(crypto.getRandomValues(new Uint8Array(32))),
    async stop() {
      vi.useRealTimers();
      gateway.stop();
      await database.drop();
    },
  };
}

export type Lab = Awaited<ReturnType<typeof startLab>>;
