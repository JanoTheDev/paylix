/**
 * The public API in one place: webhook events, error codes and SDK methods.
 *
 * The webhook routes and senders, the dashboard's event picker, the docs, the
 * OpenAPI file and the tests all read these lists, so none can drift from the
 * others. The SDK ships without dependencies and keeps typed copies; its tests
 * compare them with this file.
 *
 * Plain data only: this file is imported by browser code.
 */

// ── Webhook events ─────────────────────────────────────────────────

const PAYMENT = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a01";
const CHECKOUT = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a02";
const PRODUCT = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a03";
const SUBSCRIPTION = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a04";
const INVOICE = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a05";
const REFUND = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a06";
const REFUND_REQUEST = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a07";
const COUPON = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a08";
const PAYMENT_REQUEST = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a09";
const OLD_SUBSCRIPTION = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a10";
const OLD_PRODUCT = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a11";
const CUSTOMER = "user_123";
const BUYER = "0x1111111111111111111111111111111111111111";
const NEW_BUYER = "0x3333333333333333333333333333333333333333";
const MERCHANT = "0x2222222222222222222222222222222222222222";
const TX = `0x${"ab".repeat(32)}`;
const NOW = "2026-01-15T12:00:00.000Z";
const NEXT = "2026-02-14T12:00:00.000Z";

export interface WebhookEventSpec {
  /** One sentence for docs and the event picker. */
  summary: string;
  /** Short name in the event picker. */
  label: string;
  /**
   * An example of `data`. Every key shown is always sent; `null` where there
   * is nothing to say. `customerId` is the merchant's own id for the customer,
   * never Paylix's UUID. Amounts are integer cents unless noted.
   */
  data: Record<string, unknown>;
}

/** Events a merchant can subscribe an endpoint to. */
export const WEBHOOK_EVENTS = {
  "payment.confirmed": {
    label: "Payment confirmed",
    summary: "A one-time payment is confirmed on chain. Fulfil the order now.",
    data: {
      paymentId: PAYMENT,
      checkoutId: CHECKOUT,
      productId: PRODUCT,
      customerId: CUSTOMER,
      amount: 1000,
      fee: 5,
      currency: "USDC",
      chain: "base",
      txHash: TX,
      fromAddress: BUYER,
      toAddress: MERCHANT,
      metadata: { orderId: "order_42" },
    },
  },
  "payment.refunded": {
    label: "Payment refunded",
    summary: "A refund of a payment was recorded.",
    data: {
      paymentId: PAYMENT,
      refundId: REFUND,
      customerId: CUSTOMER,
      amount: 500,
      reason: "requested_by_customer",
      txHash: TX,
      metadata: { orderId: "order_42" },
    },
  },
  "refund.requested": {
    label: "Refund requested",
    summary: "A customer asked for a refund in the portal.",
    data: {
      refundRequestId: REFUND_REQUEST,
      paymentId: PAYMENT,
      customerId: CUSTOMER,
      amount: 500,
      reason: "Ordered twice",
      metadata: { orderId: "order_42" },
    },
  },
  "refund.approved": {
    label: "Refund approved",
    summary: "You approved a refund request; the refund is recorded.",
    data: {
      refundRequestId: REFUND_REQUEST,
      refundId: REFUND,
      paymentId: PAYMENT,
      customerId: CUSTOMER,
      amount: 500,
      txHash: TX,
      metadata: { orderId: "order_42" },
    },
  },
  "refund.declined": {
    label: "Refund declined",
    summary: "You declined a refund request.",
    data: {
      refundRequestId: REFUND_REQUEST,
      paymentId: PAYMENT,
      customerId: CUSTOMER,
      amount: 500,
      merchantReason: "Outside the refund window",
      metadata: { orderId: "order_42" },
    },
  },
  "subscription.created": {
    label: "Subscription created",
    summary:
      "A subscription is running. For a gift, the on-chain fields are null and `gift` is true.",
    data: {
      subscriptionId: SUBSCRIPTION,
      onChainId: "42",
      checkoutId: CHECKOUT,
      productId: PRODUCT,
      customerId: CUSTOMER,
      amount: 1000,
      currency: "USDC",
      chain: "base",
      interval: 2_592_000,
      subscriberAddress: BUYER,
      merchantAddress: MERCHANT,
      txHash: TX,
      gift: false,
      expiresAt: null,
      metadata: { plan: "pro" },
    },
  },
  "subscription.charged": {
    label: "Subscription charged",
    summary: "A renewal is confirmed on chain.",
    data: {
      subscriptionId: SUBSCRIPTION,
      onChainId: "42",
      paymentId: PAYMENT,
      customerId: CUSTOMER,
      amount: 1000,
      fee: 5,
      txHash: TX,
      nextChargeDate: NEXT,
      metadata: { plan: "pro" },
    },
  },
  "subscription.past_due": {
    label: "Subscription past due",
    summary: "A renewal could not be collected. Paylix tries again by itself.",
    data: {
      subscriptionId: SUBSCRIPTION,
      onChainId: "42",
      customerId: CUSTOMER,
      status: "past_due",
      reason: "insufficient_funds",
      metadata: { plan: "pro" },
    },
  },
  "subscription.reactivated": {
    label: "Subscription reactivated",
    summary: "A past due subscription was paid and is active again.",
    data: {
      subscriptionId: SUBSCRIPTION,
      onChainId: "42",
      customerId: CUSTOMER,
      status: "active",
      nextChargeDate: NEXT,
      metadata: { plan: "pro" },
    },
  },
  "subscription.paused": {
    label: "Subscription paused",
    summary: "Charging is on hold.",
    data: {
      subscriptionId: SUBSCRIPTION,
      onChainId: "42",
      customerId: CUSTOMER,
      status: "paused",
      pausedBy: "merchant",
      metadata: { plan: "pro" },
    },
  },
  "subscription.resumed": {
    label: "Subscription resumed",
    summary: "Charging continues after a pause.",
    data: {
      subscriptionId: SUBSCRIPTION,
      onChainId: "42",
      customerId: CUSTOMER,
      status: "active",
      nextChargeDate: NEXT,
      metadata: { plan: "pro" },
    },
  },
  "subscription.cancel_scheduled": {
    label: "Cancellation scheduled",
    summary: "The subscription will end at `cancelAt`; it stays active until then.",
    data: {
      subscriptionId: SUBSCRIPTION,
      onChainId: "42",
      customerId: CUSTOMER,
      cancelAt: NEXT,
      metadata: { plan: "pro" },
    },
  },
  "subscription.cancelled": {
    label: "Subscription cancelled",
    summary: "The subscription ended and will not be charged again.",
    data: {
      subscriptionId: SUBSCRIPTION,
      onChainId: "42",
      customerId: CUSTOMER,
      status: "cancelled",
      reason: "scheduled",
      metadata: { plan: "pro" },
    },
  },
  "subscription.changed": {
    label: "Subscription changed",
    summary:
      "The customer moved to another plan or wallet. `subscriptionId` replaces `previousSubscriptionId`.",
    data: {
      subscriptionId: SUBSCRIPTION,
      previousSubscriptionId: OLD_SUBSCRIPTION,
      onChainId: "43",
      customerId: CUSTOMER,
      productId: PRODUCT,
      previousProductId: OLD_PRODUCT,
      subscriberAddress: NEW_BUYER,
      previousSubscriberAddress: BUYER,
      nextChargeDate: NEXT,
      metadata: { plan: "pro" },
    },
  },
  "subscription.trial_started": {
    label: "Trial started",
    summary: "A free trial began. Nothing has been charged.",
    data: {
      subscriptionId: SUBSCRIPTION,
      checkoutId: CHECKOUT,
      productId: PRODUCT,
      customerId: CUSTOMER,
      subscriberAddress: BUYER,
      trialEndsAt: NEXT,
      metadata: { plan: "pro" },
    },
  },
  "subscription.trial_ending": {
    label: "Trial ending",
    summary: "A trial ends soon and the first charge follows.",
    data: {
      subscriptionId: SUBSCRIPTION,
      productId: PRODUCT,
      customerId: CUSTOMER,
      subscriberAddress: BUYER,
      trialEndsAt: NEXT,
      metadata: { plan: "pro" },
    },
  },
  "subscription.trial_converted": {
    label: "Trial converted",
    summary: "The first charge after a trial is confirmed on chain.",
    data: {
      subscriptionId: SUBSCRIPTION,
      onChainId: "42",
      customerId: CUSTOMER,
      subscriberAddress: BUYER,
      merchantAddress: MERCHANT,
      txHash: TX,
      metadata: { plan: "pro" },
    },
  },
  "subscription.trial_conversion_failed": {
    label: "Trial conversion failed",
    summary: "A trial ended but the first charge could not be collected.",
    data: {
      subscriptionId: SUBSCRIPTION,
      productId: PRODUCT,
      customerId: CUSTOMER,
      status: "trial_conversion_failed",
      reason: "insufficient_funds",
      trialEndsAt: NOW,
      metadata: { plan: "pro" },
    },
  },
  "subscription.trial_cancelled": {
    label: "Trial cancelled",
    summary: "A trial was cancelled before the first charge.",
    data: {
      subscriptionId: SUBSCRIPTION,
      productId: PRODUCT,
      customerId: CUSTOMER,
      subscriberAddress: BUYER,
      trialEndsAt: NEXT,
      cancelledBy: "customer",
      cancelledAt: NOW,
      metadata: { plan: "pro" },
    },
  },
  "invoice.issued": {
    label: "Invoice issued",
    summary: "An invoice was created for a confirmed payment.",
    data: {
      invoiceId: INVOICE,
      number: "INV-000042",
      paymentId: PAYMENT,
      subscriptionId: null,
      customerId: CUSTOMER,
      totalCents: 1000,
      currency: "USDC",
      hostedUrl: "https://pay.example.com/i/Zk3v9Q",
      metadata: { orderId: "order_42" },
    },
  },
  "invoice.email_sent": {
    label: "Invoice email sent",
    summary: "The invoice was emailed to the customer.",
    data: { invoiceId: INVOICE, number: "INV-000042" },
  },
  "invoice.email_failed": {
    label: "Invoice email failed",
    summary: "The invoice could not be emailed.",
    data: {
      invoiceId: INVOICE,
      number: "INV-000042",
      error: "Mailbox does not exist",
    },
  },
  "coupon.redeemed": {
    label: "Coupon redeemed",
    summary:
      "A coupon was used. `amount` and `subtotalAmount` are strings in the token's smallest unit.",
    data: {
      couponId: COUPON,
      checkoutSessionId: CHECKOUT,
      discountCents: 250,
      amount: "7500000",
      subtotalAmount: "10000000",
      metadata: { orderId: "order_42" },
    },
  },
  "checkout.expired": {
    label: "Checkout expired",
    summary: "A checkout ran out of time without a payment.",
    data: {
      checkoutId: CHECKOUT,
      productId: PRODUCT,
      customerId: CUSTOMER,
      expiresAt: NOW,
      metadata: { orderId: "order_42" },
    },
  },
  "payment_request.paid": {
    label: "Payment request paid",
    summary: "A customer paid a bill you sent.",
    data: {
      paymentRequestId: PAYMENT_REQUEST,
      paymentId: PAYMENT,
      checkoutId: CHECKOUT,
      customerId: CUSTOMER,
      amount: 1000,
      currency: "USDC",
      chain: "base",
      txHash: TX,
    },
  },
} as const satisfies Record<string, WebhookEventSpec>;

export type WebhookEventName = keyof typeof WEBHOOK_EVENTS;
export const WEBHOOK_EVENT_NAMES = Object.keys(
  WEBHOOK_EVENTS,
) as [WebhookEventName, ...WebhookEventName[]];

export function isWebhookEventName(value: string): value is WebhookEventName {
  return Object.hasOwn(WEBHOOK_EVENTS, value);
}

/**
 * Alerts about the server itself. They go to the address the operator set, and
 * no team can subscribe to them: they carry wallet addresses and balances of
 * the whole installation.
 */
export const OPERATOR_EVENT_NAMES = [
  "system.relayer_balance_low",
  "system.keeper_balance_low",
  "system.keeper_failure_rate_high",
  "system.webhook_failure_rate_high",
  "system.unmatched_retry_queue_deep",
  "system.unmatched_event_abandoned",
  "system.trial_conversion_failure_rate_high",
  "system.trial_reauthorization_required",
  "system.backfill_gap",
] as const;
export type OperatorEventName = (typeof OPERATOR_EVENT_NAMES)[number];

/** What every delivery looks like. `id` is the same on every retry and replay. */
export interface WebhookEnvelope<T = Record<string, unknown>> {
  id: string;
  event: string;
  livemode: boolean;
  /** When the event happened, ISO 8601. */
  timestamp: string;
  data: T;
}

export const WEBHOOK_SIGNATURE_HEADER = "x-paylix-signature";

// ── Error codes ────────────────────────────────────────────────────

/**
 * Where a code can turn up. `api` codes are the ones a secret key can meet and
 * the only ones that are documented as stable.
 */
export type ErrorAudience = "api" | "checkout" | "portal" | "dashboard";

export interface ErrorCodeSpec {
  /** Usual HTTP status. */
  status: number;
  audience: ErrorAudience;
  /** What it means and what to do, for the docs. */
  meaning: string;
}

const api = (status: number, meaning: string): ErrorCodeSpec => ({
  status,
  audience: "api",
  meaning,
});
const internal = (
  audience: Exclude<ErrorAudience, "api">,
  status: number,
  meaning: string,
): ErrorCodeSpec => ({ status, audience, meaning });

export const API_ERROR_CODES = {
  // Every request
  unauthorized: api(401, "The API key is missing, wrong or revoked."),
  forbidden: api(403, "This key or role may not do this."),
  not_found: api(404, "Nothing with this id in this team and mode."),
  rate_limited: api(429, "Too many requests. Wait for Retry-After seconds."),
  internal_error: api(500, "Something failed on the server. Try again."),
  invalid_body: api(400, "The body is not valid JSON."),
  body_too_large: api(413, "The body is larger than the server accepts."),
  validation_failed: api(400, "A field or filter is missing or has a wrong value."),
  invalid_request: api(400, "The fields do not fit together."),
  invalid_idempotency_key: api(400, "The Idempotency-Key is longer than 255 characters."),
  idempotency_key_reused: api(409, "The Idempotency-Key was used for a different request."),
  idempotency_processing_timeout: api(
    503,
    "The first request with this Idempotency-Key is still running. Try again shortly.",
  ),

  idempotency_response_not_stored: api(
    409,
    "The request already succeeded. Its answer held a secret and was not kept.",
  ),
  chain_unavailable: api(503, "The network could not be reached. Try again."),

  // Checkout, products, links and coupons
  type_mismatch: api(400, "The product is of the other type: one-time or subscription."),
  token_not_accepted: api(409, "The contract on this network does not accept this token."),
  link_exhausted: api(409, "The payment link was used as often as it allows."),
  coupon_makes_free: api(409, "The coupon reduces the order to zero, which cannot be paid."),
  coupon_exhausted: api(409, "The coupon was used as often as it allows."),
  product_inactive: api(400, "The product is archived."),
  no_active_prices: api(400, "The product has no active price."),
  price_not_available: api(400, "The product has no price for this network and token."),
  network_unavailable: api(409, "This server does not offer this network."),
  payout_wallet_error: api(400, "No payout wallet is set for this network."),
  fee_unavailable: api(503, "The platform fee could not be read from the chain. Try again."),
  invalid_price: api(400, "The network, token or amount of a price is not valid."),
  invalid_url: api(400, "The URL is not allowed."),
  quantity_not_allowed: api(400, "The product does not accept a quantity above 1."),
  quantity_below_min: api(400, "The quantity is below the product's minimum."),
  quantity_above_max: api(400, "The quantity is above the product's maximum."),
  code_taken: api(409, "A coupon with this code already exists."),
  coupon_invalid: api(409, "The coupon does not exist or cannot be used here."),
  not_supported: api(409, "This combination is not supported."),
  zero_amount: api(409, "The discount reduces the order to zero, which cannot be paid."),
  awaiting_currency: api(409, "The buyer has not picked a currency yet."),
  invalid_currency: api(409, "The coupon does not fit the currency of the checkout."),
  invalid_state: api(409, "Not possible in the current state."),
  relay_in_flight: api(409, "A payment for this checkout is being sent."),
  session_expired: api(410, "The checkout has expired."),
  duplicate: api(409, "This has been recorded already."),
  blocked: api(403, "The customer is on the blocklist."),

  // Subscriptions
  invalid_status: api(409, "Not possible in the current status."),
  invalid_product: api(409, "The product is not a subscription."),
  missing_interval: api(409, "The subscription has no billing interval."),
  missing_period: api(409, "The subscription has no next charge date."),
  missing_on_chain_id: api(409, "The subscription is not on chain yet."),
  missing_signature: api(409, "The customer has to check out again; their signature is gone."),
  date_out_of_range: api(409, "The date is too far ahead or in the past."),
  not_in_trial: api(409, "The subscription is not in a trial."),
  not_failed_trial: api(409, "Only a failed trial can be tried again."),
  not_scheduled: api(409, "No cancellation is scheduled."),
  paused_by_other_party: api(403, "Only the side that paused the subscription can resume it."),
  same_wallet: api(400, "The subscription already uses this wallet."),
  cancel_failed: api(502, "The cancellation did not get through on chain. Try again."),

  // Refunds
  over_refund: api(409, "The refund is more than what is left of the payment."),
  refund_invalid: api(409, "The transfer does not match the payment."),
  tx_not_found: api(409, "The transaction is not on the network yet."),
  tx_reverted: api(409, "The transaction failed on chain."),
  missing_addresses: api(409, "The payment has no wallet addresses to check against."),
  payment_missing_addresses: api(409, "The payment has no wallet addresses to check against."),
  unsupported_token: api(409, "The token is not known on this network."),

  // Webhooks, portal links and the test faucet
  webhook_inactive: api(409, "The endpoint is switched off."),
  event_not_subscribed: api(409, "The endpoint is not subscribed to this event."),
  portal_not_configured: api(500, "The server has no secret to sign portal links with."),
  live_mode_not_supported: api(400, "Only possible with a test key."),
  amount_too_large: api(400, "More than the faucet gives at once."),
  wallet_already_funded: api(429, "This wallet got test money recently."),
  global_limit_exceeded: api(429, "The faucet has given out its limit for now."),

  // The checkout page
  checkout_token_required: internal("checkout", 401, "Open the checkout link again."),
  session_not_found: internal("checkout", 404, "The checkout does not exist."),
  session_not_payable: internal("checkout", 409, "The checkout can no longer be paid."),
  session_already_relayed: internal("checkout", 409, "The payment was already sent."),
  session_currency_locked: internal("checkout", 409, "The currency can no longer be changed."),
  currency_not_selected: internal("checkout", 409, "Pick a currency first."),
  invalid_network_key: internal("checkout", 400, "Unknown network."),
  invalid_token_symbol: internal("checkout", 400, "Unknown token."),
  invalid_buyer: internal("checkout", 400, "The wallet address is not valid."),
  invalid_interval: internal("checkout", 400, "The product has no billing interval."),
  email_required: internal("checkout", 400, "A trial needs an email address."),
  disposable_email: internal("checkout", 400, "Use a permanent email address."),
  duplicate_subscription: internal("checkout", 409, "This customer already has this subscription."),
  deadline_passed: internal("checkout", 400, "The signature has expired."),
  deadline_out_of_window: internal("checkout", 400, "The signature is valid for too long."),
  scheme_not_supported: internal("checkout", 400, "The token cannot be paid this way."),
  fee_ceiling_missing: internal("checkout", 409, "Start the checkout again."),
  fee_ceiling_invalid: internal("checkout", 409, "Start the checkout again."),
  fee_above_signed_max: internal("checkout", 409, "The fee changed. Start the checkout again."),
  max_fee_bps_mismatch: internal("checkout", 409, "The fee changed. Start the checkout again."),
  wallet_inactive: internal("checkout", 400, "The wallet has no history, so it cannot start a trial."),
  trial_unavailable: internal("checkout", 409, "The free trial is not available to this buyer."),
  trial_signature_too_short: internal("checkout", 400, "The signature ends before the trial can be charged."),
  invalid_signature: internal("checkout", 400, "The signature does not fit the wallet or the amount."),
  insufficient_balance: internal("checkout", 409, "The wallet does not hold enough of the token."),
  approval_required: internal("checkout", 409, "Approve the token first."),
  country_required: internal("checkout", 409, "Pick a country first."),
  gasless_unavailable: internal("checkout", 503, "Payments are paused. Nothing was charged."),
  contracts_outdated: internal("checkout", 503, "The server's contracts are too old for this payment."),
  network_unreachable: internal("checkout", 503, "The network could not be reached. Nothing was charged."),
  faucet_unavailable: internal("checkout", 503, "The test faucet is not set up."),
  relay_failed: internal("checkout", 502, "The payment could not be sent. Nothing was charged."),

  // The customer portal
  invalid_token: internal("portal", 401, "The portal link has expired."),
  invalid_cap: internal("portal", 400, "The spending limit is not valid."),
  permit_below_cap: internal("portal", 400, "The approval is lower than the limit."),
  permit_too_large: internal("portal", 400, "The approval is higher than needed."),
  deployment_mismatch: internal("portal", 409, "The subscription is on an older contract."),
  not_onchain: internal("portal", 409, "The subscription is not on chain yet."),
  primary_wallet: internal("portal", 409, "The main wallet cannot be removed."),

  // The dashboard
  no_active_team: internal("dashboard", 400, "Pick a team first."),
  no_active_org: internal("dashboard", 400, "Pick a team first."),
  csrf_rejected: internal("dashboard", 403, "The request came from another site."),
  invalid_mode: internal("dashboard", 400, "Mode is test or live."),
  invalid_wallet: internal("dashboard", 400, "The wallet address is not valid."),
  invalid_xpub: internal("dashboard", 400, "The public key is not valid."),
  missing_wallet: internal("dashboard", 400, "No payout wallet is set."),
  missing_email: internal("dashboard", 400, "The customer has no email address."),
  missing_file: internal("dashboard", 400, "No file was sent."),
  file_too_large: internal("dashboard", 413, "The file is too large."),
  unsupported_file_type: internal("dashboard", 415, "This file type is not accepted."),
  confirmation_required: internal("dashboard", 400, "Confirm first."),
  sole_owner: internal("dashboard", 409, "Hand the team to another owner first."),
} as const satisfies Record<string, ErrorCodeSpec>;

export type ApiErrorCode = keyof typeof API_ERROR_CODES;

// ── SDK methods and the routes behind them ─────────────────────────

export type HttpVerb = "GET" | "POST" | "PATCH" | "DELETE";

export interface ApiOperation {
  verb: HttpVerb;
  /** Path below the server's address; `{id}` is filled in. */
  path: string;
  /** Page of the docs it belongs to. */
  group:
    | "checkout"
    | "subscriptions"
    | "payments"
    | "customers"
    | "products"
    | "payment-links"
    | "payment-requests"
    | "coupons"
    | "blocklist"
    | "webhooks"
    | "test";
  summary: string;
  /**
   * The answer: `array` is a bare JSON array, a word is the key that holds the
   * array in `{ <key>: [...], has_more }`. Lists take limit, starting_after,
   * created_after and created_before. A bare array has no room for has_more:
   * a page of `limit` rows means there may be more.
   */
  list?: "array" | (string & {});
  /**
   * The route honours Idempotency-Key: the same key and request give the first
   * answer again and nothing happens twice.
   */
  idempotent?: true;
}

/**
 * Every method of the SDK. Each path has a real route that accepts a secret
 * key; an unknown id, or one of another team, is a 404.
 */
export const SDK_METHODS = {
  // Checkout
  createCheckout: { verb: "POST", path: "/api/checkout", group: "checkout", summary: "Create a checkout for a product.", idempotent: true },
  getCheckout: { verb: "GET", path: "/api/checkout/{id}", group: "checkout", summary: "Read a checkout, for example on your success page." },
  applyCouponToCheckout: { verb: "POST", path: "/api/checkout/{id}/apply-coupon", group: "checkout", summary: "Apply a coupon to an open checkout.", idempotent: true },
  removeCouponFromCheckout: { verb: "DELETE", path: "/api/checkout/{id}/apply-coupon", group: "checkout", summary: "Remove the coupon from an open checkout." },

  // Subscriptions
  createSubscription: { verb: "POST", path: "/api/checkout", group: "subscriptions", summary: "Create a checkout for a subscription product.", idempotent: true },
  getSubscription: { verb: "GET", path: "/api/subscriptions/{id}", group: "subscriptions", summary: "Read a subscription." },
  listSubscriptions: { verb: "GET", path: "/api/subscriptions", group: "subscriptions", summary: "List subscriptions, newest first.", list: "array" },
  giftSubscription: { verb: "POST", path: "/api/subscriptions/gift", group: "subscriptions", summary: "Give a subscription without a payment.", idempotent: true },
  cancelSubscription: { verb: "POST", path: "/api/subscriptions/{id}/cancel-gasless", group: "subscriptions", summary: "Cancel a subscription now.", idempotent: true },
  scheduleSubscriptionCancellation: { verb: "POST", path: "/api/subscriptions/{id}/cancel", group: "subscriptions", summary: "Cancel at the end of the paid period.", idempotent: true },
  resumeSubscriptionSchedule: { verb: "POST", path: "/api/subscriptions/{id}/resume-schedule", group: "subscriptions", summary: "Undo a scheduled cancellation.", idempotent: true },
  pauseSubscription: { verb: "POST", path: "/api/subscriptions/{id}/pause", group: "subscriptions", summary: "Stop charging until resumed.", idempotent: true },
  resumeSubscription: { verb: "POST", path: "/api/subscriptions/{id}/resume", group: "subscriptions", summary: "Continue charging after a pause.", idempotent: true },
  changeSubscriptionPlan: { verb: "POST", path: "/api/subscriptions/{id}/change-plan", group: "subscriptions", summary: "Create a link where the customer signs for another product.", idempotent: true },
  updateSubscriptionWallet: { verb: "POST", path: "/api/subscriptions/{id}/update-wallet", group: "subscriptions", summary: "Create a link where the customer signs with another wallet.", idempotent: true },
  extendTrial: { verb: "POST", path: "/api/subscriptions/{id}/extend-trial", group: "subscriptions", summary: "Add days to a trial.", idempotent: true },
  cancelTrial: { verb: "POST", path: "/api/subscriptions/{id}/cancel-trial", group: "subscriptions", summary: "End a trial without charging.", idempotent: true },
  retryTrial: { verb: "POST", path: "/api/subscriptions/{id}/retry-trial", group: "subscriptions", summary: "Try the first charge of a failed trial again.", idempotent: true },
  compCharge: { verb: "POST", path: "/api/subscriptions/{id}/comp-charge", group: "subscriptions", summary: "Give one period for free.", idempotent: true },
  rescheduleSubscription: { verb: "POST", path: "/api/subscriptions/{id}/reschedule", group: "subscriptions", summary: "Move the next charge to another date.", idempotent: true },

  // Payments and refunds
  verifyPayment: { verb: "GET", path: "/api/payments/{id}", group: "payments", summary: "Check that a payment is confirmed." },
  getPayment: { verb: "GET", path: "/api/payments/{id}", group: "payments", summary: "Read a payment." },
  listPayments: { verb: "GET", path: "/api/payments", group: "payments", summary: "List payments, newest first.", list: "array" },
  refundPayment: { verb: "POST", path: "/api/payments/{id}/refund", group: "payments", summary: "Record a refund you sent from your wallet.", idempotent: true },
  listRefunds: { verb: "GET", path: "/api/refunds", group: "payments", summary: "List refunds, newest first.", list: "refunds" },
  listRefundRequests: { verb: "GET", path: "/api/refund-requests", group: "payments", summary: "List refund requests from customers, newest first.", list: "array" },
  listInvoices: { verb: "GET", path: "/api/invoices", group: "payments", summary: "List invoices, newest first.", list: "invoices" },

  // Customers. `{id}` is either your own customer id or Paylix's.
  createCustomer: { verb: "POST", path: "/api/customers", group: "customers", summary: "Create a customer.", idempotent: true },
  getCustomer: { verb: "GET", path: "/api/customers/{id}", group: "customers", summary: "Read a customer with payments, subscriptions and invoices." },
  listCustomers: { verb: "GET", path: "/api/customers", group: "customers", summary: "List customers, newest first.", list: "customers" },
  updateCustomer: { verb: "PATCH", path: "/api/customers/{id}", group: "customers", summary: "Change the fields you send." },
  deleteCustomer: { verb: "POST", path: "/api/customers/{id}/delete", group: "customers", summary: "Delete a customer; payments and invoices stay.", idempotent: true },
  getCustomerPortal: { verb: "GET", path: "/api/customers/{id}", group: "customers", summary: "Read the data behind the customer portal." },
  createPortalSession: { verb: "GET", path: "/api/customers/{id}/portal-url", group: "customers", summary: "Create a link to the customer portal." },
  listCustomerInvoices: { verb: "GET", path: "/api/customers/{id}/invoices", group: "customers", summary: "List a customer's invoices, newest first.", list: "invoices" },

  // Products
  createProduct: { verb: "POST", path: "/api/products", group: "products", summary: "Create a product with its prices.", idempotent: true },
  getProduct: { verb: "GET", path: "/api/products/{id}", group: "products", summary: "Read a product with its prices." },
  listProducts: { verb: "GET", path: "/api/products", group: "products", summary: "List products with their prices.", list: "array" },
  updateProduct: { verb: "PATCH", path: "/api/products/{id}", group: "products", summary: "Change the fields you send." },

  // Payment links
  createPaymentLink: { verb: "POST", path: "/api/payment-links", group: "payment-links", summary: "Create a link that can be paid many times.", idempotent: true },
  getPaymentLink: { verb: "GET", path: "/api/payment-links/{id}", group: "payment-links", summary: "Read a payment link." },
  listPaymentLinks: { verb: "GET", path: "/api/payment-links", group: "payment-links", summary: "List payment links, newest first.", list: "array" },
  updatePaymentLink: { verb: "PATCH", path: "/api/payment-links/{id}", group: "payment-links", summary: "Change the fields you send." },
  archivePaymentLink: { verb: "DELETE", path: "/api/payment-links/{id}", group: "payment-links", summary: "Switch a payment link off." },

  // Payment requests
  createPaymentRequest: { verb: "POST", path: "/api/payment-requests", group: "payment-requests", summary: "Send a customer a bill.", idempotent: true },
  getPaymentRequest: { verb: "GET", path: "/api/payment-requests/{id}", group: "payment-requests", summary: "Read a payment request." },
  listPaymentRequests: { verb: "GET", path: "/api/payment-requests", group: "payment-requests", summary: "List payment requests, newest first.", list: "paymentRequests" },
  voidPaymentRequest: { verb: "POST", path: "/api/payment-requests/{id}/void", group: "payment-requests", summary: "Withdraw an unpaid payment request.", idempotent: true },

  // Coupons and blocklist
  createCoupon: { verb: "POST", path: "/api/coupons", group: "coupons", summary: "Create a coupon.", idempotent: true },
  listCoupons: { verb: "GET", path: "/api/coupons", group: "coupons", summary: "List coupons, newest first.", list: "array" },
  archiveCoupon: { verb: "DELETE", path: "/api/coupons/{id}", group: "coupons", summary: "Switch a coupon off." },
  listBlocklist: { verb: "GET", path: "/api/blocklist", group: "blocklist", summary: "List blocked wallets, emails and countries.", list: "array" },
  addBlocklistEntry: { verb: "POST", path: "/api/blocklist", group: "blocklist", summary: "Block a wallet, email or country.", idempotent: true },
  removeBlocklistEntry: { verb: "DELETE", path: "/api/blocklist/{id}", group: "blocklist", summary: "Unblock a wallet, email or country." },

  // Webhooks
  createWebhook: { verb: "POST", path: "/api/webhooks", group: "webhooks", summary: "Register an endpoint. The only answer that holds its secret.", idempotent: true },
  getWebhook: { verb: "GET", path: "/api/webhooks/{id}", group: "webhooks", summary: "Read an endpoint." },
  listWebhooks: { verb: "GET", path: "/api/webhooks", group: "webhooks", summary: "List endpoints, newest first.", list: "array" },
  updateWebhook: { verb: "PATCH", path: "/api/webhooks/{id}", group: "webhooks", summary: "Change the fields you send." },
  rotateWebhookSecret: { verb: "POST", path: "/api/webhooks/{id}/rotate-secret", group: "webhooks", summary: "Get a new secret. The old one signs along for 24 hours.", idempotent: true },
  deleteWebhook: { verb: "DELETE", path: "/api/webhooks/{id}", group: "webhooks", summary: "Delete an endpoint." },
  listWebhookDeliveries: { verb: "GET", path: "/api/webhooks/{id}/deliveries", group: "webhooks", summary: "List what was sent to an endpoint, newest first.", list: "deliveries" },
  sendTestWebhook: { verb: "POST", path: "/api/webhooks/{id}/send-test", group: "webhooks", summary: "Send an example event to an endpoint.", idempotent: true },
  replayWebhookDelivery: { verb: "POST", path: "/api/webhooks/deliveries/{id}/replay", group: "webhooks", summary: "Send a past delivery again.", idempotent: true },

  // Test mode
  testFaucet: { verb: "POST", path: "/api/test/faucet", group: "test", summary: "Get test USDC. Test keys only.", idempotent: true },
} as const satisfies Record<string, ApiOperation>;

export type SdkMethod = keyof typeof SDK_METHODS;
