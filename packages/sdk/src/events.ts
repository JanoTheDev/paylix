/**
 * What `data` holds for each webhook event. A copy of the server's list; a
 * test compares the two, so they cannot drift apart.
 *
 * `customerId` is always your own id for the customer. Amounts are integer
 * cents unless a comment says otherwise. Dates are ISO 8601.
 */

type Metadata = Record<string, string>;

interface SubscriptionRef {
  subscriptionId: string;
  /** `null` while the subscription is not on chain, for example a gift. */
  onChainId: string | null;
  customerId: string;
  metadata: Metadata;
}

interface TrialRef {
  subscriptionId: string;
  productId: string;
  customerId: string;
  trialEndsAt: string | null;
  metadata: Metadata;
}

interface RefundRequestRef {
  refundRequestId: string;
  paymentId: string;
  customerId: string;
  amount: number;
  metadata: Metadata;
}

export interface WebhookEventMap {
  /** A one-time payment is confirmed on chain. Fulfil the order now. */
  "payment.confirmed": {
    paymentId: string;
    checkoutId: string;
    productId: string;
    customerId: string;
    amount: number;
    fee: number;
    currency: string;
    chain: string;
    txHash: string;
    fromAddress: string;
    toAddress: string;
    metadata: Metadata;
  };
  "payment.refunded": {
    paymentId: string;
    refundId: string;
    customerId: string;
    amount: number;
    reason: string | null;
    txHash: string;
    metadata: Metadata;
  };
  "refund.requested": RefundRequestRef & { reason: string | null };
  "refund.approved": RefundRequestRef & { refundId: string; txHash: string };
  "refund.declined": RefundRequestRef & { merchantReason: string | null };
  /** For a gift, `gift` is `true` and the on-chain fields are `null`. */
  "subscription.created": SubscriptionRef & {
    checkoutId: string | null;
    productId: string;
    amount: number | null;
    currency: string | null;
    chain: string | null;
    /** Seconds between two charges. */
    interval: number | null;
    subscriberAddress: string | null;
    merchantAddress: string | null;
    txHash: string | null;
    gift: boolean;
    /** When a gift ends; `null` for a paid subscription. */
    expiresAt: string | null;
  };
  /** A renewal is confirmed on chain. */
  "subscription.charged": SubscriptionRef & {
    paymentId: string;
    amount: number;
    fee: number;
    txHash: string;
    /** `null` when the subscription has been cancelled in the meantime. */
    nextChargeDate: string | null;
  };
  /** A renewal could not be collected. Paylix tries again by itself. */
  "subscription.past_due": SubscriptionRef & {
    status: "past_due";
    reason: string | null;
  };
  "subscription.reactivated": SubscriptionRef & {
    status: "active";
    nextChargeDate: string | null;
  };
  "subscription.paused": SubscriptionRef & {
    status: "paused";
    pausedBy: "merchant" | "customer";
  };
  "subscription.resumed": SubscriptionRef & {
    status: "active";
    nextChargeDate: string | null;
  };
  "subscription.cancel_scheduled": SubscriptionRef & { cancelAt: string };
  /** The subscription ended and will not be charged again. */
  "subscription.cancelled": SubscriptionRef & {
    status: "cancelled";
    reason: string | null;
  };
  /** Another plan or wallet: `subscriptionId` replaces `previousSubscriptionId`. */
  "subscription.changed": SubscriptionRef & {
    previousSubscriptionId: string;
    productId: string;
    previousProductId: string;
    subscriberAddress: string;
    previousSubscriberAddress: string;
    nextChargeDate: string | null;
  };
  "subscription.trial_started": TrialRef & {
    checkoutId: string;
    subscriberAddress: string;
  };
  "subscription.trial_ending": TrialRef & { subscriberAddress: string };
  "subscription.trial_converted": SubscriptionRef & {
    subscriberAddress: string;
    merchantAddress: string;
    txHash: string;
  };
  "subscription.trial_conversion_failed": TrialRef & {
    status: "trial_conversion_failed";
    reason: string | null;
  };
  "subscription.trial_cancelled": TrialRef & {
    subscriberAddress: string;
    cancelledBy: "merchant" | "customer";
    cancelledAt: string;
  };
  "invoice.issued": {
    invoiceId: string;
    number: string;
    paymentId: string;
    /** `null` for a one-time payment. */
    subscriptionId: string | null;
    customerId: string;
    totalCents: number;
    currency: string;
    /** Page you can send to the customer. */
    hostedUrl: string;
    metadata: Metadata;
  };
  "invoice.email_sent": { invoiceId: string; number: string };
  "invoice.email_failed": {
    invoiceId: string;
    number: string;
    error: string | null;
  };
  "coupon.redeemed": {
    couponId: string;
    checkoutSessionId: string;
    discountCents: number;
    /** What is paid, in the token's smallest unit. */
    amount: string;
    /** Before the discount, in the token's smallest unit. */
    subtotalAmount: string | null;
    metadata: Metadata;
  };
  "checkout.expired": {
    checkoutId: string;
    productId: string;
    customerId: string | null;
    expiresAt: string;
    metadata: Metadata;
  };
  "payment_request.paid": {
    paymentRequestId: string;
    paymentId: string;
    checkoutId: string;
    customerId: string;
    amount: number;
    currency: string;
    chain: string;
    txHash: string;
  };
}

export type WebhookEventName = keyof WebhookEventMap;

/**
 * A verified webhook, as returned by `webhooks.parse`. Switch on `event` and
 * TypeScript knows the shape of `data`. Keep a `default` branch: a newer
 * server can send events this SDK version does not list.
 */
export type PaylixEvent = {
  [K in WebhookEventName]: {
    /** The same on every retry and replay: store it and skip repeats. */
    id: string;
    event: K;
    /** `false` for events from test mode. */
    livemode: boolean;
    /** When the event happened. */
    timestamp: string;
    data: WebhookEventMap[K];
  };
}[WebhookEventName];
