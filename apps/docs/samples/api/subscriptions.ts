import { paylix } from "../client";

const subscriptionId = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a04";

// #region createSubscription
const { checkoutUrl, checkoutId } = await paylix.createSubscription({
  productId: "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a03",
  customerId: "user_123",
  successUrl: "https://app.example.com/welcome",
  cancelUrl: "https://app.example.com/pricing",
});
// #endregion

// #region getSubscription
const subscription = await paylix.getSubscription(subscriptionId);
console.log(subscription.status, subscription.nextChargeDate);
// #endregion

// #region listSubscriptions
const subscriptions = await paylix.listSubscriptions({ customerId: "user_123" });
// "trialing" is a free trial, or a customer who has paid and is changing plan or wallet.
const hasAccess = subscriptions.some((s) => ["active", "trialing"].includes(s.status));
// #endregion

// #region giftSubscription
await paylix.giftSubscription({
  productId: "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a03",
  customerId: "user_123",
  expiresAt: "2027-12-31T00:00:00.000Z", // leave out for no end
});
// #endregion

// #region cancelSubscription
await paylix.cancelSubscription({ subscriptionId });
// #endregion

// #region scheduleSubscriptionCancellation
const { cancelAt } = await paylix.scheduleSubscriptionCancellation(subscriptionId);
// #endregion

// #region resumeSubscriptionSchedule
await paylix.resumeSubscriptionSchedule(subscriptionId);
// #endregion

// #region pauseSubscription
await paylix.pauseSubscription(subscriptionId);
// #endregion

// #region resumeSubscription
await paylix.resumeSubscription(subscriptionId);
// #endregion

// #region changeSubscriptionPlan
const planChange = await paylix.changeSubscriptionPlan({
  subscriptionId,
  productId: "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a11",
  successUrl: "https://app.example.com/account",
});
// The customer signs at planChange.checkoutUrl
// #endregion

// #region updateSubscriptionWallet
const walletChange = await paylix.updateSubscriptionWallet({
  subscriptionId,
  newWallet: "0x3333333333333333333333333333333333333333",
});
// The customer signs with the new wallet at walletChange.checkoutUrl
// #endregion

// #region extendTrial
const { trialEndsAt } = await paylix.extendTrial(subscriptionId, 7);
// #endregion

// #region cancelTrial
await paylix.cancelTrial(subscriptionId);
// #endregion

// #region retryTrial
await paylix.retryTrial(subscriptionId);
// #endregion

// #region compCharge
const { nextChargeDate } = await paylix.compCharge(subscriptionId);
// #endregion

// #region rescheduleSubscription
await paylix.rescheduleSubscription(subscriptionId, "2027-02-01T12:00:00.000Z");
// #endregion

export { hasAccess, cancelAt, checkoutId, checkoutUrl, nextChargeDate, planChange, trialEndsAt, walletChange };
