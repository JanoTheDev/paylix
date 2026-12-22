import { type PaylixEvent, WebhookVerificationError, webhooks } from "@paylix/sdk/webhooks";
import fastify from "fastify";
import { events, orders } from "./your-app";

const app = fastify();

// Hands over the raw body; parse JSON yourself in your other routes.
app.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) =>
  done(null, body),
);

app.post("/webhooks/paylix", async (request, reply) => {
  let event: PaylixEvent;
  try {
    event = webhooks.parse({
      payload: request.body as string,
      signature: request.headers["x-paylix-signature"],
      secret: process.env.PAYLIX_WEBHOOK_SECRET,
    });
  } catch (err) {
    if (!(err instanceof WebhookVerificationError)) throw err;
    return reply.code(400).send("Invalid signature");
  }
  // "Send test" signs example data with the live secret too: only a test server may use it.
  if (!event.livemode && process.env.ACCEPT_TEST_EVENTS !== "true") return "ok";
  if (event.event === "payment.confirmed" && !(await events.isHandled(event.id))) {
    await orders.markPaid(event.data.metadata.orderId, event.data.paymentId);
    await events.markHandled(event.id);
  }
  return "ok";
});

await app.listen({ port: 3000 });
