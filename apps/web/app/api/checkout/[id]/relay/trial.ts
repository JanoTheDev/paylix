import { and, eq } from "drizzle-orm";
import type { Hex } from "viem";
import {
  customers,
  subscriptions,
  type CheckoutSession,
  type Customer,
  type PendingPermitSignature,
} from "@paylix/db/schema";
import { isPublicCheckout } from "@paylix/db/public-checkout";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { FLOW_EIP2612 } from "@/lib/contracts";
import { db } from "@/lib/db";
import type { WebDeployment } from "@/lib/deployment";
import { isDisposableEmail, normalizeEmail } from "@/lib/email-normalize";
import { signPortalToken } from "@/lib/portal-tokens";
import { type PlannedChange, takeOver, withoutKeptCoupon } from "@/lib/subscription-change";
import { checkWalletActivity } from "@/lib/wallet-activity";
import { baseUnitsPerCentFor, nativeUnitsToCentsSaturating } from "../../../_shared/token-scale";
import type { Tx } from "../edit-session";
import { checkExistingSubscription } from "./dedup";
import { RelayError } from "./errors";
import { beingPaid, completeTrialSession, holdPlan, requireNoSubscription } from "./store";
import type { ProductTerms, Terms } from "./terms";
import type { ValidatedRelayInput } from "./validation";

/** Length of the free trial in seconds; 0 when the product has none. */
export function trialSeconds(product: Pick<ProductTerms, "trialDays" | "trialMinutes">): number {
  return (product.trialMinutes ?? 0) > 0
    ? (product.trialMinutes ?? 0) * 60
    : (product.trialDays ?? 0) * 24 * 60 * 60;
}

const trialUnavailable = () =>
  new RelayError(
    "trial_unavailable",
    "The free trial is not available to you. Nothing was charged. You can subscribe at the normal price.",
    409,
  );

/** Who may start a trial at all. Answers the normalized email address. */
export async function requireTrialBuyer(
  session: CheckoutSession,
  buyer: Hex,
  deployment: WebDeployment,
): Promise<string> {
  const email = session.buyerEmail?.trim();
  if (!email) {
    throw new RelayError(
      "email_required",
      "An email address is required to start a free trial.",
      400,
    );
  }
  if (isDisposableEmail(email)) {
    throw new RelayError(
      "disposable_email",
      "Disposable email addresses are not allowed for free trials.",
      400,
    );
  }
  const wallet = await checkWalletActivity({
    address: buyer,
    networkKey: deployment.networkKey,
    tokenSymbol: session.tokenSymbol!,
    rpcUrl: deployment.rpcUrl,
  });
  if (!wallet.active) {
    throw new RelayError(
      "wallet_inactive",
      "This wallet has no transaction history. Please use a wallet with on-chain activity to start a free trial.",
      400,
    );
  }
  return normalizeEmail(email);
}

export interface TrialStart {
  session: CheckoutSession;
  lock: Date;
  terms: Terms;
  input: ValidatedRelayInput;
  /** Checked against the buyer's wallet, with the nonce appended. */
  intentSignature: Hex;
  trialEndsAt: Date;
  /** Null for a change, which needs none. */
  email: string | null;
  /** Another subscription that this one takes over from. */
  change?: PlannedChange | null;
}

/**
 * Records a trial. The signatures must have been verified before: they are
 * what is charged when the trial ends, and they prove who the buyer is.
 */
export async function startTrial(start: TrialStart) {
  const { session, terms, input, trialEndsAt, change } = start;
  const { buyer } = input;

  const started = await db.transaction(async (tx) => {
    if (change) {
      await requireNoSubscription(tx, session, buyer);
    } else {
      // One trial per buyer, also when two checkouts start one at the same time.
      await holdPlan(tx, session);
      const earlier = await checkExistingSubscription({
        organizationId: session.organizationId,
        livemode: session.livemode,
        productId: session.productId,
        buyerWallet: buyer,
        customerIdentifier: session.customerId,
        buyerEmail: start.email,
        intent: "trial",
        reader: tx,
      });
      if (earlier.beingPaid) throw beingPaid();
      if (earlier.exists) throw trialUnavailable();
    }

    const { customer, mayOpen } = await findOrCreateCustomer(tx, session, buyer, start.email);
    const [subscription] = await tx
      .insert(subscriptions)
      .values({
        productId: session.productId,
        organizationId: session.organizationId,
        livemode: session.livemode,
        customerId: customer.id,
        subscriberAddress: buyer,
        contractAddress: terms.contract.toLowerCase(),
        networkKey: session.networkKey!,
        tokenSymbol: session.tokenSymbol!,
        status: "trialing",
        trialEndsAt,
        pendingPermitSignature: signedTerms(start),
        intervalSeconds: Number(terms.interval),
        amount: terms.amount,
        ...taxOf(session),
        appliedCouponId: session.appliedCouponId,
        quantity: session.quantity,
        metadata: session.metadata ?? {},
        ...(change && {
          replacesSubscriptionId: change.old.id,
          // It is no trial, so there is nothing to welcome the customer to.
          trialStartedEmailSentAt: new Date(),
        }),
      })
      .returning();
    const paid = change ? withoutKeptCoupon(session, change) : session;
    await completeTrialSession(tx, paid, start.lock, buyer, subscription.id);

    const result = {
      subscriptionId: subscription.id,
      customerUuid: mayOpen ? customer.id : null,
    };
    if (change) {
      const refused = await takeOver(tx, change, subscription, customer);
      if (refused) throw new RelayError(refused.code, refused.message, refused.status);
      return result;
    }

    await enqueueWebhook(tx, {
      organizationId: session.organizationId,
      livemode: session.livemode,
      event: "subscription.trial_started",
      data: {
        subscriptionId: subscription.id,
        checkoutId: session.id,
        productId: session.productId,
        customerId: customer.customerId,
        subscriberAddress: buyer,
        trialEndsAt: trialEndsAt.toISOString(),
        metadata: subscription.metadata ?? {},
      },
    });
    return result;
  });

  return {
    trial: true as const,
    subscriptionId: started.subscriptionId,
    trialEndsAt: trialEndsAt.toISOString(),
    customerUuid: started.customerUuid,
    portalToken: started.customerUuid && portalTokenFor(started.customerUuid),
  };
}

/** A missing portal secret must not fail a trial that is already recorded. */
function portalTokenFor(customerUuid: string): string | null {
  try {
    return signPortalToken(customerUuid);
  } catch (err) {
    console.error("[relay] portal token unavailable:", err);
    return null;
  }
}

/** Everything the first charge has to repeat exactly as it was signed. */
function signedTerms({
  session,
  terms,
  input,
  intentSignature,
}: TrialStart): PendingPermitSignature {
  const deadline = Number(input.deadline);
  return {
    permit: {
      value: input.permitValue!.toString(),
      deadline,
      v: input.v!,
      r: input.r!,
      s: input.s!,
    },
    intent: {
      merchantId: terms.merchant,
      amount: terms.amount.toString(),
      interval: Number(terms.interval),
      nonce: terms.nonce.toString(),
      deadline,
      signature: intentSignature,
      productIdBytes: terms.productId,
      customerIdBytes: terms.customerId,
      maxFeeBps: terms.maxFeeBps.toString(),
      flow: FLOW_EIP2612,
      ...(terms.discount
        ? {
            discountAmount: terms.discount.amount.toString(),
            discountCycles: Number(terms.discount.cycles),
          }
        : {}),
    },
    priceSnapshot: {
      networkKey: session.networkKey!,
      tokenSymbol: session.tokenSymbol!,
      amount: terms.amount.toString(),
    },
  };
}

function taxOf(session: CheckoutSession) {
  const perCent = baseUnitsPerCentFor(session.networkKey, session.tokenSymbol);
  const cents = (value: bigint | null) =>
    value === null || perCent === null ? null : nativeUnitsToCentsSaturating(value, perCent);
  return {
    subtotalCents: cents(session.amount - (session.taxAmount ?? 0n)),
    taxCents: cents(session.taxAmount) ?? 0,
    taxRateBps: session.taxRateBps,
    taxLabel: session.taxLabel,
  };
}

/**
 * `mayOpen` says whether the buyer gets into the portal of this customer. Not
 * when the record has another wallet, and never when a public checkout names a
 * customer: anybody can open one, and the id is no secret.
 */
async function findOrCreateCustomer(
  tx: Tx,
  session: CheckoutSession,
  buyer: Hex,
  email: string | null,
): Promise<{ customer: Customer; mayOpen: boolean }> {
  const key = {
    organizationId: session.organizationId,
    livemode: session.livemode,
    customerId: session.customerId ?? `anon_${buyer}`,
  };
  const details = {
    walletAddress: buyer,
    firstName: session.buyerFirstName,
    lastName: session.buyerLastName,
    email,
    phone: session.buyerPhone,
    country: session.buyerCountry,
    taxId: session.buyerTaxId,
  };
  const isPublic = isPublicCheckout(session);
  const namedByAnybody = isPublic && !!session.customerId;
  const [created] = await tx
    .insert(customers)
    .values({
      ...key,
      ...details,
      // Mails to this address will carry the customer's portal link, and the
      // wallet counts as theirs from then on.
      ...(namedByAnybody && { email: null, walletAddress: null }),
    })
    .onConflictDoNothing()
    .returning();
  if (created) return { customer: created, mayOpen: !namedByAnybody };

  const [existing] = await tx
    .select()
    .from(customers)
    .where(
      and(
        eq(customers.organizationId, key.organizationId),
        eq(customers.livemode, key.livemode),
        eq(customers.customerId, key.customerId),
      ),
    )
    .for("update");
  const sameWallet = existing.walletAddress?.toLowerCase() === buyer.toLowerCase();
  const mayOpen = !namedByAnybody && (sameWallet || !existing.walletAddress);

  // Anybody can open a public link or a restart, so those never touch the
  // record of a customer whose wallet they have not shown.
  if (isPublic && !sameWallet && !mayOpen) return { customer: existing, mayOpen };
  // The wallet proves who pays, not who typed the address in an open checkout.
  const emailIsTheirs = !!session.customerId && !isPublic;
  const missing: Partial<typeof customers.$inferInsert> = Object.fromEntries(
    Object.entries(details).filter(
      ([field, value]) =>
        value && !existing[field as keyof typeof details] && (field !== "email" || emailIsTheirs),
    ),
  );
  // A deleted customer who subscribes again is a customer again.
  if (existing.deletedAt) missing.deletedAt = null;
  if (Object.keys(missing).length === 0) return { customer: existing, mayOpen };
  const [customer] = await tx
    .update(customers)
    .set(missing)
    .where(eq(customers.id, existing.id))
    .returning();
  return { customer, mayOpen };
}
