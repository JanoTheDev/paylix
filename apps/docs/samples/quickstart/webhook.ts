import { type PaylixEvent, WebhookVerificationError, webhooks } from "@paylix/sdk/webhooks";
import { access, events, orders } from "../your-app";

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

  // A retry carries the same id: do the work once.
  if (!(await events.isNew(event.id))) return new Response("ok");

  switch (event.event) {
    case "payment.confirmed":
      await orders.markPaid(event.data.metadata.orderId, event.data.paymentId);
      break;
    case "subscription.created":
      await access.grant(event.data.customerId);
      break;
    case "subscription.cancelled":
      await access.end(event.data.customerId);
      break;
  }
  return new Response("ok");
}
