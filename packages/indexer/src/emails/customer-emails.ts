import { createElement, type ReactElement } from "react";
import { getToken, type NetworkKey } from "@paylix/config/networks";
import { createDb, type Database } from "@paylix/db/client";
import {
  checkoutSessions,
  type CustomerNotificationCategory,
  customers,
  type NotificationKind,
  payments,
  products,
  type Subscription,
  subscriptions,
} from "@paylix/db/schema";
import { desc, eq } from "drizzle-orm";
import { formatUnits } from "viem";
import { appUrl } from "../app-url";
import { findRoute, readSubscription } from "../chain-subscription";
import { config } from "../config";
import { SUBSCRIPTION_MANAGER_ABI } from "../subscription-abi";
import { customerOptedIn, portalUrl, unsubscribeUrl } from "./customer-prefs";
import { loadEmailBranding } from "./load-branding";
import { isNotificationEnabled } from "./notifications-enabled";
import { enqueueEmail, type Prepared, registerEmailKind } from "./outbox";
import { PastDueReminderEmail } from "./past-due-reminder";
import { PaymentReceiptEmail } from "./payment-receipt";
import { RenewalReminderEmail } from "./renewal-reminder";
import { SubscriptionCancelledEmail } from "./subscription-cancelled";
import { SubscriptionCreatedEmail } from "./subscription-created";
import { TrialConversionFailedEmail, toFailureReason } from "./trial-conversion-failed";
import { TrialConvertedEmail } from "./trial-converted";
import { TrialEndingSoonEmail } from "./trial-ending-soon";
import { TrialStartedEmail } from "./trial-started";

const db = createDb(config.databaseUrl);

/** Mails about a subscription, to the customer who holds it. */
const KINDS = {
  "subscription-created": { setting: "subscriptionCreated", category: null },
  "subscription-cancelled": { setting: "subscriptionCancelled", category: null },
  "payment-receipt": { setting: "paymentReceipt", category: "receipts" },
  "past-due-reminder": { setting: "pastDue", category: null },
  "renewal-reminder": { setting: "renewalReminder", category: "trial_reminders" },
  "trial-started": { setting: "trialStarted", category: null },
  "trial-ending-soon": { setting: "trialEndingSoon", category: "trial_reminders" },
  "trial-converted": { setting: "trialConverted", category: "receipts" },
  "trial-conversion-failed": { setting: "trialFailed", category: null },
} as const satisfies Record<
  string,
  { setting: NotificationKind; category: CustomerNotificationCategory | null }
>;
export type SubscriptionEmailKind = keyof typeof KINDS;

export interface SubscriptionEmail {
  kind: SubscriptionEmailKind;
  subscriptionId: string;
  paymentId?: string;
  reason?: string;
}

/**
 * What makes a mail the same mail. The chain event and the keeper both report
 * an unpaid renewal, and a block range can be read twice.
 */
async function dedupeKey(tx: Pick<Database, "select">, mail: SubscriptionEmail) {
  const [row] = await tx
    .select({
      organizationId: subscriptions.organizationId,
      lastPaymentId: subscriptions.lastPaymentId,
      trialEndsAt: subscriptions.trialEndsAt,
      nextChargeDate: subscriptions.nextChargeDate,
    })
    .from(subscriptions)
    .where(eq(subscriptions.id, mail.subscriptionId));
  if (!row) return null;
  const once: Partial<Record<SubscriptionEmailKind, string | undefined | null>> = {
    "payment-receipt": mail.paymentId ?? row.lastPaymentId,
    // Once per unpaid period: only a payment starts a new one.
    "past-due-reminder": row.lastPaymentId ?? "first",
    "renewal-reminder": row.nextChargeDate?.toISOString(),
    // An extended trial ends again.
    "trial-ending-soon": row.trialEndsAt?.toISOString(),
    // A trial that is tried again by hand can fail again.
    "trial-conversion-failed": new Date().toISOString().slice(0, 10),
  };
  return {
    organizationId: row.organizationId,
    key: [mail.kind, mail.subscriptionId, once[mail.kind]].filter(Boolean).join(":"),
  };
}

/** Writes the mail; the sender does the rest. Pass the transaction of the change if there is one. */
export async function enqueueSubscriptionEmail(
  mail: SubscriptionEmail,
  tx: Pick<Database, "select" | "insert"> = db,
): Promise<void> {
  const once = await dedupeKey(tx, mail);
  if (!once) return;
  const { kind, ...data } = mail;
  await enqueueEmail(tx, {
    kind,
    dedupeKey: once.key,
    organizationId: once.organizationId,
    data,
  });
}

const cents = (amount: number, symbol: string) => `${(amount / 100).toFixed(2)} ${symbol}`;

function units(amount: bigint, networkKey: string, symbol: string): string {
  const { decimals } = getToken(networkKey as NetworkKey, symbol);
  const [whole, fraction = ""] = formatUnits(amount, decimals).split(".");
  return `${whole}.${fraction.padEnd(2, "0")} ${symbol}`;
}

/** The server does not know the reader's time zone, so the date names its own. */
export function formatDate(date: Date): string {
  const day = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
  return `${day} (UTC)`;
}

export function intervalLabel(seconds: number | null): string {
  if (!seconds || seconds <= 0) return "each billing period";
  const every = (n: number, unit: string) => (n === 1 ? `every ${unit}` : `every ${n} ${unit}s`);
  if (seconds < 3_600) return every(Math.max(1, Math.round(seconds / 60)), "minute");
  if (seconds < 86_400) return every(Math.round(seconds / 3_600), "hour");
  const days = Math.round(seconds / 86_400);
  if (days === 1) return "daily";
  if (days === 7) return "weekly";
  if (days >= 28 && days <= 31) return "monthly";
  if (days >= 365 && days <= 366) return "yearly";
  return every(days, "day");
}

/** What the next charge takes, with a coupon that still counts. */
async function readNextAmount(
  networkKey: string,
  manager: string,
  id: string,
): Promise<bigint> {
  const route = findRoute(networkKey, manager);
  if (!route) throw new Error(`No deployment for ${manager} on ${networkKey}`);
  const [sub, [discount, cycles]] = await Promise.all([
    readSubscription(route, BigInt(id)),
    route.client.readContract({
      address: route.manager,
      abi: SUBSCRIPTION_MANAGER_ABI,
      functionName: "subscriptionDiscounts",
      args: [BigInt(id)],
    }),
  ]);
  return cycles > 0n ? sub.amount - discount : sub.amount;
}

/** NULL when it cannot be known now: no amount is better than a wrong one. */
async function nextAmount(sub: Subscription): Promise<string | null> {
  let amount = sub.amount;
  // Only the contract knows how many discounted charges are left.
  if (sub.appliedCouponId) {
    amount = sub.onChainId
      ? await readNextAmount(sub.networkKey, sub.contractAddress, sub.onChainId).catch(() => null)
      : null;
  }
  return amount === null ? null : units(amount, sub.networkKey, sub.tokenSymbol);
}

async function prepare(mail: SubscriptionEmail): Promise<Prepared> {
  const [row] = await db
    .select({ subscription: subscriptions, product: products, customer: customers })
    .from(subscriptions)
    .innerJoin(products, eq(products.id, subscriptions.productId))
    .innerJoin(customers, eq(customers.id, subscriptions.customerId))
    .where(eq(subscriptions.id, mail.subscriptionId));
  if (!row) return { skip: "subscription is gone" };
  const { subscription, product, customer } = row;
  if (!customer.email || customer.deletedAt) return { skip: "customer has no mail address" };

  const { setting, category } = KINDS[mail.kind];
  if (!(await isNotificationEnabled(subscription.organizationId, setting))) {
    return { skip: "switched off by the merchant" };
  }
  if (category && !(await customerOptedIn(customer.id, category))) {
    return { skip: "customer unsubscribed" };
  }

  const branding = await loadEmailBranding(subscription.organizationId);
  const leave = category ? unsubscribeUrl(customer.id, category) : null;
  const portal = portalUrl(customer.id);
  const common = {
    productName: product.name,
    tokenSymbol: subscription.tokenSymbol,
    branding: { ...branding, unsubscribeUrl: leave },
  };

  const paymentId = mail.paymentId ?? subscription.lastPaymentId;
  const [payment] = paymentId
    ? await db.select().from(payments).where(eq(payments.id, paymentId))
    : [];
  const paid = payment ? cents(payment.amount, subscription.tokenSymbol) : null;
  const perPeriod = await nextAmount(subscription);
  const nextCharge = subscription.nextChargeDate && formatDate(subscription.nextChargeDate);

  const trialEndsAt = subscription.trialEndsAt ?? new Date();
  const signed = subscription.pendingPermitSignature;
  const firstCharge = signed
    ? units(
        BigInt(signed.priceSnapshot.amount) - BigInt(signed.intent.discountAmount ?? 0),
        signed.priceSnapshot.networkKey,
        signed.priceSnapshot.tokenSymbol,
      )
    : (perPeriod ?? product.name);

  let subject: string;
  let body: ReactElement;
  switch (mail.kind) {
    case "subscription-created":
      subject = `Your subscription to ${product.name} is active`;
      body = createElement(SubscriptionCreatedEmail, {
        ...common,
        amountLabel: perPeriod,
        intervalLabel: intervalLabel(subscription.intervalSeconds),
      });
      break;
    case "subscription-cancelled":
      subject = `Your subscription to ${product.name} has been cancelled`;
      body = createElement(SubscriptionCancelledEmail, common);
      break;
    case "payment-receipt":
      subject = `Payment receipt for ${product.name}`;
      body = createElement(PaymentReceiptEmail, {
        ...common,
        amountLabel: paid ?? perPeriod ?? product.name,
        nextChargeDate: nextCharge,
      });
      break;
    case "past-due-reminder":
      if (subscription.status !== "past_due") return { skip: "paid in the meantime" };
      subject = `Action required: ${product.name} payment failed`;
      body = createElement(PastDueReminderEmail, {
        ...common,
        amountLabel: perPeriod,
        fixUrl: portal,
      });
      break;
    case "renewal-reminder":
      if (subscription.status !== "active" || subscription.cancelAtPeriodEnd || !nextCharge) {
        return { skip: "will not renew" };
      }
      subject = `${product.name} renews on ${nextCharge}`;
      body = createElement(RenewalReminderEmail, {
        ...common,
        amountLabel: perPeriod,
        chargeDate: nextCharge,
        portalUrl: portal,
      });
      break;
    case "trial-started":
      subject = `Your trial of ${product.name} has started`;
      body = createElement(TrialStartedEmail, {
        ...common,
        amountLabel: firstCharge,
        firstChargeDate: formatDate(trialEndsAt),
        portalUrl: portal,
      });
      break;
    case "trial-ending-soon": {
      if (subscription.status !== "trialing") return { skip: "trial is over" };
      // A changed plan or wallet that takes over later: nothing was free.
      if (subscription.replacesSubscriptionId) {
        const chargeDate = formatDate(trialEndsAt);
        subject = `${product.name} renews on ${chargeDate}`;
        body = createElement(RenewalReminderEmail, {
          ...common,
          amountLabel: firstCharge,
          chargeDate,
          portalUrl: portal,
        });
        break;
      }
      const days = Math.max(0, Math.ceil((trialEndsAt.getTime() - Date.now()) / 86_400_000));
      const daysLeft = `${days} day${days === 1 ? "" : "s"}`;
      subject = `Your trial of ${product.name} ends in ${daysLeft}`;
      body = createElement(TrialEndingSoonEmail, {
        ...common,
        daysLeft,
        amountLabel: firstCharge,
        firstChargeDate: formatDate(trialEndsAt),
        portalUrl: portal,
      });
      break;
    }
    case "trial-converted":
      subject = `Your ${product.name} subscription is active`;
      body = createElement(TrialConvertedEmail, {
        ...common,
        amountLabel: paid ?? firstCharge,
        chargeDate: formatDate(payment?.createdAt ?? new Date()),
        nextChargeDate: nextCharge,
        txHash: payment?.txHash ?? null,
      });
      break;
    case "trial-conversion-failed": {
      const [session] = await db
        .select({ id: checkoutSessions.id })
        .from(checkoutSessions)
        .where(eq(checkoutSessions.subscriptionId, subscription.id))
        .orderBy(desc(checkoutSessions.createdAt))
        .limit(1);
      subject = `We couldn't start your subscription to ${product.name}`;
      body = createElement(TrialConversionFailedEmail, {
        ...common,
        reason: toFailureReason(mail.reason),
        restartUrl: session ? appUrl(`/checkout/restart/${session.id}`) : portal,
      });
      break;
    }
  }
  return {
    mail: {
      to: customer.email,
      subject,
      body,
      replyTo: branding.supportEmail,
      unsubscribeUrl: leave,
    },
  };
}

for (const kind of Object.keys(KINDS) as SubscriptionEmailKind[]) {
  registerEmailKind(kind, {
    prepare: (row) => prepare({ ...(row.data as Omit<SubscriptionEmail, "kind">), kind }),
  });
}
