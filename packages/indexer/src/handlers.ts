import { intervalToSeconds } from "@paylix/config/billing-intervals";
import { getToken, type NetworkKey } from "@paylix/config/networks";
import { createDb } from "@paylix/db/client";
import { isPublicCheckout } from "@paylix/db/public-checkout";
import {
  type CheckoutSession,
  checkoutSessions,
  coupons,
  type Customer,
  customers,
  paymentRequests,
  payments,
  products,
  type Subscription,
  subscriptions,
} from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { and, eq, isNull, ne, or, type SQL, sql } from "drizzle-orm";
import { toCents } from "./amounts";
import { recordAudit } from "./audit";
import { getAccess } from "./billing";
import { findRoute, readChainSubscription } from "./chain-subscription";
import { config } from "./config";
import { sendSubscriptionEmail } from "./emails/send-subscription-email";
import { sendTrialEmail } from "./emails/send-trial-email";
import type { ChainEvent } from "./events";
import { sendInvoiceEmail } from "./invoices/send-email";
import { takeLimits } from "./limits";
import {
  findRecordedPayment,
  isTheirSession,
  recordPaymentWithInvoice,
  taxShare,
  type Tx,
  upsertSessionCustomer,
} from "./record-payment";
import { type Expected, findSessionId, mismatch, subscriptionPrice } from "./session-match";

const db = createDb(config.databaseUrl);

/**
 * What became of an event. An event that is not `done` is kept in
 * `unmatched_events`; `final` means trying again cannot help and the operator
 * has to look.
 */
export type Outcome =
  | { done: true }
  | { done: false; reason: string; final?: boolean; organizationId?: string };

const DONE: Outcome = { done: true };

type Recorded = Awaited<ReturnType<typeof recordPaymentWithInvoice>>;
type Metadata = Record<string, string>;

/**
 * Applies one confirmed event. Safe to repeat: the listener reads the last
 * blocks again on every poll, two indexers may run, and kept events come back.
 * Webhooks and mails are written in the transaction of the change they report;
 * their senders deliver them afterwards.
 */
export function handleEvent(event: ChainEvent): Promise<Outcome> {
  switch (event.type) {
    case "PaymentReceived":
      return onPayment(event);
    case "SubscriptionCreated":
      return onSubscriptionCreated(event);
    case "SubscriptionPaymentReceived":
      return onSubscriptionCharged(event);
    case "SubscriptionPastDue":
      return onSubscriptionPastDue(event);
    case "SubscriptionCancelled":
      return onSubscriptionCancelled(event);
    case "SubscriptionWalletUpdated":
      return onWalletUpdated(event);
  }
}

async function onPayment(event: ChainEvent<"PaymentReceived">): Promise<Outcome> {
  const { args, networkKey, livemode } = event;
  if (await findRecordedPayment(db, event, event.logIndex)) return DONE;

  const sessionId = await findSessionId(db, args.customerId, args.merchant);
  if (!sessionId) return { done: false, reason: "No checkout belongs to this payment" };

  const result = await db.transaction(async (tx) => {
    // The lock makes a second payment of the same order wait for the first.
    const session = await lockSession(tx, sessionId);
    if (await findRecordedPayment(tx, event, event.logIndex, { sessionId })) return DONE;
    const wrong = sessionProblem(session, await expectedOf(tx, session), {
      ...args,
      networkKey,
      livemode,
      interval: null,
    });
    if (wrong) return wrong;
    const spent = await takeLimits(tx, session, args.payer);
    if (spent) return refusal(session, spent);

    const customer = await upsertSessionCustomer(tx, session, args.payer, livemode);
    const money = sessionMoney(session);
    const recorded = await recordPaymentWithInvoice(
      tx,
      customer,
      {
        productId: session.productId,
        organizationId: session.organizationId,
        amount: money.cents(args.amount),
        fee: money.cents(args.fee),
        ...onChain(event, args.payer, args.merchant),
        token: session.tokenSymbol!,
        quantity: session.quantity,
        taxCents: money.taxCents,
        taxRateBps: session.taxRateBps,
        taxLabel: session.taxLabel,
      },
      money.discountCents,
      session,
    );
    await completeSession(tx, session, recorded, customer.customerId);

    const metadata = session.metadata ?? {};
    await enqueueWebhook(tx, {
      organizationId: session.organizationId,
      livemode,
      event: "payment.confirmed",
      data: {
        paymentId: recorded.payment.id,
        checkoutId: session.id,
        productId: session.productId,
        customerId: customer.customerId,
        amount: recorded.payment.amount,
        fee: recorded.payment.fee,
        currency: recorded.payment.token,
        chain: networkKey,
        txHash: event.txHash,
        fromAddress: args.payer,
        toAddress: args.merchant,
        metadata,
      },
    });
    await enqueueInvoiceIssued(tx, recorded, customer.customerId, null, metadata);
    await mailInvoice(tx, recorded);
    return recorded;
  });
  if ("done" in result) return result;

  audit(result, "payment.confirmed", "payment", result.payment.id, event);
  return DONE;
}

async function onSubscriptionCreated(event: ChainEvent<"SubscriptionCreated">): Promise<Outcome> {
  const { args } = event;
  if (await findSubscription(db, event)) return DONE;

  const sessionId = await findSessionId(db, args.customerId, args.merchant);
  const trialId = await findTrialId(event, sessionId);
  if (!trialId && !sessionId) {
    return { done: false, reason: "No checkout belongs to this subscription" };
  }

  // Kept by an older version without its first charge. The chain still knows the
  // date; the charge was kept as an event of its own and brings the fee.
  let charge = args.charge;
  if (!charge) {
    const chain = await readChainSubscription(event.networkKey, event.contract, args.subscriptionId);
    charge = {
      amount: args.amount,
      fee: 0n,
      timestamp: BigInt(chain.nextChargeDate.getTime() / 1000) - args.interval,
      logIndex: null,
    };
  }
  const first = { ...event, args: { ...args, charge } };
  return trialId ? activateTrial(first, trialId, sessionId) : startSubscription(first, sessionId!);
}

type FirstEvent = Omit<ChainEvent<"SubscriptionCreated">, "args"> & {
  args: Required<ChainEvent<"SubscriptionCreated">["args"]>;
};

/** A subscription bought without a trial. */
async function startSubscription(event: FirstEvent, sessionId: string): Promise<Outcome> {
  const { args, networkKey, livemode } = event;
  const { charge } = args;

  const result = await db.transaction(async (tx) => {
    const session = await lockSession(tx, sessionId);
    if (await findSubscription(tx, event)) return DONE;
    const wrong = sessionProblem(session, await expectedOf(tx, session), {
      ...args,
      networkKey,
      livemode,
    });
    if (wrong) return wrong;
    const price = await priceOf(tx, session);
    const short = firstChargeProblem(charge.amount, price.first);
    if (short) return refusal(session, short);
    const spent = await takeLimits(tx, session, args.subscriber);
    if (spent) return refusal(session, spent);

    const customer = await upsertSessionCustomer(tx, session, args.subscriber, livemode);
    const replaced = session.replacesSubscriptionId
      ? await retireUnpaid(tx, session, eq(subscriptions.id, session.replacesSubscriptionId))
      : await retireUnpaid(tx, session, unpaidOf(session, session.productId, customer, args.subscriber));
    const money = sessionMoney(session);
    const fullTaxCents = money.cents(price.fullTax);
    const recorded = await recordPaymentWithInvoice(
      tx,
      customer,
      {
        productId: session.productId,
        organizationId: session.organizationId,
        amount: money.cents(charge.amount),
        fee: money.cents(charge.fee),
        ...onChain(event, args.subscriber, args.merchant),
        logIndex: charge.logIndex,
        token: session.tokenSymbol!,
        quantity: session.quantity,
        taxCents: money.taxCents,
        taxRateBps: session.taxRateBps,
        taxLabel: session.taxLabel,
      },
      money.discountCents,
    );

    const metadata = session.metadata ?? {};
    const [subscription] = await tx
      .insert(subscriptions)
      .values({
        productId: session.productId,
        organizationId: session.organizationId,
        customerId: customer.id,
        subscriberAddress: args.subscriber,
        status: "active",
        ...firstPeriod(args.interval, charge.timestamp),
        lastPaymentId: recorded.payment.id,
        onChainId: args.subscriptionId.toString(),
        contractAddress: event.contract.toLowerCase(),
        networkKey,
        tokenSymbol: session.tokenSymbol!,
        amount: args.amount,
        subtotalCents: money.cents(args.amount) - fullTaxCents,
        taxCents: fullTaxCents,
        taxRateBps: session.taxRateBps,
        taxLabel: session.taxLabel,
        metadata,
        appliedCouponId: session.appliedCouponId,
        quantity: session.quantity,
        replacesSubscriptionId: replaced,
        livemode,
      })
      .returning();
    await completeSession(tx, session, recorded, customer.customerId, subscription.id);
    await enqueueCreated(tx, event, subscription, recorded, customer.customerId, session.id);
    await enqueueInvoiceIssued(tx, recorded, customer.customerId, subscription.id, metadata);
    await mailInvoice(tx, recorded);
    await sendSubscriptionEmail(
      { kind: "subscription-created", subscriptionId: subscription.id },
      tx,
    );
    return { ...recorded, subscription };
  });
  if ("done" in result) return result;

  audit(result, "subscription.created", "subscription", result.subscription.id, event);
  return DONE;
}

/**
 * The first charge of a trial. The row is found by the id the buyer signed,
 * never by price: two plans can cost the same.
 */
async function activateTrial(
  event: FirstEvent,
  trialId: string,
  sessionId: string | null,
): Promise<Outcome> {
  const { args, networkKey, livemode } = event;
  const { charge } = args;

  const result = await db.transaction(async (tx) => {
    const [trial] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.id, trialId))
      .for("update");
    if (!trial || trial.onChainId) {
      return (await findSubscription(tx, event))
        ? DONE
        : {
            done: false as const,
            reason: "This trial was already converted by another transaction",
            final: true,
            organizationId: trial?.organizationId,
          };
    }
    const [session] = sessionId
      ? await tx.select().from(checkoutSessions).where(eq(checkoutSessions.id, sessionId))
      : [];

    const signed = trial.pendingPermitSignature;
    const expected: Expected | null = signed
      ? {
          livemode: trial.livemode,
          networkKey: trial.networkKey,
          tokenSymbol: trial.tokenSymbol,
          merchant: signed.intent.merchantId,
          amount: BigInt(signed.intent.amount),
          interval: BigInt(signed.intent.interval),
        }
      : session
        ? await expectedOf(tx, session)
        : null;
    const reason = !expected
      ? "The trial has no signed terms to compare with"
      : trial.contractAddress.toLowerCase() !== event.contract.toLowerCase()
        ? `Started on ${event.contract}, the trial belongs to ${trial.contractAddress}`
        : trial.subscriberAddress.toLowerCase() !== args.subscriber.toLowerCase()
          ? `Started by ${args.subscriber}, the trial belongs to ${trial.subscriberAddress}`
          : (mismatch(expected, { ...args, networkKey, livemode }) ??
            firstChargeProblem(
              charge.amount,
              args.amount - BigInt(signed?.intent.discountAmount ?? 0),
            ));
    if (reason) return refusal(trial, reason);

    const [customer] = await tx.select().from(customers).where(eq(customers.id, trial.customerId));
    if (!customer) throw new Error(`Customer ${trial.customerId} not found`);
    const cancelled = trial.status === "cancelled";
    const replaced = cancelled
      ? null
      : await retireUnpaid(
          tx,
          trial,
          and(
            unpaidOf(session, trial.productId, customer, args.subscriber),
            ne(subscriptions.id, trial.id),
          ),
        );

    const { decimals } = getToken(trial.networkKey as NetworkKey, trial.tokenSymbol);
    const fullCents = toCents(args.amount, decimals);
    const chargedCents = toCents(charge.amount, decimals);
    const tax = await subscriptionTax(tx, trial, session);
    const recorded = await recordPaymentWithInvoice(tx, customer, {
      productId: trial.productId,
      organizationId: trial.organizationId,
      amount: chargedCents,
      fee: toCents(charge.fee, decimals),
      ...onChain(event, args.subscriber, args.merchant),
      logIndex: charge.logIndex,
      token: trial.tokenSymbol,
      quantity: trial.quantity,
      ...tax,
      taxCents: taxShare(chargedCents, fullCents, tax.taxCents),
    });

    const [subscription] = await tx
      .update(subscriptions)
      .set({
        onChainId: args.subscriptionId.toString(),
        subscriberAddress: args.subscriber,
        intervalSeconds: Number(args.interval),
        amount: args.amount,
        ...tax,
        subtotalCents: fullCents - tax.taxCents,
        lastPaymentId: recorded.payment.id,
        pendingPermitSignature: null,
        trialConversionLastError: null,
        ...(cancelled
          ? // The buyer cancelled while the charge was on its way. It stays
            // cancelled, and the keeper ends it on the chain too.
            { cancelRequestedAt: new Date() }
          : {
              status: "active" as const,
              ...firstPeriod(args.interval, charge.timestamp),
              trialConvertedEmailSentAt: new Date(),
              replacesSubscriptionId: trial.replacesSubscriptionId ?? replaced,
            }),
      })
      .where(eq(subscriptions.id, trial.id))
      .returning();

    const metadata = subscription.metadata ?? {};
    if (!cancelled) {
      await enqueueWebhook(tx, {
        organizationId: trial.organizationId,
        livemode,
        event: "subscription.trial_converted",
        data: {
          subscriptionId: trial.id,
          onChainId: subscription.onChainId,
          customerId: customer.customerId,
          subscriberAddress: args.subscriber,
          merchantAddress: args.merchant,
          txHash: event.txHash,
          metadata,
        },
      });
      await enqueueCreated(tx, event, subscription, recorded, customer.customerId, sessionId);
      await sendTrialEmail(
        { kind: "trial-converted", subscriptionId: trial.id, paymentId: recorded.payment.id },
        tx,
      );
    }
    await enqueueInvoiceIssued(tx, recorded, customer.customerId, trial.id, metadata);
    await mailInvoice(tx, recorded);
    return { ...recorded, subscription, cancelled };
  });
  if ("done" in result) return result;

  audit(result, "subscription.trial_converted", "subscription", trialId, event);
  if (result.cancelled) {
    console.error(
      `[Handler] Trial ${trialId} was cancelled while its first charge was on the way; ` +
        `the charge is recorded and the subscription will be cancelled on chain.`,
    );
  }
  return DONE;
}

async function onSubscriptionCharged(
  event: ChainEvent<"SubscriptionPaymentReceived">,
): Promise<Outcome> {
  const { args, livemode } = event;
  const known = await findSubscription(db, event);
  if (!known) return noSubscription(event);
  if (await alreadyCharged(db, event, known)) return DONE;

  const chain = await readChainSubscription(event.networkKey, event.contract, args.subscriptionId);

  const result = await db.transaction(async (tx) => {
    const [subscription] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.id, known.id))
      .for("update");
    if (await alreadyCharged(tx, event, subscription)) return null;
    const [customer] = await tx
      .select()
      .from(customers)
      .where(eq(customers.id, subscription.customerId));
    if (!customer) throw new Error(`Customer ${subscription.customerId} not found`);

    const { decimals } = getToken(subscription.networkKey as NetworkKey, subscription.tokenSymbol);
    const amountCents = toCents(args.amount, decimals);
    const tax = await subscriptionTax(tx, subscription);
    const recorded = await recordPaymentWithInvoice(tx, customer, {
      productId: subscription.productId,
      organizationId: subscription.organizationId,
      amount: amountCents,
      fee: toCents(args.fee, decimals),
      ...onChain(event, args.subscriber, args.merchant),
      token: subscription.tokenSymbol,
      quantity: subscription.quantity,
      ...tax,
      taxCents: taxShare(amountCents, toCents(chain.amount, decimals), tax.taxCents),
    });

    // The chain says when the next charge is possible. A contract that lags
    // whole periods behind would allow it at once; missed periods are waived,
    // so the next one is a full interval after this charge.
    const chargedAt = Number(args.timestamp) * 1000;
    const intervalMs = Number(chain.interval) * 1000;
    const chainNext =
      chain.nextChargeDate.getTime() > chargedAt
        ? chain.nextChargeDate.getTime()
        : chargedAt + intervalMs;
    // A pause or a free period moves our date and not the chain's. The customer
    // paid for a full interval from that later date on.
    // Unless our date holds this charge already, because it was taken from the
    // chain before the charge was read. A date that was due when the charge was
    // made does not hold it; an hour allows for clocks that differ.
    const own = subscription.nextChargeDate?.getTime() ?? 0;
    const isCounted =
      own >= chain.nextChargeDate.getTime() && own - chargedAt > 60 * 60 * 1000;
    const ownNext = isCounted ? own : own + intervalMs;
    // A charge read late, after others have followed: the chain's date is more
    // than one interval away from it. It is written down and changes nothing
    // else, or the newer ones would be undone or counted twice.
    const overtaken = chain.nextChargeDate.getTime() > chargedAt + intervalMs;
    const nextCharge = overtaken
      ? subscription.nextChargeDate
      : new Date(Math.max(chainNext, ownNext));

    const { status } = subscription;
    const recovered = !overtaken && status === "past_due" && chain.status === "active";
    // Another charge may be on its way; its note and its lease stay.
    const sentHash = subscription.lastChargeTxHash?.toLowerCase();
    const isTheSentOne = !sentHash || sentHash === event.txHash.toLowerCase();
    if (!overtaken && nextCharge) {
      await tx
        .update(subscriptions)
        .set({
          lastPaymentId: recorded.payment.id,
          amount: chain.amount,
          chargeFailureCount: 0,
          lastChargeError: null,
          ...(isTheSentOne
            ? { lastChargeTxHash: null, chargeLeaseUntil: null, lastChargeAttemptAt: null }
            : {}),
          ...(status === "cancelled"
            ? {}
            : {
                currentPeriodStart: new Date(nextCharge.getTime() - intervalMs),
                currentPeriodEnd: nextCharge,
                nextChargeDate: nextCharge,
              }),
          // Paused and cancelled stay what they are: the money is recorded, but
          // it does not undo what the customer or the merchant asked for.
          ...(recovered ? { status: "active" as const } : {}),
          ...(recovered || status === "active" ? { pastDueSince: null } : {}),
        })
        .where(eq(subscriptions.id, subscription.id));
    } else if (sentHash && isTheSentOne) {
      await tx
        .update(subscriptions)
        .set({ lastChargeTxHash: null, chargeLeaseUntil: null, lastChargeAttemptAt: null })
        .where(eq(subscriptions.id, subscription.id));
    }

    const metadata = subscription.metadata ?? {};
    const about = {
      subscriptionId: subscription.id,
      onChainId: subscription.onChainId,
      customerId: customer.customerId,
    };
    await enqueueWebhook(tx, {
      organizationId: subscription.organizationId,
      livemode,
      event: "subscription.charged",
      data: {
        ...about,
        paymentId: recorded.payment.id,
        amount: recorded.payment.amount,
        fee: recorded.payment.fee,
        txHash: event.txHash,
        nextChargeDate: status === "cancelled" ? null : (nextCharge?.toISOString() ?? null),
        metadata,
      },
    });
    if (recovered) {
      await enqueueWebhook(tx, {
        organizationId: subscription.organizationId,
        livemode,
        event: "subscription.reactivated",
        data: {
          ...about,
          status: "active",
          nextChargeDate: nextCharge?.toISOString() ?? null,
          metadata,
        },
      });
    }
    await enqueueInvoiceIssued(tx, recorded, customer.customerId, subscription.id, metadata);
    await mailInvoice(tx, recorded);
    await sendSubscriptionEmail(
      {
        kind: "payment-receipt",
        subscriptionId: subscription.id,
        paymentId: recorded.payment.id,
      },
      tx,
    );
    return recorded;
  });
  if (!result) return DONE;

  audit(result, "subscription.renewed", "subscription", known.id, event);
  return DONE;
}

async function onSubscriptionPastDue(event: ChainEvent<"SubscriptionPastDue">): Promise<Outcome> {
  const known = await findSubscription(db, event);
  if (!known) return noSubscription(event);
  if (known.status !== "active") return DONE;

  // The event may be old news: it is read more than once, and the customer may
  // have paid since.
  const chain = await readChainSubscription(
    event.networkKey,
    event.contract,
    event.args.subscriptionId,
  );
  if (chain.status !== "past_due") return DONE;
  // Newer contracts say so of a held subscription too, which owes nothing while
  // our next charge is still ahead.
  if ((known.nextChargeDate?.getTime() ?? 0) > Date.now()) {
    const route = findRoute(event.networkKey, event.contract);
    const access = route && (await getAccess(route));
    // Not readable right now: the event is read again.
    if (access === null) throw new Error(`The contract ${event.contract} does not answer`);
    if (access && !access.isOld) return DONE;
  }

  await db.transaction(async (tx) => {
    // The keeper does the same after its own charge. Whoever changes the row
    // tells the merchant and the customer.
    const [row] = await tx
      .update(subscriptions)
      .set({
        status: "past_due",
        pastDueSince: sql`coalesce(${subscriptions.pastDueSince}, now())`,
      })
      .where(and(eq(subscriptions.id, known.id), eq(subscriptions.status, "active")))
      .returning();
    if (!row) return;
    await enqueueWebhook(tx, {
      organizationId: row.organizationId,
      livemode: row.livemode,
      event: "subscription.past_due",
      data: { ...(await about(tx, row)), status: "past_due", reason: "insufficient_funds" },
    });
    await sendSubscriptionEmail({ kind: "past-due-reminder", subscriptionId: row.id }, tx);
  });
  return DONE;
}

async function onSubscriptionCancelled(
  event: ChainEvent<"SubscriptionCancelled">,
): Promise<Outcome> {
  const known = await findSubscription(db, event);
  if (!known) return noSubscription(event);

  const changed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(subscriptions)
      .set({
        status: "cancelled",
        cancelledAt: new Date(),
        cancelAtPeriodEnd: false,
        nextChargeDate: null,
      })
      .where(and(eq(subscriptions.id, known.id), ne(subscriptions.status, "cancelled")))
      .returning();
    if (!row) return null;
    const [successor] = await tx
      .select({ id: subscriptions.id })
      .from(subscriptions)
      .where(eq(subscriptions.replacesSubscriptionId, row.id))
      .limit(1);
    await enqueueWebhook(tx, {
      organizationId: row.organizationId,
      livemode: row.livemode,
      event: "subscription.cancelled",
      data: {
        ...(await about(tx, row)),
        status: "cancelled",
        reason: successor ? "replaced" : "cancelled_on_chain",
        currentPeriodEnd: row.currentPeriodEnd?.toISOString() ?? null,
      },
    });
    // Who moved to another plan has not cancelled anything.
    if (!successor) {
      await sendSubscriptionEmail({ kind: "subscription-cancelled", subscriptionId: row.id }, tx);
    }
    return row;
  });
  if (changed) {
    void recordAudit({
      organizationId: changed.organizationId,
      action: "subscription.cancelled_onchain",
      resourceType: "subscription",
      resourceId: changed.id,
      details: { txHash: event.txHash },
      livemode: changed.livemode,
    });
  }
  return DONE;
}

async function onWalletUpdated(
  event: ChainEvent<"SubscriptionWalletUpdated">,
): Promise<Outcome> {
  const known = await findSubscription(db, event);
  if (!known) return noSubscription(event);
  // Two moves can be read out of order; the chain knows the last one.
  const chain = await readChainSubscription(
    event.networkKey,
    event.contract,
    event.args.subscriptionId,
  );
  await db
    .update(subscriptions)
    .set({ subscriberAddress: chain.subscriber })
    .where(eq(subscriptions.id, known.id));
  return DONE;
}

// ── Lookups ────────────────────────────────────────────────────────

type Reader = Pick<typeof db, "select">;

function noSubscription(event: { args: { subscriptionId: bigint } }): Outcome {
  return {
    done: false,
    reason: `No subscription has the on-chain id ${event.args.subscriptionId}`,
  };
}

async function findSubscription(
  tx: Reader,
  event: { networkKey: string; contract: string; args: { subscriptionId: bigint } },
): Promise<Subscription | undefined> {
  const [row] = await tx
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.networkKey, event.networkKey),
        eq(subscriptions.contractAddress, event.contract.toLowerCase()),
        eq(subscriptions.onChainId, event.args.subscriptionId.toString()),
      ),
    )
    .limit(1);
  return row;
}

/** The trial this first charge belongs to, by the id inside the buyer's signature. */
async function findTrialId(
  event: ChainEvent<"SubscriptionCreated">,
  sessionId: string | null,
): Promise<string | null> {
  const [signed] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        sql`lower(${subscriptions.subscriberAddress}) = lower(${event.args.subscriber})`,
        sql`lower(${subscriptions.pendingPermitSignature}->'intent'->>'customerIdBytes') = lower(${event.args.customerId})`,
        isNull(subscriptions.onChainId),
      ),
    )
    .limit(1);
  if (signed) return signed.id;
  if (!sessionId) return null;
  // A cancelled trial has no signature left; its checkout still points at it.
  const [linked] = await db
    .select({ id: subscriptions.id })
    .from(checkoutSessions)
    .innerJoin(subscriptions, eq(subscriptions.id, checkoutSessions.subscriptionId))
    .where(and(eq(checkoutSessions.id, sessionId), isNull(subscriptions.onChainId)))
    .limit(1);
  return linked?.id ?? null;
}

async function lockSession(tx: Tx, id: string): Promise<CheckoutSession> {
  const [session] = await tx
    .select()
    .from(checkoutSessions)
    .where(eq(checkoutSessions.id, id))
    .for("update");
  if (!session) throw new Error(`Checkout session ${id} is gone`);
  return session;
}

async function priceOf(tx: Tx, session: CheckoutSession) {
  const [coupon] = session.appliedCouponId
    ? await tx
        .select({ duration: coupons.duration })
        .from(coupons)
        .where(eq(coupons.id, session.appliedCouponId))
    : [];
  return subscriptionPrice(session, coupon?.duration);
}

async function expectedOf(tx: Tx, session: CheckoutSession): Promise<Expected> {
  const [product] = await tx
    .select({ billingInterval: products.billingInterval })
    .from(products)
    .where(eq(products.id, session.productId));
  return {
    livemode: session.livemode,
    networkKey: session.networkKey,
    tokenSymbol: session.tokenSymbol,
    merchant: session.merchantWallet,
    amount:
      session.type === "subscription" ? (await priceOf(tx, session)).full : session.amount,
    interval:
      session.type === "subscription"
        ? BigInt(intervalToSeconds(product?.billingInterval))
        : null,
  };
}

function sessionProblem(
  session: CheckoutSession,
  expected: Expected,
  paid: Parameters<typeof mismatch>[1],
): Exclude<Outcome, { done: true }> | null {
  const reason =
    mismatch(expected, paid) ??
    (session.status === "completed" ? "This order was already paid" : null);
  return reason ? refusal(session, reason) : null;
}

/** Kept for the operator: trying again cannot help. */
function refusal(of: { organizationId: string }, reason: string) {
  return { done: false as const, reason, final: true, organizationId: of.organizationId };
}

/** The agreed price says nothing about what the contract really took. */
function firstChargeProblem(charged: bigint, due: bigint): string | null {
  return charged === due ? null : `The first charge was ${charged} base units, ${due} were due`;
}

/**
 * A charge that is already recorded. Its fee may be missing: older versions
 * wrote the first charge of a subscription without one.
 */
async function alreadyCharged(
  tx: Pick<typeof db, "select" | "update">,
  event: ChainEvent<"SubscriptionPaymentReceived">,
  subscription: Subscription,
): Promise<boolean> {
  const { customerId } = subscription;
  const row = await findRecordedPayment(tx, event, event.logIndex, { customerId });
  if (!row) return false;
  if (row.fee === 0 && event.args.fee > 0n && row.logIndex === null) {
    const { decimals } = getToken(subscription.networkKey as NetworkKey, subscription.tokenSymbol);
    await tx
      .update(payments)
      .set({ fee: toCents(event.args.fee, decimals) })
      .where(eq(payments.id, row.id));
  }
  return true;
}

// ── Pieces of a payment ────────────────────────────────────────────

function sessionMoney(session: CheckoutSession) {
  const { decimals } = getToken(session.networkKey as NetworkKey, session.tokenSymbol!);
  const cents = (amount: bigint) => toCents(amount, decimals);
  return {
    cents,
    taxCents: cents(session.taxAmount ?? 0n),
    discountCents: cents(session.discountAmount ?? 0n),
  };
}

function onChain(event: ChainEvent, from: string, to: string) {
  return {
    txHash: event.txHash,
    logIndex: event.logIndex,
    chain: event.networkKey,
    blockNumber: event.blockNumber === null ? null : Number(event.blockNumber),
    fromAddress: from,
    toAddress: to,
    livemode: event.livemode,
  };
}

function firstPeriod(interval: bigint, startedAt: bigint) {
  const start = new Date(Number(startedAt) * 1000);
  const end = new Date(Number(startedAt + interval) * 1000);
  return {
    currentPeriodStart: start,
    currentPeriodEnd: end,
    nextChargeDate: end,
    intervalSeconds: Number(interval),
  };
}

/** The tax in a full charge. Subscriptions from before it was stored have it on their checkout. */
async function subscriptionTax(tx: Tx, row: Subscription, known?: CheckoutSession) {
  const { taxCents, taxRateBps, taxLabel } = row;
  if (row.subtotalCents !== null) return { taxCents, taxRateBps, taxLabel };
  const [session] = known
    ? [known]
    : await tx.select().from(checkoutSessions).where(eq(checkoutSessions.subscriptionId, row.id));
  if (!session) return { taxCents, taxRateBps, taxLabel };
  const { decimals } = getToken(row.networkKey as NetworkKey, row.tokenSymbol);
  return {
    taxCents: toCents(session.taxAmount ?? 0n, decimals),
    taxRateBps: session.taxRateBps,
    taxLabel: session.taxLabel,
  };
}

/**
 * A customer whose renewal or trial conversion failed may buy the same product
 * again. The old subscription must then end, or both are charged once the
 * wallet is refilled. Where anybody could have named the customer, the wallet
 * that paid for the old one shows whose it is. The merchant's own checkout goes
 * by the customer: one wallet may pay for several.
 */
const unpaidOf = (
  session: CheckoutSession | undefined,
  productId: string,
  customer: Customer,
  wallet: string,
) =>
  and(
    eq(subscriptions.productId, productId),
    or(
      and(
        sql`lower(${subscriptions.subscriberAddress}) = lower(${wallet})`,
        session && isPublicCheckout(session)
          ? undefined
          : eq(subscriptions.customerId, customer.id),
      ),
      isTheirSession(session, customer, wallet)
        ? eq(subscriptions.customerId, customer.id)
        : undefined,
    ),
  );

/**
 * Ends what `which` names of the same team and mode, if it is unpaid. Answers
 * the subscription that the new one takes the place of.
 */
async function retireUnpaid(
  tx: Tx,
  { organizationId, livemode }: { organizationId: string; livemode: boolean },
  which: SQL | undefined,
): Promise<string | null> {
  const same = and(
    which,
    eq(subscriptions.organizationId, organizationId),
    eq(subscriptions.livemode, livemode),
  );
  // Never reached the chain, so it ends here. One whose transaction is under
  // way is left alone: its own event decides.
  const [trial] = await tx
    .update(subscriptions)
    .set({ status: "cancelled", cancelledAt: new Date(), pendingPermitSignature: null })
    .where(
      and(
        same,
        eq(subscriptions.status, "trial_conversion_failed"),
        isNull(subscriptions.trialConversionSubmittedAt),
        isNull(subscriptions.onChainId),
      ),
    )
    .returning({ id: subscriptions.id });
  const [old] = await tx
    .update(subscriptions)
    .set({
      cancelRequestedAt: new Date(),
      // The relay kept the keeper away until this payment landed. A charge that
      // was sent keeps its lease.
      chargeLeaseUntil: sql`case when ${subscriptions.lastChargeTxHash} is null then null else ${subscriptions.chargeLeaseUntil} end`,
    })
    .where(and(same, eq(subscriptions.status, "past_due")))
    .returning({ id: subscriptions.id });
  return old?.id ?? trial?.id ?? null;
}

async function completeSession(
  tx: Tx,
  session: CheckoutSession,
  { payment }: Recorded,
  customerId: string,
  subscriptionId?: string,
): Promise<void> {
  await tx
    .update(checkoutSessions)
    .set({ status: "completed", completedAt: new Date(), paymentId: payment.id, subscriptionId })
    .where(eq(checkoutSessions.id, session.id));
  if (!session.paymentRequestId) return;

  // Money for a bill that is already settled is still a payment; the bill
  // keeps the first one.
  const [settled] = await tx
    .update(paymentRequests)
    .set({
      status: "paid",
      paymentId: payment.id,
      checkoutSessionId: session.id,
      // Whoever erases this customer must find the bill.
      customerId: sql`coalesce(${paymentRequests.customerId}, ${payment.customerId})`,
      paidAt: new Date(),
    })
    .where(
      and(eq(paymentRequests.id, session.paymentRequestId), eq(paymentRequests.status, "open")),
    )
    .returning({ id: paymentRequests.id });
  if (!settled) return;
  await enqueueWebhook(tx, {
    organizationId: session.organizationId,
    livemode: session.livemode,
    event: "payment_request.paid",
    data: {
      paymentRequestId: settled.id,
      paymentId: payment.id,
      checkoutId: session.id,
      customerId,
      amount: payment.amount,
      currency: payment.token,
      chain: payment.chain,
      txHash: payment.txHash,
    },
  });
}

// ── Telling people ─────────────────────────────────────────────────

/** The fields every subscription event carries. */
async function about(tx: Reader, row: Subscription) {
  const [customer] = await tx
    .select({ customerId: customers.customerId })
    .from(customers)
    .where(eq(customers.id, row.customerId));
  return {
    subscriptionId: row.id,
    onChainId: row.onChainId,
    customerId: customer?.customerId ?? null,
    metadata: row.metadata ?? {},
  };
}

function enqueueCreated(
  tx: Tx,
  event: FirstEvent,
  subscription: Subscription,
  { payment }: Recorded,
  customerId: string,
  checkoutId: string | null,
) {
  return enqueueWebhook(tx, {
    organizationId: subscription.organizationId,
    livemode: subscription.livemode,
    event: "subscription.created",
    data: {
      subscriptionId: subscription.id,
      onChainId: subscription.onChainId,
      checkoutId,
      productId: subscription.productId,
      customerId,
      amount: payment.amount,
      currency: payment.token,
      chain: event.networkKey,
      interval: Number(event.args.interval),
      subscriberAddress: event.args.subscriber,
      merchantAddress: event.args.merchant,
      txHash: event.txHash,
      gift: false,
      expiresAt: null,
      metadata: subscription.metadata ?? {},
    },
  });
}

function enqueueInvoiceIssued(
  tx: Tx,
  { invoice, payment }: Recorded,
  customerId: string,
  subscriptionId: string | null,
  metadata: Metadata,
) {
  return enqueueWebhook(tx, {
    organizationId: invoice.organizationId,
    livemode: invoice.livemode,
    event: "invoice.issued",
    data: {
      invoiceId: invoice.id,
      number: invoice.number,
      paymentId: payment.id,
      subscriptionId,
      customerId,
      totalCents: invoice.totalCents,
      currency: invoice.currency,
      hostedUrl: `${config.publicAppUrl.replace(/\/+$/, "")}/i/${invoice.hostedToken}`,
      metadata,
    },
  });
}

function audit(
  { payment }: Recorded,
  action: string,
  resourceType: string,
  resourceId: string,
  event: ChainEvent,
) {
  void recordAudit({
    organizationId: payment.organizationId,
    action,
    resourceType,
    resourceId,
    details: { paymentId: payment.id, amount: payment.amount, txHash: event.txHash },
    livemode: payment.livemode,
  });
}

async function mailInvoice(tx: Tx, { invoice, emailable }: Recorded): Promise<void> {
  if (!emailable) return;
  await sendInvoiceEmail(
    {
      invoiceId: invoice.id,
      organizationId: invoice.organizationId,
      livemode: invoice.livemode,
    },
    tx,
  );
}
