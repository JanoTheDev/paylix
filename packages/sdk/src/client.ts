import type {
  PaylixConfig,
  CreateCheckoutParams,
  CreateCheckoutResult,
  Checkout,
  ChangeSubscriptionPlanParams,
  RequestConfig,
  ListParams,
  ListCustomersResult,
  ListInvoicesResult,
  CreateSubscriptionParams,
  CreateSubscriptionResult,
  CancelSubscriptionParams,
  UpdateSubscriptionWalletParams,
  VerifyPaymentParams,
  VerifyPaymentResult,
  CustomerPortalParams,
  CustomerPortalResult,
  CreatePortalSessionParams,
  CreatePortalSessionResult,
  ListCustomerInvoicesParams,
  ListCustomerInvoicesResult,
  CreateCustomerParams,
  UpdateCustomerParams,
  Customer,
  CustomerDetail,
  DeleteCustomerOptions,
  DeleteCustomerResult,
  CreateProductParams,
  UpdateProductParams,
  Product,
  NetworkConfig,
  PaymentSummary,
  ListPaymentsParams,
  SubscriptionSummary,
  ListSubscriptionsParams,
  Webhook,
  CreateWebhookParams,
  UpdateWebhookParams,
} from "./types";
import { NETWORKS } from "./networks";
import { createCheckout, getCheckout } from "./checkout";
import { createSubscription, cancelSubscription, changeSubscriptionPlan, updateSubscriptionWallet } from "./subscription";
import { verifyPayment } from "./verify";
import { getCustomerPortal } from "./portal";
import { createPortalSession, listCustomerInvoices, listInvoices } from "./invoices";
import { webhooks } from "./webhooks";
import {
  createCustomer,
  getCustomer,
  listCustomers,
  updateCustomer,
  deleteCustomer,
} from "./customers";
import {
  createProduct,
  updateProduct,
  listProducts,
  getProduct,
} from "./products";
import { listPayments, getPayment } from "./payments";
import { getSubscription, listSubscriptions } from "./subscriptions";
import {
  listWebhooks,
  createWebhook,
  getWebhook,
  updateWebhook,
  deleteWebhook,
  replayWebhookDelivery,
  sendTestWebhook,
  listWebhookDeliveries,
  rotateWebhookSecret,
  type ListWebhookDeliveriesParams,
  type ListWebhookDeliveriesResult,
  type RotateWebhookSecretResult,
  type ReplayWebhookDeliveryResult,
  type SendTestWebhookResult,
} from "./webhook-management";
import { faucet, type FaucetParams, type FaucetResult } from "./test";
import {
  createPaymentLink,
  listPaymentLinks,
  archivePaymentLink,
  getPaymentLink,
  updatePaymentLink,
  type CreatePaymentLinkParams,
  type CreatePaymentLinkResult,
  type PaymentLink,
  type UpdatePaymentLinkParams,
} from "./payment-links";
import {
  createPaymentRequest,
  getPaymentRequest,
  listPaymentRequests,
  voidPaymentRequest,
  type CreatePaymentRequestParams,
  type ListPaymentRequestsParams,
  type ListPaymentRequestsResult,
  type PaymentRequest,
} from "./payment-requests";
import {
  createCoupon,
  listCoupons,
  archiveCoupon,
  applyCouponToCheckout,
  removeCouponFromCheckout,
  type Coupon,
  type CreateCouponParams,
  type ApplyCouponResult,
} from "./coupons";
import {
  listBlocklist,
  addBlocklistEntry,
  removeBlocklistEntry,
  type BlocklistEntry,
  type AddBlocklistEntryParams,
} from "./blocklist";
import {
  giftSubscription,
  scheduleSubscriptionCancellation,
  resumeSubscriptionSchedule,
  type GiftSubscriptionParams,
  type GiftedSubscription,
} from "./subscription-schedule";
import {
  refundPayment,
  listRefunds,
  listRefundRequests,
  type ListRefundsResult,
  type ListRefundRequestsParams,
  type RefundRequest,
  type RefundPaymentParams,
  type Refund,
} from "./refunds";
import {
  extendTrial,
  cancelTrial,
  retryTrial,
  pauseSubscription,
  resumeSubscription,
  compCharge,
  rescheduleSubscription,
} from "./admin";

/**
 * Paylix API client.
 *
 * **Server-side only.** Every method authenticates with an `sk_` secret
 * key, which grants full access to your organization. Instantiate it in
 * server code — an API route, a job, a server component — and read the key
 * from the environment. The constructor throws on a `pk_` key: no endpoint
 * accepts one.
 *
 * Amounts are **integer cents** (`1000` is $10.00) unless a field says
 * otherwise. The ones that do are product prices and checkout totals, which are
 * strings in the token's smallest unit, and the test faucet.
 *
 * Every method that sends a `POST` takes `{ idempotencyKey }` as its last
 * argument.
 *
 * Every failure throws a {@link PaylixError} carrying `status`, `code`, and
 * the parsed response `body`.
 *
 * @example
 * ```ts
 * import { Paylix } from '@paylix/sdk'
 *
 * const paylix = new Paylix({
 *   apiKey: process.env.PAYLIX_SECRET_KEY!,
 *   backendUrl: 'https://pay.example.com',
 * })
 *
 * const { checkoutUrl } = await paylix.createCheckout({
 *   productId: '7f0c1d5e-3a52-4d0c-9b55-0a5a4f0c9b11',
 * })
 * ```
 */
export class Paylix {
  private declare readonly config: PaylixConfig;
  /** Webhook signature verification. Isomorphic; no Node builtins. */
  public webhooks = webhooks;

  constructor(config: PaylixConfig) {
    if (!config.apiKey) throw new Error("Paylix: apiKey is required");
    // A key read from a file often ends in a line break.
    const apiKey = config.apiKey.trim();
    // Checked here because fetch would quote the whole key in its error.
    if (!/^[\x21-\x7e]+$/.test(apiKey)) {
      throw new Error("Paylix: apiKey holds a space, a line break or another character no key has");
    }
    if (apiKey.startsWith("pk_")) {
      throw new Error(
        "Paylix: this is a publishable key (pk_), which no endpoint accepts. Use a secret key (sk_), on your server only.",
      );
    }
    if (!config.backendUrl) throw new Error("Paylix: backendUrl is required");
    if (config.network !== undefined && !NETWORKS[config.network]) {
      throw new Error(`Paylix: unsupported network "${config.network}"`);
    }
    // Not enumerable, so that logging the client does not print the key.
    Object.defineProperty(this, "config", { value: { ...config, apiKey } });
  }

  /**
   * Display metadata (explorer URL, public RPC, chain ID) for the
   * configured default network, or `undefined` when `network` was omitted.
   *
   * Informational only — it does not select the chain a checkout settles
   * on. Pass `networkKey` per call for that.
   */
  get network(): NetworkConfig | undefined {
    return this.config.network ? NETWORKS[this.config.network] : undefined;
  }

  // ── Checkout & subscriptions ──────────────────────────────────────

  /**
   * Creates a hosted checkout session for a one-time product and returns
   * the URL to redirect the buyer to.
   */
  async createCheckout(params: CreateCheckoutParams, options?: RequestConfig): Promise<CreateCheckoutResult> {
    return createCheckout(this.config, params, options);
  }

  /** Fetches one checkout, by the `checkoutId` from `createCheckout`. */
  async getCheckout(id: string): Promise<Checkout> {
    return getCheckout(this.config, id);
  }

  /**
   * Creates a hosted checkout session for a recurring product.
   *
   * `checkoutId` is the *session* id, not the on-chain subscription id —
   * the latter is assigned when the buyer completes the flow and arrives
   * via the `subscription.created` webhook. With a trial nothing is charged
   * up front.
   */
  async createSubscription(params: CreateSubscriptionParams, options?: RequestConfig): Promise<CreateSubscriptionResult> {
    return createSubscription(this.config, params, options);
  }

  /**
   * Cancels a subscription immediately via the gasless relay. Use
   * `scheduleSubscriptionCancellation` to let the customer keep access
   * until the end of the period they already paid for.
   */
  async cancelSubscription(params: CancelSubscriptionParams, options?: RequestConfig): Promise<void> {
    return cancelSubscription(this.config, params, options);
  }

  /**
   * Moves a subscription to another wallet. Nothing changes until the customer
   * opens the returned `checkoutUrl` and signs there with the new wallet.
   */
  async updateSubscriptionWallet(params: UpdateSubscriptionWalletParams, options?: RequestConfig): Promise<CreateCheckoutResult> {
    return updateSubscriptionWallet(this.config, params, options);
  }

  /**
   * Schedules cancellation at the end of the current billing period. The
   * subscription stays `active` until then.
   */
  async scheduleSubscriptionCancellation(subscriptionId: string, options?: RequestConfig): Promise<{ cancelAt: string }> {
    return scheduleSubscriptionCancellation(this.config, subscriptionId, options);
  }

  /** Undoes a pending period-end cancellation so billing continues. */
  async resumeSubscriptionSchedule(subscriptionId: string, options?: RequestConfig): Promise<void> {
    return resumeSubscriptionSchedule(this.config, subscriptionId, options);
  }

  /** Grants a subscription with no payment method and no on-chain charge. */
  async giftSubscription(params: GiftSubscriptionParams, options?: RequestConfig): Promise<GiftedSubscription> {
    return giftSubscription(this.config, params, options);
  }

  /** Lists subscriptions, newest first. Filter by customer, status, or metadata. */
  async listSubscriptions(params?: ListSubscriptionsParams): Promise<SubscriptionSummary[]> {
    return listSubscriptions(this.config, params);
  }

  /** Fetches one subscription. */
  async getSubscription(id: string): Promise<SubscriptionSummary> {
    return getSubscription(this.config, id);
  }

  /** Stops charging until `resumeSubscription`. */
  async pauseSubscription(subscriptionId: string, options?: RequestConfig): Promise<void> {
    return pauseSubscription(this.config, subscriptionId, options);
  }

  /** Continues charging after your own pause. A pause by the customer is theirs to end. */
  async resumeSubscription(subscriptionId: string, options?: RequestConfig): Promise<void> {
    return resumeSubscription(this.config, subscriptionId, options);
  }

  /**
   * Moves a subscription to another product. Nothing changes until the customer
   * opens the returned `checkoutUrl` and signs there.
   */
  async changeSubscriptionPlan(params: ChangeSubscriptionPlanParams, options?: RequestConfig): Promise<CreateCheckoutResult> {
    return changeSubscriptionPlan(this.config, params, options);
  }

  // ── Payments ──────────────────────────────────────────────────────

  /**
   * Confirms a payment settled. Call this from your success handler rather
   * than trusting the redirect — `verified` is only `true` once the
   * indexer has seen the on-chain event at the configured confirmation
   * depth.
   */
  async verifyPayment(params: VerifyPaymentParams): Promise<VerifyPaymentResult> {
    return verifyPayment(this.config, params);
  }

  /** Lists payments, newest first. Filter by customer, status, or metadata. */
  async listPayments(params?: ListPaymentsParams): Promise<PaymentSummary[]> {
    return listPayments(this.config, params);
  }

  /**
   * Fetches one payment.
   *
   * The same as `verifyPayment`: both read one endpoint. `listPayments` has
   * the customer's name and email as well.
   */
  async getPayment(id: string): Promise<VerifyPaymentResult> {
    return getPayment(this.config, id);
  }

  /**
   * Records a refund you have already broadcast on-chain. Paylix is
   * non-custodial and never moves funds on your behalf.
   */
  async refundPayment(params: RefundPaymentParams, options?: RequestConfig): Promise<Refund> {
    return refundPayment(this.config, params, options);
  }

  /** Lists recorded refunds, newest first. */
  async listRefunds(params?: ListParams): Promise<ListRefundsResult> {
    return listRefunds(this.config, params);
  }

  /** Lists the refunds customers asked for in the portal, newest first. */
  async listRefundRequests(params?: ListRefundRequestsParams): Promise<RefundRequest[]> {
    return listRefundRequests(this.config, params);
  }

  // ── Customers ─────────────────────────────────────────────────────

  /** Creates a customer record. */
  async createCustomer(params: CreateCustomerParams, options?: RequestConfig): Promise<Customer> {
    return createCustomer(this.config, params, options);
  }

  /**
   * Fetches a customer along with their payments, subscriptions, and
   * invoices.
   */
  async getCustomer(id: string): Promise<CustomerDetail> {
    return getCustomer(this.config, id);
  }

  /** Lists customers, newest first. */
  async listCustomers(params?: ListParams): Promise<ListCustomersResult> {
    return listCustomers(this.config, params);
  }

  /** Updates a customer in place. Only the fields you pass are changed. */
  async updateCustomer(id: string, params: UpdateCustomerParams): Promise<Customer> {
    return updateCustomer(this.config, id, params);
  }

  /**
   * Deletes a customer. Payments and invoices stay for your books. With
   * `{ erase: true }` the personal data is removed too, for good.
   */
  async deleteCustomer(id: string, options?: DeleteCustomerOptions): Promise<DeleteCustomerResult> {
    return deleteCustomer(this.config, id, options);
  }

  /** Fetches the data behind the hosted customer portal for one customer. */
  async getCustomerPortal(params: CustomerPortalParams): Promise<CustomerPortalResult> {
    return getCustomerPortal(this.config, params);
  }

  /**
   * Create a signed URL to the hosted customer portal. Redirect the
   * customer to this URL so they can view their payments, subscriptions,
   * and invoices without needing a Paylix login.
   */
  async createPortalSession(params: CreatePortalSessionParams): Promise<CreatePortalSessionResult> {
    return createPortalSession(this.config, params);
  }

  /**
   * List all invoices for a customer. Each entry includes public URLs
   * for the hosted invoice page, the on-demand invoice PDF, and the
   * on-demand receipt PDF — pass these URLs directly to your customer.
   */
  async listCustomerInvoices(params: ListCustomerInvoicesParams): Promise<ListCustomerInvoicesResult> {
    return listCustomerInvoices(this.config, params);
  }

  /** Lists all invoices, newest first. */
  async listInvoices(params?: ListParams): Promise<ListInvoicesResult> {
    return listInvoices(this.config, params);
  }

  // ── Products ──────────────────────────────────────────────────────

  /**
   * Creates a product and its per-network prices. `prices[].amount` is a
   * whole number in
   * the token's smallest unit, as a string: `"10000000"` is 10 USDC where USDC has
   * 6 decimals.
   */
  async createProduct(params: CreateProductParams, options?: RequestConfig): Promise<Product> {
    return createProduct(this.config, params, options);
  }

  /** Fetches one product with its prices. */
  async getProduct(id: string): Promise<Product> {
    return getProduct(this.config, id);
  }

  /** Updates a product in place. Only the fields you pass are changed. */
  async updateProduct(id: string, params: UpdateProductParams): Promise<Product> {
    return updateProduct(this.config, id, params);
  }

  /** Lists products with their prices, oldest first, 100 at a time unless `limit` says otherwise. */
  async listProducts(params?: ListParams): Promise<Product[]> {
    return listProducts(this.config, params);
  }

  // ── Payment links ─────────────────────────────────────────────────

  /** Creates a reusable hosted payment link for a product. */
  async createPaymentLink(params: CreatePaymentLinkParams, options?: RequestConfig): Promise<CreatePaymentLinkResult> {
    return createPaymentLink(this.config, params, options);
  }

  /** Lists payment links, archived ones too, newest first, 100 at a time unless `limit` says otherwise. */
  async listPaymentLinks(params?: ListParams): Promise<PaymentLink[]> {
    return listPaymentLinks(this.config, params);
  }

  /** Fetches a single payment link by id. */
  async getPaymentLink(id: string): Promise<PaymentLink> {
    return getPaymentLink(this.config, id);
  }

  /** Updates a payment link in place. */
  async updatePaymentLink(id: string, params: UpdatePaymentLinkParams): Promise<PaymentLink> {
    return updatePaymentLink(this.config, id, params);
  }

  /** Deactivates a payment link. The URL stops accepting new payments. */
  async archivePaymentLink(id: string): Promise<void> {
    return archivePaymentLink(this.config, id);
  }

  // ── Payment requests ──────────────────────────────────────────────

  /**
   * Creates a bill for one customer, with its own lines. `url` is only in this
   * answer: store it or let Paylix mail it with `sendEmail`.
   */
  async createPaymentRequest(params: CreatePaymentRequestParams, options?: RequestConfig): Promise<PaymentRequest> {
    return createPaymentRequest(this.config, params, options);
  }

  /** Fetches one payment request. */
  async getPaymentRequest(id: string): Promise<PaymentRequest> {
    return getPaymentRequest(this.config, id);
  }

  /** Lists payment requests, newest first. */
  async listPaymentRequests(params?: ListPaymentRequestsParams): Promise<ListPaymentRequestsResult> {
    return listPaymentRequests(this.config, params);
  }

  /** Withdraws an open payment request; its link stops working. */
  async voidPaymentRequest(id: string, options?: RequestConfig): Promise<PaymentRequest> {
    return voidPaymentRequest(this.config, id, options);
  }

  // ── Coupons ───────────────────────────────────────────────────────

  /** Creates a discount code. */
  async createCoupon(params: CreateCouponParams, options?: RequestConfig): Promise<Coupon> {
    return createCoupon(this.config, params, options);
  }

  /** Lists coupons, archived ones too, newest first, 100 at a time unless `limit` says otherwise. */
  async listCoupons(params?: ListParams): Promise<Coupon[]> {
    return listCoupons(this.config, params);
  }

  /** Deactivates a coupon. Past redemptions keep applying. */
  async archiveCoupon(id: string): Promise<void> {
    return archiveCoupon(this.config, id);
  }

  /**
   * Applies a coupon to an open checkout session and returns the
   * recalculated totals.
   */
  async applyCouponToCheckout(sessionId: string, code: string, options?: RequestConfig): Promise<ApplyCouponResult> {
    return applyCouponToCheckout(this.config, sessionId, code, options);
  }

  /** Removes the coupon applied to a checkout session. */
  async removeCouponFromCheckout(sessionId: string): Promise<void> {
    return removeCouponFromCheckout(this.config, sessionId);
  }

  // ── Blocklist ─────────────────────────────────────────────────────

  /** Lists blocklist entries of the current mode, newest first, one page at a time. */
  async listBlocklist(params?: ListParams): Promise<BlocklistEntry[]> {
    return listBlocklist(this.config, params);
  }

  /** Blocks a wallet, email, or country from completing checkout. */
  async addBlocklistEntry(params: AddBlocklistEntryParams, options?: RequestConfig): Promise<BlocklistEntry> {
    return addBlocklistEntry(this.config, params, options);
  }

  /** Removes a blocklist entry, unblocking the value immediately. */
  async removeBlocklistEntry(id: string): Promise<void> {
    return removeBlocklistEntry(this.config, id);
  }

  // ── Webhooks ──────────────────────────────────────────────────────

  /** Lists webhook endpoints, newest first, 100 at a time unless `limit` says otherwise. */
  async listWebhooks(params?: ListParams): Promise<Webhook[]> {
    return listWebhooks(this.config, params);
  }

  /**
   * Registers a webhook endpoint. The response is the only time `secret`
   * is returned — store it, you need it to verify signatures.
   */
  async createWebhook(params: CreateWebhookParams, options?: RequestConfig): Promise<Webhook> {
    return createWebhook(this.config, params, options);
  }

  /** Fetches a webhook endpoint by id. `secret` is not included. */
  async getWebhook(id: string): Promise<Webhook> {
    return getWebhook(this.config, id);
  }

  /** Updates a webhook's URL, subscribed events, or active flag. */
  async updateWebhook(id: string, params: UpdateWebhookParams): Promise<Webhook> {
    return updateWebhook(this.config, id, params);
  }

  /**
   * Gives an endpoint a new secret, shown only in this answer. For 24 hours
   * events are signed with both, so you can switch without missing one.
   */
  async rotateWebhookSecret(id: string, options?: RequestConfig): Promise<RotateWebhookSecretResult> {
    return rotateWebhookSecret(this.config, id, options);
  }

  /** Permanently deletes a webhook endpoint. */
  async deleteWebhook(id: string): Promise<{ success: true }> {
    return deleteWebhook(this.config, id);
  }

  /** Re-sends a past delivery to its endpoint, unchanged. */
  async replayWebhookDelivery(deliveryId: string, options?: RequestConfig): Promise<ReplayWebhookDeliveryResult> {
    return replayWebhookDelivery(this.config, deliveryId, options);
  }

  /** Sends a synthetic event of the given type to a webhook endpoint. */
  async sendTestWebhook(webhookId: string, event: string, options?: RequestConfig): Promise<SendTestWebhookResult> {
    return sendTestWebhook(this.config, webhookId, event, options);
  }

  /** Lists what was sent to a webhook endpoint, newest first. */
  async listWebhookDeliveries(webhookId: string, params?: ListWebhookDeliveriesParams): Promise<ListWebhookDeliveriesResult> {
    return listWebhookDeliveries(this.config, webhookId, params);
  }

  // ── Subscription admin ────────────────────────────────────────────

  /** Pushes a trial's end date out by `days`. Only valid while `trialing`. */
  async extendTrial(subscriptionId: string, days: number, options?: RequestConfig): Promise<{ success: true; trialEndsAt: string }> {
    return extendTrial(this.config, subscriptionId, days, options);
  }

  /** Ends a trial at once; nothing is ever charged. */
  async cancelTrial(subscriptionId: string, options?: RequestConfig): Promise<void> {
    return cancelTrial(this.config, subscriptionId, options);
  }

  /** Tries the first charge again of a trial in `trial_conversion_failed`. */
  async retryTrial(subscriptionId: string, options?: RequestConfig): Promise<void> {
    return retryTrial(this.config, subscriptionId, options);
  }

  /**
   * Records a zero-amount charge for the current period and advances the
   * next charge date. Nothing moves on-chain.
   */
  async compCharge(subscriptionId: string, options?: RequestConfig): Promise<{ success: true; paymentId: string; nextChargeDate: string }> {
    return compCharge(this.config, subscriptionId, options);
  }

  /** Moves the next charge to a specific ISO-8601 instant. */
  async rescheduleSubscription(subscriptionId: string, nextChargeDate: string, options?: RequestConfig): Promise<{ success: true; nextChargeDate: string }> {
    return rescheduleSubscription(this.config, subscriptionId, nextChargeDate, options);
  }

  // ── Test helpers ──────────────────────────────────────────────────

  /**
   * Mints mock USDC. `amount` is **whole USDC, not cents**, at most 1000. Needs
   * an `sk_test_` key.
   */
  async testFaucet(req: FaucetParams, options?: RequestConfig): Promise<FaucetResult> {
    return faucet(this.config, req, options);
  }
}
