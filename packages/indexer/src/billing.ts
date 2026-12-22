import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { eq } from "drizzle-orm";
import type { Database } from "@paylix/db/client";
import { customers, type Subscription } from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { config } from "./config";
import { errorText } from "./error-text";
import { readRoles, type Route } from "./chain-subscription";

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface Access {
  /** Null when this server's keeper key may not charge on the contract. */
  charger: PrivateKeyAccount | null;
  /** Null when this server does not hold the contract's relayer key. */
  relayer: PrivateKeyAccount | null;
  version: string;
  /** Never leaves past due, and can lag whole periods behind and then charge twice in a row. */
  isOld: boolean;
}

const ACCESS_TTL_MS = 10 * 60 * 1000;
const accessCache = new Map<string, { access: Access; readAt: number }>();
const problems = new Map<string, string>();

/** Why renewals or trials are standing still, per contract. Empty when all is well. */
export function getKeeperProblems(): Record<string, string> {
  return Object.fromEntries(problems);
}

export function report(key: string, problem: string | null) {
  if (problem === null) {
    if (problems.delete(key)) console.log(`[Keeper] ${key}: running again`);
  } else if (problems.get(key) !== problem) {
    problems.set(key, problem);
    console.error(`[Keeper] STOPPED on ${key}: ${problem}`);
  }
}

/** Null when the chain cannot be read: then nothing on it is touched. */
export async function getAccess(route: Route): Promise<Access | null> {
  const key = `${route.deployment.networkKey} ${route.manager}`;
  const cached = accessCache.get(key);
  if (cached && Date.now() - cached.readAt < ACCESS_TTL_MS) return cached.access;

  let roles: Awaited<ReturnType<typeof readRoles>>;
  try {
    roles = await readRoles(route);
  } catch (err) {
    console.error(`[Keeper] Reading ${key} failed:`, errorText(err));
    report(key, "the network's RPC or the contract does not answer");
    return null;
  }

  const same = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase();
  const keeper = privateKeyToAccount(config.keeperPrivateKey);
  const relayer = config.relayerPrivateKey ? privateKeyToAccount(config.relayerPrivateKey) : keeper;
  const access: Access = {
    charger: same(roles.relayer, keeper.address) || same(roles.keeper, keeper.address) ? keeper : null,
    relayer: same(roles.relayer, relayer.address) ? relayer : null,
    version: roles.version,
    isOld: Number(roles.version) < 2,
  };

  if (!access.charger) {
    report(
      key,
      `KEEPER_PRIVATE_KEY belongs to ${keeper.address}, which this contract does not let charge. ` +
        `Use the key of its relayer ${roles.relayer}` +
        (roles.keeper === null ? "." : ` or keeper ${roles.keeper}, or call setKeeper().`) +
        " No subscription is charged until then.",
    );
  } else if (!access.relayer) {
    report(
      key,
      `RELAYER_PRIVATE_KEY is not the key of the contract's relayer ${roles.relayer}. ` +
        "Trials cannot start and cancellations cannot be written to the chain until then.",
    );
  } else {
    report(key, null);
  }
  // A wrong key is looked at again on every run, so a repair shows at once.
  if (access.charger && access.relayer) accessCache.set(key, { access, readAt: Date.now() });
  return access;
}

/** Every key in the published example is always there, null when empty. */
export async function emitSubscriptionEvent(
  tx: Tx,
  sub: Subscription,
  event: string,
  data: Record<string, unknown>,
): Promise<void> {
  const [customer] = await tx
    .select({ customerId: customers.customerId })
    .from(customers)
    .where(eq(customers.id, sub.customerId));
  await enqueueWebhook(tx, {
    organizationId: sub.organizationId,
    livemode: sub.livemode,
    event,
    data: {
      subscriptionId: sub.id,
      onChainId: sub.onChainId,
      productId: sub.productId,
      customerId: customer?.customerId ?? null,
      subscriberAddress: sub.subscriberAddress,
      metadata: sub.metadata ?? {},
      ...data,
    },
  });
}
