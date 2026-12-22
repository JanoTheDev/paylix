import type { SdkMethod } from "@paylix/config/api-contract";

const PRODUCT = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a03";

/** The bodies in the curl examples. A test in apps/web checks them against the routes' schemas. */
export const EXAMPLE_BODIES: Partial<Record<SdkMethod, unknown>> = {
  createCheckout: {
    productId: PRODUCT,
    customerId: "user_123",
    successUrl: "https://shop.example.com/thanks",
    metadata: { orderId: "order_42" },
  },
  applyCouponToCheckout: { code: "WELCOME10" },
  createSubscription: {
    productId: PRODUCT,
    customerId: "user_123",
    successUrl: "https://app.example.com/welcome",
  },
  giftSubscription: { productId: PRODUCT, customerId: "user_123" },
  scheduleSubscriptionCancellation: { when: "period_end" },
  changeSubscriptionPlan: { productId: "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a11" },
  updateSubscriptionWallet: { newWallet: "0x3333333333333333333333333333333333333333" },
  extendTrial: { days: 7 },
  rescheduleSubscription: { nextChargeDate: "2027-02-01T12:00:00.000Z" },
  refundPayment: { amount: 500, txHash: `0x${"ab".repeat(32)}` },
  createCustomer: { email: "ada@example.com", firstName: "Ada" },
  updateCustomer: { country: "NL" },
  deleteCustomer: { erase: false },
  createProduct: {
    name: "Pro plan",
    type: "subscription",
    billingInterval: "monthly",
    prices: [{ networkKey: "base", tokenSymbol: "USDC", amount: "10000000" }],
  },
  updateProduct: { name: "Pro plan 2027" },
  createPaymentLink: { productId: PRODUCT, name: "Workshop", maxRedemptions: 20 },
  updatePaymentLink: { maxRedemptions: 50 },
  createPaymentRequest: {
    recipientEmail: "ada@example.com",
    lines: [{ description: "Design work", quantity: 2, unitAmount: "150000000" }],
    networkKey: "base",
    tokenSymbol: "USDC",
  },
  createCoupon: { code: "WELCOME10", type: "percent", percentOff: 10, duration: "once" },
  addBlocklistEntry: { type: "email", value: "spam.example" },
  createWebhook: {
    url: "https://shop.example.com/webhooks/paylix",
    events: ["payment.confirmed"],
  },
  updateWebhook: { isActive: false },
  sendTestWebhook: { event: "payment.confirmed" },
  testFaucet: { address: "0x1111111111111111111111111111111111111111", amount: 100 },
};
