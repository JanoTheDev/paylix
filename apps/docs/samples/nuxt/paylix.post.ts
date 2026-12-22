import { type PaylixEvent, WebhookVerificationError, webhooks } from "@paylix/sdk/webhooks";
import { createError, defineEventHandler, getHeader, readRawBody } from "h3";
import { events, orders } from "../your-app";

export default defineEventHandler(async (h3Event) => {
  let event: PaylixEvent;
  try {
    event = webhooks.parse({
      payload: (await readRawBody(h3Event)) ?? "",
      signature: getHeader(h3Event, "x-paylix-signature"),
      secret: process.env.PAYLIX_WEBHOOK_SECRET,
    });
  } catch (err) {
    if (!(err instanceof WebhookVerificationError)) throw err;
    throw createError({ statusCode: 400, message: "Invalid signature" });
  }

  if (event.event === "payment.confirmed" && !(await events.isHandled(event.id))) {
    await orders.markPaid(event.data.metadata.orderId, event.data.paymentId);
    await events.markHandled(event.id);
  }
  return "ok";
});
