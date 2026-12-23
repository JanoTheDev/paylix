import { encodeFunctionData } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { and, eq, gt, inArray, isNotNull, isNull, lte, or, type SQL } from "drizzle-orm";
import { createDb } from "@paylix/db/client";
import { subscriptions, type Subscription } from "@paylix/db/schema";
import { getToken, resolveTokenAddress, type NetworkKey } from "@paylix/config/networks";
import { config, deployments } from "./config";
import { emitSubscriptionEvent, getAccess, report } from "./billing";
import { findRoute, getRoutes, readBalance, type Route } from "./chain-subscription";
import { errorText } from "./error-text";
import { hasEvent, SUBSCRIPTION_MANAGER_ABI, TOKEN_ERRORS_ABI } from "./subscription-abi";
import { RETRY_SCHEDULE_HOURS } from "./dunning";
import { claim, drain, ofContract, ours, release } from "./keeper";
import { lookUpTx, NotSentError, RECEIPT_TIMEOUT_MS, sendTx, stuckTx, waitForTx } from "./send-tx";
import { classifyTrialConversionError, type TrialConversionError } from "./trial-error-classifier";
import { sendTrialEmail } from "./emails/send-trial-email";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const SENT_LEASE_MS = RECEIPT_TIMEOUT_MS + MINUTE_MS;
const OUR_FAULT_WAIT_MS = 5 * MINUTE_MS;

/** A later try can still succeed. The others need a new signature. */
const RETRYABLE: TrialConversionError[] = ["insufficient_balance", "unknown"];

/** SubscriptionManager.FLOW_EIP2612, the flow both entry points bind. */
export const FLOW_EIP2612 = 1;

const db = createDb(config.databaseUrl);

export type IntentCompatibility =
  | { replayable: true; maxFeeBps: bigint }
  | { replayable: false; detail: string };

/**
 * Can the stored signature still be used at all? Read from the row, so that a
 * dead one is not found out through failing transactions.
 */
export function checkIntentCompatibility(
  sub: Pick<Subscription, "networkKey" | "contractAddress" | "pendingPermitSignature">,
): IntentCompatibility {
  const intent = sub.pendingPermitSignature?.intent;
  if (!intent) return { replayable: false, detail: "no stored signature" };
  if (intent.maxFeeBps === undefined || intent.maxFeeBps === null) {
    // The fee limit the buyer agreed to was not kept, so the signed message
    // cannot be rebuilt.
    return { replayable: false, detail: "signed before the message held a fee limit" };
  }
  if (intent.flow !== undefined && intent.flow !== null && intent.flow !== FLOW_EIP2612) {
    return { replayable: false, detail: `signed for payment flow ${intent.flow}` };
  }
  if (!findRoute(sub.networkKey, sub.contractAddress)) {
    // The signature names this contract and is worth nothing on another one.
    return { replayable: false, detail: `signed for contract ${sub.contractAddress}, not in use here` };
  }
  if (!/^\d+$/.test(String(intent.maxFeeBps))) {
    return { replayable: false, detail: "the stored fee limit is not a number" };
  }
  return { replayable: true, maxFeeBps: BigInt(intent.maxFeeBps) };
}

function toConvert() {
  const now = Date.now();
  const attempts = subscriptions.trialConversionAttempts;
  return and(
    inArray(
      subscriptions.networkKey,
      deployments.map((d) => d.networkKey),
    ),
    isNull(subscriptions.cancelRequestedAt),
    or(isNull(subscriptions.chargeLeaseUntil), lte(subscriptions.chargeLeaseUntil, new Date(now))),
    or(
      and(eq(subscriptions.status, "trialing"), lte(subscriptions.trialEndsAt, new Date(now))),
      and(
        eq(subscriptions.status, "trial_conversion_failed"),
        isNotNull(subscriptions.pendingPermitSignature),
        inArray(subscriptions.trialConversionLastError, RETRYABLE),
        or(
          ...RETRY_SCHEDULE_HOURS.map((hours, i) =>
            and(
              eq(attempts, i + 1),
              lte(subscriptions.lastChargeAttemptAt, new Date(now - hours * HOUR_MS)),
            ),
          ),
        ),
      ),
    ),
  );
}

/**
 * Turns trials that are over into paid subscriptions. A contract in trouble holds up no other.
 * `isCaughtUp` answers whether the listener has read a network up to its head.
 */
export async function runTrialConverterTick(
  isCaughtUp: (networkKey: string) => boolean = () => true,
): Promise<{ scanned: number }> {
  let scanned = 0;
  await reportUnknownContracts();
  await Promise.all(
    getRoutes().map(async (route) => {
      try {
        const access = await getAccess(route);
        // getAccess has said what is wrong.
        const relayer = access?.relayer;
        if (!relayer) return;
        // The buyer may have bought the plan again in what is not read yet.
        if (!isCaughtUp(route.deployment.networkKey)) return;
        const due = () => and(ofContract(route), toConvert());
        await drain(
          due,
          async ({ id }) => {
            scanned++;
            await convertRow(route, relayer, id, due());
          },
          subscriptions.trialEndsAt,
        );
      } catch (err) {
        console.error(`[TrialConverter] Run on ${route.deployment.networkKey} failed:`, errorText(err));
      }
    }),
  );
  return { scanned };
}

let unknownContracts: string[] = [];
/** Trials of a contract that is not in the settings wait: that is ours to repair. */
async function reportUnknownContracts() {
  const { networkKey, contractAddress } = subscriptions;
  const rows = await db.selectDistinct({ networkKey, contractAddress }).from(subscriptions).where(toConvert());
  const now = rows
    .filter((row) => !findRoute(row.networkKey, row.contractAddress))
    .map((row) => `${row.networkKey} ${row.contractAddress}`);
  for (const key of now) {
    report(
      key,
      "Trials of this contract are over and wait, because it is not in the settings. " +
        "Add it to the retired subscription managers of its network.",
    );
  }
  for (const key of unknownContracts) if (!now.includes(key)) report(key, null);
  unknownContracts = now;
}

async function convertRow(route: Route, relayer: PrivateKeyAccount, id: string, due: SQL | undefined) {
  let sub: Subscription | null = null;
  try {
    sub = await claim(id, due);
    if (sub) await convert(route, relayer, sub);
  } catch (err) {
    console.error(`[TrialConverter] ${id} failed on our side, trying again later:`, errorText(err));
    if (sub) await release(sub, OUR_FAULT_WAIT_MS).catch(() => {});
  }
}

/**
 * The buyer's signature works once, so the chain itself never takes the first
 * payment twice. What must not happen is that we call a trial failed whose
 * payment did land: the hash is stored first and always looked up first.
 */
async function convert(route: Route, relayer: PrivateKeyAccount, sub: Subscription) {
  const compatibility = checkIntentCompatibility(sub);
  if (!compatibility.replayable) {
    console.error(`[TrialConverter] ${sub.id} needs a new signature: ${compatibility.detail}`);
    return fail(sub, "intent_schema_outdated");
  }
  // biome-ignore lint/style/noNonNullAssertion: checkIntentCompatibility looked at it
  const { permit, intent, priceSnapshot } = sub.pendingPermitSignature!;

  const sentHash = sub.trialConversionTxHash as `0x${string}` | null;
  const sent = sentHash ? await lookUpTx(route, sentHash) : null;
  if (sent?.state === "landed" && hasEvent(sent.logs, route.manager, "SubscriptionCreated")) {
    console.log(`[TrialConverter] ${sub.id} is paid in ${sentHash}, waiting for the listener`);
    return release(sub, MINUTE_MS);
  }

  const token = resolveTokenAddress(getToken(sub.networkKey as NetworkKey, priceSnapshot.tokenSymbol));
  const discount = intent.discountAmount ? BigInt(intent.discountAmount) : 0n;
  const lacksFunds = async () =>
    (await readBalance(route, token, sub.subscriberAddress as `0x${string}`)) <
    BigInt(intent.amount) - discount;
  // It failed in the block although it looked fine before. We paid for that, so
  // it counts as a try: a wallet with code can make it happen every time.
  const failedOnChain = async (row: Subscription) =>
    fail(row, (await lacksFunds()) ? "insufficient_balance" : "unknown");
  if (sent?.state === "landed") return failedOnChain(sub);

  const terms = {
    token,
    buyer: sub.subscriberAddress as `0x${string}`,
    merchant: intent.merchantId as `0x${string}`,
    amount: BigInt(intent.amount),
    interval: BigInt(intent.interval),
    productId: intent.productIdBytes,
    customerId: intent.customerIdBytes,
    permitValue: BigInt(permit.value),
    maxFeeBps: compatibility.maxFeeBps,
    deadline: BigInt(permit.deadline),
    v: permit.v,
    r: permit.r,
    s: permit.s,
  };
  const call =
    discount > 0n
      ? ({
          functionName: "createSubscriptionWithPermitDiscount",
          args: [
            { ...terms, discountAmount: discount, discountCycles: BigInt(intent.discountCycles ?? 0) },
            intent.signature,
          ],
        } as const)
      : ({ functionName: "createSubscriptionWithPermit", args: [terms, intent.signature] } as const);

  if (await lacksFunds()) {
    return fail(sub, "insufficient_balance");
  }
  try {
    await route.client.simulateContract({
      ...call,
      address: route.manager,
      abi: [...SUBSCRIPTION_MANAGER_ABI, ...TOKEN_ERRORS_ABI],
      account: relayer.address,
    } as Parameters<typeof route.client.simulateContract>[0]);
  } catch (err) {
    const category = classifyTrialConversionError(err);
    if (category === "ours") throw err;
    // The node lost sight of our own transaction, but the signature is used:
    // most likely it landed. Calling that failed would lose a paying customer.
    const age = Date.now() - (sub.trialConversionSubmittedAt?.getTime() ?? 0);
    if (category === "nonce_drift" && sent && age < 24 * HOUR_MS) {
      console.warn(`[TrialConverter] ${sub.id}: ${sentHash} cannot be found yet, waiting`);
      return release(sub, OUR_FAULT_WAIT_MS);
    }
    return fail(sub, category);
  }

  let current = sub;
  let hash: `0x${string}` | null;
  try {
    hash = await sendTx({
      db,
      route,
      account: relayer,
      data: encodeFunctionData({ abi: SUBSCRIPTION_MANAGER_ABI, ...call } as Parameters<
        typeof encodeFunctionData
      >[0]),
      replace: stuckTx(sent, relayer),
      // From here on a cancel is refused, and the listener finds the row.
      store: async (newHash) => {
        const [row] = await db
          .update(subscriptions)
          .set({
            status: "trialing",
            trialConversionTxHash: newHash,
            trialConversionSubmittedAt: new Date(),
            chargeLeaseUntil: new Date(Date.now() + SENT_LEASE_MS),
          })
          .where(
            and(
              ours(current),
              gt(subscriptions.chargeLeaseUntil, new Date()),
              eq(subscriptions.status, current.status),
              isNull(subscriptions.cancelRequestedAt),
            ),
          )
          .returning();
        if (row) current = row;
        return row !== undefined;
      },
    });
  } catch (err) {
    if (err instanceof NotSentError) {
      await release(current, OUR_FAULT_WAIT_MS, {
        trialConversionTxHash: sentHash,
        trialConversionSubmittedAt: sentHash ? sub.trialConversionSubmittedAt : null,
      });
      console.error(`[TrialConverter] The node refused the first charge of ${sub.id}: ${err.message}`);
      return;
    }
    if (current !== sub) {
      console.error(`[TrialConverter] Sending the first charge of ${sub.id} ended unclear:`, errorText(err));
      return;
    }
    throw err;
  }
  if (!hash) {
    console.log(`[TrialConverter] ${sub.id} changed before its first charge was sent, leaving it`);
    return release(sub, 0);
  }
  console.log(`[TrialConverter] First charge of ${sub.id}: ${hash}`);

  let receipt: Awaited<ReturnType<typeof waitForTx>>;
  try {
    receipt = await waitForTx(route, hash);
  } catch (err) {
    console.warn(`[TrialConverter] No receipt for ${hash} yet, looking again later:`, errorText(err));
    return;
  }
  if (hasEvent(receipt.logs, route.manager, "SubscriptionCreated")) return release(current, MINUTE_MS);
  console.error(`[TrialConverter] ${hash} for ${sub.id} did not go through`);
  await failedOnChain(current);
}

const PUBLIC_REASON: Partial<Record<TrialConversionError, string>> = {
  insufficient_balance: "insufficient_funds",
  allowance_revoked: "allowance_too_low",
};

/**
 * The first payment did not work. The first time merchant and buyer are told;
 * while a later try can help, the row is picked up again on the retry schedule.
 */
async function fail(sub: Subscription, reason: TrialConversionError) {
  const attempts =
    sub.trialConversionLastError !== null &&
    RETRYABLE.includes(sub.trialConversionLastError as TrialConversionError)
      ? sub.trialConversionAttempts + 1
      : 1;
  const isFirst = attempts === 1 || !RETRYABLE.includes(reason);
  const changed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(subscriptions)
      .set({
        status: "trial_conversion_failed",
        trialConversionAttempts: attempts,
        trialConversionLastError: reason,
        trialConversionTxHash: null,
        trialConversionSubmittedAt: null,
        lastChargeAttemptAt: new Date(),
        chargeLeaseUntil: null,
      })
      .where(and(ours(sub), eq(subscriptions.status, sub.status)))
      .returning();
    if (row && isFirst) {
      await emitSubscriptionEvent(tx, row, "subscription.trial_conversion_failed", {
        status: "trial_conversion_failed",
        reason: PUBLIC_REASON[reason] ?? reason,
        trialEndsAt: row.trialEndsAt?.toISOString() ?? null,
      });
      await sendTrialEmail({ kind: "trial-conversion-failed", subscriptionId: row.id, reason }, tx);
    }
    return row !== undefined;
  });
  if (!changed) return;
  console.log(`[TrialConverter] ${sub.id} did not convert (${reason}, try ${attempts})`);
}

/** Reminds the buyer up to three days before the first charge. Once per trial. */
export async function runTrialReminderTick(): Promise<{ scanned: number }> {
  const now = new Date();
  const isDue = and(
    eq(subscriptions.status, "trialing"),
    isNull(subscriptions.trialReminderSentAt),
    lte(subscriptions.trialEndsAt, new Date(now.getTime() + 72 * HOUR_MS)),
    gt(subscriptions.trialEndsAt, now),
  );
  const rows = await db.select({ id: subscriptions.id }).from(subscriptions).where(isDue).limit(50);
  for (const { id } of rows) {
    try {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .update(subscriptions)
          .set({ trialReminderSentAt: now })
          .where(and(eq(subscriptions.id, id), isDue))
          .returning();
        if (row) {
          await emitSubscriptionEvent(tx, row, "subscription.trial_ending", {
            trialEndsAt: row.trialEndsAt?.toISOString() ?? null,
          });
          await sendTrialEmail({ kind: "trial-ending-soon", subscriptionId: id }, tx);
        }
      });
    } catch (err) {
      console.error("[TrialReminder] failed for", id, errorText(err));
    }
  }
  return { scanned: rows.length };
}

/** The welcome mail, within one tick of the trial's start. */
export async function runTrialStartedEmailTick(): Promise<{ scanned: number }> {
  const isDue = and(
    eq(subscriptions.status, "trialing"),
    isNull(subscriptions.trialStartedEmailSentAt),
  );
  const rows = await db.select({ id: subscriptions.id }).from(subscriptions).where(isDue).limit(50);
  for (const { id } of rows) {
    try {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .update(subscriptions)
          .set({ trialStartedEmailSentAt: new Date() })
          .where(and(eq(subscriptions.id, id), isDue))
          .returning({ id: subscriptions.id });
        if (row) await sendTrialEmail({ kind: "trial-started", subscriptionId: id }, tx);
      });
    } catch (err) {
      console.error("[TrialStartedEmail] failed for", id, errorText(err));
    }
  }
  return { scanned: rows.length };
}
