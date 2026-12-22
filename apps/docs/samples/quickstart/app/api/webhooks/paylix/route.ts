import { type PaylixEvent, WebhookVerificationError, webhooks } from "@paylix/sdk/webhooks";
import { access, events, orders } from "../../../../lib/your-app";

export async function POST(request: Request) {
  let event: PaylixEvent;
  try {
    event = webhooks.parse({
      payload: await request.text(), // the raw body, not parsed JSON
      signature: request.headers.get("x-paylix-signature"),
      secret: process.env.PAYLIX_WEBHOOK_SECRET,
    });
  } catch (err) {
    if (!(err instanceof WebhookVerificationError)) throw err;
    return new Response("Invalid signature", { status: 400 });
  }

  // "Send test" signs example data with the live secret too: only a test server may use it.
  if (!event.livemode && process.env.ACCEPT_TEST_EVENTS !== "true") return new Response("ok");
  // A retry carries the same id: do the work once.
  if (await events.isHandled(event.id)) return new Response("ok");

  switch (event.event) {
    case "payment.confirmed":
      await orders.markPaid(event.data.metadata.orderId, event.data.paymentId);
      break;
    case "subscription.created":
    case "subscription.trial_started":
      await access.grant(event.data.customerId);
      break;
    case "subscription.cancelled":
      // "replaced": the customer changed plan or wallet and goes on paying.
      if (event.data.reason !== "replaced") await access.end(event.data.customerId);
      break;
    // The first charge failed: after a trial, or after a change of plan or wallet.
    case "subscription.trial_conversion_failed":
    case "subscription.trial_cancelled":
      await access.end(event.data.customerId);
      break;
  }
  // After the work: when it failed, Paylix has to send the event again.
  await events.markHandled(event.id);
  return new Response("ok");
}
