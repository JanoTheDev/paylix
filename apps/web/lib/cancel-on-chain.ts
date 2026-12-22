import { emailOutbox, type Subscription, subscriptions } from "@paylix/db/schema";
import { eq, sql } from "drizzle-orm";
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  type Hex,
  parseAbi,
  zeroAddress,
} from "viem";
import { type CheckoutFailure, failure } from "./checkout-sessions";
import { ON_CHAIN_SUBSCRIPTION_STATUS, SUBSCRIPTION_MANAGER_ABI } from "./contracts";
import { db } from "./db";
import { resolveDeploymentForMode, type WebDeployment } from "./deployment";
import { createRelayerClient, safeMessage } from "./relayer";
import { emitSubscriptionEvent } from "./subscription-events";

/** Somebody is waiting for the answer. The keeper finishes what takes longer. */
const RECEIPT_TIMEOUT_MS = 30_000;

/** The contract that holds this subscription, or null when this server does not serve it. */
export function deploymentOf(sub: Subscription): WebDeployment | null {
  try {
    const deployment = resolveDeploymentForMode(sub.livemode);
    if (deployment.networkKey !== sub.networkKey) return null;
    // An older contract keeps its subscriptions after a new one is deployed.
    return {
      ...deployment,
      subscriptionManager: (sub.contractAddress || deployment.subscriptionManager) as Hex,
    };
  } catch (err) {
    console.error(`[subscriptions] no deployment for ${sub.id}:`, safeMessage(err));
    return null;
  }
}

/** Whether a read failed because the contract does not have the function. */
export function isMissingFunction(err: unknown): boolean {
  return (
    err instanceof BaseError &&
    err.walk(
      (e) =>
        e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError,
    ) !== null
  );
}

const FLOW_ABI = parseAbi(["function FLOW_EIP2612() view returns (uint8)"]);

export async function readOnChain(deployment: WebDeployment, onChainId: string) {
  const client = createRelayerClient(deployment);
  const address = deployment.subscriptionManager;
  const [[subscriber, merchant, token, amount, interval, next, , , , stored], isFirst] =
    await Promise.all([
      client.readContract({
        address,
        abi: SUBSCRIPTION_MANAGER_ABI,
        functionName: "subscriptions",
        args: [BigInt(onChainId)],
      }),
      client.readContract({ address, abi: FLOW_ABI, functionName: "FLOW_EIP2612" }).then(
        () => false,
        (err) => {
          if (isMissingFunction(err)) return true;
          throw err;
        },
      ),
    ]);
  // The first contracts counted without "none": active is 0 there.
  const status =
    subscriber === zeroAddress
      ? ON_CHAIN_SUBSCRIPTION_STATUS.None
      : isFirst
        ? stored + 1
        : stored;
  return {
    subscriber,
    merchant,
    token,
    amount,
    interval,
    nextChargeDate: new Date(Number(next) * 1000),
    status,
  };
}

/**
 * Ends a subscription on the chain and then here, never the other way round:
 * a row that says "cancelled" must not be chargeable any more.
 *
 * `cancel_requested_at` has to be set before. From then on the keeper charges
 * nothing, and it finishes the cancel when this call fails half way.
 */
export async function cancelOnChain(
  sub: Subscription,
): Promise<{ ok: true; txHash: Hex | null } | CheckoutFailure> {
  const failed = failure(
    "cancel_failed",
    "The network has not confirmed the cancellation yet. No further payment will be taken, and we keep trying.",
    502,
  );
  const deployment = deploymentOf(sub);
  if (!deployment || !sub.onChainId) return failed;
  const id = sub.onChainId;

  let txHash: Hex | null = null;
  try {
    const before = await readOnChain(deployment, id);
    if (before.status === ON_CHAIN_SUBSCRIPTION_STATUS.None) {
      throw new Error("the contract does not know this subscription");
    }
    if (before.status !== ON_CHAIN_SUBSCRIPTION_STATUS.Cancelled) {
      try {
        const relayer = createRelayerClient(deployment);
        txHash = await relayer.writeContract({
          address: deployment.subscriptionManager,
          abi: SUBSCRIPTION_MANAGER_ABI,
          functionName: "cancelSubscriptionByRelayerForSubscriber",
          // Whoever the contract says it is. The customer's profile may hold
          // another wallet, and then the contract refuses.
          args: [BigInt(id), before.subscriber],
        });
        const receipt = await relayer.waitForTransactionReceipt({
          hash: txHash,
          timeout: RECEIPT_TIMEOUT_MS,
        });
        if (receipt.status !== "success") throw new Error(`${txHash} was reverted`);
      } catch (err) {
        // Another cancel may have been faster.
        const after = await readOnChain(deployment, id);
        if (after.status !== ON_CHAIN_SUBSCRIPTION_STATUS.Cancelled) {
          if (
            after.status === ON_CHAIN_SUBSCRIPTION_STATUS.Active &&
            String(err).includes("Relayer cancel limit")
          ) {
            await holdOnChain(deployment, id);
          }
          throw err;
        }
        txHash = null;
      }
    }
  } catch (err) {
    console.error(`[subscriptions] cancelling ${sub.id} on chain failed:`, safeMessage(err));
    return failed;
  }
  await finishCancel(sub.id);
  return { ok: true, txHash };
}

/**
 * Keeps the merchant's wallet from charging a subscription that is paused here
 * or about to end: the contract knows neither. The keeper can still charge it,
 * and that ends the hold. Best effort, because the change here has been made;
 * contracts of version 1 cannot do it.
 */
export async function holdQuietly(sub: Subscription): Promise<void> {
  const deployment = deploymentOf(sub);
  if (!deployment || !sub.onChainId) return;
  try {
    const { status } = await readOnChain(deployment, sub.onChainId);
    if (status === ON_CHAIN_SUBSCRIPTION_STATUS.Active) await holdOnChain(deployment, sub.onChainId);
  } catch (err) {
    console.error(`[subscriptions] ${sub.id} could not be held on chain:`, safeMessage(err));
  }
}

/** Until the cancel can go through, this keeps the merchant from charging. */
async function holdOnChain(deployment: WebDeployment, onChainId: string): Promise<void> {
  const relayer = createRelayerClient(deployment);
  const hash = await relayer.writeContract({
    address: deployment.subscriptionManager,
    abi: SUBSCRIPTION_MANAGER_ABI,
    functionName: "holdSubscription",
    args: [BigInt(onChainId)],
  });
  const receipt = await relayer.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS });
  if (receipt.status !== "success") throw new Error(`holding it failed, ${hash} was reverted`);
}

/** Only after the chain says so. Whoever changes the row tells the merchant and the customer. */
async function finishCancel(id: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [sub] = await tx.select().from(subscriptions).where(eq(subscriptions.id, id)).for("update");
    await tx
      .update(subscriptions)
      .set({
        status: "cancelled",
        cancelAtPeriodEnd: false,
        cancelRequestedAt: null,
        nextChargeDate: null,
        cancelledAt: sql`coalesce(${subscriptions.cancelledAt}, now())`,
      })
      .where(eq(subscriptions.id, id));
    if (sub.status === "cancelled") return;

    const [successor] = await tx
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(eq(subscriptions.replacesSubscriptionId, id))
      .limit(1);
    await emitSubscriptionEvent(tx, sub, "subscription.cancelled", {
      status: "cancelled",
      reason: successor ? "replaced" : "requested",
      currentPeriodEnd: sub.currentPeriodEnd?.toISOString() ?? null,
    });
    // After a change of plan or wallet the customer still has a subscription.
    if (successor) return;
    await tx
      .insert(emailOutbox)
      .values({
        kind: "subscription-cancelled",
        dedupeKey: `subscription-cancelled:${id}`,
        organizationId: sub.organizationId,
        data: { subscriptionId: id },
      })
      .onConflictDoNothing({ target: emailOutbox.dedupeKey });
  });
}
