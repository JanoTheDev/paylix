import {
  CUSTOMER_NOTIFICATION_CATEGORIES,
  checkoutSessions,
  type Customer,
  customerNotificationPreferences,
  invoices,
  organization,
  payments,
  products,
  refundRequests,
  subscriptions,
} from "@paylix/db/schema";
import { getToken, type NetworkKey } from "@paylix/config/networks";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { formatAmount } from "@/lib/format";

const iso = (date: Date | null) => date?.toISOString() ?? null;

/** The token's scheme decides what can be offered; an unknown one offers nothing. */
function tokenOf(networkKey: string, symbol: string) {
  try {
    return getToken(networkKey as NetworkKey, symbol);
  } catch {
    return null;
  }
}

function loadSubscriptions(customerId: string) {
  return db
    .select({
      sub: subscriptions,
      productName: products.name,
      billingInterval: products.billingInterval,
      // Where "Subscribe again" starts from: a change cannot be started again,
      // so it is the last normal checkout of the same plan.
      checkoutId: sql<string | null>`(
        select past.id from ${checkoutSessions} past
        join ${subscriptions} bought on bought.id = past.subscription_id
        where bought.customer_id = "subscriptions"."customer_id"
          and past.product_id = "subscriptions"."product_id"
          and past.replaces_subscription_id is null
        order by past.created_at desc limit 1
      )`,
      isReplaced: sql<boolean>`exists (
        select 1 from ${subscriptions} successor
        where successor.replaces_subscription_id = "subscriptions"."id"
      )`,
    })
    .from(subscriptions)
    .innerJoin(products, eq(subscriptions.productId, products.id))
    .where(eq(subscriptions.customerId, customerId))
    .orderBy(desc(subscriptions.createdAt));
}

function describeSubscription({
  sub,
  productName,
  billingInterval,
  checkoutId,
  isReplaced,
}: Awaited<ReturnType<typeof loadSubscriptions>>[number]) {
  const token = tokenOf(sub.networkKey, sub.tokenSymbol);
  const amount = sub.amount ?? sub.pendingPermitSignature?.intent.amount ?? null;
  const viaPermit = token?.signatureScheme === "eip2612";
  return {
    id: sub.id,
    status: sub.status,
    productName,
    billingInterval,
    price:
      token && amount !== null
        ? formatAmount(amount, { decimals: token.decimals, symbol: sub.tokenSymbol })
        : null,
    wallet: sub.subscriberAddress,
    networkKey: sub.networkKey,
    nextChargeDate: iso(sub.nextChargeDate),
    trialEndsAt: iso(sub.trialEndsAt),
    /** It takes over from another one and starts later. */
    isChange: sub.replacesSubscriptionId !== null,
    cancelAtPeriodEnd: sub.cancelAtPeriodEnd,
    /** Only who scheduled the end may take it back. */
    mayKeep: sub.cancelScheduledBy !== "merchant",
    beingCancelled: sub.cancelRequestedAt !== null,
    pausedBy: sub.pausedBy,
    isGift: sub.isGift,
    giftExpiresAt: iso(sub.giftExpiresAt),
    problem:
      sub.status === "past_due"
        ? sub.lastChargeError
        : sub.status === "trial_conversion_failed"
          ? sub.trialConversionLastError
          : null,
    canChange: viaPermit,
    canAddBackup: viaPermit && sub.onChainId !== null,
    checkoutId: isReplaced ? null : checkoutId,
  };
}
export type PortalSubscription = ReturnType<typeof describeSubscription>;

async function loadHistory(customerId: string) {
  const [paid, issued, asked, preferences] = await Promise.all([
    db
      .select({
        id: payments.id,
        amount: payments.amount,
        refundedCents: payments.refundedCents,
        status: payments.status,
        txHash: payments.txHash,
        networkKey: payments.chain,
        token: payments.token,
        createdAt: payments.createdAt,
        productName: products.name,
      })
      .from(payments)
      .innerJoin(products, eq(payments.productId, products.id))
      .where(eq(payments.customerId, customerId))
      .orderBy(desc(payments.createdAt))
      .limit(50),
    db
      .select({
        id: invoices.id,
        number: invoices.number,
        totalCents: invoices.totalCents,
        currency: invoices.currency,
        issuedAt: invoices.issuedAt,
        hostedToken: invoices.hostedToken,
      })
      .from(invoices)
      .where(eq(invoices.customerId, customerId))
      .orderBy(desc(invoices.issuedAt))
      .limit(100),
    db
      .select({
        id: refundRequests.id,
        paymentId: refundRequests.paymentId,
        amount: refundRequests.amount,
        status: refundRequests.status,
        merchantReason: refundRequests.merchantReason,
        createdAt: refundRequests.createdAt,
      })
      .from(refundRequests)
      .where(eq(refundRequests.customerId, customerId))
      .orderBy(desc(refundRequests.createdAt)),
    db
      .select()
      .from(customerNotificationPreferences)
      .where(eq(customerNotificationPreferences.customerId, customerId)),
  ]);
  const optedIn = new Map(preferences.map((row) => [row.category, row.optedIn]));
  return {
    payments: paid.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    invoices: issued.map((row) => ({ ...row, issuedAt: row.issuedAt.toISOString() })),
    refundRequests: asked.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
    notifications: CUSTOMER_NOTIFICATION_CATEGORIES.map((category) => ({
      category,
      optedIn: optedIn.get(category) ?? true,
    })),
  };
}
export type PortalHistory = Awaited<ReturnType<typeof loadHistory>>;

/** Everything the page shows, asked at once. A deleted customer has no history. */
export async function loadPortal(customer: Customer) {
  const [subs, history, [shop]] = await Promise.all([
    loadSubscriptions(customer.id),
    customer.deletedAt ? null : loadHistory(customer.id),
    db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, customer.organizationId)),
  ]);
  return {
    customerId: customer.id,
    name: [customer.firstName, customer.lastName].filter(Boolean).join(" ") || customer.email,
    shop: shop?.name ?? "the shop",
    subscriptions: subs.map(describeSubscription),
    history,
  };
}
export type Portal = Awaited<ReturnType<typeof loadPortal>>;
