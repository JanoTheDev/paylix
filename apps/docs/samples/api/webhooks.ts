import { paylix } from "../client";

const webhookId = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a13";
const deliveryId = "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a14";

// #region createWebhook
const endpoint = await paylix.createWebhook({
  url: "https://shop.example.com/webhooks/paylix",
  events: ["payment.confirmed", "payment.refunded"],
});
console.log(endpoint.secret); // store it now: no other call returns it
// #endregion

// #region getWebhook
const { isActive } = await paylix.getWebhook(webhookId);
// #endregion

// #region listWebhooks
const endpoints = await paylix.listWebhooks();
// #endregion

// #region updateWebhook
await paylix.updateWebhook(webhookId, { isActive: false });
// #endregion

// #region rotateWebhookSecret
const { secret, previousSecretExpiresAt } = await paylix.rotateWebhookSecret(webhookId);
// #endregion

// #region deleteWebhook
await paylix.deleteWebhook(webhookId);
// #endregion

// #region listWebhookDeliveries
const { deliveries } = await paylix.listWebhookDeliveries(webhookId, { status: "failed" });
// #endregion

// #region sendTestWebhook
const test = await paylix.sendTestWebhook(webhookId, "payment.confirmed");
console.log(test.status, test.httpStatus);
// #endregion

// #region replayWebhookDelivery
const replay = await paylix.replayWebhookDelivery(deliveryId);
// #endregion

export { deliveries, endpoints, isActive, previousSecretExpiresAt, replay, secret };
