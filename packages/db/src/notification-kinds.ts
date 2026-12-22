// No drizzle import here: the settings page bundles this file for the browser.

export const NOTIFICATION_KINDS = [
  // Sent to buyers.
  "invoice",
  "trialStarted",
  "trialEndingSoon",
  "trialConverted",
  "trialFailed",
  "subscriptionCreated",
  "subscriptionCancelled",
  "paymentReceipt",
  "pastDue",
  "checkoutRecovery",
  "renewalReminder",
  "paymentRequest",
  // Sent to the team's owners and admins.
  "merchantPayment",
  "merchantRenewalFailed",
  "merchantRefundRequested",
  "merchantWebhookFailing",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export type NotificationPreferences = Record<NotificationKind, boolean>;

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  invoice: true,
  trialStarted: true,
  trialEndingSoon: true,
  trialConverted: true,
  trialFailed: true,
  subscriptionCreated: true,
  subscriptionCancelled: true,
  paymentReceipt: true,
  pastDue: true,
  checkoutRecovery: true,
  renewalReminder: true,
  paymentRequest: true,
  merchantPayment: false,
  merchantRenewalFailed: true,
  merchantRefundRequested: true,
  merchantWebhookFailing: true,
};
