import { payments, type Subscription, subscriptions } from "@paylix/db/schema";
import { and, eq, type SQL } from "drizzle-orm";
import { isUuid } from "@/app/api/_shared/pagination";
import { recordAudit } from "./audit";
import { cancelOnChain, deploymentOf, readOnChain } from "./cancel-on-chain";
import { type CheckoutFailure, failure } from "./checkout-sessions";
import { ERC20_ABI, ON_CHAIN_SUBSCRIPTION_STATUS, SUBSCRIPTION_MANAGER_ABI } from "./contracts";
import { db } from "./db";
import { formatAmount, formatDate } from "./format";
import { createRelayerClient, safeMessage } from "./relayer";
import { emitSubscriptionEvent } from "./subscription-events";
import { PERMIT2_ADDRESS } from "./typed-data";
import { getToken, type NetworkKey } from "@paylix/config/networks";

/**
 * Everything a merchant or a customer can do to a running subscription. The
 * dashboard, the API and the portal share it, so the rules are the same.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface Access {
  by: "merchant" | "customer";
  /** Which subscriptions this caller may touch. Part of every query. */
  owns: SQL;
  userId?: string | null;
  apiKeyId?: string | null;
  ipAddress?: string | null;
}

export type Changed = { ok: true; sub: Subscription };
export type Result = Changed | CheckoutFailure;

type Values = Partial<typeof subscriptions.$inferInsert>;
interface Change {
  set: Values;
  /** For the log. */
  details?: Record<string, unknown>;
  event?: { name: string; data: (after: Subscription) => Record<string, unknown> };
}

const notFound = () => failure("not_found", "Subscription not found", 404);
const wrongStatus = (message: string) => failure("invalid_status", message, 409);
const isTrial = (sub: Subscription) =>
  sub.status === "trialing" || sub.status === "trial_conversion_failed";

export async function findSubscription(access: Access, id: string): Promise<Subscription | null> {
  if (!isUuid(id)) return null;
  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(and(eq(subscriptions.id, id), access.owns));
  return sub ?? null;
}

/**
 * Checks and changes one row while nobody else can: the keeper, the listener
 * and a second click wait for the lock and then see the new state.
 */
async function change(
  access: Access,
  id: string,
  action: string,
  decide: (sub: Subscription, tx: Tx) => Change | CheckoutFailure | Promise<Change | CheckoutFailure>,
): Promise<Result> {
  if (!isUuid(id)) return notFound();
  let details: Record<string, unknown> | undefined;
  const result = await db.transaction(async (tx): Promise<Result> => {
    const [sub] = await tx
      .select()
      .from(subscriptions)
      .where(and(eq(subscriptions.id, id), access.owns))
      .for("update");
    if (!sub) return notFound();
    const decision = await decide(sub, tx);
    if ("ok" in decision) return decision;
    details = decision.details;
    const [after] = await tx
      .update(subscriptions)
      .set(decision.set)
      .where(eq(subscriptions.id, id))
      .returning();
    if (decision.event) {
      await emitSubscriptionEvent(tx, after, decision.event.name, decision.event.data(after));
    }
    return { ok: true, sub: after };
  });
  if (result.ok) {
    void recordAudit({
      organizationId: result.sub.organizationId,
      livemode: result.sub.livemode,
      userId: access.userId,
      apiKeyId: access.apiKeyId,
      ipAddress: access.ipAddress,
      action,
      resourceType: "subscription",
      resourceId: id,
      details: { ...details, by: access.by },
    });
  }
  return result;
}
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A charge that may be on its way decides the dates; nothing may move them now. */
function beingCharged(sub: Subscription): CheckoutFailure | null {
  if (!sub.lastChargeTxHash && !((sub.chargeLeaseUntil?.getTime() ?? 0) > Date.now())) return null;
  return failure("invalid_state", "A payment is being taken right now. Try again in a few minutes.", 409);
}

/** Somebody has asked to end it: nothing else may happen any more. */
function ending(sub: Subscription): CheckoutFailure | null {
  return sub.cancelRequestedAt
    ? failure("invalid_state", "This subscription is being cancelled.", 409)
    : null;
}

// ── Cancel ─────────────────────────────────────────────────────────

/** Ends any subscription now: a gift or a trial here, a paid one on the chain first. */
export async function cancelNow(
  access: Access,
  id: string,
): Promise<{ ok: true; txHash: string | null } | CheckoutFailure> {
  const sub = await findSubscription(access, id);
  if (!sub) return notFound();
  if (isTrial(sub)) {
    const ended = await cancelTrial(access, id);
    return ended.ok ? { ok: true, txHash: null } : ended;
  }

  const asked = await change(access, id, "subscription.cancelled", (current) => {
    if (!["active", "past_due", "paused"].includes(current.status)) {
      return wrongStatus("This subscription has already ended.");
    }
    if (current.isGift) {
      return {
        set: {
          status: "cancelled",
          cancelledAt: new Date(),
          cancelAtPeriodEnd: false,
          nextChargeDate: null,
        },
        event: {
          name: "subscription.cancelled",
          data: () => ({ status: "cancelled", reason: "requested" }),
        },
      };
    }
    if (!current.onChainId) {
      return failure("missing_on_chain_id", "This subscription is not on the chain yet.", 409);
    }
    return { set: { cancelRequestedAt: current.cancelRequestedAt ?? new Date() } };
  });
  if (!asked.ok) return asked;
  return asked.sub.isGift ? { ok: true, txHash: null } : cancelOnChain(asked.sub);
}

export function cancelTrial(access: Access, id: string): Promise<Result> {
  return change(access, id, "subscription.trial_cancelled", (sub) => {
    if (!isTrial(sub)) return failure("not_in_trial", "This subscription is not in a trial.", 409);
    if (sub.trialConversionSubmittedAt) {
      return failure(
        "invalid_state",
        "The first payment is being taken right now. Try again in a few minutes.",
        409,
      );
    }
    const now = new Date();
    return {
      set: { status: "cancelled", cancelledAt: now, pendingPermitSignature: null },
      event: {
        name: "subscription.trial_cancelled",
        data: () => ({
          trialEndsAt: sub.trialEndsAt?.toISOString() ?? null,
          cancelledBy: access.by,
          cancelledAt: now.toISOString(),
        }),
      },
    };
  });
}

/** Active until the paid period is over; then the keeper cancels it on the chain. */
export function scheduleCancel(access: Access, id: string): Promise<Result> {
  return change(access, id, "subscription.cancel_scheduled", (sub) => {
    if (sub.status !== "active" || sub.isGift) {
      return wrongStatus("Only an active, paid subscription can be cancelled at the end of its period.");
    }
    const { nextChargeDate } = sub;
    if (!nextChargeDate) {
      return failure("missing_period", "This subscription has no next charge date.", 409);
    }
    const cancelAt = nextChargeDate.toISOString();
    return (
      ending(sub) ?? {
        set: { cancelAtPeriodEnd: true, cancelScheduledAt: sub.cancelScheduledAt ?? new Date() },
        details: { cancelAt },
        // Asking twice changes nothing, so the merchant hears it once.
        event: sub.cancelAtPeriodEnd
          ? undefined
          : { name: "subscription.cancel_scheduled", data: () => ({ cancelAt }) },
      }
    );
  });
}

export function undoScheduledCancel(access: Access, id: string): Promise<Result> {
  return change(access, id, "subscription.cancel_resumed", (sub) => {
    if (!sub.cancelAtPeriodEnd || !["active", "paused"].includes(sub.status)) {
      return failure("not_scheduled", "No cancellation is scheduled.", 409);
    }
    return ending(sub) ?? { set: { cancelAtPeriodEnd: false, cancelScheduledAt: null } };
  });
}

// ── Pause ──────────────────────────────────────────────────────────

/**
 * Only from `active`: a long pause of a past due subscription would end it the
 * moment it is resumed.
 */
export function pause(access: Access, id: string): Promise<Result> {
  return change(access, id, "subscription.paused", (sub) => {
    if (sub.status !== "active" || sub.isGift) {
      return failure("invalid_state", "Only an active, paid subscription can be paused.", 409);
    }
    return (
      ending(sub) ?? {
        set: { status: "paused", pausedAt: new Date(), pausedBy: access.by },
        event: {
          name: "subscription.paused",
          data: () => ({ status: "paused", pausedBy: access.by }),
        },
      }
    );
  });
}

/** The paid period and the next charge move on by the time paused. */
export function resume(access: Access, id: string): Promise<Result> {
  return change(access, id, "subscription.resumed", (sub) => {
    if (sub.status !== "paused" || !sub.pausedAt) {
      return failure("invalid_state", "This subscription is not paused.", 409);
    }
    if (sub.pausedBy && sub.pausedBy !== access.by) {
      return failure(
        "paused_by_other_party",
        `The ${sub.pausedBy} paused this subscription, and only they can resume it.`,
        403,
      );
    }
    const pausedMs = Math.max(0, Date.now() - sub.pausedAt.getTime());
    const later = (date: Date | null) => date && new Date(date.getTime() + pausedMs);
    return (
      ending(sub) ?? {
        set: {
          status: "active",
          pausedAt: null,
          pausedBy: null,
          nextChargeDate: later(sub.nextChargeDate),
          currentPeriodEnd: later(sub.currentPeriodEnd),
        },
        event: {
          name: "subscription.resumed",
          data: (after) => ({
            status: "active",
            nextChargeDate: after.nextChargeDate?.toISOString() ?? null,
          }),
        },
      }
    );
  });
}

// ── Dates ──────────────────────────────────────────────────────────

/** What the chain says, or null when it cannot be asked right now. */
async function askChain(sub: Subscription) {
  const deployment = deploymentOf(sub);
  if (!deployment || !sub.onChainId) return null;
  try {
    return { deployment, ...(await readOnChain(deployment, sub.onChainId)) };
  } catch (err) {
    console.error(`[subscriptions] reading ${sub.id} failed:`, safeMessage(err));
    return null;
  }
}
const chainUnavailable = () =>
  failure("chain_unavailable", "The network could not be reached. Try again.", 503);

/**
 * One period for free. The contract knows nothing of it: our date moves one
 * period past the chain's, and the keeper charges on the later of the two.
 */
export async function giveFreePeriod(access: Access, id: string) {
  const before = await findSubscription(access, id);
  if (!before) return notFound();
  if (before.status === "past_due") {
    const chain = await askChain(before);
    if (!chain) return chainUnavailable();
    // Active here and past due there would never be charged again on a contract
    // that cannot leave that state.
    if (chain.status !== ON_CHAIN_SUBSCRIPTION_STATUS.Active) {
      return failure(
        "invalid_state",
        "The contract has already marked this renewal as failed. The customer has to pay or subscribe again.",
        409,
      );
    }
  }

  let paymentId = "";
  const result = await change(access, id, "subscription.charge_comped", async (sub, tx) => {
    const wasPastDue = sub.status === "past_due";
    if ((sub.status !== "active" && !wasPastDue) || sub.isGift) {
      return wrongStatus("Only an active or past due subscription can get a free period.");
    }
    if (wasPastDue && before.status !== "past_due") {
      return failure("invalid_state", "The subscription has just changed. Try again.", 409);
    }
    const refused = ending(sub) ?? beingCharged(sub);
    if (refused) return refused;
    if (!sub.intervalSeconds) {
      return failure("missing_interval", "This subscription has no billing interval.", 409);
    }

    const intervalMs = sub.intervalSeconds * 1000;
    const now = Date.now();
    let next = (sub.nextChargeDate?.getTime() ?? now) + intervalMs;
    if (next <= now) next = now + intervalMs;

    const [payment] = await tx
      .insert(payments)
      .values({
        productId: sub.productId,
        organizationId: sub.organizationId,
        customerId: sub.customerId,
        amount: 0,
        fee: 0,
        status: "confirmed",
        chain: sub.networkKey,
        token: sub.tokenSymbol,
        fromAddress: sub.subscriberAddress,
        metadata: { comped: "true", reason: "merchant_comped" },
        quantity: sub.quantity,
        livemode: sub.livemode,
      })
      .returning({ id: payments.id });
    paymentId = payment.id;
    return {
      set: {
        status: "active",
        nextChargeDate: new Date(next),
        currentPeriodStart: new Date(next - intervalMs),
        currentPeriodEnd: new Date(next),
        lastPaymentId: payment.id,
        chargeFailureCount: 0,
        lastChargeError: null,
        lastChargeAttemptAt: null,
        pastDueSince: null,
      },
      details: { paymentId },
      event: wasPastDue
        ? {
            name: "subscription.reactivated",
            data: () => ({
              status: "active",
              reason: "free_period",
              nextChargeDate: new Date(next).toISOString(),
            }),
          }
        : undefined,
    };
  });
  return result.ok ? { ...result, paymentId } : result;
}

/** At most one period later than paid for, and never earlier than the contract allows. */
export async function reschedule(access: Access, id: string, date: Date): Promise<Result> {
  const before = await findSubscription(access, id);
  if (!before) return notFound();
  if (date.getTime() <= Date.now()) {
    return failure("date_out_of_range", "The date must be in the future.", 409);
  }
  if (before.nextChargeDate && date < before.nextChargeDate && before.status === "active") {
    const chain = await askChain(before);
    if (!chain) return chainUnavailable();
    if (date < chain.nextChargeDate) {
      return failure(
        "date_out_of_range",
        `The contract allows the next charge from ${formatDate(chain.nextChargeDate)} on, not earlier.`,
        409,
      );
    }
  }
  return change(access, id, "subscription.rescheduled", (sub) => {
    if (sub.status !== "active" || sub.isGift) {
      return wrongStatus("Only the next charge of an active, paid subscription can be moved.");
    }
    if (!sub.intervalSeconds) {
      return failure("missing_interval", "This subscription has no billing interval.", 409);
    }
    const refused = ending(sub) ?? beingCharged(sub);
    if (refused) return refused;
    // The check above was made against this date.
    if (sub.nextChargeDate?.getTime() !== before.nextChargeDate?.getTime()) {
      return failure("invalid_state", "The subscription has just changed. Try again.", 409);
    }
    const intervalMs = sub.intervalSeconds * 1000;
    const latest = (sub.currentPeriodEnd?.getTime() ?? Date.now() + intervalMs) + intervalMs;
    if (date.getTime() > latest) {
      return failure(
        "date_out_of_range",
        `The next charge can be moved to ${formatDate(new Date(latest))} at the latest.`,
        409,
      );
    }
    return {
      set: { nextChargeDate: date },
      details: {
        previousNextChargeDate: sub.nextChargeDate?.toISOString() ?? null,
        newNextChargeDate: date.toISOString(),
      },
    };
  });
}

// ── Trials ─────────────────────────────────────────────────────────

const signedUntil = (sub: Subscription) =>
  sub.pendingPermitSignature ? sub.pendingPermitSignature.permit.deadline * 1000 : null;

export function extendTrial(access: Access, id: string, days: number): Promise<Result> {
  return change(access, id, "subscription.trial_extended", (sub) => {
    if (!isTrial(sub)) return wrongStatus("Only a trial can be extended.");
    if (sub.trialConversionSubmittedAt) {
      return failure("invalid_state", "The first payment is being taken right now.", 409);
    }
    const from = Math.max(sub.trialEndsAt?.getTime() ?? 0, sub.status === "trialing" ? 0 : Date.now());
    const trialEndsAt = new Date((from || Date.now()) + days * DAY_MS);
    // The signature for the first charge cannot be extended. One day is left
    // to take the payment.
    const until = signedUntil(sub);
    if (until !== null && trialEndsAt.getTime() > until - DAY_MS) {
      return failure(
        "date_out_of_range",
        `The customer signed for a first charge until ${formatDate(new Date(until))}. The trial has to end at least one day before that.`,
        409,
      );
    }
    return {
      set: {
        trialEndsAt,
        status: "trialing",
        trialConversionAttempts: 0,
        trialConversionLastError: null,
        trialReminderSentAt: null,
      },
      details: { days, newEndsAt: trialEndsAt.toISOString() },
    };
  });
}

/** The converter tries the first charge again within a minute. */
export function retryTrial(access: Access, id: string): Promise<Result> {
  return change(access, id, "subscription.trial_retried", (sub) => {
    if (sub.status !== "trial_conversion_failed") {
      return failure("not_failed_trial", "Only a failed trial can be tried again.", 409);
    }
    if (sub.trialConversionSubmittedAt) {
      return failure("invalid_state", "The first payment is being taken right now.", 409);
    }
    if ((signedUntil(sub) ?? 0) <= Date.now()) {
      return failure(
        "missing_signature",
        "The customer's signature is no longer valid. They have to subscribe again.",
        409,
      );
    }
    return {
      set: {
        status: "trialing",
        trialConversionAttempts: 0,
        trialConversionLastError: null,
        trialEndsAt: new Date(),
      },
    };
  });
}

// ── A failed renewal ───────────────────────────────────────────────

/**
 * Charges a past due subscription now instead of at the next retry. Every try
 * without money counts and the fourth ends the subscription, so the wallet is
 * looked at first.
 */
export async function payNow(access: Access, id: string): Promise<Result> {
  const before = await findSubscription(access, id);
  if (!before) return notFound();
  if (before.status !== "past_due") return wrongStatus("No payment is overdue.");
  const chain = await askChain(before);
  if (!chain) return chainUnavailable();

  const token = getToken(before.networkKey as NetworkKey, before.tokenSymbol);
  const manager = chain.deployment.subscriptionManager;
  // Permit2 charges never fall back to another wallet.
  const viaPermit2 = token.signatureScheme === "permit2";
  let wallets: { balance: bigint; allowance: bigint }[];
  try {
    const client = createRelayerClient(chain.deployment);
    const backups = viaPermit2
      ? []
      : await client.readContract({
          address: manager,
          abi: SUBSCRIPTION_MANAGER_ABI,
          functionName: "getSubscriptionBackups",
          args: [BigInt(before.onChainId as string)],
        });
    const at = { address: chain.token, abi: ERC20_ABI } as const;
    wallets = await Promise.all(
      [chain.subscriber, ...backups].map(async (owner) => {
        const [balance, allowance] = await Promise.all([
          client.readContract({ ...at, functionName: "balanceOf", args: [owner] }),
          client.readContract({
            ...at,
            functionName: "allowance",
            args: [owner, viaPermit2 ? PERMIT2_ADDRESS : manager],
          }),
        ]);
        return { balance, allowance };
      }),
    );
  } catch (err) {
    console.error(`[subscriptions] wallet of ${id} not readable:`, safeMessage(err));
    return chainUnavailable();
  }
  const money = (amount: bigint) =>
    formatAmount(amount, { decimals: token.decimals, symbol: before.tokenSymbol });
  if (!wallets.some((w) => w.balance >= chain.amount && w.allowance >= chain.amount)) {
    const [{ balance }] = wallets;
    return balance < chain.amount
      ? failure(
          "insufficient_balance",
          `The wallet holds ${money(balance)} and the payment is ${money(chain.amount)}. Add money, or pay with another wallet.`,
          409,
        )
      : failure(
          "approval_required",
          "The wallet no longer allows this payment. Pay with a new signature instead.",
          409,
        );
  }
  return change(access, id, "subscription.payment_retried", (sub) => {
    if (sub.status !== "past_due") return wrongStatus("No payment is overdue.");
    return ending(sub) ?? beingCharged(sub) ?? { set: { lastChargeAttemptAt: null } };
  });
}
