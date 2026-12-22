import { createDb } from "@paylix/db/client";
import {
  payments,
  subscriptions,
  checkoutSessions,
  customers,
  unmatchedEvents,
} from "@paylix/db/schema";
import { eq, and, or, asc, desc, lt, sql, isNull } from "drizzle-orm";
import type { Log } from "viem";
import { NETWORKS, getToken } from "@paylix/config/networks";
import type { NetworkKey } from "@paylix/config/networks";
import { config } from "./config";
import { dispatchWebhooks } from "./webhook-dispatch";
import { recordPaymentWithInvoice, upsertSessionCustomer } from "./record-payment";
import { sendInvoiceEmail } from "./invoices/send-email";
import { sendSubscriptionEmail } from "./emails/send-subscription-email";
import { recordAudit } from "./audit";
import { summarizeRetryPass, shouldWarn } from "./unmatched-metrics";
import { toCents } from "./amounts";
import { findSessionByCustomerId } from "./session-match";

export interface HandlerContext {
  livemode: boolean;
  networkKey: string;
  /** The PaymentVault address that emitted this event. */
  paymentVault: `0x${string}`;
  /** The SubscriptionManager address that emitted this event. */
  subscriptionManager: `0x${string}`;
}

function subscriptionManagerAddressFromCtx(ctx: HandlerContext): string {
  return ctx.subscriptionManager.toLowerCase();
}

/**
 * Reverse-lookup: given a network and a token address, find the symbol.
 * Used when populating new session/subscription rows from PaymentReceived
 * events that only carry the token's 0x address.
 */
function symbolForTokenAddress(
  networkKey: NetworkKey,
  address: `0x${string}`,
): string {
  const network = NETWORKS[networkKey];
  const lower = address.toLowerCase();
  for (const [symbol, token] of Object.entries(network.tokens)) {
    const resolved = (
      token.address ?? process.env[(token as { addressEnvVar?: string }).addressEnvVar ?? ""] ?? ""
    ).toLowerCase();
    if (resolved === lower) return symbol;
  }
  throw new Error(
    `Token address ${address} is not registered on ${networkKey}`,
  );
}

/**
 * Retried rows are left in place while their handler runs (see
 * retryUnmatchedEvents). This map lets a handler that re-records the same event
 * flag the in-flight replay instead of inserting a duplicate row.
 */
const replayInFlight = new Map<string, { rerecorded: boolean }>();

function unmatchedKey(
  eventType: string,
  txHash: string,
  logIndex: number | null,
): string {
  return `${eventType}:${txHash}:${logIndex ?? "null"}`;
}

/**
 * Retains an event we could not process so the retry sweep can replay it.
 * Returns false only when the event could NOT be retained — the caller must
 * then treat the event as unprocessed (e.g. leave the listener cursor behind
 * it), because otherwise the payment is lost.
 */
async function recordUnmatched(
  eventType: string,
  log: Log,
  payload: Record<string, unknown>,
  ctx: HandlerContext,
): Promise<boolean> {
  if (!log.transactionHash) return false;
  const logIndex = typeof log.logIndex === "number" ? log.logIndex : null;
  const key = unmatchedKey(eventType, log.transactionHash, logIndex);

  const inFlight = replayInFlight.get(key);
  if (inFlight) {
    // This IS the retained row being replayed — it is still in the table, so
    // re-inserting would duplicate it. Tell the retry pass to keep it.
    inFlight.rerecorded = true;
    return true;
  }

  try {
    // Dedup on (tx_hash, log_index, event_type) so a replayed log doesn't add a
    // row on every pass. The pre-check keeps the log line meaningful; the
    // onConflictDoNothing below is the real guard (unique index
    // unmatched_events_dedup_idx) and covers the concurrent case.
    const [existing] = await db
      .select({ id: unmatchedEvents.id })
      .from(unmatchedEvents)
      .where(
        and(
          eq(unmatchedEvents.eventType, eventType),
          eq(unmatchedEvents.txHash, log.transactionHash),
          logIndex === null
            ? isNull(unmatchedEvents.logIndex)
            : eq(unmatchedEvents.logIndex, logIndex),
        ),
      )
      .limit(1);
    if (existing) {
      console.warn(
        `[Handler] Unmatched ${eventType} event tx=${log.transactionHash} already retained, not duplicating`
      );
      return true;
    }

    await db
      .insert(unmatchedEvents)
      .values({
        eventType,
        txHash: log.transactionHash,
        blockNumber: log.blockNumber ? Number(log.blockNumber) : null,
        logIndex,
        payload: { ...payload, _ctx: ctx },
        livemode: ctx.livemode,
      })
      .onConflictDoNothing();
    console.warn(
      `[Handler] Recorded unmatched ${eventType} event tx=${log.transactionHash} for retry`
    );
    return true;
  } catch (err) {
    console.error("[Handler] Failed to record unmatched event:", err);
    return false;
  }
}

/**
 * Listener entry point: retain a log whose handler threw so the retry sweep
 * can replay it. Returns false when retention failed, in which case the caller
 * must not advance its cursor past the log.
 */
export async function retainFailedEvent(
  eventType: string,
  log: Log,
  args: Record<string, unknown>,
  ctx: HandlerContext,
): Promise<boolean> {
  return recordUnmatched(eventType, log, serializeArgs(args), ctx);
}

function serializeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    out[k] = typeof v === "bigint" ? v.toString() : v;
  }
  return out;
}

const db = createDb(config.databaseUrl);

export async function handlePaymentReceived(log: Log, args: {
  payer: `0x${string}`;
  merchant: `0x${string}`;
  token: `0x${string}`;
  amount: bigint;
  fee: bigint;
  productId: `0x${string}`;
  customerId: `0x${string}`;
  timestamp: bigint;
}, ctx: HandlerContext) {
  console.log("[Handler] PaymentReceived:", {
    txHash: log.transactionHash,
    payer: args.payer,
    merchant: args.merchant,
    amount: args.amount.toString(),
    blockNumber: log.blockNumber?.toString(),
  });

  if (!log.transactionHash) {
    console.log("[Handler] No transaction hash, skipping");
    return;
  }

  // Idempotency: skip if we already have a payment for this (chain, tx hash).
  // The predicate mirrors the payments_chain_tx_no_log_idx unique index — checking
  // txHash alone would skip a legitimate same-hash payment on another chain.
  const [existingPayment] = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.txHash, log.transactionHash),
        eq(payments.chain, ctx.networkKey),
      ),
    )
    .limit(1);
  if (existingPayment) {
    console.log(
      `[Handler] Payment for tx ${log.transactionHash} on ${ctx.networkKey} already exists, skipping`
    );
    return;
  }

  // Convert on-chain amount back to cents using registry decimals (see toCents:
  // the result must be an integer, the columns are `integer`).
  const paymentToken = getToken(ctx.networkKey as NetworkKey, symbolForTokenAddress(ctx.networkKey as NetworkKey, args.token));
  const amountCents = toCents(args.amount, paymentToken.decimals);

  // Match by reversing the customerId hash: the checkout-client encodes
  // keccak256(stringToBytes(session.id)) as the on-chain customerId to avoid
  // collisions on (merchant, amount). Page through this merchant's open
  // sessions, newest first, rather than truncating at one page.
  const session = await findSessionByCustomerId({
    targetCustomerId: args.customerId,
    label: `PaymentReceived merchant=${args.merchant}`,
    fetchPage: (limit, offset) =>
      db
        .select()
        .from(checkoutSessions)
        .where(
          and(
            sql`lower(${checkoutSessions.merchantWallet}) = lower(${args.merchant})`,
            or(
              eq(checkoutSessions.status, "viewed"),
              eq(checkoutSessions.status, "active")
            )
          )
        )
        .orderBy(desc(checkoutSessions.createdAt))
        .limit(limit)
        .offset(offset),
  });

  if (!session) {
    console.log(
      `[Handler] No matching checkout session for merchant=${args.merchant} customerId=${args.customerId}`
    );
    await recordUnmatched("PaymentReceived", log, serializeArgs(args), ctx);
    return;
  }

  console.log(`[Handler] Matched checkout session ${session.id}`);

  // Perform all writes atomically. A crash mid-handler must not leave
  // partial state (half-upserted customer, orphaned payment, unlinked
  // checkout session). Webhook dispatch stays OUTSIDE the transaction.
  const result = await db.transaction(async (tx) => {
    const customer = await upsertSessionCustomer(tx, session, args.payer, ctx.livemode);

    // `chain` MUST be the value the idempotency pre-check above queried with.
    const { payment, invoice, emailable } = await recordPaymentWithInvoice(tx, customer, {
      productId: session.productId,
      organizationId: session.organizationId,
      amount: amountCents,
      fee: toCents(args.fee, paymentToken.decimals),
      txHash: log.transactionHash,
      chain: ctx.networkKey,
      token: session.tokenSymbol ?? symbolForTokenAddress(ctx.networkKey as NetworkKey, args.token),
      fromAddress: args.payer,
      toAddress: args.merchant,
      blockNumber: log.blockNumber ? Number(log.blockNumber) : null,
      quantity: session.quantity ?? 1,
      taxCents: session.taxAmount ? toCents(session.taxAmount, paymentToken.decimals) : 0,
      taxRateBps: session.taxRateBps ?? null,
      taxLabel: session.taxLabel ?? null,
      subtotalCents: session.subtotalAmount
        ? toCents(session.subtotalAmount, paymentToken.decimals)
        : null,
      livemode: ctx.livemode,
    });

    // Update checkout session to completed
    await tx
      .update(checkoutSessions)
      .set({
        status: "completed",
        completedAt: new Date(),
        paymentId: payment.id,
      })
      .where(eq(checkoutSessions.id, session.id));

    console.log(`[Handler] Checkout session ${session.id} marked completed`);

    return { customer, payment, invoice, emailable };
  });

  // Dispatch webhook AFTER the tx commits — webhook HTTP calls can be slow
  // and must not hold a DB transaction open.
  //
  // A throw here must not escape: the payment is already committed, so a retry
  // of this handler short-circuits on the idempotency pre-check and the event
  // would be dropped with the webhook never dispatched and no delivery row.
  // Log instead; dispatchWebhooks persists its own per-delivery retry state.
  await dispatchWebhooks(session.organizationId, "payment.confirmed", {
    paymentId: result.payment.id,
    checkoutId: session.id,
    productId: session.productId,
    customerId: result.customer.customerId,
    amount: result.payment.amount,
    fee: result.payment.fee,
    currency: result.payment.token,
    chain: result.payment.chain,
    txHash: log.transactionHash,
    fromAddress: args.payer,
    toAddress: args.merchant,
    metadata: session.metadata ?? {},
  }, ctx.livemode).catch((err) =>
    console.error("[Handler] payment.confirmed webhook dispatch failed:", err),
  );
  void recordAudit({
    organizationId: session.organizationId,
    action: "payment.confirmed",
    resourceType: "payment",
    resourceId: result.payment.id,
    details: { txHash: log.transactionHash, amount: amountCents },
  }).catch(() => {});
  await dispatchWebhooks(session.organizationId, "invoice.issued", {
    invoiceId: result.invoice.id,
    number: result.invoice.number,
    paymentId: result.payment.id,
    customerId: result.customer.customerId,
    totalCents: result.invoice.totalCents,
    currency: result.invoice.currency,
    hostedUrl: `/i/${result.invoice.hostedToken}`,
  }, ctx.livemode).catch((err) =>
    console.error("[Handler] invoice.issued webhook dispatch failed:", err),
  );
  if (result.emailable) {
    await sendInvoiceEmail({
      invoiceId: result.invoice.id,
      organizationId: session.organizationId,
      livemode: ctx.livemode,
    }).catch((err) => {
      console.error("[Handler] sendInvoiceEmail failed:", err);
    });
  }
}

export async function handleSubscriptionCreated(log: Log, args: {
  subscriptionId: bigint;
  subscriber: `0x${string}`;
  merchant: `0x${string}`;
  token: `0x${string}`;
  amount: bigint;
  interval: bigint;
  productId: `0x${string}`;
  customerId: `0x${string}`;
}, ctx: HandlerContext) {
  console.log("[Handler] SubscriptionCreated:", {
    txHash: log.transactionHash,
    subscriptionId: args.subscriptionId.toString(),
    subscriber: args.subscriber,
    merchant: args.merchant,
    amount: args.amount.toString(),
    interval: args.interval.toString(),
  });

  if (!log.transactionHash) {
    console.log("[Handler] No transaction hash, skipping");
    return;
  }

  const onChainId = args.subscriptionId.toString();

  // Idempotency: if we already have a subscription for this onChainId, skip
  const contractAddr = subscriptionManagerAddressFromCtx(ctx);
  const [existing] = await db
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.onChainId, onChainId),
        eq(subscriptions.contractAddress, contractAddr),
      )
    )
    .limit(1);

  if (existing) {
    console.log(`[Handler] Subscription ${onChainId} already exists, skipping`);
    return;
  }

  // Trial activation path: try to match a pending trialing row first.
  // If found, UPDATE it in place instead of creating a new row. This is the
  // completion of the "off-chain trial -> on-chain subscription" handshake
  // kicked off by the trial converter keeper loop.
  const trialRows = await db
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.status, "trialing"),
        sql`lower(${subscriptions.subscriberAddress}) = lower(${args.subscriber})`,
        sql`lower(${subscriptions.contractAddress}) = lower(${contractAddr})`,
        sql`${subscriptions.pendingPermitSignature}->'intent'->>'amount' = ${args.amount.toString()}`,
        sql`(${subscriptions.pendingPermitSignature}->'intent'->>'interval')::bigint = ${args.interval}::bigint`,
      ),
    )
    .orderBy(subscriptions.trialEndsAt)
    .limit(1);

  if (trialRows.length > 0) {
    const trialRow = trialRows[0];
    const trialIntervalSeconds = Number(args.interval);
    const now = new Date();
    const nextCharge = new Date(now.getTime() + trialIntervalSeconds * 1000);

    const trialSubToken = getToken(ctx.networkKey as NetworkKey, symbolForTokenAddress(ctx.networkKey as NetworkKey, args.token));
    const trialAmountCents = toCents(args.amount, trialSubToken.decimals);

    // Activation, payment, payment link and invoice are one unit of work, the
    // same as the non-trial branch below. Partial state here is unrecoverable:
    // the onChainId short-circuit at the top of this handler means the event is
    // never reprocessed to repair it. Webhooks and emails stay OUTSIDE the tx.
    const trialResult = await db.transaction(async (tx) => {
      await tx
        .update(subscriptions)
        .set({
          status: "active",
          onChainId,
          currentPeriodStart: now,
          currentPeriodEnd: nextCharge,
          nextChargeDate: nextCharge,
          pendingPermitSignature: null,
          trialConversionLastError: null,
          intervalSeconds: trialIntervalSeconds,
        })
        .where(eq(subscriptions.id, trialRow.id));

      const [trialCustomer] = await tx
        .select()
        .from(customers)
        .where(eq(customers.id, trialRow.customerId))
        .limit(1);
      if (!trialCustomer) throw new Error(`Customer ${trialRow.customerId} not found`);

      const recorded = await recordPaymentWithInvoice(tx, trialCustomer, {
        productId: trialRow.productId,
        organizationId: trialRow.organizationId,
        amount: trialAmountCents,
        fee: 0,
        txHash: log.transactionHash,
        chain: trialRow.networkKey,
        token: trialRow.tokenSymbol,
        fromAddress: args.subscriber,
        toAddress: args.merchant,
        blockNumber: log.blockNumber ? Number(log.blockNumber) : null,
        livemode: ctx.livemode,
      });

      await tx
        .update(subscriptions)
        .set({ lastPaymentId: recorded.payment.id })
        .where(eq(subscriptions.id, trialRow.id));

      return { ...recorded, customer: trialCustomer };
    });

    console.log(`[Handler] Activated trial subscription ${trialRow.id} (onChainId: ${onChainId})`);
    console.log(`[Handler] Created trial conversion payment ${trialResult.payment.id}`);
    console.log(`[Handler] Created trial conversion invoice ${trialResult.invoice.id}`);

    await dispatchWebhooks(trialRow.organizationId, "invoice.issued", {
      invoiceId: trialResult.invoice.id,
      number: trialResult.invoice.number,
      paymentId: trialResult.payment.id,
      subscriptionId: trialRow.id,
      customerId: trialResult.customer.customerId,
      totalCents: trialResult.invoice.totalCents,
      currency: trialResult.invoice.currency,
      hostedUrl: `/i/${trialResult.invoice.hostedToken}`,
    }, ctx.livemode).catch((err) =>
      console.error("[Handler] invoice.issued webhook dispatch failed:", err),
    );

    if (trialResult.emailable) {
      await sendInvoiceEmail({
        invoiceId: trialResult.invoice.id,
        organizationId: trialRow.organizationId,
        livemode: ctx.livemode,
      }).catch((err) => {
        console.error("[Handler] sendInvoiceEmail (trial conversion) failed:", err);
      });
    }

    await dispatchWebhooks(trialRow.organizationId, "subscription.trial_converted", {
      subscriptionId: trialRow.id,
      onChainId,
      subscriberAddress: args.subscriber,
      merchantAddress: args.merchant,
      txHash: log.transactionHash,
    }, ctx.livemode).catch((err) =>
      console.error("[Handler] subscription.trial_converted webhook dispatch failed:", err),
    );
    void recordAudit({
      organizationId: trialRow.organizationId,
      action: "subscription.trial_converted",
      resourceType: "subscription",
      resourceId: trialRow.id,
      details: { onChainId, txHash: log.transactionHash },
    }).catch(() => {});

    await dispatchWebhooks(trialRow.organizationId, "subscription.created", {
      subscriptionId: trialRow.id,
      onChainId,
      productId: trialRow.productId,
      customerId: trialRow.customerId,
      amount: trialAmountCents,
      currency: trialRow.tokenSymbol,
      chain: trialRow.networkKey,
      interval: trialIntervalSeconds,
      subscriberAddress: args.subscriber,
      merchantAddress: args.merchant,
      txHash: log.transactionHash,
      metadata: trialRow.metadata ?? {},
    }, ctx.livemode).catch((err) =>
      console.error("[Handler] subscription.created webhook dispatch failed:", err),
    );

    return;
  }

  const subToken = getToken(ctx.networkKey as NetworkKey, symbolForTokenAddress(ctx.networkKey as NetworkKey, args.token));
  const amountCents = toCents(args.amount, subToken.decimals);
  const intervalSeconds = Number(args.interval);

  // Match the checkout session by reversing the session.id hash encoded as
  // the on-chain customerId. Paged for the same reason as the one-time path.
  const session = await findSessionByCustomerId({
    targetCustomerId: args.customerId,
    label: `SubscriptionCreated merchant=${args.merchant}`,
    fetchPage: (limit, offset) =>
      db
        .select()
        .from(checkoutSessions)
        .where(
          and(
            sql`lower(${checkoutSessions.merchantWallet}) = lower(${args.merchant})`,
            eq(checkoutSessions.type, "subscription"),
            or(
              eq(checkoutSessions.status, "viewed"),
              eq(checkoutSessions.status, "active")
            )
          )
        )
        .orderBy(desc(checkoutSessions.createdAt))
        .limit(limit)
        .offset(offset),
  });

  if (!session) {
    console.log(
      `[Handler] No matching subscription checkout session for merchant=${args.merchant} customerId=${args.customerId}`
    );
    await recordUnmatched("SubscriptionCreated", log, serializeArgs(args), ctx);
    return;
  }

  console.log(`[Handler] Matched subscription checkout session ${session.id}`);

  // Atomic: customer upsert + initial payment + subscription row +
  // checkout session completion. Webhook dispatch stays OUTSIDE.
  const result = await db.transaction(async (tx) => {
    const customer = await upsertSessionCustomer(tx, session, args.subscriber, ctx.livemode);

    // The first charge happens in the same transaction as createSubscription.
    const subNetworkKey = ctx.networkKey;
    const subTokenSymbol = session.tokenSymbol ?? symbolForTokenAddress(ctx.networkKey as NetworkKey, args.token);
    const { payment, invoice, emailable } = await recordPaymentWithInvoice(tx, customer, {
      productId: session.productId,
      organizationId: session.organizationId,
      amount: amountCents,
      fee: 0, // fee is tracked per-charge in PaymentReceived; creation doesn't include it here
      txHash: log.transactionHash,
      chain: subNetworkKey,
      token: subTokenSymbol,
      fromAddress: args.subscriber,
      toAddress: args.merchant,
      blockNumber: log.blockNumber ? Number(log.blockNumber) : null,
      taxCents: session.taxAmount ? toCents(session.taxAmount, subToken.decimals) : 0,
      taxRateBps: session.taxRateBps ?? null,
      taxLabel: session.taxLabel ?? null,
      subtotalCents: session.subtotalAmount
        ? toCents(session.subtotalAmount, subToken.decimals)
        : null,
      livemode: ctx.livemode,
    });

    const now = new Date();
    const nextCharge = new Date(now.getTime() + intervalSeconds * 1000);

    // Create subscription row
    const [subscription] = await tx
      .insert(subscriptions)
      .values({
        productId: session.productId,
        organizationId: session.organizationId,
        customerId: customer.id,
        subscriberAddress: args.subscriber,
        status: "active",
        currentPeriodStart: now,
        currentPeriodEnd: nextCharge,
        nextChargeDate: nextCharge,
        lastPaymentId: payment.id,
        onChainId,
        contractAddress: contractAddr,
        networkKey: subNetworkKey,
        tokenSymbol: subTokenSymbol,
        intervalSeconds,
        metadata: session.metadata ?? {},
        appliedCouponId: session.appliedCouponId,
        quantity: session.quantity ?? 1,
        livemode: ctx.livemode,
      })
      .returning();

    console.log(`[Handler] Created subscription ${subscription.id} (onChainId: ${onChainId})`);

    // Mark checkout session completed and link to subscription
    await tx
      .update(checkoutSessions)
      .set({
        status: "completed",
        completedAt: new Date(),
        paymentId: payment.id,
      })
      .where(eq(checkoutSessions.id, session.id));

    console.log(`[Handler] Checkout session ${session.id} marked completed`);

    return { customer, payment, subscription, invoice, emailable };
  });

  // Dispatch webhook AFTER the tx commits.
  await dispatchWebhooks(session.organizationId, "subscription.created", {
    subscriptionId: result.subscription.id,
    onChainId,
    checkoutId: session.id,
    productId: session.productId,
    customerId: result.customer.customerId,
    amount: amountCents,
    currency: result.subscription.tokenSymbol,
    chain: result.subscription.networkKey,
    interval: intervalSeconds,
    subscriberAddress: args.subscriber,
    merchantAddress: args.merchant,
    txHash: log.transactionHash,
    metadata: result.subscription.metadata ?? {},
  }, ctx.livemode).catch((err) =>
    console.error("[Handler] subscription.created webhook dispatch failed:", err),
  );
  void recordAudit({
    organizationId: session.organizationId,
    action: "subscription.created",
    resourceType: "subscription",
    resourceId: result.subscription.id,
    details: { onChainId, subscriberAddress: args.subscriber, txHash: log.transactionHash },
  }).catch(() => {});
  await dispatchWebhooks(session.organizationId, "invoice.issued", {
    invoiceId: result.invoice.id,
    number: result.invoice.number,
    paymentId: result.payment.id,
    subscriptionId: result.subscription.id,
    customerId: result.customer.customerId,
    totalCents: result.invoice.totalCents,
    currency: result.invoice.currency,
    hostedUrl: `/i/${result.invoice.hostedToken}`,
  }, ctx.livemode).catch((err) =>
    console.error("[Handler] invoice.issued webhook dispatch failed:", err),
  );
  if (result.emailable) {
    await sendInvoiceEmail({
      invoiceId: result.invoice.id,
      organizationId: session.organizationId,
      livemode: ctx.livemode,
    }).catch((err) => {
      console.error("[Handler] sendInvoiceEmail failed:", err);
    });
  }
  void sendSubscriptionEmail({
    kind: "subscription-created",
    subscriptionId: result.subscription.id,
  }).catch((err) => console.error("[Handler] subscription-created email failed:", err));
}

export async function handleSubscriptionPaymentReceived(log: Log, args: {
  subscriptionId: bigint;
  subscriber: `0x${string}`;
  merchant: `0x${string}`;
  token: `0x${string}`;
  amount: bigint;
  fee: bigint;
  timestamp: bigint;
}, ctx: HandlerContext) {
  console.log("[Handler] Subscription PaymentReceived:", {
    txHash: log.transactionHash,
    subscriptionId: args.subscriptionId.toString(),
    amount: args.amount.toString(),
  });

  if (!log.transactionHash) return;

  const onChainId = args.subscriptionId.toString();

  const contractAddr = subscriptionManagerAddressFromCtx(ctx);
  const [subscription] = await db
    .select()
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.onChainId, onChainId),
        eq(subscriptions.contractAddress, contractAddr),
      )
    )
    .limit(1);

  if (!subscription) {
    // Subscription not yet created — could be a race with handleSubscriptionCreated
    // (especially for trial conversions where the same tx emits both events).
    // Record as unmatched so the retry queue catches up once activation completes.
    console.log(
      `[Handler] No subscription found for onChainId=${onChainId}; recording unmatched for retry.`,
    );
    await recordUnmatched("SubscriptionPaymentReceived", log, serializeArgs(args), ctx);
    return;
  }

  // Idempotency: if we already have a payment for this (chain, txHash), skip.
  // Predicate mirrors the payments_chain_tx_no_log_idx unique index.
  const [existingPayment] = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.txHash, log.transactionHash),
        eq(payments.chain, subscription.networkKey),
      ),
    )
    .limit(1);

  if (existingPayment) {
    console.log(
      `[Handler] Payment for tx ${log.transactionHash} on ${subscription.networkKey} already exists, skipping`
    );
    return;
  }

  const recurringToken = getToken(subscription.networkKey as NetworkKey, subscription.tokenSymbol);
  const amountCents = toCents(args.amount, recurringToken.decimals);
  const feeCents = toCents(args.fee, recurringToken.decimals);

  // Atomic: insert recurring payment + advance subscription period.
  // Webhook dispatch stays OUTSIDE the transaction.
  const result = await db.transaction(async (tx) => {
    const [customer] = await tx
      .select()
      .from(customers)
      .where(eq(customers.id, subscription.customerId))
      .limit(1);
    if (!customer) throw new Error(`Customer ${subscription.customerId} not found`);

    const { payment, invoice, emailable } = await recordPaymentWithInvoice(tx, customer, {
      productId: subscription.productId,
      organizationId: subscription.organizationId,
      amount: amountCents,
      fee: feeCents,
      txHash: log.transactionHash,
      chain: subscription.networkKey,
      token: subscription.tokenSymbol,
      fromAddress: args.subscriber,
      toAddress: args.merchant,
      blockNumber: log.blockNumber ? Number(log.blockNumber) : null,
      livemode: ctx.livemode,
    });

    // Update subscription: advance nextChargeDate by interval
    // We compute the new nextChargeDate from the existing one if possible (so
    // schedules don't drift), else from now.
    const base = subscription.nextChargeDate
      ? new Date(subscription.nextChargeDate)
      : new Date();
    // We need the interval; read from the previous period length if available.
    const periodMs =
      subscription.currentPeriodEnd && subscription.currentPeriodStart
        ? new Date(subscription.currentPeriodEnd).getTime() -
          new Date(subscription.currentPeriodStart).getTime()
        : 0;

    const nextCharge =
      periodMs > 0
        ? new Date(base.getTime() + periodMs)
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

    // A confirmed on-chain charge is the authoritative "this subscriber paid"
    // signal, so it must clear the dunning state as well as advance the period.
    // The keeper's own success path can miss it: a charge that confirms after
    // KEEPER_RECEIPT_TIMEOUT_MS throws into the dunning branch and increments
    // chargeFailureCount even though the money moved. Without this reset those
    // increments accumulate for the lifetime of the subscription and eventually
    // flip a subscriber who paid every invoice into past_due — which the keeper
    // never retries and sweepLongPastDue then cancels.
    await tx
      .update(subscriptions)
      .set({
        status: "active",
        currentPeriodStart: base,
        currentPeriodEnd: nextCharge,
        nextChargeDate: nextCharge,
        lastPaymentId: payment.id,
        chargeFailureCount: 0,
        lastChargeError: null,
        pastDueSince: null,
      })
      .where(eq(subscriptions.id, subscription.id));

    console.log(
      `[Handler] Subscription ${subscription.id} advanced to next charge ${nextCharge.toISOString()}`
    );

    return { payment, nextCharge, invoice, emailable };
  });

  await dispatchWebhooks(subscription.organizationId, "subscription.charged", {
    subscriptionId: subscription.id,
    onChainId,
    paymentId: result.payment.id,
    amount: amountCents,
    fee: feeCents,
    txHash: log.transactionHash,
    nextChargeDate: result.nextCharge.toISOString(),
    metadata: subscription.metadata ?? {},
  }, ctx.livemode).catch((err) =>
    console.error("[Handler] subscription.charged webhook dispatch failed:", err),
  );
  void recordAudit({
    organizationId: subscription.organizationId,
    action: "subscription.renewed",
    resourceType: "subscription",
    resourceId: subscription.id,
    details: { paymentId: result.payment.id, txHash: log.transactionHash },
  }).catch(() => {});
  await dispatchWebhooks(subscription.organizationId, "invoice.issued", {
    invoiceId: result.invoice.id,
    number: result.invoice.number,
    paymentId: result.payment.id,
    subscriptionId: subscription.id,
    customerId: subscription.customerId,
    totalCents: result.invoice.totalCents,
    currency: result.invoice.currency,
    hostedUrl: `/i/${result.invoice.hostedToken}`,
  }, ctx.livemode).catch((err) =>
    console.error("[Handler] invoice.issued webhook dispatch failed:", err),
  );
  if (result.emailable) {
    await sendInvoiceEmail({
      invoiceId: result.invoice.id,
      organizationId: subscription.organizationId,
      livemode: ctx.livemode,
    }).catch((err) => {
      console.error("[Handler] sendInvoiceEmail failed:", err);
    });
  }
  // If this is the first charge of a converted trial (no prior payment was
  // linked on the subscription), send the trial-converted receipt instead of
  // the generic recurring payment receipt. Idempotent via the
  // trial_converted_email_sent_at column — the guard covers the rare race
  // where a duplicate payment event makes it past txHash idempotency.
  const isFirstChargeAfterTrial =
    !subscription.lastPaymentId && !subscription.trialConvertedEmailSentAt;
  if (isFirstChargeAfterTrial) {
    await db
      .update(subscriptions)
      .set({ trialConvertedEmailSentAt: new Date() })
      .where(eq(subscriptions.id, subscription.id));
    const { sendTrialEmail } = await import("./emails/send-trial-email");
    void sendTrialEmail({
      kind: "trial-converted",
      subscriptionId: subscription.id,
      paymentId: result.payment.id,
    }).catch((err) =>
      console.error("[Handler] trial-converted email failed:", err),
    );
  } else {
    void sendSubscriptionEmail({
      kind: "payment-receipt",
      subscriptionId: subscription.id,
      paymentId: result.payment.id,
    }).catch((err) => console.error("[Handler] payment-receipt email failed:", err));
  }
}

export async function handleSubscriptionPastDue(log: Log, args: {
  subscriptionId: bigint;
}, ctx: HandlerContext) {
  console.log("[Handler] SubscriptionPastDue:", {
    txHash: log.transactionHash,
    subscriptionId: args.subscriptionId.toString(),
  });

  const onChainId = args.subscriptionId.toString();
  const contractAddr = subscriptionManagerAddressFromCtx(ctx);

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(subscriptions)
      .set({ status: "past_due" })
      .where(
        and(
          eq(subscriptions.onChainId, onChainId),
          eq(subscriptions.contractAddress, contractAddr),
        )
      )
      .returning();
    return row ?? null;
  });

  if (updated) {
    console.log(`[Handler] Subscription ${updated.id} marked past_due`);
    await dispatchWebhooks(updated.organizationId, "subscription.past_due", {
      subscriptionId: updated.id,
      onChainId,
      status: "past_due",
      metadata: updated.metadata ?? {},
    }, ctx.livemode).catch((err) =>
      console.error("[Handler] subscription.past_due webhook dispatch failed:", err),
    );
    void sendSubscriptionEmail({
      kind: "past-due-reminder",
      subscriptionId: updated.id,
    }).catch((err) => console.error("[Handler] past-due-reminder email failed:", err));
  }
}

export async function handleSubscriptionCancelled(log: Log, args: {
  subscriptionId: bigint;
}, ctx: HandlerContext) {
  console.log("[Handler] SubscriptionCancelled:", {
    txHash: log.transactionHash,
    subscriptionId: args.subscriptionId.toString(),
  });

  const onChainId = args.subscriptionId.toString();
  const contractAddr = subscriptionManagerAddressFromCtx(ctx);

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(subscriptions)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(subscriptions.onChainId, onChainId),
          eq(subscriptions.contractAddress, contractAddr),
        )
      )
      .returning();
    return row ?? null;
  });

  if (updated) {
    console.log(`[Handler] Subscription ${updated.id} cancelled`);
    await dispatchWebhooks(updated.organizationId, "subscription.cancelled", {
      subscriptionId: updated.id,
      onChainId,
      status: "cancelled",
      currentPeriodEnd: updated.currentPeriodEnd?.toISOString() ?? null,
      nextChargeDate: updated.nextChargeDate?.toISOString() ?? null,
      metadata: updated.metadata ?? {},
    }, ctx.livemode).catch((err) =>
      console.error("[Handler] subscription.cancelled webhook dispatch failed:", err),
    );
    void recordAudit({
      organizationId: updated.organizationId,
      action: "subscription.cancelled_onchain",
      resourceType: "subscription",
      resourceId: updated.id,
      details: { txHash: log.transactionHash },
    }).catch(() => {});
    void sendSubscriptionEmail({
      kind: "subscription-cancelled",
      subscriptionId: updated.id,
    }).catch((err) => console.error("[Handler] subscription-cancelled email failed:", err));
  }
}

function rehydrateLog(row: typeof unmatchedEvents.$inferSelect): Log {
  return {
    address: "0x0000000000000000000000000000000000000000",
    blockHash: null,
    blockNumber: row.blockNumber !== null ? BigInt(row.blockNumber) : null,
    data: "0x",
    logIndex: row.logIndex ?? null,
    removed: false,
    topics: [],
    transactionHash: row.txHash as `0x${string}`,
    transactionIndex: null,
  } as unknown as Log;
}

function rehydratePaymentArgs(payload: Record<string, unknown>) {
  return {
    payer: payload.payer as `0x${string}`,
    merchant: payload.merchant as `0x${string}`,
    token: payload.token as `0x${string}`,
    amount: BigInt(payload.amount as string),
    fee: BigInt(payload.fee as string),
    productId: payload.productId as `0x${string}`,
    customerId: payload.customerId as `0x${string}`,
    timestamp: BigInt(payload.timestamp as string),
  };
}

function rehydrateSubCreatedArgs(payload: Record<string, unknown>) {
  return {
    subscriptionId: BigInt(payload.subscriptionId as string),
    subscriber: payload.subscriber as `0x${string}`,
    merchant: payload.merchant as `0x${string}`,
    token: payload.token as `0x${string}`,
    amount: BigInt(payload.amount as string),
    interval: BigInt(payload.interval as string),
    productId: payload.productId as `0x${string}`,
    customerId: payload.customerId as `0x${string}`,
  };
}

function rehydrateSubPaymentReceivedArgs(payload: Record<string, unknown>) {
  return {
    subscriptionId: BigInt(payload.subscriptionId as string),
    subscriber: payload.subscriber as `0x${string}`,
    merchant: payload.merchant as `0x${string}`,
    token: payload.token as `0x${string}`,
    amount: BigInt(payload.amount as string),
    fee: BigInt(payload.fee as string),
    timestamp: BigInt(payload.timestamp as string),
  };
}

/**
 * A row that has failed this many replays is left in the table but no longer
 * retried: it would otherwise occupy the FIFO window forever and starve newer
 * events. Operators can inspect (and requeue) the rows by hand.
 *
 * Reaching the ceiling is never silent — the row that crosses it raises a
 * `system.unmatched_event_abandoned` webhook and an error log, because "we have
 * an on-chain event we could not turn into a payment" always needs a human.
 */
export const MAX_UNMATCHED_ATTEMPTS = 50;

async function alertAbandonedUnmatched(row: typeof unmatchedEvents.$inferSelect) {
  console.error(
    `[Unmatched Retry] Event ${row.id} (${row.eventType} tx=${row.txHash}) reached the ` +
      `${MAX_UNMATCHED_ATTEMPTS}-attempt ceiling and will no longer be retried. ` +
      `The row is retained for manual inspection.`,
  );
  try {
    const { dispatchSystemWebhook } = await import("./webhook-dispatch");
    await dispatchSystemWebhook("system.unmatched_event_abandoned", {
      id: row.id,
      eventType: row.eventType,
      txHash: row.txHash,
      blockNumber: row.blockNumber,
      logIndex: row.logIndex,
      attempts: MAX_UNMATCHED_ATTEMPTS,
      livemode: row.livemode,
      createdAt: row.createdAt.toISOString(),
    });
  } catch (err) {
    console.error("[Unmatched Retry] Failed to dispatch abandoned-event alert:", err);
  }
}

export async function retryUnmatchedEvents() {
  const [{ count: queueDepthBefore }] = await db
    .select({ count: sql<number>`cast(count(*) as int)` })
    .from(unmatchedEvents);

  // FIFO: the oldest retained events must drain first. Selecting newest-first
  // meant that once the queue passed the limit, the oldest rows were never
  // selected again. Rows past the attempt ceiling are excluded so they can't
  // block the head of the queue.
  const rows = await db
    .select()
    .from(unmatchedEvents)
    .where(lt(unmatchedEvents.attempts, MAX_UNMATCHED_ATTEMPTS))
    .orderBy(asc(unmatchedEvents.createdAt))
    .limit(50);

  if (rows.length === 0) {
    if (queueDepthBefore > 0) {
      // Every remaining row is past the attempt ceiling — surface the depth so
      // operators see the stuck queue instead of silence.
      console.warn(
        `[Unmatched Retry] ${queueDepthBefore} retained event(s) all past the ` +
          `${MAX_UNMATCHED_ATTEMPTS}-attempt ceiling; none retried this pass.`,
      );
      console.log(
        JSON.stringify({
          event: "unmatched_retry_pass",
          pending: queueDepthBefore,
          retried: 0,
          matched: 0,
          ageSecondsP95: 0,
          oldestAgeSeconds: 0,
        }),
      );
    }
    return;
  }

  const retryResults: Array<{ createdAt: Date; matched: boolean }> = [];

  /** Replays one retained row. Returns true only if the row was processed. */
  async function replayRow(
    row: typeof unmatchedEvents.$inferSelect,
  ): Promise<boolean> {
    const log = rehydrateLog(row);
    const payload = row.payload as Record<string, unknown>;
    const storedCtx = payload._ctx as HandlerContext | undefined;

    // Bump attempts BEFORE replaying: an event that can never be matched has
    // to converge on the ceiling instead of spinning every 30 seconds.
    await db
      .update(unmatchedEvents)
      .set({ attempts: row.attempts + 1 })
      .where(eq(unmatchedEvents.id, row.id));

    if (!storedCtx) {
      console.warn(`[Unmatched Retry] Row ${row.id} has no stored ctx; skipping`);
      return false;
    }

    // The row stays in the table for the whole replay. If the handler throws
    // anywhere — DB error, unregistered token, missing product — the event is
    // still retained. `flag.rerecorded` tells us whether the handler ended up
    // recording it as unmatched again, i.e. it still has nothing to match.
    const key = unmatchedKey(row.eventType, row.txHash, row.logIndex ?? null);
    const flag = { rerecorded: false };
    replayInFlight.set(key, flag);
    try {
      if (row.eventType === "PaymentReceived") {
        await handlePaymentReceived(log, rehydratePaymentArgs(payload), storedCtx);
      } else if (row.eventType === "SubscriptionCreated") {
        await handleSubscriptionCreated(log, rehydrateSubCreatedArgs(payload), storedCtx);
      } else if (row.eventType === "SubscriptionPaymentReceived") {
        await handleSubscriptionPaymentReceived(
          log,
          rehydrateSubPaymentReceivedArgs(payload),
          storedCtx,
        );
      } else {
        console.warn(
          `[Unmatched Retry] Row ${row.id} has unknown event type ${row.eventType}; leaving retained`,
        );
        return false;
      }

      if (flag.rerecorded) return false;

      // Handler completed without re-recording — the event is processed.
      // Only now is it safe to drop the retained row.
      await db.delete(unmatchedEvents).where(eq(unmatchedEvents.id, row.id));
      return true;
    } finally {
      replayInFlight.delete(key);
    }
  }

  for (const row of rows) {
    let matched = false;
    try {
      matched = await replayRow(row);
    } catch (err) {
      console.error(
        `[Handler] Failed retrying unmatched event ${row.id} (attempt ${row.attempts + 1}), row retained:`,
        err
      );
    }
    retryResults.push({ createdAt: row.createdAt, matched });

    // This pass was the row's last: alert loudly rather than letting an
    // unconverted on-chain event drop out of the queue silently.
    if (!matched && row.attempts + 1 >= MAX_UNMATCHED_ATTEMPTS) {
      await alertAbandonedUnmatched(row);
    }
  }

  const summary = summarizeRetryPass({
    queueDepthBefore,
    retriedRows: retryResults,
    nowMs: Date.now(),
  });
  console.log(JSON.stringify(summary));
  if (shouldWarn(summary)) {
    console.warn(
      `[Unmatched Retry] queue depth or age above threshold: ${JSON.stringify(
        summary,
      )}`,
    );
  }
}
