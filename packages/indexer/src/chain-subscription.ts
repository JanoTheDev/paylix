import {
  BaseError,
  ContractFunctionZeroDataError,
  createPublicClient,
  http,
  parseAbi,
  type PublicClient,
} from "viem";
import { subscriptionManagersOf, type Deployment } from "@paylix/config/deployments";
import { deployments } from "./config";
import { revertOf, SUBSCRIPTION_MANAGER_ABI, VERSION_2_ABI } from "./subscription-abi";

const ERC20_ABI = parseAbi([
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const PERMIT2_ABI = parseAbi([
  "function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);

/** One subscription contract on one chain: a deployment has one per version still in use. */
export interface Route {
  deployment: Deployment;
  manager: `0x${string}`;
  client: PublicClient;
}

const clients = new Map<string, PublicClient>();
function clientFor(deployment: Deployment): PublicClient {
  let client = clients.get(deployment.networkKey);
  if (!client) {
    client = createPublicClient({ chain: deployment.chain, transport: http(deployment.rpcUrl) });
    clients.set(deployment.networkKey, client);
  }
  return client;
}

export function getRoutes(): Route[] {
  return deployments.flatMap((deployment) =>
    subscriptionManagersOf(deployment).map((manager) => ({
      deployment,
      manager,
      client: clientFor(deployment),
    })),
  );
}

export function findRoute(networkKey: string, manager: string): Route | undefined {
  return getRoutes().find(
    (r) =>
      r.deployment.networkKey === networkKey &&
      r.manager.toLowerCase() === manager.toLowerCase(),
  );
}

const STATUS = ["none", "active", "past_due", "cancelled"] as const;
/** The first contracts counted without "none": what is 1 there is 2 later. */
const FIRST_STATUS = ["active", "past_due", "cancelled"] as const;

const firstContracts = new Map<string, boolean>();
/** Contracts from before the payment flow was signed. Kept, because it never changes. */
async function isFirstContract(route: Route): Promise<boolean> {
  const key = `${route.deployment.networkKey} ${route.manager.toLowerCase()}`;
  let first = firstContracts.get(key);
  if (first === undefined) {
    const flow = await orNull(
      route.client.readContract({
        address: route.manager,
        abi: SUBSCRIPTION_MANAGER_ABI,
        functionName: "FLOW_EIP2612",
      }),
    );
    first = flow === null;
    firstContracts.set(key, first);
  }
  return first;
}

export interface ChainSubscription {
  subscriber: `0x${string}`;
  merchant: `0x${string}`;
  token: `0x${string}`;
  amount: bigint;
  interval: bigint;
  nextChargeDate: Date;
  status: (typeof STATUS)[number];
}

/** Throws when the network is not configured here or the RPC fails. */
export async function readChainSubscription(
  networkKey: string,
  manager: string,
  id: string | bigint,
): Promise<ChainSubscription> {
  const route = findRoute(networkKey, manager);
  if (!route) throw new Error(`No deployment for ${manager} on ${networkKey}`);
  return readSubscription(route, BigInt(id));
}

export async function readSubscription(route: Route, id: bigint): Promise<ChainSubscription> {
  const [first, [subscriber, merchant, token, amount, interval, next, , , , status]] =
    await Promise.all([
      isFirstContract(route),
      route.client.readContract({
        address: route.manager,
        abi: SUBSCRIPTION_MANAGER_ABI,
        functionName: "subscriptions",
        args: [id],
      }),
    ]);
  return {
    subscriber,
    merchant,
    token,
    amount,
    interval,
    nextChargeDate: new Date(Number(next) * 1000),
    status:
      BigInt(subscriber) === 0n ? "none" : ((first ? FIRST_STATUS : STATUS)[status] ?? "none"),
  };
}

/** Who may do what on this contract. */
export async function readRoles(route: Route) {
  const at = { address: route.manager, abi: VERSION_2_ABI } as const;
  const [relayer, keeper, version, first] = await Promise.all([
    route.client.readContract({
      address: route.manager,
      abi: SUBSCRIPTION_MANAGER_ABI,
      functionName: "relayer",
    }),
    orNull(route.client.readContract({ ...at, functionName: "keeper" })),
    orNull(route.client.readContract({ ...at, functionName: "version" })),
    isFirstContract(route),
  ]);
  return { relayer, keeper, version: version ?? (first ? "0" : "1") };
}

/** Null when the contract does not have the function. A dead RPC must not look like that. */
function orNull<T>(read: Promise<T>): Promise<T | null> {
  return read.catch((err) => {
    if (isContractAnswer(err)) return null;
    throw err;
  });
}

function isContractAnswer(err: unknown): boolean {
  if (!(err instanceof BaseError)) return false;
  return (
    revertOf(err) !== null || err.walk((e) => e instanceof ContractFunctionZeroDataError) !== null
  );
}

export type CannotPay = "insufficient_funds" | "allowance_too_low";

async function whyNot(
  route: Route,
  token: `0x${string}`,
  owner: `0x${string}`,
  spender: `0x${string}`,
  amount: bigint,
): Promise<CannotPay | null> {
  const [balance, allowance] = await Promise.all([
    route.client.readContract({
      address: token,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [owner],
    }),
    route.client.readContract({
      address: token,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [owner, spender],
    }),
  ]);
  if (balance < amount) return "insufficient_funds";
  return allowance < amount ? "allowance_too_low" : null;
}

export function readBalance(route: Route, token: `0x${string}`, owner: `0x${string}`) {
  return route.client.readContract({
    address: token,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [owner],
  });
}

/**
 * Asks what the contract would ask. When nobody can pay, a charge does not
 * revert: it parks the subscription as past due, which contracts of version 1
 * never leave again. So such a charge is never sent.
 */
export async function whyCannotPay(
  route: Route,
  id: bigint,
  sub: ChainSubscription,
): Promise<CannotPay | null> {
  const at = { address: route.manager, abi: SUBSCRIPTION_MANAGER_ABI, args: [id] } as const;
  const [[discount, cycles], viaPermit2] = await Promise.all([
    route.client.readContract({ ...at, functionName: "subscriptionDiscounts" }),
    route.client.readContract({ ...at, functionName: "isPermit2Subscription" }),
  ]);
  const amount = cycles > 0n ? sub.amount - discount : sub.amount;
  if (amount <= 0n) throw new Error(`Subscription ${id} has nothing to charge`);

  if (viaPermit2) {
    // The token's own approval to Permit2 counts too: revoking that is how
    // people cut Permit2 off, and the contract does not look at it.
    const [reason, [allowed, expiration]] = await Promise.all([
      whyNot(route, sub.token, sub.subscriber, PERMIT2, amount),
      route.client.readContract({
        address: PERMIT2,
        abi: PERMIT2_ABI,
        functionName: "allowance",
        args: [sub.subscriber, sub.token, route.manager],
      }),
    ]);
    if (reason) return reason;
    return allowed < amount || expiration * 1000 < Date.now() ? "allowance_too_low" : null;
  }

  const reason = await whyNot(route, sub.token, sub.subscriber, route.manager, amount);
  if (!reason) return null;
  const backups = await route.client.readContract({
    ...at,
    functionName: "getSubscriptionBackups",
  });
  for (const backup of backups) {
    // The first contracts know no limit.
    const max = await orNull(
      route.client.readContract({
        address: route.manager,
        abi: SUBSCRIPTION_MANAGER_ABI,
        functionName: "backupPayerMaxAmount",
        args: [id, backup],
      }),
    );
    if ((max === null || max >= amount) && !(await whyNot(route, sub.token, backup, route.manager, amount))) {
      return null;
    }
  }
  return reason;
}
