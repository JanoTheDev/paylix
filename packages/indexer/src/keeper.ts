import { encodeFunctionData } from "viem";
import { and, asc, eq, inArray, isNotNull, isNull, lte, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { createDb } from "@paylix/db/client";
import type { PrivateKeyAccount } from "viem/accounts";
import { subscriptions, systemStatus, type Subscription } from "@paylix/db/schema";
import { config, parsePositiveIntEnv } from "./config";
import { computeNextRetryAt, MAX_FAILED_CHARGES, RETRY_SCHEDULE_HOURS } from "./dunning";
import { classifyChargeFailure } from "./charge-error";
import {
  getRoutes,
  readSubscription,
  whyCannotPay,
  type CannotPay,
  type ChainSubscription,
  type Route,
} from "./chain-subscription";
import { hasEvent, revertOf, SUBSCRIPTION_MANAGER_ABI, TOKEN_ERRORS_ABI, VERSION_2_ABI } from "./subscription-abi";
import { errorText } from "./error-text";
import { alertOperator } from "./operator-alert";
import { lookUpTx, NotSentError, RECEIPT_TIMEOUT_MS, sendTx, stuckTx, waitForTx } from "./send-tx";
import { emitSubscriptionEvent, getAccess, type Access } from "./billing";
import { sendSubscriptionEmail } from "./emails/send-subscription-email";

export { RECEIPT_TIMEOUT_MS } from "./send-tx";
export { getKeeperProblems } from "./billing";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** How many rows of one contract are worked on at the same time. */
const KEEPER_BATCH_SIZE = parsePositiveIntEnv("KEEPER_BATCH_SIZE", 20);
/** Long enough for all checks before a send; a crash frees the row after it. */
const LEASE_MS = 5 * MINUTE_MS;
const SENT_LEASE_MS = RECEIPT_TIMEOUT_MS + MINUTE_MS;
/** Our own faults: come back soon, count nothing. */
const OUR_FAULT_WAIT_MS = 5 * MINUTE_MS;
/** One run ends here even with work left, so that cancels get their turn. */
const MAX_RUN_MS = 5 * MINUTE_MS;
/** A cancel is normally finished by whoever asked for it. */
const CANCEL_GRACE_MS = 5 * MINUTE_MS;

/** Without a time the next try does not wait for the retry schedule: it was not the customer. */
const NOTHING_SENT = { lastChargeTxHash: null, lastChargeAttemptAt: null };

/** What `last_charge_error` can hold. Never a raw error: those carry the RPC address. */
type FailureReason = CannotPay | "token_blocked";
const FAILURE_REASONS: FailureReason[] = ["insufficient_funds", "allowance_too_low", "token_blocked"];

const db = createDb(config.databaseUrl);

let stopping = false;
/** Ends the current run between two groups of rows. */
export function stopKeeper() {
  stopping = true;
}

const fromNow = (ms: number) => new Date(Date.now() + ms);

export const leaseIsFree = () =>
  or(isNull(subscriptions.chargeLeaseUntil), lte(subscriptions.chargeLeaseUntil, new Date()));

/** The one place that says which rows a contract's run may touch. */
export const ofContract = (route: Route) =>
  and(
    eq(subscriptions.networkKey, route.deployment.networkKey),
    sql`lower(${subscriptions.contractAddress}) = ${route.manager.toLowerCase()}`,
  );

function onRoute(route: Route) {
  return and(
    ofContract(route),
    isNotNull(subscriptions.onChainId),
    eq(subscriptions.isGift, false),
  );
}

/** Checked in the select, in the claim and once more right before sending. */
const mayBeCharged = () =>
  and(
    inArray(subscriptions.status, ["active", "past_due"]),
    eq(subscriptions.cancelAtPeriodEnd, false),
    isNull(subscriptions.cancelRequestedAt),
  );

/** A stored hash alone allows no charge: the period may be paid already, or the date moved. */
const mayBeSent = () =>
  or(eq(subscriptions.status, "past_due"), lte(subscriptions.nextChargeDate, new Date()));

function isDue() {
  const now = new Date();
  const waited = sql.join(
    RETRY_SCHEDULE_HOURS.map(
      (hours, i) =>
        sql`when ${i === RETRY_SCHEDULE_HOURS.length - 1 ? sql`true` : sql`${subscriptions.chargeFailureCount} <= ${i + 1}`} then ${subscriptions.lastChargeAttemptAt} <= ${new Date(now.getTime() - hours * HOUR_MS).toISOString()}::timestamptz`,
    ),
    sql` `,
  );
  return or(
    // Sent, and what became of it is not known yet.
    isNotNull(subscriptions.lastChargeTxHash),
    and(eq(subscriptions.status, "active"), lte(subscriptions.nextChargeDate, now)),
    and(
      eq(subscriptions.status, "past_due"),
      or(isNull(subscriptions.lastChargeAttemptAt), sql`case ${waited} end`),
    ),
  );
}

const toCharge = (route: Route) => and(onRoute(route), mayBeCharged(), isDue(), leaseIsFree());

const toCancel = (route: Route) =>
  and(
    onRoute(route),
    leaseIsFree(),
    or(
      and(
        isNotNull(subscriptions.cancelRequestedAt),
        // Whatever the status: a trial cancelled while its first charge was on
        // the way is closed here and open on the chain.
        or(
          lte(subscriptions.cancelRequestedAt, fromNow(-CANCEL_GRACE_MS)),
          // Replaced by one on the chain: the listener asked, nobody else ends
          // it, and until then the customer could be charged for both.
          sql`exists (select 1 from subscriptions successor where successor.replaces_subscription_id = "subscriptions"."id" and successor.on_chain_id is not null)`,
        ),
      ),
      and(
        eq(subscriptions.cancelAtPeriodEnd, true),
        inArray(subscriptions.status, ["active", "paused", "past_due"]),
        lte(subscriptions.nextChargeDate, new Date()),
      ),
      and(
        eq(subscriptions.status, "past_due"),
        sql`${subscriptions.chargeFailureCount} >= ${MAX_FAILED_CHARGES}`,
        // Older rows hold an error text here and get their retry first.
        inArray(subscriptions.lastChargeError, FAILURE_REASONS),
      ),
    ),
  );

/** Works through the rows, the longest due first. Every row handled is leased or done. */
export async function drain(
  where: () => SQL | undefined,
  handle: (sub: Subscription) => Promise<void>,
  dueDate: AnyColumn = subscriptions.nextChargeDate,
) {
  const started = Date.now();
  while (!stopping && Date.now() - started < MAX_RUN_MS) {
    const rows = await db
      .select()
      .from(subscriptions)
      .where(where())
      .orderBy(asc(dueDate), asc(subscriptions.id))
      .limit(KEEPER_BATCH_SIZE);
    await Promise.all(rows.map(handle));
    if (rows.length < KEEPER_BATCH_SIZE) return;
  }
}

/** Takes the row for this process alone. Null when somebody else was first or it changed. */
export async function claim(id: string, where: SQL | undefined): Promise<Subscription | null> {
  const [row] = await db
    .update(subscriptions)
    .set({ chargeLeaseUntil: fromNow(LEASE_MS) })
    .where(and(eq(subscriptions.id, id), where))
    .returning();
  return row ?? null;
}

export const ours = (sub: Subscription) =>
  and(
    eq(subscriptions.id, sub.id),
    // biome-ignore lint/style/noNonNullAssertion: a claimed row has a lease
    eq(subscriptions.chargeLeaseUntil, sub.chargeLeaseUntil!),
  );

/** Leaves the row alone for a while. Does nothing when the lease is no longer ours. */
export async function release(
  sub: Subscription,
  waitMs: number,
  patch: Partial<typeof subscriptions.$inferInsert> = {},
) {
  await db
    .update(subscriptions)
    .set({ ...patch, chargeLeaseUntil: fromNow(waitMs) })
    .where(ours(sub));
}

/** `isCaughtUp` answers whether the listener has read a network up to its head. */
export async function runKeeper(isCaughtUp: (networkKey: string) => boolean = () => true): Promise<void> {
  await expireGifts().catch((err) => console.error("[Keeper] Ending gifts failed:", errorText(err)));
  await Promise.all(
    getRoutes().map(async (route) => {
      try {
        const access = await getAccess(route);
        if (!access?.charger) return;
        // Charges the listener has not read yet would look like missed ones.
        if (!isCaughtUp(route.deployment.networkKey)) return;
        await drain(
          () => toCharge(route),
          (sub) => chargeRow(route, access, sub.id),
        );
      } catch (err) {
        console.error(`[Keeper] Run on ${route.deployment.networkKey} failed:`, errorText(err));
      }
    }),
  );
}

async function chargeRow(route: Route, access: Access, id: string) {
  let sub: Subscription | null = null;
  try {
    sub = await claim(id, toCharge(route));
    if (sub) await charge(route, access, sub);
  } catch (err) {
    console.error(`[Keeper] Charging ${id} failed on our side:`, errorText(err));
    if (!sub) return;
    await release(sub, OUR_FAULT_WAIT_MS, { lastChargeError: "operator_error" }).catch((dbErr) =>
      // The lease runs out by itself.
      console.error(`[Keeper] ${id} could not be released:`, errorText(dbErr)),
    );
  }
}

/**
 * One charge. The ways it can be cut short, and what keeps it at one payment:
 * - before the hash is stored: nothing was sent, the lease runs out;
 * - after it: the next run looks the hash up before it does anything else;
 * - landed but not recorded yet: the hash stays on the row until the listener
 *   has written the payment, and no other charge is sent before that.
 */
async function charge(route: Route, access: Access, sub: Subscription) {
  const id = BigInt(sub.onChainId as string);
  const sentHash = sub.lastChargeTxHash as `0x${string}` | null;
  const sent = sentHash ? await lookUpTx(route, sentHash) : null;
  // biome-ignore lint/style/noNonNullAssertion: runKeeper checked it
  const account = access.charger!;
  const stuck = stuckTx(sent, account);

  if (sent?.state === "landed" && sent.ok && hasEvent(sent.logs, route.manager, "PaymentReceived", id)) {
    console.log(`[Keeper] ${sub.id} is paid in ${sentHash}, waiting for the listener`);
    return release(sub, MINUTE_MS / 2);
  }

  const [chain, block] = await Promise.all([
    readSubscription(route, id),
    route.client.getBlock({ blockTag: "latest" }),
  ]);
  if (chain.status === "cancelled") return finishCancel(sub, "cancelled_on_chain");
  if (chain.status === "none") throw new Error(`Subscription ${id} is not on the contract`);

  const chainNow = Number(block.timestamp) * 1000;
  const early = chain.nextChargeDate.getTime() - chainNow;
  if (early > 0) {
    // Due here but not there. The chain is right; it will be due there too.
    // What we sent took no money and no longer can: others read a stored hash
    // as "a payment is being taken".
    const isOver = sent !== null && sent.state !== "pending";
    return release(sub, Math.min(Math.max(early, 5_000), 10 * MINUTE_MS), isOver ? NOTHING_SENT : {});
  }

  // shortcut: a node can forget a transaction that others still hold. Where
  // the contract would take two charges in a row (an old one, a whole period
  // behind) we wait a day; store the nonce too if that ever is too long.
  const couldPayTwice =
    access.isOld && chain.status === "active" && early + Number(chain.interval) * 1000 <= 0;
  if (sent && sent.state !== "landed" && !stuck && couldPayTwice) {
    const age = Date.now() - (sub.lastChargeAttemptAt?.getTime() ?? 0);
    if (age < 24 * HOUR_MS) {
      console.warn(`[Keeper] ${sub.id}: ${sentHash} may still land, not sending another charge yet`);
      return release(sub, 10 * MINUTE_MS);
    }
  }

  // The chain would allow it, but here the period is paid or the date moved.
  // Only find out what became of the one we sent.
  // shortcut: a stuck one is left alone here and holds up the wallet's next
  // ones; replace it with an empty transaction if that ever happens.
  if (sub.status !== "past_due" && !(sub.nextChargeDate && sub.nextChargeDate <= new Date())) {
    return release(sub, 10 * MINUTE_MS, sent?.state === "pending" ? {} : NOTHING_SENT);
  }

  // Old contracts never leave past due: only a new subscription helps.
  if (chain.status === "past_due" && access.isOld) return fail(sub, "insufficient_funds");

  // A stuck one lands sooner or later and holds up all that follow, so it is
  // pushed out whatever the wallet holds now.
  const reason = stuck ? null : await whyCannotPay(route, id, chain);
  if (reason) return fail(sub, reason);

  try {
    await route.client.simulateContract({
      account: account.address,
      address: route.manager,
      abi: [...SUBSCRIPTION_MANAGER_ABI, ...TOKEN_ERRORS_ABI],
      functionName: "chargeSubscription",
      args: [id],
    });
  } catch (err) {
    if (classifyChargeFailure(err) === "ours") throw err;
    console.warn(`[Keeper] The token refuses to move money for ${sub.id}`);
    return fail(sub, "token_blocked");
  }

  let current = sub;
  let hash: `0x${string}` | null;
  try {
    hash = await sendTx({
      db,
      route,
      account,
      data: encodeFunctionData({
        abi: SUBSCRIPTION_MANAGER_ABI,
        functionName: "chargeSubscription",
        args: [id],
      }),
      replace: stuck,
      store: async (newHash) => {
        const [row] = await db
          .update(subscriptions)
          .set({
            lastChargeTxHash: newHash,
            lastChargeAttemptAt: new Date(),
            chargeLeaseUntil: fromNow(SENT_LEASE_MS),
          })
          .where(
            and(ours(current), sql`${subscriptions.chargeLeaseUntil} > ${new Date().toISOString()}::timestamptz`, mayBeCharged(), mayBeSent()),
          )
          .returning();
        if (row) current = row;
        return row !== undefined;
      },
    });
  } catch (err) {
    if (err instanceof NotSentError) {
      await release(current, OUR_FAULT_WAIT_MS, {
        lastChargeTxHash: sentHash,
        lastChargeAttemptAt: sentHash ? sub.lastChargeAttemptAt : null,
        lastChargeError: "operator_error",
      });
      console.error(`[Keeper] The node refused the charge of ${sub.id}: ${err.message}`);
      return;
    }
    // It may be out. The hash stays and is looked up when the lease ends.
    if (current !== sub) {
      console.error(`[Keeper] Sending the charge of ${sub.id} ended unclear:`, errorText(err));
      return;
    }
    throw err;
  }
  if (!hash) {
    console.log(`[Keeper] ${sub.id} changed before its charge was sent, leaving it`);
    return release(sub, 0);
  }
  console.log(`[Keeper] Charging ${sub.id} (on chain ${id}): ${hash}`);

  let receipt: Awaited<ReturnType<typeof waitForTx>>;
  try {
    receipt = await waitForTx(route, hash);
  } catch (err) {
    console.warn(`[Keeper] No receipt for ${hash} yet, looking again later:`, errorText(err));
    return;
  }

  if (hasEvent(receipt.logs, route.manager, "PaymentReceived", id)) {
    return release(current, MINUTE_MS / 2);
  }
  if (hasEvent(receipt.logs, route.manager, "SubscriptionPastDue", id)) {
    // The money left between our look and the block.
    return fail({ ...sub, chargeLeaseUntil: current.chargeLeaseUntil }, "insufficient_funds");
  }
  console.error(`[Keeper] The charge ${hash} of ${sub.id} did not go through, checking again`);
  await release(current, MINUTE_MS, NOTHING_SENT);
}

/** The customer could not pay. The first time everybody is told at once. */
async function fail(sub: Subscription, reason: FailureReason) {
  const isFirst = sub.status === "active";
  const failures = isFirst ? 1 : sub.chargeFailureCount + 1;
  const now = new Date();

  const changed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(subscriptions)
      .set({
        status: "past_due",
        chargeFailureCount: failures,
        lastChargeError: reason,
        lastChargeAttemptAt: now,
        lastChargeTxHash: null,
        pastDueSince: isFirst ? now : (sub.pastDueSince ?? now),
        chargeLeaseUntil: null,
      })
      .where(and(ours(sub), eq(subscriptions.status, sub.status)))
      .returning();
    if (row && isFirst) {
      await emitSubscriptionEvent(tx, row, "subscription.past_due", { status: "past_due", reason });
      await sendSubscriptionEmail({ kind: "past-due-reminder", subscriptionId: row.id }, tx);
    }
    return row !== undefined;
  });
  if (!changed) return;

  const next =
    failures >= MAX_FAILED_CHARGES ? "cancelling" : `next try ${computeNextRetryAt(failures, now).toISOString()}`;
  console.log(`[Keeper] ${sub.id} could not be charged (${reason}, failure ${failures}), ${next}`);
}

/** Marks a subscription as past due that the chain already calls so. */
export async function markPastDue(sub: Subscription) {
  const row = await claim(sub.id, and(eq(subscriptions.status, "active"), leaseIsFree()));
  if (row) await fail(row, "insufficient_funds");
}

/**
 * Every cancel this server still owes the chain: the period is over, the last
 * retry failed, or somebody asked and could not finish. The row follows the
 * chain, so nobody reads "cancelled" while the merchant can still charge.
 */
export async function sweepLongPastDue(): Promise<void> {
  await Promise.all(
    getRoutes().map(async (route) => {
      try {
        const access = await getAccess(route);
        if (!access) return;
        await drain(
          () => toCancel(route),
          (sub) => cancelRow(route, access, sub.id),
        );
      } catch (err) {
        console.error(`[Keeper] Cancelling on ${route.deployment.networkKey} failed:`, errorText(err));
      }
    }),
  );
}

async function cancelRow(route: Route, access: Access, id: string) {
  let sub: Subscription | null = null;
  try {
    sub = await claim(id, toCancel(route));
    if (!sub) return;
    const reason = sub.cancelRequestedAt
      ? "requested"
      : sub.cancelAtPeriodEnd
        ? "scheduled"
        : "past_due_dunning";
    await cancelOnChain(route, access, sub, reason);
  } catch (err) {
    console.error(`[Keeper] Cancelling ${id} failed:`, errorText(err));
    if (sub && revertOf(err)?.reason === "Relayer cancel limit") {
      await tellCancelLimit(route);
      await hold(route, access, sub).catch((holdErr) =>
        console.error(`[Keeper] Holding ${id} failed:`, errorText(holdErr)),
      );
    }
    if (sub) await release(sub, OUR_FAULT_WAIT_MS).catch(() => {});
  }
}

const limitToldOn = new Map<string, string>();
/** The contract caps our cancels per UTC day. The rows wait; the operator hears it once a day. */
async function tellCancelLimit(route: Route) {
  const today = new Date().toISOString().slice(0, 10);
  const key = `${route.deployment.networkKey} ${route.manager}`;
  if (limitToldOn.get(key) === today) return;
  limitToldOn.set(key, today);
  await alertOperator("system.relayer_cancel_limit_reached", {
    networkKey: route.deployment.networkKey,
    contract: route.manager,
    help: "Cancellations wait until tomorrow (UTC). The owner can raise it with setRelayerCancelLimit().",
  }).catch((err) => console.error("[Keeper] Telling the operator failed:", errorText(err)));
}

/** The cancel has to wait; until then the merchant must not be able to charge. */
async function hold(route: Route, access: Access, sub: Subscription) {
  const id = BigInt(sub.onChainId as string);
  if (!access.relayer || (await readSubscription(route, id)).status !== "active") return;
  const sent = await sendAsRelayer(
    route,
    access.relayer,
    id,
    encodeFunctionData({ abi: VERSION_2_ABI, functionName: "holdSubscription", args: [id] }),
    async () => true,
  );
  if (sent && !sent.receipt.ok) throw new Error(`${sent.hash} was reverted`);
}

/**
 * Sends a cancel or a hold and waits for its receipt; null when it is no longer
 * wanted. The hash is kept, so that a stuck one is replaced under its nonce:
 * everything else this wallet sends waits behind it.
 */
async function sendAsRelayer(
  route: Route,
  account: PrivateKeyAccount,
  id: bigint,
  data: `0x${string}`,
  isWanted: () => Promise<boolean>,
) {
  const key = `relayer_tx:${route.deployment.networkKey}:${route.manager.toLowerCase()}:${id}`;
  const remember = (value: string) =>
    db
      .insert(systemStatus)
      .values({ key, value })
      .onConflictDoUpdate({ target: systemStatus.key, set: { value, updatedAt: new Date() } });

  const [kept] = await db.select().from(systemStatus).where(eq(systemStatus.key, key));
  const replace = stuckTx(kept ? await lookUpTx(route, kept.value as `0x${string}`) : null, account);
  let hash: `0x${string}` | null;
  try {
    hash = await sendTx({
      db,
      route,
      account,
      data,
      replace,
      store: async (newHash) => {
        if (!(await isWanted())) return false;
        await remember(newHash);
        return true;
      },
    });
  } catch (err) {
    if (err instanceof NotSentError && replace) await remember(replace.hash);
    throw err;
  }
  if (!hash) return null;
  const receipt = await waitForTx(route, hash);
  await db.delete(systemStatus).where(eq(systemStatus.key, key));
  return { hash, receipt };
}

async function isPaidOrPending(route: Route, sub: Subscription): Promise<boolean> {
  if (!sub.lastChargeTxHash) return false;
  const sent = await lookUpTx(route, sub.lastChargeTxHash as `0x${string}`);
  if (sent.state === "pending") {
    // Nobody pushes it out any more, and the cancel must not wait for ever.
    return Date.now() - (sub.lastChargeAttemptAt?.getTime() ?? 0) < 24 * HOUR_MS;
  }
  if (sent.state === "unknown") return false;
  return hasEvent(sent.logs, route.manager, "PaymentReceived", BigInt(sub.onChainId as string));
}

export async function cancelOnChain(route: Route, access: Access, sub: Subscription, reason: string) {
  const id = BigInt(sub.onChainId as string);
  const chain: ChainSubscription = await readSubscription(route, id);
  if (chain.status === "none") throw new Error(`Subscription ${id} is not on the contract`);
  if (chain.status === "active" || chain.status === "past_due") {
    // getAccess has already said what is wrong.
    if (!access.relayer) return release(sub, OUR_FAULT_WAIT_MS);
    // Paid a moment ago, by us or by the merchant's wallet, and not recorded
    // yet: then this period is not over.
    if (reason !== "requested") {
      if (chain.nextChargeDate > new Date() || (await isPaidOrPending(route, sub))) {
        return release(sub, MINUTE_MS / 2);
      }
    }
    const call = {
      abi: SUBSCRIPTION_MANAGER_ABI,
      functionName: "cancelSubscriptionByRelayerForSubscriber",
      args: [id, chain.subscriber],
    } as const;
    await route.client.simulateContract({
      ...call,
      address: route.manager,
      account: access.relayer.address,
    });
    const sent = await sendAsRelayer(route, access.relayer, id, encodeFunctionData(call), async () => {
      // The customer may have taken it back, or paid, a second ago.
      const [row] = await db
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(
          and(
            ours(sub),
            eq(subscriptions.status, sub.status),
            eq(subscriptions.cancelAtPeriodEnd, sub.cancelAtPeriodEnd),
            eq(subscriptions.chargeFailureCount, sub.chargeFailureCount),
          ),
        );
      return row !== undefined;
    });
    if (!sent) return release(sub, 0);
    const { hash, receipt } = sent;
    if (!hasEvent(receipt.logs, route.manager, "SubscriptionCancelled", id)) {
      throw new Error(`${hash} did not cancel subscription ${id}`);
    }
  }
  await finishCancel(sub, reason);
}

/** Only after the chain says so. Whoever changes the row tells the merchant; the listener may be first. */
export async function finishCancel(sub: Subscription, reason: string) {
  const closed = {
    status: "cancelled" as const,
    cancelAtPeriodEnd: false,
    // Done: the sweep must not find it again.
    cancelRequestedAt: null,
    nextChargeDate: null,
    chargeLeaseUntil: null,
    cancelledAt: sql`coalesce(${subscriptions.cancelledAt}, ${new Date().toISOString()}::timestamptz)`,
  };
  const wasOpen = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(subscriptions)
      .set(closed)
      .where(and(eq(subscriptions.id, sub.id), ne(subscriptions.status, "cancelled")))
      .returning();
    if (row) {
      const [successor] = await tx
        .select({ id: subscriptions.id })
        .from(subscriptions)
        .where(eq(subscriptions.replacesSubscriptionId, row.id))
        .limit(1);
      await emitSubscriptionEvent(tx, row, "subscription.cancelled", {
        status: "cancelled",
        reason: successor ? "replaced" : reason,
      });
      // After a change of plan or wallet the customer still has a subscription.
      if (!successor) {
        await sendSubscriptionEmail({ kind: "subscription-cancelled", subscriptionId: row.id }, tx);
      }
      return true;
    }
    await tx.update(subscriptions).set(closed).where(eq(subscriptions.id, sub.id));
    return false;
  });
  if (wasOpen) console.log(`[Keeper] ${sub.id} is cancelled on chain (${reason})`);
}

/** Gifts are not on the chain: their date only says when they end. */
async function expireGifts() {
  const now = new Date();
  const due = and(
    eq(subscriptions.isGift, true),
    eq(subscriptions.status, "active"),
    lte(sql`coalesce(${subscriptions.giftExpiresAt}, ${subscriptions.nextChargeDate})`, now.toISOString()),
  );
  await db.transaction(async (tx) => {
    const ended = await tx
      .update(subscriptions)
      .set({ status: "cancelled", nextChargeDate: null, cancelledAt: now })
      .where(due)
      .returning();
    for (const row of ended) {
      await emitSubscriptionEvent(tx, row, "subscription.cancelled", {
        status: "cancelled",
        reason: "gift_expired",
      });
    }
  });
}
